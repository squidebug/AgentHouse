import { useLayoutEffect, useRef, type RefObject } from 'react';
import { COME, MOVE } from '../../theme/tokens';
import { glides, type Laid, type Spot } from '../../workspace/glide';

/** The system asks for less motion: things are simply at their new places then. */
const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Where a part lies in `root` by the layout alone: not where a glide under way shows it just now. */
function spotIn(part: HTMLElement, root: HTMLElement): Spot {
  let x = 0;
  let y = 0;
  for (let at: Element | null = part; at instanceof HTMLElement && at !== root && at !== root.offsetParent; at = at.offsetParent) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y };
}

/**
 * Has whatever lies in `root` and names itself (`data-glide`, an id of its own there) glide to its
 * new place when the places change, and come in when it is new: after every drawing, and when one
 * of them changes its size by itself (a card whose words arrive pushes the ones under it down).
 * A glide adds to one under way, so a thing that is moved again goes on from where it shows.
 */
export function useGlide(root: RefObject<HTMLElement | null>): void {
  const laid = useRef<Laid | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return undefined;
    const settle = () => {
      const parts = new Map<string, HTMLElement>();
      const spots = new Map<string, Spot>();
      for (const part of element.querySelectorAll<HTMLElement>('[data-glide]')) {
        const id = part.dataset.glide ?? '';
        parts.set(id, part);
        spots.set(id, spotIn(part, element));
      }
      const now: Laid = { width: element.offsetWidth, spots };
      const { moved, came } = glides(laid.current, now);
      laid.current = now;
      if (still()) return;
      for (const { id, dx, dy } of moved) parts.get(id)?.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { ...MOVE, composite: 'add' });
      for (const id of came) parts.get(id)?.animate([{ opacity: 0 }, { opacity: 1 }], COME);
    };
    settle();
    const watch = new ResizeObserver(settle);
    watch.observe(element);
    for (const part of element.querySelectorAll('[data-glide]')) watch.observe(part);
    return () => watch.disconnect();
  });
}
