import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildLaunch, HOOK_EVENTS, LaunchError, relayCommand, sessionTitle, stateFolderRules } from '../src/web/cli/launch';
import { relayPath } from '../src/relay/path';
import type { Runtime } from '../src/shared/own-node';
import { STATUS_EVENTS } from '../src/claude/status';
import { versionAtLeast } from '../src/claude/versions';

const install = { file: 'claude.exe', args: [] };
const cwd = process.cwd();

test('only options the user picked become flags', async () => {
  const spec = await buildLaunch({ vendor: 'claude' }, install, cwd);
  assert.deepEqual(spec.args.slice(0, 1), ['--session-id']);
  assert.equal(spec.args.length, 2, 'just the pre-chosen session id');
  assert.match(String(spec.vendorSessionId), /^[0-9a-f-]{36}$/);
});

test('claude options map to its flags', async () => {
  const spec = await buildLaunch(
    { vendor: 'claude', title: '로그인 리팩터링', model: 'opus', effort: 'max', permissionMode: 'plan', theme: 'light' },
    install,
    cwd,
  );
  const args = spec.args.join(' ');
  assert.match(args, /--name 로그인 리팩터링/);
  assert.match(args, /--model opus/);
  assert.match(args, /--effort max/);
  assert.match(args, /--permission-mode plan/);
  const settingsPath = spec.args[spec.args.indexOf('--settings') + 1] ?? '';
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), { theme: 'light' });
  assert.equal(spec.tempPaths.length, 1);
  assert.ok(settingsPath.startsWith(spec.tempPaths[0] ?? '\0'), 'the settings file is listed for removal');
  await rm(spec.tempPaths[0] ?? '', { recursive: true, force: true });
  assert.equal(existsSync(settingsPath), false);
});

test('an observed claude session gets relay hooks and keeps the user status line', async () => {
  const configDir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-claude-config-'));
  await writeFile(path.join(configDir, 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: 'my-status --short', padding: 1 } }));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  try {
    const spec = await buildLaunch({ vendor: 'claude' }, install, cwd, { observe: { port: 4321, token: 'secret' } });
    const withAgents = await buildLaunch({ vendor: 'claude' }, install, cwd, { observe: { port: 4321, token: 'secret', subagents: true } });
    const settingsPath = spec.args[spec.args.indexOf('--settings') + 1] ?? '';
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    assert.deepEqual(Object.keys(settings.hooks).sort(), [...HOOK_EVENTS].sort());
    assert.ok(
      STATUS_EVENTS.every((name) => HOOK_EVENTS.includes(name)),
      'every event the status reads is subscribed',
    );
    const hook = settings.hooks.Stop[0].hooks[0];
    assert.equal(hook.async, true, 'Claude never waits for AgentHouse');
    const relayConfigPath = path.join(path.dirname(settingsPath), 'relay.json').replace(/\\/g, '/');
    for (const [command, mode] of [
      [hook.command, 'hook'],
      [settings.statusLine.command, 'status'],
    ] as const) {
      assert.ok(command.includes('relay.cjs') && command.includes(relayConfigPath), command);
      assert.match(command, new RegExp(`["'] '?${mode}'? ["']`), 'mode between the two paths');
    }
    assert.equal(settings.statusLine.padding, 1, "the user's padding is kept");
    const relayConfig = JSON.parse(readFileSync(relayConfigPath, 'utf8'));
    assert.deepEqual(relayConfig, { port: 4321, token: 'secret', statusCommand: 'my-status --short' });
    assert.equal(settings.subagentStatusLine, undefined, 'the sub-agent status line only where the CLI is known to have it');
    const agentSettings = JSON.parse(readFileSync(withAgents.args[withAgents.args.indexOf('--settings') + 1] ?? '', 'utf8'));
    assert.match(agentSettings.subagentStatusLine.command, /["'] '?subagent'? ["']/);
    await rm(spec.tempPaths[0] ?? '', { recursive: true, force: true });
    await rm(withAgents.tempPaths[0] ?? '', { recursive: true, force: true });
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
    await rm(configDir, { recursive: true, force: true });
  }
});

test('a claude that posts its hook events itself is given the host to post them to, and its token in a header; the start and the status lines stay commands', async () => {
  // A config folder with no status line of the user's in it: the relay is told of none to run.
  const configDir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-claude-config-'));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
  let made: string | undefined;
  try {
    const spec = await buildLaunch({ vendor: 'claude' }, install, cwd, { observe: { port: 4321, token: 'secret', subagents: true, http: true } });
    made = spec.tempPaths[0];
    const settingsPath = spec.args[spec.args.indexOf('--settings') + 1] ?? '';
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8')) as { hooks: Record<string, Array<{ hooks: Array<Record<string, unknown>> }>>; statusLine: { type: string }; subagentStatusLine: { type: string } };
    assert.deepEqual(Object.keys(settings.hooks).sort(), [...HOOK_EVENTS].sort());
    for (const name of HOOK_EVENTS) {
      const groups = settings.hooks[name] ?? [];
      assert.equal(groups.length, 1, name);
      const [hook, ...more] = groups[0]?.hooks ?? [];
      assert.equal(more.length, 0, name);
      // Claude sends a session's start no such way (2.1.337): it would never come.
      if (name === 'SessionStart') assert.deepEqual([hook?.type, hook?.async, String(hook?.command).includes('relay.cjs')], ['command', true, true]);
      // The answer is waited for, so not for long; and the token is not in the address, which Claude writes into the transcript.
      else assert.deepEqual(hook, { type: 'http', url: 'http://127.0.0.1:4321/hook', headers: { Authorization: 'Bearer secret' }, timeout: 5 }, name);
    }
    assert.deepEqual([settings.statusLine.type, settings.subagentStatusLine.type], ['command', 'command'], 'a status line is a command, whatever the hooks are');
    // The relay is told, so that it tells the host with the start it passes on.
    assert.deepEqual(JSON.parse(readFileSync(path.join(path.dirname(settingsPath), 'relay.json'), 'utf8')), { port: 4321, token: 'secret', direct: true });
    // Both files hold the token: the user's alone, where the system has such a thing to say.
    if (!isWindows) for (const name of ['settings.json', 'relay.json']) assert.equal(statSync(path.join(path.dirname(settingsPath), name)).mode & 0o777, 0o600, name);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
    if (made) await rm(made, { recursive: true, force: true });
    await rm(configDir, { recursive: true, force: true });
  }
});

const isWindows = process.platform === 'win32';
const slash = (file: string) => file.replace(/\\/g, '/');
// The desktop app's Node, as a process on it describes itself: its exe in a folder a user's machine may have.
const appNode: Runtime = { execPath: isWindows ? "C:\\Program Files\\Agent's House\\AgentHouse.exe" : "/opt/Agent's House/agenthouse", versions: { node: '24.22.3', electron: '45.4.1' } };

test("with a node of the user's on PATH the relay runs on it, whatever runs the server", () => {
  const config = path.join(os.tmpdir(), 'run', 'relay.json');
  const line = { command: `node "${slash(relayPath())}" hook "${slash(config)}"` };
  assert.deepEqual(relayCommand('hook', config, { nodeOnPath: true }), line);
  assert.deepEqual(relayCommand('hook', config, { nodeOnPath: true, runtime: appNode, shell: 'powershell' }), line, 'one line that reads the same in every shell, so no shell is named');
});

test("without one the desktop app's Node runs the relay itself: its exe, told to be a node for that one command", () => {
  const config = path.join(os.tmpdir(), "it's here", 'relay.json');
  const told = (shell: 'bash' | 'powershell') => (isWindows ? { shell } : {});
  const inBash = (file: string) => `'${slash(file).replace(/'/g, "'\\''")}'`;
  assert.deepEqual(relayCommand('status', config, { nodeOnPath: false, runtime: appNode, shell: 'bash' }), {
    command: `ELECTRON_RUN_AS_NODE=1 ${inBash(appNode.execPath)} ${inBash(relayPath())} 'status' ${inBash(config)}`,
    ...told('bash'),
  });
  // PowerShell cannot give a variable to one command: it is set for the relay and taken away after it.
  const inPowerShell = (file: string) => `'${slash(file).replace(/'/g, "''")}'`;
  assert.deepEqual(relayCommand('status', config, { nodeOnPath: false, runtime: appNode, shell: 'powershell' }), {
    command: `$env:ELECTRON_RUN_AS_NODE='1'; & ${inPowerShell(appNode.execPath)} ${inPowerShell(relayPath())} 'status' ${inPowerShell(config)}; $env:ELECTRON_RUN_AS_NODE=$null`,
    ...told('powershell'),
  });
});

test("a node of the user's that the bare name does not find runs the relay by its path, in a line for the shell that reads it", () => {
  const config = path.join(os.tmpdir(), "it's here", 'relay.json');
  const told = (shell: 'bash' | 'powershell') => (isWindows ? { shell } : {});
  const inBash = (file: string) => `'${slash(file).replace(/'/g, "'\\''")}'`;
  const inPowerShell = (file: string) => `'${slash(file).replace(/'/g, "''")}'`;
  // It is a node as it is: no variable to set. A line of quoted words is a command to bash and sh ...
  assert.deepEqual(relayCommand('status', config, { nodeOnPath: false, shell: 'bash' }), {
    command: `${inBash(process.execPath)} ${inBash(relayPath())} 'status' ${inBash(config)}`,
    ...told('bash'),
  });
  // ... and to PowerShell only after its call operator: without it PowerShell reads no command there.
  assert.deepEqual(relayCommand('status', config, { nodeOnPath: false, shell: 'powershell' }), {
    command: `& ${inPowerShell(process.execPath)} ${inPowerShell(relayPath())} 'status' ${inPowerShell(config)}`,
    ...told('powershell'),
  });
});

test('a node that PATH has only as a .cmd is not what the bare name runs in every shell: the relay runs by the path of the node that runs the server', { skip: !isWindows }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-node-cmd-'));
  const previous = process.env.PATH;
  try {
    // A version manager's shim. cmd and PowerShell run it for `node`; Git Bash, which Claude runs a hook with, finds no `node` there.
    await writeFile(path.join(dir, 'node.cmd'), `@"${process.execPath}" %*\r\n`);
    process.env.PATH = dir;
    const config = path.join(os.tmpdir(), 'run', 'relay.json');
    const inBash = (file: string) => `'${slash(file).replace(/'/g, "'\\''")}'`;
    assert.deepEqual(relayCommand('hook', config, { shell: 'bash' }), { command: `${inBash(process.execPath)} ${inBash(relayPath())} 'hook' ${inBash(config)}`, shell: 'bash' });
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('the quotes PowerShell takes for its own are written so that it reads them as letters of a path', () => {
  // The typographic single quotes end a string between single quotes there, as ' does, and the double ones a string between double quotes.
  const single = String.fromCharCode(0x2018, 0x2019, 0x201a, 0x201b);
  const double = String.fromCharCode(0x201c, 0x201d, 0x201e);
  const inBash = (file: string) => `'${slash(file).replace(/'/g, "'\\''")}'`;
  const config = path.join(os.tmpdir(), `a${single}b`, 'relay.json');
  const twice = [...single].map((quote) => quote + quote).join('');
  const line = relayCommand('hook', config, { nodeOnPath: false, runtime: appNode, shell: 'powershell' }).command;
  assert.ok(line.includes(` 'hook' '${slash(config).replace(`a${single}b`, `a${twice}b`)}';`), line);
  assert.ok(relayCommand('hook', config, { nodeOnPath: false, runtime: appNode, shell: 'bash' }).command.endsWith(` 'hook' ${inBash(config)}`), 'in bash they are letters like any other');
  // The line that reads the same in every shell has its paths between double quotes: not a path with one of these.
  // The node on PATH is then left aside for the one that runs the server, in a line for the shell that reads it.
  const other = path.join(os.tmpdir(), `a${double}b`, 'relay.json');
  const told = (shell: 'bash' | 'powershell') => (isWindows ? { shell } : {});
  assert.deepEqual(relayCommand('hook', other, { nodeOnPath: true, shell: 'bash' }), { command: `${inBash(process.execPath)} ${inBash(relayPath())} 'hook' ${inBash(other)}`, ...told('bash') });
  const inPowerShell = (file: string) => `'${slash(file).replace(/'/g, "''")}'`;
  assert.deepEqual(relayCommand('hook', other, { nodeOnPath: true, shell: 'powershell' }), {
    command: `& ${inPowerShell(process.execPath)} ${inPowerShell(relayPath())} 'hook' ${inPowerShell(other)}`,
    ...told('powershell'),
  });
});

test("the program PowerShell is to run is written so that its path is no pattern: [ ] and a backtick with a backtick before them", () => {
  // After the call operator a path is looked up as a pattern too: one that is no valid pattern does not run.
  const tick = '`';
  const odd = `Apps ]portable[ ${tick}x`;
  const app: Runtime = { execPath: isWindows ? `C:\\${odd}\\AgentHouse.exe` : `/opt/${odd}/agenthouse`, versions: { node: '24.22.3', electron: '45.4.1' } };
  const config = path.join(os.tmpdir(), odd, 'relay.json');
  const line = relayCommand('hook', config, { nodeOnPath: false, runtime: app, shell: 'powershell' }).command;
  const written = `Apps ${tick}]portable${tick}[ ${tick}${tick}x`;
  assert.ok(line.startsWith(`$env:ELECTRON_RUN_AS_NODE='1'; & '${slash(app.execPath).replace(odd, written)}' `), line);
  // What the program is given is no pattern to PowerShell: it stays as it is.
  assert.ok(line.includes(` 'hook' '${slash(config)}';`), line);
  const inBash = relayCommand('hook', config, { nodeOnPath: false, runtime: app, shell: 'bash' }).command;
  assert.ok(inBash.startsWith(`ELECTRON_RUN_AS_NODE=1 '${slash(app.execPath)}' `) && inBash.endsWith(` 'hook' '${slash(config)}'`), inBash);
});

test('a hook names the shell its command is written for, where the CLI is known to take that; a status line cannot', async () => {
  const relay = { nodeOnPath: false, runtime: appNode, shell: 'powershell' as const };
  const read = async (shells: boolean) => {
    const spec = await buildLaunch({ vendor: 'claude' }, install, cwd, { observe: { port: 4321, token: 'secret', subagents: true, shells }, relay });
    const settings = JSON.parse(readFileSync(spec.args[spec.args.indexOf('--settings') + 1] ?? '', 'utf8'));
    await rm(spec.tempPaths[0] ?? '', { recursive: true, force: true });
    return settings;
  };
  const named = await read(true);
  assert.match(named.hooks.Stop[0].hooks[0].command, /^\$env:ELECTRON_RUN_AS_NODE='1'; & '/);
  assert.equal(named.hooks.Stop[0].hooks[0].shell, isWindows ? 'powershell' : undefined, 'Windows has two shells; elsewhere there is one');
  assert.deepEqual([named.statusLine.shell, named.subagentStatusLine.shell], [undefined, undefined]);
  assert.equal((await read(false)).hooks.Stop[0].hooks[0].shell, undefined, 'an older CLI is not handed a key it may not know');
});

test("a claude session's file tools are kept out of AgentHouse's state folder", async () => {
  const stateDir = path.join(os.homedir(), '.agenthouse-test', 'state');
  assert.deepEqual(stateFolderRules(stateDir), ['Read(~/.agenthouse-test/state/**)', 'Edit(~/.agenthouse-test/state/**)']);
  // Outside the home folder Claude writes the path another way on each platform: no rule rather than a wrong one.
  assert.deepEqual(stateFolderRules(path.join(path.parse(os.homedir()).root, 'elsewhere', 'state')), []);
  assert.deepEqual(stateFolderRules(os.homedir()), [], 'never the home folder itself');

  const spec = await buildLaunch({ vendor: 'claude' }, install, cwd, { guard: stateDir });
  try {
    const settings = JSON.parse(readFileSync(spec.args[spec.args.indexOf('--settings') + 1] ?? '', 'utf8'));
    assert.deepEqual(settings, { permissions: { deny: stateFolderRules(stateDir) } }, 'a rule of its own, next to whatever the user allows or denies');
  } finally {
    for (const dir of spec.tempPaths) await rm(dir, { recursive: true, force: true });
  }
});

test('a conversation to go on with is resumed under its own id, with the name Claude has for it', async () => {
  const id = '0b9f2c1e-4a7d-4e55-9c3a-6f1d2b8e7a90';
  const spec = await buildLaunch({ vendor: 'claude', title: '이어서', model: 'opus', effort: 'high', permissionMode: 'plan' }, install, cwd, { resume: id });
  assert.deepEqual(spec.args, ['--resume', id, '--model', 'opus', '--effort', 'high', '--permission-mode', 'plan'], 'no new session id and no name; what it was launched with');
  assert.deepEqual([spec.vendorSessionId, spec.title], [id, '이어서'], 'the transcript is the one it had; the title is still the session\'s');
  // It becomes an argument of the CLI: only what Claude's ids look like.
  for (const bad of ['--dangerously-skip-permissions', 'latest', '']) await assert.rejects(buildLaunch({ vendor: 'claude' }, install, cwd, { resume: bad }), LaunchError);
});

const codex = { file: 'codex.exe', args: [] };
const TITLE = ['-c', "tui.terminal_title=['thread-id']"];

test('codex options map to its flags, with a process of its own and a title that names its conversation', async () => {
  const spec = await buildLaunch({ vendor: 'codex', model: 'gpt-6.1-sol', effort: 'high' }, { ...codex, version: '0.174.0' }, cwd);
  assert.deepEqual(spec.args, ['--no-daemon', '-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="high"', ...TITLE]);
  assert.equal(spec.vendorSessionId, null, 'its conversation is named by Codex, once it runs');
  assert.deepEqual(spec.tempPaths, [], 'no file is written for it');
});

test('a codex is asked only for what its version has; one whose version is not known counts as recent', async () => {
  const args = async (version: string | null) => (await buildLaunch({ vendor: 'codex' }, { ...codex, version }, cwd)).args;
  assert.deepEqual(await args('0.156.0'), ['--no-daemon', ...TITLE]);
  assert.deepEqual(await args('0.155.4'), TITLE, 'before --no-daemon');
  assert.deepEqual(await args('0.131.0'), TITLE);
  assert.deepEqual(await args('0.130.2'), [], 'before a title could name the conversation');
  assert.deepEqual(await args(null), ['--no-daemon', ...TITLE]);
  assert.deepEqual((await buildLaunch({ vendor: 'codex' }, codex, cwd)).args, ['--no-daemon', ...TITLE]);
});

test('a codex conversation to go on with is resumed by its id', async () => {
  const id = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e20';
  const spec = await buildLaunch({ vendor: 'codex', title: '이어서', model: 'gpt-6.1-sol', effort: 'low' }, { ...codex, version: '0.174.0' }, cwd, { resume: id });
  assert.deepEqual(spec.args, ['resume', id, '--no-daemon', '-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="low"', ...TITLE], 'the id first, then what it was launched with');
  assert.deepEqual([spec.vendorSessionId, spec.title], [id, '이어서']);
  // It becomes an argument of the CLI: only what Codex's ids look like (`--last` would take whichever conversation came last).
  for (const bad of ['--last', 'latest', '', '--dangerously-bypass-approvals-and-sandbox', id.toUpperCase()]) {
    await assert.rejects(buildLaunch({ vendor: 'codex' }, codex, cwd, { resume: bad }), LaunchError);
  }
});

test('invalid values are refused before anything runs', async () => {
  await assert.rejects(buildLaunch({ vendor: 'claude', effort: 'ultra-max' }, install, cwd), LaunchError);
  await assert.rejects(buildLaunch({ vendor: 'claude', model: 'opus --dangerously-skip-permissions' }, install, cwd), LaunchError);
  await assert.rejects(buildLaunch({ vendor: 'claude', permissionMode: 'bypassPermissions' }, install, cwd), LaunchError);
});

test('CLI features are gated by version; an unknown version counts as recent', () => {
  assert.equal(versionAtLeast('2.1.322 (Claude Code)', [2, 1, 145]), true);
  assert.equal(versionAtLeast('2.1.144', [2, 1, 145]), false);
  assert.equal(versionAtLeast('1.0.126 (Claude Code)', [2, 1, 145]), false);
  assert.equal(versionAtLeast(null, [2, 1, 145]), true);
});

test('titles default to the folder name and drop control characters', () => {
  // A folder as this system writes it: `C:\work\web-app` is one name where `\` is no separator.
  const folder = path.join(path.parse(cwd).root, 'work', 'web-app');
  assert.equal(sessionTitle(undefined, folder), 'web-app');
  // A second and third session in the same folder can be told apart; a title the user gave is theirs.
  assert.equal(sessionTitle(undefined, folder, ['web-app', 'other']), 'web-app 2');
  assert.equal(sessionTitle(undefined, folder, ['web-app', 'web-app 2']), 'web-app 3');
  assert.equal(sessionTitle('web-app', folder, ['web-app']), 'web-app');
  assert.equal(sessionTitle('a\u0007b', cwd), 'ab');
});

test('a title in quotes stays one argument: Windows would take `"a" "b"` as two', async () => {
  const spec = await buildLaunch({ vendor: 'claude', title: '"fix" --dangerously-skip-permissions "x"' }, install, cwd);
  const name = spec.args[spec.args.indexOf('--name') + 1];
  assert.equal(name, "'fix' --dangerously-skip-permissions 'x'");
  assert.equal(spec.args.filter((a) => a === '--dangerously-skip-permissions').length, 0, 'no flag of its own');
  for (const file of spec.tempPaths) await rm(file, { recursive: true, force: true });
});
