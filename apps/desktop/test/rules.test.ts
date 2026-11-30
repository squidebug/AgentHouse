import assert from 'node:assert/strict';
import { test } from 'node:test';
import { badge, BADGE_SIZE, badgeText } from '../src/badge';
import { announced, externalUrl, placement, readAgainIn, sameOrigin, scriptRun, trayItems, waiting } from '../src/rules';
import { wordsFor } from '../src/words';

test('what the web server prints first is taken only as an address of this machine with a login code', () => {
  const line = JSON.stringify({ url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789', port: 7357, key: 'k'.repeat(32) });
  assert.deepEqual(announced(line), { url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789', origin: 'http://127.0.0.1:7357', port: 7357, key: 'k'.repeat(32), already: false });
  assert.equal(announced(JSON.stringify({ url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789', port: 7357, key: 'k', already: true }))?.already, true, 'a server found running, not started');
  // Each line is wrong in one thing only, so that it is that thing which has it refused.
  const address = 'http://127.0.0.1:7357/?code=abcDEF_123-456789';
  const refused: Array<[why: string, line: string]> = [
    ['not JSON', `AgentHouse  ${address}`],
    ['JSON that is no object', 'null'],
    ['another machine', JSON.stringify({ url: 'http://evil.example/?code=abcDEF_123-456789', port: 7357, key: 'k' })],
    ['another port than the one it names', JSON.stringify({ url: 'http://127.0.0.1:7358/?code=abcDEF_123-456789', port: 7357, key: 'k' })],
    ['no web address', JSON.stringify({ url: 'file:///C:/Windows/System32/calc.exe', port: 7357, key: 'k' })],
    ['a port that is no number', JSON.stringify({ url: address, port: '7357', key: 'k' })],
    ['no key', JSON.stringify({ url: address, port: 7357 })],
    ['an empty key', JSON.stringify({ url: address, port: 7357, key: '' })],
    ['no login code', JSON.stringify({ url: 'http://127.0.0.1:7357/', port: 7357, key: 'k' })],
    ['a login code too short to be one', JSON.stringify({ url: 'http://127.0.0.1:7357/?code=abc', port: 7357, key: 'k' })],
    ['a login code with a letter none has', JSON.stringify({ url: 'http://127.0.0.1:7357/?code=abcDEF_123-456789/..', port: 7357, key: 'k' })],
    ['a page other than the first', JSON.stringify({ url: 'http://127.0.0.1:7357/open?code=abcDEF_123-456789', port: 7357, key: 'k' })],
  ];
  for (const [why, line] of refused) assert.equal(announced(line), null, why);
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

test('a page whose process died is read again at once, and one that dies again only once some time has passed since', () => {
  const every = 10_000;
  assert.equal(readAgainIn(50_000, 0, every), 0, 'the first time: at once');
  assert.equal(readAgainIn(53_000, 50_000, every), 7000, 'three seconds after it was read again: it waits for the rest');
  assert.equal(readAgainIn(60_000, 50_000, every), 0);
  assert.equal(readAgainIn(95_000, 50_000, every), 0, 'long after: at once again');
  assert.equal(readAgainIn(40_000, 50_000, every), every, 'the clock was set back since: never longer than the whole of that time');
});

test("how many sessions wait is read off the page's title", () => {
  assert.equal(waiting('AgentHouse'), 0);
  assert.equal(waiting('(1) AgentHouse'), 1);
  assert.equal(waiting('(12) AgentHouse'), 12);
  // Only the number the page puts first; a title that merely has brackets says nothing.
  for (const other of ['AgentHouse (2)', '() AgentHouse', '(x) AgentHouse', '(3)AgentHouse', '']) assert.equal(waiting(other), 0, other);
});

test('the mark for waiting sessions is a disc with their number, two digits at most', () => {
  assert.deepEqual([1, 9, 10, 250].map(badgeText), ['1', '9', '9+', '9+']);
  const one = badge(1);
  assert.equal(one.length, BADGE_SIZE * BADGE_SIZE * 4);
  const pixel = (pixels: Buffer, x: number, y: number) => [...pixels.subarray((y * BADGE_SIZE + x) * 4, (y * BADGE_SIZE + x) * 4 + 4)];
  assert.deepEqual(pixel(one, 0, 0), [0, 0, 0, 0], 'nothing in a corner: a disc');
  assert.equal(pixel(one, BADGE_SIZE / 2, 2)[3], 255, 'solid inside it');
  assert.notDeepEqual(pixel(one, 16, 16), pixel(one, 4, 16), 'the digit is written on it');
  assert.ok(!badge(1).equals(badge(2)) && !badge(9).equals(badge(10)), 'each number its own picture');
  assert.ok(badge(10).equals(badge(99)), 'beyond nine, the same');
});

test('what the tray offers: to open the window, to end everything, to quit', () => {
  const said = wordsFor('ko');
  const done: string[] = [];
  const items = trayItems(said, { open: () => done.push('open'), endAll: () => done.push('endAll'), quit: () => done.push('quit') });
  assert.deepEqual(items.map((item) => ('label' in item ? item.label : '—')), ['열기', '—', '모두 끝내기', '종료']);
  for (const item of items) if ('click' in item) item.click();
  assert.deepEqual(done, ['open', 'endAll', 'quit']);
  assert.deepEqual(trayItems(wordsFor('en-US'), { open() {}, endAll() {}, quit() {} }).map((item) => ('label' in item ? item.label : '—')), ['Open', '—', 'End everything', 'Quit']);
});

test('what the app says is Korean for a Korean system and English for any other', () => {
  assert.equal(wordsFor('ko').quitLeaves(2), '세션 2개는 계속 실행됩니다. 다시 열면 그대로 있습니다.');
  assert.equal(wordsFor('ko-KR').waiting(3), '3개 대기');
  assert.equal(wordsFor('en-US').quitLeaves(1), '1 session keeps running. It is there when AgentHouse is opened again.');
  assert.equal(wordsFor('ja').quitLeaves(2), '2 sessions keep running. They are there when AgentHouse is opened again.');
  assert.equal(wordsFor('en').endAllAsk(3), 'This ends 3 running sessions and quits AgentHouse.');
  // How many run is not always known: the question is asked without a number then.
  assert.equal(wordsFor('ko').endAllAsk(null), '실행 중인 세션이 있으면 모두 끝내고 AgentHouse를 종료합니다.');
  assert.equal(wordsFor('en').endAllAsk(null), 'This ends every session that is running and quits AgentHouse.');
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
