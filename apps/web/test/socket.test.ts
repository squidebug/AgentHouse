import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followSocket, RETRY_FIRST_MS, RETRY_MOST_MS } from '../src/api/socket';

/** A socket as the helper sees one: what it is told to do is kept, and a test says when it opens, hears or closes. */
class FakeSocket {
  readonly OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  opens() {
    this.readyState = 1;
    this.onopen?.();
  }
  hears(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drops() {
    this.readyState = 3;
    this.onclose?.();
  }
}

/** The page's sockets and its waiting, by hand. */
function page() {
  const sockets: FakeSocket[] = [];
  const waits: { ms: number; then: () => void; off: boolean }[] = [];
  const told: string[] = [];
  const following = followSocket<{ n: number }>(
    () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    { message: (message) => told.push(`message ${message.n}`), opened: () => told.push('opened'), lost: () => told.push('lost') },
    (ms, then) => {
      const wait = { ms, then, off: false };
      waits.push(wait);
      return () => {
        wait.off = true;
      };
    },
  );
  return { sockets, waits, told, following, last: () => sockets.at(-1)! };
}

test('a socket is opened at once, and its messages are told in the order they came', () => {
  const { sockets, told, last } = page();
  assert.equal(sockets.length, 1);
  last().opens();
  last().hears({ n: 1 });
  last().hears({ n: 2 });
  assert.deepEqual(told, ['opened', 'message 1', 'message 2']);
});

test('a lost socket is tried again after half a second, then twice as long each time, eight seconds at most', () => {
  const { sockets, waits, told, last } = page();
  const asked: number[] = [];
  for (let tries = 0; tries < 7; tries += 1) {
    last().drops();
    asked.push(waits.at(-1)!.ms);
    assert.equal(sockets.length, tries + 1, 'none before the wait is over');
    waits.at(-1)!.then();
    assert.equal(sockets.length, tries + 2);
  }
  assert.deepEqual(asked, [500, 1000, 2000, 4000, 8000, 8000, 8000]);
  assert.deepEqual([asked[0], asked.at(-1)], [RETRY_FIRST_MS, RETRY_MOST_MS]);
  assert.deepEqual(told, Array.from({ length: 7 }, () => 'lost'));
});

test('once one has opened, the next loss is tried from half a second again', () => {
  const { waits, told, last } = page();
  last().drops();
  waits.at(-1)!.then();
  last().drops();
  assert.equal(waits.at(-1)!.ms, 1000);
  waits.at(-1)!.then();
  last().opens();
  last().drops();
  assert.equal(waits.at(-1)!.ms, RETRY_FIRST_MS);
  assert.deepEqual(told, ['lost', 'lost', 'opened', 'lost'], 'each socket that opens is told, so the page can say again what the server must know');
});

test('what is sent goes over the socket that is up, and is dropped while none is', () => {
  const { following, waits, last } = page();
  assert.equal(following.send({ type: 'claim' }), false, 'still opening');
  last().opens();
  assert.equal(following.send({ type: 'claim' }), true);
  assert.deepEqual(last().sent, ['{"type":"claim"}']);
  const first = last();
  first.drops();
  assert.equal(following.send({ type: 'late' }), false, 'lost');
  waits.at(-1)!.then();
  assert.equal(following.send({ type: 'late' }), false, 'the next one is not up yet');
  last().opens();
  assert.equal(following.send({ type: 'again' }), true);
  assert.deepEqual([first.sent.length, last().sent], [1, ['{"type":"again"}']], 'over the new socket, never the old one');
});

test('stopped, it closes its socket, opens no other and tells nothing more', () => {
  const { following, sockets, waits, told, last } = page();
  last().opens();
  following.stop();
  assert.equal(last().closed, true);
  // What was on its way still arrives, and the close it asked for comes back.
  last().hears({ n: 9 });
  last().drops();
  assert.deepEqual(told, ['opened']);
  assert.deepEqual([sockets.length, waits.length], [1, 0]);
  assert.equal(following.send({ type: 'claim' }), false);
});

test('stopped while it waits to try again, the wait is called off', () => {
  const { following, sockets, waits, last } = page();
  last().drops();
  following.stop();
  assert.equal(waits[0]!.off, true);
  assert.equal(sockets.length, 1);
});
