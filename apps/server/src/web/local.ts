// What a local tool asks of the web server on this machine: a request to
// 127.0.0.1 that presents the server's key (the one in web.json). A second
// start, `--stop`, the doctor and the desktop app all ask this way.
import http from 'node:http';

/** A login code as the web server makes one (access.ts): nothing but letters, digits, `-` and `_`. */
export const LOGIN_CODE = /^[A-Za-z0-9_-]{16,128}$/;

// How long the server may say nothing, before or in the middle of its answer.
const SILENT_MS = 2000;

export interface Answer {
  /** 0 when nothing answered, or the answer did not come to its end. */
  status: number;
  /** The body, when it is JSON and was asked for. */
  json: unknown;
}

/**
 * What the web server on a port answers to a request that presents its key.
 * Whatever listens there is the port of a record that may be old, so this
 * waits for nothing that has fallen silent: an answer that does not begin, or
 * begins and then stops or is cut, is no answer. One that keeps coming and
 * does not end is still waited for, as long as it comes (the web server sends
 * none such, and there is no limit on how long or how much).
 * Without `body` the status is told as soon as the answer begins.
 */
export function askLocal(port: number, key: string, route: string, { method = 'GET', body = true }: { method?: 'GET' | 'POST'; body?: boolean } = {}): Promise<Answer> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (answer: Answer) => {
      if (settled) return;
      settled = true;
      resolve(answer);
    };
    const nothing = () => settle({ status: 0, json: null });
    const req = http.request({ host: '127.0.0.1', port, method, path: route, headers: { authorization: `Bearer ${key}` }, timeout: SILENT_MS }, (res) => {
      const status = res.statusCode ?? 0;
      if (!body) {
        res.resume();
        settle({ status, json: null });
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        let json: unknown = null;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // not JSON
        }
        settle({ status, json });
      });
      // Once an answer has begun, its ending early is told here alone: neither `end` nor the request's `error` comes.
      res.on('close', nothing);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', nothing);
    req.end();
  });
}

/** Whether the web server on that port takes that key. */
export const takesKey = async (port: number, key: string): Promise<boolean> => (await askLocal(port, key, '/api/auth', { body: false })).status === 200;
