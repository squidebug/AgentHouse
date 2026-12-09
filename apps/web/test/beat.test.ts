import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BEAT_ATTRIBUTE, BEAT_MS, BEATS, beatStyles, frameAt, keepBeat, PARTS, type BeatPage } from '../src/workspace/beat';

const part = (selector: string) => {
  const found = PARTS.find((p) => p.selectors.includes(selector));
  assert.ok(found, `no part ${selector}`);
  return found;
};

test("every part's round divides the beats, so it goes on unbroken when they start over", () => {
  for (const p of PARTS) assert.equal(BEATS % p.round.length, 0, p.selectors.join());
  assert.equal(BEAT_MS * BEATS, 3000);
});

test('at work a character hops every other beat, and a drop of sweat shows on one side at a time', () => {
  const hop = part('.ah-ch-working .ah-ch-body');
  assert.deepEqual(
    Array.from({ length: BEATS }, (_, beat) => frameAt(hop, beat).y ?? 0),
    [0, -1, 0, -1, 0, -1, 0, -1, 0, -1, 0, -1],
  );
  const [left, right] = [part('.ah-ch-working .ah-ch-drop1'), part('.ah-ch-working .ah-ch-drop2')];
  for (let beat = 0; beat < BEATS; beat += 1) {
    const shows = [left, right].map((drop) => frameAt(drop, beat).opacity !== 0);
    assert.deepEqual(shows, beat % 6 < 3 ? [true, false] : [false, true], `beat ${beat}`);
  }
  // Each flies off its own side: the left one to the left, the right one to the right, both down.
  assert.deepEqual([0, 1, 2].map((beat) => frameAt(left, beat).x ?? 0), [1, 0, -1]);
  assert.deepEqual([3, 4, 5].map((beat) => frameAt(right, beat).x ?? 0), [-1, 0, 1]);
  assert.deepEqual([0, 1, 2].map((beat) => frameAt(left, beat).y ?? 0), [3, 4, 5].map((beat) => frameAt(right, beat).y ?? 0));
});

test('asleep it nods once a round, and the second letter of sleep is the first one half a round later', () => {
  const nod = part('.ah-ch-idle .ah-ch-body');
  assert.deepEqual(
    Array.from({ length: BEATS }, (_, beat) => frameAt(nod, beat).y ?? 0),
    [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1],
  );
  const [small, large] = [part('.ah-ch-idle .ah-ch-z1'), part('.ah-ch-idle .ah-ch-z2')];
  for (let beat = 0; beat < BEATS; beat += 1) assert.deepEqual(frameAt(large, (beat + BEATS / 2) % BEATS), frameAt(small, beat), `beat ${beat}`);
  // A letter is plain where it is drawn, and there is never a beat without one.
  assert.ok(Array.from({ length: BEATS }, (_, beat) => frameAt(small, beat)).some((frame) => Object.keys(frame).length === 0));
  for (let beat = 0; beat < BEATS; beat += 1) assert.ok([small, large].some((z) => frameAt(z, beat).opacity !== 0), `beat ${beat}`);
});

test('open eyes blink for one beat of a round, whether it works or waits', () => {
  const eyes = part('.ah-ch-working .ah-ch-eyes');
  assert.ok(eyes.selectors.includes('.ah-ch-asking .ah-ch-eyes'));
  assert.deepEqual(
    Array.from({ length: BEATS }, (_, beat) => frameAt(eyes, beat).opacity ?? 1).filter((opacity) => opacity === 0).length,
    1,
  );
});

test('the rules name a beat of the root for every frame that is not as drawn, and none of them animates', () => {
  const rules = beatStyles();
  const selectors = Object.keys(rules).flatMap((list) => list.split(', '));
  assert.ok(selectors.length > 0);
  for (const selector of selectors) assert.match(selector, new RegExp(`^html\\[${BEAT_ATTRIBUTE}="(\\d|1[01])"\\] \\.ah-`), selector);
  for (const [selector, style] of Object.entries(rules)) {
    assert.deepEqual(Object.keys(style).filter((key) => key !== 'transform' && key !== 'opacity'), [], selector);
    assert.ok(Object.keys(style).length > 0, selector);
  }
  // A part and a beat have one rule at most: no rule has to win over another.
  assert.equal(new Set(selectors).size, selectors.length);
  // The hop: one rule for the six beats it is up on.
  const hop = Object.entries(rules).find(([selector]) => selector.includes('.ah-ch-working .ah-ch-body'));
  assert.deepEqual(hop?.[1], { transform: 'translate(0px, -1px)' });
  assert.deepEqual(hop?.[0].match(/"\d+"/g), ['"1"', '"3"', '"5"', '"7"', '"9"', '"11"']);
  // The mark of work is faintest in the middle of its round and never gone.
  const mark = Object.entries(rules).filter(([selector]) => selector.endsWith(' .ah-working'));
  assert.deepEqual(mark.map(([, style]) => style.opacity).sort(), [0.35, 0.55, 0.8]);
});

/** A page by hand: what it was told to show, and a timer that is moved on from here. */
function fakePage(state: { visible: boolean; still: boolean }) {
  const shown: Array<number | null> = [];
  let tick: (() => void) | null = null;
  let changed: (() => void) | null = null;
  let timers = 0;
  const page: BeatPage = {
    show: (beat) => void shown.push(beat),
    visible: () => state.visible,
    still: () => state.still,
    watch: (listener) => {
      changed = listener;
      return () => {
        changed = null;
      };
    },
    every: (ms, listener) => {
      assert.equal(ms, BEAT_MS);
      assert.equal(tick, null, 'one timer at a time');
      tick = listener;
      timers += 1;
      return () => {
        tick = null;
      };
    },
  };
  return {
    page,
    shown,
    state,
    beats: (n: number) => {
      for (let i = 0; i < n; i += 1) tick?.();
    },
    change: () => changed?.(),
    running: () => tick !== null,
    watched: () => changed !== null,
    timers: () => timers,
  };
}

test('the beats are counted round and round while the page shows', () => {
  const fake = fakePage({ visible: true, still: false });
  const stop = keepBeat(fake.page);
  assert.deepEqual(fake.shown, [0], 'the first beat shows at once');
  fake.beats(BEATS + 1);
  assert.deepEqual(fake.shown, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0, 1]);
  stop();
  assert.equal(fake.running(), false);
  assert.equal(fake.watched(), false);
  assert.equal(fake.shown.at(-1), null, 'stopped, the page says no beat');
});

test('a page nobody sees is not woken, and goes on from where it stopped', () => {
  const fake = fakePage({ visible: true, still: false });
  keepBeat(fake.page);
  fake.beats(3);
  fake.state.visible = false;
  fake.change();
  assert.equal(fake.running(), false);
  assert.equal(fake.shown.at(-1), 3, 'the beat it stopped at stays');
  fake.change();
  assert.equal(fake.timers(), 1, 'told again of the same, it starts nothing');
  fake.state.visible = true;
  fake.change();
  assert.equal(fake.running(), true);
  fake.beats(1);
  assert.deepEqual(fake.shown.slice(-2), [3, 4]);
  assert.equal(fake.timers(), 2);
});

test('with less motion asked for the page says no beat and no timer runs; taken back, it moves again', () => {
  const fake = fakePage({ visible: true, still: true });
  keepBeat(fake.page);
  assert.equal(fake.running(), false);
  assert.deepEqual(fake.shown, [null]);
  fake.state.still = false;
  fake.change();
  assert.equal(fake.running(), true);
  assert.equal(fake.shown.at(-1), 0);
  fake.beats(2);
  fake.state.still = true;
  fake.change();
  assert.equal(fake.running(), false);
  assert.equal(fake.shown.at(-1), null);
  // A page that is hidden when it starts counts nothing either.
  const hidden = fakePage({ visible: false, still: false });
  keepBeat(hidden.page);
  assert.equal(hidden.running(), false);
  assert.deepEqual(hidden.shown, []);
});
