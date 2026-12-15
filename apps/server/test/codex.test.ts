import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { CLAUDE_MODEL_ALIASES, CLAUDE_PERMISSION_MODES, type CliModels, type ComposeResult, type ConversationEntry, type ConversationServerMessage, type ConversationTurn, type DelegationInfo, type EntryDetail, type EnvReport, type LatestWords, type MemoryFile, type SessionInfo, type SkillInfo, type TextFile } from '@agenthouse/protocol';
import { isThreadId } from '../src/codex/rollout';
import { eventually, installFakeCodex, login, openSocket, plain, request, screenText, sleep, startServer, waitFor, type Socket, type TestServer } from './helpers';

// The stand-in Codex writes its conversations only under a CODEX_HOME, never into ~/.codex; the
// fake agent, which hands work to it here, writes its own only under a CLAUDE_CONFIG_DIR.
const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-codex-'));
const home = path.join(scratch, 'codex-home');
process.env.CODEX_HOME = home;
process.env.CLAUDE_CONFIG_DIR = path.join(scratch, 'claude-config');
// The user's own folder, where Codex has skills too (`.agents/skills`): never the real one.
const userHome = path.join(scratch, 'user-home');
process.env.USERPROFILE = userHome;
process.env.HOME = userHome;
const bin = path.join(scratch, 'bin');
installFakeCodex(bin);

let app: TestServer;
let headers: Record<string, string>;

before(async () => {
  app = await startServer({ cliPath: bin });
  headers = { authorization: await login(app), origin: `http://127.0.0.1:${app.port}` };
});

after(async () => {
  await app.close();
  rmSync(scratch, { recursive: true, force: true });
});

interface Server {
  port: number;
  headers: Record<string, string>;
}
const own = (): Server => ({ port: app.port, headers });

const sessionNow = async (id: string, at: Server = own()) => ((await request(at.port, 'GET', '/api/sessions', { headers: at.headers })).json as SessionInfo[]).find((s) => s.id === id);
const create = async (body: Record<string, unknown> = {}, at: Server = own()) => (await request(at.port, 'POST', '/api/sessions', { headers: at.headers, body: { vendor: 'codex', ...body } })).json as SessionInfo;
const compose = async (id: string, text: string, at: Server = own()) =>
  (await request(at.port, 'POST', `/api/sessions/${id}/compose`, { headers: at.headers, body: { text, enterDelayMs: 50, quietMs: 50 } })).json as ComposeResult;
const until = (id: string, done: (s: SessionInfo) => boolean, at: Server = own()) => eventually(() => sessionNow(id, at), (s) => Boolean(s && done(s)), 10_000);
const idle = (id: string, at: Server = own()) => until(id, (s) => s.status.value === 'idle', at);
/** Idle again after a turn that began since `since`. */
const turnOver = (id: string, since: number) => until(id, (s) => s.status.value === 'idle' && s.status.at > since);

/** What the environment check says of Codex. */
const codexNotes = async (at: Server = own()) =>
  ((await request(at.port, 'GET', '/api/env', { headers: at.headers })).json as EnvReport).messages.filter((m) => m.id.startsWith('ENV_CODEX')).map((m) => [m.id, m.level]);

/** A session's terminal, as a page has it: what it shows, and keys typed into it. */
async function terminal(id: string, at: Server = own()) {
  const term = await openSocket(at.port, `/ws/session?id=${id}`, at.headers);
  const shown = () => plain(screenText(term.messages));
  return {
    shown,
    shows: (text: string, ms = 6000) => waitFor(() => shown().includes(text), ms),
    type: (data: string) => term.ws?.send(JSON.stringify({ type: 'input', data })),
    close: () => term.ws?.close(),
  };
}

/** The view a browser builds from the socket's reset and update messages. */
function follow(messages: Socket['messages']) {
  const turns = new Map<number, ConversationTurn>();
  const entries = new Map<string, ConversationEntry>();
  for (const raw of messages) {
    const message = raw as unknown as ConversationServerMessage;
    if (message.type === 'reset') {
      turns.clear();
      entries.clear();
    }
    for (const turn of message.turns) turns.set(turn.index, turn);
    for (const entry of message.entries) entries.set(entry.id, entry);
  }
  return { turns: [...turns.values()], entries: [...entries.values()] };
}
const kinds = (entries: ConversationEntry[]) => entries.map((e) => (e.kind === 'notice' ? `notice:${e.notice}` : e.kind));
const conversation = (id: string) => openSocket(app.port, `/ws/conversation?id=${id}`, headers);

/** The answers in a conversation file, in order. */
function answers(file: string): string[] {
  let text = '';
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { payload?: { type?: string; item?: { type?: string; phase?: string; content?: Array<{ text?: string }> } } })
    .filter((record) => record.payload?.type === 'item_completed' && record.payload.item?.type === 'AgentMessage' && record.payload.item.phase === 'final_answer')
    .map((record) => record.payload?.item?.content?.[0]?.text ?? '');
}

const models = (vendor: string, at: Server = own()) => request(at.port, 'GET', `/api/cli/${vendor}/models`, { headers: at.headers });

describe('a Codex session', () => {
  test('the models a new session can be given are the ones this Codex lists, and a level it lists is taken', async () => {
    assert.deepEqual(
      (await models('codex')).json,
      {
        models: [{ id: 'gpt-fake', efforts: ['low', 'medium', 'high'] }, { id: 'gpt-fake-large', efforts: ['low', 'medium', 'high', 'ultra'] }],
        permissionModes: ['ask-for-approval', 'approve-for-me', 'read-only'],
      },
      'in the order it lists them, without the one it hides; and the presets of its /permissions that ask for something',
    );
    const claude = (await models('claude')).json as CliModels;
    assert.deepEqual(claude.models.map((one) => one.id), [...CLAUDE_MODEL_ALIASES]);
    assert.deepEqual(claude.permissionModes, [...CLAUDE_PERMISSION_MODES]);
    assert.equal((await models('gemini')).status, 404);

    // A level no Codex was known to take until this one listed it.
    const created = await create({ title: 'leveled', model: 'gpt-fake-large', effort: 'ultra' });
    const term = await terminal(created.id);
    assert.ok(await term.shows('fake-codex ready'));
    assert.match(term.shown(), /REPORT arg\d=model_reasoning_effort="ultra"/);
    term.close();
    const refused = await request(app.port, 'POST', '/api/sessions', { headers, body: { vendor: 'codex', effort: 'utmost' } });
    assert.deepEqual([refused.status, (refused.json as { code?: string }).code], [400, 'INVALID_OPTION'], 'one nothing lists is refused before anything runs');
  });

  test('its state is what it tells its terminal, and its conversation the file it keeps of it', async () => {
    const created = await create({ title: 'codex', model: 'gpt-6.1-sol', effort: 'low' });
    assert.deepEqual([created.vendor, created.vendorSessionId, created.transcripts], ['codex', null, []], 'Codex names its conversation itself, once it runs');
    const started = await idle(created.id);
    assert.deepEqual([started?.status.value, started?.telemetry.level, started?.transcripts.length], ['idle', 'full', 0], 'it said so; a conversation has no file before its first turn');
    assert.deepEqual(await codexNotes(), [], 'the environment check has nothing to say of a Codex that tells its state');
    assert.equal((await openSocket(app.port, `/ws/conversation?id=${created.id}`, headers)).status, 404, 'nothing to show yet');

    // Started with a process of its own, and a title that names its conversation: for this session only.
    const term = await terminal(created.id);
    assert.ok(await term.shows('fake-codex ready'));
    assert.match(term.shown(), /REPORT arg\d=--no-daemon/);
    assert.match(term.shown(), /REPORT arg\d=tui\.terminal_title=\['thread-id'\]/);

    const sent = await compose(created.id, 'run a tool please');
    assert.deepEqual([sent.sent, sent.submitted], [true, true]);
    const after = await until(created.id, (s) => s.status.value === 'idle' && s.transcripts.length === 1 && s.telemetry.contextPct !== null);
    const transcript = after?.transcripts[0];
    assert.ok(transcript && isThreadId(transcript.vendorSessionId), 'the conversation has the id Codex gave it');
    assert.equal(after?.vendorSessionId, transcript.vendorSessionId);
    assert.ok(transcript.path.startsWith(path.join(home, 'sessions') + path.sep) && transcript.path.endsWith(`-${transcript.vendorSessionId}.jsonl`), transcript.path);
    assert.deepEqual(after?.telemetry, { level: 'full', model: 'gpt-6.1-sol', effort: 'low', contextPct: 1, contextWindow: 475_000, costUsd: null }, 'what it runs with, from that file');
    assert.deepEqual([after?.status.reason, after?.status.error], [null, false]);
    assert.deepEqual(answers(transcript.path), ['fake answer: run a tool please']);

    const socket = await conversation(created.id);
    assert.equal(socket.status, 101);
    assert.ok(await waitFor(() => follow(socket.messages).turns[0]?.durationMs != null, 5000));
    const view = follow(socket.messages);
    assert.deepEqual(kinds(view.entries), ['prompt', 'tool', 'text']);
    const [turn] = view.turns;
    assert.deepEqual([view.turns.length, turn?.model, turn?.effort, turn?.usage.calls, turn?.usage.cacheWrite, turn?.interrupted], [1, 'gpt-6.1-sol', 'low', 1, 15_000, false]);
    const tool = view.entries[1];
    assert.deepEqual(tool?.kind === 'tool' && [tool.name, tool.summary, tool.state], ['shell', 'echo fake-tool-output', 'done']);
    const detail = (await request(app.port, 'GET', `/api/sessions/${created.id}/conversation/${tool!.id}`, { headers })).json as EntryDetail;
    assert.deepEqual(detail, { input: { command: 'echo fake-tool-output', exit_code: 0 }, text: 'fake-tool-output\n', truncated: false });

    const latest = (await request(app.port, 'GET', `/api/sessions/${created.id}/latest`, { headers })).json as LatestWords;
    assert.deepEqual([latest.prompt, latest.answer], ['run a tool please', 'fake answer: run a tool please']);

    // The next turn grows the same view.
    const since = Date.now();
    await compose(created.id, 'and a patch');
    await turnOver(created.id, since);
    assert.ok(await waitFor(() => follow(socket.messages).turns.length === 2 && follow(socket.messages).turns[1]?.durationMs != null, 5000));
    assert.deepEqual(kinds(follow(socket.messages).entries), ['prompt', 'tool', 'text', 'prompt', 'tool', 'text']);
    const patch = follow(socket.messages).entries[4];
    assert.deepEqual(patch?.kind === 'tool' && [patch.name, patch.summary], ['patch', 'notes.txt'], 'a file in its folder by its name there');
    socket.ws?.close();
    term.close();
  });

  test('a long paste shows late in its input: Enter waits until it shows', async () => {
    const created = await create({ title: 'long paste' });
    await idle(created.id);
    // Some 1,300 characters: the stand-in shows them after 0.7 s, and prints before that.
    const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of a long paste, which shows late`).join('\n');
    const term = await terminal(created.id);
    const since = Date.now();
    const sent = await compose(created.id, text);
    assert.deepEqual([sent.sent, sent.submitted, sent.reason], [true, true, undefined], term.shown());
    term.close();
    assert.equal((await turnOver(created.id, since))?.status.value, 'idle');
    const file = (await sessionNow(created.id))?.transcripts[0]?.path ?? '';
    assert.deepEqual(answers(file), [`fake answer: ${text}`], 'the whole of it was one prompt');
  });

  test('Enter comes only once Codex has taken the paste: no prompt is left lying in its input', async () => {
    const created = await create({ title: 'paste' });
    await idle(created.id);
    const term = await terminal(created.id);
    const texts = ['first line\nsecond line', 'a', 'three words here', '한글도 보낸다'];
    for (const text of texts) {
      const since = Date.now();
      assert.deepEqual([(await compose(created.id, text)).submitted, (await turnOver(created.id, since))?.status.value], [true, 'idle'], text);
    }
    const file = (await sessionNow(created.id))?.transcripts[0]?.path ?? '';
    assert.deepEqual(answers(file), texts.map((text) => `fake answer: ${text}`), 'each was a prompt of its own, whole: none was left in the input for the next to join');

    // The stand-in is as strict as Codex is: an Enter right after the keys of a paste is a line of it.
    // (Where a paste comes as keys, the line break inside the first text was one already.)
    const lines = () => term.shown().split('REPORT enter=line').length - 1;
    const inside = lines();
    assert.ok(inside <= 1, term.shown());
    term.type('typed in a hurry');
    term.type('\r');
    assert.ok(await waitFor(() => lines() === inside + 1, 5000), 'sent with no wait, the same Enter would not have sent the text');
    term.close();
  });

  test('what it waits for shows, and nothing is sent into it', async () => {
    const created = await create({ title: 'asks' });
    await idle(created.id);
    const term = await terminal(created.id);

    await compose(created.id, 'approval please');
    const asking = await until(created.id, (s) => s.status.value === 'awaiting_permission');
    assert.deepEqual([asking?.status.value, asking?.status.reason], ['awaiting_permission', null]);
    const refused = await compose(created.id, 'more work');
    assert.deepEqual([refused.sent, refused.submitted, refused.reason], [false, false, 'awaiting_permission'], 'it would answer the question');
    term.type('y');
    const approved = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > asking!.status.at);
    assert.deepEqual([approved?.status.reason, approved?.status.error], [null, false]);

    // Refused with Esc: the turn is over, and nothing but its state says so.
    await compose(created.id, 'approval again');
    const again = await until(created.id, (s) => s.status.value === 'awaiting_permission');
    term.type('\x1b');
    const cut = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > again!.status.at);
    assert.equal(cut?.status.reason, 'interrupted');

    await compose(created.id, 'a question for you');
    const question = await until(created.id, (s) => s.status.value === 'awaiting_input');
    assert.equal(question?.status.reason, 'question');
    term.type('\r');
    await until(created.id, (s) => s.status.value === 'idle' && s.status.at > question!.status.at);

    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => follow(socket.messages).turns.length === 3 && follow(socket.messages).turns[2]?.durationMs != null, 5000));
    const view = follow(socket.messages);
    assert.deepEqual(kinds(view.entries), ['prompt', 'text', 'tool', 'text', 'prompt', 'text', 'tool', 'notice:interrupted', 'prompt', 'text', 'tool', 'text']);
    assert.deepEqual(
      view.entries.filter((e) => e.kind === 'tool').map((e) => e.kind === 'tool' && e.state),
      ['done', 'denied', 'done'],
    );
    assert.deepEqual(view.turns.map((t) => t.interrupted), [false, true, false]);
    socket.ws?.close();
    term.close();
  });

  test('a turn that failed leaves it idle with Codex\'s word for why, and a turn cut short at work is said to be', async () => {
    const created = await create({ title: 'fails' });
    await idle(created.id);
    await compose(created.id, 'fail this one');
    const failed = await until(created.id, (s) => s.status.value === 'idle' && s.status.error && s.status.reason !== null);
    assert.deepEqual([failed?.status.value, failed?.status.error, failed?.status.reason], ['idle', true, 'model_not_found']);

    const term = await terminal(created.id);
    await compose(created.id, 'slow work');
    const working = await until(created.id, (s) => s.status.value === 'working');
    assert.equal(working?.status.error, false, 'the turn before is over');
    term.type('\x1b');
    const cut = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > working!.status.at);
    assert.deepEqual([cut?.status.reason, cut?.status.error], ['interrupted', false]);

    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => kinds(follow(socket.messages).entries).length === 4, 5000));
    assert.deepEqual(kinds(follow(socket.messages).entries), ['prompt', 'notice:api_error', 'prompt', 'notice:interrupted']);
    socket.ws?.close();
    term.close();
  });

  test('what it asks as it starts is a dialog: nothing is sent to it until that is answered', async () => {
    const cwd = mkdtempSync(path.join(scratch, 'untrusted-'));
    writeFileSync(path.join(cwd, '.fake-codex-untrusted'), '');
    const created = await create({ title: 'trust', cwd });
    const asking = await until(created.id, (s) => s.status.value !== 'starting');
    assert.deepEqual([asking?.status.value, asking?.status.reason], ['awaiting_permission', 'trust']);
    const refused = await compose(created.id, 'hello');
    assert.deepEqual([refused.sent, refused.reason], [false, 'awaiting_permission']);
    const term = await terminal(created.id);
    assert.ok(!term.shown().includes('hello'), 'nothing was typed into the question');
    term.type('\r');
    await idle(created.id);
    const since = Date.now();
    assert.equal((await compose(created.id, 'hello')).submitted, true);
    await turnOver(created.id, since);
    term.close();
  });

  test('a selection that stands where its input would be takes nothing, though Codex calls itself idle', async () => {
    const cwd = mkdtempSync(path.join(scratch, 'selection-'));
    writeFileSync(path.join(cwd, '.fake-codex-sandbox'), '');
    const created = await create({ title: 'selection', cwd });
    assert.equal((await idle(created.id))?.status.value, 'idle', 'as far as Codex says');
    const term = await terminal(created.id);
    assert.ok(await term.shows('enter select'));
    // A text with a number in it: taken as keys, it would choose, and so would its Enter.
    const refused = await compose(created.id, 'do step 2 first');
    assert.deepEqual([refused.sent, refused.submitted, refused.reason], [false, false, 'awaiting_input']);
    await sleep(400);
    assert.ok(!term.shown().includes('CHOSE'), 'nothing was chosen in it');

    // The user goes back out of it: the input is there, and takes the text.
    term.type('\x1b');
    assert.ok(await term.shows('Ask the stand-in'));
    const since = Date.now();
    assert.equal((await compose(created.id, 'do step 2 first')).submitted, true);
    await turnOver(created.id, since);
    assert.deepEqual(answers((await sessionNow(created.id))?.transcripts[0]?.path ?? ''), ['fake answer: do step 2 first']);
    assert.ok(!term.shown().includes('CHOSE'));
    term.close();
  });

  test('a permission mode is a preset of Codex, given as its own options; one of Claude\'s is refused', async () => {
    /** The options the session's Codex was started with, after the ones every launch gives. */
    const launched = async (mode: string) => {
      const created = await create({ title: mode, permissionMode: mode });
      assert.equal(created.permissionMode, mode);
      const term = await terminal(created.id);
      assert.ok(await term.shows('fake-codex ready'));
      const all = [...term.shown().matchAll(/REPORT arg\d+=(.*)/g)].map((m) => m[1]!.trim());
      term.close();
      await request(app.port, 'DELETE', `/api/sessions/${created.id}`, { headers });
      const title = "tui.terminal_title=['thread-id']";
      return all.filter((arg, i) => arg !== '--no-daemon' && arg !== title && !(arg === '-c' && all[i + 1] === title));
    };
    assert.deepEqual(await launched('ask-for-approval'), ['-s', 'workspace-write', '-a', 'on-request', '-c', 'approvals_reviewer="user"'], 'the user approves, whatever reviewer their settings name');
    assert.deepEqual(await launched('read-only'), ['-s', 'read-only', '-a', 'on-request', '-c', 'approvals_reviewer="user"']);
    assert.deepEqual(await launched('approve-for-me'), ['--approve-for-me'], 'its own flag, which takes no sandbox besides');
    for (const mode of ['plan', 'full-access']) {
      const refused = await request(app.port, 'POST', '/api/sessions', { headers, body: { vendor: 'codex', permissionMode: mode } });
      assert.deepEqual([refused.status, (refused.json as { code?: string }).code], [400, 'INVALID_OPTION'], mode);
    }
  });

  test('ended, it starts again where its conversation stopped', async () => {
    const created = await create({ title: 'again', model: 'gpt-6.1-sol', effort: 'low', permissionMode: 'read-only' });
    await idle(created.id);
    const resume = (id: string) => request(app.port, 'POST', `/api/sessions/${id}/resume`, { headers, body: {} });
    const end = (id: string) => request(app.port, 'POST', `/api/sessions/${id}/end`, { headers });

    await compose(created.id, 'the first one');
    const before = await until(created.id, (s) => s.status.value === 'idle' && s.transcripts.length === 1 && answers(s.transcripts[0]!.path).length === 1);
    const transcript = before!.transcripts[0]!;
    assert.equal((await end(created.id)).status, 200);
    assert.equal((await sessionNow(created.id))?.state, 'exited');

    const resumed = await resume(created.id);
    assert.equal(resumed.status, 201);
    const again = resumed.json as SessionInfo;
    assert.deepEqual(
      [again.id, again.title, again.model, again.effort, again.permissionMode, again.vendorSessionId, again.state],
      [created.id, 'again', 'gpt-6.1-sol', 'low', 'read-only', transcript.vendorSessionId, 'running'],
      'the same session with what it was launched with, on the conversation it had',
    );
    const term = await terminal(created.id);
    assert.ok(await term.shows('REPORT file=found'), 'Codex took the conversation up');
    assert.match(term.shown(), /REPORT arg0=resume/);
    assert.ok(term.shown().includes(`REPORT arg1=${transcript.vendorSessionId}`));
    assert.match(term.shown(), /REPORT arg\d+=-s\s+REPORT arg\d+=read-only/, 'in the mode it had');
    const back = await until(created.id, (s) => s.status.value === 'idle' && s.transcripts.length === 1);
    assert.equal(back?.transcripts[0]?.path, transcript.path, 'its file is the one it had');

    const since = Date.now();
    await compose(created.id, 'the second one');
    await turnOver(created.id, since);
    assert.deepEqual(answers(transcript.path), ['fake answer: the first one', 'fake answer: the second one'], 'and it goes on in it');
    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => follow(socket.messages).turns.length === 2, 5000));
    assert.deepEqual(kinds(follow(socket.messages).entries), ['prompt', 'text', 'prompt', 'text']);
    socket.ws?.close();
    term.close();

    // One that never had a turn has no conversation to go on with.
    const fresh = await create({ title: 'never asked' });
    await idle(fresh.id);
    await end(fresh.id);
    const none = await resume(fresh.id);
    assert.deepEqual([none.status, (none.json as { code?: string }).code], [409, 'NO_CONVERSATION']);
  });

  test('after /new it is in another conversation, with a file of its own once that has a turn', async () => {
    const created = await create({ title: 'new' });
    await idle(created.id);
    await compose(created.id, 'one');
    const first = await until(created.id, (s) => s.status.value === 'idle' && s.transcripts.length === 1);

    const term = await terminal(created.id);
    term.type('/new');
    await sleep(400);
    term.type('\r');
    assert.ok(await term.shows('NEW'));
    assert.equal((await sessionNow(created.id))?.transcripts.length, 1, 'no file yet');

    const since = Date.now();
    await compose(created.id, 'two');
    const second = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > since && s.transcripts.length === 2);
    assert.notEqual(second?.transcripts[1]?.path, first?.transcripts[0]?.path);
    assert.equal(second?.vendorSessionId, second?.transcripts[1]?.vendorSessionId, 'the conversation it is in now');
    assert.notEqual(second?.vendorSessionId, first?.vendorSessionId);
    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => kinds(follow(socket.messages).entries).length === 5, 5000));
    assert.deepEqual(kinds(follow(socket.messages).entries), ['prompt', 'text', 'notice:cleared', 'prompt', 'text']);
    socket.ws?.close();
    term.close();
  });

  test('its sub-agents are listed as Codex names them, under the one that started each, with the conversation each keeps', async () => {
    const created = await create({ title: 'agents', model: 'gpt-6.1-sol', effort: 'low' });
    await idle(created.id);
    const since = Date.now();
    await compose(created.id, 'agents please');
    const working = await until(created.id, (s) => s.agents.length === 3 && s.agents.some((a) => a.state === 'running'));
    assert.ok(working, 'seen at work');
    const done = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > since && s.agents.length === 3 && s.agents.every((a) => a.state === 'stopped'));
    assert.ok(done, 'done, all of them');
    const [ada, bo] = done.agents;
    assert.deepEqual(
      done.agents.map((a) => [a.agentType, a.description, a.parentId, a.model, a.tokens]),
      [
        ['Ada [explorer]', 'look around', null, 'gpt-6.1-sol', 9030],
        ['Bo [worker]', 'do the work', null, 'gpt-6.1-sol', 9030],
        ['Cy [explorer]', 'look closer', ada!.id, 'gpt-6.1-sol', 9030],
      ],
      'the third was started by the first',
    );
    for (const agent of done.agents) assert.ok(agent.transcriptPath?.endsWith(`-${agent.id}.jsonl`) && agent.endedAt !== null && agent.endedAt >= agent.startedAt, agent.agentType);

    // The session's conversation has a block for each it started, linked to it.
    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => follow(socket.messages).turns[0]?.durationMs != null, 5000));
    const blocks = follow(socket.messages).entries.filter((e) => e.kind === 'agent');
    assert.deepEqual(blocks.map((e) => e.kind === 'agent' && [e.agentType, e.state, e.agentId]), [['Ada [explorer]', 'done', ada!.id], ['Bo [worker]', 'done', bo!.id]]);
    socket.ws?.close();

    // A sub-agent's own: the first has the one it started in it; the second, given the session's
    // conversation as it started, shows only its own.
    const own = async (agent: string) => {
      const view = await openSocket(app.port, `/ws/conversation?id=${created.id}&agent=${agent}`, headers);
      assert.equal(view.status, 101);
      await waitFor(() => follow(view.messages).entries.some((e) => e.kind === 'text'), 5000);
      view.ws?.close();
      return kinds(follow(view.messages).entries);
    };
    assert.deepEqual(await own(ada!.id), ['prompt', 'agent', 'tool', 'text']);
    assert.deepEqual(await own(bo!.id), ['prompt', 'text']);
  });

  test("those of Codex's second kind are named by the task each was given, with the nickname their own file has, and report back", async () => {
    const created = await create({ title: 'team', model: 'gpt-6.2-sol', effort: 'low' });
    await idle(created.id);
    const since = Date.now();
    await compose(created.id, 'team please');
    const working = await until(created.id, (s) => s.agents.length === 3 && s.agents.some((a) => a.state === 'running'));
    assert.ok(working, 'seen at work');
    const done = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > since && s.agents.length === 3 && s.agents.every((a) => a.state === 'stopped'));
    assert.ok(done, 'done, all of them');
    const [scout, builder, deeper] = done.agents;
    assert.deepEqual(
      done.agents.map((a) => [a.agentType, a.description, a.parentId, a.model, a.tokens]),
      [
        ['Schrodinger', 'scout', null, 'gpt-6.2-sol', 15_033],
        ['Fermat', 'builder', null, 'gpt-6.2-sol', 15_033],
        ['Hypatia', 'deeper', scout!.id, 'gpt-6.2-sol', 15_033],
      ],
      'the third was started by the first',
    );
    for (const agent of done.agents) assert.ok(agent.transcriptPath?.endsWith(`-${agent.id}.jsonl`) && agent.endedAt !== null && agent.endedAt >= agent.startedAt, agent.agentType);

    // The session's conversation: a block for each it started, linked to it, and each one's report.
    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => follow(socket.messages).turns[0]?.durationMs != null, 5000));
    const entries = follow(socket.messages).entries;
    assert.deepEqual(
      entries.filter((e) => e.kind === 'agent').map((e) => e.kind === 'agent' && [e.agentType, e.description, e.state, e.agentId]),
      [
        [null, 'scout', 'done', scout!.id],
        [null, 'builder', 'done', builder!.id],
      ],
    );
    const reports = entries.flatMap((e) => (e.kind === 'task' ? [[e.description, e.state, e.agentId]] : [])).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    assert.deepEqual(reports, [
      ['builder', 'done', builder!.id],
      ['scout', 'done', scout!.id],
    ]);
    // Opened, a block shows what it was started as and its report.
    const block = entries.find((e) => e.kind === 'agent' && e.agentId === scout!.id)!;
    const detail = (await request(app.port, 'GET', `/api/sessions/${created.id}/conversation/${encodeURIComponent(block.id)}`, { headers })).json as EntryDetail;
    assert.deepEqual([detail.input, detail.text], [{ agent: '/root/scout', model: 'gpt-6.2-sol', reasoning_effort: 'low' }, 'teammate answer: look around']);
    socket.ws?.close();

    // A sub-agent's own, without the copy of its starter's history it begins with: a task in plain
    // words is a prompt from the one that sent it, a sealed one shows nothing.
    const own = async (agent: string) => {
      const view = await openSocket(app.port, `/ws/conversation?id=${created.id}&agent=${agent}`, headers);
      assert.equal(view.status, 101);
      await waitFor(() => follow(view.messages).entries.some((e) => e.kind === 'text'), 5000);
      view.ws?.close();
      return follow(view.messages);
    };
    const scoutView = await own(scout!.id);
    assert.deepEqual([kinds(scoutView.entries), scoutView.turns.length], [['agent', 'task', 'tool', 'text'], 1]);
    assert.deepEqual(kinds((await own(builder!.id)).entries), ['text']);
    const deeperView = await own(deeper!.id);
    assert.deepEqual(
      deeperView.entries.map((e) => (e.kind === 'prompt' ? [e.kind, e.from, e.text] : [e.kind])),
      [['prompt', '/root/scout', 'look deeper'], ['text']],
    );
  });

  test('one it does not wait for works on after the turn, and is followed until it ends', async () => {
    const created = await create({ title: 'detached' });
    await idle(created.id);
    const since = Date.now();
    await compose(created.id, 'detach');
    const after = await until(created.id, (s) => s.status.value === 'idle' && s.status.at > since && s.agents[0]?.state === 'running');
    assert.ok(after, 'the turn is over, and its sub-agent at work');
    const ended = await until(created.id, (s) => s.agents[0]?.state === 'stopped');
    assert.deepEqual([ended?.agents[0]?.agentType, ended?.agents[0]?.state, ended?.status.value], ['Dee', 'stopped', 'idle']);
    // Its block is done by the notice that came between turns.
    const socket = await conversation(created.id);
    assert.ok(await waitFor(() => follow(socket.messages).entries.some((e) => e.kind === 'agent' && e.state === 'done'), 5000));
    socket.ws?.close();
  });

  test('work handed to it comes back from the file of its conversation', async () => {
    const parent = (await create({ vendor: 'fake', title: 'lead' })).id;
    const child = (await create({ title: 'helper' })).id;
    await idle(parent);
    await idle(child);
    const events = await openSocket(app.port, '/ws/events', headers);
    const latest = (id: string) =>
      events.messages
        .filter((m) => m.type === 'delegations')
        .map((m) => (m.delegations as DelegationInfo[]).find((d) => d.id === id))
        .filter(Boolean)
        .at(-1);
    const delegate = async (text: string) => (await request(app.port, 'POST', `/api/sessions/${parent}/delegations`, { headers, body: { childId: child, text } })).json as DelegationInfo;
    await request(app.port, 'PUT', `/api/sessions/${child}/link`, { headers, body: { parentId: parent, kind: 'delegate' } });

    // Its conversation has no file when the work goes out: the answer is in the one that comes with it.
    assert.equal((await sessionNow(child))?.transcripts.length, 0);
    const task = await delegate('summarize the readme');
    assert.equal(task.status, 'running');
    assert.ok(await waitFor(() => latest(task.id)?.status === 'done', 10_000), 'done once it is idle again');
    assert.equal(latest(task.id)?.summary, 'fake answer: summarize the readme');

    const lead = await openSocket(app.port, `/ws/conversation?id=${parent}`, headers);
    const delivered = (await request(app.port, 'POST', `/api/delegations/${task.id}/deliver`, { headers, body: { header: '[위임 결과 · helper]' } })).json as DelegationInfo;
    assert.equal(delivered.delivery, 'sent');
    const prompts = () => follow(lead.messages).entries.filter((e): e is Extract<ConversationEntry, { kind: 'prompt' }> => e.kind === 'prompt');
    assert.ok(await waitFor(() => prompts().some((p) => p.text.startsWith('[위임 결과 · helper]') && p.text.includes('fake answer: summarize the readme')), 8000), 'the parent got the answer as a message');

    // The next work is answered in the same file: only what came after it was sent counts.
    const next = await delegate('count the files');
    assert.ok(await waitFor(() => latest(next.id)?.status === 'done', 10_000));
    assert.equal(latest(next.id)?.summary, 'fake answer: count the files');

    const failing = await delegate('fail at this');
    assert.ok(await waitFor(() => latest(failing.id)?.status === 'failed', 10_000), 'a turn that failed');
    assert.equal(latest(failing.id)?.summary, null);

    const refusedWork = await delegate('approval for this');
    await until(child, (s) => s.status.value === 'awaiting_permission');
    const term = await terminal(child);
    term.type('\x1b');
    assert.ok(await waitFor(() => latest(refusedWork.id)?.status === 'interrupted', 10_000), 'a turn cut short');
    term.close();
    lead.ws?.close();
    events.ws?.close();
  });

  test("its notes are Codex's: the AGENTS.md files it reads, and the skills its conversation was given", async () => {
    const project = path.join(scratch, 'notes-project');
    const folder = path.join(project, 'web');
    mkdirSync(path.join(project, '.git'), { recursive: true });
    mkdirSync(path.join(folder, '.agents', 'skills', 'ping'), { recursive: true });
    writeFileSync(path.join(project, 'AGENTS.md'), 'Be brief.');
    writeFileSync(path.join(folder, '.agents', 'skills', 'ping', 'SKILL.md'), ['---', 'name: ping', 'description: Replies with pong.', '---', 'Reply with pong.'].join('\n'));
    mkdirSync(path.join(userHome, '.agents', 'skills', 'mine'), { recursive: true });
    writeFileSync(path.join(userHome, '.agents', 'skills', 'mine', 'SKILL.md'), ['---', 'name: mine', "description: The user's own.", '---', 'Do it my way.'].join('\n'));
    const session = await create({ cwd: folder });
    await idle(session.id);
    const at = (route: string) => `/api/sessions/${session.id}/${route}`;
    const skillsNow = async () => ((await request(app.port, 'GET', at('skills'), { headers })).json as { skills: SkillInfo[] }).skills.map((s) => [s.name, s.source, s.editable, s.about]);
    // Before its first turn it has no file: what lies in its folders is listed, as its header says.
    assert.deepEqual(await skillsNow(), [
      ['ping', 'project', true, 'Replies with pong.'],
      ['mine', 'user', true, "The user's own."],
    ]);
    const since = Date.now();
    await compose(session.id, 'hello');
    await turnOver(session.id, since);
    await until(session.id, (s) => s.transcripts.length === 1);
    assert.deepEqual(
      await skillsNow(),
      [
        ['ping', 'project', true, 'a skill the stand-in found'],
        ['mine', 'user', true, 'a skill the stand-in found'],
      ],
      'then as its conversation was given it',
    );

    const id = encodeURIComponent('project:../AGENTS.md');
    const files = ((await request(app.port, 'GET', at('memory'), { headers })).json as { files: MemoryFile[] }).files;
    assert.deepEqual(files.map((f) => [f.id, f.kind, f.scope, f.name]), [['project:../AGENTS.md', 'instructions', 'project', '../AGENTS.md']], "the project's, from its root down; there is none of the user's");
    const loaded = (await request(app.port, 'GET', at(`memory/${id}`), { headers })).json as TextFile;
    assert.equal(loaded.text, 'Be brief.');
    assert.equal((await request(app.port, 'PUT', at(`memory/${id}`), { headers, body: { text: 'Be briefer.', version: loaded.version } })).status, 200);
    assert.equal(readFileSync(path.join(project, 'AGENTS.md'), 'utf8'), 'Be briefer.');
    assert.match(((await request(app.port, 'GET', at('skills/ping'), { headers })).json as TextFile).text, /Reply with pong/);
    // Claude's notes are not read through a Codex session.
    assert.equal((await request(app.port, 'GET', at('memory/project'), { headers })).status, 404);
    await request(app.port, 'DELETE', `/api/sessions/${session.id}`, { headers });
  });
});

describe('a Codex from before it told its terminal anything', () => {
  /** A server of its own whose Codex is the stand-in as that version. */
  async function withCodex(version: string, run: (at: Server) => Promise<void>): Promise<void> {
    const folder = path.join(scratch, `bin-${version}`);
    installFakeCodex(folder, version);
    const older = await startServer({ cliPath: folder });
    try {
      await run({ port: older.port, headers: { authorization: await login(older), origin: `http://127.0.0.1:${older.port}` } });
    } finally {
      await older.close();
    }
  }

  test('it only runs, as far as anything says; its conversation is still found by the title it is given', async () => {
    await withCodex('0.150.0', async (at) => {
      const created = await create({ title: 'older' }, at);
      assert.deepEqual([created.status.value, created.telemetry.level, created.cli.version], ['unobserved', 'minimal', '0.150.0']);
      assert.deepEqual(await codexNotes(at), [['ENV_CODEX_NO_STATE', 'info']], 'which the environment check says, as a note');
      const term = await terminal(created.id, at);
      assert.ok(await term.shows('fake-codex ready'));
      assert.match(term.shown(), /REPORT arg\d=tui\.terminal_title=\['thread-id'\]/);
      assert.ok(!term.shown().includes('--no-daemon'), 'not asked for what it does not have');

      assert.equal((await compose(created.id, 'hello there', at)).submitted, true, 'it takes text as any terminal program does');
      const after = await until(created.id, (s) => s.transcripts.length === 1 && s.telemetry.model !== null, at);
      assert.deepEqual([after?.status.value, after?.telemetry.model, after?.telemetry.contextPct], ['unobserved', 'gpt-fake', 1], 'the file says what it runs with; nothing says what it is doing');
      assert.deepEqual(answers(after!.transcripts[0]!.path), ['fake answer: hello there']);
      term.close();
    });
  });

  test('one from before Approve for me is not offered it, and is not launched with it', async () => {
    await withCodex('0.140.0', async (at) => {
      assert.deepEqual(((await models('codex', at)).json as CliModels).permissionModes, ['ask-for-approval', 'read-only']);
      const refused = await request(at.port, 'POST', '/api/sessions', { headers: at.headers, body: { vendor: 'codex', permissionMode: 'approve-for-me' } });
      assert.deepEqual([refused.status, (refused.json as { code?: string }).code], [400, 'INVALID_OPTION']);
      const created = await create({ permissionMode: 'ask-for-approval' }, at);
      const term = await terminal(created.id, at);
      assert.ok(await term.shows('fake-codex ready'));
      assert.match(term.shown(), /REPORT arg\d+=approvals_reviewer="user"/, 'it has the reviewer, since 0.115.0');
      term.close();
    });
  });

  test('one that cannot name its conversation is given no title to name it in', async () => {
    await withCodex('0.120.0', async (at) => {
      const created = await create({ title: 'oldest', effort: 'high' }, at);
      assert.equal(created.status.value, 'unobserved');
      const term = await terminal(created.id, at);
      assert.ok(await term.shows('fake-codex ready'));
      assert.match(term.shown(), /REPORT arg1=model_reasoning_effort="high"/);
      assert.ok(!term.shown().includes('terminal_title') && !term.shown().includes('--no-daemon'));
      assert.equal((await compose(created.id, 'hello', at)).submitted, true);
      assert.ok(await term.shows('ANSWER'));
      // Until it has drawn its input again: nothing is still coming when its server is closed.
      await sleep(400);
      assert.deepEqual((await sessionNow(created.id, at))?.transcripts, [], 'which file is its conversation, nothing says');
      term.close();
    });
  });
});
