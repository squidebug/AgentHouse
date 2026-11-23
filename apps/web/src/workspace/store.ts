// State kept outside React, so that a part of the page is drawn again only for
// the piece of it that part reads. Kept free of React so it can be tested directly.

export interface Store<S> {
  get: () => S;
  /** Puts another state in its place and tells whoever listens; the very same state tells nobody. */
  set: (next: S) => void;
  /** Calls `listener` after every change, until what this returns is called. */
  subscribe: (listener: () => void) => () => void;
}

export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      if (Object.is(next, state)) return;
      state = next;
      // As they were when it changed: one of them may stop listening while they are told.
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The same things in the same order. */
export const sameList = <T>(a: readonly T[], b: readonly T[]): boolean => a.length === b.length && a.every((item, i) => item === b[i]);

/** The same things under the same names. */
export const sameRecord = <T>(a: Readonly<Record<string, T>>, b: Readonly<Record<string, T>>): boolean => {
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => name in b && a[name] === b[name]);
};

/** What was there before while what is there now says the same: who reads it sees that nothing changed. */
export const kept = <T>(before: T, now: T, same: (a: T, b: T) => boolean): T => (same(before, now) ? before : now);
