import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { SessionInfo } from '@agenthouse/protocol';
import { Faces, facesFile } from '../src/web/faces';

const session = (id: string, state: SessionInfo['state'] = 'running') => ({ id, state }) as SessionInfo;
const faces = (sessions: SessionInfo[]) => Object.fromEntries(sessions.map((one) => [one.id, one.face]));

test('each session gets a number of its own and keeps it; the number of one no longer listed goes to the next', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-faces-'));
  try {
    const file = facesFile(dir);
    const store = new Faces(file);
    assert.deepEqual(faces(store.of([session('a'), session('b'), session('c')])), { a: 0, b: 1, c: 2 });
    assert.deepEqual(faces(store.of([session('c'), session('a'), session('b')])), { c: 2, a: 0, b: 1 }, 'the same whatever the order');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, faces: { a: 0, b: 1, c: 2 } });

    // One that is not listed for a while has its number when it comes back: a session started elsewhere, after a restart.
    assert.deepEqual(faces(store.of([session('a'), session('c')])), { a: 0, c: 2 });
    assert.deepEqual(faces(new Faces(file).of([session('c')])), { c: 2 });
    assert.deepEqual(faces(new Faces(file).of([session('b'), session('a'), session('c')])), { b: 1, a: 0, c: 2 });

    // The lowest number no listed session has: the one a removed session had, before a new one.
    assert.deepEqual(faces(store.of([session('a'), session('c'), session('d')])), { a: 0, c: 2, d: 1 });
    // One that ended keeps its own, and the next gets another while there are others.
    assert.deepEqual(faces(store.of([session('a', 'exited'), session('c'), session('d'), session('e')])), { a: 0, c: 2, d: 1, e: 3 });

    // Another web server reads what this one kept.
    assert.deepEqual(faces(new Faces(file).of([session('e'), session('c')])), { e: 3, c: 2 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('when the twelve are held, an ended session shares its own before any goes past twelve', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-faces-'));
  try {
    const store = new Faces(facesFile(dir));
    const twelve = Array.from({ length: 12 }, (_, at) => session(`s${at}`, at === 4 || at === 7 ? 'exited' : 'running'));
    assert.deepEqual(store.of(twelve).map((one) => one.face), Array.from({ length: 12 }, (_, at) => at));
    const more = [...twelve, session('n1'), session('n2'), session('n3'), session('n4')];
    assert.deepEqual(store.of(more).slice(12).map((one) => one.face), [4, 7, 12, 13], 'the two an ended session has, then the numbers past twelve');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('of the sessions no longer listed, the numbers of the latest two hundred are kept', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-faces-'));
  try {
    const file = facesFile(dir);
    const store = new Faces(file);
    for (let at = 0; at < 205; at += 1) store.of([session(`s${at}`)]);
    const kept = Object.keys(JSON.parse(readFileSync(file, 'utf8')).faces);
    assert.equal(kept.length, 201, 'the one listed and two hundred before it');
    assert.deepEqual([kept[0], kept.at(-1)], ['s4', 's204']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a file that is not what it should be is not read: the numbers start over', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-faces-'));
  try {
    const file = facesFile(dir);
    for (const text of ['not json', JSON.stringify({ version: 2, faces: { a: 5 } }), JSON.stringify({ version: 1, faces: { a: -1, b: 'x', c: 1.5 } })]) {
      writeFileSync(file, text);
      assert.deepEqual(faces(new Faces(file).of([session('a'), session('b'), session('c')])), { a: 0, b: 1, c: 2 }, text);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
