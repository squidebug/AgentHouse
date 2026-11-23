import { useEffect, useState } from 'react';

/**
 * The time, told again every `everyMs`: often enough for whatever says how long ago or how long
 * until. Not again while `everyMs` is null: what tells no time just now needs no clock.
 */
export function useNow(everyMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (everyMs === null) return undefined;
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}
