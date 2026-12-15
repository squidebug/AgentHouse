// Resolves the real executable behind an npm shim, so the PTY's child is the CLI
// itself rather than cmd.exe. That keeps its pid comparable with the one
// `claude agents --json` reports and avoids cmd.exe argument quoting.
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inElectron, type Runtime } from '../../shared/own-node';

const isWindows = process.platform === 'win32';

export interface ResolvedCommand {
  shim: string;
  file: string;
  args: string[];
}

function isExecutableFile(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (!isWindows) accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every match for `name` in PATH order, like `where`/`which -a`, but never the
 * current folder: cmd.exe, where.exe and Node's spawn all look there first on
 * Windows, so a repository AgentHouse is started in could otherwise supply its
 * own `claude.cmd`. Empty and relative PATH entries (the current folder in
 * disguise) are skipped too.
 */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = (env.PATH ?? '').split(path.delimiter).map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'));
  const extensions = isWindows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const hits: string[] = [];
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const ext of extensions) {
      const candidate = path.join(dir, name + ext.toLowerCase());
      if (!hits.includes(candidate) && isExecutableFile(candidate)) hits.push(candidate);
    }
  }
  return hits;
}

/** Where Codex's own installer puts it on Windows, a folder it adds to PATH for what starts afterwards only; null elsewhere. */
export const codexInstallerFolder = (env: NodeJS.ProcessEnv = process.env): string | null =>
  isWindows && env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin') : null;

/** npm's global folder on Windows, unless its prefix was changed; null elsewhere. */
export const npmGlobalFolder = (env: NodeJS.ProcessEnv = process.env): string | null => (isWindows && env.APPDATA ? path.join(env.APPDATA, 'npm') : null);

/**
 * Where a CLI lies when it is installed and PATH does not lead to it: the folder Claude Code's own
 * installer uses, which leaves PATH as it is; the one Codex's installer uses; and npm's global folder.
 */
export function installFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = os.homedir();
  const folders = [path.join(home, '.local', 'bin')];
  if (isWindows) folders.push(...[codexInstallerFolder(env), npmGlobalFolder(env)].filter((folder): folder is string => folder !== null));
  else folders.push(path.join(home, '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin');
  return folders;
}

/** The files of `name` in `folders` that the PATH of `env` does not lead to. */
export function outsidePath(name: string, folders: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const onPath = new Set(findOnPath(name, env).map((file) => path.dirname(file).toLowerCase()));
  return findOnPath(name, { ...env, PATH: folders.join(path.delimiter) }).filter((file) => !onPath.has(path.dirname(file).toLowerCase()));
}

/** Where a node for a script is looked for: on the PATH of `env`, for the runtime that asks (this process's own unless a test says otherwise). */
export interface Where {
  env?: NodeJS.ProcessEnv;
  runtime?: Runtime;
}

// A node as a program, by the name of its file.
const NODE = isWindows ? 'node.exe' : 'node';

/**
 * The first node on the PATH of `env` that is a program, which is what the bare
 * name `node` runs in every shell and what a terminal can start. On Windows a
 * version manager may put a `node.cmd` there instead: cmd and PowerShell run it
 * for `node`, Git Bash does not find it under that name. Null without one.
 */
export function nodeProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  return findOnPath('node', env).find((file) => path.basename(file).toLowerCase() === NODE) ?? null;
}

/**
 * The node that runs a script of the user's: a CLI npm or pnpm installed as
 * one. A node of the user's runs it itself. The desktop app's own Node cannot:
 * its exe is no terminal program (nothing it prints reaches a PTY), and what
 * makes it run as node would pass on to all the CLI starts. There it is what
 * the shim's own lines say: the node beside the shim (`beside`, its folder),
 * else the first program on PATH (`nodeProgram`); null without either.
 */
export function scriptNode(beside: string | null, { env = process.env, runtime = process }: Where = {}): string | null {
  if (!inElectron(runtime)) return runtime.execPath;
  const own = beside ? path.join(beside, NODE) : null;
  if (own && isExecutableFile(own)) return own;
  return nodeProgram(env);
}

/**
 * A script as a terminal starts it (one a shim leads to, the test double): on the node that runs
 * scripts here, with `beside` as `scriptNode` takes it; null where there is none.
 */
export function scriptCommand(script: string, beside: string | null = null, where: Where = {}): Omit<ResolvedCommand, 'shim'> | null {
  const node = scriptNode(beside, where);
  return node ? { file: node, args: [script] } : null;
}

/** What a Windows .cmd shim of npm or pnpm starts: a program of its package, or a script for node to run. */
function shimTarget(shim: string, shimText?: string): { exe: string } | { script: string } | null {
  const dir = path.dirname(shim);
  const text = shimText ?? readFileSync(shim, 'utf8');
  const targets = [...text.matchAll(/"%(?:dp0%|~dp0)\\([^"]+)"/g)].map((m) => path.join(dir, m[1] ?? ''));
  const exe = targets.find((t) => /\.exe$/i.test(t) && !/\\node\.exe$/i.test(t));
  if (exe && existsSync(exe)) return { exe };
  const script = targets.find((t) => /\.[cm]?js$/i.test(t));
  return script && existsSync(script) ? { script } : null;
}

/**
 * What one PATH hit, or a file the user chose, is to a terminal: something node-pty can spawn
 * directly, a script that no node here can run (`nodeless`), or nothing AgentHouse starts (null).
 * Windows npm shims (`foo.cmd`) end with a line such as
 *   "%dp0%\node_modules\pkg\bin\foo.exe"   %*
 * or, for packages whose bin is a script,
 *   "%_prog%"  "%dp0%\node_modules\pkg\bin\foo.js" %*
 * and pnpm's (global installs) with
 *   "%~dp0\node.exe"  "%~dp0\..\pkg\bin\foo.js" %*
 * A script is started with the node that runs scripts here (`scriptCommand`).
 */
function readShim(candidate: string, shimText?: string, where: Where = {}): Omit<ResolvedCommand, 'shim'> | 'nodeless' | null {
  if (!isWindows) return { file: candidate, args: [] };
  const ext = path.extname(candidate).toLowerCase();
  if (ext === '.exe') return { file: candidate, args: [] };
  // Extensionless and .ps1 shims are for other shells; the .cmd sibling covers them.
  if (ext !== '.cmd') return null;
  const target = shimTarget(candidate, shimText);
  if (!target) return null;
  if ('exe' in target) return { file: target.exe, args: [] };
  return scriptCommand(target.script, path.dirname(candidate), where) ?? 'nodeless';
}

/** A file, such as the one the user chose, as something node-pty can spawn directly; null when there is nothing to start (`needsNode` says whether for want of a node). */
export function resolveShim(candidate: string, shimText?: string, where: Where = {}): Omit<ResolvedCommand, 'shim'> | null {
  const read = readShim(candidate, shimText, where);
  return read === 'nodeless' ? null : read;
}

/** Whether a file is a shim whose script nothing here can run: so only on the desktop app's Node, on a machine without a node. */
export function needsNode(candidate: string, where: Where = {}): boolean {
  try {
    return readShim(candidate, undefined, where) === 'nodeless';
  } catch {
    return false;
  }
}

/** What makes two installs one: the program and script they run. */
export const installKey = (install: Pick<ResolvedCommand, 'file' | 'args'>) => [install.file, ...install.args].join('\0').toLowerCase();

/**
 * The installs of `name` on the PATH of `where`, each once; the first is the one the user's shell
 * runs. `nodeless`: PATH has it as a script, too, that no node here can run.
 */
export function resolveCli(name: string, where: Where = {}): { installs: ResolvedCommand[]; nodeless: boolean } {
  const installs: ResolvedCommand[] = [];
  const seen = new Set<string>();
  let nodeless = false;
  for (const hit of findOnPath(name, where.env)) {
    const read = readShim(hit, undefined, where);
    if (read === 'nodeless') nodeless = true;
    if (!read || read === 'nodeless') continue;
    const key = installKey(read);
    if (seen.has(key)) continue;
    seen.add(key);
    installs.push({ shim: hit, ...read });
  }
  return { installs, nodeless };
}

/**
 * A file the user chose to run as a CLI, as node-pty can start it; null if it
 * is not one: a full path to a program (on Windows a .exe, or an npm or pnpm
 * .cmd shim, which is resolved like those found on PATH).
 */
export function resolveChosen(file: string, where: Where = {}): ResolvedCommand | null {
  if (!path.isAbsolute(file) || !isExecutableFile(file)) return null;
  const resolved = resolveShim(file, undefined, where);
  return resolved ? { shim: file, ...resolved } : null;
}
