import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { agentLabel, CodexAgents } from '../src/codex/agents';
import { agentStateWord, RolloutFollower } from '../src/codex/rollout';
import {
  activityEvent,
  activityItem,
  agentCall,
  agentNotice,
  dayFolders,
  item,
  jsonl,
  numbered,
  rolloutName,
  sessionMeta,
  subagentMeta,
  taskComplete,
  taskStarted,
  teammateMeta,
  threadAt,
  tokenCount,
  tokens,
  turnAborted,
  turnContext,
  type RolloutLine,
} from './fixtures/rollout';

const home = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-codex-agents-'));
after(() => rmSync(home, { recursive: true, force: true }));

// The session's process began a minute before its records: what they say of then is of this process.
const T = Date.now();
const SINCE = T - 60_000;
let serial = 0;

/** The file of a thread, in the folder of the day its id says, with these lines; its path. */
function file(id: string, began: number, lines: RolloutLine[]): string {
  const folder = path.join(home, 'sessions', ...dayFolders(began));
  mkdirSync(folder, { recursive: true });
  const at = path.join(folder, rolloutName(began, id));
  writeFileSync(at, jsonl(lines));
  return at;
}
const append = (at: string, lines: RolloutLine[]) => appendFileSync(at, jsonl(lines));

/** A session's own conversation, its file and the follower its observer has of it. */
function session(lines: RolloutLine[]) {
  const id = threadAt(T, (serial += 1));
  const at = file(id, T, [sessionMeta(T, '/work/shop', { id, session_id: id }), ...lines]);
  return { id, at, follower: new RolloutFollower(at) };
}

const spawn = (ms: number, sender: string, ref: { thread: string; nickname?: string; role?: string }, prompt: string, states: Record<string, unknown> = { [ref.thread]: 'pending_init' }) =>
  item(ms, 'turn-1', agentCall(`call-${(serial += 1)}`, 'spawn_agent', sender, [ref], states, { prompt, model: 'gpt-6.2-sol', reasoning_effort: 'low' }));

async function read(agents: CodexAgents, main: RolloutFollower) {
  await main.read();
  return agents.read(main);
}
const shown = (agents: CodexAgents) => agents.agents.map((a) => [a.agentType, a.parentId, a.state]);

describe("a Codex session's sub-agents", () => {
  test('what Codex calls one: its nickname, and its role in brackets', () => {
    assert.equal(agentLabel('Ada', 'explorer'), 'Ada [explorer]');
    assert.equal(agentLabel('Ada', null), 'Ada');
    assert.equal(agentLabel(null, 'worker'), 'worker');
    assert.equal(agentLabel(null, null), 'agent');
  });

  test("a state Codex reports is at work or no longer, a word or an object named by it", () => {
    assert.deepEqual(['pending_init', 'running'].map(agentStateWord), ['running', 'running']);
    assert.deepEqual(['interrupted', 'shutdown', 'not_found', { completed: 'ok' }, { completed: null }, { errored: 'boom' }].map(agentStateWord), Array(6).fill('stopped'));
    assert.deepEqual(['later', 7, null, {}].map(agentStateWord), [null, null, null, null]);
  });

  test('one is listed from the call that started it, then by the file of its own conversation', async () => {
    const ada = threadAt(T + 100, (serial += 1));
    const bo = threadAt(T + 110, (serial += 1));
    const main = session([taskStarted(T + 50, 'turn-1'), spawn(T + 100, 'x', { thread: ada, nickname: 'Ada', role: 'explorer' }, 'Look around\nand report.'), spawn(T + 110, 'x', { thread: bo }, 'Do the work.')]);
    const agents = new CodexAgents(home, SINCE);
    assert.equal(await read(agents, main.follower), true);
    assert.deepEqual(agents.agents[0], {
      id: ada,
      parentId: null,
      agentType: 'Ada [explorer]',
      description: 'Look around …',
      state: 'running',
      tool: null,
      asking: false,
      model: 'gpt-6.2-sol',
      tokens: null,
      startedAt: T + 100,
      endedAt: null,
      transcriptPath: null,
    }, 'what the call said, until its own file is there');
    assert.deepEqual(shown(agents), [['Ada [explorer]', null, 'running'], ['agent', null, 'running']], 'one the call names nothing of');
    assert.equal(agents.busy, true);

    // Its own file, with its first turn: what it runs with, the tokens it took.
    const own = file(ada, T + 100, [subagentMeta(T + 120, ada, main.id, { nickname: 'Ada', role: 'explorer' }), taskStarted(T + 130, 'sub-1'), turnContext(T + 131, 'sub-1', 'gpt-6.2-mini'), tokenCount(T + 300, tokens(9000, 0, 9000, 30), tokens(9000, 0, 9000, 30))]);
    assert.equal(await read(agents, main.follower), true);
    assert.deepEqual([agents.agents[0]?.transcriptPath, agents.agents[0]?.model, agents.agents[0]?.tokens, agents.agents[0]?.state], [own, 'gpt-6.2-mini', 9030, 'running']);
    assert.equal(await read(agents, main.follower), false, 'nothing new, nothing changed');

    // Its turn ended: when, its file says; the notice that comes after says nothing more.
    append(own, [taskComplete(T + 500, 'sub-1', 370, 'Looked.')]);
    append(main.at, [agentNotice(T + 520, ada, { completed: 'Looked.' })]);
    await read(agents, main.follower);
    assert.deepEqual([agents.agents[0]?.state, agents.agents[0]?.endedAt], ['stopped', T + 500]);

    // One with no file of its own yet: the notice says it ended, and when.
    append(main.at, [agentNotice(T + 600, bo, { errored: 'boom' })]);
    await read(agents, main.follower);
    assert.deepEqual([agents.agents[1]?.state, agents.agents[1]?.endedAt], ['stopped', T + 600]);
    assert.equal(agents.busy, false);

    // Given more to do (send_input), it works again: a turn of its own began after its last ended.
    append(own, [taskStarted(T + 700, 'sub-2')]);
    await read(agents, main.follower);
    assert.deepEqual([agents.agents[0]?.state, agents.agents[0]?.endedAt], ['running', null]);
  });

  test('one a sub-agent started is under it; a copy of its starter\'s conversation is not its own', async () => {
    const ada = threadAt(T + 100, (serial += 1));
    const bo = threadAt(T + 110, (serial += 1));
    const cy = threadAt(T + 200, (serial += 1));
    const main = session([taskStarted(T + 50, 'turn-1'), spawn(T + 100, 'x', { thread: ada, nickname: 'Ada' }, 'Look around.'), spawn(T + 110, 'x', { thread: bo, nickname: 'Bo' }, 'Do the work.')]);
    file(ada, T + 100, [subagentMeta(T + 120, ada, main.id, { nickname: 'Ada' }), taskStarted(T + 130, 'sub-1'), spawn(T + 200, ada, { thread: cy, nickname: 'Cy' }, 'Look closer.')]);
    // Bo was given the conversation so far: the copy, Ada's start among it, comes first.
    file(
      bo,
      T + 110,
      numbered([
        subagentMeta(T + 115, bo, main.id, { nickname: 'Bo' }, 4),
        taskStarted(T + 116, 'turn-1'),
        spawn(T + 116, 'x', { thread: ada, nickname: 'Ada' }, 'Look around.'),
        turnContext(T + 116, 'turn-1', 'gpt-6.2-copied'),
        taskStarted(T + 140, 'sub-2'),
        taskComplete(T + 400, 'sub-2', 260, 'Done.'),
      ]),
    );
    // Ada is done by what the session's own file says; the copy says she has just begun.
    append(main.at, [agentNotice(T + 300, ada, { completed: 'Looked.' })]);
    const agents = new CodexAgents(home, SINCE);
    await read(agents, main.follower);
    assert.deepEqual(shown(agents), [
      ['Ada', null, 'stopped'],
      ['Bo', null, 'stopped'],
      ['Cy', ada, 'running'],
    ]);
    assert.deepEqual([agents.agents[1]?.model, agents.agents[1]?.endedAt], ['gpt-6.2-sol', T + 400], "what the copy says of the model is the starter's");
  });

  test("one of Codex's second kind: started and ended by its starter's items, named by the name of its task and by its own file", async () => {
    const scout = threadAt(T + 100, (serial += 1));
    const quick = threadAt(T + 110, (serial += 1));
    // The second one's start as a thread written the older way has it: an event of its own.
    const main = session([taskStarted(T + 50, 'turn-1'), item(T + 100, 'turn-1', activityItem('call-a', 'started', scout, '/root/scout')), activityEvent(T + 110, 'started', quick, '/root/quick')]);
    const agents = new CodexAgents(home, SINCE);
    await read(agents, main.follower);
    assert.deepEqual(
      agents.agents.map((a) => [a.agentType, a.description, a.state, a.model, a.startedAt]),
      [
        ['scout', 'scout', 'running', 'gpt-6.2-sol', T + 100],
        ['quick', 'quick', 'running', 'gpt-6.2-sol', T + 110],
      ],
      'until its own file is there, the name its task was given',
    );

    // Its own file says what Codex calls it; the copy of its starter's history it begins with is not its own.
    file(
      scout,
      T + 100,
      numbered([
        teammateMeta(T + 101, scout, main.id, 'Schrodinger', '/root/scout', 4),
        sessionMeta(T + 101, '/work/shop', { id: main.id, session_id: main.id }),
        turnContext(T + 101, 'turn-1', 'gpt-6.2-copied'),
        turnAborted(T + 101, 'turn-1', 0),
        taskStarted(T + 102, 'sub-1'),
      ]),
    );
    await read(agents, main.follower);
    assert.deepEqual(
      agents.agents.map((a) => [a.agentType, a.description, a.state, a.model]),
      [
        ['Schrodinger', 'scout', 'running', 'gpt-6.2-sol'],
        ['quick', 'quick', 'running', 'gpt-6.2-sol'],
      ],
      "what the copy says of the model is its starter's",
    );

    // Completed and interrupted, by its starter's items: its own file has not said so yet.
    append(main.at, [item(T + 400, 'turn-1', activityItem('done-a', 'completed', scout, '/root/scout')), item(T + 410, 'turn-1', activityItem('cut-b', 'interrupted', quick, '/root/quick'))]);
    await read(agents, main.follower);
    assert.deepEqual(agents.agents.map((a) => [a.state, a.endedAt]), [['stopped', T + 400], ['stopped', T + 410]]);
    assert.equal(agents.busy, false);

    // Sent more: whether that starts a turn of it, its own file says.
    append(main.at, [item(T + 500, 'turn-1', activityItem('more-a', 'interacted', scout, '/root/scout'))]);
    await read(agents, main.follower);
    assert.equal(agents.agents[0]?.state, 'stopped');
  });

  test('none runs from before the process began, nor after it ended', async () => {
    const old = threadAt(SINCE - 10_000, (serial += 1));
    const now = threadAt(T + 100, (serial += 1));
    const main = session([spawn(SINCE - 10_000, 'x', { thread: old, nickname: 'Old' }, 'Before.'), spawn(T + 100, 'x', { thread: now, nickname: 'Now' }, 'Now.')]);
    const agents = new CodexAgents(home, SINCE);
    await read(agents, main.follower);
    assert.deepEqual(shown(agents), [['Old', null, 'stopped'], ['Now', null, 'running']], 'taken up again, what ran in the process before runs no longer');
    assert.equal(agents.agents[0]?.endedAt, SINCE - 10_000, 'when it was last heard of');
    assert.equal(agents.ended(T + 900), true);
    assert.deepEqual([agents.agents[1]?.state, agents.agents[1]?.endedAt], ['stopped', T + 900]);
    assert.equal(agents.ended(T + 950), false, 'told once');
  });
});
