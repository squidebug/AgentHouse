import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  CLAUDE_EFFORTS,
  CLAUDE_PERMISSION_MODES,
  CODEX_EFFORTS,
  type CliInstall,
  type LaunchOptions,
} from '@agenthouse/protocol';
import { relayPath } from '../../relay/path';
import { SESSION_ID } from '../../claude/sessions';
import { STATUS_EVENTS } from '../../claude/status';
import { gitBashPath, httpHookBlocker, userStatusLine } from '../../claude/settings';
import { HTTP_HOOKS_SINCE } from '../../claude/versions';
import { isThreadId } from '../../codex/rollout';
import { codexPermissionArgs, codexPermissionModes } from '../../codex/permissions';
import { NO_DAEMON_SINCE, TITLE_THREAD_ID_SINCE } from '../../codex/versions';
import { ownNode, type Runtime } from '../../shared/own-node';
import { versionAtLeast } from '../../shared/version';
import { Told, words, type Words } from '../words';
import { nodeProgram } from './resolve';

export class LaunchError extends Told {
  constructor(
    message: Words | string,
    readonly code: string,
    readonly status = 400,
    readonly command?: string,
  ) {
    super(message);
  }
}

export interface LaunchSpec {
  file: string;
  args: string[];
  title: string;
  vendorSessionId: string | null;
  /** Temporary files the CLI reads while it runs; whoever runs it removes them when it ends. */
  tempPaths: string[];
}

// Aliases (opus), full ids (claude-opus-5-5, gpt-6.1-sol) and variants like [1m].
const MODEL_NAME = /^[A-Za-z0-9][\w.:\-[\]]{0,79}$/;

// What a CLI calls it is its name in either language.
const EFFORT = words('effort', 'effort');

// A level as a Codex names one. It goes between quotes into an argument, so it is letters whoever listed it.
const EFFORT_LEVEL = /^[a-z]{1,20}$/;

function pick<T extends string>(value: string | undefined, allowed: readonly T[], label: Words): T | undefined {
  if (!value) return undefined;
  if (!(allowed as readonly string[]).includes(value)) throw new LaunchError(words(`${label.ko} 값이 올바르지 않습니다: ${value}`, `Not a valid ${label.en}: ${value}`), 'INVALID_OPTION');
  return value as T;
}

function model(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!MODEL_NAME.test(value)) throw new LaunchError(words(`모델 이름이 올바르지 않습니다: ${value}`, `Not a valid model name: ${value}`), 'INVALID_OPTION');
  return value;
}

/** Where the relay delivers a session's hook events and status line: the session host. */
export interface ObserveTarget {
  port: number;
  token: string;
  /** Also take over the sub-agent status line (its tasks carry each sub-agent's model and tokens). */
  subagents?: boolean;
  /** Also name the shell a hook's command is written for, when it is written for one (`shell`, a key the CLI must know). */
  shells?: boolean;
  /** The CLI posts its hook events to the session host itself (hooks of type "http"), all but those it sends no such way. */
  http?: boolean;
}

// The events the status reads, plus the sub-agent events for the agent tree. Events nobody reads
// are left out: each costs something. As a command an event starts a shell and the relay (async, so
// Claude never waits for AgentHouse). Posted by Claude itself it starts nothing, and Claude waits
// for the session host's answer, which is given before the host looks at the event.
export const HOOK_EVENTS: readonly string[] = [...STATUS_EVENTS, 'SubagentStart', 'SubagentStop'];
// Claude posts no event of these itself (2.1.337: such a hook is passed over without a word): the relay stays their way.
const RELAYED_ALWAYS: ReadonlySet<string> = new Set(['SessionStart']);
// How long Claude waits for the answer to an event it posts, in seconds, before it goes on without one.
// The host answers in a few milliseconds; a host that cannot is one whose sessions show nothing either.
const POSTED_TIMEOUT_S = 5;

/**
 * Why a session of this Claude is given commands for its hook events, and is not to post them itself;
 * null when it is to post them. `version`: a Claude from before it was checked, or one that says no
 * version. `lost`: a session of this version was to post them and none came (`lostVersion`, kept in
 * settings.json). `policy`, `proxy`: what its settings and the environment say (`httpHookBlocker`).
 */
export function postedHooksBlocker(version: string | null, cwd: string, lostVersion: string | null, env: NodeJS.ProcessEnv = process.env): 'version' | 'lost' | 'policy' | 'proxy' | null {
  if (version === null || !versionAtLeast(version, HTTP_HOOKS_SINCE)) return 'version';
  if (lostVersion === version) return 'lost';
  return httpHookBlocker(cwd, env);
}

/** A shell Claude Code runs a hook or a status line command with. What is written for bash reads the same in sh. */
export type CommandShell = 'bash' | 'powershell';

/**
 * The one it runs them with here: Git Bash on Windows (PowerShell when Git Bash is missing), sh
 * elsewhere. Whoever tells of that shell asks here, where the relay's command line is written for it.
 */
export function commandShell(): CommandShell {
  return process.platform === 'win32' && !gitBashPath() ? 'powershell' : 'bash';
}

// One argument as each shell takes it to the letter: between single quotes neither expands anything.
// PowerShell ends such a string at the four typographic single quotes as it does at ', so each is doubled.
const QUOTED: Record<CommandShell, (value: string) => string> = {
  bash: (value) => `'${value.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`,
  powershell: (value) => `'${value.replace(/\\/g, '/').replace(/['\u{2018}-\u{201B}]/gu, '$&$&')}'`,
};
// What a path may not have to stand between double quotes in every shell: what bash or PowerShell
// expands there, and what ends the string (for PowerShell the three typographic double quotes too).
const NOT_BETWEEN_DOUBLE_QUOTES = /["$`\u{201C}-\u{201E}]/u;
// The program PowerShell is to run. After its call operator a path is looked up as a pattern as well,
// and one that is no valid pattern (`]x[`) does not run: [ ] and a backtick each get a backtick before them.
const calledByPowerShell = (file: string) => QUOTED.powershell(file).replace(/[[\]`]/g, '`$&');

/** A command line of the relay's, and the shell it is written for when it does not read the same in all of them. */
export interface RelayCommand {
  command: string;
  shell?: CommandShell;
}

/** What decides the relay's command line; a test says what the machine would. */
export interface RelayWhere {
  /** The Node that runs this server. */
  runtime?: Runtime;
  /** Whether the bare name `node` finds one in every shell: PATH has a node that is a program (`nodeProgram`). */
  nodeOnPath?: boolean;
  shell?: CommandShell;
}

/**
 * The relay's command line. Claude runs hook and status line commands with
 * Git Bash on Windows (PowerShell when Git Bash is missing) and sh elsewhere.
 * A bare `node` with double-quoted paths reads the same in all of them, so a
 * node of the user's on PATH runs the relay, whatever runs this server: one
 * that is a program, since Git Bash runs no `node.cmd` for that name. Where
 * there is none, or a path cannot stand between double quotes, the server's
 * own Node runs it, by its path. Such a line is written for the one shell
 * Claude runs it with, and says which where there are two (Windows):
 * - each quotes a path its own way, and PowerShell takes a quoted path for a
 *   command only after its call operator;
 * - the desktop app's Node is its exe told to be a node for this one command,
 *   which each says its own way too (PowerShell by setting the variable before
 *   the command and taking it away after). A node of the user's needs none.
 */
export function relayCommand(mode: 'hook' | 'status' | 'subagent', configPath: string, where: RelayWhere = {}): RelayCommand {
  const files = [relayPath(), configPath].map((p) => p.replace(/\\/g, '/'));
  const nodeOnPath = where.nodeOnPath ?? nodeProgram() !== null;
  if (nodeOnPath && files.every((p) => !NOT_BETWEEN_DOUBLE_QUOTES.test(p))) return { command: `node "${files[0]}" ${mode} "${files[1]}"` };
  const own = ownNode(where.runtime);
  const parts = [own.file, relayPath(), mode, configPath];
  const given = Object.entries(own.env);
  const shell = where.shell ?? commandShell();
  const named = process.platform === 'win32' ? { shell } : {};
  if (shell === 'bash') return { command: `${given.map(([name, value]) => `${name}=${value} `).join('')}${parts.map(QUOTED.bash).join(' ')}`, ...named };
  // PowerShell cannot give a variable to one command: it is set, and taken away again when the relay has ended.
  const [program = '', ...rest] = parts;
  const set = given.map(([name, value]) => `$env:${name}='${value}'; `).join('');
  const unset = given.map(([name]) => `; $env:${name}=$null`).join('');
  return { command: `${set}& ${calledByPowerShell(program)} ${rest.map(QUOTED.powershell).join(' ')}${unset}`, ...named };
}

/**
 * Hooks and status lines that pass everything to the session host: the status lines through the
 * relay, and the hook events through it too or, where the CLI can, posted by the CLI itself. The
 * user's own status lines keep showing: the relay runs them.
 */
async function observeSettings(dir: string, target: ObserveTarget, cwd: string, where: RelayWhere): Promise<Record<string, unknown>> {
  const userLine = userStatusLine(cwd);
  const userAgentLine = target.subagents ? userStatusLine(cwd, process.env, 'subagentStatusLine') : null;
  const configPath = path.join(dir, 'relay.json');
  const config = {
    port: target.port,
    token: target.token,
    ...(userLine ? { statusCommand: userLine.command } : {}),
    ...(userAgentLine ? { subagentCommand: userAgentLine.command } : {}),
    // The relay tells the host so with what it passes on: a host that is then sent nothing else knows something is wrong.
    ...(target.http ? { direct: true } : {}),
  };
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  // A hook can say which shell runs it; a status line cannot, and is run by the one the line is written for.
  const asHook = relayCommand('hook', configPath, where);
  const relayed = [{ hooks: [{ type: 'command', command: asHook.command, async: true, ...(target.shells && asHook.shell ? { shell: asHook.shell } : {}) }] }];
  // The token goes in a header: Claude writes a hook's address into the transcript, and no header (2.1.337).
  const posted = [{ hooks: [{ type: 'http', url: `http://127.0.0.1:${target.port}/hook`, headers: { Authorization: `Bearer ${target.token}` }, timeout: POSTED_TIMEOUT_S }] }];
  return {
    statusLine: { type: 'command', command: relayCommand('status', configPath, where).command, ...(userLine?.padding !== undefined ? { padding: userLine.padding } : {}) },
    ...(target.subagents ? { subagentStatusLine: { type: 'command', command: relayCommand('subagent', configPath, where).command } } : {}),
    hooks: Object.fromEntries(HOOK_EVENTS.map((name) => [name, target.http && !RELAYED_ALWAYS.has(name) ? posted : relayed])),
  };
}

/**
 * Permission rules that keep a session's own file tools out of AgentHouse's
 * state folder. The tokens there start programs and type into every session,
 * outside Claude's permission checks; reading a file needs no approval, so an
 * agent talked into it could otherwise read them. Rules from --settings add
 * to the user's own (checked with 2.1.323). A folder outside the home folder
 * gets none: Claude writes such paths differently per platform.
 */
export function stateFolderRules(stateDir: string, home = os.homedir()): string[] {
  const inside = path.relative(home, path.resolve(stateDir));
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return [];
  const pattern = `~/${inside.replace(/\\/g, '/')}/**`;
  return [`Read(${pattern})`, `Edit(${pattern})`];
}

/**
 * A session's title: the one given, else its folder's name. A second session
 * named after the same folder gets a number (`taken`: the titles listed now),
 * so the two can be told apart in the tree, the composer and the menus.
 */
export function sessionTitle(title: string | undefined, cwd: string, taken: readonly string[] = []): string {
  const clean = (title ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
  if (clean) return clean;
  const base = path.basename(cwd) || cwd;
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base} ${n}`)) n += 1;
  return `${base} ${n}`;
}

/**
 * Builds the command line for one session. Only what the user picked in the
 * launcher becomes a flag; everything else stays whatever their CLI config says.
 */
export async function buildLaunch(
  opts: LaunchOptions,
  /** `version` decides what a Codex is asked for: one that is not known counts as recent. */
  install: Pick<CliInstall, 'file' | 'args'> & { version?: string | null },
  cwd: string,
  {
    observe,
    tempRoot = os.tmpdir(),
    titles = [],
    guard,
    resume,
    relay = {},
    efforts = [],
  }: {
    observe?: ObserveTarget;
    /** What the relay's command line is written for: this machine, unless a test says otherwise. */
    relay?: RelayWhere;
    tempRoot?: string;
    /** The titles of the sessions listed now. */
    titles?: readonly string[];
    /** AgentHouse's state folder, which the session's file tools are kept out of. */
    guard?: string;
    /** The CLI's own id of a conversation to go on with (Claude `--resume`, `codex resume`), instead of starting a new one. */
    resume?: string;
    /** Effort levels the Codex that is launched lists for its models, besides those every Codex is known to take. */
    efforts?: readonly string[];
  } = {},
): Promise<LaunchSpec> {
  const title = sessionTitle(opts.title, cwd, titles);
  const args = [...install.args];

  // The test double takes the same flags and reports the way Claude Code does.
  if (opts.vendor === 'claude' || opts.vendor === 'fake') {
    if (resume !== undefined && !SESSION_ID.test(resume)) throw new LaunchError(words(`세션 id가 올바르지 않습니다: ${resume}`, `Not a valid session id: ${resume}`), 'INVALID_OPTION');
    // A pre-chosen id makes the transcript path known before the CLI writes it. A conversation
    // resumed keeps the id it has (and the name Claude has for it), and its transcript goes on.
    const vendorSessionId = resume ?? randomUUID();
    args.push(resume ? '--resume' : '--session-id', vendorSessionId);
    // On Windows node-pty passes an argument already wrapped in quotes as it is: a title like
    // `"a" "b"` would turn into two arguments, the second a prompt or a flag. The name keeps none.
    if (opts.title && !resume) args.push('--name', title.replace(/"/g, "'"));
    const chosenModel = model(opts.model);
    if (chosenModel) args.push('--model', chosenModel);
    const effort = pick(opts.effort, CLAUDE_EFFORTS, EFFORT);
    if (effort) args.push('--effort', effort);
    const mode = pick(opts.permissionMode, CLAUDE_PERMISSION_MODES, words('권한 모드', 'permission mode'));
    if (mode) args.push('--permission-mode', mode);

    const tempPaths: string[] = [];
    const deny = guard ? stateFolderRules(guard) : [];
    if (opts.theme || observe || deny.length) {
      await mkdir(tempRoot, { recursive: true, mode: 0o700 });
      const dir = await mkdtemp(path.join(tempRoot, 'agenthouse-'));
      tempPaths.push(dir);
      const settings: Record<string, unknown> = {};
      // Windows' ConPTY never forwards background-color queries, so Claude's
      // theme detection cannot see the app theme; tell it directly instead.
      if (opts.theme) settings.theme = opts.theme;
      if (observe) Object.assign(settings, await observeSettings(dir, observe, cwd, relay));
      if (deny.length) settings.permissions = { deny };
      const settingsPath = path.join(dir, 'settings.json');
      // The session's hook token may be in it (a header of the events Claude posts): the user's alone, as the relay's own file is.
      await writeFile(settingsPath, JSON.stringify(settings), { mode: 0o600 });
      args.push('--settings', settingsPath);
    }
    return { file: install.file, args, title, vendorSessionId, tempPaths };
  }

  if (opts.vendor === 'codex') {
    if (resume !== undefined && !isThreadId(resume)) throw new LaunchError(words(`세션 id가 올바르지 않습니다: ${resume}`, `Not a valid session id: ${resume}`), 'INVALID_OPTION');
    // `codex resume <id>` goes on with a conversation (a thread), in the file it has; the options are the TUI's own.
    if (resume) args.push('resume', resume);
    // The session works in a process of its own, which ends with it. Left to itself a Codex may start
    // the background server it shares between its windows, and that one stays when the session is gone.
    if (versionAtLeast(install.version ?? null, NO_DAEMON_SINCE)) args.push('--no-daemon');
    const chosenModel = model(opts.model);
    if (chosenModel) args.push('-m', chosenModel);
    const effort = pick(opts.effort, [...CODEX_EFFORTS, ...efforts.filter((level) => EFFORT_LEVEL.test(level))], EFFORT);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    const mode = pick(opts.permissionMode, codexPermissionModes(install.version ?? null), words('권한 모드', 'permission mode'));
    if (mode) args.push(...codexPermissionArgs(mode, install.version ?? null));
    // Its title is to name the conversation it is in, which is how that conversation's file is found
    // (codex/status.ts). For this session only: AgentHouse shows no terminal's title, and the title the
    // user chose in Codex's settings is what their own terminals go on showing.
    if (versionAtLeast(install.version ?? null, TITLE_THREAD_ID_SINCE)) args.push('-c', "tui.terminal_title=['thread-id']");
    return { file: install.file, args, title, vendorSessionId: resume ?? null, tempPaths: [] };
  }

  return { file: install.file, args, title, vendorSessionId: null, tempPaths: [] };
}
