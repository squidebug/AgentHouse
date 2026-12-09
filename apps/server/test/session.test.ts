import assert from 'node:assert/strict';
import { appendFile, chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { SessionInfo } from '@agenthouse/protocol';
import { createSessionHost, type SessionHost } from '../src/host/server';
import { allowSpawnHelper, pasteText } from '../src/host/session';
import { childEnv } from '../src/shared/child-env';
import { isAlive } from '../src/shared/kill-tree';
import { HostClient } from '../src/web/host-client';
import { fakeSpec as spec, plain, request, screenText, sleep, tempStateDir, waitFor, type Socket } from './helpers';

let stateDir: string;
let host: SessionHost;
let client: HostClient;

before(async () => {
  stateDir = await tempStateDir();
  // Small, so the stalled viewer below falls behind whatever the OS buffers on the socket.
  host = await createSessionHost({ stateDir, idleExitMs: null, viewerBacklog: { max: 256 * 1024, resyncBelow: 64 * 1024 } });
  client = await HostClient.connect({ stateDir, spawn: false });
});

after(async () => {
  client.close();
  await host.close();
  await rm(stateDir, { recursive: true, force: true });
});

function watch(info: SessionInfo) {
  const ws = client.openTerminal(info.id);
  const messages: Socket['messages'] = [];
  ws.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
  const opened = new Promise((resolve) => ws.once('open', resolve));
  return { ws, messages, opened, send: (data: string) => ws.send(JSON.stringify({ type: 'input', data })) };
}

describe('a session in the host', () => {
  test('Esc during a turn: the transcript says it was interrupted, though no hook does', async () => {
    const config = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-claude-config-'));
    const transcript = path.join(config, 'projects', 'C--work', 'cli-session.jsonl');
    await mkdir(path.dirname(transcript), { recursive: true });
    await writeFile(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'count to 1500' } })}\n`);
    const info = await client.spawn(spec({ vendor: 'claude', hookToken: 'hook-secret', env: { ...childEnv(), CLAUDE_CONFIG_DIR: config } }));
    const hook = (body: object) => request(client.port, 'POST', '/hook', { headers: { authorization: 'Bearer hook-secret' }, body });
    const status = () => client.get(info.id)?.status;
    const terminal = watch(info);
    try {
      await terminal.opened;
      await hook({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'cli-session', transcript_path: transcript });
      await hook({ hook_event_name: 'UserPromptSubmit' });
      assert.ok(await waitFor(() => status()?.value === 'working', 2000));

      // Esc that only closed a menu: the transcript has no marker, so the turn goes on.
      terminal.send('\x1b');
      await sleep(1800);
      assert.equal(status()?.value, 'working');

      await appendFile(transcript, `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } })}\n`);
      terminal.send('\x1b');
      assert.ok(await waitFor(() => status()?.value === 'idle', 3000), 'idle after the marker');
      assert.equal(status()?.reason, 'interrupted');
    } finally {
      terminal.ws.close();
      await client.closeSession(info.id);
      await rm(config, { recursive: true, force: true });
    }
  });

  test('a real CLI is ended with Ctrl+C first, not killed', async () => {
    const info = await client.spawn(spec({ vendor: 'claude' }));
    const terminal = watch(info);
    await terminal.opened;
    assert.ok(await waitFor(() => plain(screenText(terminal.messages)).includes('fake-agent ready'), 5000));
    const closed = await client.closeSession(info.id);
    assert.deepEqual(closed, { exited: true, stillAlive: false });
    // The fake prints this when it gets Ctrl+C; a killed process prints nothing more.
    assert.ok(await waitFor(() => plain(screenText(terminal.messages)).includes('bye'), 2000), 'it saw Ctrl+C and quit by itself');
    terminal.ws.close();
  });

  test('a viewer that stops reading is dropped from the live stream and resynced, the CLI never waits', async () => {
    const info = await client.spawn(spec());
    const terminal = watch(info);
    try {
      await terminal.opened;
      assert.ok(await waitFor(() => plain(screenText(terminal.messages)).includes('fake-agent ready'), 5000));
      terminal.send('flood');
      terminal.ws.pause();
      await sleep(4000);
      terminal.ws.resume();
      assert.ok(await waitFor(() => terminal.messages.filter((m) => m.type === 'snapshot').length >= 2, 30_000), 'resynced from a snapshot');
      assert.ok(await waitFor(() => plain(screenText(terminal.messages.slice(-50))).includes('flood done'), 30_000), 'and back on the live screen');
      assert.ok(isAlive(info.pid));
    } finally {
      terminal.ws.close();
      await client.closeSession(info.id);
    }
  });

  test('a CLI that ended by itself still shows its last screen to a viewer that comes later', async () => {
    const info = await client.spawn(spec());
    const first = watch(info);
    try {
      await first.opened;
      assert.ok(await waitFor(() => plain(screenText(first.messages)).includes('fake-agent ready'), 5000));
      first.send('exit');
      assert.ok(await waitFor(() => client.get(info.id)?.state === 'exited', 5000), 'it quit by itself');
      first.ws.close();
      // Past the moment the host lets the mirror go and keeps the screen as text.
      await sleep(2000);
      const later = watch(info);
      await later.opened;
      assert.ok(await waitFor(() => later.messages.some((m) => m.type === 'snapshot'), 3000), 'a snapshot for the late viewer');
      const screen = plain(screenText(later.messages));
      assert.ok(screen.includes('fake-agent ready') && screen.includes('bye'), 'the whole last screen');
      assert.equal(client.get(info.id)?.screen, true);
      later.ws.close();
    } finally {
      await client.closeSession(info.id);
    }
  });

  test('a new size shows in the session list without waiting for a status change', async () => {
    const info = await client.spawn(spec());
    const terminal = watch(info);
    try {
      await terminal.opened;
      assert.ok(await waitFor(() => plain(screenText(terminal.messages)).includes('fake-agent ready'), 5000));
      terminal.ws.send(JSON.stringify({ type: 'claim' }));
      terminal.ws.send(JSON.stringify({ type: 'resize', cols: 90, rows: 25 }));
      assert.ok(await waitFor(() => client.get(info.id)?.cols === 90 && client.get(info.id)?.rows === 25, 2000));
    } finally {
      terminal.ws.close();
      await client.closeSession(info.id);
    }
  });

  test('text sent for nobody waits while someone types in the terminal', async () => {
    const info = await client.spawn(spec());
    const terminal = watch(info);
    try {
      await terminal.opened;
      assert.ok(await waitFor(() => plain(screenText(terminal.messages)).includes('fake-agent ready'), 5000));
      terminal.send('a');
      const held = await client.compose(info.id, { text: 'for nobody', verify: true });
      assert.deepEqual(held, { sent: false, submitted: false, reason: 'typing' });
      // What the user sends themselves goes at once.
      const sent = await client.compose(info.id, { text: 'from the composer', enterDelayMs: 50, quietMs: 50 });
      assert.equal(sent.submitted, true);
    } finally {
      terminal.ws.close();
      await client.closeSession(info.id);
    }
  });

  test('text sent for nobody waits while Claude itself says the session waits for the user, though no hook told of a dialog', async () => {
    // Stands in for `claude agents --json`: it prints what the file next to it says.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-agents-cmd-'));
    const list = path.join(dir, 'agents.json');
    const script = path.join(dir, 'agents.mjs');
    await writeFile(script, `import { readFileSync } from 'node:fs';\nprocess.stdout.write(readFileSync(${JSON.stringify(list)}, 'utf8'));\n`);
    await writeFile(list, '[]');
    const info = await client.spawn(spec({ vendor: 'claude', hookToken: 'asked-secret', agentsCommand: { file: process.execPath, args: [script] } }));
    // The session is in that list as Claude lists its own: by its process.
    const says = (status: string, waitingFor: string | null = null) => writeFile(list, JSON.stringify([{ pid: info.pid, status, waitingFor }]));
    await says('idle');
    const hook = (body: object) => request(client.port, 'POST', '/hook', { headers: { authorization: 'Bearer asked-secret' }, body });
    const status = () => client.get(info.id)?.status.value;
    const terminal = watch(info);
    const screen = () => plain(screenText(terminal.messages));
    try {
      await terminal.opened;
      assert.ok(await waitFor(() => screen().includes('fake-agent ready'), 5000));
      // As far as its hooks say, it is idle: it has started, and no event told of a dialog.
      await hook({ hook_event_name: 'SessionStart', source: 'startup', session_id: 'asked-session' });
      assert.ok(await waitFor(() => status() === 'idle', 2000));

      // A dialog that no hook reported is open: Claude's own list says the session waits.
      await says('waiting', 'permission prompt');
      const held = await client.compose(info.id, { text: 'for nobody', verify: true });
      assert.deepEqual(held, { sent: false, submitted: false, reason: 'awaiting_permission' });
      await sleep(300);
      assert.ok(!screen().includes('for nobody'), 'nothing was typed into the dialog');
      assert.equal(status(), 'idle', 'the hooks say idle as before: what held the text back is the answer of the CLI');

      // Once Claude says it waits no longer, the same text goes.
      await says('idle');
      const sent = await client.compose(info.id, { text: 'for nobody', verify: true, enterDelayMs: 50, quietMs: 50 });
      assert.deepEqual(sent, { sent: true, submitted: true });
      assert.ok(await waitFor(() => screen().includes('for nobody'), 3000));
    } finally {
      terminal.ws.close();
      await client.closeSession(info.id);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

test('text for a paste loses its control characters, those past the first 128 too; a tab and line breaks stay', () => {
  const at = (code: number) => String.fromCharCode(code);
  // C1, the controls of one character: U+009B is CSI by itself, as ESC [ is; U+009D begins an OSC and
  // U+009F an APC, which a terminal that takes them reads to their end.
  assert.equal(pasteText(`one${at(0x80)}two${at(0x9b)}201~three${at(0x9d)}four${at(0x9f)}`), 'onetwo201~threefour');
  // C0 and DEL.
  assert.equal(pasteText(`a${at(0x00)}b${at(0x1b)}[201~c${at(0x03)}d${at(0x7f)}e`), 'ab[201~cde');
  // What a text is made of stays: a tab, and line breaks as the Enter a terminal would send.
  assert.equal(pasteText(`tab${at(0x09)}one${at(0x0d)}${at(0x0a)}two${at(0x0a)}three${at(0x0d)}four`), `tab${at(0x09)}one${at(0x0d)}two${at(0x0d)}three${at(0x0d)}four`);
  // What comes after C1 is text: a no-break space, a letter with an accent, Korean.
  assert.equal(pasteText(`${at(0xa0)}${at(0xe9)} 한글`), `${at(0xa0)}${at(0xe9)} 한글`);
});

// Windows has no such right to give: a file there runs or not by its name.
test("macOS: node-pty's helper, shipped as a file that may not be run, is made runnable", { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-pty-'));
  try {
    const shipped = path.join(root, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper');
    const built = path.join(root, 'build', 'Release', 'spawn-helper');
    for (const file of [shipped, built]) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, '');
    }
    await chmod(shipped, 0o644);
    await chmod(built, 0o700);
    allowSpawnHelper(root);
    assert.equal((await stat(shipped)).mode & 0o777, 0o755);
    assert.equal((await stat(built)).mode & 0o777, 0o700, 'one that can be run is left as it is');
    // No helper at all (node-pty laid out another way): nothing to do, and nothing thrown.
    allowSpawnHelper(path.join(root, 'nowhere'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
