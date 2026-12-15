#!/usr/bin/env node
// Packs the desktop app for Windows into one folder that runs by itself, on a
// machine without Node.js: Electron's own program under the app's name, with
// what the app is made of beside it.
//   <out>/AgentHouse.exe                    Electron's exe, with the app's icon and name
//   <out>/resources/app/package.json        names the app's main script
//   <out>/resources/app/apps/desktop/...    the main process, its preload script, the icons
//   <out>/resources/app/apps/server/...     the web server, the session host, the relay, and the
//                                           packages they load when they run (node-pty among them)
//   <out>/resources/app/apps/web/dist       the page
// The parts lie as they do in the repository, so each finds the others where
// it looks for them there. Nothing is installed and nothing is signed: the
// folder is for this machine, and Windows will ask before running a copy of it
// that came from elsewhere.
//   pnpm build && pnpm desktop:pack [-- --out <folder>]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.platform !== 'win32') {
  console.error('desktop:pack makes the Windows app, on Windows');
  process.exit(2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(root, 'apps/desktop');
const server = path.join(root, 'apps/server');
const desktopRequire = createRequire(path.join(desktop, 'package.json'));
const serverRequire = createRequire(path.join(server, 'package.json'));
const NAME = 'AgentHouse';
const flag = process.argv.indexOf('--out');
if (flag !== -1 && !process.argv[flag + 1]) {
  console.error('--out needs a folder: the one the app is made in');
  process.exit(2);
}
// The app's own folder, which is made anew: not a folder the app is put into.
const out = flag === -1 ? path.join(desktop, 'out', `${NAME}-win32-${process.arch}`) : path.resolve(process.argv[flag + 1]);
// The first file this script puts into that folder, and the one it leaves there when it removes the
// rest. It says the folder is the script's to make anew, also when a run did not get to its end
// (stopped while what was there was removed, while Electron was copied, at a rename that failed).
const MARK = '.agenthouse-pack';
// So what is there goes, and only this is taken for the app's folder: none yet, an empty one, one this
// script made or began to make, or an app packed before there was a mark (its exe, and what names its main script).
const ours = existsSync(path.join(out, MARK)) || (existsSync(path.join(out, `${NAME}.exe`)) && existsSync(path.join(out, 'resources', 'app', 'package.json')));
if (existsSync(out) && !ours && !(statSync(out).isDirectory() && readdirSync(out).length === 0)) {
  console.error(`${out} holds something else, and making the app there would remove it.\n--out names the app's own folder: a new one, an empty one, or an app packed before.`);
  process.exit(2);
}
const { version } = JSON.parse(readFileSync(path.join(desktop, 'package.json'), 'utf8'));

// What the build made: without it there is nothing to pack.
const built = ['apps/desktop/dist/main.cjs', 'apps/desktop/dist/preload.cjs', 'apps/server/dist/main.js', 'apps/server/dist/host.js', 'apps/server/dist/relay.cjs', 'apps/web/dist/index.html'];
const missing = built.filter((file) => !existsSync(path.join(root, file)));
if (missing.length) {
  console.error(`not built: ${missing.join(', ')}\nrun pnpm build first`);
  process.exit(1);
}
// The page's build has each font once, as woff2 (apps/web/vite.config.ts). The font packages name a
// woff of each too, and a build that carried those again would be two thirds larger, unnoticed.
const twice = readdirSync(path.join(root, 'apps/web/dist/assets')).filter((name) => name.endsWith('.woff'));
if (twice.length) {
  console.error(`the page's build carries ${twice.length} .woff files beside its woff2: apps/web/vite.config.ts no longer takes them out of the font packages' CSS`);
  process.exit(1);
}

// Electron as its package has it (downloaded the first time the package is asked for its path).
const electronExe = desktopRequire('electron');
// The mark is there before anything goes, and stays: what was in the folder is removed around it.
// Removed whole, the folder would lose its mark first (the first of its names), and a removal that
// then stopped (a file in use, a terminal standing in one of its folders) would leave what the next
// run takes for someone else's. A file held for a moment is tried again.
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, MARK), 'Made by scripts/desktop-pack.mjs, which makes this folder anew each time it runs.\n');
for (const name of readdirSync(out)) {
  if (name !== MARK) rmSync(path.join(out, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
// Electron comes with what any app might load. Left out is what this one never does, a fifth of the folder:
//  - Chromium's own words (its menus, its error pages) in every language but the two the app speaks.
//    A language without its file is Chromium's to replace: by the system's, if that has one, else by en-US.
//  - The shader compiler of WebGPU (dxcompiler.dll). The page draws with WebGL, whose compiler is
//    d3dcompiler_47.dll; a page that asked for a WebGPU device would be refused one.
//  - The software Vulkan (vk_swiftshader, vulkan-1). Chromium on Windows does not draw with it by
//    itself: with the GPU off, WebGL comes from Windows' own software Direct3D.
const LOCALES = new Set(['en-US.pak', 'ko.pak']);
const LEFT_OUT = new Set(['dxcompiler.dll', 'vk_swiftshader.dll', 'vk_swiftshader_icd.json', 'vulkan-1.dll']);
cpSync(path.dirname(electronExe), out, {
  recursive: true,
  // By the names of the file and of its folder alone: deeper down Node gives the path in another form (see `pack` below).
  filter: (source) => (path.basename(path.dirname(source)) === 'locales' ? LOCALES.has(path.basename(source)) : !LEFT_OUT.has(path.basename(source))),
});
for (const name of LOCALES) if (!existsSync(path.join(out, 'locales', name))) throw new Error(`this Electron has no locales/${name}: Chromium would not start`);
// Electron's own sample app: with no app beside it, the exe would open that.
rmSync(path.join(out, 'resources', 'default_app.asar'), { force: true });
const exe = path.join(out, `${NAME}.exe`);
renameSync(path.join(out, path.basename(electronExe)), exe);

const app = path.join(out, 'resources', 'app');
const copy = (from) => cpSync(path.join(root, from), path.join(app, from), { recursive: true });
mkdirSync(app, { recursive: true });
writeFileSync(path.join(app, 'package.json'), `${JSON.stringify({ name: 'agenthouse', productName: NAME, version, license: 'MIT', main: 'apps/desktop/dist/main.cjs' }, null, 2)}\n`);
copy('LICENSE');
copy('apps/desktop/dist');
copy('apps/desktop/assets');
copy('apps/web/dist');
copy('apps/server/dist');
// The server's scripts are modules: the package they lie in has to say so, as the repository's does.
writeFileSync(path.join(app, 'apps/server/package.json'), `${JSON.stringify({ name: '@agenthouse/server', version, private: true, license: 'MIT', type: 'module' }, null, 2)}\n`);

// The packages the built server loads when it runs (its build leaves them outside its bundle), and
// theirs. pnpm keeps each as a link into its store: what the link leads to is copied. Left out is
// what only a build or another machine needs: sources, tests, debug files, other systems' programs.
const RUNTIME = ['node-pty', 'ws', '@xterm/headless', '@xterm/addon-serialize'];
const NOT_NEEDED = new Set(['src', 'deps', 'scripts', 'third_party', 'test', 'tests', 'typings', 'docs', '.github', 'node_modules', 'binding.gyp']);
const packed = new Map();
function pack(name, require) {
  const manifest = require.resolve(`${name}/package.json`);
  const from = realpathSync(path.dirname(manifest));
  const { version: has, license, dependencies = {} } = JSON.parse(readFileSync(manifest, 'utf8'));
  if (packed.has(name)) return;
  packed.set(name, `${has} (${license})`);
  cpSync(from, path.join(app, 'apps/server/node_modules', name), {
    recursive: true,
    dereference: true,
    filter: (source) => {
      // Node names what lies deeper in the long form Windows has for a path (`\\?\C:\...`).
      const inside = path.relative(from, source.replace(/^\\\\\?\\/, '')).split(path.sep);
      if (inside.some((part) => NOT_NEEDED.has(part))) return false;
      if (/\.(map|pdb|md|ts)$/i.test(source) && !/licen[cs]e/i.test(source)) return false;
      if (/\.test\.js$/i.test(source)) return false;
      // Programs built for other systems (node-pty's prebuilds/<system>-<cpu>).
      return !(inside[0] === 'prebuilds' && inside[1] && inside[1] !== `${process.platform}-${process.arch}`);
    },
  });
  for (const dependency of Object.keys(dependencies)) pack(dependency, createRequire(manifest));
}
for (const name of RUNTIME) pack(name, serverRequire);

// The exe's own icon and name, as Explorer, the taskbar and the task manager show them.
const PELibrary = await import(pathToFileURL(desktopRequire.resolve('pe-library')).href);
const ResEdit = await import(pathToFileURL(desktopRequire.resolve('resedit')).href);
const program = PELibrary.NtExecutable.from(readFileSync(exe), { ignoreCert: true });
const resources = PELibrary.NtExecutableResource.from(program);
const icons = ResEdit.Data.IconFile.from(readFileSync(path.join(desktop, 'assets', 'icon.ico'))).icons.map((item) => item.data);
for (const group of ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries)) ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number);
for (const info of ResEdit.Resource.VersionInfo.fromEntries(resources.entries)) {
  for (const language of info.getAllLanguagesForStringValues()) {
    info.setFileVersion(major, minor, patch, 0, language.lang);
    info.setProductVersion(major, minor, patch, 0, language.lang);
    info.setStringValues(language, { ProductName: NAME, FileDescription: NAME, InternalName: NAME, OriginalFilename: `${NAME}.exe`, CompanyName: 'AgentHouse contributors', LegalCopyright: 'Copyright (c) 2026 AgentHouse contributors. MIT License.' });
  }
  info.outputToResourceEntries(resources.entries);
}
resources.outputResource(program);
writeFileSync(exe, Buffer.from(program.generate()));

// Electron's fuses: switches in the exe itself, each a byte after a marker. The exe must go on
// running a script as Node does when told to (the servers and the relay are started so). It need
// not take Node's options from the environment, start Node's debugger because an argument says so
// (`--inspect`), or give pages loaded from files more than a web page has: the app does none of
// these. Chromium's own `--remote-debugging-port` is not among the fuses, and the exe still takes it.
const FUSE = { runAsNode: 0, nodeOptions: 2, nodeCliInspect: 3, fileProtocolPrivileges: 7 };
const OFF = [FUSE.nodeOptions, FUSE.nodeCliInspect, FUSE.fileProtocolPrivileges];
const binary = readFileSync(exe);
const marker = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
const at = binary.indexOf(marker);
if (at === -1 || binary.indexOf(marker, at + 1) !== -1) throw new Error('the fuse marker is not in the exe exactly once');
const wire = at + marker.length + 2;
const [schema, length] = [binary[at + marker.length], binary[at + marker.length + 1]];
if (schema !== 1 || length <= Math.max(...OFF)) throw new Error(`fuses of another kind than this script knows: schema ${schema}, ${length} of them`);
if (binary[wire + FUSE.runAsNode] !== 0x31) throw new Error('this Electron cannot run as node: the servers could not start');
for (const fuse of OFF) binary[wire + fuse] = 0x30;
writeFileSync(exe, binary);
const fuses = binary.subarray(wire, wire + length).toString('latin1');

// What was made runs: the packed exe, as node, loads the packed server and node-pty, and says so.
const home = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-pack-'));
let doctor;
try {
  const env = { ...process.env, AGENTHOUSE_HOME: home, ELECTRON_RUN_AS_NODE: '1' };
  let printed;
  try {
    printed = execFileSync(exe, [path.join(app, 'apps/server/dist/main.js'), 'doctor', '--json'], { env, encoding: 'utf8', timeout: 120_000 });
  } catch (error) {
    // Exit 1 is the doctor's own word for "cannot run here" (no CLI installed, say): its report is still what it printed.
    printed = String(error.stdout ?? '');
  }
  doctor = JSON.parse(printed).checks;
} finally {
  rmSync(home, { recursive: true, force: true });
}
const said = (label) => doctor.find((check) => check.label === label);
const size = (dir) => readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? size(path.join(dir, entry.name)) : statSync(path.join(dir, entry.name)).size), 0);
const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;
console.log(`${NAME} ${version} for ${process.platform}-${process.arch}: ${out}`);
console.log(`  ${mb(size(out))} in all, the app's own part ${mb(size(app))}`);
console.log(`  packages the server loads: ${[...packed].map(([name, has]) => `${name} ${has}`).join(', ')}`);
console.log(`  fuses ${fuses} (run as node on; Node's options, its debugger arguments and file pages' extras off)`);
console.log(`  as node: Node.js ${said('Node.js')?.detail}, node-pty ${said('node-pty')?.detail}`);
if (said('node-pty')?.level !== 'ok') {
  console.error('the packed server cannot load node-pty');
  process.exit(1);
}
