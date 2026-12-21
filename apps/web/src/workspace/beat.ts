// How the page's small drawings move: a character hops, nods, blinks, sweats and sleeps, and the mark
// of what is at work pulses. None of it is a CSS animation. While one of those runs, the browser draws a
// frame at the screen's rate for as long as the window shows (measured: half a core for a page of
// sleeping characters), and these are dots that move by a dot. One timer counts beats on the page's
// root instead, four a second, and every part that moves has a rule for the beats on which it is not as
// it is drawn. Free of React, and of the page until `thisPage` is called, so it can be tested.

/** How long a beat lasts. */
export const BEAT_MS = 250;
/** How many beats there are before they start over: every part's own round divides them. */
export const BEATS = 12;
/** The attribute of the page's root that says the beat. Absent while nothing moves. */
export const BEAT_ATTRIBUTE = 'data-ah-beat';

/** What a part is on a beat: moved by dots (a dot is a unit of a character's drawing), or faint. As drawn where it says nothing. */
export interface Frame {
  x?: number;
  y?: number;
  opacity?: number;
}

export interface Part {
  /** What moves, as selectors under the page's root. */
  selectors: readonly string[];
  /** A frame for each beat of its round, which goes round again until the beats are over. */
  round: readonly Frame[];
}

const AS_DRAWN: Frame = {};
const GONE: Frame = { opacity: 0 };
/** The same frame for a number of beats. */
const hold = (frame: Frame, beats: number): Frame[] => Array.from({ length: beats }, () => frame);

// A letter of sleep rises from under its place, at its plainest where it is drawn, and fades as it drifts off.
const RISING: Frame[] = [...hold({ y: 1, opacity: 0.5 }, 2), ...hold(AS_DRAWN, 2), ...hold({ x: 1, y: -1, opacity: 0.7 }, 2), ...hold({ x: 1, y: -2, opacity: 0.3 }, 2)];

/**
 * Every part of the page that moves, with its round. A character is drawn in `components/parts/Character.tsx`,
 * and what its mood adds beside it; the mark of work is the dot of a status that says something runs.
 */
export const PARTS: readonly Part[] = [
  // At work it hops, twice a second.
  { selectors: ['.ah-ch-working .ah-ch-body'], round: [AS_DRAWN, { y: -1 }] },
  // A drop of sweat flies off one side of its head and falls, then one off the other side.
  { selectors: ['.ah-ch-working .ah-ch-drop1'], round: [{ x: 1 }, { y: 1 }, { x: -1, y: 2, opacity: 0.5 }, ...hold(GONE, 3)] },
  { selectors: ['.ah-ch-working .ah-ch-drop2'], round: [...hold(GONE, 3), { x: -1 }, { y: 1 }, { x: 1, y: 2, opacity: 0.5 }] },
  // Eyes that are open blink, once a round.
  { selectors: ['.ah-ch-working .ah-ch-eyes', '.ah-ch-asking .ah-ch-eyes'], round: [...hold(AS_DRAWN, BEATS - 1), GONE] },
  // Asleep it nods, and the letters of sleep rise from it one after the other.
  { selectors: ['.ah-ch-idle .ah-ch-body'], round: [...hold(AS_DRAWN, 6), ...hold({ y: 1 }, 6)] },
  { selectors: ['.ah-ch-idle .ah-ch-z1'], round: [...RISING, ...hold(GONE, 4)] },
  { selectors: ['.ah-ch-idle .ah-ch-z2'], round: [...RISING.slice(6), ...hold(GONE, 4), ...RISING.slice(0, 6)] },
  // Waiting for the user it jumps, a high one and a low one.
  { selectors: ['.ah-ch-asking .ah-ch-body'], round: [AS_DRAWN, { y: -2 }, AS_DRAWN, { y: -1 }, AS_DRAWN, AS_DRAWN] },
  // The mark of something at work grows faint and plain again.
  { selectors: ['.ah-working'], round: [AS_DRAWN, { opacity: 0.8 }, { opacity: 0.55 }, { opacity: 0.35 }, { opacity: 0.55 }, { opacity: 0.8 }] },
];

/** The frame of a part on a beat. */
export const frameAt = (part: Part, beat: number): Frame => part.round[beat % part.round.length] ?? AS_DRAWN;

type Declarations = Record<string, string | number>;

function declarations(frame: Frame): Declarations {
  return {
    ...(frame.x || frame.y ? { transform: `translate(${frame.x ?? 0}px, ${frame.y ?? 0}px)` } : {}),
    ...(frame.opacity === undefined ? {} : { opacity: frame.opacity }),
  };
}

/**
 * The rules that move the parts: for each frame of a part that is not as drawn, the beats it shows on.
 * On a page that says no beat none of them holds, and every part stands as it is drawn.
 */
export function beatStyles(): Record<string, Declarations> {
  const rules: Record<string, Declarations> = {};
  for (const part of PARTS) {
    const shown = new Map<string, { style: Declarations; beats: number[] }>();
    for (let beat = 0; beat < BEATS; beat += 1) {
      const style = declarations(frameAt(part, beat));
      const key = JSON.stringify(style);
      if (key === '{}') continue;
      const known = shown.get(key);
      if (known) known.beats.push(beat);
      else shown.set(key, { style, beats: [beat] });
    }
    for (const { style, beats } of shown.values()) {
      const selector = beats.flatMap((beat) => part.selectors.map((what) => `html[${BEAT_ATTRIBUTE}="${beat}"] ${what}`)).join(', ');
      rules[selector] = style;
    }
  }
  return rules;
}

/** What `keepBeat` needs of a page. */
export interface BeatPage {
  /** Says the beat on the page's root, or (null) that nothing moves. */
  show(beat: number | null): void;
  /** Whether the page shows on a screen now. */
  visible(): boolean;
  /** Whether the system asks for less motion. */
  still(): boolean;
  /** Calls back whenever either of the two may have changed. Returns how to stop. */
  watch(changed: () => void): () => void;
  /** Calls back again and again, that long apart. Returns how to stop. */
  every(ms: number, tick: () => void): () => void;
}

/**
 * Counts the beats on a page for as long as it shows on a screen and the system does not ask for less
 * motion. A page nobody sees is not woken for it and goes on from the beat it stopped at; with less
 * motion it says no beat at all, and everything stands as it is drawn. Returns how to stop.
 */
export function keepBeat(page: BeatPage): () => void {
  let beat = 0;
  let stopTimer: (() => void) | null = null;
  const settle = () => {
    const moving = page.visible() && !page.still();
    if (moving && !stopTimer) {
      page.show(beat);
      stopTimer = page.every(BEAT_MS, () => {
        beat = (beat + 1) % BEATS;
        page.show(beat);
      });
    } else if (!moving && stopTimer) {
      stopTimer();
      stopTimer = null;
    }
    if (page.still()) page.show(null);
  };
  const unwatch = page.watch(settle);
  settle();
  return () => {
    unwatch();
    stopTimer?.();
    stopTimer = null;
    page.show(null);
  };
}

/** The page this runs in, for `keepBeat`. */
export function thisPage(): BeatPage {
  const root = document.documentElement;
  const less = window.matchMedia('(prefers-reduced-motion: reduce)');
  return {
    show: (beat) => (beat === null ? root.removeAttribute(BEAT_ATTRIBUTE) : root.setAttribute(BEAT_ATTRIBUTE, String(beat))),
    visible: () => document.visibilityState === 'visible',
    still: () => less.matches,
    watch: (changed) => {
      document.addEventListener('visibilitychange', changed);
      less.addEventListener('change', changed);
      return () => {
        document.removeEventListener('visibilitychange', changed);
        less.removeEventListener('change', changed);
      };
    },
    every: (ms, tick) => {
      const timer = window.setInterval(tick, ms);
      return () => window.clearInterval(timer);
    },
  };
}
