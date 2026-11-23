import type { EventServerMessage } from '@agenthouse/protocol';
import { api, openSocket } from './client';

/**
 * Follows what the server tells every page over /ws/events (sessions, plan usage, links, work handed
 * over), reconnecting with backoff while the server restarts. `tell` gets every message in the
 * order it arrived; `connected`, whether the socket is up. Returns how to stop.
 */
export function followEvents(tell: (message: EventServerMessage) => void, connected: (on: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = 500;
  let stopped = false;

  const connect = () => {
    ws = openSocket('/ws/events');
    ws.onopen = () => {
      delay = 500;
      connected(true);
    };
    ws.onmessage = (event) => {
      // What was on its way when the following stopped is told to nobody.
      if (!stopped) tell(JSON.parse(String(event.data)) as EventServerMessage);
    };
    ws.onclose = () => {
      if (stopped) return;
      connected(false);
      // A refused socket looks like a lost server; the API tells the two apart (and shows the login page).
      api.auth().catch(() => {});
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, 8000);
    };
  };
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    ws?.close();
  };
}
