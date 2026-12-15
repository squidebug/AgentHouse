import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { childEnv, envWithout } from '../src/shared/child-env';
import { inElectron, ownNode, RUN_AS_NODE, type Runtime } from '../src/shared/own-node';
import { needsNode, nodeProgram, resolveCli, resolveShim, scriptCommand, scriptNode } from '../src/web/cli/resolve';
import { EnvService } from '../src/web/doctor';
import { cliChecks, noCliCheck } from '../src/web/doctor-command';
import { installFakeClaude, login, request, startServer } from './helpers';

const isWindows = process.platform === 'win32';
const windowsOnly = { skip: !isWindows };
// The desktop app's Node, as a process on it describes itself, and a node of the user's.
const app: Runtime = { execPath: path.join(os.tmpdir(), 'AgentHouse', 'AgentHouse.exe'), versions: { node: '24.22.3', electron: '45.4.1' } };
const plain: Runtime = { execPath: process.execPath, versions: { node: process.versions.node } };

/** A file that passes for node in a folder. */
function nodeIn(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, isWindows ? 'node.exe' : 'node');
  writeFileSync(file, '');
  if (!isWindows) chmodSync(file, 0o755);
  return file;
}

test("AgentHouse's own scripts start on the runtime that runs this one", () => {
  assert.equal(inElectron(plain), false);
  assert.deepEqual(ownNode(plain), { file: process.execPath, env: {} }, "a node of the user's needs nothing besides");
  assert.equal(inElectron(app), true);
  assert.deepEqual(ownNode(app), { file: app.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }, "the app's exe runs a script only with the variable");
  assert.equal(inElectron(), false, "the tests run on a node of the user's");
});

test("what makes the app's exe run as node is not passed on to a session", () => {
  const env = childEnv({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', ELECTRON_ENABLE_LOGGING: '1' });
  assert.equal(env[RUN_AS_NODE], undefined, 'an editor started from the session would run as node with it');
  assert.equal(env.ELECTRON_ENABLE_LOGGING, '1', "the user's own settings for Electron apps are kept");
  assert.deepEqual(envWithout({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', CLAUDECODE: '1' }, [RUN_AS_NODE]), { PATH: '/bin', CLAUDECODE: '1' }, 'nor to anything else that is started, which keeps the rest');
});

test('on Windows a variable is the same in any case', windowsOnly, () => {
  const env = childEnv({ Electron_Run_As_Node: '1', ClaudeCode: '1', Path: 'C:\\bin' });
  assert.deepEqual(Object.keys(env).sort(), ['COLORTERM', 'Path', 'TERM']);
});

test("a script of the user's runs on a node of the user's, never on the app's own", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-node-'));
  try {
    const onPath = nodeIn(path.join(root, 'bin'));
    const env = { PATH: [path.join(root, 'empty'), path.join(root, 'bin')].join(path.delimiter) };
    assert.equal(scriptNode(null, { runtime: plain, env: { PATH: '' } }), process.execPath, 'the node that runs the server runs it');
    assert.equal(scriptNode(null, { runtime: app, env }), onPath, "the app's exe is no terminal program: the first node on PATH");
    assert.equal(scriptNode(null, { runtime: app, env: { PATH: '' } }), null, 'without one the script cannot run');
    const beside = nodeIn(path.join(root, 'npm'));
    assert.equal(scriptNode(path.join(root, 'npm'), { runtime: app, env }), beside, 'the node beside a shim comes first, as the shim itself says');
    // A script as a terminal starts it (a CLI's, the test double): that node with the script, or nothing.
    const script = path.join(root, 'fake-agent.mjs');
    assert.deepEqual(scriptCommand(script, null, { runtime: app, env }), { file: onPath, args: [script] });
    assert.deepEqual(scriptCommand(script, null, { runtime: plain, env: { PATH: '' } }), { file: process.execPath, args: [script] });
    assert.equal(scriptCommand(script, null, { runtime: app, env: { PATH: '' } }), null);
    // The node the bare name runs in every shell, which is what the relay's bare line counts on: a program on PATH.
    assert.equal(nodeProgram(env), onPath);
    assert.equal(nodeProgram({ PATH: '' }), null);
    if (isWindows) {
      // A version manager's shim is run for `node` by cmd and PowerShell; Git Bash finds no `node` in its folder.
      const shims = path.join(root, 'shims');
      mkdirSync(shims);
      writeFileSync(path.join(shims, 'node.cmd'), '@echo off\r\n');
      assert.equal(nodeProgram({ PATH: shims }), null, 'a node.cmd is no program');
      assert.equal(nodeProgram({ PATH: [shims, path.join(root, 'bin')].join(path.delimiter) }), onPath, 'the program further along PATH is the one');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("in the desktop app an npm shim's script resolves to a node of the user's, or to nothing", windowsOnly, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-shim-'));
  try {
    const script = path.join(dir, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, '');
    const shim = path.join(dir, 'npm', 'claude.cmd');
    const text = '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n';
    writeFileSync(shim, text);
    const onPath = nodeIn(path.join(dir, 'bin'));
    const withNode = { runtime: app, env: { PATH: path.join(dir, 'bin') } };
    const without = { runtime: app, env: { PATH: '' } };
    assert.deepEqual(resolveShim(shim, text, withNode), { file: onPath, args: [script] });
    assert.equal(needsNode(shim, withNode), false);
    assert.equal(resolveShim(shim, text, without), null, 'nothing a terminal can run');
    assert.equal(needsNode(shim, without), true, 'and the reason is known');
    assert.equal(needsNode(shim, { runtime: plain, env: { PATH: '' } }), false, "a node of the user's runs it itself");
    // The same of a whole PATH, in one look at it: what can start, and whether a script was left out for want of a node.
    const npm = path.join(dir, 'npm');
    assert.deepEqual(resolveCli('claude', { runtime: app, env: { PATH: npm } }), { installs: [], nodeless: true });
    assert.deepEqual(resolveCli('claude', { runtime: app, env: { PATH: [npm, path.join(dir, 'bin')].join(path.delimiter) } }), { installs: [{ shim, file: onPath, args: [script] }], nodeless: false });
    assert.deepEqual(resolveCli('claude', { runtime: plain, env: { PATH: npm } }), { installs: [{ shim, file: process.execPath, args: [script] }], nodeless: false });
    assert.deepEqual(resolveCli('claude', { runtime: app, env: { PATH: path.join(dir, 'bin') } }), { installs: [], nodeless: false }, 'not there at all');
    const beside = nodeIn(path.join(dir, 'npm'));
    assert.deepEqual(resolveShim(shim, text, without), { file: beside, args: [script] });

    // A shim to a native program is the same on any runtime.
    const exe = path.join(dir, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    mkdirSync(path.dirname(exe), { recursive: true });
    writeFileSync(exe, '');
    const native = '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n';
    assert.deepEqual(resolveShim(shim, native, without), { file: exe, args: [] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the environment check says which Node runs the servers', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-which-node-'));
  try {
    // An empty folder to look in: no CLI is found, so none is run.
    const inApp = (await new EnvService(dir, undefined, undefined, dir, app).report(true)).node;
    assert.deepEqual([inApp.version, inApp.electron, inApp.major, inApp.eol], ['24.22.3', '45.4.1', 24, false], "the desktop app's own");
    const own = (await new EnvService(dir, undefined, undefined, dir, plain).report(true)).node;
    assert.deepEqual([own.version, 'electron' in own], [process.versions.node, false], "a node of the user's");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the environment check says so when a CLI is a script and no node is there to run it', windowsOnly, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-nodeless-'));
  try {
    const bin = path.join(dir, 'bin');
    installFakeClaude(bin);
    // Only its own folder is searched, for the CLI and for a node: it holds the shim and its script.
    const report = await new EnvService(dir, undefined, undefined, bin, app).report(true);
    assert.deepEqual(report.clis.claude.installs, [], 'not listed: nothing here can start it');
    const said = report.messages.find((m) => m.id === 'ENV_CLAUDE_NEEDS_NODE');
    assert.equal(said?.level, 'warn', JSON.stringify(report.messages));
    assert.match(said?.text ?? '', /node/);
    assert.equal((await new EnvService(dir, undefined, undefined, bin, app).report(true, 'en')).messages.find((m) => m.id === 'ENV_CLAUDE_NEEDS_NODE')?.text, 'Claude Code is installed as a Node.js script, and no node was found to run it.');
    assert.ok(!report.messages.some((m) => m.id === 'ENV_CODEX_NEEDS_NODE'), 'only of the CLI it is true of');
    // What to do about it: its own installer puts a program there that needs no node.
    assert.deepEqual(said?.steps?.[0]?.code, [{ text: 'irm https://claude.ai/install.ps1 | iex' }]);
    // The doctor in the terminal says the same of it, not that it is missing with a command to install it.
    assert.deepEqual(cliChecks(report.clis.claude, report.clis.codex, report.messages), [{ level: 'warn', label: 'Claude Code', detail: said?.text, steps: said?.steps }]);
    // With no other CLI nothing can start, and that is said too: without the command that installs what is installed.
    const nothing = report.messages.find((m) => m.id === 'ENV_NO_CLI');
    assert.deepEqual([nothing?.level, nothing?.command, nothing?.steps], ['error', undefined, undefined], JSON.stringify(nothing));
    assert.deepEqual(noCliCheck(report.messages), [{ level: 'error', label: 'CLI', detail: nothing?.text }]);
    // Where no CLI is there at all, installing one is what helps, in the page and in the terminal.
    const bare = (await new EnvService(dir, undefined, undefined, path.join(dir, 'empty'), app).report(true)).messages.find((m) => m.id === 'ENV_NO_CLI');
    assert.equal(bare?.command, 'irm https://claude.ai/install.ps1 | iex');
    assert.deepEqual(noCliCheck(bare ? [bare] : []), [{ level: 'error', label: 'CLI', detail: nothing?.text, steps: bare?.steps }]);
    assert.deepEqual(noCliCheck(report.messages.filter((m) => m.id !== 'ENV_NO_CLI')), [], 'said only when the environment check says it');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a session of a CLI that is a script with no node to run it is refused for that reason, not as a CLI that is missing', windowsOnly, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-nodeless-start-'));
  const bin = path.join(dir, 'bin');
  installFakeClaude(bin);
  // A web server whose environment check looks in that folder alone, as the desktop app's Node would.
  const server = await startServer({ cliPath: bin, runtime: app });
  try {
    const headers = { authorization: await login(server), origin: `http://127.0.0.1:${server.port}` };
    const refused = await request(server.port, 'POST', '/api/sessions', { headers, body: { vendor: 'claude', cwd: dir } });
    // No command to install it: it is installed.
    assert.deepEqual([refused.status, refused.json], [409, { error: 'Claude Code가 Node.js 스크립트로 설치되어 있는데, 실행할 node를 찾지 못했습니다.', code: 'ENV_CLI_MISSING' }]);
    const inEnglish = await request(server.port, 'POST', '/api/sessions', { headers: { ...headers, 'accept-language': 'en' }, body: { vendor: 'claude', cwd: dir } });
    assert.equal((inEnglish.json as { error?: string }).error, 'Claude Code is installed as a Node.js script, and no node was found to run it.');
    // A CLI that is not there at all is said to be missing, with the command that installs it.
    const missing = await request(server.port, 'POST', '/api/sessions', { headers, body: { vendor: 'codex', cwd: dir } });
    assert.deepEqual([missing.status, (missing.json as { code?: string; command?: string }).code, typeof (missing.json as { command?: string }).command], [409, 'ENV_CLI_MISSING', 'string']);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
