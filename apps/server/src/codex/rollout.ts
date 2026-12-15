import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { obj, type Json } from '../claude/json';
import { isConversationFile } from '../shared/conversation-file';
import { LineReader } from '../shared/lines';

// Where the Codex CLI keeps a conversation (a thread), as of 0.174.0: one file,
// `<home>/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`, in the folder of the day
// the thread began. It is made when the thread's first turn starts, and a thread taken up again
// (`codex resume <id>`) goes on in the same file. Each line is `{ timestamp, type, payload }`.

/** Codex's own folder: CODEX_HOME, or ~/.codex. */
export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/**
 * Whether a path is one of Codex's conversation files: a .jsonl file under
 * `<home>/sessions/`. Such a path is opened later, and may come from a file
 * (sessions.json): what makes a path safe to open is `isConversationFile`.
 */
export const isCodexRollout = (file: string, home: string): boolean => isConversationFile(file, path.join(home, 'sessions'));

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A thread's id as Codex writes it (a UUID), which is also what `codex resume` takes. */
export const isThreadId = (value: unknown): value is string => typeof value === 'string' && THREAD_ID.test(value);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a thread began, which its id says: Codex's are UUIDs of version 7, whose
 * first twelve digits are the time in milliseconds. Null for an id of another kind.
 */
export function threadBegan(id: string): number | null {
  if (id[14] !== '7') return null;
  const ms = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  // Between 2020 and 2100: anything else is no time a thread began at.
  return Number.isFinite(ms) && ms > 1_577_836_800_000 && ms < 4_102_444_800_000 ? ms : null;
}

const dayFolder = (home: string, at: number): string => {
  const day = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return path.join(home, 'sessions', String(day.getFullYear()), two(day.getMonth() + 1), two(day.getDate()));
};

/**
 * The file of a thread, named by its id or by the start of it (a title shows
 * 29 of its 36 characters). Looked for in the folder of the day the id says it
 * began, and the days next to it (the folder is named in local time); for an id
 * that says no day, today's and yesterday's. Null while there is none: the file
 * comes with the thread's first turn.
 */
export async function findRollout(home: string, thread: string, now = Date.now()): Promise<{ path: string; id: string } | null> {
  if (!/^[0-9a-f-]{29,36}$/.test(thread)) return null;
  const began = threadBegan(thread);
  const days = began === null ? [now, now - DAY_MS] : [began, began - DAY_MS, began + DAY_MS];
  for (const folder of new Set(days.map((at) => dayFolder(home, at)))) {
    let names: string[];
    try {
      names = await readdir(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
      const id = name.slice(-'.jsonl'.length - 36, -'.jsonl'.length);
      if (isThreadId(id) && id.startsWith(thread)) return { path: path.join(folder, name), id };
    }
  }
  return null;
}

// Codex takes this much of a context window for what is in it whatever is said (its own
// instructions and tools), and shows the share in use of the rest (protocol.rs, BASELINE_TOKENS).
const BASELINE_TOKENS = 12_000;

/** The share of the context window in use, in whole percent, as Codex itself counts and shows it. */
export function contextUsedPct(tokens: number, window: number): number | null {
  if (!(window > BASELINE_TOKENS) || !(tokens >= 0)) return null;
  const used = Math.max(0, tokens - BASELINE_TOKENS);
  return Math.min(100, Math.round((used / (window - BASELINE_TOKENS)) * 100));
}

/** What a conversation file says of how its session runs now. */
export interface RolloutFacts {
  model: string | null;
  effort: string | null;
  contextWindow: number | null;
  /** The tokens in the context window after the latest answer. */
  contextTokens: number | null;
  /** Codex's word for the error the latest turn ended with (`model_not_found`); null when it had none for it, when the turn ended well, and while none has ended. */
  error: string | null;
  /** The tokens the conversation has taken in all, as its latest count tells them. */
  totalTokens: number | null;
  /** When its latest turn began, and when the latest one ended (done or cut short), by the times of their records (epoch ms). */
  turnStartedAt: number | null;
  turnEndedAt: number | null;
}

/**
 * A sub-agent a conversation started, as its file tells of it. Codex has two kinds of them, and a
 * model of its list says which it uses (`multi_agent_version`; 0.174.0 has the second for all its
 * models but two). Of the first, the call of Codex's tool that started it (`spawn_agent`, an item
 * `CollabAgentToolCall`), and what was said of it since: the states later calls on it report
 * (`wait`, `close_agent`), and the notice Codex gives the conversation when it is done (a
 * `<subagent_notification>`). Of the second, the items Codex writes of what it does
 * (`SubAgentActivity`: started, interacted with, interrupted, completed), which name it by its
 * thread and its path among the agents (`/root/explorer`); its nickname is in its own file alone.
 */
export interface SpawnedAgent {
  /** Its own thread: the id of its conversation, and of the file it keeps of it. */
  id: string;
  /** What Codex's terminal calls it, and the role it was given; null where the call named none. */
  nickname: string | null;
  role: string | null;
  /** Its path among the agents, for the second kind (`/root/explorer`, the last part the name it was given for its task); null for the first. */
  path: string | null;
  /** What it was asked to do, where that is said in plain words: the second kind's task is written sealed. */
  prompt: string | null;
  model: string | null;
  effort: string | null;
  /** When it was started (epoch ms). */
  at: number;
  /** What was said of it last, and when: at work, or no longer (done, failed, cut short, closed). */
  said: 'running' | 'stopped' | null;
  saidAt: number;
}

const NAME_CHARS = 80;
const PROMPT_CHARS = 2000;
const name = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, NAME_CHARS) : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/**
 * Codex's word for a kind of error (`model_not_found`), which stands alone or
 * names what it carries (`{ http_connection_failed: { http_status_code } }`).
 * Null for none, and for `other`, which says nothing.
 */
function errorWord(info: unknown): string | null {
  const word = name(info) ?? name(Object.keys(obj(info) ?? {})[0]);
  return word !== null && word !== 'other' && /^[a-z_]+$/.test(word) ? word : null;
}

// The lines that say any of it; the others (the instructions, every message) are not parsed.
const TELLING = ['"turn_context"', '"thread_settings_applied"', '"task_started"', '"token_count"', '"task_complete"', '"turn_aborted"', '"CollabAgentToolCall"', 'subagent_notification', '"SubAgentActivity"', '"sub_agent_activity"'];

/**
 * Where a conversation's own records begin, by its first line (its `session_meta`): a sub-agent
 * started with its parent's conversation (`fork_context`) has a copy of that conversation's records
 * first, which Codex counts as no part of the sub-agent's own (`subagent_history_start_ordinal`).
 */
export function ownRecordsFrom(firstLine: string): number {
  if (!firstLine.includes('"subagent_history_start_ordinal"')) return 0;
  try {
    const start = obj(obj(JSON.parse(firstLine))?.payload)?.subagent_history_start_ordinal;
    return typeof start === 'number' && Number.isInteger(start) && start > 0 ? start : 0;
  } catch {
    return 0;
  }
}

/** Whether a record is of the copy a conversation began with, by its place in the file (`ordinal`; the first line is the conversation's own). */
export const inherited = (record: Json, ownFrom: number): boolean => typeof record.ordinal === 'number' && record.ordinal > 0 && record.ordinal < ownFrom;

/** When a record was written (epoch ms), by its own time; null when it has none. */
const timeOf = (record: Json): number | null => {
  const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
  return Number.isFinite(at) ? at : null;
};

/**
 * What a state of a sub-agent says (Codex's `AgentStatus`: a word, or an object named by its word
 * for a state that carries something, `{ completed: <its last answer> }`): at work, or no longer.
 */
export function agentStateWord(state: unknown): 'running' | 'stopped' | null {
  const word = typeof state === 'string' ? state : Object.keys(obj(state) ?? {})[0];
  if (word === 'pending_init' || word === 'running') return 'running';
  if (word === 'completed' || word === 'errored' || word === 'interrupted' || word === 'shutdown' || word === 'not_found') return 'stopped';
  return null;
}

/** The notices of a user message record that a sub-agent's turn ended: the agent (its thread, for Codex's first kind of sub-agents) and its state. */
export function agentNotices(record: Json): Array<{ agent: string; state: unknown }> {
  const payload = obj(record.payload);
  if (record.type !== 'response_item' || payload?.type !== 'message' || payload.role !== 'user' || !Array.isArray(payload.content)) return [];
  const notices: Array<{ agent: string; state: unknown }> = [];
  for (const part of payload.content) {
    const text = obj(part)?.text;
    if (typeof text !== 'string') continue;
    for (const [, body] of text.matchAll(/<subagent_notification>([\s\S]*?)<\/subagent_notification>/g)) {
      try {
        const notice = obj(JSON.parse(body!));
        if (typeof notice?.agent_path === 'string') notices.push({ agent: notice.agent_path, state: notice.status });
      } catch {
        // not one Codex wrote
      }
    }
  }
  return notices;
}

/** A sub-agent tool call's item, of an `item_completed` record; null for any other record. */
export function agentCall(record: Json): Json | null {
  const payload = obj(record.payload);
  const item = record.type === 'event_msg' && payload?.type === 'item_completed' ? obj(payload.item) : null;
  return item?.type === 'CollabAgentToolCall' ? item : null;
}

/** What a record says a sub-agent of the second kind did, and which one: its thread and its path; null for any other record. */
export interface AgentActivity {
  agent: string;
  path: string | null;
  /** `started`, `interacted`, `interrupted` or `completed`. */
  kind: string;
  /** What it runs with, said as it starts. */
  model: string | null;
  effort: string | null;
}

/**
 * The activity of a sub-agent of the second kind: an item `SubAgentActivity` (a thread written
 * the newer way, `history_mode` paginated, which 0.174.0 writes), or the same as an event of its
 * own (`sub_agent_activity`, written the older way, where its end is the item). Null for any other
 * record.
 */
export function agentActivity(record: Json): AgentActivity | null {
  const payload = obj(record.payload);
  if (record.type !== 'event_msg' || !payload) return null;
  const said = payload.type === 'item_completed' ? obj(payload.item) : payload;
  if (!said || (said.type !== 'SubAgentActivity' && said.type !== 'sub_agent_activity') || !isThreadId(said.agent_thread_id) || typeof said.kind !== 'string') return null;
  return { agent: said.agent_thread_id, path: name(said.agent_path), kind: said.kind, model: name(said.model), effort: name(said.reasoning_effort) };
}

/** What a sub-agent's file says of it in its first line: what Codex calls it, its role, and its path among the agents (the second kind's). */
export interface AgentIdentity {
  nickname: string | null;
  role: string | null;
  path: string | null;
}

/** A conversation's first line as a sub-agent's of Codex (its `session_meta`, started by another); null for a line that is no such thing. */
export function agentIdentity(firstLine: string): AgentIdentity | null {
  if (!firstLine.includes('"subagent"')) return null;
  try {
    const meta = obj(obj(JSON.parse(firstLine))?.payload);
    const spawn = obj(obj(obj(meta?.source)?.subagent)?.thread_spawn);
    if (!meta || !spawn) return null;
    return { nickname: name(meta.agent_nickname) ?? name(spawn.agent_nickname), role: name(meta.agent_role) ?? name(spawn.agent_role), path: name(meta.agent_path) ?? name(spawn.agent_path) };
  } catch {
    return null;
  }
}

/** One line's record, when it is of a kind that says how the session runs; else null. */
function telling(text: string): Json | null {
  if (!TELLING.some((mark) => text.includes(mark))) return null;
  try {
    return obj(JSON.parse(text));
  } catch {
    return null; // a line still being written
  }
}

/**
 * A conversation file followed as it grows, for the model, the effort and the context its session
 * runs with, and for the sub-agents it started.
 */
export class RolloutFollower {
  private readonly reader: LineReader;
  /** Where the conversation's own records begin; null until its first line was read. */
  private ownFrom: number | null = null;
  private me: AgentIdentity | null = null;
  private current: RolloutFacts = { model: null, effort: null, contextWindow: null, contextTokens: null, error: null, totalTokens: null, turnStartedAt: null, turnEndedAt: null };
  private readonly agents = new Map<string, SpawnedAgent>();

  constructor(readonly path: string) {
    this.reader = new LineReader(path);
  }

  get facts(): RolloutFacts {
    return this.current;
  }

  /** What the conversation is called, when it is a sub-agent's: its first line says. */
  get identity(): AgentIdentity | null {
    return this.me;
  }

  /** The sub-agents the conversation started, in the order it started them. */
  get spawned(): ReadonlyMap<string, SpawnedAgent> {
    return this.agents;
  }

  /** Reads what the file has gained since the last time; true when it says something new. */
  async read(): Promise<boolean> {
    const before = this.current;
    let next = before;
    let agents = false;
    await this.reader.read((text) => {
      if (this.ownFrom === null) {
        this.ownFrom = ownRecordsFrom(text);
        this.me = agentIdentity(text);
        if (this.me) agents = true;
        // The conversation's record of itself, which says nothing else here; any other line is read as one.
        if (text.includes('"type":"session_meta"')) return;
      }
      const record = telling(text);
      if (!record || inherited(record, this.ownFrom)) return;
      next = apply(next, record);
      if (this.learn(record)) agents = true;
    });
    this.current = next;
    return next !== before || agents;
  }

  /** What a record says of the sub-agents: one started, or how one is. True when that is news. */
  private learn(record: Json): boolean {
    const at = timeOf(record) ?? Date.now();
    let changed = false;
    const tell = (id: string, said: 'running' | 'stopped' | null) => {
      const agent = this.agents.get(id);
      if (!agent || !said || (agent.said === said && agent.saidAt >= at)) return;
      this.agents.set(id, { ...agent, said, saidAt: at });
      changed = true;
    };
    const call = agentCall(record);
    if (call) {
      const states = obj(call.agents_states) ?? {};
      if (call.tool === 'spawn_agent') {
        const refs = Array.isArray(call.receiver_agents) ? call.receiver_agents.map(obj) : [];
        const ids = Array.isArray(call.receiver_thread_ids) ? call.receiver_thread_ids.filter(isThreadId) : [];
        for (const id of ids) {
          if (this.agents.has(id)) continue;
          const ref = refs.find((one) => one?.thread_id === id);
          const prompt = typeof call.prompt === 'string' && call.prompt.trim() ? call.prompt.trim().slice(0, PROMPT_CHARS) : null;
          this.agents.set(id, { id, nickname: name(ref?.agent_nickname), role: name(ref?.agent_role), path: null, prompt, model: name(call.model), effort: name(call.reasoning_effort), at, said: null, saidAt: at });
          changed = true;
        }
      }
      for (const [id, state] of Object.entries(states)) tell(id, agentStateWord(state));
    }
    for (const notice of agentNotices(record)) tell(notice.agent, agentStateWord(notice.state));
    const activity = agentActivity(record);
    if (activity?.kind === 'started' && !this.agents.has(activity.agent)) {
      this.agents.set(activity.agent, { id: activity.agent, nickname: null, role: null, path: activity.path, prompt: null, model: activity.model, effort: activity.effort, at, said: 'running', saidAt: at });
      changed = true;
    }
    // Interacted with: sent a message, which may start a turn of it or not; its own file tells.
    else if (activity?.kind === 'completed' || activity?.kind === 'interrupted') tell(activity.agent, 'stopped');
    return changed;
  }
}

function apply(facts: RolloutFacts, record: Json): RolloutFacts {
  const payload = obj(record.payload);
  if (!payload) return facts;
  const set = (update: Partial<RolloutFacts>): RolloutFacts => {
    const next = { ...facts, ...update };
    return (Object.keys(next) as Array<keyof RolloutFacts>).every((key) => next[key] === facts[key]) ? facts : next;
  };
  if (record.type === 'turn_context') return set({ model: name(payload.model) ?? facts.model, effort: name(payload.effort) ?? facts.effort });
  if (record.type !== 'event_msg') return facts;
  const at = timeOf(record);
  switch (payload.type) {
    case 'thread_settings_applied': {
      const settings = obj(payload.thread_settings);
      return set({ model: name(settings?.model) ?? facts.model, effort: name(settings?.reasoning_effort) ?? facts.effort });
    }
    case 'task_started':
      return set({ contextWindow: count(payload.model_context_window) ?? facts.contextWindow, error: null, turnStartedAt: at ?? facts.turnStartedAt });
    case 'token_count': {
      const info = obj(payload.info);
      return set({
        contextWindow: count(info?.model_context_window) ?? facts.contextWindow,
        contextTokens: count(obj(info?.last_token_usage)?.total_tokens) ?? facts.contextTokens,
        totalTokens: count(obj(info?.total_token_usage)?.total_tokens) ?? facts.totalTokens,
      });
    }
    case 'task_complete':
      return set({ error: errorWord(obj(payload.error)?.codex_error_info), turnEndedAt: at ?? facts.turnEndedAt });
    case 'turn_aborted':
      return set({ turnEndedAt: at ?? facts.turnEndedAt });
    default:
      return facts;
  }
}
