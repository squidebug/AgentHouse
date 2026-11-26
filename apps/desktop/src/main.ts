// AgentHouse as a desktop app: a window that shows the page of the web server,
// which this process starts on the app's own Node. The page, the web server, the
// session host and the relay are the ones `pnpm start` runs; the browser's tab
// is what the window replaces. Closed, the window is only hidden: the app stays
// in the tray, so that the page goes on announcing who waits and the web server
// goes on handing work over, as a browser's tab closed leaves `pnpm start` running.
import { app, dialog, ipcMain, Menu, nativeImage, Tray, type BrowserWindow } from 'electron';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultStateDir, webLogFile } from '../../server/src/shared/state';
import { badge, BADGE_SIZE } from './badge';
import { readKept, writeKept } from './kept';
import { sameOrigin, scriptRun, trayItems, waiting } from './rules';
import { running, serve, ServeError, stopAll, type Served } from './servers';
import { openWindow } from './window';
import { wordsFor } from './words';

// The state folder of the servers, where they look for it; the app's own files (its window's profile, what it keeps) lie in it.
const stateDir = defaultStateDir();
// This file is built to apps/desktop/dist; the web server's script is where its own build put it.
const serverMain = path.resolve(__dirname, '../../server/dist/main.js');
const icon = path.resolve(__dirname, '../assets/icon.ico');
// The tray's icon while a session waits for the user: the same, with a dot.
const iconWaiting = path.resolve(__dirname, '../assets/tray-waiting.ico');
// --allow-fake is for the checks, as it is for the server.
const checked = process.argv.includes('--allow-fake');
// New sessions start in the home folder unless the user picks one.
const serverArgs = ['--cwd', os.homedir(), ...(checked ? ['--allow-fake'] : [])];
// A server that is lost again this soon after it came up did not really come up.
const SOON_MS = 5000;
const TRIES = 3;

async function run(): Promise<void> {
  // Without a menu no key is the window's own: Ctrl+W, Ctrl+T, Ctrl+R and F5 reach the terminal.
  Menu.setApplicationMenu(null);
  let win: BrowserWindow | null = null;
  let served: Served | null = null;
  let quitting = false;

  const show = () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  // Another start of the exe finds this app and ends: the window comes forward. One that comes while
  // the app is ending would so have opened nothing: the app opens again once it has ended. (A start
  // that names a script is not among them: it ends before it looks for an app that runs, below.)
  let again = false;
  app.on('second-instance', () => {
    if (quitting) again = true;
    else show();
  });
  app.on('will-quit', () => {
    if (again) app.relaunch();
  });
  // The web server ends with the app. The session host and its sessions live on, and the next start finds them.
  // The window goes first, so that its page asks nothing more of a server that is ending; the app
  // itself leaves once the server has ended, and with it the record a next start would find.
  app.on('before-quit', (event) => {
    quitting = true;
    if (!served) return;
    event.preventDefault();
    const held = served;
    served = null;
    win?.close();
    void held.release().finally(() => app.quit());
  });
  // With its window gone the app is on its way out, and leaves when the above is done.
  app.on('window-all-closed', () => {});

  await app.whenReady();
  const said = wordsFor(app.getLocale());
  const userData = app.getPath('userData');
  const giveUp = (error: unknown) => {
    dialog.showErrorBox(said.cannotStart, (error instanceof ServeError && error.said) || said.noServer(webLogFile(stateDir)));
    app.quit();
  };

  /** Brings a web server up and the window to its page; again whenever that server is lost. */
  const connect = async (failed = 0): Promise<void> => {
    const again = (error: unknown) => {
      if (quitting) return;
      // Tried again whatever the server wrote before it ended: the next start may not say the same (one
      // sentence of its is a time limit, for a session host that the next start finds up). What the
      // last try said is what the user is told.
      if (failed + 1 >= TRIES) return giveUp(error);
      setTimeout(() => {
        // The app may have been told to end meanwhile: it starts nothing more then.
        if (!quitting) void connect(failed + 1);
      }, 1000 * (failed + 1));
    };
    let next: Served;
    try {
      next = await serve(serverMain, serverArgs);
    } catch (error) {
      return again(error);
    }
    if (quitting || !win) return void next.release();
    served = next;
    const since = Date.now();
    void next.lost.then(() => {
      if (served !== next) return;
      served = null;
      if (Date.now() - since < SOON_MS) again(new ServeError(null));
      else void connect();
    });
    // A page that does not load is a server that is gone: `lost` says so in a moment.
    win.loadURL(next.url).catch(() => {});
  };

  /** A question with one thing to say yes to. Over the window when it shows, on its own when it is hidden. */
  const confirmed = async (message: string, yes: string): Promise<boolean> => {
    const options = { type: 'question' as const, title: 'AgentHouse', message, buttons: [yes, said.cancel], defaultId: 0, cancelId: 1, noLink: true };
    const { response } = await (win?.isVisible() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    return response === 0;
  };
  // One question at a time: the tray's menu can be picked from again while a question is up.
  let asking = false;
  const once = (ending: () => Promise<void>) => async () => {
    if (asking || quitting) return;
    asking = true;
    await ending().finally(() => {
      asking = false;
    });
  };
  /** Ends the app; the sessions go on in their host, and the user is told so when some run. */
  const quit = once(async () => {
    const count = served ? await running(served) : null;
    if (count && !(await confirmed(said.quitLeaves(count), said.quit))) return;
    app.quit();
  });
  /**
   * Ends the sessions and their host too, as `pnpm stop` does, then the app. Asked first unless it is
   * known that none runs: with no web server to say (it is starting, or was lost) there may be some.
   */
  const endAll = once(async () => {
    const count = served ? await running(served) : null;
    if (count !== 0 && !(await confirmed(said.endAllAsk(count), said.endAll))) return;
    quitting = true;
    const held = served;
    served = null;
    // Ending the sessions takes a few seconds: the window and the tray go first, so that nothing is left to pick.
    tray.destroy();
    win?.close();
    await held?.release();
    await stopAll(serverMain);
    app.quit();
  });

  const tray = new Tray(icon);
  tray.setToolTip('AgentHouse');
  const menu = Menu.buildFromTemplate(trayItems(said, { open: show, endAll: () => void endAll(), quit: () => void quit() }));
  tray.setContextMenu(menu);
  tray.on('click', show);
  // The tray cannot be reached from outside the app; a check clicks its menu's items and looks at it through this.
  if (checked) Object.assign(globalThis, { agenthouseCheck: { menu, tray } });

  win = openWindow({ placeFile: path.join(userData, 'window.json'), icon, preload: path.join(__dirname, 'preload.cjs'), origin: () => served?.origin ?? null });
  const toldFile = path.join(userData, 'tray.json');
  win.on('close', (event) => {
    if (quitting) return;
    // Closed, it is hidden: the page stays, to announce, and so does the web server. Said once.
    event.preventDefault();
    win?.hide();
    if ((readKept(toldFile) as { told?: unknown } | undefined)?.told === true) return;
    tray.displayBalloon({ title: 'AgentHouse', content: said.stillHere, icon });
    writeKept(toldFile, { told: true });
  });
  win.on('closed', () => {
    win = null;
  });
  // The page counts who waits for the user in its title. The taskbar's button shows the number, and the
  // tray, which is all there is of the app while its window is hidden, a dot and the number in its tooltip.
  let count = 0;
  const mark = () => {
    win?.setOverlayIcon(count ? nativeImage.createFromBitmap(badge(count), { width: BADGE_SIZE, height: BADGE_SIZE, scaleFactor: 2 }) : null, count ? said.waiting(count) : '');
    if (tray.isDestroyed()) return;
    tray.setImage(count ? iconWaiting : icon);
    tray.setToolTip(count ? `AgentHouse · ${said.waiting(count)}` : 'AgentHouse');
  };
  win.on('page-title-updated', (_event, title) => {
    count = waiting(title);
    mark();
  });
  // A window that was hidden comes back with a new button on the taskbar, and Windows gives that one no
  // number: not the one it had, not one that came while it was hidden. It is given again as the window shows.
  win.on('show', mark);
  // A click on a notification: the page asks for its window (preload.ts). Only the window's own page is listened to.
  ipcMain.on('agenthouse:show', (event) => {
    if (win && event.sender === win.webContents && served && sameOrigin(event.senderFrame?.url ?? '', served.origin)) show();
  });
  await connect();
}

/**
 * The start failed. Nothing of the app can be counted on then: said in English, and the app ends.
 * Left to itself Electron writes such an error where no one reads it and stays, with no window.
 */
function failed(error: unknown): void {
  dialog.showErrorBox('AgentHouse', String((error as Error)?.stack ?? error));
  app.exit(1);
}

// The relay or a server, started without what makes the exe a node: not someone opening the app.
if (scriptRun(process.argv)) app.exit(0);
else {
  try {
    // The state folder may be one that cannot be made, or no place for the app's own files.
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    app.setPath('userData', path.join(stateDir, 'desktop'));
    // Windows names the sender of a notification by this, to the letter where no shortcut says otherwise.
    app.setAppUserModelId('AgentHouse');
    // One app per state folder: a second start brings the first one's window to the front.
    if (!app.requestSingleInstanceLock()) app.quit();
    else run().catch(failed);
  } catch (error) {
    failed(error);
  }
}
