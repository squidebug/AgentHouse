import type { EventServerMessage } from '@agenthouse/protocol';
import { api, openSocket } from './client';
import { followSocket } from './socket';

/**
 * Follows what the server tells every page over /ws/events (sessions, plan usage, links, work handed
 * over), reconnecting while the server restarts. `tell` gets every message in the order it arrived;
 * `connected`, whether the socket is up. Returns how to stop.
 */
export function followEvents(tell: (message: EventServerMessage) => void, connected: (on: boolean) => void): () => void {
  const following = followSocket<EventServerMessage>(() => openSocket('/ws/events'), {
    message: tell,
    opened: () => {
      connected(true);
    },
    lost: () => {
      connected(false);
      // A refused socket looks like a lost server; the API tells the two apart (and shows the login page).
      api.auth().catch(() => {});
    },
  });
  return () => {
    following.stop();
  };
}
