// Lines of a Codex conversation file, made up, in the shape Codex CLI 0.174.0 writes them.

export const THREAD = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e20';
/** When the thread of that id began, as the id says. */
export const THREAD_BEGAN = Number.parseInt(THREAD.slice(0, 8) + THREAD.slice(9, 13), 16);

export interface RolloutLine {
  timestamp: string;
  type: string;
  payload: Record<string, unknown>;
}

const at = (ms: number) => new Date(ms).toISOString();
const line = (ms: number, type: string, payload: Record<string, unknown>): RolloutLine => ({ timestamp: at(ms), type, payload });

export const jsonl = (lines: RolloutLine[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join('');

/** The name Codex gives the file of a thread that began then: its local time, then its id. */
export function rolloutName(began: number, id = THREAD): string {
  const day = new Date(began);
  const two = (n: number) => String(n).padStart(2, '0');
  return `rollout-${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}T${two(day.getHours())}-${two(day.getMinutes())}-${two(day.getSeconds())}-${id}.jsonl`;
}

/** The folders of the day a thread began on, under `sessions`. */
export function dayFolders(began: number): string[] {
  const day = new Date(began);
  const two = (n: number) => String(n).padStart(2, '0');
  return [String(day.getFullYear()), two(day.getMonth() + 1), two(day.getDate())];
}

export const sessionMeta = (ms: number, cwd: string, extra: Record<string, unknown> = {}) =>
  line(ms, 'session_meta', { session_id: THREAD, id: THREAD, timestamp: at(ms), cwd, originator: 'codex-tui', cli_version: '0.174.0', source: 'cli', model_provider: 'openai', base_instructions: { text: 'You are Codex.' }, history_mode: 'paginated', ...extra });

export const event = (ms: number, type: string, payload: Record<string, unknown> = {}) => line(ms, 'event_msg', { type, ...payload });

export const taskStarted = (ms: number, turn: string, window = 475_000) =>
  event(ms, 'task_started', { turn_id: turn, root_turn_id: turn, started_at: Math.floor(ms / 1000), model_context_window: window, collaboration_mode_kind: 'default' });

export const turnContext = (ms: number, turn: string, model = 'gpt-6.2-sol', effort = 'low') =>
  line(ms, 'turn_context', { turn_id: turn, cwd: '/work/shop', approval_policy: 'on-request', model, effort, sandbox_policy: { type: 'read-only' } });

export const settingsApplied = (ms: number, model = 'gpt-6.2-sol', effort = 'low') => event(ms, 'thread_settings_applied', { thread_id: THREAD, thread_settings: { model, reasoning_effort: effort, cwd: '/work/shop' } });

/** One thing said or done, once it is done. */
export const item = (ms: number, turn: string, content: Record<string, unknown>) => event(ms, 'item_completed', { thread_id: THREAD, turn_id: turn, item: content, started_at_ms: ms, completed_at_ms: ms });

export const userMessage = (id: string, text: string, images = 0) => ({
  type: 'UserMessage',
  id,
  client_id: `client-${id}`,
  content: [{ type: 'text', text, text_elements: [] }, ...Array.from({ length: images }, () => ({ type: 'local_image', path: '/work/shop/shot.png' }))],
});

export const agentMessage = (id: string, text: string, phase: 'commentary' | 'final_answer' = 'final_answer') => ({ type: 'AgentMessage', id, content: [{ type: 'Text', text }], phase });

export const commandExecution = (id: string, command: string, status: string, extra: Record<string, unknown> = {}) => ({
  type: 'CommandExecution',
  id,
  command: ['bash', '-lc', command],
  cwd: 'file:///work/shop',
  parsed_cmd: [{ type: 'unknown', cmd: command }],
  source: 'agent',
  status,
  ...extra,
});

/** The model's own item, which Codex writes next to the one above that says the same. */
export const responseItem = (ms: number, payload: Record<string, unknown>) => line(ms, 'response_item', payload);

export const tokens = (input: number, cached: number, cacheWrite: number, output: number) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  cache_write_input_tokens: cacheWrite,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
});

export const usageRecord = (ms: number, turn: string, response: string, usage: ReturnType<typeof tokens>, model = 'gpt-6.2-sol') =>
  line(ms, 'token_usage_record', { thread_id: THREAD, turn_id: turn, session_id: THREAD, response_id: response, model, usage });

export const tokenCount = (ms: number, last: ReturnType<typeof tokens>, total: ReturnType<typeof tokens>, window = 475_000) =>
  event(ms, 'token_count', { info: { total_token_usage: total, last_token_usage: last, last_usage_includes_reasoning: true, model_context_window: window }, rate_limits: null });

export const taskComplete = (ms: number, turn: string, durationMs: number, last: string | null, error?: { message: string; codex_error_info: string }) =>
  event(ms, 'task_complete', { turn_id: turn, last_agent_message: last, started_at: Math.floor((ms - durationMs) / 1000), completed_at: Math.floor(ms / 1000), duration_ms: durationMs, ...(error ? { error } : {}) });

export const turnAborted = (ms: number, turn: string, durationMs: number) => event(ms, 'turn_aborted', { turn_id: turn, root_turn_id: turn, reason: 'interrupted', duration_ms: durationMs });

/** The id of a thread that began then, as Codex makes them (a UUID of version 7), told apart by `n`. */
export function threadAt(began: number, n: number): string {
  const time = began.toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8, 12)}-7000-8000-${String(n).padStart(12, '0')}`;
}

export interface AgentRef {
  thread: string;
  nickname?: string;
  role?: string;
}

/** A call of Codex's tool for sub-agents, as its item: what it asked (`tool`) of whom, and how each of them was then. */
export const agentCall = (id: string, tool: string, sender: string, receivers: AgentRef[], states: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'CollabAgentToolCall',
  id,
  tool,
  status: 'completed',
  sender_thread_id: sender,
  receiver_thread_ids: receivers.map((one) => one.thread),
  receiver_agents: receivers.map((one) => ({ thread_id: one.thread, ...(one.nickname ? { agent_nickname: one.nickname } : {}), ...(one.role ? { agent_role: one.role } : {}) })),
  agents_states: states,
  ...extra,
});

/** What Codex tells a conversation when the turn of a sub-agent it started ended: a message of the user's side. */
export const agentNotice = (ms: number, agent: string, status: unknown) =>
  responseItem(ms, { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<subagent_notification>\n${JSON.stringify({ agent_path: agent, status })}\n</subagent_notification>` }] });

/** The first line of a sub-agent's file: started by `parent`, and given a copy of its conversation when `ownFrom` says where its own records begin. */
export const subagentMeta = (ms: number, id: string, parent: string, ref: Omit<AgentRef, 'thread'>, ownFrom?: number) =>
  sessionMeta(ms, '/work/shop', {
    id,
    parent_thread_id: parent,
    source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_path: null, agent_nickname: ref.nickname ?? null, agent_role: ref.role ?? null } } },
    agent_nickname: ref.nickname ?? null,
    agent_role: ref.role ?? null,
    ...(ownFrom ? { subagent_history_start_ordinal: ownFrom } : {}),
  });

/** What a sub-agent of Codex's second kind did (`kind`: started, interacted, interrupted, completed), as the item its starter's file has. */
export const activityItem = (id: string, kind: string, agent: string, agentPath: string) => ({
  type: 'SubAgentActivity',
  model: kind === 'started' ? 'gpt-6.2-sol' : null,
  reasoning_effort: kind === 'started' ? 'low' : null,
  id,
  kind,
  agent_thread_id: agent,
  agent_path: agentPath,
});

/** The same as an event of its own, as a thread written the older way has it. */
export const activityEvent = (ms: number, kind: string, agent: string, agentPath: string) =>
  event(ms, 'sub_agent_activity', { model: 'gpt-6.2-sol', reasoning_effort: 'low', event_id: `ev-${ms}`, occurred_at_ms: ms, agent_thread_id: agent, agent_path: agentPath, kind });

/** A message between agents of the second kind, as its raw line: its `words` plain, or sealed for null. Its task is the one it goes to. */
export const agentMessageLine = (ms: number, type: string, author: string, recipient: string, words: string | null) => {
  const head = `Message Type: ${type}\nTask name: ${recipient}\nSender: ${author}\nPayload:\n`;
  const content = words === null ? [{ type: 'input_text', text: head }, { type: 'encrypted_content', encrypted_content: 'gAAAAB-sealed' }] : [{ type: 'input_text', text: head + words }];
  return responseItem(ms, { type: 'agent_message', id: `amsg-${ms}`, author, recipient, content });
};

/** The first line of the file of a sub-agent of the second kind: its nickname and path, and where its own records begin after the copy of its starter's history. */
export const teammateMeta = (ms: number, id: string, parent: string, nickname: string, agentPath: string, ownFrom: number) =>
  sessionMeta(ms, '/work/shop', {
    id,
    forked_from_id: parent,
    parent_thread_id: parent,
    source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: agentPath.split('/').length - 2, agent_path: agentPath, agent_nickname: nickname, agent_role: null } } },
    thread_source: 'subagent',
    agent_nickname: nickname,
    agent_path: agentPath,
    subagent_history_start_ordinal: ownFrom,
    multi_agent_version: 'v2',
  });

/** Lines with their place in the file, as Codex numbers them (`ordinal`, the first line 0). */
export const numbered = (lines: RolloutLine[]): Array<RolloutLine & { ordinal: number }> => lines.map((one, ordinal) => ({ ...one, ordinal }));
