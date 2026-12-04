import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ChangedFile } from '@agenthouse/protocol';
import { linesOf, OPEN_LINES, openAtFirst, pathParts, totals } from '../src/workspace/changes';

/** A changed file with places of so many lines each. */
const file = (path: string, ...places: number[]): ChangedFile => ({
  path,
  state: 'changed',
  added: places.reduce((sum, lines) => sum + lines, 0),
  removed: 1,
  binary: false,
  cut: false,
  hunks: places.map((lines) => ({ head: '', lines: Array.from({ length: lines }, (_, at) => ({ sign: '+' as const, was: null, is: at + 1, text: '' })) })),
});

test('files show their places at first from the top, while what is open stays a page to read', () => {
  assert.equal(linesOf(file('a', 3, 4)), 7);
  assert.deepEqual([...openAtFirst([file('a', 10), file('b', 20, 5), file('c')])], ['a', 'b'], 'a file with no place to show is not opened');
  const large = file('large', OPEN_LINES + 1);
  assert.deepEqual([...openAtFirst([file('a', 10), large, file('z', 10)])], ['a', 'z'], 'one that does not fit is folded, and those after it are still tried');
  assert.deepEqual([...openAtFirst([file('a', OPEN_LINES), file('b', 1)])], ['a'], 'up to the limit itself');
  assert.deepEqual([...openAtFirst([])], []);
});

test('the lines that came and went are summed over the files; a path is its folder and its name', () => {
  assert.deepEqual(totals([file('a', 2), file('b', 3, 4)]), { added: 9, removed: 2 });
  assert.deepEqual(totals([]), { added: 0, removed: 0 });
  assert.deepEqual(pathParts('src/payment/config.ts'), ['src/payment/', 'config.ts']);
  assert.deepEqual(pathParts('README.md'), ['', 'README.md']);
  assert.deepEqual([pathParts('inner/'), pathParts('src/inner/')], [['', 'inner/'], ['src/', 'inner/']], 'a folder listed as one thing keeps its name');
});
