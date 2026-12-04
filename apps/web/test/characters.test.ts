import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentFace, agentMood, ANIMALS, drawing, EYE_APART, EYES, faceOfAgent, INK, sessionFace, sessionMood, SIDE, turned } from '../src/workspace/characters';

test('the twelve animals are drawn on sixteen by sixteen dots, every dot in a color the animal has', () => {
  assert.equal(ANIMALS.length, 12);
  assert.equal(new Set(ANIMALS.map((animal) => animal.id)).size, 12);
  assert.equal(new Set(ANIMALS.map((animal) => animal.colors.B)).size, 12, 'each has a body color of its own');
  for (const animal of ANIMALS) {
    assert.equal(animal.rows.length, SIDE, animal.id);
    for (const row of animal.rows) {
      assert.equal(row.length, SIDE, `${animal.id}: ${row}`);
      for (const dot of row) assert.ok(dot === '.' || dot === 'N' || /^#[0-9a-f]{6}$/.test(animal.colors[dot] ?? ''), `${animal.id}: no color for ${dot}`);
    }
  }
});

test('the eyes of every mood land on the face of every animal', () => {
  for (const animal of ANIMALS) {
    for (const [mood, eye] of Object.entries(EYES)) {
      for (const [x, y] of eye) {
        for (const at of [x, x + EYE_APART]) assert.notEqual(animal.rows[y]?.[at], '.', `${animal.id}, ${mood}: an eye off the face at ${at},${y}`);
      }
    }
  }
});

test('a drawing is the rows as stretches of one color; a number past twelve is the same animal in other colors', () => {
  const tiger = drawing(2);
  const dots = (face: number) => drawing(face).reduce((sum, stretch) => sum + stretch.width, 0);
  assert.equal(dots(2), ANIMALS[2]!.rows.join('').replaceAll('.', '').length);
  assert.ok(tiger.some((stretch) => stretch.fill === INK), 'its nose is ink');
  assert.equal(drawing(2), tiger, 'drawn once');
  const again = drawing(14);
  assert.deepEqual(again.map(({ x, y, width }) => [x, y, width]), tiger.map(({ x, y, width }) => [x, y, width]), 'the same dots');
  const body = (face: number) => drawing(face).find((stretch) => stretch.y === 8)!.fill;
  assert.equal(body(2), '#f28c28');
  assert.notEqual(body(14), body(2));
  assert.notEqual(body(26), body(14));
  // What is not its body stays: a muzzle is as light in any round.
  const muzzle = (face: number) => drawing(face).find((stretch) => stretch.y === 12 && stretch.x === 4)!.fill;
  assert.equal(muzzle(14), muzzle(2));
});

test('a color turned round the wheel: half round is its opposite, a full round itself, and a grey gets a color', () => {
  assert.equal(turned('#f28c28', 0), '#f28c28');
  assert.equal(turned('#ff0000', 180), '#00ffff');
  assert.equal(turned('#ff0000', 120), '#00ff00');
  assert.equal(turned('#00ff00', 360), '#00ff00');
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(turned('#808080', 90).slice(at, at + 2), 16));
  assert.ok(Math.max(r!, g!, b!) - Math.min(r!, g!, b!) > 60, 'a grey of a later round is no grey');
});

test('a mood is told by the status; a sub-agent has the animals after its session, round the twelve of its round', () => {
  const status = (value: string, error = false) => ({ value, error }) as Parameters<typeof sessionMood>[0];
  assert.deepEqual(
    ['working', 'idle', 'awaiting_permission', 'awaiting_input', 'starting', 'unobserved', 'exited'].map((value) => sessionMood(status(value))),
    ['working', 'idle', 'asking', 'asking', 'awake', 'awake', 'away'],
  );
  assert.equal(sessionMood(status('idle', true)), 'failed');
  assert.equal(sessionMood(status('exited', true)), 'away', 'an ended session is away, whatever its last turn was');
  assert.equal(agentMood({ state: 'running', asking: false }), 'working');
  assert.equal(agentMood({ state: 'running', asking: true }), 'asking');
  assert.equal(agentMood({ state: 'stopped', asking: false }), 'done');

  assert.deepEqual([0, 1, 10, 11].map((index) => agentFace(0, index)), [1, 2, 11, 0]);
  assert.deepEqual([0, 1].map((index) => agentFace(11, index)), [0, 1]);
  assert.deepEqual([0, 10, 11].map((index) => agentFace(14, index)), [15, 13, 14], 'in the colors of its session');
  assert.equal(sessionFace({}), 0);
  assert.equal(sessionFace({ face: 7 }), 7);
  const agents = [{ id: 'a' }, { id: 'b' }] as Parameters<typeof faceOfAgent>[0]['agents'];
  assert.equal(faceOfAgent({ face: 3, agents }, 'b'), 5);
  assert.equal(faceOfAgent({ face: 3, agents }, 'gone'), 4);
});
