import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { CliStatus, ConversationServerMessage, LatestWords, SessionInfo } from '@agenthouse/protocol';
import { askSessions, listedActivity, listedSessions, listedStatus } from '../src/claude/sessions';
import { turnEnded } from '../src/claude/status';
import { latestRun, projectDir, transcriptFile } from '../src/claude/transcript';
import { childEnv } from '../src/shared/child-env';
import { appSettingsFile } from '../src/web/app-settings';
import { EnvService } from '../src/web/doctor';
import { ExternalSessions } from '../src/web/external';
import { claudeListCommand } from '../src/web/manager';
import { assistant, interrupt, jsonl, noise, prompt, system, text, toolResult, toolUse } from './fixtures/transcript';
import { eventually, fakeAgentPath, installFakeClaude, login, openSocket, request, sleep, startServer, waitFor, type TestServer } from './helpers';

// Transcripts are looked for under Claude's config folder: a temporary one, never ~/.claude.
const config = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-claude-config-'));
process.env.CLAUDE_CONFIG_DIR = config;
const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-external-'));

after(() => {
  rmSync(config, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

const folder = (name: string) => path.join(scratch, name);
/** An entry as `claude agents --json` prints it. */
const listed = (extra: Record<string, unknown> = {}) => ({ pid: 4242, cwd: folder('shop'), kind: 'interactive', startedAt: 1_794_000_000_000, sessionId: randomUUID(), name: 'shop-14', status: 'idle', ...extra });
/** Writes a conversation where Claude would: one prompt and its answer. */
function writeTranscript(file: string, asked: string, answered: string, extra: Record<string, unknown> = {}): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, jsonl([prompt(asked), assistant(`msg-${randomUUID()}`, text(answered), undefined, extra)]));
}

describe("Claude Code's own list of sessions", () => {
  test('an entry is taken when it says whose it is; what else it says is used only where it can be', () => {
    assert.equal(listedSessions({ sessions: [] }), null, 'not a list');
    assert.equal(listedSessions('[]'), null);
    const good = listed({ waitingFor: 'permission prompt', status: 'waiting' });
    const taken = listedSessions([good, listed({ pid: '12' }), listed({ pid: 1.5 }), listed({ pid: 0 }), null, 'text']);
    assert.equal(taken?.length, 1, 'no process id, no session');
    assert.deepEqual(taken?.[0], { pid: 4242, sessionId: good.sessionId, cwd: folder('shop'), name: 'shop-14', startedAt: 1_794_000_000_000, status: 'waiting', waitingFor: 'permission prompt' });
    // The id of a conversation names a file and the folder is opened: neither is taken as it comes.
    const odd = listedSessions([listed({ sessionId: '../../x' }), listed({ sessionId: undefined }), listed({ cwd: 'relative/folder' }), listed({ cwd: 7 })]);
    assert.deepEqual(odd?.map((entry) => [entry.sessionId === null, entry.cwd === null]), [[true, false], [true, false], [false, true], [false, true]]);
    // What is missing or not what it should be is left empty; a name is no longer than a line.
    const bare = listedSessions([listed({ name: 7, startedAt: 'yesterday', status: null }), listed({ name: 'n'.repeat(500) })]);
    assert.deepEqual([bare?.[0]?.name, bare?.[0]?.startedAt, bare?.[0]?.status, bare?.[0]?.waitingFor], [null, null, null, null]);
    assert.equal(bare?.[1]?.name?.length, 200);
  });

  test('idle, busy and waiting are the statuses AgentHouse shows', () => {
    assert.deepEqual(listedStatus({ status: 'idle', waitingFor: null }, null, 5), { value: 'idle', reason: null, tool: null, error: false, at: 5 });
    assert.equal(listedStatus({ status: 'busy', waitingFor: null }, null, 5).value, 'working');
    // An approval says no more than that; anything else it waits for is said in Claude's words.
    assert.deepEqual(listedStatus({ status: 'waiting', waitingFor: 'permission prompt' }, null, 5), { value: 'awaiting_permission', reason: null, tool: null, error: false, at: 5 });
    assert.deepEqual(listedStatus({ status: 'waiting', waitingFor: 'question' }, null, 5), { value: 'awaiting_input', reason: 'question', tool: null, error: false, at: 5 });
    assert.equal(listedStatus({ status: 'waiting', waitingFor: null }, null, 5).value, 'awaiting_input');
    assert.equal(listedStatus({ status: 'something new', waitingFor: null }, null, 5).value, 'unobserved');
    // Still the same: since when stays.
    const idle = listedStatus({ status: 'idle', waitingFor: null }, null, 5);
    assert.equal(listedStatus({ status: 'idle', waitingFor: null }, idle, 9), idle);
    assert.equal(listedStatus({ status: 'busy', waitingFor: null }, idle, 9).at, 9);
    // Claude calls a session busy while a command or a sub-agent it left in the background runs, though its
    // turn is over and its terminal waits for the user: it rests then, and says why it is listed so.
    const resting = listedStatus({ status: 'busy', waitingFor: null }, null, 5, true);
    assert.deepEqual(resting, { value: 'idle', reason: 'background', tool: null, error: false, at: 5 });
    assert.equal(listedStatus({ status: 'busy', waitingFor: null }, resting, 9, true), resting, 'still the same');
    assert.equal(listedStatus({ status: 'busy', waitingFor: null }, resting, 9, false).value, 'working', 'its next turn');
    // What the list itself says of a session that does nothing or waits stands, whatever its transcript ends with.
    assert.deepEqual(listedStatus({ status: 'idle', waitingFor: null }, null, 5, true), { value: 'idle', reason: null, tool: null, error: false, at: 5 });
    assert.equal(listedStatus({ status: 'waiting', waitingFor: 'permission prompt' }, null, 5, true).value, 'awaiting_permission');
    // The words themselves, as the host reads them too when no hook tells it what its own session does.
    assert.deepEqual(
      [{ status: 'idle' }, { status: 'busy' }, { status: 'waiting', waitingFor: 'permission prompt' }, { status: 'waiting' }, { status: 'gone' }, { status: null }].map(listedActivity),
      ['idle', 'working', 'awaiting_permission', 'awaiting_input', null, null],
    );
  });

  test("a conversation's transcript is in the folder named after its project", () => {
    const cwd = process.platform === 'win32' ? 'C:\\work\\my shop_2' : '/work/my shop_2';
    const expected = process.platform === 'win32' ? 'C--work-my-shop-2' : '-work-my-shop-2';
    assert.equal(projectDir(config, cwd), path.join(config, 'projects', expected));
    assert.equal(transcriptFile(config, cwd, 'abc'), path.join(config, 'projects', expected, 'abc.jsonl'));
  });

  test('the latest answer says which model, effort and version a session runs with', () => {
    assert.deepEqual(latestRun([]), { model: null, effort: null, version: null });
    assert.deepEqual(latestRun([prompt('hello')]), { model: null, effort: null, version: null });
    const records = [
      prompt('first'),
      assistant('m1', text('one'), undefined, { effort: 'high', version: '2.1.300' }),
      prompt('second'),
      { ...assistant('m2', text('two'), undefined, { effort: 'max', version: '2.1.326' }), message: { id: 'm2', model: 'claude-opus-5-5', content: [text('two')] } },
      // What the CLI writes itself (an API error) names no model.
      { ...assistant('m3', text('failed')), message: { id: 'm3', model: '<synthetic>', content: [text('failed')] } },
      'not a record',
    ];
    assert.deepEqual(latestRun(records), { model: 'claude-opus-5-5', effort: 'max', version: '2.1.326' });
  });

  test("the end of a transcript says whether its latest turn is over: only a record's word ends one", () => {
    const calls = (id: string) => ({ ...assistant(`m-${id}`, toolUse(id, 'Bash', { command: 'sleep 45' })), message: { id: `m-${id}`, model: 'claude-haiku-5-5', content: [toolUse(id, 'Bash', { command: 'sleep 45' })], stop_reason: 'tool_use' } });
    const streaming = { ...assistant('m-s', text('so far')), message: { id: 'm-s', model: 'claude-haiku-5-5', content: [text('so far')], stop_reason: null } };
    const local = (content: string, extra: Record<string, unknown> = {}) => prompt(content, extra);
    assert.equal(turnEnded([]), false, 'nothing tells');
    assert.equal(turnEnded([prompt('hello')]), false, 'asked, not answered yet');
    assert.equal(turnEnded([prompt('hello'), assistant('m1', text('Hi.'))]), true, 'an answer that calls no tool');
    assert.equal(turnEnded([prompt('run it'), calls('t1')]), false, 'a tool is called');
    assert.equal(turnEnded([prompt('run it'), calls('t1'), toolResult('t1', 'ok')]), false, 'its result is not the answer');
    assert.equal(turnEnded([prompt('run it'), calls('t1'), toolResult('t1', 'ok'), streaming]), false, 'an answer still being written');
    assert.equal(turnEnded([prompt('run it'), calls('t1'), toolResult('t1', 'ok'), assistant('m2', text('Started.'))]), true);
    assert.equal(turnEnded([prompt('run it'), calls('t1'), interrupt(true)]), true, 'cut short');
    // What the CLI writes after a turn is part of none: its notes, the time the turn took, a summary for whoever was away.
    const after = [system('stop_hook_summary'), system('turn_duration', { durationMs: 4200 }), ...noise().slice(0, 4), system('away_summary', { content: 'What was done.' })];
    assert.equal(turnEnded([prompt('hello'), assistant('m3', text('Hi.')), ...after]), true);
    assert.equal(turnEnded([system('turn_duration', { durationMs: 4200 }), ...after]), true, 'the answer itself is further back than was read');
    // A sub-agent's records are not the conversation's (an older CLI wrote them into the same file).
    assert.equal(turnEnded([prompt('hello'), assistant('m4', text('Hi.')), { ...calls('t2'), isSidechain: true }, { ...toolResult('t2', 'x'), isSidechain: true }]), true);
    // A command or a sub-agent that ends reports in a turn of its own, and so does a prompt set for later.
    assert.equal(turnEnded([prompt('hello'), assistant('m5', text('Hi.')), prompt('<task-notification><task-id>b1</task-id></task-notification>', { origin: { kind: 'task-notification' } })]), false);
    // A slash command the CLI answered itself (/model) starts no turn; one that has printed nothing yet may.
    const caveat = local('<local-command-caveat>Caveat: …</local-command-caveat>', { isMeta: true });
    const model = local('<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>');
    assert.equal(turnEnded([prompt('hello'), assistant('m6', text('Hi.')), caveat, model, local('<local-command-stdout>Set model to haiku</local-command-stdout>')]), true);
    assert.equal(turnEnded([prompt('hello'), assistant('m6', text('Hi.')), caveat, model]), false);
    assert.equal(turnEnded([prompt('hello'), assistant('m6', text('Hi.')), local('<command-name>/review</command-name>'), local('Review the change.', { isMeta: true })]), false, 'a command that is a prompt');
    assert.equal(turnEnded(['not a record', 7, null]), false);
    // Asked of a conversation that was gone on with: only what was written since counts, and what says no time does not.
    const before = [prompt('hello'), assistant('m7', text('Hi.'))];
    const gap = Date.parse(before[1]!.timestamp) + 500;
    assert.equal(turnEnded(before, gap), false, 'a turn from before');
    assert.equal(turnEnded([...before, prompt('again')], gap), false, 'asked since, not answered');
    assert.equal(turnEnded([...before, prompt('again'), assistant('m8', text('Hi again.'))], gap), true);
    assert.equal(turnEnded([...before, prompt('again'), interrupt()], gap), true);
    assert.equal(turnEnded([...before, { type: 'system', subtype: 'turn_duration' }], gap), false);
  });

  test('the test double stands in for the command, with what a check wrote for it', async () => {
    const command = { file: process.execPath, args: [fakeAgentPath, 'agents', '--json'] };
    const own = mkdtempSync(path.join(scratch, 'config-'));
    assert.deepEqual(await askSessions(command, { ...childEnv(), CLAUDE_CONFIG_DIR: own }), [], 'none made up');
    const entry = listed();
    writeFileSync(path.join(own, 'agents.json'), JSON.stringify([entry]));
    assert.deepEqual(await askSessions(command, { ...childEnv(), CLAUDE_CONFIG_DIR: own }), [entry]);
    // A command that fails, or prints something else, gives nothing.
    assert.equal(await askSessions({ file: process.execPath, args: ['-e', 'process.exit(3)'] }, childEnv()), null);
    assert.equal(await askSessions({ file: process.execPath, args: ['-e', 'console.log("no list")'] }, childEnv()), null);
  });
});

describe('sessions started outside AgentHouse', () => {
  /** A watcher of its own for a test, asked by hand: `answer` is what Claude says next. */
  function watcher(own: Array<Partial<SessionInfo>> = []) {
    const state = { answer: [] as unknown, asked: 0, changes: 0, hold: Promise.resolve() };
    const external = new ExternalSessions({
      ask: async () => {
        state.asked += 1;
        // Claude takes its time when a test says so.
        await state.hold;
        return state.answer;
      },
      own: () => own as SessionInfo[],
      configDir: config,
      everyMs: 3_600_000,
    });
    external.on('change', () => (state.changes += 1));
    return { external, state };
  }

  test('one is shown read-only, with what Claude lists and what its transcript says', async () => {
    const { external, state } = watcher();
    const entry = listed({ status: 'busy' });
    const file = transcriptFile(config, entry.cwd, entry.sessionId);
    writeTranscript(file, 'add an index', 'Added.', { effort: 'high', version: '2.1.326' });
    const written = new Date(Date.UTC(2026, 10, 17, 3, 0, 0));
    utimesSync(file, written, written);
    state.answer = [entry];
    external.watch(true);
    await external.ready(5000);
    after(() => external.close());

    const [session] = external.list();
    assert.ok(session);
    assert.equal(external.get(session.id), session);
    assert.equal(session.external, true);
    assert.deepEqual(
      { vendor: session.vendor, title: session.title, cwd: session.cwd, pid: session.pid, state: session.state, screen: session.screen, startedAt: session.startedAt, conversation: session.vendorSessionId },
      { vendor: 'claude', title: 'shop-14', cwd: entry.cwd, pid: 4242, state: 'running', screen: false, startedAt: entry.startedAt, conversation: entry.sessionId },
    );
    assert.deepEqual([session.model, session.effort, session.cli.version], ['claude-haiku-5-5', 'high', '2.1.326']);
    assert.deepEqual(session.transcripts.map((t) => [t.vendorSessionId, t.path]), [[entry.sessionId, file]]);
    // Claude lists it as busy, and its transcript ends with an answer: its turn is over, and it is something
    // it left running that goes on. Since when is not known: its transcript's last line is the closest.
    assert.deepEqual(session.status, { value: 'idle', reason: 'background', tool: null, error: false, at: written.getTime() });
    assert.deepEqual([session.agents, session.tasks, session.schedules, session.invoked], [[], [], [], []]);
    assert.equal(state.changes, 1);

    // The same answer again changes nothing; a new state does, from now on.
    await external.refresh();
    assert.equal(state.changes, 1);
    state.answer = [{ ...entry, status: 'waiting', waitingFor: 'permission prompt' }];
    const asked = Date.now();
    await external.refresh();
    const waiting = external.list()[0];
    assert.equal(waiting?.id, session.id, 'the same session');
    assert.equal(waiting?.status.value, 'awaiting_permission');
    assert.ok((waiting?.status.at ?? 0) >= asked);
    assert.equal(state.changes, 2);

    // Its next answer was given by another model: read again once the transcript has grown.
    writeFileSync(file, readFileSync(file, 'utf8') + jsonl([{ ...assistant('m9', text('More.')), message: { id: 'm9', model: 'claude-opus-5-5', content: [text('More.')] } }]));
    await external.refresh();
    assert.equal(external.list()[0]?.model, 'claude-opus-5-5');

    // It ended: gone at the next answer.
    state.answer = [];
    await external.refresh();
    assert.deepEqual(external.list(), []);
    assert.equal(external.get(session.id), undefined);
  });

  test('one Claude lists as busy is at work while its turn goes on, and rests once its answer has come though something it started still runs', async () => {
    const { external, state } = watcher();
    after(() => external.close());
    const entry = listed({ pid: 81, status: 'busy' });
    const file = transcriptFile(config, entry.cwd, entry.sessionId);
    mkdirSync(path.dirname(file), { recursive: true });
    const more = (records: unknown[]) => writeFileSync(file, readFileSync(file, 'utf8') + jsonl(records));
    const started = toolUse('tb1', 'Bash', { command: 'pnpm start', run_in_background: true });
    // Asked, and a command started in the background: the turn goes on.
    writeFileSync(file, jsonl([prompt('start the app'), { ...assistant('m-b1', started), message: { id: 'm-b1', model: 'claude-haiku-5-5', content: [started], stop_reason: 'tool_use' } }, toolResult('tb1', 'Command running in background with ID: b1')]));
    state.answer = [entry];
    external.watch(true);
    await external.ready(5000);
    assert.deepEqual([external.list()[0]?.status.value, external.list()[0]?.status.reason], ['working', null]);
    // The answer comes and the turn is over. The command runs on, so Claude goes on listing the session as busy.
    more([assistant('m-b2', text('Started.')), system('turn_duration', { durationMs: 3000 })]);
    const answered = Date.now();
    await external.refresh();
    const resting = external.list()[0]?.status;
    assert.deepEqual([resting?.value, resting?.reason], ['idle', 'background']);
    assert.ok((resting?.at ?? 0) >= answered, 'since it was seen to rest');
    await external.refresh();
    assert.equal(external.list()[0]?.status, resting, 'the same while nothing changes');
    // Asked again, it is at work again; its answer, and it rests.
    more([prompt('is it up?')]);
    await external.refresh();
    assert.equal(external.list()[0]?.status.value, 'working');
    more([assistant('m-b3', text('It is.'))]);
    await external.refresh();
    assert.deepEqual([external.list()[0]?.status.value, external.list()[0]?.status.reason], ['idle', 'background']);
    // The command has ended: Claude lists the session as idle, and nothing is said of the background any more.
    state.answer = [{ ...entry, status: 'idle' }];
    await external.refresh();
    assert.deepEqual([external.list()[0]?.status.value, external.list()[0]?.status.reason], ['idle', null]);
  });
  test('one that does not say which conversation it is in or where it runs is not shown, nor one on another machine', async () => {
    const { external, state } = watcher();
    after(() => external.close());
    state.answer = [
      listed({ pid: 60, sessionId: 'not-an-id' }),
      listed({ pid: 61, cwd: 'relative/folder' }),
      // Its notes would be read from there, and Windows sends the user's credentials to such a host.
      listed({ pid: 62, cwd: '\\\\host\\share\\project' }),
      listed({ pid: 63, cwd: '//host/share/project' }),
      listed({ pid: 64 }),
    ];
    external.watch(true);
    await external.ready(5000);
    // Only Windows has such folders: elsewhere `//host/share/project` is the machine's own /host/share/project.
    assert.deepEqual(external.list().map((session) => session.pid), process.platform === 'win32' ? [64] : [63, 64]);
  });

  test('one nobody has asked anything yet has a name, a folder and a state', async () => {
    const { external, state } = watcher();
    after(() => external.close());
    const entry = listed({ pid: 77, name: undefined, cwd: folder('infra'), startedAt: 1_794_000_500_000 });
    state.answer = [entry];
    external.watch(true);
    await external.ready(5000);
    const [session] = external.list();
    assert.equal(session?.title, 'infra', 'its folder stands in for a name');
    assert.deepEqual([session?.model, session?.effort, session?.cli.version], [null, null, null]);
    // Where its transcript will be, once it is asked something: the conversation view waits there.
    assert.deepEqual(session?.transcripts.map((t) => t.path), [transcriptFile(config, entry.cwd, entry.sessionId)]);
    assert.equal(session?.status.at, entry.startedAt, 'idle since it started, for all that is known');
  });

  test('/clear starts a conversation of its own, after the one before', async () => {
    const { external, state } = watcher();
    after(() => external.close());
    const entry = listed({ pid: 78 });
    writeTranscript(transcriptFile(config, entry.cwd, entry.sessionId), 'first', 'One.');
    state.answer = [entry];
    external.watch(true);
    await external.ready(5000);
    const cleared = { ...entry, sessionId: randomUUID() };
    state.answer = [cleared];
    await external.refresh();
    const [session] = external.list();
    assert.equal(external.list().length, 1, 'still one session');
    assert.deepEqual(session?.transcripts.map((t) => t.vendorSessionId), [entry.sessionId, cleared.sessionId]);
    assert.equal(session?.vendorSessionId, cleared.sessionId);
    // What it ran with is the new conversation's to say.
    assert.equal(session?.model, null);
  });

  test("a transcript in another project's folder is found there", async () => {
    const { external, state } = watcher();
    after(() => external.close());
    // Claude names the folder after where the session started; its list says where it is now.
    const entry = listed({ pid: 79, cwd: folder('moved') });
    const actual = path.join(config, 'projects', 'somewhere-else', `${entry.sessionId}.jsonl`);
    writeTranscript(actual, 'where am I', 'Elsewhere.');
    state.answer = [entry];
    external.watch(true);
    await external.ready(5000);
    assert.deepEqual(external.list()[0]?.transcripts.map((t) => t.path), [actual]);
    assert.equal(external.list()[0]?.model, 'claude-haiku-5-5');
  });

  test("AgentHouse's own sessions are in Claude's list too, and are not shown twice", async () => {
    const mine = listed({ pid: 500 });
    const resumedElsewhere = listed({ pid: 501 });
    const endedLongAgo = listed({ pid: 502 });
    const stranger = listed({ pid: 503 });
    const now = Date.now();
    const base = { transcripts: [], exit: null } as Partial<SessionInfo>;
    const { external, state } = watcher([
      { ...base, id: 'a', pid: 500, state: 'running', vendorSessionId: 'something-else' },
      // After /clear its conversation is another one, with the same process.
      { ...base, id: 'b', pid: 9999, state: 'running', vendorSessionId: null, transcripts: [{ vendorSessionId: resumedElsewhere.sessionId, path: 'x', since: 0 }] },
      // An ended one whose process id came around again, or whose conversation was taken up in a terminal: that is a stranger.
      { ...base, id: 'c', pid: 502, state: 'exited', exit: { code: 0, signal: null, at: now - 600_000 }, vendorSessionId: stranger.sessionId },
      // One that ended a moment ago may still be listed.
      { ...base, id: 'd', pid: 504, state: 'exited', exit: { code: 0, signal: null, at: now - 1000 }, vendorSessionId: null },
    ]);
    after(() => external.close());
    state.answer = [mine, resumedElsewhere, endedLongAgo, stranger, listed({ pid: 504 })];
    external.watch(true);
    await external.ready(5000);
    assert.deepEqual(external.list().map((s) => s.pid).sort(), [502, 503]);
  });

  test('an answer that fails now and then leaves them where they are', async () => {
    const { external, state } = watcher();
    after(() => external.close());
    state.answer = [listed({ pid: 80 })];
    external.watch(true);
    await external.ready(5000);
    state.answer = null;
    await external.refresh();
    await external.refresh();
    assert.equal(external.list().length, 1, 'two answers missing');
    await external.refresh();
    assert.deepEqual(external.list(), [], 'three: Claude has no list to give');
    state.answer = 'not a list';
    await external.refresh();
    assert.deepEqual(external.list(), []);
  });

  test('asked only while someone looks; what was known stays until asked again or turned off', async () => {
    const { external, state } = watcher();
    after(() => external.close());
    state.answer = [listed({ pid: 81 })];
    await external.ready(1000);
    assert.equal(state.asked, 0, 'nobody looks');
    external.watch(true);
    external.watch(true);
    await external.ready(5000);
    assert.equal(state.asked, 1, 'at once, and once');
    external.watch(false);
    assert.equal(external.list().length, 1, 'a page that comes back finds it');
    // An answer that comes in after watching stopped is not taken.
    state.answer = [];
    await external.refresh();
    assert.equal(external.list().length, 1);
    // A page that comes back does not wait for Claude again: it gets what was known, and the answer under way puts it right.
    let answerNow = () => {};
    state.hold = new Promise<void>((resolve) => (answerNow = resolve));
    external.watch(true);
    const late = new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 2000).unref());
    assert.equal(await Promise.race([external.ready(60_000).then(() => 'at once'), late]), 'at once');
    assert.equal(external.list().length, 1);
    answerNow();
    await external.refresh();
    assert.deepEqual(external.list(), [], 'put right by the next answer');
    state.hold = Promise.resolve();

    state.answer = [listed({ pid: 82 })];
    await external.refresh();
    const changes = state.changes;
    external.clear();
    assert.deepEqual(external.list(), []);
    assert.equal(state.changes, changes + 1);
  });
});

describe('how often Claude is asked for its list, and which Claude', () => {
  test('while no page shows on a screen it is asked less often, and at once when one shows again', async () => {
    const state = { asked: 0 };
    const external = new ExternalSessions({
      ask: async () => {
        state.asked += 1;
        return [];
      },
      own: () => [],
      configDir: config,
      everyMs: 25,
      unseenEveryMs: 3_600_000,
    });
    after(() => external.close());
    // A page is open and none shows (a tab that loads behind another).
    external.watch(true, false);
    await external.ready(5000);
    assert.equal(state.asked, 1, 'at once all the same: a page gets its first list');
    await sleep(250);
    assert.equal(state.asked, 1, 'and then seldom');
    external.watch(true, true);
    assert.equal(state.asked, 2, 'someone looks: asked at once, not at the next turn');
    assert.ok(await waitFor(() => state.asked >= 5, 5000), 'and at the usual pace from then on');
    // Out of sight again asks nothing by itself, and the pace is the slow one.
    external.watch(true, false);
    await sleep(100);
    const asked = state.asked;
    external.watch(true, false);
    await sleep(250);
    assert.equal(state.asked, asked);
    // Stopped and started, it asks at once whether a page shows or not.
    external.watch(false, false);
    external.watch(true, false);
    assert.equal(state.asked, asked + 1);
  });

  const there = path.join(scratch, 'claude-there');
  const gone = path.join(scratch, 'claude-gone');
  const found = (file: string | null, more: Partial<CliStatus> = {}, version: string | null = '2.1.337', args: string[] = []): CliStatus => ({
    vendor: 'claude',
    installs: file === null ? [] : [{ file, args, shim: file, version, onPath: true }],
    selected: file === null ? null : 0,
    loggedIn: true,
    chosen: null,
    offPath: [],
    ...more,
  });
  /** An environment check that says what it is told to, and keeps what it was asked: `known` is what was found last, `look` a new look at the machine. */
  const check = (known: CliStatus, fresh: CliStatus = known) => {
    const asked: string[] = [];
    return {
      asked,
      known: async () => (asked.push('known'), known),
      cli: async (_vendor: string, refresh = false) => (asked.push(refresh ? 'look' : 'cli'), fresh),
    };
  };

  test('the Claude that was found last is the one asked, with no other look at the machine', async () => {
    writeFileSync(there, '');
    const env = check(found(there));
    assert.deepEqual(await claudeListCommand(env), { file: there, args: ['agents', '--json'] });
    assert.deepEqual(env.asked, ['known']);
    // One that is a script is asked through what runs it.
    assert.deepEqual(await claudeListCommand(check(found(process.execPath, {}, '2.1.337', [there]))), { file: process.execPath, args: [there, 'agents', '--json'] });
  });

  test('when that Claude is gone the machine is looked at once more', async () => {
    writeFileSync(there, '');
    const moved = check(found(gone), found(there));
    assert.deepEqual(await claudeListCommand(moved), { file: there, args: ['agents', '--json'] });
    assert.deepEqual(moved.asked, ['known', 'look']);
    const script = check(found(process.execPath, {}, '2.1.337', [gone]), found(null));
    assert.equal(await claudeListCommand(script), null, 'its script is gone, and no other Claude is there');
    assert.deepEqual(script.asked, ['known', 'look']);
  });

  test('with none found, one from before it had the list, or a chosen file that cannot run, nothing is asked and nothing looked for', async () => {
    writeFileSync(there, '');
    for (const known of [found(null), found(there, {}, '2.1.144'), found(null, { chosen: gone, chosenError: 'gone' })]) {
      const env = check(known);
      assert.equal(await claudeListCommand(env), null);
      assert.deepEqual(env.asked, ['known']);
    }
  });

  test('what was found last stays known however old it is; only a look of its own is a minute old at most', async () => {
    const bin = path.join(scratch, 'known-bin');
    const shim = installFakeClaude(bin, '2.1.337');
    let now = 1_000_000;
    const env = new EnvService(scratch, undefined, undefined, bin, process, () => now);
    const first = await env.known('claude');
    assert.equal(first.installs[first.selected ?? -1]?.version, '2.1.337', 'looked for when it never was');
    // An hour on, the stand-in is gone: known as it was, and a look at the machine says so.
    rmSync(shim);
    now += 3_600_000;
    assert.deepEqual(await env.known('claude'), first);
    assert.equal((await env.cli('claude')).selected, null, 'an old look is made again');
    assert.equal((await env.known('claude')).selected, null, 'and what it found is what is known from then on');
  });
});

describe('sessions started outside AgentHouse, in the web server', () => {
  let app: TestServer;
  let headers: Record<string, string>;
  const state = { answer: [] as unknown, asked: 0 };
  const entry = listed({ pid: 31_337, cwd: folder('served'), name: 'outside' });
  const sessions = async () => (await request(app.port, 'GET', '/api/sessions', { headers })).json as SessionInfo[];

  before(async () => {
    writeTranscript(transcriptFile(config, entry.cwd, entry.sessionId), 'what is the plan', 'Three steps.');
    app = await startServer({
      claudeSessions: async () => {
        state.asked += 1;
        return state.answer;
      },
    });
    headers = { authorization: await login(app), origin: `http://127.0.0.1:${app.port}` };
  });

  after(async () => {
    await app.close();
  });

  test('a page gets them in its first list, and Claude is asked only while a page is open', async () => {
    state.answer = [entry];
    assert.deepEqual(await sessions(), [], 'nobody looks yet');
    assert.equal(state.asked, 0);

    const events = await openSocket(app.port, '/ws/events', headers);
    assert.equal(events.status, 101);
    assert.ok(await waitFor(() => events.messages.some((m) => m.type === 'external'), 5000));
    const first = events.messages.find((m) => m.type === 'sessions');
    const listedThere = (first?.sessions as SessionInfo[]).filter((s) => s.external);
    assert.equal(listedThere.length, 1, 'in the first list, not a later one');
    assert.equal(listedThere[0]?.title, 'outside');
    assert.deepEqual(events.messages.find((m) => m.type === 'external'), { type: 'external', on: true });
    assert.equal(state.asked, 1);

    // The page closes: nobody is asked for on its behalf, and what was known stays for when it comes back.
    events.ws?.close();
    assert.ok(await waitFor(() => events.ws?.readyState === 3, 2000));
    assert.equal((await sessions()).filter((s) => s.external).length, 1);
    const again = await openSocket(app.port, '/ws/events', headers);
    assert.ok(await waitFor(() => again.messages.some((m) => m.type === 'sessions'), 5000));
    assert.equal(state.asked, 2, 'asked again when a page opens');
    again.ws?.close();
  });

  test('a page says when it is no longer on a screen, and Claude is asked at once when it shows again', async () => {
    const events = await openSocket(app.port, '/ws/events', headers);
    assert.ok(await waitFor(() => events.messages.some((m) => m.type === 'external'), 5000));
    const asked = state.asked;
    events.ws?.send(JSON.stringify({ type: 'shown', on: false }));
    events.ws?.send(JSON.stringify({ type: 'shown', on: true }));
    assert.ok(await waitFor(() => state.asked === asked + 1, 3000), 'not at the next turn, seconds away');
    // Said again, or said in a way that is no such message: nothing is asked for it, and the socket stays.
    for (const said of [JSON.stringify({ type: 'shown', on: true }), JSON.stringify({ type: 'shown', on: 'yes' }), JSON.stringify({ type: 'sessions', sessions: [] }), 'not json']) events.ws?.send(said);
    await sleep(400);
    assert.deepEqual([state.asked, events.ws?.readyState], [asked + 1, 1]);
    // Another page that opens counts as shown until it says otherwise: with one page out of sight and one in, the pace is the usual one.
    events.ws?.send(JSON.stringify({ type: 'shown', on: false }));
    await sleep(200);
    const second = await openSocket(app.port, '/ws/events', headers);
    assert.ok(await waitFor(() => state.asked === asked + 2, 3000), 'a page in sight again');
    second.ws?.close();
    events.ws?.close();
    assert.ok(await waitFor(() => events.ws?.readyState === 3 && second.ws?.readyState === 3, 2000));
  });

  test('its conversation is read like any other', async () => {
    const [session] = (await sessions()).filter((s) => s.external);
    assert.ok(session);
    const latest = (await request(app.port, 'GET', `/api/sessions/${session.id}/latest`, { headers })).json as LatestWords;
    assert.equal(latest.prompt, 'what is the plan');
    assert.equal(latest.answer, 'Three steps.');

    const socket = await openSocket(app.port, `/ws/conversation?id=${session.id}`, headers);
    assert.equal(socket.status, 101);
    assert.ok(await waitFor(() => socket.messages.some((m) => m.type === 'reset'), 5000));
    const reset = socket.messages.find((m) => m.type === 'reset') as unknown as ConversationServerMessage;
    assert.deepEqual(reset.entries.map((e) => e.kind), ['prompt', 'text']);
    socket.ws?.close();
    // It has no terminal here.
    assert.equal((await openSocket(app.port, `/ws/session?id=${session.id}`, headers)).status, 404);
  });

  test('what only a session of AgentHouse can do is refused for it', async () => {
    const [session] = (await sessions()).filter((s) => s.external);
    assert.ok(session);
    const created = await request(app.port, 'POST', '/api/sessions', { headers, body: { vendor: 'fake', title: 'own' } });
    const own = created.json as SessionInfo;
    const call = (method: string, route: string, body?: unknown) => request(app.port, method, `/api/sessions/${route}`, { headers, ...(body === undefined ? {} : { body }) });
    const refused = async (reply: Promise<{ status: number; json: unknown }>, status: number, code: string, label: string) => {
      const { status: got, json } = await reply;
      assert.deepEqual([got, (json as { code?: string } | null)?.code], [status, code], label);
    };
    await refused(call('POST', `${session.id}/end`), 409, 'EXTERNAL_SESSION', 'end');
    await refused(call('DELETE', session.id), 409, 'EXTERNAL_SESSION', 'remove');
    await refused(call('POST', `${session.id}/compose`, { text: 'hello' }), 409, 'EXTERNAL_SESSION', 'compose');
    await refused(call('POST', `${session.id}/resume`, {}), 409, 'SESSION_RUNNING', 'resume');
    await refused(call('PUT', `${session.id}/link`, { parentId: own.id }), 400, 'INVALID_REQUEST', 'under a session');
    await refused(call('PUT', `${own.id}/link`, { parentId: session.id }), 400, 'INVALID_REQUEST', 'a session under it');
    assert.equal((await sessions()).filter((s) => s.external).length, 1, 'still listed');
    await call('DELETE', own.id);
  });

  test('turned off, they are gone and Claude is no longer asked; the choice is kept', async () => {
    const events = await openSocket(app.port, '/ws/events', headers);
    assert.ok(await waitFor(() => events.messages.some((m) => m.type === 'external'), 5000));
    const asked = state.asked;

    const off = await request(app.port, 'PUT', '/api/external', { headers, body: { on: false } });
    assert.deepEqual([off.status, off.json], [200, { on: false }]);
    assert.ok(await waitFor(() => events.messages.some((m) => m.type === 'external' && m.on === false), 3000), 'every page hears of it');
    assert.ok(await waitFor(() => (events.messages.filter((m) => m.type === 'sessions').at(-1)?.sessions as SessionInfo[]).every((s) => !s.external), 3000));
    assert.deepEqual((await sessions()).filter((s) => s.external), []);
    assert.equal(JSON.parse(readFileSync(appSettingsFile(app.stateDir), 'utf8')).external, false);
    // A page that opens now is told so, and nothing is asked for it.
    const later = await openSocket(app.port, '/ws/events', headers);
    assert.ok(await waitFor(() => later.messages.some((m) => m.type === 'external'), 5000));
    assert.deepEqual(later.messages.find((m) => m.type === 'external'), { type: 'external', on: false });
    assert.equal(state.asked, asked);
    later.ws?.close();

    const on = await request(app.port, 'PUT', '/api/external', { headers, body: { on: true } });
    assert.equal(on.status, 200);
    const back = await eventually(sessions, (list) => list.some((s) => s.external), 5000);
    assert.equal(back.filter((s) => s.external).length, 1, 'asked again at once');
    assert.equal(JSON.parse(readFileSync(appSettingsFile(app.stateDir), 'utf8')).external, undefined);
    assert.equal((await request(app.port, 'PUT', '/api/external', { headers, body: { on: 'yes' } })).status, 400);
    events.ws?.close();
  });
});
