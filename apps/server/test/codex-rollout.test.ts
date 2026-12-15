import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { codexHome, contextUsedPct, findRollout, isCodexRollout, isThreadId, RolloutFollower, threadBegan } from '../src/codex/rollout';
import { dayFolders, jsonl, rolloutName, sessionMeta, settingsApplied, taskComplete, taskStarted, THREAD, THREAD_BEGAN, tokenCount, tokens, turnContext } from './fixtures/rollout';

const home = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-codex-home-'));
after(() => rmSync(home, { recursive: true, force: true }));

const DAY_MS = 24 * 60 * 60 * 1000;
/** Writes the file of a thread that began then, in the folder of that day; the path. */
function rollout(id: string, began: number, text = ''): string {
  const folder = path.join(home, 'sessions', ...dayFolders(began));
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, rolloutName(began, id));
  writeFileSync(file, text);
  return file;
}

describe('where Codex keeps its conversations', () => {
  test('its folder is CODEX_HOME, else .codex in the home folder', () => {
    assert.equal(codexHome({ CODEX_HOME: home }), home);
    assert.equal(codexHome({}), path.join(os.homedir(), '.codex'));
    assert.equal(codexHome({ CODEX_HOME: '' }), path.join(os.homedir(), '.codex'));
  });

  test('only a .jsonl file under its sessions folder is one of its conversation files', () => {
    assert.equal(isCodexRollout(path.join(home, 'sessions', '2026', '12', '07', 'rollout-x.jsonl'), home), true);
    assert.equal(isCodexRollout(path.join(home, 'auth.json'), home), false);
    assert.equal(isCodexRollout(path.join(home, 'history.jsonl'), home), false, 'next to the folder, not in it');
    assert.equal(isCodexRollout(path.join(home, 'sessions', 'x.txt'), home), false);
    assert.equal(isCodexRollout(`${path.join(home, 'sessions')}${path.sep}..${path.sep}auth.jsonl`, home), false, 'a way back out of the folder');
    assert.equal(isCodexRollout(path.join(home, 'sessions-old', 'x.jsonl'), home), false, 'a folder whose name only begins the same');
    assert.equal(isCodexRollout(path.join('sessions', 'x.jsonl'), home), false, 'a relative path');
    // Windows would send the user's login to that host on opening it.
    assert.equal(isCodexRollout('\\\\host\\share\\sessions\\x.jsonl', '\\\\host\\share'), false);
    assert.equal(isCodexRollout('//host/share/sessions/x.jsonl', '//host/share'), false);
  });

  test('a thread\'s id is a UUID in small letters, and one of version 7 says when the thread began', () => {
    assert.equal(isThreadId(THREAD), true);
    for (const not of [THREAD.toUpperCase(), THREAD.slice(0, 29), `${THREAD}0`, '--last', '', null, 7]) assert.equal(isThreadId(not), false, String(not));
    assert.equal(threadBegan(THREAD), THREAD_BEGAN);
    assert.equal(new Date(THREAD_BEGAN).getUTCFullYear(), 2024);
    assert.equal(threadBegan(THREAD.slice(0, 29)), THREAD_BEGAN, 'the start of the id says it too');
    assert.equal(threadBegan('0b9f2c1e-4a7d-4e55-9c3a-6f1d2b8e7a90'), null, 'an id of another version says no time');
    assert.equal(threadBegan('ffffffff-ffff-7fff-bfff-ffffffffffff'), null, 'a time no thread began at');
  });

  test('the file of a thread is found by its id, or by the start of it a title shows', async () => {
    const file = rollout(THREAD, THREAD_BEGAN);
    assert.deepEqual(await findRollout(home, THREAD), { path: file, id: THREAD });
    assert.deepEqual(await findRollout(home, THREAD.slice(0, 29)), { path: file, id: THREAD });
    assert.equal(await findRollout(home, `${THREAD.slice(0, 35)}f`), null, 'another thread of the same moment');
    assert.equal(await findRollout(home, THREAD.slice(0, 20)), null, 'too little of an id to name one thread');
    assert.equal(await findRollout(home, `${THREAD.slice(0, 29)}/../..`), null);
    assert.equal(await findRollout(path.join(home, 'nowhere'), THREAD), null);
  });

  test('its folder is that of the day it began, which the day in the id may be one off from', async () => {
    // The folder is named in local time; the id's time is the same moment, a day before or after it at most by the calendar.
    const later = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e21';
    const earlier = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e22';
    const next = rollout(later, THREAD_BEGAN + DAY_MS);
    const before = rollout(earlier, THREAD_BEGAN - DAY_MS);
    assert.equal((await findRollout(home, later))?.path, next);
    assert.equal((await findRollout(home, earlier))?.path, before);
    const far = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e23';
    rollout(far, THREAD_BEGAN + 3 * DAY_MS);
    assert.equal(await findRollout(home, far), null, 'not looked for through every day there is');
  });

  test('a thread whose id says no day is looked for in today\'s folder and yesterday\'s', async () => {
    const id = '0b9f2c1e-4a7d-4e55-9c3a-6f1d2b8e7a90';
    const now = Date.UTC(2026, 5, 15, 12);
    const file = rollout(id, now - DAY_MS);
    assert.equal((await findRollout(home, id, now))?.path, file);
    assert.equal(await findRollout(home, id, now + 5 * DAY_MS), null);
  });
});

describe('the context in use, as Codex counts it', () => {
  test('the share of the window past what Codex itself takes of it', () => {
    assert.equal(contextUsedPct(15_425, 475_000), 1);
    assert.equal(contextUsedPct(12_000, 475_000), 0);
    assert.equal(contextUsedPct(5_000, 475_000), 0);
    assert.equal(contextUsedPct(243_500, 475_000), 50);
    assert.equal(contextUsedPct(475_000, 475_000), 100);
    assert.equal(contextUsedPct(900_000, 475_000), 100);
  });

  test('nothing is said of a window too small to count in, or of what is no number', () => {
    assert.equal(contextUsedPct(100, 12_000), null);
    assert.equal(contextUsedPct(100, 0), null);
    assert.equal(contextUsedPct(Number.NaN, 475_000), null);
    assert.equal(contextUsedPct(-1, 475_000), null);
  });
});

describe('a conversation file followed as it grows', () => {
  const T0 = THREAD_BEGAN;

  test('it says what its session runs with: the model, the effort, the window and what of it is in use', async () => {
    const id = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e30';
    const file = rollout(id, T0, jsonl([sessionMeta(T0, '/work/shop'), taskStarted(T0 + 1, 't1'), turnContext(T0 + 2, 't1', 'gpt-6.2-sol', 'low')]));
    const follower = new RolloutFollower(file);
    assert.deepEqual({ ...follower.facts }, { model: null, effort: null, contextWindow: null, contextTokens: null, error: null, totalTokens: null, turnStartedAt: null, turnEndedAt: null });
    assert.equal(await follower.read(), true);
    assert.deepEqual({ ...follower.facts }, { model: 'gpt-6.2-sol', effort: 'low', contextWindow: 475_000, contextTokens: null, error: null, totalTokens: null, turnStartedAt: T0 + 1, turnEndedAt: null });
    const facts = follower.facts;
    assert.equal(await follower.read(), false, 'nothing new in it');
    assert.equal(follower.facts, facts, 'and the very same facts');

    const last = tokens(15_431, 0, 15_428, 83);
    appendFileSync(file, jsonl([tokenCount(T0 + 3, last, last)]));
    assert.equal(await follower.read(), true);
    assert.equal(follower.facts.contextTokens, 15_514, 'what the latest answer left in the window');
    assert.equal(follower.facts.totalTokens, 15_514, 'and what the conversation took in all');

    // The user changed the model in the session: the next turn runs with it.
    appendFileSync(file, jsonl([taskComplete(T0 + 4, 't1', 900, 'Done.'), settingsApplied(T0 + 5, 'gpt-6.2-terra', 'high'), taskStarted(T0 + 6, 't2', 258_400)]));
    assert.equal(await follower.read(), true);
    assert.deepEqual({ ...follower.facts }, { model: 'gpt-6.2-terra', effort: 'high', contextWindow: 258_400, contextTokens: 15_514, error: null, totalTokens: 15_514, turnStartedAt: T0 + 6, turnEndedAt: T0 + 4 }, 'when its turns began and ended, by their records');
  });

  test('a turn that failed leaves Codex\'s word for why, until the next turn starts', async () => {
    const id = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e31';
    const file = rollout(id, T0, jsonl([taskStarted(T0, 't1'), taskComplete(T0 + 1, 't1', 40, null, { message: 'The model does not exist.', codex_error_info: 'model_not_found' })]));
    const follower = new RolloutFollower(file);
    await follower.read();
    assert.equal(follower.facts.error, 'model_not_found');
    appendFileSync(file, jsonl([taskStarted(T0 + 2, 't2')]));
    await follower.read();
    assert.equal(follower.facts.error, null);
    // A kind that carries something is told by its name.
    const failed = (at: number, turn: string, info: unknown) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload: { type: 'task_complete', turn_id: turn, error: { message: 'It broke.', codex_error_info: info } } })}\n`;
    appendFileSync(file, failed(T0 + 3, 't2', { http_connection_failed: { http_status_code: 502 } }));
    await follower.read();
    assert.equal(follower.facts.error, 'http_connection_failed');
    // One Codex has no word for leaves none, and so does a word that is none.
    for (const [i, info] of [undefined, 'other', 'Not A Word', 7, {}].entries()) {
      appendFileSync(file, jsonl([taskStarted(T0 + 10 + i, `t${i + 3}`)]) + failed(T0 + 10 + i, `t${i + 3}`, info));
      await follower.read();
      assert.equal(follower.facts.error, null, String(info));
    }
    appendFileSync(file, failed(T0 + 20, 't8', 'model_not_found') + jsonl([taskStarted(T0 + 21, 't9'), taskComplete(T0 + 22, 't9', 10, 'Fine.')]));
    await follower.read();
    assert.equal(follower.facts.error, null, 'a turn that ended well');
  });

  test('a line is read once it is whole, and a line that is no record changes nothing', async () => {
    const id = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e32';
    const whole = JSON.stringify(turnContext(T0, 't1', 'gpt-6.2-sol', 'medium'));
    const file = rollout(id, T0, whole.slice(0, 40));
    const follower = new RolloutFollower(file);
    assert.equal(await follower.read(), false);
    appendFileSync(file, `${whole.slice(40)}\n`);
    assert.equal(await follower.read(), true);
    assert.equal(follower.facts.effort, 'medium');
    appendFileSync(file, '{"type":"turn_context","payload":\n[1,2,3]\n"turn_context"\n{"type":"turn_context","payload":{"model":7,"effort":""}}\n');
    assert.equal(await follower.read(), false);
    assert.deepEqual([follower.facts.model, follower.facts.effort], ['gpt-6.2-sol', 'medium']);
  });

  test('a file that is not there says nothing, and is read once it is', async () => {
    const file = path.join(home, 'sessions', 'later.jsonl');
    const follower = new RolloutFollower(file);
    assert.equal(await follower.read(), false);
    writeFileSync(file, jsonl([turnContext(T0, 't1')]));
    assert.equal(await follower.read(), true);
    assert.equal(follower.facts.model, 'gpt-6.2-sol');
  });
});
