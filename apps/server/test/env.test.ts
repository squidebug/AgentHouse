import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { childEnv } from '../src/shared/child-env';
import { runQuick } from '../src/web/cli/probe';

test('sessions do not inherit the markers of an agent session AgentHouse runs inside', () => {
  const env = childEnv({
    PATH: '/bin',
    CLAUDECODE: '1',
    CLAUDE_CODE_SESSION_ID: 'parent',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_MESSAGING_TOKEN: 'secret',
    AGENTHOUSE_TOKEN: 'secret',
    AGENTHOUSE_WEB_TOKEN: 'secret',
    CODEX_SANDBOX: 'seatbelt',
    CLAUDE_CONFIG_DIR: 'D:\\claude',
    CLAUDE_CODE_EFFORT_LEVEL: 'high',
  });
  for (const name of ['CLAUDECODE', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_MESSAGING_TOKEN', 'AGENTHOUSE_TOKEN', 'AGENTHOUSE_WEB_TOKEN', 'CODEX_SANDBOX']) {
    assert.equal(env[name], undefined, name);
  }
  assert.equal(env.CLAUDE_CONFIG_DIR, 'D:\\claude', 'user configuration is kept');
  assert.equal(env.CLAUDE_CODE_EFFORT_LEVEL, 'high', 'user configuration is kept');
  assert.equal(env.TERM, 'xterm-256color');
  assert.equal(env.PATH, '/bin');
});

// A repository whose script a package manager runs, a folder of the user's, and a PATH made of them.
const repo = path.resolve(os.tmpdir(), 'agenthouse-repo');
const userBin = path.resolve(os.tmpdir(), 'user-bin');
const pathOf = (...folders: string[]) => folders.join(path.delimiter);
const tools = (folder: string) => path.join(folder, 'node_modules', '.bin');

test('what a package manager added for the script that started the server is not passed on to a session', () => {
  const gyp = path.join(os.tmpdir(), 'pnpm', 'dist', 'node-gyp-bin');
  const node = path.join(os.tmpdir(), 'node', 'node');
  const env = childEnv({
    // `pnpm start` in the repository, as pnpm 10 sets it up (measured): the script, the package, its settings.
    npm_lifecycle_event: 'start',
    npm_lifecycle_script: 'node apps/server/dist/main.js --open',
    npm_command: 'run-script',
    npm_execpath: path.join(os.tmpdir(), 'pnpm', 'bin', 'pnpm.cjs'),
    npm_node_execpath: node,
    NODE: node,
    npm_package_json: path.join(repo, 'package.json'),
    npm_package_name: 'agenthouse',
    npm_package_version: '0.1.0',
    npm_config_user_agent: 'pnpm/10.32.1 npm/? node/v20.19.6 win32 x64',
    npm_config_registry: 'https://registry.npmjs.org/',
    npm_config_node_gyp: path.join(os.tmpdir(), 'pnpm', 'node-gyp.js'),
    pnpm_config_verify_deps_before_run: 'false',
    INIT_CWD: repo,
    PNPM_SCRIPT_SRC_DIR: repo,
    // Run from another script of its own, it put the same two folders at the front twice.
    PATH: pathOf(tools(repo), gyp, tools(repo), gyp, userBin, tools(userBin), path.join(userBin, 'more')),
    // The user's own: a setting given in capitals, an option for node, a variable that only looks alike.
    NPM_CONFIG_REGISTRY: 'https://registry.example.test/',
    NODE_OPTIONS: '--max-old-space-size=4096',
    npm_token_of_mine: 'kept',
    HOME: userBin,
  });
  assert.deepEqual(
    Object.keys(env).sort(),
    ['COLORTERM', 'HOME', 'NODE_OPTIONS', 'NPM_CONFIG_REGISTRY', 'PATH', 'TERM', 'npm_token_of_mine'],
    'nothing of the script is left, and nothing of the user is gone',
  );
  assert.equal(env.NPM_CONFIG_REGISTRY, 'https://registry.example.test/');
  assert.equal(env.PATH, pathOf(userBin, tools(userBin), path.join(userBin, 'more')), "the user's PATH from its first folder on, a tools folder of their own included");
});

test("npm's way: the tools of every folder the package lies in, then its own stand-in for node-gyp", () => {
  const inner = path.join(repo, 'apps', 'server');
  const gyp = path.join(os.tmpdir(), 'npm', 'node_modules', '@npmcli', 'run-script', 'lib', 'node-gyp-bin');
  const env = childEnv({
    npm_lifecycle_event: 'start',
    npm_package_json: path.join(inner, 'package.json'),
    INIT_CWD: inner,
    PATH: pathOf(tools(inner), tools(path.join(repo, 'apps')), tools(repo), tools(path.dirname(repo)), gyp, userBin),
  });
  assert.equal(env.PATH, userBin);
  // What `pnpm exec` puts there has no script to it: the package's own tools as a relative folder, then the workspace's.
  const exec = childEnv({ npm_command: 'exec', PNPM_PACKAGE_NAME: '@agenthouse/server', INIT_CWD: inner, PATH: pathOf(`.${path.sep}node_modules${path.sep}.bin`, tools(repo), userBin) });
  assert.deepEqual([exec.PATH, exec.PNPM_PACKAGE_NAME, exec.npm_command], [userBin, undefined, undefined]);
});

test('a tools folder at the front of PATH that is not of the package stays, and so does everything when no script runner started the server', () => {
  const elsewhere = tools(path.resolve(os.tmpdir(), 'another-project'));
  const started = childEnv({ npm_lifecycle_event: 'start', npm_package_json: path.join(repo, 'package.json'), PATH: pathOf(elsewhere, tools(repo), userBin) });
  assert.equal(started.PATH, pathOf(elsewhere, tools(repo), userBin), "it is the user's from its first folder on");
  // A node of the user's own under that name is not the one a runner names.
  const node = childEnv({ npm_lifecycle_event: 'start', npm_node_execpath: path.join(os.tmpdir(), 'node'), NODE: path.join(userBin, 'node'), PATH: userBin });
  assert.equal(node.NODE, path.join(userBin, 'node'));
  // From the user's shell, or as the desktop app: what looks like a runner's is the user's own.
  const plain = { INIT_CWD: repo, npm_config_registry: 'https://registry.example.test/', NODE: path.join(userBin, 'node'), PATH: pathOf(tools(repo), userBin) };
  assert.deepEqual(childEnv(plain), { ...plain, TERM: 'xterm-256color', COLORTERM: 'truecolor' });
});

test('on Windows the folders of PATH are told apart in any case, under the name PATH has there', { skip: process.platform !== 'win32' }, () => {
  const env = childEnv({ npm_lifecycle_event: 'start', INIT_CWD: repo.toLowerCase(), Path: pathOf(tools(repo).toUpperCase(), userBin) });
  assert.deepEqual([env.Path, env.PATH], [userBin, undefined]);
});

test('the environment check asks a CLI without those markers too', async () => {
  const saved = process.env.CLAUDE_CODE_CHILD_SESSION;
  process.env.CLAUDE_CODE_CHILD_SESSION = '1';
  try {
    const asked = await runQuick(process.execPath, ['-e', 'process.stdout.write(String(process.env.CLAUDE_CODE_CHILD_SESSION))']);
    assert.deepEqual(asked, { code: 0, stdout: 'undefined' });
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CODE_CHILD_SESSION;
    else process.env.CLAUDE_CODE_CHILD_SESSION = saved;
  }
});
