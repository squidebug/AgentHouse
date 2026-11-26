import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { running } from '../src/servers';

// Not a reason for the test's process to stay.
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms).unref());

test('how many sessions run is what the web server says, and not known when its answer does not come to an end', async () => {
  let answer: 'whole' | 'half' | 'cut' = 'whole';
  const sessions = [{ state: 'running' }, { state: 'running', external: true }, { state: 'exited' }, null];
  const server = http.createServer((req, res) => {
    const body = JSON.stringify(sessions);
    if (req.headers.authorization !== 'Bearer its-key') res.writeHead(401).end('{}');
    else if (answer === 'whole') res.end(body);
    else {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) });
      res.write(body.slice(0, 10));
      if (answer === 'cut') setTimeout(() => res.socket?.destroy(), 50);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const within = <T>(asked: Promise<T>, ms: number) => Promise.race([asked, sleep(ms).then(() => 'still asking' as const)]);
  try {
    assert.equal(await running({ port, key: 'its-key' }), 1, "AgentHouse's own that run: not one started elsewhere, not one that has ended");
    assert.equal(await running({ port, key: 'another' }), null, 'refused: not known, which is not none');
    // Quitting and ending everything wait for this number: it has to come, or to be given up.
    answer = 'half';
    assert.equal(await within(running({ port, key: 'its-key' }), 8000), null, 'an answer that stops midway');
    answer = 'cut';
    assert.equal(await within(running({ port, key: 'its-key' }), 8000), null, 'a connection cut midway');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(await running({ port, key: 'its-key' }), null, 'nothing listens there any more');
});
