#!/usr/bin/env node
// Drives the built desktop app (Electron, through playwright-core) with the
// fake agent: the window logs in by itself, keys a browser keeps for itself
// reach the terminal, the pane follows the window's size, the window stays on
// its page and hands only web addresses to the system, a web server that is
// lost comes back, a second start opens nothing new, a closed window is hidden
// while the app stays in the tray, the page can call its window back, the
// taskbar is told who waits, quitting leaves the sessions running and tells so,
// opened again the session and the window's place are as they were, a web
// server that runs already is shown and left running, ending everything ends
// the sessions and their host, and a start that comes while that is under way
// has the app open again when it is done.
// Uses throwaway state and Claude config folders, so it never touches real
// sessions or ~/.claude. The window shows on the screen while it runs; what the
// app would ask the user or hand to the system is answered and caught here.
//   pnpm build && pnpm desktop:check
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(root, 'apps/desktop');
const serverMain = path.join(root, 'apps/server/dist/main.js');
// The electron package answers with the path of its exe, which it downloads the first time it is asked.
const exe = createRequire(path.join(desktop, 'package.json'))('electron');
const serverRequire = createRequire(path.join(root, 'apps/server/package.json'));
const WebSocket = serverRequire('ws');
const { Terminal } = serverRequire('@xterm/headless');

const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-desktop-'));
const home = path.join(scratch, 'home');
const work = path.join(scratch, 'work');
mkdirSync(work, { recursive: true });
const env = { ...process.env, AGENTHOUSE_HOME: home, CLAUDE_CONFIG_DIR: path.join(scratch, 'claude') };
delete env.ELECTRON_RUN_AS_NODE;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failures = 0;
const check = (ok, label, detail = '') => {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
  return ok;
};
const until = async (predicate, ms) => {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await predicate();
    if (value || Date.now() > deadline) return value;
    await sleep(200);
  }
};

/** The web server serving the state folder, as it noted itself for local tools. */
const record = () => {
  try {
    return JSON.parse(readFileSync(path.join(home, 'web.json'), 'utf8'));
  } catch {
    return null;
  }
};
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** The session host of the state folder, if one runs. */
const hostPid = () => {
  const file = readdirSync(home).find((name) => /^host-\d+\.json$/.test(name));
  const pid = file ? JSON.parse(readFileSync(path.join(home, file), 'utf8')).pid : null;
  return pid && alive(pid) ? pid : null;
};
const api = async (method, route, body) => {
  const { port, key } = record();
  const origin = `http://127.0.0.1:${port}`;
  const res = await fetch(origin + route, { method, headers: { authorization: `Bearer ${key}`, origin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const sessionNow = async (id) => (await api('GET', '/api/sessions')).json?.find((s) => s.id === id);

/** The session's terminal as the host has it: what it has printed, and a way to type into it. */
function terminal(id) {
  const { port, key } = record();
  const origin = `http://127.0.0.1:${port}`;
  const screen = new Terminal({ cols: 120, rows: 32, allowProposedApi: true, scrollback: 2000 });
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/session?id=${id}`, { headers: { authorization: `Bearer ${key}`, origin } });
  ws.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === 'snapshot') {
      screen.reset();
      screen.resize(message.cols, message.rows);
      screen.write(message.data);
    } else if (message.type === 'size') screen.resize(message.cols, message.rows);
    else if (message.type === 'output') screen.write(message.data);
  });
  ws.on('error', () => {});
  return {
    text: () =>
      new Promise((resolve) =>
        screen.write('', () => {
          const lines = [];
          for (let row = 0; row < screen.buffer.active.length; row += 1) lines.push(screen.buffer.active.getLine(row)?.translateToString(true) ?? '');
          resolve(lines.join('\n'));
        }),
      ),
    type: (data) => ws.send(JSON.stringify({ type: 'input', data })),
    close: () => ws.close(),
  };
}

const round = (box) => box && Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v * 100) / 100]));

// One run of the app at a time; `app` is null while none runs.
let app = null;
let page = null;
const errors = [];
// What the check provokes on purpose, and Chromium logs as errors: a file it asks the window to open,
// and, while the web server it ended is gone and its successor does not know the page yet (`outage`),
// whatever the page asks of either.
let outage = false;
const provoked = (text) => outage || /Not allowed to load local resource/.test(text);
const workspace = () => page.getByRole('heading', { name: 'AgentHouse' });
// Past the start screen: straight on when the environment is fine, else through 계속 (this machine may lack a CLI).
const enter = async () => {
  const proceed = page.getByRole('button', { name: '계속' });
  await workspace().or(proceed).first().waitFor({ timeout: 40_000 });
  if (await proceed.isVisible()) await proceed.click();
  await workspace().waitFor();
};
/** Starts the app and waits for its workspace. What it would ask the user is answered `yes`, and what it would open is caught. */
async function open() {
  // The page speaks the system's language, and the checks find things by their Korean names.
  app = await _electron.launch({ executablePath: exe, args: [desktop, '--allow-fake', '--lang=ko'], env });
  page = await app.firstWindow();
  page.on('console', (message) => message.type() === 'error' && !provoked(message.text()) && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  await app.evaluate(({ dialog, shell }) => {
    globalThis.asked = [];
    globalThis.handed = [];
    globalThis.yes = true;
    dialog.showMessageBox = async (...given) => {
      globalThis.asked.push(given.at(-1).message);
      // A question stays up for as long as the check holds it.
      await globalThis.held;
      return { response: globalThis.yes ? 0 : 1 };
    };
    shell.openExternal = async (url) => {
      globalThis.handed.push(url);
    };
  });
  await enter();
}
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((win) => ({ visible: win.isVisible(), title: win.getTitle(), bounds: win.getBounds() })));
const inWindow = (method, ...given) => app.evaluate(({ BrowserWindow }, call) => BrowserWindow.getAllWindows()[0][call.method](...call.given), { method, given });
/** An item of the tray's menu, clicked. */
const tray = (label) => app.evaluate((_electron, name) => globalThis.agenthouseCheck.menu.items.find((item) => item.label === name).click(), label);
/** Waits for the app that runs to have ended by itself. */
async function ended() {
  const running = app.process();
  const gone = await until(() => running.exitCode !== null, 20_000);
  if (gone) app = null;
  return Boolean(gone);
}
/** Another start of the exe while the app runs: its exit code, or a word when it does not end. */
const startAgain = (args) =>
  new Promise((resolve) => {
    const child = spawn(exe, args, { env, stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill();
      resolve('still running after 15 s');
    }, 15_000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
// The web server of an app that opened by itself, which this check did not start and so cannot ask to quit.
let reopened = null;
/** Ends that app as a process: the one that started the web server, and all it started. */
function endAppOf(webServer) {
  try {
    if (process.platform === 'win32') {
      const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
      // Asked without a module to load, as the server asks Windows (it may have been started from another PowerShell).
      const parent = execFileSync(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `([wmi]"Win32_Process.Handle='${webServer}'").ParentProcessId`], { encoding: 'utf8' }).trim();
      if (/^\d+$/.test(parent) && Number(parent) !== process.pid) execFileSync(path.join(system, 'taskkill.exe'), ['/PID', parent, '/T', '/F'], { stdio: 'ignore' });
    } else {
      const parent = Number(execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(webServer)], { encoding: 'utf8' }).trim());
      if (parent > 1 && parent !== process.pid) process.kill(parent, 'SIGKILL');
    }
  } catch {
    // gone already
  }
  reopened = null;
}

try {
  const started = Date.now();
  await open();
  check(await workspace().isVisible(), 'the window opens on the workspace, logged in by itself', `${Date.now() - started} ms`);
  check(!new URL(page.url()).searchParams.has('code'), 'the login code is spent and leaves the address');
  const first = record();
  check(Boolean(first) && alive(first.pid), 'the app runs a web server of its own', `port ${first?.port}`);
  check(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null), 'the window has no menu: no key is its own');
  const bridge = await page.evaluate(() => ({ show: typeof window.agenthouseDesktop?.show, more: Object.keys(window.agenthouseDesktop ?? {}).length, node: typeof window.process + typeof window.require }));
  check(bridge.show === 'function' && bridge.more === 1 && bridge.node === 'undefinedundefined', 'the page is given one thing by the app, and nothing of Node', JSON.stringify(bridge));

  // What the page says of the app it runs in: which Node runs its servers, and no command to run in a terminal.
  await page.getByRole('button', { name: '환경 점검' }).click();
  const node = page.getByText(/^Node \d+\.\d+\.\d+ · Electron \d+\.\d+\.\d+$/);
  await node.waitFor({ timeout: 20_000 });
  const named = (await node.textContent()) ?? '';
  check(named.includes(`Electron ${await app.evaluate(() => process.versions.electron)}`), "the environment check names the app's own Node", named);
  await page.keyboard.press('Escape');
  const refused = await (await fetch(`http://127.0.0.1:${first.port}/api/auth`)).json();
  check(refused.code === 'AUTH_REQUIRED' && !('command' in refused), 'a page that is not logged in is not told to run a command: the app logs its window in');

  const created = await api('POST', '/api/sessions', { vendor: 'fake', title: 'desktop-check', cwd: work, theme: 'dark' });
  if (!check(created.status === 201, 'a session starts', `HTTP ${created.status}`)) throw new Error('no session');
  const id = created.json.id;
  await page.getByRole('button', { name: 'desktop-check 열기' }).click();
  await page.locator('.xterm-screen').first().waitFor({ timeout: 10_000 });
  await until(async () => (await sessionNow(id))?.status.value === 'idle', 10_000);
  const term = terminal(id);

  // Keys a browser keeps for itself. The terminal has the keyboard; the fake agent echoes what it is sent.
  await page.locator('.xterm-screen').first().click();
  await page.evaluate(() => {
    window.__same = true;
  });
  const press = (keyCode, modifiers = []) =>
    app.evaluate(
      ({ BrowserWindow }, input) => {
        const { webContents } = BrowserWindow.getAllWindows()[0];
        webContents.sendInputEvent({ type: 'keyDown', keyCode: input.keyCode, modifiers: input.modifiers });
        webContents.sendInputEvent({ type: 'keyUp', keyCode: input.keyCode, modifiers: input.modifiers });
      },
      { keyCode, modifiers },
    );
  // What a Node program reads for each key in a terminal (F5 as libuv spells it).
  for (const [keyCode, modifiers, expected, label] of [
    ['W', ['control'], '\\u0017', 'Ctrl+W'],
    ['T', ['control'], '\\u0014', 'Ctrl+T'],
    ['N', ['control'], '\\u000e', 'Ctrl+N'],
    ['R', ['control'], '\\u0012', 'Ctrl+R'],
    ['F5', [], '\\u001b[[E', 'F5'],
  ]) {
    const times = async () => (await term.text()).split(`IN "${expected}"`).length - 1;
    const before = await times();
    await press(keyCode, modifiers);
    const reached = await until(async () => (await times()) > before, 3000);
    const still = (await windows()).length === 1 && (await page.evaluate(() => window.__same === true).catch(() => false));
    check(reached && still, `${label} reaches the terminal, and the window and its page stay`, reached ? '' : JSON.stringify((await term.text()).trim().split('\n').slice(-3).join(' / ')));
  }

  // The pane is as large as the window lets it be, and the PTY follows.
  const size = async () => {
    const s = await sessionNow(id);
    return `${s?.cols}×${s?.rows}`;
  };
  const boxes = async () => `window ${JSON.stringify(await page.evaluate(() => ({ w: innerWidth, h: innerHeight, scale: devicePixelRatio })))}, pane ${JSON.stringify(round(await page.getByRole('region', { name: 'desktop-check', exact: true }).boundingBox()))}, terminal ${JSON.stringify(round(await page.locator('.xterm-screen').first().boundingBox()))}, ${await size()}`;
  await inWindow('setSize', 1360, 900);
  await sleep(800);
  const wide = await size();
  console.log(`INFO  ${await boxes()}`);
  await inWindow('setSize', 1000, 700);
  const narrow = await until(async () => ((await size()) !== wide ? size() : null), 5000);
  check(Boolean(narrow) && Number(narrow.split('×')[0]) < Number(wide.split('×')[0]), 'a smaller window: the terminal has fewer columns', `${wide} → ${narrow}; ${await boxes()}`);

  // The window stays on its page; of what the page opens, only a web address goes to the system.
  const address = page.url();
  await page.evaluate(() => {
    window.open('https://example.com/docs?q=1', '_blank', 'noopener,noreferrer');
    window.open('file:///C:/Windows/System32/calc.exe', '_blank');
    window.open('ms-settings:privacy', '_blank');
    location.href = 'https://example.com/away';
  });
  await sleep(700);
  const handed = await app.evaluate(() => globalThis.handed);
  check(handed.length === 1 && handed[0] === 'https://example.com/docs?q=1', 'a link out of the page goes to the system, and only as a web address', JSON.stringify(handed));
  check(page.url() === address && (await windows()).length === 1, 'the window itself goes nowhere else', page.url());
  // Asked, not used: writing would replace what the user has copied.
  const permissions = await page.evaluate(async () => {
    const state = async (name) => (await navigator.permissions.query({ name }).catch(() => ({ state: 'refused' }))).state;
    return { notify: Notification.permission, copy: await state('clipboard-write'), camera: await state('camera'), place: await state('geolocation') };
  });
  check(
    permissions.notify === 'granted' && permissions.copy === 'granted' && permissions.camera !== 'granted' && permissions.place !== 'granted',
    'the page may announce and copy, and may not use the camera or ask where the machine is',
    JSON.stringify(permissions),
  );

  // The page counts who waits for the user in its title, which is what the taskbar and the tray are told from.
  await api('POST', `/api/sessions/${id}/compose`, { text: 'approval please' });
  const counted = await until(async () => ((await windows())[0].title.startsWith('(1) ') ? (await windows())[0].title : null), 10_000);
  check(Boolean(counted), 'a session that waits is counted in the window\'s title', counted || (await windows())[0].title);
  // The taskbar's button is given that number, and given it again when a window that was hidden is
  // shown: it comes back with a new button, which has none. (What the taskbar draws is not read here:
  // what the app gives its window is.)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const give = win.setOverlayIcon.bind(win);
    globalThis.marked = [];
    win.setOverlayIcon = (image, description) => {
      globalThis.marked.push(image ? description : null);
      give(image, description);
    };
  });
  await inWindow('hide');
  await sleep(500);
  await inWindow('show');
  await until(() => app.evaluate(() => globalThis.marked.length > 0), 3000);
  const marked = await app.evaluate(() => globalThis.marked);
  check(marked.length > 0 && marked.at(-1) === '1개 대기', "hidden and shown again, the window's taskbar button is given its number again", JSON.stringify(marked));
  term.type('y');
  check(Boolean(await until(async () => (await windows())[0].title === 'AgentHouse', 10_000)), 'and no longer once it was answered');

  // The web server is lost (it died, or someone stopped it): the app brings one up again, and the page is back by itself.
  outage = true;
  process.kill(first.pid);
  // Until the next one is up nothing tells the app how many sessions run: ending everything asks all the same.
  await until(() => !alive(first.pid), 5000);
  await app.evaluate(() => {
    globalThis.yes = false;
  });
  await tray('모두 끝내기');
  await until(() => app.evaluate(() => globalThis.asked.length > 0), 3000);
  const unsure = await app.evaluate(() => globalThis.asked.splice(0));
  check(unsure.length === 1 && !/\d/.test(unsure[0]) && app.process().exitCode === null, 'ending everything while no web server says how many sessions run asks first, without a number', JSON.stringify(unsure));
  await app.evaluate(() => {
    globalThis.yes = true;
  });
  const second = await until(() => {
    const now = record();
    return now && now.pid !== first.pid && alive(now.pid) ? now : null;
  }, 20_000);
  check(Boolean(second), 'a lost web server is started again', second ? `pid ${first.pid} → ${second.pid}, port ${second.port}` : 'no new server');
  await enter();
  await page.locator('.xterm-screen').first().waitFor({ timeout: 15_000 });
  outage = false;
  check((await sessionNow(id))?.state === 'running', 'the page is back, logged in again, and the session went on in its host');

  // Closed, the window is hidden and the app stays: the page goes on announcing, the web server handing work over.
  await inWindow('setBounds', { x: 60, y: 40, width: 1180, height: 760 });
  await sleep(900);
  await inWindow('close');
  await sleep(700);
  const hidden = await windows();
  check(hidden.length === 1 && hidden[0].visible === false && app.process().exitCode === null && alive(second.pid), 'closing the window hides it: the app and its web server go on');
  check(JSON.parse(readFileSync(path.join(home, 'desktop', 'tray.json'), 'utf8')).told === true, 'and the user was told once that it stays in the tray');
  check((await startAgain([desktop, '--lang=ko'])) === 0 && (await until(async () => (await windows())[0].visible, 5000)) && (await windows()).length === 1, 'a second start ends at once and brings the window back: one app per state folder');
  await inWindow('hide');
  check((await startAgain([desktop, path.join(root, 'apps/server/dist/relay.cjs'), 'hook', path.join(scratch, 'none.json')])) === 0 && (await sleep(500), !(await windows())[0].visible), 'a start that names a script brings nothing up');
  // What a click on a notification does in the page.
  await page.evaluate(() => window.agenthouseDesktop.show());
  check(Boolean(await until(async () => (await windows())[0].visible, 5000)), 'the page can call its hidden window back');

  // Quit, from the tray: the sessions go on, and the user is told so and may still say no.
  // The question stays up as it does before a user, and the tray's menu can be picked from meanwhile.
  await app.evaluate(() => {
    globalThis.yes = false;
    globalThis.held = new Promise((resolve) => {
      globalThis.answer = resolve;
    });
  });
  await tray('종료');
  await until(() => app.evaluate(() => globalThis.asked.length > 0), 5000);
  await tray('종료');
  await tray('모두 끝내기');
  await sleep(1500);
  const asked = await app.evaluate(() => globalThis.asked);
  check(asked.length > 0 && asked[0].includes('1') && app.process().exitCode === null, 'quitting while a session runs says that it keeps running, and waits for a yes', JSON.stringify(asked));
  check(asked.length === 1, 'while that question is up, picking from the tray again asks nothing more', `${asked.length} asked`);
  // No is the answer; only then is the next question one to say yes to.
  await app.evaluate(() => {
    globalThis.held = undefined;
    globalThis.answer();
  });
  await sleep(500);
  check(app.process().exitCode === null && (await sessionNow(id))?.state === 'running', 'a no leaves the app and the session as they were');
  await app.evaluate(() => {
    globalThis.yes = true;
  });
  term.close();
  await tray('종료');
  check(await ended(), 'quit: the app ends');
  check(Boolean(await until(() => !alive(second.pid), 10_000)), 'and its web server with it');
  check(Boolean(hostPid()), 'the session host lives on');

  await open();
  await page.locator('.xterm-screen').first().waitFor({ timeout: 15_000 });
  check((await sessionNow(id))?.state === 'running', 'opened again: the session is there, still running, in the pane it was in');
  const { bounds } = (await windows())[0];
  check(bounds.x === 60 && bounds.y === 40 && bounds.width === 1180 && bounds.height === 760, 'and the window is where it was left', JSON.stringify(bounds));
  const mine = record();
  await tray('종료');
  await ended();
  await until(() => !alive(mine.pid), 10_000);

  // A web server that runs already (`pnpm start` in a terminal): the app shows that one, and leaves it running when it quits.
  const other = spawn(process.execPath, [serverMain, '--json', '--allow-fake', '--port', '0', '--cwd', work], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const theirs = JSON.parse(await new Promise((resolve) => createInterface({ input: other.stdout }).once('line', resolve)));
    await open();
    check(new URL(page.url()).port === String(theirs.port) && record()?.pid === other.pid, 'with a web server running already, the window shows that one', `port ${theirs.port}`);
    check((await sessionNow(id))?.state === 'running', 'and the session is there too');
    await tray('종료');
    await ended();
    await sleep(1500);
    check(other.exitCode === null && (await api('GET', '/api/auth')).status === 200, 'quit, the app leaves that server to whoever started it');
  } finally {
    other.kill();
    await until(() => other.exitCode !== null, 5000);
  }

  // End everything, from the tray: the sessions and their host too, as `pnpm stop` does.
  await open();
  const host = hostPid();
  // A page whose process dies (a crash, no memory left) is blank, in a window with no key or menu to
  // read it again: the window reads it again by itself. Looked at from the app: the page as this check holds it is gone.
  const shown = () =>
    app
      .evaluate(({ BrowserWindow }) => {
        const { webContents } = BrowserWindow.getAllWindows()[0];
        return webContents.isCrashed() ? 'gone' : webContents.executeJavaScript("[...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].some((heading) => heading.textContent.trim() === 'AgentHouse') ? 'workspace' : 'other'");
      })
      .catch(() => 'not told');
  const before = await shown();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  const gone = await until(async () => (await shown()) !== 'workspace', 5000);
  const again = await until(async () => (await shown()) === 'workspace', 20_000);
  check(before === 'workspace' && Boolean(gone) && Boolean(again), 'a page whose process died is read again by the window, and is the workspace again', `before ${before}, then ${gone ? 'gone' : 'never gone'}, then ${await shown()}`);
  // One that dies again at once is not read at once (a page that dies as it loads would be read without end), and is not left blank either: it is read once some time has passed.
  const died = Date.now();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  const goneAgain = await until(async () => (await shown()) !== 'workspace', 5000);
  const readLater = await until(async () => (await shown()) === 'workspace', 25_000);
  check(Boolean(goneAgain) && Boolean(readLater), 'a page that dies again at once is read again too, after a while', `${goneAgain ? 'gone' : 'never gone'}, then ${await shown()} after ${Date.now() - died} ms`);
  await tray('모두 끝내기');
  // Ending the sessions takes a while, and the app is there for as long: its icon is not.
  const taken = await until(() => app.evaluate(() => globalThis.agenthouseCheck.tray.isDestroyed()).catch(() => false), 3000);
  check(taken === true, "end everything: the tray's icon goes first, while the sessions are ending");
  check(await ended(), 'end everything: the app ends');
  check(Boolean(host) && Boolean(await until(() => !alive(host), 10_000)) && !record(), 'and the session host, its sessions and the web server with it');

  // A start that comes while everything is ending finds the app still there, and ends having opened
  // nothing: the app opens again by itself once all has ended. Two sessions make the ending long enough.
  await open();
  for (const title of ['ending-1', 'ending-2']) await api('POST', '/api/sessions', { vendor: 'fake', title, cwd: work, theme: 'dark' });
  await until(async () => (await api('GET', '/api/sessions')).json?.filter((session) => session.state === 'running').length === 2, 10_000);
  const old = record();
  await tray('모두 끝내기');
  const lost = await startAgain([desktop, '--allow-fake', '--lang=ko']);
  await ended();
  const back = await until(() => {
    const now = record();
    return now && now.pid !== old.pid && alive(now.pid) ? now : null;
  }, 20_000);
  if (back) reopened = back.pid;
  check(lost === 0 && Boolean(back), 'a start that came while everything was ending is not lost: the app opens again once that is done', `that start ended with ${lost}; ${back ? `a web server on port ${back.port}` : 'no app came up'}`);
} catch (error) {
  check(false, 'the check ran to the end', String(error?.message ?? error).split('\n')[0]);
  const line = error?.stack?.split('\n').find((frame) => frame.includes('desktop-check.mjs'));
  if (line) console.log(`INFO  ${line.trim()}`);
} finally {
  // Read here, after everything: every run of the app above adds to them, the last ones as the first.
  // Also when the check stopped on the way: what a page logged until then may be why it stopped.
  check(errors.length === 0, 'no errors in the page, in any run of the app', errors.slice(0, 3).join(' | '));
  await app?.close().catch(() => {});
  if (reopened) endAppOf(reopened);
  try {
    execFileSync(process.execPath, [serverMain, '--stop'], { env, stdio: 'ignore' });
  } catch {
    // nothing left to stop
  }
  setTimeout(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }), 500);
  console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
  process.exitCode = failures ? 1 : 0;
}
