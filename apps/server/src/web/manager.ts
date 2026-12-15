import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { CODEX_EFFORTS, VENDOR_NAMES, type AccountLimits, type CliStatus, type ComposeRequest, type LaunchOptions, type LinkKind, type SessionInfo, type SessionLink, type Vendor } from '@agenthouse/protocol';
import { askSessions } from '../claude/sessions';
import { HOOKS_LOST_REASON } from '../claude/status';
import { claudeConfigDir } from '../claude/settings';
import { AGENTS_JSON_SINCE, HOOK_SHELL_SINCE, SUBAGENT_STATUS_LINE_SINCE, versionAtLeast } from '../claude/versions';
import { readAppSettings, writeAppSettings } from './app-settings';
import { buildLaunch, LaunchError, postedHooksBlocker } from './cli/launch';
import { scriptCommand } from './cli/resolve';
import { EnvService, needsNodeText, offPathText } from './doctor';
import { installCommand } from './env-steps';
import { ExternalSessions } from './external';
import type { HostClient } from './host-client';
import { HostRequestError, type CloseResult, type ComposeOutcome } from '../shared/host-protocol';
import { removeTree } from '../shared/state';
import { childEnv } from '../shared/child-env';
import { Faces, facesFile } from './faces';
import { LinkError, LinkStore, linksFile } from './links';
import { registryFile, SessionRegistry } from './registry';
import { LimitsLog, stillValid } from './usage-log';
import { words, type Words } from './words';

const NOT_OURS = words('AgentHouse가 띄운 세션이 아닙니다.', 'Not a session AgentHouse started.');

const MISSING_TEXT: Record<Vendor, Words> = {
  claude: words('Claude Code가 설치되어 있지 않습니다.', 'Claude Code is not installed.'),
  codex: words('Codex CLI가 설치되어 있지 않습니다.', 'Codex CLI is not installed.'),
};

export interface ManagerOptions {
  env: EnvService;
  defaultCwd: string;
  host: HostClient;
  /** Path of the test double; only set when the server runs with --allow-fake. */
  fakeAgentPath?: string;
  /**
   * Claude Code's own list of sessions, parsed (see ExternalSessions): by default the installed
   * CLI's `agents --json`; a check gives its own; null when nothing is to be asked.
   */
  claudeSessions?: (() => Promise<unknown>) | null;
}

/** The install the check picked is still there to run: its program and the script it runs. */
function stillThere(status: CliStatus): boolean {
  const install = status.selected === null ? undefined : status.installs[status.selected];
  return Boolean(install) && [install!.file, ...install!.args].every((part) => existsSync(part));
}

/**
 * The command that has Claude Code list its sessions; null when there is no Claude to ask, or one from
 * before it had the list. It is run every few seconds, so it is the Claude that was found last, however
 * long ago: looking at the machine again starts both CLIs several times over. The machine is looked at
 * again when that Claude is gone, and whenever the user does something that needs to know (the
 * environment check, a launch); with none found, not from here.
 */
export async function claudeListCommand(env: Pick<EnvService, 'known' | 'cli'>): Promise<{ file: string; args: string[] } | null> {
  let status = await env.known('claude');
  if (status.selected !== null && !stillThere(status)) status = await env.cli('claude', true);
  const install = status.selected === null || status.chosenError ? undefined : status.installs[status.selected];
  if (!install || !versionAtLeast(install.version, AGENTS_JSON_SINCE)) return null;
  return { file: install.file, args: [...install.args, 'agents', '--json'] };
}

async function resolveCwd(requested: string | undefined, fallback: string): Promise<string> {
  const cwd = path.resolve(requested?.trim() || fallback);
  try {
    if ((await stat(cwd)).isDirectory()) return cwd;
  } catch {
    // reported below
  }
  throw new LaunchError(words(`작업 폴더를 찾을 수 없습니다: ${cwd}`, `The folder was not found: ${cwd}`), 'CWD_NOT_FOUND');
}

/**
 * The web server's side of the sessions: it prepares each launch (folder, CLI,
 * flags, environment) and hands it to the session host, which runs it. It also
 * keeps the session registry, the usage log and the links between sessions,
 * so the list, the tree and the last plan usage outlive a host restart.
 * The sessions started outside AgentHouse, which it only watches, are listed
 * with the others. 'links' fires when the links change.
 */
export class SessionManager extends EventEmitter {
  private readonly registry: SessionRegistry;
  private readonly linkStore: LinkStore;
  private readonly faces: Faces;
  private readonly usage: LimitsLog;
  /** Plan usage from the log, until sessions report again. */
  private readonly logged: AccountLimits[];
  private readonly onChange: () => void;
  private readonly onLimits: () => void;
  /** Ended sessions being started again right now. */
  private readonly resuming = new Set<string>();
  /** The Claude Code sessions started elsewhere; null when they are not looked for. */
  private readonly external: ExternalSessions | null;
  private readonly onExternal = () => this.emit('change');
  /** The Claude Code version a session of which was to post its hook events itself and sent none (settings.json); null when none was seen to. */
  private postedLost: string | null;

  constructor(private readonly options: ManagerOptions) {
    super();
    const { host } = options;
    this.registry = new SessionRegistry(registryFile(host.stateDir));
    this.usage = new LimitsLog(path.join(host.stateDir, 'usage'));
    this.logged = this.usage.last();
    this.registry.record(host.sessions());
    this.linkStore = new LinkStore(linksFile(host.stateDir));
    this.linkStore.prune(this.known);
    this.faces = new Faces(facesFile(host.stateDir));
    this.postedLost = readAppSettings(host.stateDir).postedHooksLost ?? null;
    this.onChange = () => {
      this.notePostedLost(host.sessions());
      this.registry.record(host.sessions());
      this.emit('change');
      if (this.linkStore.prune(this.known)) this.emit('links');
    };
    this.onLimits = () => {
      this.usage.append(host.limits());
      this.emit('limits');
    };
    host.on('change', this.onChange);
    host.on('limits', this.onLimits);
    this.external =
      options.claudeSessions === null
        ? null
        : new ExternalSessions({ ask: options.claudeSessions ?? (() => this.askClaude()), own: () => host.sessions(), configDir: claudeConfigDir() });
    this.external?.on('change', this.onExternal);
  }

  /**
   * A session whose Claude was to post its hook events itself says that none came (the host noticed,
   * `ClaudeObserver`): the sessions of that Claude started from now on are given commands for them,
   * also after the web server started anew. That one session stays as it is, not observed.
   */
  private notePostedLost(sessions: SessionInfo[]): void {
    const lost = sessions.find((s) => s.vendor === 'claude' && s.status.value === 'unobserved' && s.status.reason === HOOKS_LOST_REASON && s.cli.version !== null);
    const version = lost?.cli.version ?? null;
    if (version === null || version === this.postedLost) return;
    this.postedLost = version;
    try {
      const { stateDir } = this.options.host;
      writeAppSettings(stateDir, { ...readAppSettings(stateDir), postedHooksLost: version });
    } catch {
      // not saved: known until the web server ends, and found out again after that
    }
  }

  /** The installed Claude Code's list of its sessions; null when there is none to ask. */
  private async askClaude(): Promise<unknown> {
    const command = await claudeListCommand(this.options.env);
    return command ? askSessions(command, childEnv()) : null;
  }

  /** Looks for the sessions started outside AgentHouse from now on (a page is open), or stops looking. `seen`: a page shows on a screen. */
  watchExternal(on: boolean, seen = true): void {
    this.external?.watch(on, seen);
  }

  /** Settles once the first look since watching started is done, or the time is up. */
  externalReady(timeoutMs: number): Promise<void> {
    return this.external?.ready(timeoutMs) ?? Promise.resolve();
  }

  /** Takes them off the list: the user turned watching off. */
  forgetExternal(): void {
    this.external?.clear();
  }

  /** Refuses what only a session of AgentHouse's own can do. */
  private ours(id: string): void {
    if (this.external?.get(id)) throw new LaunchError(NOT_OURS, 'EXTERNAL_SESSION', 409);
  }

  /** Plan usage per vendor account: the newest a session reported, or the log's; windows that reset since are dropped. */
  limits(): AccountLimits[] {
    const newest = new Map<string, AccountLimits>();
    for (const entry of [...this.logged, ...this.options.host.limits()]) {
      const before = newest.get(entry.vendor);
      if (!before || entry.at >= before.at) newest.set(entry.vendor, entry);
    }
    return [...newest.values()].map((entry) => stillValid(entry)).filter((entry): entry is AccountLimits => entry !== null);
  }

  /** Plan usage as it changed since a time, the oldest first, as the usage log has it. */
  usageSince(from: number): Promise<AccountLimits[]> {
    return this.usage.since(from);
  }

  create(opts: LaunchOptions): Promise<SessionInfo> {
    return this.start(opts, randomUUID());
  }

  /**
   * Starts an ended session again where its conversation stopped (`claude --resume`, `codex
   * resume`), in its folder and with what it was launched with. It is the same session to
   * AgentHouse: the id stays, and with it the row in the tree, the panes showing it and the work
   * delegated to or from it.
   */
  async resume(id: string, theme?: LaunchOptions['theme']): Promise<SessionInfo> {
    const ended = this.get(id);
    if (!ended) throw new LaunchError(words('세션을 찾을 수 없습니다.', 'The session was not found.'), 'NOT_FOUND', 404);
    if (ended.state !== 'exited') throw new LaunchError(words('실행 중인 세션입니다.', 'The session is running.'), 'SESSION_RUNNING', 409);
    // The conversation it ended in: after /clear (Codex: /new), the one that came last.
    const last = ended.transcripts.at(-1);
    if (!last?.vendorSessionId || !existsSync(last.path)) throw new LaunchError(words('이어서 열 대화가 없습니다.', 'There is no conversation to resume.'), 'NO_CONVERSATION', 409);
    // Asked twice in a row (a double click): the first is still on its way.
    if (this.resuming.has(id)) throw new LaunchError(words('이미 여는 중입니다.', 'It is being opened already.'), 'RESUME_IN_PROGRESS', 409);
    this.resuming.add(id);
    try {
      // A host that saw it end still holds it, for its last screen; it takes the id again once it let go.
      if (this.options.host.get(id)) await this.options.host.closeSession(id);
      return await this.start(
        {
          vendor: ended.vendor,
          title: ended.title,
          cwd: ended.cwd,
          cols: ended.cols,
          rows: ended.rows,
          ...(ended.model ? { model: ended.model } : {}),
          ...(ended.effort ? { effort: ended.effort } : {}),
          ...(ended.permissionMode ? { permissionMode: ended.permissionMode } : {}),
          ...(theme ? { theme } : {}),
        },
        id,
        last.vendorSessionId,
      );
    } finally {
      this.resuming.delete(id);
    }
  }

  /** Prepares the launch and hands it to the host: a new conversation, or `resume`, the CLI's id of one to go on with. */
  private async start(opts: LaunchOptions, id: string, resume?: string): Promise<SessionInfo> {
    const cwd = await resolveCwd(opts.cwd, this.options.defaultCwd);
    let install: { file: string; args: string[]; version: string | null };
    if (opts.vendor === 'fake') {
      if (!this.options.fakeAgentPath) throw new LaunchError(words('알 수 없는 CLI입니다.', 'Unknown CLI.'), 'INVALID_OPTION');
      // The test double is a script in a terminal, like a CLI npm installed as one: the node that runs those runs it.
      const fake = scriptCommand(this.options.fakeAgentPath);
      if (!fake) throw new LaunchError(words('가짜 에이전트를 실행할 node를 찾지 못했습니다.', 'No node was found to run the test double.'), 'ENV_CLI_MISSING', 409);
      install = { ...fake, version: null };
    } else {
      let status = await this.options.env.cli(opts.vendor);
      // The check is a minute old at most: a CLI installed, removed or moved since is looked for again.
      if (!stillThere(status)) status = await this.options.env.cli(opts.vendor, true);
      if (status.chosenError) {
        // Why it cannot, in both languages: the same look at the machine, said again.
        const why = (await this.options.env.cli(opts.vendor, false, 'en')).chosenError ?? '';
        const name = VENDOR_NAMES[opts.vendor];
        throw new LaunchError(words(`지정한 ${name} 실행 파일을 쓸 수 없습니다. ${status.chosenError}`, `The file chosen for ${name} cannot be used. ${why}`), 'ENV_CLI_CHOSEN_UNUSABLE', 409);
      }
      const selected = status.selected === null ? undefined : status.installs[status.selected];
      if (!selected) {
        // Installed, as a script nothing here can start: the command that installs it would say the wrong thing.
        if (await this.options.env.needsNode(opts.vendor)) throw new LaunchError(needsNodeText(opts.vendor), 'ENV_CLI_MISSING', 409);
        // There, off PATH: it runs once the user chose it in the environment check, and is not installed anew.
        if (status.offPath.length) throw new LaunchError(offPathText(opts.vendor), 'ENV_CLI_MISSING', 409);
        throw new LaunchError(MISSING_TEXT[opts.vendor], 'ENV_CLI_MISSING', 409, installCommand(opts.vendor));
      }
      install = selected;
    }

    // Claude (and the test double) report status through hooks and the status
    // line; the relay proves which session it speaks for with this token.
    const hookToken = opts.vendor === 'codex' ? null : randomBytes(24).toString('base64url');
    // A Codex may take levels AgentHouse does not know of: the one that is launched says which, asked only for such a level.
    const level = opts.vendor === 'codex' ? opts.effort : undefined;
    const efforts = level && !(CODEX_EFFORTS as readonly string[]).includes(level) ? (await this.options.env.models('codex')).flatMap((one) => one.efforts) : [];
    const spec = await buildLaunch(opts, install, cwd, {
      efforts,
      ...(hookToken
        ? {
            observe: {
              port: this.options.host.port,
              token: hookToken,
              subagents: versionAtLeast(install.version, SUBAGENT_STATUS_LINE_SINCE),
              shells: versionAtLeast(install.version, HOOK_SHELL_SINCE),
              // Claude posts its events itself where it can: no shell and no node is started for them. The test double takes none.
              http: opts.vendor === 'claude' && postedHooksBlocker(install.version, cwd, this.postedLost) === null,
            },
          }
        : {}),
      tempRoot: this.options.host.runDir,
      titles: this.list().map((session) => session.title),
      guard: this.options.host.stateDir,
      ...(resume ? { resume } : {}),
    });
    try {
      return await this.options.host.spawn({
        id,
        vendor: opts.vendor,
        title: spec.title,
        file: spec.file,
        args: spec.args,
        cwd,
        env: childEnv(),
        cols: opts.cols ?? 120,
        rows: opts.rows ?? 32,
        theme: opts.theme ?? 'dark',
        model: opts.model || null,
        effort: opts.effort || null,
        permissionMode: opts.permissionMode || null,
        cliVersion: install.version,
        vendorSessionId: spec.vendorSessionId,
        tempPaths: spec.tempPaths,
        hookToken,
        agentsCommand: opts.vendor === 'claude' && versionAtLeast(install.version, AGENTS_JSON_SINCE) ? { file: install.file, args: [...install.args, 'agents', '--json'] } : null,
      });
    } catch (error) {
      // The host refused it, so nothing reads the temporary files. After a
      // timeout the host may have started it after all; they stay then.
      if (error instanceof HostRequestError) await Promise.all(spec.tempPaths.map(removeTree));
      throw error;
    }
  }

  private readonly known = (id: string) => Boolean(this.get(id));

  /** Which session the user placed under which. */
  links(): SessionLink[] {
    return this.linkStore.list();
  }

  /** Places a session under another, or back at the top with null. Throws LinkError for what the tree cannot show. */
  link(childId: string, parentId: string | null, kind: LinkKind = 'group'): SessionLink[] {
    // A session only watched goes with its process: nothing is placed under it, and it under nothing.
    if (this.external?.get(childId) || (parentId !== null && this.external?.get(parentId))) throw new LinkError(NOT_OURS, 'INVALID_REQUEST');
    if (this.linkStore.set(childId, parentId, kind, this.known)) this.emit('links');
    return this.links();
  }

  get(id: string): SessionInfo | undefined {
    return this.options.host.get(id) ?? this.registry.get(id) ?? this.external?.get(id);
  }

  /** The host's sessions, the ended ones from earlier hosts and the ones started elsewhere, in the order they started, each with the number of its character. */
  list(): SessionInfo[] {
    const live = this.options.host.sessions();
    return this.faces.of([...live, ...this.registry.past(live), ...(this.external?.list() ?? [])].sort((a, b) => a.startedAt - b.startedAt));
  }

  /**
   * Ends the session. It stays listed, ended, with its conversation and the
   * work delegated to or from it, like a session that quit by itself.
   */
  async end(id: string): Promise<CloseResult> {
    this.ours(id);
    const result = this.options.host.get(id) ? await this.options.host.closeSession(id) : { exited: true, stillAlive: false };
    this.emit('change');
    return result;
  }

  /** Ends the session (if still running) and removes it from the list. */
  async remove(id: string): Promise<CloseResult> {
    this.ours(id);
    const result = this.options.host.get(id) ? await this.options.host.closeSession(id) : { exited: true, stillAlive: false };
    this.registry.remove(id);
    this.emit('change');
    // Sessions under it go back to the top.
    if (this.linkStore.prune(this.known)) this.emit('links');
    return result;
  }

  /** Saves what is pending and stops following the host; the web server is closing. */
  close(): void {
    this.options.host.off('change', this.onChange);
    this.options.host.off('limits', this.onLimits);
    this.external?.off('change', this.onExternal);
    this.external?.close();
    this.registry.flush();
  }

  async compose(id: string, request: ComposeRequest): Promise<ComposeOutcome> {
    this.ours(id);
    return this.options.host.compose(id, request);
  }
}
