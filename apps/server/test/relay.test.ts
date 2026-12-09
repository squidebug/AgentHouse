import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { relayPath } from '../src/relay/path';
import type { Runtime } from '../src/shared/own-node';
import { relayCommand } from '../src/web/cli/launch';

interface Received {
  path: string | undefined;
  auth: string | undefined;
  /** What the relay says of the session's other events (`x-agenthouse-hooks`). */
  hooks: string | string[] | undefined;
  body: string;
}

const received: Received[] = [];
let server: http.Server;
let port: number;
let dir: string;

// What Claude Code runs commands with: Git Bash on Windows, sh elsewhere.
const shell = process.platform === 'win32' ? ['C:\\Program Files\\Git\\bin\\bash.exe'].find((p) => existsSync(p)) : '/bin/sh';

before(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-relay-'));
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ path: req.url, auth: req.headers.authorization, hooks: req.headers['x-agenthouse-hooks'], body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  // A program that just ran may be held for a moment yet.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

let configs = 0;
async function runRelay(mode: 'hook' | 'status' | 'subagent', config: object, input: string, env: NodeJS.ProcessEnv = {}) {
  const configPath = path.join(dir, `relay-${(configs += 1)}.json`);
  await writeFile(configPath, JSON.stringify(config));
  const started = Date.now();
  return new Promise<{ code: number | null; stdout: string; ms: number }>((resolve) => {
    const child = spawn(process.execPath, [relayPath(), mode, configPath], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), ms: Date.now() - started }));
    child.stdin.end(input);
  });
}

describe('hook relay', () => {
  test('a hook event goes to the host with the session token; nothing is printed', async () => {
    const event = JSON.stringify({ hook_event_name: 'Stop', session_id: 'abc' });
    const result = await runRelay('hook', { port, token: 'secret' }, event);
    assert.deepEqual([result.code, result.stdout], [0, ''], 'silent, exit 0: hook output could reach the model');
    const posted = received.find((r) => r.path === '/hook');
    assert.ok(posted);
    assert.equal(posted.auth, 'Bearer secret');
    assert.equal(posted.body, event);
    assert.equal(posted.hooks, undefined, 'a relay that passes on every event says nothing more');
  });

  test("where Claude posts the session's other events itself, the relay says so with the one it passes on", async () => {
    const event = JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'direct' });
    assert.deepEqual(await runRelay('hook', { port, token: 'direct-secret', direct: true }, event).then((r) => [r.code, r.stdout]), [0, '']);
    assert.deepEqual(
      received.filter((r) => r.auth === 'Bearer direct-secret').map((r) => [r.path, r.hooks, r.body]),
      [['/hook', 'direct', event]],
    );
    // A status line says nothing of hooks, whatever the session's are.
    await runRelay('status', { port, token: 'direct-status', direct: true }, '{"model":{}}');
    assert.deepEqual(
      received.filter((r) => r.auth === 'Bearer direct-status').map((r) => [r.path, r.hooks]),
      [['/status', undefined]],
    );
  });

  test('the same command line works when Claude runs hooks in PowerShell (Windows without Git Bash)', { skip: process.platform !== 'win32' }, async () => {
    const configPath = path.join(dir, 'relay-powershell.json');
    await writeFile(configPath, JSON.stringify({ port, token: 'ps-secret' }));
    const command = `node "${relayPath().replace(/\\/g, '/')}" hook "${configPath.replace(/\\/g, '/')}"`;
    const powershell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const event = JSON.stringify({ hook_event_name: 'Stop', session_id: 'ps' });
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('close', resolve);
      child.stdin.end(event);
    });
    assert.equal(code, 0);
    assert.ok(received.some((r) => r.auth === 'Bearer ps-secret' && r.body === event), 'the event reached the host');
  });

  test('when the host is unreachable the relay still exits 0 at once', async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const deadPort = (closed.address() as AddressInfo).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    // What starting the relay alone takes right now (nothing to send): several times longer while the
    // other test files run. A refused connection adds next to nothing; waiting for a timeout would add 1.5 s.
    const idle = await runRelay('hook', {}, '{}');
    const result = await runRelay('hook', { port: deadPort, token: 'secret' }, '{}');
    assert.deepEqual([result.code, result.stdout], [0, '']);
    assert.ok(result.ms < idle.ms + 1000, `took ${result.ms} ms, ${idle.ms} ms with nothing to send`);
  });

  test("as the status line it prints the user's own status line, unchanged", { skip: !shell }, async () => {
    const input = JSON.stringify({ model: { display_name: 'Haiku 5.5' } });
    const command = 'cat > /dev/null; printf "user-status \\342\\234\\223"';
    const result = await runRelay('status', { port, token: 'secret', statusCommand: command }, input, { SHELL: shell });
    assert.deepEqual([result.code, result.stdout], [0, 'user-status ✓']);
    assert.ok(received.some((r) => r.path === '/status' && r.body === input), 'the status line input also reaches the host');
  });

  test('on Windows without SHELL it runs what the user named as Git Bash for Claude, before the one Git installed', { skip: process.platform !== 'win32' || !shell }, async () => {
    const config = { port, token: 'secret', statusCommand: 'printf installed-bash' };
    const installed = await runRelay('status', config, '{}', { SHELL: undefined, CLAUDE_CODE_GIT_BASH_PATH: undefined });
    assert.deepEqual([installed.code, installed.stdout], [0, 'installed-bash']);
    // Which one ran is told by naming a program that is no shell: node takes `-c` as "check this file" and prints nothing.
    // (The usual places cannot be hidden instead: Windows sets ProgramFiles again for every new process.)
    const named = await runRelay('status', config, '{}', { SHELL: undefined, CLAUDE_CODE_GIT_BASH_PATH: process.execPath });
    assert.deepEqual([named.code, named.stdout], [0, '']);
    const bare = await runRelay('status', config, '{}', { SHELL: undefined, CLAUDE_CODE_GIT_BASH_PATH: path.basename(process.execPath) });
    assert.deepEqual([bare.code, bare.stdout], [0, 'installed-bash'], 'a bare name is not run: it could be a file of the current folder');
    // SHELL as Cygwin sets it. Windows would look for it on the current drive, where any account may put a file.
    const driveless = await runRelay('status', config, '{}', { SHELL: '/usr/bin/bash', CLAUDE_CODE_GIT_BASH_PATH: undefined });
    assert.deepEqual([driveless.code, driveless.stdout], [0, 'installed-bash'], 'nor a path without its drive');
  });

  test("what made the desktop app's exe run the relay is not passed on to the user's command", { skip: !shell }, async () => {
    const command = 'cat > /dev/null; printf "[%s]" "$ELECTRON_RUN_AS_NODE"';
    const result = await runRelay('status', { port, token: 'secret', statusCommand: command }, '{}', { SHELL: shell, ELECTRON_RUN_AS_NODE: '1' });
    assert.deepEqual([result.code, result.stdout], [0, '[]'], 'a status line that starts an Electron app would get a node instead');
  });

  test("the command line for the desktop app's Node reads right in each shell Claude runs it with", { skip: !shell }, async () => {
    // node stands in for the app's exe (it takes the variable for nothing): what is checked is how a shell reads the line,
    // with a folder a user's machine may have. The four letters after (x86) are the typographic single quotes, which
    // PowerShell reads as '; ]x[ is no valid pattern, and PowerShell looks a program's path up as one.
    const odd = path.join(dir, `it's a 폴더 $HOME (x86) ${String.fromCharCode(0x2018, 0x2019, 0x201a, 0x201b)} ]x[ ${'`'}y`);
    await mkdir(odd, { recursive: true });
    // The program lies in that folder too: a copy of node (a second name of the file that runs this test could not be removed on Windows).
    const program = path.join(odd, path.basename(process.execPath));
    await copyFile(process.execPath, program);
    const standIn: Runtime = { execPath: program, versions: { node: process.versions.node, electron: '45.4.1' } };
    const configPath = path.join(odd, 'relay.json');
    await writeFile(configPath, JSON.stringify({ port, token: 'app-secret', statusCommand: 'cat > /dev/null; printf "[%s]" "$ELECTRON_RUN_AS_NODE"' }));
    const through = (file: string, args: string[], input: string) =>
      new Promise<{ code: number | null; stdout: string }>((resolve) => {
        const child = spawn(file, args, { stdio: ['pipe', 'pipe', 'ignore'] });
        const out: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
        child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8') }));
        child.stdin.end(input);
      });
    const arrived = (body: string) => received.some((r) => r.auth === 'Bearer app-secret' && r.body === body);

    const inBash = { runtime: standIn, nodeOnPath: false, shell: 'bash' as const };
    const event = JSON.stringify({ hook_event_name: 'Stop', session_id: 'app-bash', note: '한글 "quoted" $HOME' });
    assert.deepEqual(await through(shell!, ['-c', relayCommand('hook', configPath, inBash).command], event), { code: 0, stdout: '' });
    assert.ok(arrived(event), 'the event reached the host');
    // The variable is the relay's alone: the user's own status line command starts without it.
    assert.deepEqual(await through(shell!, ['-c', relayCommand('status', configPath, inBash).command], '{"status":"bash"}'), { code: 0, stdout: '[]' });
    assert.ok(arrived('{"status":"bash"}'));

    if (process.platform !== 'win32') return;
    const powershell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const inPowerShell = { runtime: standIn, nodeOnPath: false, shell: 'powershell' as const };
    const other = JSON.stringify({ hook_event_name: 'Stop', session_id: 'app-powershell', note: '한글 "quoted" $HOME' });
    assert.deepEqual(await through(powershell, ['-NoProfile', '-NonInteractive', '-Command', relayCommand('hook', configPath, inPowerShell).command], other), { code: 0, stdout: '' });
    assert.ok(arrived(other), 'the event reached the host through PowerShell');
    assert.deepEqual(await through(powershell, ['-NoProfile', '-NonInteractive', '-Command', relayCommand('status', configPath, inPowerShell).command], '{"status":"powershell"}'), { code: 0, stdout: '[]' });
    assert.ok(arrived('{"status":"powershell"}'));
    // PowerShell keeps a variable that was set for whatever it starts next: the line takes it away after the relay.
    const after = await through(powershell, ['-NoProfile', '-NonInteractive', '-Command', `${relayCommand('hook', configPath, inPowerShell).command}; "[$env:ELECTRON_RUN_AS_NODE]"`], other);
    assert.equal(after.stdout.trim(), '[]', 'what PowerShell starts after the relay does not have it');
  });

  test("the command line for a node of the user's that the bare name does not find reads right in each shell too", { skip: !shell }, async () => {
    // A folder as odd as the one above, and the program in it is what it is, a node: there is no variable to set.
    const odd = path.join(dir, `a node's 폴더 $HOME (x86) ${String.fromCharCode(0x2018, 0x2019, 0x201a, 0x201b)} ]x[ ${'`'}y`);
    await mkdir(odd, { recursive: true });
    const program = path.join(odd, path.basename(process.execPath));
    await copyFile(process.execPath, program);
    const byPath: Runtime = { execPath: program, versions: { node: process.versions.node } };
    const configPath = path.join(odd, 'relay.json');
    await writeFile(configPath, JSON.stringify({ port, token: 'node-secret' }));
    const through = (file: string, args: string[], input: string) =>
      new Promise<number | null>((resolve) => {
        const child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'] });
        child.on('close', resolve);
        child.stdin.end(input);
      });
    const arrived = (body: string) => received.some((r) => r.auth === 'Bearer node-secret' && r.body === body);

    const event = JSON.stringify({ hook_event_name: 'Stop', session_id: 'node-bash' });
    assert.equal(await through(shell!, ['-c', relayCommand('hook', configPath, { runtime: byPath, nodeOnPath: false, shell: 'bash' }).command], event), 0);
    assert.ok(arrived(event), 'the event reached the host');

    if (process.platform !== 'win32') return;
    // Windows without Git Bash: PowerShell reads the line. One quoted for bash is no command to it.
    const powershell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const other = JSON.stringify({ hook_event_name: 'Stop', session_id: 'node-powershell' });
    assert.equal(await through(powershell, ['-NoProfile', '-NonInteractive', '-Command', relayCommand('hook', configPath, { runtime: byPath, nodeOnPath: false, shell: 'powershell' }).command], other), 0);
    assert.ok(arrived(other), 'the event reached the host through PowerShell');
  });

  test('without a status line of the user it prints nothing', async () => {
    const result = await runRelay('status', { port, token: 'secret' }, '{}');
    assert.deepEqual([result.code, result.stdout], [0, '']);
  });

  test("as the sub-agent status line it passes the tasks on and prints the user's own, or nothing", { skip: !shell }, async () => {
    const input = JSON.stringify({ tasks: [{ id: 'a1', type: 'local_agent', agentType: 'Explore', status: 'running', tokenCount: 12 }] });
    const quiet = await runRelay('subagent', { port, token: 'secret', statusCommand: 'echo not-this-one' }, input, { SHELL: shell });
    assert.deepEqual([quiet.code, quiet.stdout], [0, ''], "nothing printed: Claude keeps its own rows");
    assert.ok(received.some((r) => r.path === '/subagents' && r.body === input), 'the tasks reach the host');
    const rows = await runRelay('subagent', { port, token: 'secret', subagentCommand: `cat > /dev/null; printf '{"id":"a1","content":"mine"}'` }, input, { SHELL: shell });
    assert.deepEqual([rows.code, rows.stdout], [0, '{"id":"a1","content":"mine"}']);
  });
});
