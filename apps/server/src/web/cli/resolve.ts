// Resolves the real executable behind an npm shim, so the PTY's child is the CLI
// itself rather than cmd.exe. That keeps its pid comparable with the one
// `claude agents --json` reports and avoids cmd.exe argument quoting.
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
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

/** Where a node for a script is looked for: on the PATH of `env`, for the runtime that asks (this process's own unless a test says otherwise). */
export interface Where {
  env?: NodeJS.ProcessEnv;
  runtime?: Runtime;
}

/**
 * The node that runs a script of the user's: a CLI npm or pnpm installed as
 * one. A node of the user's runs it itself. The desktop app's own Node cannot:
 * its exe is no terminal program (nothing it prints reaches a PTY), and what
 * makes it run as node would pass on to all the CLI starts. There it is what
 * the shim's own lines say: the node beside the shim (`beside`, its folder),
 * else the first on PATH; null without either.
 */
export function scriptNode(beside: string | null, { env = process.env, runtime = process }: Where = {}): string | null {
  if (!inElectron(runtime)) return runtime.execPath;
  const name = isWindows ? 'node.exe' : 'node';
  const own = beside ? path.join(beside, name) : null;
  if (own && isExecutableFile(own)) return own;
  // On Windows a program: a `node.cmd` of a version manager is for a shell to run.
  return findOnPath('node', env).find((file) => path.basename(file).toLowerCase() === name) ?? null;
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
 * Turns one PATH hit into something node-pty can spawn directly.
 * Windows npm shims (`foo.cmd`) end with a line such as
 *   "%dp0%\node_modules\pkg\bin\foo.exe"   %*
 * or, for packages whose bin is a script,
 *   "%_prog%"  "%dp0%\node_modules\pkg\bin\foo.js" %*
 * and pnpm's (global installs) with
 *   "%~dp0\node.exe"  "%~dp0\..\pkg\bin\foo.js" %*
 * A script is started with the node that runs scripts here (`scriptNode`); null where there is none.
 */
export function resolveShim(candidate: string, shimText?: string, where: Where = {}): Omit<ResolvedCommand, 'shim'> | null {
  if (!isWindows) return { file: candidate, args: [] };
  const ext = path.extname(candidate).toLowerCase();
  if (ext === '.exe') return { file: candidate, args: [] };
  // Extensionless and .ps1 shims are for other shells; the .cmd sibling covers them.
  if (ext !== '.cmd') return null;
  const target = shimTarget(candidate, shimText);
  if (!target) return null;
  if ('exe' in target) return { file: target.exe, args: [] };
  const node = scriptNode(path.dirname(candidate), where);
  return node ? { file: node, args: [target.script] } : null;
}

/** Whether a file is a shim whose script nothing here can run: so only on the desktop app's Node, on a machine without a node. */
export function needsNode(candidate: string, where: Where = {}): boolean {
  if (!isWindows || path.extname(candidate).toLowerCase() !== '.cmd') return false;
  try {
    const target = shimTarget(candidate);
    return target !== null && 'script' in target && scriptNode(path.dirname(candidate), where) === null;
  } catch {
    return false;
  }
}

/** What makes two installs one: the program and script they run. */
export const installKey = (install: Pick<ResolvedCommand, 'file' | 'args'>) => [install.file, ...install.args].join('\0').toLowerCase();

/** Distinct installs of `name` on the PATH of `env`; the first is the one the user's shell runs. */
export function resolveCli(name: string, env: NodeJS.ProcessEnv = process.env, runtime: Runtime = process): ResolvedCommand[] {
  const installs: ResolvedCommand[] = [];
  const seen = new Set<string>();
  for (const hit of findOnPath(name, env)) {
    const resolved = resolveShim(hit, undefined, { env, runtime });
    if (!resolved) continue;
    const key = installKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    installs.push({ shim: hit, ...resolved });
  }
  return installs;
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
