// Which servers a check starts, and on which Node: the repository's build on
// the node that runs the check itself; with `--runtime electron` the same build
// on the Node inside Electron, as the desktop app starts it; with
// `--packed <folder>` the servers of a packed desktop app (`pnpm desktop:pack`)
// on that app's own exe. The page is opened in Chrome either way.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * `file` runs `main`, the web server's script, once `env` is added to its
 * environment: Electron's exe is a node only while told to be one.
 */
export function serverRuntime() {
  const { argv } = process;
  const main = path.join(root, 'apps/server/dist/main.js');
  const packed = argv.indexOf('--packed');
  if (packed !== -1) {
    const folder = path.resolve(argv[packed + 1] ?? '');
    const file = path.join(folder, 'AgentHouse.exe');
    if (!existsSync(file)) {
      console.error(`--packed takes the folder pnpm desktop:pack made: no AgentHouse.exe in ${folder}`);
      process.exit(2);
    }
    return { name: 'the packed app', file, main: path.join(folder, 'resources/app/apps/server/dist/main.js'), env: { ELECTRON_RUN_AS_NODE: '1' } };
  }
  const at = argv.indexOf('--runtime');
  const name = at === -1 ? 'node' : argv[at + 1];
  if (name === 'node') return { name, file: process.execPath, main, env: {} };
  if (name !== 'electron') {
    console.error('--runtime takes node or electron');
    process.exit(2);
  }
  // The electron package answers with the path of its exe, which it downloads the first time it is asked.
  const file = createRequire(path.join(root, 'apps/desktop/package.json'))('electron');
  return { name, file, main, env: { ELECTRON_RUN_AS_NODE: '1' } };
}
