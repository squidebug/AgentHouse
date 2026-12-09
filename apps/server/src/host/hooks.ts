import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccountLimits } from '@agenthouse/protocol';
import { limitsFrom, type HookEvent, type StatusLineInput } from '../claude/status';
import type { ClaudeObserver } from './observer';

// Hook events carry tool input and output; a huge one is dropped, not buffered.
const MAX_EVENT_BYTES = 8 * 1024 * 1024;

export interface RelayInbox {
  /** The observer whose hook token this is. */
  find(token: string): ClaudeObserver | undefined;
  /** Plan usage from a status line: account-wide, the latest from any session. */
  limits(update: Omit<AccountLimits, 'vendor'>): void;
}

/** What the relay says with an event when the session's other events are to come from the CLI itself (`relay.cjs`). */
const REST_DIRECT = 'direct';

/**
 * POST /hook, /status and /subagents (the sub-agent status line) from a
 * session: its relay, or for a hook event the CLI itself (a hook of type
 * "http"). The hook token picks the session; browsers (which always send
 * Origin) are refused like on /control. Returns false for any other request,
 * which the caller answers.
 *
 * The CLI waits for the answer to an event it posts, and takes anything but
 * success for a failed hook: what came with a session's token is answered at
 * once, before it is looked at, and with success also when it is dropped.
 */
export function receiveFromRelay(req: IncomingMessage, res: ServerResponse, inbox: RelayInbox): boolean {
  const route = req.method === 'POST' ? req.url : undefined;
  if (route !== '/hook' && route !== '/status' && route !== '/subagents') return false;
  const bearer = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const observer = req.headers.origin === undefined && bearer ? inbox.find(bearer) : undefined;
  if (!observer) {
    res.writeHead(401);
    res.end();
    req.resume();
    return true;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  req.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size <= MAX_EVENT_BYTES) chunks.push(chunk);
  });
  req.on('end', () => {
    res.writeHead(204);
    res.end();
    if (size > MAX_EVENT_BYTES) return;
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return;
    }
    if (!payload || typeof payload !== 'object') return;
    if (route === '/hook') {
      observer.onHook(payload as HookEvent, req.headers['x-agenthouse-hooks'] === REST_DIRECT);
      return;
    }
    if (route === '/subagents') {
      observer.onSubagentStatusLine(payload as { tasks?: unknown });
      return;
    }
    observer.onStatusLine(payload as StatusLineInput);
    const update = limitsFrom(payload as StatusLineInput);
    if (update) inbox.limits(update);
  });
  return true;
}
