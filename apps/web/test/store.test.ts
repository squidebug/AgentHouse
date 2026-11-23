import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionInfo, SessionLink } from '@agenthouse/protocol';
import { initialLive, receive, withConnected, withLaunched, type Live } from '../src/workspace/live';
import { createStore, kept, sameList, sameRecord } from '../src/workspace/store';

test('a store tells its listeners of every other state, and of the same state never', () => {
  const store = createStore({ count: 0 });
  const told: number[] = [];
  const stop = store.subscribe(() => told.push(store.get().count));
  store.set({ count: 1 });
  store.set(store.get());
  store.set({ count: 2 });
  stop();
  store.set({ count: 3 });
  assert.deepEqual(told, [1, 2]);
  assert.equal(store.get().count, 3);
});

test('a listener that stops listening while the others are told does not keep them from hearing', () => {
  const store = createStore(0);
  const heard: string[] = [];
  const stopFirst = store.subscribe(() => {
    heard.push('first');
    stopFirst();
  });
  store.subscribe(() => heard.push('second'));
  store.set(1);
  store.set(2);
  assert.deepEqual(heard, ['first', 'second', 'second']);
});

test('what says the same is the object it was', () => {
  const before = ['a', 'b'];
  assert.equal(kept(before, ['a', 'b'], sameList), before);
  assert.deepEqual(kept(before, ['a', 'c'], sameList), ['a', 'c']);
  assert.equal(sameList(['a'], ['a', 'b']), false);
  assert.equal(sameRecord({ a: 'x' }, { a: 'x' }), true);
  assert.equal(sameRecord({ a: 'x' }, { a: 'y' }), false);
  assert.equal(sameRecord({ a: 'x' }, { a: 'x', b: 'y' }), false);
  assert.equal(sameRecord({ a: undefined }, { b: undefined }), false);
});

const session = (id: string, extra: object = {}) =>
  ({ id, title: id, cwd: '/work/shop', state: 'running', startedAt: 1, status: { value: 'idle', reason: null, tool: null, error: false, at: 1 }, agents: [], ...extra }) as unknown as SessionInfo;
// As a message arrives: parsed anew, so what says the same is another object.
const sent = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const listed = (live: Live, sessions: SessionInfo[]) => receive(live, { type: 'sessions', sessions: sent(sessions) });
const delegate = (childId: string, parentId: string): SessionLink => ({ childId, parentId, kind: 'delegate' });

test('a list of sessions is taken in: who asks, who takes input, where they ran, the latest first', () => {
  const live = listed(initialLive, [session('a'), session('b', { cwd: '/work/docs', startedAt: 2, status: { value: 'awaiting_permission', at: 5 } }), session('c', { state: 'exited' }), session('d', { external: true })]);
  assert.equal(live.loaded, true);
  assert.deepEqual(live.sessions.map((s) => s.id), ['a', 'b', 'c', 'd']);
  assert.equal(live.byId.get('b')?.cwd, '/work/docs');
  assert.deepEqual(live.asking.map((s) => s.id), ['b']);
  assert.deepEqual(live.folders, ['/work/docs', '/work/shop']);
  assert.deepEqual(live.drop.runningIds, ['a', 'b']);
  assert.deepEqual(live.drop.externalIds, ['d']);
});

test('a list that says nothing new is the state it was; one session changed leaves the rest as they were', () => {
  const sessions = [session('a'), session('b'), session('c', { status: { value: 'awaiting_input', at: 3 } })];
  const live = receive(listed(initialLive, sessions), { type: 'links', links: [delegate('b', 'a')] });
  assert.equal(listed(live, sessions), live);

  const next = listed(live, [sessions[0]!, session('b', { title: 'renamed' }), sessions[2]!]);
  assert.notEqual(next, live);
  assert.equal(next.sessions[0], live.sessions[0]);
  assert.notEqual(next.sessions[1], live.sessions[1]);
  assert.equal(next.byId.get('b')?.title, 'renamed');
  // Nothing of these changed with one session's title: who reads them has nothing to draw.
  assert.equal(next.asking, live.asking);
  assert.equal(next.folders, live.folders);
  assert.equal(next.delegates, live.delegates);
  assert.equal(next.drop, live.drop);
});

test('how sessions are placed says who works for whom', () => {
  const live = receive(listed(initialLive, [session('a'), session('b'), session('c')]), { type: 'links', links: [delegate('b', 'a'), { childId: 'c', parentId: 'a', kind: 'group' }] });
  assert.deepEqual(live.delegates, { b: 'a' });
  assert.deepEqual(live.drop.parents, { b: 'a', c: 'a' });
  assert.equal(live.drop.delegates, live.delegates);
});

test('a session started from this page is listed at once, and is the server\'s once its list has it', () => {
  const before = listed(initialLive, [session('a')]);
  const started = withLaunched(before, session('new', { status: { value: 'starting', at: 9 } }));
  assert.deepEqual(started.sessions.map((s) => s.id), ['new', 'a']);
  assert.deepEqual(started.drop.runningIds, ['new', 'a']);
  // A list without it yet: still shown.
  assert.deepEqual(listed(started, [session('a', { title: 'again' })]).sessions.map((s) => s.id), ['new', 'a']);
  const there = listed(started, [session('a'), session('new')]);
  assert.deepEqual(there.sessions.map((s) => s.id), ['a', 'new']);
  assert.deepEqual(there.launched, {});
  assert.equal(there.byId.get('new')?.status.value, 'idle');
});

test('the rest of what the server says is kept as said', () => {
  let live = receive(initialLive, { type: 'external', on: false });
  assert.equal(live.external, false);
  assert.equal(receive(live, { type: 'external', on: false }), live);
  live = receive(live, { type: 'limits', limits: [] });
  live = receive(live, { type: 'delegations', delegations: [] });
  assert.equal(live.loaded, false, 'no list of sessions yet');
  assert.equal(withConnected(live, true), live);
  assert.equal(withConnected(live, false).connected, false);
});
