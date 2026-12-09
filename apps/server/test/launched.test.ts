import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { SessionInfo } from '@agenthouse/protocol';
import { runDir } from '../src/shared/state';
import { stateFolderRules } from '../src/web/cli/launch';
import { installFakeClaude, launchedWith, login, request, startServer, waitFor, type TestServer } from './helpers';

// What a session started through the web server is given besides what its CLI is asked for: the rule
// that keeps its file tools out of the state folder, and an environment that is the user's shell's.
// What each of the two is has its own tests (launch.test.ts, env.test.ts). Here it is that a session
// gets them: a launch that left one out would start a session all the same.

// Claude's settings are read from its config folder: a temporary one, never ~/.claude.
const config = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-claude-config-'));
process.env.CLAUDE_CONFIG_DIR = config;
const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-launched-'));

after(() => {
  rmSync(config, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** Runs with these variables in the server's own environment, and leaves it as it was. */
async function withEnv<T>(variables: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  try {
    return await run();
  } finally {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe('what the web server gives a session it starts', () => {
  let app: TestServer;
  let headers: Record<string, string>;
  const bin = path.join(scratch, 'bin');
  const folder = path.join(scratch, 'work');
  // The package whose script would have started the server, and a folder of the user's own on PATH.
  const repo = path.join(scratch, 'repo');
  const tools = path.join(repo, 'node_modules', '.bin');
  const userBin = path.join(scratch, 'user-bin');

  before(async () => {
    installFakeClaude(bin, '2.1.337');
    mkdirSync(folder, { recursive: true });
    app = await startServer({ cliPath: bin });
    headers = { authorization: await login(app), origin: `http://127.0.0.1:${app.port}` };
  });

  after(async () => {
    await app.close();
  });

  test("its file tools are kept out of the state folder, and its environment is what the user's shell would give it", async () => {
    // The rule is for a state folder in the user's home folder, and a test's is in one only on some
    // systems: for this launch the folder it lies in is the home folder.
    const home = path.dirname(app.stateDir);
    const rules = stateFolderRules(app.stateDir, home);
    assert.equal(rules.length, 2, 'there is a rule to look for');

    const session = await withEnv(
      {
        [process.platform === 'win32' ? 'USERPROFILE' : 'HOME']: home,
        // Marks of an agent session the server itself was started in, and a secret of AgentHouse's own.
        CLAUDECODE: '1',
        AGENTHOUSE_TOKEN: 'not-for-a-session',
        // What `pnpm start` adds for its script, with the tools of its package in front of PATH.
        npm_lifecycle_event: 'start',
        npm_config_user_agent: 'pnpm/10.32.1 npm/? node/v22.0.0',
        INIT_CWD: repo,
        PATH: [tools, userBin, process.env.PATH ?? ''].join(path.delimiter),
        // And a variable of the user's own.
        AGENTHOUSE_TEST_OWN: 'kept',
      },
      async () => {
        const created = await request(app.port, 'POST', '/api/sessions', { headers, body: { vendor: 'claude', cwd: folder } });
        assert.equal(created.status, 201, created.text);
        return created.json as SessionInfo;
      },
    );
    try {
      // The settings it was started with: the one session that runs has a folder of them.
      const [name, ...others] = readdirSync(runDir(app.stateDir)).filter((entry) => entry.startsWith('agenthouse-'));
      assert.ok(name && !others.length);
      const settings = JSON.parse(readFileSync(path.join(runDir(app.stateDir), name, 'settings.json'), 'utf8')) as { permissions?: { deny?: string[] } };
      assert.deepEqual(settings.permissions?.deny, rules, 'the state folder is denied to its file tools');

      // The environment its program started in, as that program found it.
      assert.ok(await waitFor(() => launchedWith(bin) !== null, 10_000), 'the session has started');
      const { env, path: itsPath } = launchedWith(bin)!;
      const has = (variable: string) => env.some((given) => given.toUpperCase() === variable.toUpperCase());
      for (const gone of ['CLAUDECODE', 'AGENTHOUSE_TOKEN', 'npm_lifecycle_event', 'npm_config_user_agent', 'INIT_CWD']) assert.ok(!has(gone), `${gone} is not passed on`);
      assert.ok(has('AGENTHOUSE_TEST_OWN'), "a variable of the user's own is");
      const folders = itsPath.split(path.delimiter);
      assert.ok(!folders.includes(tools), "the tools of the script's package are not on its PATH");
      assert.ok(folders.includes(userBin), "the user's folders are");
    } finally {
      await request(app.port, 'DELETE', `/api/sessions/${session.id}`, { headers });
    }
  });
});
