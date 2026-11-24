// AgentHouse as a desktop app: a window that shows the page of the web server,
// which this process starts on the app's own Node. The page, the web server, the
// session host and the relay are the ones `pnpm start` runs; the browser's tab
// is what the window replaces.
import { app, dialog, Menu, type BrowserWindow } from 'electron';
import { mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scriptRun } from './rules';
import { serve, ServeError, type Served } from './servers';
import { openWindow } from './window';
import { wordsFor } from './words';

// The state folder of the servers; the window's own files (its profile, where the page keeps its login) lie in it.
const stateDir = process.env.AGENTHOUSE_HOME || path.join(os.homedir(), '.agenthouse');
// This file is built to apps/desktop/dist; the web server's script is where its own build put it.
const serverMain = path.resolve(__dirname, '../../server/dist/main.js');
// New sessions start in the home folder unless the user picks one. --allow-fake is for the checks, as it is for the server.
const serverArgs = ['--cwd', os.homedir(), ...(process.argv.includes('--allow-fake') ? ['--allow-fake'] : [])];
// A server that is lost again this soon after it came up did not really come up.
const SOON_MS = 5000;
const TRIES = 3;

async function run(): Promise<void> {
  // Without a menu no key is the window's own: Ctrl+W, Ctrl+T, Ctrl+R and F5 reach the terminal.
  Menu.setApplicationMenu(null);
  let win: BrowserWindow | null = null;
  let served: Served | null = null;
  let quitting = false;

  app.on('second-instance', (_event, argv) => {
    if (scriptRun(argv) || !win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  // The web server ends with the app. The session host and its sessions live on, and the next start finds them.
  app.on('before-quit', (event) => {
    quitting = true;
    if (!served) return;
    event.preventDefault();
    const held = served;
    served = null;
    void held.release().finally(() => app.quit());
  });

  await app.whenReady();
  const said = wordsFor(app.getLocale());
  const giveUp = (error: unknown) => {
    dialog.showErrorBox(said.cannotStart, (error instanceof ServeError && error.said) || said.noServer(path.join(stateDir, 'logs', 'web.log')));
    app.quit();
  };

  /** Brings a web server up and the window to its page; again whenever that server is lost. */
  const connect = async (failed = 0): Promise<void> => {
    const again = (error: unknown) => {
      // What the server wrote before it ended is its answer: the same start would say the same.
      if (quitting) return;
      if ((error instanceof ServeError && error.said) || failed + 1 >= TRIES) return giveUp(error);
      setTimeout(() => void connect(failed + 1), 1000 * (failed + 1));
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

  win = openWindow({ placeFile: path.join(app.getPath('userData'), 'window.json'), origin: () => served?.origin ?? null });
  win.on('closed', () => {
    win = null;
  });
  await connect();
}

// The relay or a server, started without what makes the exe a node: not someone opening the app.
if (scriptRun(process.argv)) app.exit(0);
else {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  app.setPath('userData', path.join(stateDir, 'desktop'));
  // One app per state folder: a second start brings the first one's window to the front.
  if (app.requestSingleInstanceLock()) void run();
  else app.quit();
}
