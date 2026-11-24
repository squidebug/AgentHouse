import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { webServerFile } from '../src/web/instance';
import { tempStateDir, waitFor } from './helpers';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const start = ['--import', 'tsx', 'src/main.ts', '--json', '--port', '0', '--desktop'];

/** The line a server started with --json prints first. */
function firstLine(child: ChildProcess): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the server printed nothing in 30 s')), 30_000);
    createInterface({ input: child.stdout! }).once('line', (line) => {
      clearTimeout(timer);
      resolve(JSON.parse(line) as Record<string, unknown>);
    });
  });
}

test('started by the desktop app, the web server ends when the app lets go of it, and a second start says it found one', async () => {
  const stateDir = await tempStateDir();
  // A PATH with no CLI of the developer's on it: nothing here asks for one, and none could be found.
  const system = process.platform === 'win32' ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')] : [path.dirname(process.execPath), '/usr/bin', '/bin'];
  const env = { ...process.env, AGENTHOUSE_HOME: stateDir, PATH: system.join(path.delimiter) };
  // The app holds the server's stdin for as long as it runs.
  const server = spawn(process.execPath, start, { cwd: serverDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
  try {
    const said = await firstLine(server);
    assert.equal(typeof said.url, 'string');
    assert.equal(said.already, undefined, 'the one that serves is this one');
    assert.ok(existsSync(webServerFile(stateDir)));

    // The same start again: nothing new is started, and what it prints says so, so the app does not take that server's end for its own.
    const second = spawn(process.execPath, start, { cwd: serverDir, env, stdio: ['pipe', 'pipe', 'ignore'] });
    const found = await firstLine(second);
    assert.deepEqual([found.port, found.key, found.already], [said.port, said.key, true]);
    assert.notEqual(found.url, said.url, 'with a login address of its own');
    assert.equal(await new Promise((resolve) => second.once('exit', resolve)), 0);
    assert.equal(server.exitCode, null, 'the first one goes on');

    // The app is gone (it quit, or it died): its end of the pipe closes, and the server ends as it does at Ctrl+C.
    const ended = new Promise((resolve) => server.once('exit', resolve));
    server.stdin!.end();
    assert.ok(await waitFor(() => server.exitCode !== null, 10_000), 'it ends by itself');
    assert.equal(await ended, 0);
    assert.equal(existsSync(webServerFile(stateDir)), false, 'and takes its record with it: the next start runs a new one');
  } finally {
    server.kill();
    // The session host it started lives on, as it should: ended here.
    spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts', '--stop'], { cwd: serverDir, env, stdio: 'ignore', timeout: 60_000 });
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
