// The page's state, kept outside React (store.ts): a part of the page reads
// the piece it draws (use.ts) and is drawn again only when that piece changes.
import type { SessionInfo } from '@agenthouse/protocol';
import { followEvents } from '../api/events';
import { initialLive, receive, withConnected, withLaunched, type Live } from './live';
import { createStore } from './store';

/** What the server tells the page, as it stands now. */
export const live = createStore<Live>(initialLive);

const arrivals = new Set<(sessions: SessionInfo[]) => void>();

/**
 * Every list of sessions as it arrives, in order, before the page takes it in. Lists that arrive
 * together are drawn as one, so what is drawn can skip a state a session was in for a moment:
 * what must not miss one (work that ended) is told from here.
 */
export function onSessions(listener: (sessions: SessionInfo[]) => void): () => void {
  arrivals.add(listener);
  return () => {
    arrivals.delete(listener);
  };
}

/** A session started from this page: listed at once. */
export const launched = (session: SessionInfo): void => live.set(withLaunched(live.get(), session));

/** Listens to the server for as long as the page shows; returns how to stop. */
export function startPage(): () => void {
  return followEvents(
    (message) => {
      if (message.type === 'sessions') for (const told of [...arrivals]) told(message.sessions);
      live.set(receive(live.get(), message));
    },
    (connected) => live.set(withConnected(live.get(), connected)),
  );
}
