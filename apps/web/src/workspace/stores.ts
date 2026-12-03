// The page's state, kept outside React (store.ts): a part of the page reads
// the piece it draws (use.ts) and is drawn again only when that piece changes.
import type { SessionInfo } from '@agenthouse/protocol';
import { followEvents } from '../api/events';
import { makeDnd } from './dnd';
import { initialLive, receive, withConnected, withLaunched, type Live } from './live';
import { loadAsLines, saveAsLines } from './prose';
import { requests } from './requests';
import { loadWorkspace, reducer, saveWorkspace, type Action, type WorkspaceState } from './state';
import { createStore } from './store';

/** What the server tells the page, as it stands now. */
export const live = createStore<Live>(initialLive);

/** The workspace: the panes and where they lie, what is opened in the tree, what is being dragged. */
export const workspace = createStore<WorkspaceState>(loadWorkspace());

/** Whether a reply's running prose is set as lines, a sentence to each, or shown as it was written: the switch in the top bar. */
export const asLines = createStore<boolean>(loadAsLines());

/** Turns that on or off, for this browser from now on. */
export const setAsLines = (on: boolean): void => {
  saveAsLines(on);
  asLines.set(on);
};

/** Changes the workspace by its rules, with what they need to know of the sessions as they are now. */
export const dispatch = (action: Action): void => workspace.set(reducer(workspace.get(), action, live.get().drop));

/** Dragging and dropping in the page. What a drop asks of the server is asked the way a button or a menu asks the same. */
export const dnd = makeDnd(workspace.get, dispatch, () => live.get().drop, { onUnlink: (childId) => requests.link(childId, null), onDelegate: requests.delegate });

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

// What a reload brings back.
const SAVED = ['panes', 'stacks', 'layout', 'active', 'nextPane', 'paneMode'] as const;

/**
 * For as long as the page shows: listens to the server, keeps the layout for a reload, and holds
 * the workspace to the sessions there are. Returns how to stop.
 */
export function startPage(): () => void {
  // Only what a reload brings back is saved, so only a change of that saves.
  let saved = workspace.get();
  saveWorkspace(saved);
  const stopSaving = workspace.subscribe(() => {
    const now = workspace.get();
    if (SAVED.some((field) => now[field] !== saved[field])) saveWorkspace(now);
    saved = now;
  });
  // Sessions removed elsewhere drop out of the panes, and ended ones stop receiving input. Not
  // before the first list: until it arrives every restored pane would look like a removed session.
  let known: SessionInfo[] | null = null;
  const stopSyncing = live.subscribe(() => {
    const now = live.get();
    if (!now.loaded || now.sessions === known) return;
    known = now.sessions;
    dispatch({ type: 'sync', sessionIds: now.sessions.map((session) => session.id), runningIds: now.drop.runningIds });
  });
  const stopFollowing = followEvents(
    (message) => {
      if (message.type === 'sessions') for (const told of [...arrivals]) told(message.sessions);
      live.set(receive(live.get(), message));
    },
    (connected) => live.set(withConnected(live.get(), connected)),
  );
  return () => {
    stopFollowing();
    stopSyncing();
    stopSaving();
  };
}
