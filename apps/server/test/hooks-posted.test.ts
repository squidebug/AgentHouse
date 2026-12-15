import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { EnvReport, SessionInfo } from '@agenthouse/protocol';
import { httpHookBlocker } from '../src/claude/settings';
import { HOOKS_LOST_REASON } from '../src/claude/status';
import { HTTP_HOOKS_SINCE } from '../src/claude/versions';
import { childEnv } from '../src/shared/child-env';
import { runDir } from '../src/shared/state';
import { readAppSettings, writeAppSettings } from '../src/web/app-settings';
import { postedHooksBlocker } from '../src/web/cli/launch';
import { HostClient } from '../src/web/host-client';
import { fakeSpec, installFakeClaude, login, request, sleep, startServer, waitFor, type TestServer } from './helpers';

// Claude's settings are read from its config folder: a temporary one, never ~/.claude. And what this
// machine's environment says of a proxy is not what these tests are about.
const config = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-claude-config-'));
process.env.CLAUDE_CONFIG_DIR = config;
for (const name of Object.keys(process.env)) if (/^(https?|all)_proxy$/i.test(name)) delete process.env[name];
const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-posted-'));
const SINCE = HTTP_HOOKS_SINCE.join('.');

after(() => {
  rmSync(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A project folder, with what its two settings files say. */
function project(name: string, shared?: object, local?: object): string {
  const folder = path.join(scratch, name);
  mkdirSync(path.join(folder, '.claude'), { recursive: true });
  if (shared) writeFileSync(path.join(folder, '.claude', 'settings.json'), JSON.stringify(shared));
  if (local) writeFileSync(path.join(folder, '.claude', 'settings.local.json'), JSON.stringify(local));
  return folder;
}

describe('whether Claude is to post its hook events itself', () => {
  const env = { CLAUDE_CONFIG_DIR: config };
  const plain = project('plain');

  test('from the version it was checked with; a version that is not known is not risked', () => {
    assert.equal(postedHooksBlocker(SINCE, plain, null, env), null);
    assert.equal(postedHooksBlocker(`${SINCE} (Claude Code)`, plain, null, env), null);
    assert.equal(postedHooksBlocker('2.1.336', plain, null, env), 'version');
    assert.equal(postedHooksBlocker('1.0.126', plain, null, env), 'version');
    assert.equal(postedHooksBlocker(null, plain, null, env), 'version');
  });

  test('not a version a session of which sent none; another version is tried anew', () => {
    assert.equal(postedHooksBlocker('2.1.340', plain, '2.1.340', env), 'lost');
    assert.equal(postedHooksBlocker('2.1.341', plain, '2.1.340', env), null);
  });

  test('not where a proxy is set: in the environment under any spelling, or in a settings file', () => {
    for (const name of ['HTTPS_PROXY', 'HTTP_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
      assert.equal(httpHookBlocker(plain, { ...env, [name]: 'http://proxy.example.test:8080' }), 'proxy', name);
    }
    assert.equal(httpHookBlocker(plain, { ...env, HTTPS_PROXY: '', NO_PROXY: 'localhost', MY_PROXY_NOTE: 'x' }), null, 'one that is empty, and what only looks like one');
    assert.equal(httpHookBlocker(project('proxy-shared', { env: { HTTPS_PROXY: 'http://proxy.example.test:8080' } }), env), 'proxy');
    assert.equal(httpHookBlocker(project('proxy-local', undefined, { env: { http_proxy: 'http://proxy.example.test:8080' } }), env), 'proxy');
    assert.equal(httpHookBlocker(project('other-env', { env: { NODE_ENV: 'test' } }), env), null);
    // The user's own settings say so for every folder.
    const theirs = mkdtempSync(path.join(scratch, 'config-'));
    writeFileSync(path.join(theirs, 'settings.json'), JSON.stringify({ env: { ALL_PROXY: 'socks5://proxy.example.test:1080' } }));
    assert.equal(httpHookBlocker(plain, { CLAUDE_CONFIG_DIR: theirs }), 'proxy');
    assert.equal(postedHooksBlocker(SINCE, plain, null, { CLAUDE_CONFIG_DIR: theirs }), 'proxy');
  });

  test('not where a settings file names the addresses such hooks may go to, whatever it names', () => {
    assert.equal(httpHookBlocker(project('none-allowed', { allowedHttpHookUrls: [] }), env), 'policy');
    assert.equal(httpHookBlocker(project('some-allowed', undefined, { allowedHttpHookUrls: ['http://127.0.0.1:*'] }), env), 'policy');
    assert.equal(httpHookBlocker(project('both', { allowedHttpHookUrls: [], env: { HTTPS_PROXY: 'http://proxy.example.test:8080' } }), env), 'policy');
    // A file that is no settings says nothing.
    const broken = project('broken');
    writeFileSync(path.join(broken, '.claude', 'settings.json'), '{ not json');
    assert.equal(httpHookBlocker(broken, env), null);
  });

  test('what was seen is kept with the other settings, and read back only as a version', () => {
    const dir = mkdtempSync(path.join(scratch, 'state-'));
    writeAppSettings(dir, { cli: {}, external: true, postedHooksLost: '2.1.337' });
    assert.deepEqual(readAppSettings(dir), { cli: {}, external: true, postedHooksLost: '2.1.337' });
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'settings.json'), 'utf8')), { version: 1, cli: {}, postedHooksLost: '2.1.337' });
    writeAppSettings(dir, { cli: {}, external: false });
    assert.deepEqual(readAppSettings(dir), { cli: {}, external: false }, 'gone when it is no longer said');
    for (const odd of [7, '', 'x'.repeat(41), '2.1.337\nand more', { version: '2.1.337' }]) {
      writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ version: 1, cli: {}, postedHooksLost: odd }));
      assert.deepEqual(readAppSettings(dir), { cli: {}, external: true }, JSON.stringify(odd));
    }
  });
});

describe('a session whose Claude posts its hook events itself', () => {
  let app: TestServer;
  let client: HostClient;
  let headers: Record<string, string>;
  const bin = path.join(scratch, 'bin');
  const folder = project('work');
  const sessions = async () => (await request(app.port, 'GET', '/api/sessions', { headers })).json as SessionInfo[];
  const statusOf = (id: string) => client.get(id)?.status;
  /** A session as the host runs one of Claude's, started here so that a test can send what its relay and its Claude would. */
  const spawn = (token: string) => client.spawn(fakeSpec({ vendor: 'claude', cliVersion: SINCE, hookToken: token, env: { ...childEnv(), CLAUDE_CONFIG_DIR: config } }));
  const post = (token: string, route: string, body: object, extra: Record<string, string> = {}) => request(client.port, 'POST', route, { headers: { authorization: `Bearer ${token}`, ...extra }, body });
  const fromRelay = { 'x-agenthouse-hooks': 'direct' };
  const transcriptOf = (name: string) => path.join(config, 'projects', 'C--work', `${name}.jsonl`);
  const record = (fields: object) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...fields })}\n`;
  const answer = (text: string) => record({ type: 'assistant', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
  const asked = (text: string) => record({ type: 'user', message: { role: 'user', content: text } });
  /** The folders of settings the web server wrote for the sessions it launched: one for each that runs. */
  const settingsFolders = () => readdirSync(runDir(app.stateDir)).filter((name) => name.startsWith('agenthouse-'));
  /** Starts a session of the stand-in Claude through the web server, says what it was launched with, and ends it. */
  const launchOnce = async () => {
    const created = await request(app.port, 'POST', '/api/sessions', { headers, body: { vendor: 'claude', cwd: folder } });
    assert.equal(created.status, 201, created.text);
    const [name, ...others] = settingsFolders();
    assert.ok(name && !others.length, 'the one session that runs was launched with settings of its own');
    const read = (file: string) => JSON.parse(readFileSync(path.join(runDir(app.stateDir), name, file), 'utf8')) as unknown;
    const settings = read('settings.json') as { hooks: Record<string, Array<{ hooks: Array<{ type: string }> }>> };
    const hooks = { stop: settings.hooks.Stop?.[0]?.hooks[0]?.type, start: settings.hooks.SessionStart?.[0]?.hooks[0]?.type, direct: (read('relay.json') as { direct?: boolean }).direct };
    await request(app.port, 'DELETE', `/api/sessions/${(created.json as SessionInfo).id}`, { headers });
    assert.ok(await waitFor(() => !settingsFolders().length, 10_000), 'its files are gone with it');
    return hooks;
  };

  before(async () => {
    installFakeClaude(bin, SINCE);
    mkdirSync(path.dirname(transcriptOf('x')), { recursive: true });
    app = await startServer({ cliPath: bin });
    client = await HostClient.connect({ stateDir: app.stateDir, spawn: false });
    headers = { authorization: await login(app), origin: `http://127.0.0.1:${app.port}` };
  });

  after(async () => {
    client.close();
    await app.close();
  });

  test('it is launched with hooks of type http for all but the start, and its relay is told so', async () => {
    assert.deepEqual(await launchOnce(), { stop: 'http', start: 'command', direct: true });
  });

  test('one that ends a turn with none of them come says so; one they came from, or whose relay passes on every event, does not', async () => {
    const [lost, fine, relayed, resumed] = await Promise.all(['lost', 'fine', 'relayed', 'resumed'].map((token) => spawn(token)));
    assert.ok(lost && fine && relayed && resumed);
    // A conversation that is gone on with has a turn from before the session started.
    writeFileSync(transcriptOf('resumed'), record({ type: 'assistant', timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: 'assistant', stop_reason: 'end_turn', content: [] } }));
    for (const name of ['lost', 'fine', 'relayed']) writeFileSync(transcriptOf(name), '');
    const start = (name: string, extra: Record<string, string>) => post(name, '/hook', { hook_event_name: 'SessionStart', source: 'startup', session_id: name, transcript_path: transcriptOf(name) }, extra);
    await Promise.all([start('lost', fromRelay), start('fine', fromRelay), start('resumed', fromRelay), start('relayed', {})]);
    assert.ok(await waitFor(() => [lost, fine, relayed, resumed].every((s) => statusOf(s.id)?.value === 'idle'), 3000), 'all started');
    await sleep(50);

    // Each is asked something and answers. Of two, the events come: from Claude itself, and through the relay.
    await post('fine', '/hook', { hook_event_name: 'UserPromptSubmit' });
    await post('relayed', '/hook', { hook_event_name: 'UserPromptSubmit' });
    for (const name of ['lost', 'fine', 'relayed']) await appendFile(transcriptOf(name), asked('hello') + answer('Hi.'));
    await post('fine', '/hook', { hook_event_name: 'Stop' });
    await post('relayed', '/hook', { hook_event_name: 'Stop' });
    // The status line runs as a conversation goes on, whatever becomes of the events.
    for (const name of ['lost', 'fine', 'relayed', 'resumed']) await post(name, '/status', { model: { display_name: 'Haiku 5.5' } });

    assert.ok(await waitFor(() => statusOf(lost.id)?.value === 'unobserved', 6000), 'noticed');
    assert.deepEqual([statusOf(lost.id)?.value, statusOf(lost.id)?.reason], ['unobserved', HOOKS_LOST_REASON]);
    // The others were looked at a moment after it: by now each would say so too.
    await sleep(500);
    assert.equal(statusOf(fine.id)?.value, 'idle', 'its events came');
    assert.equal(statusOf(relayed.id)?.value, 'idle', 'nothing was awaited from its Claude');
    assert.equal(statusOf(resumed.id)?.value, 'idle', 'nobody has asked it anything since it started');
    // Text is not typed into a session whose dialogs cannot be known.
    assert.deepEqual(await client.compose(lost.id, { text: 'hello', enterDelayMs: 50, quietMs: 50 }), { sent: false, submitted: false, reason: 'unobserved' });

    // An event that comes after all puts its state right.
    await post('lost', '/hook', { hook_event_name: 'UserPromptSubmit' });
    assert.ok(await waitFor(() => statusOf(lost.id)?.value === 'working', 2000));
    await post('lost', '/hook', { hook_event_name: 'Stop' });
    assert.ok(await waitFor(() => statusOf(lost.id)?.value === 'idle', 2000));
    for (const session of [lost, fine, relayed, resumed]) await client.closeSession(session.id);
  });

  test('from then on a session of that Claude gets commands again, the environment check says why, and another version is tried anew', async () => {
    assert.ok(await waitFor(() => readAppSettings(app.stateDir).postedHooksLost === SINCE, 3000), 'kept in settings.json');
    assert.deepEqual(await launchOnce(), { stop: 'command', start: 'command', direct: undefined });
    assert.ok((await sessions()).every((s) => s.status.reason !== HOOKS_LOST_REASON), 'none of them is left');

    const said = async (lang: string) => ((await request(app.port, 'GET', '/api/env?refresh=1', { headers: { ...headers, 'accept-language': lang } })).json as EnvReport).messages.find((m) => m.id === 'ENV_CLAUDE_HOOKS_NOT_POSTED');
    // Nothing is to be done about it, and that is what its one step says.
    assert.deepEqual(await said('ko'), { id: 'ENV_CLAUDE_HOOKS_NOT_POSTED', level: 'info', text: `Claude Code ${SINCE}: 직접 보낸 hook이 오지 않아 이전처럼 명령으로 받습니다.`, steps: [{ text: '할 일 없음 · 상태는 그대로 보입니다' }] });
    assert.equal((await said('en'))?.text, `Claude Code ${SINCE}: the hook events it was to send itself did not arrive, so they are taken through commands as before.`);

    // The Claude is another one now: what was seen of the old one says nothing of it.
    installFakeClaude(bin, '2.1.999');
    assert.equal(await said('ko'), undefined);
    assert.deepEqual(await launchOnce(), { stop: 'http', start: 'command', direct: true });
  });
});
