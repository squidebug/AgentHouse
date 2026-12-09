import path from 'node:path';
import { RUN_AS_NODE } from './own-node';

// Markers an agent CLI sets for the processes it runs. When AgentHouse itself is
// started from inside a Claude Code or Codex session, they would make every
// session it launches think it is that session's child (Claude then stops saving
// its transcript), and the messaging token is that session's secret. User
// configuration such as CLAUDE_CONFIG_DIR or CLAUDE_CODE_EFFORT_LEVEL is kept.
const INHERITED_SESSION_VARS = [
  'AGENTHOUSE_TOKEN',
  'AGENTHOUSE_WEB_TOKEN',
  'AI_AGENT',
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_SSE_PORT',
  'CODEX_SANDBOX',
  'CODEX_SANDBOX_NETWORK_DISABLED',
];

// Windows takes a variable's name in any case, and a process started from another shell may have it in another.
const sameCase = process.platform === 'win32' ? (name: string) => name.toUpperCase() : (name: string) => name;

/** A copy of an environment without the variables named. */
export function envWithout(source: NodeJS.ProcessEnv, names: readonly string[]): Record<string, string> {
  const dropped = new Set(names.map(sameCase));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) if (value !== undefined && !dropped.has(sameCase(key))) env[key] = value;
  return env;
}

// What a package manager adds for a script it runs (`pnpm start`, `npm run …`), by the names it writes
// them under: facts about that script and its package, its own settings as it worked them out for
// this repository, and at the front of PATH the folders of this repository's tools. A program of the
// user's started from AgentHouse is not that script: a session in another project would take this
// repository's registry for its own, and a tool in it would take the package manager that started
// AgentHouse for the one it is run by. A setting the user gave in capitals (NPM_CONFIG_REGISTRY, the
// usual way) is not among them, and stays: where a name is the same in any case, the one in capitals
// is the one that reaches a program.
const RUNNER_MARKS = ['npm_lifecycle_event', 'npm_command', 'npm_execpath'];
const RUNNER_NAMES = new Set([...RUNNER_MARKS, 'npm_node_execpath', 'INIT_CWD', 'PNPM_SCRIPT_SRC_DIR', 'PNPM_PACKAGE_NAME']);
const RUNNER_FAMILIES = ['npm_config_', 'npm_package_', 'npm_lifecycle_', 'pnpm_config_'];
const anyCase = process.platform === 'win32' ? 'i' : '';
const TOOLS_FOLDER = new RegExp(/(^|[\\/])node_modules[\\/]\.bin[\\/]?$/, anyCase);
const GYP_FOLDER = new RegExp(/(^|[\\/])node-gyp-bin[\\/]?$/, anyCase);

/** Whether a folder is that other one or lies in it. */
function within(folder: string, other: string): boolean {
  const [inner, outer] = [path.resolve(folder), path.resolve(other)].map(sameCase) as [string, string];
  return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);
}

/**
 * A PATH without what a script runner put at its front: the tools of the package whose script it ran
 * and of the folders that package lies in (`node_modules/.bin`, also as a relative folder), and its
 * own stand-in for node-gyp. It stops at the first folder that is neither: from there on it is the
 * user's, a tools folder of their own included.
 */
function withoutRunnerFolders(value: string, packageFolders: string[]): string {
  const entries = value.split(path.delimiter);
  let kept = 0;
  for (; kept < entries.length; kept += 1) {
    const entry = entries[kept]!;
    if (GYP_FOLDER.test(entry)) continue;
    if (!TOOLS_FOLDER.test(entry)) break;
    const owner = path.resolve(entry, '..', '..');
    if (path.isAbsolute(entry) && !packageFolders.some((folder) => within(folder, owner))) break;
  }
  return entries.slice(kept).join(path.delimiter);
}

/** An environment without what a package manager added for the script it ran; the same one when none did. */
export function withoutScriptRunner(env: Record<string, string>): Record<string, string> {
  if (!RUNNER_MARKS.some((name) => env[name] !== undefined)) return env;
  const packageFolders = [env.npm_package_json ? path.dirname(env.npm_package_json) : '', env.PNPM_SCRIPT_SRC_DIR ?? '', env.INIT_CWD ?? ''].filter((folder) => path.isAbsolute(folder));
  const node = env.npm_node_execpath;
  const cleaned: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (RUNNER_NAMES.has(name) || RUNNER_FAMILIES.some((family) => name.startsWith(family))) continue;
    // The node it ran the script with, under the name a runner gives it: a NODE of the user's own says something else.
    if (name === 'NODE' && node !== undefined && sameCase(value) === sameCase(node)) continue;
    cleaned[name] = sameCase(name) === sameCase('PATH') ? withoutRunnerFolders(value, packageFolders) : value;
  }
  return cleaned;
}

/**
 * The environment a program of the user's starts with (a session's CLI, a CLI that is asked
 * something, git): the web server's own, minus session markers, AgentHouse secrets, what makes the
 * desktop app's exe run as node (the server's own environment has it there), and what a package
 * manager added when the server was started by one of its scripts.
 */
export function childEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = withoutScriptRunner(envWithout(source, [...INHERITED_SESSION_VARS, RUN_AS_NODE]));
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  return env;
}
