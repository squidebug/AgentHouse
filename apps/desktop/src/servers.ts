// The web server the window shows. The app starts it on its own Node (the
// app's exe, told to be a node) and holds its stdin: the server ends when that
// closes, so it ends with the app however the app ends. The session host, which
// the web server starts, is nobody's child and lives on with its sessions.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { ownNode } from '../../server/src/shared/own-node';
import { announced, type Announced } from './rules';

export interface Served extends Announced {
  /** Settles when the server is gone without having been let go of: it died, or someone stopped it. */
  lost: Promise<void>;
  /** Lets go of it. One this app started ends; one it found running is whoever started it's to end. */
  release(): Promise<void>;
}

/** Why no server came up. `said` is what the server itself wrote, a sentence for the user; without it the server said nothing of use. */
export class ServeError extends Error {
  constructor(readonly said: string | null) {
    super(said ?? 'the web server did not start');
  }
}

// A start takes a second or two; several on a machine that is busy.
const START_MS = 30_000;
const END_MS = 5000;
const LOOK_MS = 3000;

/** Whether the server on that port still takes its key. */
function answers(port: number, key: string): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/auth', headers: { authorization: `Bearer ${key}` }, timeout: 2000 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/**
 * Starts the web server (`main`, its built script) and resolves with what it
 * said first. With one already serving the state folder, the same start says
 * where that one is and ends. Rejects with a ServeError when none came up.
 */
export function serve(main: string, args: readonly string[]): Promise<Served> {
  const own = ownNode();
  const child = spawn(own.file, [main, '--json', '--desktop', ...args], { env: { ...process.env, ...own.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  let wrote = '';
  child.stderr.on('data', (chunk: Buffer) => {
    if (wrote.length < 8192) wrote += chunk.toString('utf8');
  });
  child.stdin.on('error', () => {});
  const end = async () => {
    child.stdin.end();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, END_MS))]);
    if (child.exitCode === null) child.kill();
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const refuse = (said: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void end();
      reject(new ServeError(said));
    };
    const timer = setTimeout(() => refuse(null), START_MS);
    child.once('error', () => refuse(null));
    // Gone, with all it printed read, before it said where it is: it wrote why.
    child.once('close', () => refuse(wrote.trim() || null));
    createInterface({ input: child.stdout }).once('line', (line) => {
      const said = announced(line);
      if (!said) return refuse(null);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let released = false;
      // One found running is not this app's child: it is asked now and then whether it is still there.
      const lost = said.already
        ? new Promise<void>((gone) => {
            let missed = 0;
            const look = setInterval(async () => {
              if (!released) missed = (await answers(said.port, said.key)) ? 0 : missed + 1;
              if (!released && missed < 2) return;
              clearInterval(look);
              if (!released) gone();
            }, LOOK_MS);
          })
        : new Promise<void>((gone) => void exited.then(() => released || gone()));
      resolve({
        ...said,
        lost,
        release: async () => {
          released = true;
          if (!said.already) await end();
        },
      });
    });
  });
}
