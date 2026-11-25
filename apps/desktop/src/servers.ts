// The web server the window shows. The app starts it on its own Node (the
// app's exe, told to be a node) and holds its stdin: closing that is how the
// app asks the server to end, tidily, when it quits. Should the app die, the
// server ends too: on Windows at once, where Node has a child it did not start
// detached end with the process that started it (the server's record is left,
// and the next start knows it for one that is gone); elsewhere the server sees
// its stdin end. The session host, which the web server starts, is nobody's
// child and lives on with its sessions.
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

/** What the server answers to a local tool that presents its key: the status, and the body if it is JSON. */
function ask(port: number, key: string, route: string): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: route, headers: { authorization: `Bearer ${key}` }, timeout: 2000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        let json: unknown = null;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // not JSON
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve({ status: 0, json: null }));
  });
}

/** Whether the server on that port still takes its key. */
const answers = async (port: number, key: string): Promise<boolean> => (await ask(port, key, '/api/auth')).status === 200;

/** How many sessions of AgentHouse's own run now (those started elsewhere are only watched); null when the server does not say, which is not none. */
export async function running(served: Pick<Announced, 'port' | 'key'>): Promise<number | null> {
  const { json } = await ask(served.port, served.key, '/api/sessions');
  return Array.isArray(json) ? json.filter((session: { state?: unknown; external?: unknown } | null) => session?.state === 'running' && session.external !== true).length : null;
}

/** Ends every session and the session host of the state folder, as `pnpm stop` does; settles when that is done. */
export function stopAll(main: string): Promise<void> {
  const own = ownNode();
  return new Promise((resolve) => {
    const child = spawn(own.file, [main, '--stop'], { env: { ...process.env, ...own.env }, stdio: 'ignore', windowsHide: true });
    // Each session is asked to end as a user would end it, which takes a few seconds; not for ever.
    const timer = setTimeout(() => child.kill(), 60_000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once('error', done);
    child.once('exit', done);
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
