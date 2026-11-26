// The window: the page of the web server and nothing else. It cannot leave
// that page, a link out of it goes to the system's browser, and the page may ask
// the system for two things only. A page that died is read again. Where the
// window was is kept for the next time.
import { BrowserWindow, nativeTheme, screen, shell } from 'electron';
import { readKept, writeKept } from './kept';
import { externalUrl, LEAST, placement, readAgainIn, sameOrigin } from './rules';

// What the page may ask the system for: to announce who waits, and to copy what is selected in a terminal.
const PERMITTED = new Set<string>(['notifications', 'clipboard-sanitized-write']);
// The page's own first colors (its index.html), so the window is not white before the page is there.
const BACKGROUND = { light: '#f3f3fa', dark: '#111318' };
const KEEP_AFTER_MS = 500;
const READ_AGAIN_AFTER_MS = 10_000;

export interface WindowOptions {
  /** Where the window's place is kept. */
  placeFile: string;
  icon: string;
  /** The script that gives the page its one way to ask something of the app (preload.ts). */
  preload: string;
  /** The origin of the server the window shows now; null while there is none. */
  origin(): string | null;
}

export function openWindow({ placeFile, icon, preload, origin }: WindowOptions): BrowserWindow {
  const { maximized, ...at } = placement(readKept(placeFile), screen.getAllDisplays().map((display) => display.workArea));
  const win = new BrowserWindow({
    ...at,
    minWidth: LEAST.width,
    minHeight: LEAST.height,
    show: false,
    title: 'AgentHouse',
    icon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? BACKGROUND.dark : BACKGROUND.light,
    // The page is a web page: it gets no Node, and runs in the sandbox every page of a browser runs in.
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false },
  });
  // On a scaled screen Windows rounds the size a window is made with (1180 wide came up as 1182, at
  // 150%) and not one it is given afterwards: given again, it is where and as large as it was left.
  if (at.x !== undefined && at.y !== undefined) win.setBounds({ x: at.x, y: at.y, width: at.width, height: at.height });
  else win.setSize(at.width, at.height);
  if (maximized) win.maximize();
  win.show();

  const ours = (url: string | undefined): boolean => {
    const own = origin();
    return Boolean(own && url && sameOrigin(url, own));
  };
  const contents = win.webContents;
  // A link the page opens in a new window (a link in an answer, one a CLI printed) goes to the system's browser.
  contents.setWindowOpenHandler(({ url }) => {
    const address = externalUrl(url);
    if (address) void shell.openExternal(address);
    return { action: 'deny' };
  });
  // The window itself goes nowhere but its server's pages.
  const stay = (event: { url: string; preventDefault(): void }) => {
    if (!ours(event.url)) event.preventDefault();
  };
  contents.on('will-navigate', stay);
  contents.on('will-redirect', stay);
  // A page whose process is gone (it crashed, or memory ran out) is blank, and the window has no key
  // or menu that reads it again: it is read again here. One that dies again soon after waits for its
  // turn (`readAgainIn`), so that a page that dies as it loads is not read without end; it is read
  // then all the same, or the window would stay blank.
  let readAt = 0;
  let toRead: NodeJS.Timeout | undefined;
  contents.on('render-process-gone', (_event, { reason }) => {
    if (reason === 'clean-exit' || win.isDestroyed() || toRead) return;
    toRead = setTimeout(() => {
      toRead = undefined;
      if (win.isDestroyed()) return;
      readAt = Date.now();
      contents.reload();
    }, readAgainIn(Date.now(), readAt, READ_AGAIN_AFTER_MS));
  });
  win.on('closed', () => clearTimeout(toRead));
  contents.session.setPermissionRequestHandler((_contents, permission, allow, details) => allow(PERMITTED.has(permission) && ours(details.requestingUrl)));
  contents.session.setPermissionCheckHandler((_contents, permission, requestingOrigin) => PERMITTED.has(permission) && ours(requestingOrigin));

  // Its size and place as it is when not filling the screen, kept once it has come to rest.
  let settling: NodeJS.Timeout | undefined;
  const keep = () => writeKept(placeFile, { ...win.getNormalBounds(), maximized: win.isMaximized() });
  const keepSoon = () => {
    clearTimeout(settling);
    settling = setTimeout(keep, KEEP_AFTER_MS);
  };
  win.on('resize', keepSoon);
  win.on('move', keepSoon);
  win.on('close', () => {
    clearTimeout(settling);
    keep();
  });
  return win;
}
