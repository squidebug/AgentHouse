// What lies where in a screen, and what a change of that asks of the drawing: a thing that has
// moved glides to its new place, one that is new comes in. Kept free of React and of the page, so
// it can be tested directly.

/** Where something lies in its screen: its left and its top, in CSS pixels. */
export interface Spot {
  x: number;
  y: number;
}

/** A screen as it was laid out: how wide it was, and where each thing in it lay, by its id. */
export interface Laid {
  width: number;
  spots: ReadonlyMap<string, Spot>;
}

export interface Glides {
  /** What lies elsewhere now, and how far from there it was: it is drawn from there to here. */
  moved: Array<{ id: string; dx: number; dy: number }>;
  /** What was not there before. */
  came: string[];
}

/**
 * What changed between two layouts of the same screen. Nothing does at a first one, nor in a
 * screen that changed its width, where everything lies anew; and less than a pixel is no move.
 */
export function glides(before: Laid | null, after: Laid): Glides {
  const result: Glides = { moved: [], came: [] };
  if (!before || before.width !== after.width) return result;
  for (const [id, now] of after.spots) {
    const was = before.spots.get(id);
    if (!was) {
      result.came.push(id);
      continue;
    }
    const dx = was.x - now.x;
    const dy = was.y - now.y;
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) result.moved.push({ id, dx, dy });
  }
  return result;
}
