// What the desktop app decides without Electron at hand, so that it is tested
// on a node: what its server said, where its window may go and what it hands to
// the system to open, where the window comes up, how many sessions wait, what
// the tray offers, which starts of the exe are not a user opening the app, and
// what one that is asks of the app that runs already.
import type { Words } from './words';

/** What the web server prints first when started with `--json`: where it is, and an address that logs a page in. */
export interface Announced {
  url: string;
  origin: string;
  port: number;
  /** What a local tool presents to it. */
  key: string;
  /** It ran before this start, which started nothing. */
  already: boolean;
}

// A login code as the web server makes one: nothing but letters, digits, `-` and `_`.
const LOGIN_CODE = /^[A-Za-z0-9_-]{16,128}$/;

/** That line, taken only as what it should be: an address of this machine, on the port it names, with a login code. */
export function announced(line: string): Announced | null {
  let said: { url?: unknown; port?: unknown; key?: unknown; already?: unknown } | null;
  try {
    said = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof said?.url !== 'string' || typeof said.port !== 'number' || !Number.isInteger(said.port) || typeof said.key !== 'string' || !said.key) return null;
  let url: URL;
  try {
    url = new URL(said.url);
  } catch {
    return null;
  }
  const origin = `http://127.0.0.1:${said.port}`;
  if (url.origin !== origin || url.pathname !== '/' || !LOGIN_CODE.test(url.searchParams.get('code') ?? '')) return null;
  return { url: url.href, origin, port: said.port, key: said.key, already: said.already === true };
}

/** Whether an address is a page of the server the window shows. */
export function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/**
 * A link that leads out of the page, as it goes to the system's browser: a web
 * address and nothing else, since the system opens a program as readily as a page.
 */
export function externalUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a window comes up: its size, its place unless the system is to choose one, and whether it fills its screen. */
export interface Placement {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

const USUAL = { width: 1360, height: 900 };
/** Narrower or lower, the page has no room for a pane. */
export const LEAST = { width: 640, height: 480 };
// How much of the title bar has to be on a screen for the window to be within reach of the pointer.
const GRIP = { width: 80, height: 24 };

const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * Where the window comes up, from what was kept when it was last closed
 * (`saved`, whatever the file holds) and the screens there are now (their work
 * areas). Its place is kept only if a screen still shows its title bar: a
 * screen may be gone since.
 */
export function placement(saved: unknown, screens: readonly Bounds[]): Placement {
  const kept = (saved ?? {}) as { x?: unknown; y?: unknown; width?: unknown; height?: unknown; maximized?: unknown };
  if (!number(kept.width) || !number(kept.height)) return { ...USUAL };
  const size = { width: Math.max(LEAST.width, Math.round(kept.width)), height: Math.max(LEAST.height, Math.round(kept.height)), ...(kept.maximized === true ? { maximized: true } : {}) };
  const { x, y } = kept;
  if (!number(x) || !number(y)) return size;
  const within = screens.some((screen) => {
    const shown = Math.min(x + size.width, screen.x + screen.width) - Math.max(x, screen.x);
    // A window that filled its screen is kept a few pixels above it.
    return shown >= GRIP.width && y >= screen.y - 8 && y + GRIP.height <= screen.y + screen.height;
  });
  return within ? { x: Math.round(x), y: Math.round(y), ...size } : size;
}

/** How many sessions wait for the user, as the page says it at the head of its title: `(2) AgentHouse`. */
export function waiting(title: string): number {
  const said = /^\((\d{1,4})\) /.exec(title);
  return said ? Number(said[1]) : 0;
}

/** What the tray's menu does, each by the one who can do it. */
export interface TrayActions {
  open(): void;
  /** Ends the sessions and the session host too, then the app. */
  endAll(): void;
  /** Ends the app; the sessions go on. */
  quit(): void;
}

/** The tray's menu, as Electron takes it. */
export function trayItems(said: Pick<Words, 'open' | 'endAll' | 'quit'>, actions: TrayActions): Array<{ label: string; click(): void } | { type: 'separator' }> {
  return [{ label: said.open, click: actions.open }, { type: 'separator' }, { label: said.endAll, click: actions.endAll }, { label: said.quit, click: actions.quit }];
}

/**
 * A start of the app's exe that names a script: the relay or a server, when
 * its environment lost what makes the exe a node. It is no one opening the app,
 * so no window is opened or brought to the front for it. (The app itself is
 * started without arguments, or from the repository with its folder.)
 */
export function scriptRun(argv: readonly string[]): boolean {
  return argv.slice(1).some((arg) => /\.[cm]?js$/i.test(arg));
}

/**
 * What another start of the exe asks of the app that runs: its window, when a
 * user opened the app again. While the app is ending (`ending`), that start
 * found it still there and so opened nothing: the app is to open again once
 * it has ended. A start that names a script asks nothing.
 */
export function secondStart(argv: readonly string[], ending: boolean): 'window' | 'again' | 'nothing' {
  if (scriptRun(argv)) return 'nothing';
  return ending ? 'again' : 'window';
}
