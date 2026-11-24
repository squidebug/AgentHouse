#!/usr/bin/env node
// Drives the built desktop app (Electron, through playwright-core) with the
// fake agent: the window logs in by itself, keys a browser keeps for itself
// reach the terminal, the pane follows the window's size, the window stays on
// its page and hands only web addresses to the system, a web server that is
// lost comes back, a second start opens nothing, after the app is closed and
// opened again the session and the window's place are as they were, and a web
// server that runs already is shown and left running.
// Uses throwaway state and Claude config folders, so it never touches real
// sessions or ~/.claude. The window shows on the screen while it runs.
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

// The page speaks the system's language, and the checks find things by their Korean names.
const launch = () => _electron.launch({ executablePath: exe, args: [desktop, '--allow-fake', '--lang=ko'], env });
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
const api = async (method, route, body) => {
  const { port, key } = record();
  const origin = `http://127.0.0.1:${port}`;
  const res = await fetch(origin + route, { method, headers: { authorization: `Bearer ${key}`, origin, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, json: await res.json().catch(() => null) };
};
const sessionNow = async (id) => (await api('GET', '/api/sessions')).json?.find((s) => s.id === id);

/** What the session's terminal has printed, as the host has it. */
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
    close: () => ws.close(),
  };
}

const theWindow = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const round = (box) => box && Object.fromEntries(Object.entries(box).map(([k, v]) => [k, Math.round(v * 100) / 100]));

let app = null;
try {
  const started = Date.now();
  app = await launch();
  let page = await app.firstWindow();
  const errors = [];
  // What the check provokes on purpose, and Chromium logs as errors: a file it asks the window to open,
  // and, while the web server it ended is gone and its successor does not know the page yet (`outage`),
  // whatever the page asks of either.
  let outage = false;
  const provoked = (text) => outage || /Not allowed to load local resource/.test(text);
  page.on('console', (message) => message.type() === 'error' && !provoked(message.text()) && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));
  const workspace = () => page.getByRole('heading', { name: 'AgentHouse' });
  // Past the start screen: straight on when the environment is fine, else through 계속 (this machine may lack a CLI).
  const enter = async () => {
    const proceed = page.getByRole('button', { name: '계속' });
    await workspace().or(proceed).first().waitFor({ timeout: 40_000 });
    if (await proceed.isVisible()) await proceed.click();
    await workspace().waitFor();
  };
  await enter();
  check(true, 'the window opens on the workspace, logged in by itself', `${Date.now() - started} ms`);
  check(!new URL(page.url()).searchParams.has('code'), 'the login code is spent and leaves the address');
  const first = record();
  check(Boolean(first) && alive(first.pid), 'the app runs a web server of its own', `port ${first?.port}`);
  const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null);
  check(menu, 'the window has no menu: no key is its own');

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
    const still = (await theWindow(app)) === 1 && (await page.evaluate(() => window.__same === true).catch(() => false));
    check(reached && still, `${label} reaches the terminal, and the window and its page stay`, reached ? '' : JSON.stringify((await term.text()).trim().split('\n').slice(-3).join(' / ')));
  }

  // The pane is as large as the window lets it be, and the PTY follows.
  const size = async () => {
    const s = await sessionNow(id);
    return `${s?.cols}×${s?.rows}`;
  };
  const boxes = async () => `window ${JSON.stringify(await page.evaluate(() => ({ w: innerWidth, h: innerHeight, scale: devicePixelRatio })))}, pane ${JSON.stringify(round(await page.getByRole('region', { name: 'desktop-check', exact: true }).boundingBox()))}, terminal ${JSON.stringify(round(await page.locator('.xterm-screen').first().boundingBox()))}, ${await size()}`;
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, to) => BrowserWindow.getAllWindows()[0].setSize(to.width, to.height), { width, height });
  await resize(1360, 900);
  await sleep(800);
  const wide = await size();
  console.log(`INFO  ${await boxes()}`);
  await resize(1000, 700);
  const narrow = await until(async () => ((await size()) !== wide ? size() : null), 5000);
  check(Boolean(narrow) && Number(narrow.split('×')[0]) < Number(wide.split('×')[0]), 'a smaller window: the terminal has fewer columns', `${wide} → ${narrow}; ${await boxes()}`);

  // The window stays on its page; of what the page opens, only a web address goes to the system.
  await app.evaluate(({ shell }) => {
    globalThis.handed = [];
    shell.openExternal = async (url) => {
      globalThis.handed.push(url);
    };
  });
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
  check(page.url() === address && (await theWindow(app)) === 1, 'the window itself goes nowhere else', page.url());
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

  // A second start opens nothing; neither does a start that names a script (the relay without its variable).
  for (const [args, label] of [
    [[desktop, '--lang=ko'], 'a second start ends at once: one app per state folder'],
    [[desktop, path.join(root, 'apps/server/dist/relay.cjs'), 'hook', path.join(scratch, 'none.json')], 'a start that names a script opens nothing'],
  ]) {
    const code = await new Promise((resolve) => {
      const child = spawn(exe, args, { env, stdio: 'ignore' });
      const timer = setTimeout(() => {
        child.kill();
        resolve('still running after 15 s');
      }, 15_000);
      child.on('exit', (exit) => {
        clearTimeout(timer);
        resolve(exit);
      });
    });
    check(code === 0 && (await theWindow(app)) === 1, label, `exit ${code}`);
  }

  // The web server is lost (it died, or someone stopped it): the app brings one up again, and the page is back by itself.
  outage = true;
  process.kill(first.pid);
  const second = await until(() => {
    const now = record();
    return now && now.pid !== first.pid && alive(now.pid) ? now : null;
  }, 20_000);
  check(Boolean(second), 'a lost web server is started again', second ? `pid ${first.pid} → ${second.pid}, port ${second.port}` : 'no new server');
  await enter();
  await page.locator('.xterm-screen').first().waitFor({ timeout: 15_000 });
  outage = false;
  check((await sessionNow(id))?.state === 'running', 'the page is back, logged in again, and the session went on in its host');

  // Closed and opened again: the web server ends with the app, the session lives on, and the window comes up where it was.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 60, y: 40, width: 1180, height: 760 }));
  await sleep(900);
  term.close();
  const ended = app.process();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  const gone = await until(() => ended.exitCode !== null, 15_000);
  app = null;
  check(gone, 'closing the window ends the app');
  check(Boolean(second) && (await until(() => !alive(second.pid), 10_000)), 'and its web server with it');
  const hostFile = readdirSync(home).find((name) => /^host-\d+\.json$/.test(name));
  check(Boolean(hostFile) && alive(JSON.parse(readFileSync(path.join(home, hostFile), 'utf8')).pid), 'the session host lives on');

  app = await launch();
  page = await app.firstWindow();
  await enter();
  await page.locator('.xterm-screen').first().waitFor({ timeout: 15_000 });
  const again = await sessionNow(id);
  check(again?.state === 'running', 'opened again: the session is there, still running, in the pane it was in');
  const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  check(bounds.x === 60 && bounds.y === 40 && bounds.width === 1180 && bounds.height === 760, 'and the window is where it was left', JSON.stringify(bounds));
  check(errors.length === 0, 'no errors in the page', errors.slice(0, 3).join(' | '));

  // A web server that runs already (`pnpm start` in a terminal): the app shows that one, and leaves it running when it closes.
  const mine = record();
  const closing = app.process();
  await app.close();
  app = null;
  await until(() => closing.exitCode !== null && !alive(mine.pid), 15_000);
  const other = spawn(process.execPath, [serverMain, '--json', '--allow-fake', '--port', '0', '--cwd', work], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const theirs = JSON.parse(await new Promise((resolve) => createInterface({ input: other.stdout }).once('line', resolve)));
    app = await launch();
    page = await app.firstWindow();
    await enter();
    check(new URL(page.url()).port === String(theirs.port) && record()?.pid === other.pid, 'with a web server running already, the window shows that one', `port ${theirs.port}`);
    check((await sessionNow(id))?.state === 'running', 'and the session is there too');
    const leaving = app.process();
    await app.close();
    app = null;
    await until(() => leaving.exitCode !== null, 15_000);
    await sleep(1500);
    check(other.exitCode === null && (await api('GET', '/api/auth')).status === 200, 'closed, the app leaves that server to whoever started it');
  } finally {
    other.kill();
  }
} catch (error) {
  check(false, 'the check ran to the end', String(error?.message ?? error).split('\n')[0]);
  const line = error?.stack?.split('\n').find((frame) => frame.includes('desktop-check.mjs'));
  if (line) console.log(`INFO  ${line.trim()}`);
} finally {
  await app?.close().catch(() => {});
  try {
    execFileSync(process.execPath, [serverMain, '--stop'], { env, stdio: 'ignore' });
  } catch {
    // nothing left to stop
  }
  setTimeout(() => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }), 500);
  console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
  process.exitCode = failures ? 1 : 0;
}
