import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ConversationEntry } from '@agenthouse/protocol';
import { latestWords } from '../src/claude/transcript';
import { codexAnswerText, CodexConversationBuilder, codexEntryDetail } from '../src/codex/transcript';
import {
  activityEvent,
  activityItem,
  agentCall,
  agentMessage,
  agentMessageLine,
  agentNotice,
  commandExecution,
  event,
  item,
  numbered,
  responseItem,
  sessionMeta,
  settingsApplied,
  subagentMeta,
  taskComplete,
  taskStarted,
  teammateMeta,
  THREAD,
  THREAD_BEGAN,
  threadAt,
  tokenCount,
  tokens,
  turnAborted,
  turnContext,
  usageRecord,
  userMessage,
  type RolloutLine,
} from './fixtures/rollout';

function build(lines: unknown[], builder = new CodexConversationBuilder()) {
  let offset = 0;
  for (const line of lines) {
    const length = JSON.stringify(line).length;
    builder.add(line, [offset, offset + length]);
    offset += length + 1;
  }
  return builder;
}

const kinds = (entries: ConversationEntry[]) => entries.map((e) => (e.kind === 'notice' ? `notice:${e.notice}` : e.kind));
const T = THREAD_BEGAN;
const CWD = '/work/shop';

/** A turn as Codex writes one: where it starts, the prompt, what the model's own items say again, then `more`. */
const turn = (at: number, id: string, prompt: string, more: RolloutLine[]): RolloutLine[] => [
  taskStarted(at, id),
  responseItem(at + 1, { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Stay in the folder.' }] }),
  turnContext(at + 2, id),
  responseItem(at + 3, { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }),
  item(at + 4, id, userMessage(`user-${id}`, prompt)),
  ...more,
];

describe('conversation from a Codex conversation file', () => {
  test('a turn: the prompt, what it said on the way, a command, the answer; the tokens of each answer once', () => {
    const first = tokens(15_431, 0, 15_428, 83);
    const second = tokens(15_600, 15_428, 100, 30);
    const lines = [
      sessionMeta(T, CWD),
      ...turn(T + 10, 't1', 'How many files are there?', [
        settingsApplied(T + 15),
        item(T + 900, 't1', agentMessage('msg_1', 'I will count them.', 'commentary')),
        responseItem(T + 901, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'I will count them.' }], phase: 'commentary' }),
        responseItem(T + 902, { type: 'custom_tool_call', name: 'exec', call_id: 'call_1', input: 'ls | wc -l' }),
        usageRecord(T + 950, 't1', 'resp_1', first),
        item(T + 1500, 't1', commandExecution('exec-1', 'ls | wc -l', 'completed', { aggregated_output: '42\n', exit_code: 0 })),
        responseItem(T + 1501, { type: 'custom_tool_call_output', call_id: 'call_1', output: '42' }),
        tokenCount(T + 1502, first, first),
        item(T + 2400, 't1', agentMessage('msg_2', 'There are **42** files.')),
        usageRecord(T + 2450, 't1', 'resp_2', second),
        // Said twice in the file, it is still one answer of the model.
        usageRecord(T + 2451, 't1', 'resp_2', second),
        tokenCount(T + 2460, second, tokens(31_031, 15_428, 15_528, 113)),
        taskComplete(T + 2500, 't1', 2490, 'There are **42** files.'),
      ]),
    ];
    const { turns, entries } = build(lines).snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'text', 'tool', 'text'], 'the model\'s own items say nothing a second time');
    assert.equal(turns.length, 1);
    const [only] = turns;
    assert.deepEqual(only?.usage, { input: 3 + 72, cacheRead: 15_428, cacheWrite: 15_528, output: 113, calls: 2 }, 'what was read from the cache and written to it are parts of the input');
    assert.deepEqual([only?.model, only?.effort, only?.durationMs, only?.interrupted], ['gpt-6.2-sol', 'low', 2490, false]);
    assert.deepEqual([only?.startedAt, only?.endedAt], [T + 10, T + 2500]);
    const tool = entries.find((e) => e.kind === 'tool');
    assert.deepEqual(tool?.kind === 'tool' && [tool.name, tool.summary, tool.state], ['shell', 'ls | wc -l', 'done']);
    assert.equal(entries[0]?.kind === 'prompt' && entries[0].text, 'How many files are there?');
    assert.equal(entries.at(-1)?.kind === 'text' && (entries.at(-1) as { text: string }).text, 'There are **42** files.');
    assert.deepEqual(latestWords(entries), { prompt: 'How many files are there?', promptAt: T + 14, answer: 'There are 42 files.' });
  });

  test('a command the user refused, and the turn cut short with it', () => {
    const lines = turn(T, 't1', 'Write the note', [
      item(T + 500, 't1', commandExecution('exec-1', 'printf hello > note.txt', 'declined')),
      responseItem(T + 501, { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<turn_aborted>The user interrupted the turn.</turn_aborted>' }] }),
      turnAborted(T + 600, 't1', 590),
    ]);
    const { turns, entries } = build(lines).snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'tool', 'notice:interrupted']);
    const tool = entries[1];
    assert.deepEqual(tool?.kind === 'tool' && [tool.summary, tool.state], ['printf hello > note.txt', 'denied']);
    assert.deepEqual([turns[0]?.interrupted, turns[0]?.durationMs], [true, 590]);
  });

  test('a turn that failed says what Codex was told, and the next turn is a turn of its own', () => {
    const lines = [
      ...turn(T, 't1', 'Hello', [taskComplete(T + 300, 't1', 290, null, { message: 'The model `nope` does not exist or you do not have access to it.', codex_error_info: 'model_not_found' })]),
      ...turn(T + 1000, 't2', 'Hello again', [item(T + 1500, 't2', agentMessage('msg_1', 'Hello.')), taskComplete(T + 1600, 't2', 590, 'Hello.')]),
    ];
    const { turns, entries } = build(lines).snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'notice:api_error', 'prompt', 'text']);
    const notice = entries[1];
    assert.equal(notice?.kind === 'notice' && notice.text, 'The model `nope` does not exist or you do not have access to it.');
    assert.deepEqual(
      entries.map((e) => e.turn),
      [0, 0, 1, 1],
    );
    assert.deepEqual(turns.map((t) => t.durationMs), [290, 590]);
  });

  test('what else a turn holds: thinking, a plan, a file changed, a tool of a server, a search, a sub-agent', () => {
    const lines = turn(T, 't1', 'Do it all', [
      item(T + 10, 't1', { type: 'Reasoning', id: 'rs_1', summary_text: ['Thinking about it.'], raw_content: ['Longer thought.'] }),
      item(T + 20, 't1', { type: 'Plan', id: 'plan_1', text: '1. Look\n2. Change' }),
      item(T + 30, 't1', {
        type: 'FileChange',
        id: 'patch_1',
        changes: { [`${CWD}/src/a.ts`]: { type: 'update', unified_diff: '@@ -1,2 +1,2 @@\n one\n-two\n+2\n', move_path: null }, [`${CWD}/b.txt`]: { type: 'add', content: 'new\nfile' }, '/elsewhere/c.txt': { type: 'delete', content: 'gone' } },
        status: 'completed',
      }),
      item(T + 40, 't1', { type: 'McpToolCall', id: 'mcp_1', server: 'docs', tool: 'search', arguments: { query: 'paste burst', limit: 3 }, status: 'failed', error: { message: 'timed out' } }),
      item(T + 50, 't1', { type: 'WebSearch', id: 'ws_1', query: 'osc 7501' }),
      item(T + 60, 't1', { type: 'CollabAgentToolCall', id: 'collab_1', tool: 'spawn_agent', prompt: 'Review the change\nand report.', status: 'inProgress' }),
      item(T + 70, 't1', { type: 'DynamicToolCall', id: 'dyn_1', tool: 'lookup', arguments: { name: 'x' }, status: 'completed' }),
      item(T + 80, 't1', { type: 'SomethingNew', id: 'new_1' }),
    ]);
    const builder = build(lines);
    const { entries } = builder.snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'thinking', 'text', 'tool', 'tool', 'tool', 'agent', 'tool'], 'an item of a kind it does not know is left out');
    assert.equal(entries[1]?.kind === 'thinking' && entries[1].chars, 'Thinking about it.'.length + 'Longer thought.'.length);
    const tools = entries.filter((e) => e.kind === 'tool').map((e) => e.kind === 'tool' && [e.name, e.summary, e.state]);
    assert.deepEqual(tools, [
      ['patch', 'src/a.ts, b.txt, /elsewhere/c.txt', 'done'],
      ['docs.search', 'paste burst', 'error'],
      ['web_search', 'osc 7501', 'done'],
      ['lookup', 'x', 'done'],
    ]);
    const agent = entries.find((e) => e.kind === 'agent');
    assert.deepEqual(agent?.kind === 'agent' && [agent.agentType, agent.description, agent.state, agent.agentId], ['agent', 'Review the change …', 'running', null], 'a sub-agent the call names none of');

    // Opened, each shows what its line holds.
    const lineOf = (id: string) => lines.find((l) => (l.payload.item as { id?: string } | undefined)?.id === id);
    const detail = (id: string) => builder.detail(entries.find((e) => e.id === `s0-${id}`)!, [lineOf(id)]);
    assert.deepEqual(detail('patch_1'), {
      input: { files: [`update ${CWD}/src/a.ts`, `add ${CWD}/b.txt`, 'delete /elsewhere/c.txt'] },
      patch: [
        { oldStart: 1, newStart: 1, lines: [' one', '-two', '+2'] },
        { oldStart: 0, newStart: 1, lines: ['+new', '+file'] },
      ],
      truncated: false,
    });
    assert.deepEqual(detail('mcp_1'), { input: { query: 'paste burst', limit: 3 }, text: 'timed out', truncated: false });
    assert.deepEqual(detail('rs_1'), { text: 'Thinking about it.\n\nLonger thought.', truncated: false });
    assert.deepEqual(detail('plan_1'), { text: '1. Look\n2. Change', truncated: false });
  });

  test('a command opened shows what ran and what it printed', () => {
    const line = item(T, 't1', commandExecution('exec-1', 'pnpm test', 'failed', { aggregated_output: 'x'.repeat(250_000), exit_code: 1 }));
    const builder = build([taskStarted(T - 1, 't1'), line]);
    const [entry] = builder.snapshot().entries;
    assert.deepEqual(entry?.kind === 'tool' && [entry.summary, entry.state], ['pnpm test', 'error']);
    const detail = builder.detail(entry!, [line]);
    assert.deepEqual(detail.input, { command: 'pnpm test', exit_code: 1 });
    assert.deepEqual([detail.text?.length, detail.truncated], [200_000, true], 'a long output is cut, and said to be');
    // A command Codex could make nothing of is the line its shell was given.
    const raw = { type: 'CommandExecution', id: 'exec-2', command: ['powershell.exe', '-Command', 'Get-ChildItem'], status: 'completed' };
    assert.deepEqual(codexEntryDetail(entry!, [item(T, 't1', raw)]).input, { command: 'Get-ChildItem' });
  });

  test('a sub-agent it started is a block linked to its conversation, in the state the calls since say', () => {
    const ada = { thread: threadAt(T, 1), nickname: 'Ada', role: 'explorer' };
    const bo = { thread: threadAt(T, 2), nickname: 'Bo' };
    const spawnAda = item(T + 10, 't1', agentCall('call-1', 'spawn_agent', THREAD, [ada], { [ada.thread]: 'pending_init' }, { prompt: 'Look around\nand report.', model: 'gpt-6.2-sol', reasoning_effort: 'low' }));
    const lines = turn(T, 't1', 'Ask them', [
      spawnAda,
      item(T + 20, 't1', agentCall('call-2', 'spawn_agent', THREAD, [bo], { [bo.thread]: 'running' }, { prompt: 'Do the work.' })),
      // One that could not be started names no thread.
      item(T + 30, 't1', { ...agentCall('call-3', 'spawn_agent', THREAD, [], {}, { prompt: 'Too many.' }), status: 'failed' }),
      item(T + 40, 't1', agentCall('call-4', 'wait', THREAD, [ada], { [ada.thread]: { completed: 'Looked.' } })),
    ]);
    const builder = build(lines);
    const blocks = () => builder.snapshot().entries.filter((e) => e.kind === 'agent').map((e) => e.kind === 'agent' && [e.agentType, e.description, e.state, e.agentId]);
    assert.deepEqual(blocks(), [
      ['Ada [explorer]', 'Look around …', 'done', ada.thread],
      ['Bo', 'Do the work.', 'running', bo.thread],
      ['agent', 'Too many.', 'error', null],
    ]);
    const wait = builder.snapshot().entries.find((e) => e.kind === 'tool');
    assert.deepEqual(wait?.kind === 'tool' && [wait.name, wait.state], ['wait', 'done'], 'the other calls are tools');
    const ada0 = builder.snapshot().entries.find((e) => e.kind === 'agent')!;
    assert.deepEqual(builder.detail(ada0, [spawnAda]), { input: 'Look around\nand report.', truncated: false }, 'opened, what it was asked');

    // Closed once it was done, it stays done; the notice of an end comes between turns as well.
    build([item(T + 50, 't1', agentCall('call-5', 'close_agent', THREAD, [ada], { [ada.thread]: 'shutdown' })), agentNotice(T + 60, bo.thread, { errored: 'boom' }), taskComplete(T + 70, 't1', 70, 'Asked.'), agentNotice(T + 900, 'someone-else', { completed: null })], builder);
    assert.deepEqual(blocks().map((block) => block && block[2]), ['done', 'error', 'error']);
    assert.equal(builder.snapshot().turns[0]?.endedAt, T + 70, 'a notice after the turn is no part of it');
  });

  test("a sub-agent's own conversation leaves out the copy of its starter's it was given", () => {
    const meta = subagentMeta(T, threadAt(T, 3), THREAD, { nickname: 'Bo' }, 3);
    const lines = numbered([meta, item(T + 1, 't0', userMessage('copied', 'What the starter was asked')), item(T + 2, 't0', agentMessage('copied-answer', 'What the starter said')), ...turn(T + 10, 't1', 'Do the work.', [item(T + 20, 't1', agentMessage('a1', 'Done.'))])]);
    const { entries } = build(lines).snapshot();
    assert.deepEqual(entries.map((e) => (e.kind === 'prompt' || e.kind === 'text' ? e.text : e.kind)), ['Do the work.', 'Done.']);
  });

  test("one of Codex's second kind is a block named by its task; its report is an entry of its own, which the block opens to", () => {
    const scout = threadAt(T, 4);
    const quick = threadAt(T, 5);
    const started = item(T + 10, 't1', activityItem('call-a', 'started', scout, '/root/scout'));
    const report = agentMessageLine(T + 40, 'FINAL_ANSWER', '/root/scout', '/root', 'Looked around.');
    const failed = agentMessageLine(T + 50, 'FINAL_ANSWER', '/root/quick', '/root', 'Agent errored: boom\n\nSay so.');
    const lines = turn(T, 't1', 'Start a team', [
      started,
      // As a thread written the older way has it: an event of its own.
      activityEvent(T + 20, 'started', quick, '/root/quick'),
      item(T + 30, 't1', activityItem('done-a', 'completed', scout, '/root/scout')),
      report,
      failed,
      item(T + 60, 't1', agentMessage('a1', 'One looked, one failed.')),
      taskComplete(T + 70, 't1', 70, 'One looked, one failed.'),
    ]);
    const builder = build(lines);
    const { entries, turns } = builder.snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'agent', 'agent', 'task', 'task', 'text']);
    assert.deepEqual(
      entries.filter((e) => e.kind === 'agent' || e.kind === 'task').map((e) => (e.kind === 'agent' || e.kind === 'task') && [e.kind, e.description, e.state, e.agentId]),
      [
        ['agent', 'scout', 'done', scout],
        ['agent', 'quick', 'error', quick],
        ['task', 'scout', 'done', scout],
        ['task', 'quick', 'error', quick],
      ],
    );
    assert.equal(turns.length, 1, 'a report is part of the turn it came in');
    // Opened: what it was started as, and its report; the report alone.
    const block = entries.find((e) => e.kind === 'agent')!;
    assert.deepEqual(builder.sources.get(block.id)?.lines.length, 2, 'its start and its report');
    assert.deepEqual(builder.detail(block, [started, report]), { input: { agent: '/root/scout', model: 'gpt-6.2-sol', reasoning_effort: 'low' }, text: 'Looked around.', truncated: false });
    assert.deepEqual(builder.detail(entries.filter((e) => e.kind === 'task')[1]!, [failed]), { text: 'Agent errored: boom\n\nSay so.', truncated: false });

    // A report after the turn is no part of its time.
    build([agentMessageLine(T + 900, 'FINAL_ANSWER', '/root/late', '/root', 'Late.')], builder);
    assert.equal(builder.snapshot().turns[0]?.endedAt, T + 70);
  });

  test("a message from another agent is a prompt from it where its words are plain; a sealed one, or one to another agent, shows nothing", () => {
    const own = threadAt(T, 6);
    const lines = numbered([
      teammateMeta(T, own, THREAD, 'Hypatia', '/root/scout/deeper', 4),
      sessionMeta(T, CWD, { id: THREAD }),
      item(T + 1, 't0', userMessage('copied', 'What the starter was asked')),
      turnAborted(T + 2, 't0', 0),
      taskStarted(T + 10, 't1'),
      agentMessageLine(T + 11, 'NEW_TASK', '/root/scout', '/root/scout/deeper', null),
      agentMessageLine(T + 12, 'MESSAGE', '/root/scout', '/root/scout/deeper', 'Also look at the tests.'),
      agentMessageLine(T + 13, 'MESSAGE', '/root/scout', '/root/someone', 'Not for it.'),
      item(T + 20, 't1', agentMessage('a1', 'Looked deeper.')),
      taskComplete(T + 30, 't1', 20, 'Looked deeper.'),
    ]);
    const builder = build(lines);
    const { entries, turns } = builder.snapshot();
    assert.deepEqual(
      entries.map((e) => (e.kind === 'prompt' ? [e.from, e.text] : [e.kind])),
      [['/root/scout', 'Also look at the tests.'], ['text']],
    );
    assert.deepEqual([turns.length, turns[0]?.interrupted], [1, false], 'the copy and its turn cut short are not its own');
    assert.deepEqual(builder.detail(entries[0]!, [lines[6]]), { text: 'Also look at the tests.', truncated: false });
  });

  test('a prompt with pictures, a long one, and a turn whose start the file does not have', () => {
    const long = 'x'.repeat(30_000);
    const { turns, entries } = build([item(T, 't1', userMessage('u1', 'Look at this', 2)), item(T + 1, 't1', userMessage('u2', long))]).snapshot();
    assert.equal(turns.length, 1, 'a prompt with no turn before it starts one');
    const [seen, cutShort] = entries;
    assert.deepEqual(seen?.kind === 'prompt' && [seen.text, seen.images, seen.truncated], ['Look at this', 2, false]);
    assert.deepEqual(cutShort?.kind === 'prompt' && [cutShort.text.length, cutShort.truncated], [20_000, true]);
  });

  test('a conversation made shorter is marked where it was', () => {
    const { entries } = build([...turn(T, 't1', 'Go on', []), { timestamp: new Date(T + 50).toISOString(), type: 'compacted', payload: { message: 'Summary of the conversation so far.' } }]).snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'notice:compacted']);
  });

  test('a file of an older Codex: its messages as events, and its tokens from the token counts alone', () => {
    const first = tokens(9_000, 0, 0, 40);
    const second = tokens(9_100, 9_000, 0, 25);
    const lines = [
      taskStarted(T, 't1'),
      event(T + 1, 'user_message', { message: 'Hello there', images: [] }),
      event(T + 2, 'agent_reasoning', { text: 'A thought.' }),
      event(T + 3, 'agent_message', { message: 'Hello.' }),
      tokenCount(T + 4, first, first),
      // Said again when only the limits changed: the total is the same, so no answer came.
      tokenCount(T + 5, first, first),
      event(T + 6, 'agent_message', { message: 'Anything else?' }),
      tokenCount(T + 7, second, tokens(18_100, 9_000, 0, 65)),
      taskComplete(T + 8, 't1', 7, 'Anything else?'),
    ];
    const builder = build(lines);
    const { turns, entries } = builder.snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'thinking', 'text', 'text']);
    assert.deepEqual(turns[0]?.usage, { input: 9_000 + 100, cacheRead: 9_000, cacheWrite: 0, output: 65, calls: 2 });
    assert.deepEqual(builder.detail(entries[1]!, [lines[2]]), { text: 'A thought.', truncated: false });
    assert.deepEqual(builder.detail(entries[2]!, [lines[3]]), { text: 'Hello.', truncated: false });
    assert.equal(codexAnswerText(lines[3]), 'Hello.');
  });

  test('after /new the conversation goes on in another file, marked where the first ended', () => {
    const builder = new CodexConversationBuilder();
    builder.startSegment(0, T);
    build([sessionMeta(T, CWD), ...turn(T + 1, 't1', 'First', [usageRecord(T + 5, 't1', 'resp_1', tokens(100, 0, 0, 10)), item(T + 6, 't1', agentMessage('msg_1', 'One.'))])], builder);
    builder.startSegment(1, T + 1000);
    // The other thread's ids may be the same words: an entry is its file's.
    build([sessionMeta(T + 1000, '/work/other'), ...turn(T + 1001, 't1', 'Second', [tokenCount(T + 1005, tokens(50, 0, 0, 5), tokens(50, 0, 0, 5)), item(T + 1006, 't1', agentMessage('msg_1', 'Two.'))])], builder);
    const { turns, entries } = builder.snapshot();
    assert.deepEqual(kinds(entries), ['prompt', 'text', 'notice:cleared', 'prompt', 'text']);
    assert.deepEqual(turns.map((t) => [t.segment, t.usage.calls, t.usage.output]), [
      [0, 1, 10],
      // Where the first ended is a place of its own, as after Claude's /clear.
      [1, 0, 0],
      [1, 1, 5],
    ]);
    assert.equal(new Set(entries.map((e) => e.id)).size, entries.length);
  });

  test('what changed since it was last asked for is all that is told again', () => {
    const builder = build(turn(T, 't1', 'Go', []));
    assert.deepEqual(kinds(builder.takeChanges()?.entries ?? []), ['prompt']);
    assert.equal(builder.takeChanges(), null);
    build([item(T + 10, 't1', agentMessage('msg_1', 'Done.')), taskComplete(T + 11, 't1', 11, 'Done.')], builder);
    const changes = builder.takeChanges();
    assert.deepEqual([kinds(changes?.entries ?? []), changes?.turns.map((t) => t.durationMs)], [['text'], [11]]);
  });

  test('records that are no records, or of kinds it does not know, change nothing', () => {
    const builder = build([null, 7, 'text', [], {}, { type: 'event_msg' }, { type: 'event_msg', payload: { type: 'exec_approval_request' } }, { type: 'world_state', payload: { full: true } }, { type: 'event_msg', payload: { type: 'item_completed', item: 'x' } }, { type: 'event_msg', payload: { type: 'task_complete' } }]);
    assert.deepEqual(builder.snapshot(), { turns: [], entries: [] });
  });

  test('an answer is an agent message with something in it', () => {
    assert.equal(codexAnswerText(item(T, 't1', agentMessage('m', '  The answer.  '))), 'The answer.');
    assert.equal(codexAnswerText(item(T, 't1', agentMessage('m', '   '))), null);
    assert.equal(codexAnswerText(item(T, 't1', userMessage('u', 'A prompt'))), null);
    assert.equal(codexAnswerText(responseItem(T, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Raw.' }] })), null, 'the model\'s own item is not read');
    assert.equal(codexAnswerText(null), null);
  });
});
