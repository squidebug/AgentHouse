import type { ConversationEntry, EntryDetail, ToolState } from '@agenthouse/protocol';
import { obj, type Json } from '../claude/json';
import { clip, ConversationLog, cut, NOTICE_CHARS, num, oneLine, PROMPT_CHARS, shortPath, str, TEXT_CHARS } from '../shared/conversation-log';
import type { LineRange } from '../shared/lines';
import { agentLabel, taskName } from './agents';
import { agentActivity, agentNotices, inherited, isThreadId, type AgentActivity } from './rollout';

// The Codex CLI's conversation file (where it is: rollout.ts), as 0.174.0 writes
// it: one JSON record per line, `{ timestamp, type, payload }`. What the
// conversation view reads:
//  - session_meta: the folder the thread works in, and for a sub-agent's its path among the agents.
//  - event_msg task_started, task_complete, turn_aborted: where a turn starts and how it
//    ended (task_complete: `duration_ms`, and `error` with a message when the turn failed).
//  - turn_context: the model and the effort of the turn, and its folder.
//  - event_msg item_completed: what was said and done, an item each, once it is done:
//    UserMessage, AgentMessage (commentary, then the final answer), Reasoning, Plan,
//    CommandExecution, FileChange, McpToolCall, DynamicToolCall, WebSearch,
//    CollabAgentToolCall (what it asks of its sub-agents of Codex's first kind: one it started,
//    `spawn_agent`, is that sub-agent's block, linked to its thread; every call says how its
//    sub-agents are), SubAgentActivity (what one of the second kind did: started is its block,
//    completed or interrupted its block's state).
//  - token_usage_record: the tokens of one answer of the model.
//  - compacted: the conversation was made shorter.
// A thread written the older way (history_mode legacy) has the events user_message,
// agent_message and agent_reasoning in place of those items. Its tool calls are only in
// the raw `response_item` lines, which are not read here: in the newer way they say again
// what the items say. Of those lines only what agents tell each other is read, which no item
// says: the notice that a sub-agent of the first kind ended its turn (a user message,
// `<subagent_notification>`), and the messages between agents of the second kind
// (`agent_message`: a sub-agent's last answer is its report). An approval is in neither.
// Unknown records change nothing.

const PATCH_LINES = 2000;
const NAMED_FILES = 3;

/** How a tool call ended, from the word its item has for it (`in_progress`, `inProgress`, `completed`, `failed`, `declined`). */
function toolState(status: unknown): ToolState {
  switch (typeof status === 'string' ? status.toLowerCase().replace(/_/g, '') : '') {
    case 'inprogress':
      return 'running';
    case 'failed':
      return 'error';
    case 'declined':
      return 'denied';
    case 'interrupted':
      return 'interrupted';
    default:
      return 'done';
  }
}

/** The text of an item's content: its text parts, one under the other. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => str(obj(part)?.text) ?? '')
    .filter(Boolean)
    .join('\n');
}

/** The command of a CommandExecution item as the user would type it: what Codex made of it, else what the shell was given. */
function commandLine(item: Json): string {
  const parsed = Array.isArray(item.parsed_cmd) ? item.parsed_cmd.map((part) => str(obj(part)?.cmd) ?? '').filter(Boolean) : [];
  if (parsed.length) return parsed.join(' && ');
  const command = Array.isArray(item.command) ? item.command.filter((part): part is string => typeof part === 'string') : [];
  // A shell and its flag, then the line it runs.
  return command.length >= 3 ? command.slice(2).join(' ') : command.join(' ');
}

/** The first text among a tool's arguments, as its one line. */
function firstText(value: unknown): string {
  const args = obj(value);
  if (!args) return typeof value === 'string' ? oneLine(value) : '';
  const text = Object.values(args).find((item): item is string => typeof item === 'string' && item.trim() !== '');
  return text ? oneLine(text) : '';
}

/** A file's place as a file change names it (a path, or a file: address). */
const filePath = (value: string): string => (value.startsWith('file:///') ? decodeURIComponent(value.slice(process.platform === 'win32' ? 8 : 7)) : value);

/** A message between agents of Codex's second kind: what kind it is, who sent it to whom, and its words where they are plain. */
interface InterAgentMessage {
  /** `NEW_TASK`, `MESSAGE` or `FINAL_ANSWER` (a sub-agent's last answer, to the one that started it). */
  type: string;
  author: string | null;
  recipient: string | null;
  /** Its words, or null where they are sealed (a model's message is often sent so). */
  text: string | null;
}

const PAYLOAD = '\nPayload:\n';

/**
 * A record's message between agents (a `response_item` of type `agent_message`), as Codex writes
 * one: `Message Type: <type>`, the task, the sender, then `Payload:` and its words, or nothing
 * there and the words sealed in a part of their own. Null for any other record.
 */
function interAgentMessage(record: unknown): InterAgentMessage | null {
  const payload = obj(obj(record)?.payload);
  if (obj(record)?.type !== 'response_item' || payload?.type !== 'agent_message' || !Array.isArray(payload.content)) return null;
  const parts = payload.content.map(obj);
  const head = parts.map((part) => (part?.type === 'input_text' ? (str(part.text) ?? '') : '')).join('');
  const type = /^Message Type: ([A-Z_]+)\n/.exec(head)?.[1];
  if (!type) return null;
  const at = head.indexOf(PAYLOAD);
  const words = at === -1 ? '' : head.slice(at + PAYLOAD.length);
  const sealed = parts.some((part) => part?.type === 'encrypted_content');
  return { type, author: str(payload.author), recipient: str(payload.recipient), text: words.trim() || !sealed ? words : null };
}

/** How a sub-agent's turn ended, by its report: the words Codex gives the report of one that did not end well (session_prefix.rs). */
function reportState(text: string): ToolState {
  if (/^Agent (errored:|interrupted by Guardian:|was not found\.)/.test(text)) return 'error';
  if (text.startsWith('Agent shut down.')) return 'interrupted';
  return 'done';
}

/** A unified diff as the hunks a conversation view shows, with at most `room` lines in all. */
function hunks(diff: string, room: { lines: number; truncated: boolean }): NonNullable<EntryDetail['patch']> {
  const found: NonNullable<EntryDetail['patch']> = [];
  let current: { oldStart: number; newStart: number; lines: string[] } | null = null;
  for (const line of diff.split(/\r?\n/)) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (head) {
      current = { oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] };
      found.push(current);
    } else if (current && /^[ +-]/.test(line)) {
      if (room.lines > 0) {
        current.lines.push(line);
        room.lines -= 1;
      } else room.truncated = true;
    }
  }
  return found.filter((hunk) => hunk.lines.length);
}

/** The conversation of a Codex conversation file: its records, put into a conversation log. */
export class CodexConversationBuilder extends ConversationLog {
  private cwd: string | null = null;
  private readonly counted = new Set<string>();
  /** The block of each sub-agent the conversation started, by the sub-agent's thread. */
  private readonly agentEntries = new Map<string, string>();
  /** The thread of each sub-agent of the second kind it started, by its path among the agents. */
  private readonly agentPaths = new Map<string, string>();
  /** The path among the agents of the one whose conversation this is (the second kind's): the session's own is the root. */
  private self = '/root';
  /** Where the conversation's own records begin (rollout.ts, ownRecordsFrom): a sub-agent's copy of its parent's comes first. */
  private ownFrom: number | null = null;
  /** This file has usage records, an answer's tokens each: its token counts say them again. */
  private records = false;
  /** The thread's tokens in all, as the latest token count said: one that says the same again tells of no new answer. */
  private total = -1;

  detail(entry: ConversationEntry, records: unknown[]): EntryDetail {
    return codexEntryDetail(entry, records);
  }

  startSegment(segment: number, at: number | null): void {
    super.startSegment(segment, at);
    this.cwd = null;
    this.records = false;
    this.total = -1;
    this.ownFrom = null;
    this.self = '/root';
  }

  add(record: unknown, line: LineRange): void {
    const r = obj(record);
    const payload = obj(r?.payload);
    if (!r || !payload) return;
    if (this.ownFrom !== null && inherited(r, this.ownFrom)) return;
    const at = Date.parse(str(r.timestamp) ?? '') || null;
    switch (r.type) {
      case 'session_meta':
        this.cwd = str(payload.cwd) ?? this.cwd;
        if (this.ownFrom === null) {
          const start = payload.subagent_history_start_ordinal;
          this.ownFrom = typeof start === 'number' && Number.isInteger(start) && start > 0 ? start : 0;
          this.self = str(payload.agent_path) ?? str(obj(obj(obj(payload.source)?.subagent)?.thread_spawn)?.agent_path) ?? this.self;
        }
        return;
      case 'turn_context': {
        this.cwd = str(payload.cwd) ?? this.cwd;
        const model = str(payload.model);
        const effort = str(payload.effort);
        if (this.turns.length && (model || effort)) this.touchTurn((turn) => ({ ...turn, model: model ?? turn.model, effort: effort ?? turn.effort }));
        return;
      }
      case 'token_usage_record':
        this.records = true;
        this.usage(obj(payload.usage), str(payload.response_id), str(payload.model));
        return;
      case 'compacted':
        this.put({ kind: 'notice', id: this.key(`compact-${(this.serial += 1)}`), turn: this.turnIndex(), at, notice: 'compacted', text: '' });
        break;
      case 'event_msg': {
        const activity = agentActivity(r);
        if (activity ? !this.activity(activity, payload, at, line) : !this.event(payload, at, line)) return;
        break;
      }
      case 'response_item': {
        // Of these only what agents tell each other, which comes between turns as often as in one:
        // it is no part of the time of the turn before.
        for (const notice of agentNotices(r)) this.agentState(notice.agent, notice.state);
        const message = interAgentMessage(r);
        if (message) this.agentMessage(message, str(payload.id), at, line);
        return;
      }
      default:
        return;
    }
    this.within(at);
  }

  /** One event; false when it is of a kind that says nothing here. */
  private event(payload: Json, at: number | null, line: LineRange): boolean {
    switch (payload.type) {
      case 'task_started':
        this.newTurn(at);
        return true;
      case 'task_complete': {
        if (!this.turns.length) return false;
        this.touchTurn((turn) => ({ ...turn, durationMs: num(payload.duration_ms) || turn.durationMs }));
        const error = obj(payload.error);
        if (error) this.put({ kind: 'notice', id: this.key(`error-${(this.serial += 1)}`), turn: this.turnIndex(), at, notice: 'api_error', text: cut(str(error.message) ?? '', NOTICE_CHARS).text });
        return true;
      }
      case 'turn_aborted':
        if (!this.turns.length) return false;
        this.interrupted(at);
        this.touchTurn((turn) => ({ ...turn, durationMs: num(payload.duration_ms) || turn.durationMs }));
        return true;
      case 'token_count': {
        // A file with no usage records (an older Codex) has an answer's tokens here, and here again
        // whenever something else about the tokens is said: the thread's total tells the two apart.
        const info = obj(payload.info);
        const total = num(obj(info?.total_token_usage)?.total_tokens);
        if (this.records || !info || total === this.total) return false;
        this.total = total;
        this.usage(obj(info.last_token_usage), null, null);
        return false;
      }
      case 'item_completed': {
        const item = obj(payload.item);
        return item ? this.item(item, at, line) : false;
      }
      // The older way of writing a thread: an event for each thing said.
      case 'user_message':
        return this.prompt(`legacy-${(this.serial += 1)}`, str(payload.message) ?? '', Array.isArray(payload.images) ? payload.images.length : 0, at, line);
      case 'agent_message':
        return this.said(`legacy-${(this.serial += 1)}`, str(payload.message) ?? '', at, line);
      case 'agent_reasoning':
        this.put({ kind: 'thinking', id: this.key(`legacy-${(this.serial += 1)}`), turn: this.turnIndex(), at, chars: str(payload.text)?.length ?? 0 }, this.source(line));
        return true;
      default:
        return false;
    }
  }

  private usage(usage: Json | null, id: string | null, model: string | null): void {
    if (!usage || !this.turns.length) return;
    if (id) {
      if (this.counted.has(id)) return;
      this.counted.add(id);
    }
    // What was read from the cache and what was written to it are both part of the input as Codex counts it.
    const cacheRead = num(usage.cached_input_tokens);
    const cacheWrite = num(usage.cache_write_input_tokens);
    this.touchTurn((turn) => ({
      ...turn,
      model: model ?? turn.model,
      usage: {
        input: turn.usage.input + Math.max(0, num(usage.input_tokens) - cacheRead - cacheWrite),
        cacheRead: turn.usage.cacheRead + cacheRead,
        cacheWrite: turn.usage.cacheWrite + cacheWrite,
        output: turn.usage.output + num(usage.output_tokens),
        calls: turn.usage.calls + 1,
      },
    }));
  }

  /** `from`: the agent that sent it, for one that the user did not type. */
  private prompt(id: string, text: string, images: number, at: number | null, line: LineRange, from: string | null = null): boolean {
    if (!text && !images) return false;
    // A turn starts with task_started; a prompt with none before it starts one itself.
    if (!this.turns.length) this.newTurn(at);
    const shown = cut(text, PROMPT_CHARS);
    this.put({ kind: 'prompt', id: this.key(id), turn: this.turnIndex(), at, text: shown.text, images, from, truncated: shown.truncated }, this.source(line));
    return true;
  }

  private said(id: string, text: string, at: number | null, line: LineRange): boolean {
    if (!text.trim()) return false;
    const shown = cut(text, TEXT_CHARS);
    this.put({ kind: 'text', id: this.key(id), turn: this.turnIndex(), at, text: shown.text, truncated: shown.truncated }, this.source(line));
    return true;
  }

  private tool(id: string, name: string, summary: string, status: unknown, at: number | null, line: LineRange): boolean {
    this.put({ kind: 'tool', id: this.key(id), turn: this.turnIndex(), at, name, summary, state: toolState(status) }, this.source(line));
    return true;
  }

  private item(item: Json, at: number | null, line: LineRange): boolean {
    const id = str(item.id) ?? `item-${(this.serial += 1)}`;
    switch (item.type) {
      case 'UserMessage': {
        const parts = Array.isArray(item.content) ? item.content.map(obj) : [];
        const images = parts.filter((part) => part?.type === 'image' || part?.type === 'local_image').length;
        return this.prompt(id, contentText(item.content), images, at, line);
      }
      case 'AgentMessage':
        return this.said(id, contentText(item.content), at, line);
      case 'Plan':
        return this.said(id, str(item.text) ?? '', at, line);
      case 'Reasoning': {
        const texts = [item.summary_text, item.raw_content].flatMap((list) => (Array.isArray(list) ? list.filter((text): text is string => typeof text === 'string') : []));
        this.put({ kind: 'thinking', id: this.key(id), turn: this.turnIndex(), at, chars: texts.reduce((sum, text) => sum + text.length, 0) }, this.source(line));
        return true;
      }
      case 'CommandExecution':
        return this.tool(id, 'shell', oneLine(commandLine(item)), item.status, at, line);
      case 'FileChange': {
        const files = Object.keys(obj(item.changes) ?? {}).map((file) => shortPath(filePath(file), this.cwd));
        const more = files.length > NAMED_FILES ? ` +${files.length - NAMED_FILES}` : '';
        return this.tool(id, 'patch', `${files.slice(0, NAMED_FILES).join(', ')}${more}`, item.status, at, line);
      }
      case 'McpToolCall':
        return this.tool(id, `${str(item.server) ?? 'mcp'}.${str(item.tool) ?? 'tool'}`, firstText(item.arguments), item.status, at, line);
      case 'DynamicToolCall':
        return this.tool(id, str(item.tool) ?? 'tool', firstText(item.arguments), item.status, at, line);
      case 'WebSearch':
        return this.tool(id, 'web_search', oneLine(str(item.query) ?? ''), 'completed', at, line);
      case 'CollabAgentToolCall':
        return this.agentCall(id, item, at, line);
      default:
        return false;
    }
  }

  /**
   * A call of Codex's tool for sub-agents. One that started a sub-agent is the block of that
   * sub-agent, linked to its conversation, in the state the calls since have said it is in; the
   * others (waiting for one, sending it more, closing it) are tools, and say how their sub-agents
   * are.
   */
  private agentCall(id: string, item: Json, at: number | null, line: LineRange): boolean {
    const states = obj(item.agents_states) ?? {};
    for (const [thread, state] of Object.entries(states)) this.agentState(thread, state);
    if (item.tool !== 'spawn_agent') return this.tool(id, str(item.tool) ?? 'agent', oneLine(str(item.prompt) ?? ''), item.status, at, line);
    // One that could not be started names none.
    const thread = Array.isArray(item.receiver_thread_ids) ? item.receiver_thread_ids.find((one): one is string => typeof one === 'string' && isThreadId(one)) : undefined;
    const ref = thread && Array.isArray(item.receiver_agents) ? item.receiver_agents.map(obj).find((one) => one?.thread_id === thread) : undefined;
    const failed = toolState(item.status);
    const state = thread ? (agentEntryState(states[thread]) ?? 'running') : failed === 'done' ? 'error' : failed;
    const entry = this.key(id);
    this.put({ kind: 'agent', id: entry, turn: this.turnIndex(), at, agentType: agentLabel(str(ref?.agent_nickname), str(ref?.agent_role)), description: oneLine(str(item.prompt) ?? ''), state, agentId: thread ?? null }, this.source(line));
    if (thread) this.agentEntries.set(thread, entry);
    return true;
  }

  /** What was said of a sub-agent, on the block that started it. */
  private agentState(thread: string, state: unknown): void {
    const entryId = this.agentEntries.get(thread);
    const entry = entryId ? this.entries.get(entryId) : undefined;
    const next = agentEntryState(state);
    if (entry?.kind !== 'agent' || !next || entry.state === next) return;
    // Closed: cuts short one that ran, and says nothing of one that had ended.
    if (state === 'shutdown' && entry.state !== 'running') return;
    this.put({ ...entry, state: next });
  }

  /**
   * What a sub-agent of the second kind did. Started: its block, linked to its conversation and
   * named by the name its task was given (what it was asked is sealed, or in its own file).
   * Completed or interrupted: the state of its block. Interacted with (sent more): nothing to
   * show, the model's call that did it is not read.
   */
  private activity(activity: AgentActivity, payload: Json, at: number | null, line: LineRange): boolean {
    if (activity.path) this.agentPaths.set(activity.path, activity.agent);
    if (activity.kind === 'completed' || activity.kind === 'interrupted') this.agentState(activity.agent, activity.kind);
    if (activity.kind !== 'started' || this.agentEntries.has(activity.agent)) return false;
    const entry = this.key(str(obj(payload.item)?.id) ?? str(payload.event_id) ?? `agent-${(this.serial += 1)}`);
    this.put({ kind: 'agent', id: entry, turn: this.turnIndex(), at, agentType: null, description: taskName(activity.path) ?? '', state: 'running', agentId: activity.agent }, this.source(line));
    this.agentEntries.set(activity.agent, entry);
    return true;
  }

  /**
   * A message to this conversation's agent from another (the second kind's). A sub-agent's last
   * answer is its report: an entry of its own, and its block is done (or failed) and opens to it.
   * A task or a message is a prompt from the agent that sent it, where its words are plain.
   */
  private agentMessage(message: InterAgentMessage, id: string | null, at: number | null, line: LineRange): void {
    if (message.recipient && message.recipient !== this.self) return;
    const key = id ?? `message-${(this.serial += 1)}`;
    if (message.type !== 'FINAL_ANSWER') {
      if (message.text) this.prompt(key, message.text, 0, at, line, message.author ?? 'agent');
      return;
    }
    const thread = message.author ? (this.agentPaths.get(message.author) ?? null) : null;
    const state = reportState(message.text ?? '');
    const entryId = thread ? this.agentEntries.get(thread) : undefined;
    const agent = entryId ? this.entries.get(entryId) : undefined;
    if (agent?.kind === 'agent') {
      this.put({ ...agent, state });
      const source = this.sources.get(agent.id);
      if (source?.segment === this.segment) this.sources.set(agent.id, { ...source, lines: [source.lines[0]!, line] });
    }
    const description = agent?.kind === 'agent' ? agent.description : (taskName(message.author) ?? '');
    this.put({ kind: 'task', id: this.key(key), turn: this.turnIndex(), at, agentId: thread, description, state, tokens: null, durationMs: null }, this.source(line));
  }
}

/** A sub-agent's state (Codex's `AgentStatus`) as the state of the block that started it; null for one that says nothing. */
function agentEntryState(state: unknown): ToolState | null {
  switch (typeof state === 'string' ? state : Object.keys(obj(state) ?? {})[0]) {
    case 'pending_init':
    case 'running':
      return 'running';
    case 'completed':
      return 'done';
    case 'errored':
      return 'error';
    case 'interrupted':
    case 'shutdown':
      return 'interrupted';
    default:
      return null;
  }
}

/** The item of an `item_completed` record, or null for any other record. */
function itemOf(record: unknown): Json | null {
  const r = obj(record);
  const payload = obj(r?.payload);
  return r?.type === 'event_msg' && payload?.type === 'item_completed' ? obj(payload.item) : null;
}

/**
 * What a record of a Codex conversation file says as an answer: the text of an
 * AgentMessage item (in the older way of writing, of an agent_message event);
 * null for any other record.
 */
export function codexAnswerText(record: unknown): string | null {
  const item = itemOf(record);
  if (item) return item.type === 'AgentMessage' ? contentText(item.content).trim() || null : null;
  const payload = obj(obj(record)?.payload);
  return obj(record)?.type === 'event_msg' && payload?.type === 'agent_message' ? str(payload.message)?.trim() || null : null;
}

/** An entry's full content from the record its source line holds. */
export function codexEntryDetail(entry: ConversationEntry, records: unknown[]): EntryDetail {
  const state = { truncated: false };
  const text = (value: string) => clip(value, state) as string;
  const [first] = records;
  const item = itemOf(first);
  const payload = obj(obj(first)?.payload);
  const activity = agentActivity(obj(first) ?? {});
  switch (entry.kind) {
    case 'agent':
    case 'tool': {
      if (activity) {
        // A sub-agent of the second kind: what it was started as, and its report once it came.
        const report = interAgentMessage(records[1]);
        return {
          input: clip({ agent: activity.path, model: activity.model, reasoning_effort: activity.effort }, state),
          ...(report?.text ? { text: text(report.text) } : {}),
          truncated: state.truncated,
        };
      }
      if (!item) return { truncated: false };
      if (item.type === 'CommandExecution') {
        const output = str(item.aggregated_output);
        return {
          input: clip({ command: commandLine(item), ...(typeof item.exit_code === 'number' ? { exit_code: item.exit_code } : {}) }, state),
          ...(output !== null ? { text: text(output) } : {}),
          truncated: state.truncated,
        };
      }
      if (item.type === 'FileChange') {
        const room = { lines: PATCH_LINES, truncated: false };
        const changes = Object.entries(obj(item.changes) ?? {}).map(([file, value]) => ({ file: filePath(file), change: obj(value) }));
        const patch = changes.flatMap(({ change }) => {
          if (change?.type === 'update') return hunks(str(change.unified_diff) ?? '', room);
          if (change?.type !== 'add') return [];
          const lines = (str(change.content) ?? '').split(/\r?\n/).map((line) => `+${line}`);
          if (lines.length > room.lines) room.truncated = true;
          const shown = lines.slice(0, room.lines);
          room.lines -= shown.length;
          return shown.length ? [{ oldStart: 0, newStart: 1, lines: shown }] : [];
        });
        const output = [str(item.stdout), str(item.stderr)].filter(Boolean).join('\n');
        return {
          input: clip({ files: changes.map(({ file, change }) => `${str(change?.type) ?? 'change'} ${file}`) }, state),
          ...(output ? { text: text(output) } : {}),
          ...(patch.length ? { patch: patch.map((hunk) => ({ ...hunk, lines: hunk.lines.map(text) })) } : {}),
          truncated: state.truncated || room.truncated,
        };
      }
      const result = item.result ?? item.content_items ?? null;
      const output = str(obj(item.error)?.message) ?? str(item.error) ?? (result === null ? null : JSON.stringify(clip(result, state), null, 2));
      return {
        input: clip(item.arguments ?? item.prompt ?? item.query ?? null, state),
        ...(output ? { text: text(output) } : {}),
        truncated: state.truncated,
      };
    }
    case 'thinking': {
      const texts = item ? [item.summary_text, item.raw_content].flatMap((list) => (Array.isArray(list) ? list.filter((part): part is string => typeof part === 'string') : [])) : [str(payload?.text) ?? ''];
      return { text: text(texts.join('\n\n')), truncated: state.truncated };
    }
    case 'text':
    case 'prompt': {
      const message = interAgentMessage(first);
      const whole = message ? (message.text ?? '') : item ? (item.type === 'Plan' ? (str(item.text) ?? '') : contentText(item.content)) : (str(payload?.message) ?? '');
      return { text: text(whole), truncated: state.truncated };
    }
    case 'task':
      return { text: text(interAgentMessage(first)?.text ?? ''), truncated: state.truncated };
    default:
      return { truncated: false };
  }
}
