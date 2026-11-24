import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announced, externalUrl, placement, sameOrigin, scriptRun } from '../src/rules';

test('what the web server prints first is taken only as an address of this machine with a login code', () => {
  const line = JSON.stringify({ url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789', port: 7357, key: 'k'.repeat(32) });
  assert.deepEqual(announced(line), { url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789', origin: 'http://127.0.0.1:7357', port: 7357, key: 'k'.repeat(32), already: false });
  assert.equal(announced(JSON.stringify({ url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789', port: 7357, key: 'k', already: true }))?.already, true, 'a server found running, not started');
  for (const bad of [
    'AgentHouse  http://127.0.0.1:7357/?code=x',
    JSON.stringify({ url: 'http://evil.example/?code=abcDEF_123-456789', port: 7357, key: 'k' }),
    JSON.stringify({ url: 'http://127.0.0.1:7358/?code=abcDEF_123-456789', port: 7357, key: 'k' }),
    JSON.stringify({ url: 'file:///C:/Windows/System32/calc.exe', port: 7357, key: 'k' }),
    JSON.stringify({ url: 'http://127.0.0.1:7357/', port: '7357', key: 'k' }),
    JSON.stringify({ url: 'http://127.0.0.1:7357/', port: 7357 }),
    'null',
  ]) {
    assert.equal(announced(bad), null, bad);
  }
});

test('the window stays on the page of its server; only a web address goes to the system to open', () => {
  const origin = 'http://127.0.0.1:7357';
  assert.equal(sameOrigin('http://127.0.0.1:7357/?code=x', origin), true);
  assert.equal(sameOrigin('http://127.0.0.1:7357/sessions/1', origin), true);
  for (const elsewhere of ['http://127.0.0.1:7358/', 'https://127.0.0.1:7357/', 'http://localhost:7357/', 'https://example.com/', 'file:///C:/x.html', 'not an address']) assert.equal(sameOrigin(elsewhere, origin), false, elsewhere);

  assert.equal(externalUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c');
  assert.equal(externalUrl('http://example.com'), 'http://example.com/');
  // The system opens a program as readily as a page.
  for (const refused of ['file:///C:/Windows/System32/calc.exe', 'ms-settings:privacy', 'javascript:alert(1)', 'C:\\Windows\\System32\\calc.exe', 'vscode://file/c:/x', '', 'example.com']) assert.equal(externalUrl(refused), null, refused);
});

test('the window comes up where it was left, if a screen still shows that place', () => {
  const screens = [
    { x: 0, y: 0, width: 1920, height: 1040 },
    { x: 1920, y: 0, width: 1280, height: 984 },
  ];
  assert.deepEqual(placement(undefined, screens), { width: 1360, height: 900 }, 'the first time: its usual size, placed by the system');
  assert.deepEqual(placement({ x: 100, y: 80, width: 1500, height: 950 }, screens), { x: 100, y: 80, width: 1500, height: 950 });
  assert.deepEqual(placement({ x: 2000, y: 40, width: 1000, height: 700, maximized: true }, screens), { x: 2000, y: 40, width: 1000, height: 700, maximized: true }, 'on the second screen, and as large as that screen');
  // The second screen is gone: the size is kept, the place is the system's to choose.
  assert.deepEqual(placement({ x: 2000, y: 40, width: 1000, height: 700 }, [screens[0]!]), { width: 1000, height: 700 });
  // Only a sliver of its title bar would show.
  assert.deepEqual(placement({ x: 1900, y: 1030, width: 1000, height: 700 }, [screens[0]!]), { width: 1000, height: 700 });
  assert.deepEqual(placement({ x: -900, y: 10, width: 1000, height: 700 }, [screens[0]!]), { x: -900, y: 10, width: 1000, height: 700 }, 'partly off a side, its title bar still in reach');
  // Never smaller than the page can be used at, and nothing that is not a size.
  assert.deepEqual(placement({ x: 10, y: 10, width: 200, height: 100 }, screens), { x: 10, y: 10, width: 640, height: 480 });
  for (const bad of [null, 'x', { width: 'wide', height: 900 }, { width: Number.NaN, height: 900 }, { x: 1, y: 1 }]) assert.deepEqual(placement(bad, screens), { width: 1360, height: 900 }, JSON.stringify(bad));
  assert.deepEqual(placement({ x: '10', y: 10, width: 1000, height: 700 }, screens), { width: 1000, height: 700 }, 'a place that is no place is left out');
});

test('a start of the exe that names a script is not a user opening the app', () => {
  // The relay, whose command line lost what makes the exe a node.
  assert.equal(scriptRun(['C:\\Program Files\\AgentHouse\\AgentHouse.exe', 'C:\\Program Files\\AgentHouse\\resources\\app\\apps\\server\\dist\\relay.cjs', 'hook', 'C:\\Users\\me\\.agenthouse\\run\\8\\x\\relay.json']), true);
  assert.equal(scriptRun(['/opt/agenthouse/agenthouse', '/opt/agenthouse/resources/app/apps/server/dist/host.js', '--state-dir', '/home/me/.agenthouse']), true);
  assert.equal(scriptRun(['C:\\Program Files\\AgentHouse\\AgentHouse.exe']), false);
  assert.equal(scriptRun(['C:\\Program Files\\AgentHouse\\AgentHouse.exe', '--allow-fake']), false);
  // Started from the repository: Electron's own exe, then the app's folder.
  assert.equal(scriptRun(['C:\\repo\\node_modules\\electron\\dist\\electron.exe', 'C:\\repo\\apps\\desktop', '--allow-fake']), false);
  assert.equal(scriptRun(['C:\\repo\\node_modules\\electron\\dist\\electron.exe', '.']), false);
});
