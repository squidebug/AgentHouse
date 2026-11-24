// Which Node a check starts the built servers on: the one that runs the check
// itself, or with `--runtime electron` the one inside Electron, as the desktop
// app starts them. The page is opened in Chrome either way.
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * `file` runs a script of the servers' once `env` is added to its environment:
 * Electron's exe is a node only while told to be one.
 */
export function serverRuntime(argv = process.argv) {
  const at = argv.indexOf('--runtime');
  const name = at === -1 ? 'node' : argv[at + 1];
  if (name === 'node') return { name, file: process.execPath, env: {} };
  if (name !== 'electron') {
    console.error('--runtime takes node or electron');
    process.exit(2);
  }
  // The electron package answers with the path of its exe, which it downloads the first time it is asked.
  const file = createRequire(path.join(root, 'apps/desktop/package.json'))('electron');
  return { name, file, env: { ELECTRON_RUN_AS_NODE: '1' } };
}
