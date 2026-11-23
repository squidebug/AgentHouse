// The page's state as React reads it: a component names the piece it draws,
// and is drawn again when that piece changes and for nothing else.
import { useRef, useSyncExternalStore } from 'react';
import type { Live } from './live';
import type { WorkspaceState } from './state';
import type { Store } from './store';
import { live, workspace } from './stores';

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
