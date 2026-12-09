import type { EventClientMessage, EventServerMessage } from '@agenthouse/protocol';
import { api, openSocket } from './client';
import { followSocket } from './socket';

/**
 * Follows what the server tells every page over /ws/events (sessions, plan usage, links, work handed
 * over), reconnecting while the server restarts. `tell` gets every message in the order it arrived;
 * `connected`, whether the socket is up. The server is told whether the page shows on a screen, each
 * time a socket opens and whenever that changes: what it does for the page's sake alone (asking for
 * the sessions started elsewhere) it does less often for a page nobody sees. Returns how to stop.
 */
export function followEvents(tell: (message: EventServerMessage) => void, connected: (on: boolean) => void): () => void {
  const say = () => following.send({ type: 'shown', on: document.visibilityState === 'visible' } satisfies EventClientMessage);
  const following = followSocket<EventServerMessage>(() => openSocket('/ws/events'), {
    message: tell,
    opened: () => {
      connected(true);
      say();
    },
    lost: () => {
      connected(false);
      // A refused socket looks like a lost server; the API tells the two apart (and shows the login page).
      api.auth().catch(() => {});
    },
  });
  document.addEventListener('visibilitychange', say);
  return () => {
    document.removeEventListener('visibilitychange', say);
    following.stop();
  };
}
