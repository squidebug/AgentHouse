// The page's state as React reads it: a component names the piece it draws,
// and is drawn again when that piece changes and for nothing else.
import { useRef, useSyncExternalStore } from 'react';
import type { SessionInfo } from '@agenthouse/protocol';
import { isOver } from './dnd';
import type { Live } from './live';
import type { Drag, DropTarget, WorkspaceState } from './state';
import type { Store } from './store';
import { asLines, dnd, live, workspace } from './stores';

/**
 * The piece of a store that `select` reads. What `select` makes anew each time (a list, an object)
 * needs `same` to say when two of them are the same, or it would read as a change every time.
 */
export function useStore<S, T>(store: Store<S>, select: (state: S) => T, same: (a: T, b: T) => boolean = Object.is): T {
  const last = useRef<{ value: T } | null>(null);
  return useSyncExternalStore(store.subscribe, () => {
    const value = select(store.get());
    if (last.current && same(last.current.value, value)) return last.current.value;
    last.current = { value };
    return value;
  });
}

/** A piece of what the server tells the page. */
export const useLive = <T>(select: (live: Live) => T, same?: (a: T, b: T) => boolean): T => useStore(live, select, same);

/** A piece of the workspace. */
export const useWorkspace = <T>(select: (state: WorkspaceState) => T, same?: (a: T, b: T) => boolean): T => useStore(workspace, select, same);

/** Whether replies are set as lines, a sentence to each (the switch in the top bar). */
export const useAsLines = (): boolean => useStore(asLines, (on) => on);

/** A session by its id, as it is listed now. */
export const useSession = (id: string | null | undefined): SessionInfo | undefined => useLive((all) => (id ? all.byId.get(id) : undefined));

/** Whether a row of the tree has what is under it (its details, its folded rows) opened. */
export const useRowOpen = (key: string): boolean => useWorkspace((state) => Boolean(state.rowOpen[key]));

/** What is dragged now, if anything is. */
export const useDragging = (): Drag | null => useWorkspace((state) => state.drag);

/** Whether what is dragged is held over that place. */
export const useIsOver = (target: DropTarget): boolean => useWorkspace((state) => isOver(state, target));

// Where a thing may go depends on the workspace and on the sessions both.
const subscribeBoth = (listener: () => void) => {
  const stops = [workspace.subscribe(listener), live.subscribe(listener)];
  return () => stops.forEach((stop) => stop());
};

/** Whether what is dragged now may be let go there. */
export const useCanDrop = (target: DropTarget): boolean => useSyncExternalStore(subscribeBoth, () => dnd.canDrop(target));
