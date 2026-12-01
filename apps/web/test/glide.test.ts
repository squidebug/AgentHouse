import assert from 'node:assert/strict';
import { test } from 'node:test';
import { glides, type Laid } from '../src/workspace/glide';

const laid = (width: number, spots: Record<string, [x: number, y: number]>): Laid => ({ width, spots: new Map(Object.entries(spots).map(([id, [x, y]]) => [id, { x, y }])) });

test('what lies elsewhere than before glides there from where it was, and what is new comes in', () => {
  const before = laid(1000, { stays: [0, 0], right: [300, 0], below: [0, 200], gone: [600, 0] });
  const after = laid(1000, { stays: [0, 0], right: [0, 200], below: [300, 0], fresh: [600, 0] });
  assert.deepEqual(glides(before, after), {
    moved: [
      { id: 'right', dx: 300, dy: -200 },
      { id: 'below', dx: -300, dy: 200 },
    ],
    came: ['fresh'],
  });
});

test('nothing glides at a first layout, in a screen that changed its width, or for less than a pixel', () => {
  const after = laid(1000, { a: [0, 0], b: [300, 0] });
  assert.deepEqual(glides(null, after), { moved: [], came: [] }, 'the first time everything is simply there');
  assert.deepEqual(glides(laid(800, { a: [0, 0], b: [0, 200] }), after), { moved: [], came: [] }, 'a window made wider lays everything anew');
  assert.deepEqual(glides(laid(1000, { a: [0.4, -0.6], b: [300, 0] }), after), { moved: [], came: [] }, 'a layout rounds');
  assert.deepEqual(glides(laid(1000, { a: [0, 1], b: [300, 0] }), after), { moved: [{ id: 'a', dx: 0, dy: 1 }], came: [] }, 'a whole pixel is a move');
});
