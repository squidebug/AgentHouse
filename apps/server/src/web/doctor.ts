import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_EFFORTS, CLAUDE_MODEL_ALIASES, CLAUDE_PERMISSION_MODES, VENDOR_NAMES, type CliInstall, type CliModel, type CliStatus, type EnvMessage, type EnvReport, type Vendor } from '@agenthouse/protocol';
import { claudeHookBlocker, type HookBlocker } from '../claude/settings';
import { codexPermissionModes } from '../codex/permissions';
import { STATE_REPORT_SINCE } from '../codex/versions';
import { hostBuildId } from '../shared/build';
import type { Runtime } from '../shared/own-node';
import { versionAtLeast } from '../shared/version';
import { readAppSettings, writeAppSettings } from './app-settings';
import { claudeLoggedIn, codexLoggedIn, codexModels, detectVersion, identify } from './cli/probe';
import { installFolders, installKey, needsNode, outsidePath, resolveChosen, resolveCli, type ResolvedCommand, type Where } from './cli/resolve';
import { codexUpdateSteps, hookSteps, hostSteps, installCommand, loginCommand, loginSteps, missingSteps, needsNodeSteps, noCliSteps, nothingSteps, offPathSteps, oldNodeSteps, severalSteps, unusableSteps, type Reader, type Restart } from './env-steps';
import { olderHosts } from './host-client';
import { Told, words, type Lang, type Words } from './words';

const CACHE_MS = 60_000;
// Node lines whose security support has ended (as of 2026-11).
const EOL_MAJORS = new Set([18, 19, 20, 21, 23, 25]);

function windowsBuild(): number | null {
  if (process.platform !== 'win32') return null;
  const build = Number(os.release().split('.')[2]);
  return Number.isFinite(build) ? build : null;
}

// How each CLI names itself in `--version`, so a chosen file is the program it is chosen for.
const PRODUCT: Record<Vendor, RegExp> = { claude: /claude code/i, codex: /codex/i };

/** A refused choice of executable; the message says why. */
export class CliChoiceError extends Told {}

/** Why a chosen file cannot run, in the words the user reads. */
function unusable(file: string, where: Where): Words {
  if (!existsSync(file)) return words('파일이 없습니다.', 'There is no such file.');
  if (needsNode(file, where)) return words('Node.js 스크립트인데 실행할 node를 찾지 못했습니다.', 'It is a Node.js script, and no node was found to run it.');
  return words('실행할 수 있는 프로그램이 아닙니다.', 'It is not a program that can run.');
}

/**
 * What is known of a CLI, before it is said in a language: why a chosen file cannot run is kept in
 * both, and `needsNode` says that PATH has it only as a script nothing here can start.
 */
type Probed = Omit<CliStatus, 'chosenError'> & { chosenError?: Words; needsNode?: boolean };
type Facts = Omit<EnvReport, 'messages' | 'clis'> & { clis: Record<Vendor, Probed> };

const spoken = ({ chosenError, needsNode: _, ...status }: Probed, lang: Lang): CliStatus => ({ ...status, ...(chosenError ? { chosenError: chosenError[lang] } : {}) });

/**
 * The installs of a CLI: those on PATH, in PATH order (the first is the one the
 * user's shell runs), then the file the user chose if it is not one of them.
 * The chosen one is launched; one that cannot run launches nothing.
 * `where` is the PATH they are looked for on, and the runtime that asks.
 * `folders` are where an installer puts the CLI: a file of it there that PATH does not lead to, and
 * that is not the one that runs, is told and not run (`offPath`).
 */
async function probeCli(vendor: Vendor, chosen: string | null, where: Required<Where>, folders: readonly string[]): Promise<Probed> {
  const onPath = resolveCli(vendor, where);
  const found: Array<ResolvedCommand & { onPath: boolean }> = onPath.installs.map((r) => ({ ...r, onPath: true }));
  let selected: number | null = found.length ? 0 : null;
  let chosenError: Words | undefined;
  if (chosen) {
    const resolved = resolveChosen(chosen, where);
    if (!resolved) {
      chosenError = unusable(chosen, where);
      selected = null;
    } else {
      const same = found.findIndex((r) => installKey(r) === installKey(resolved));
      if (same === -1) found.push({ ...resolved, onPath: false });
      selected = same === -1 ? found.length - 1 : same;
    }
  }
  const installs: CliInstall[] = await Promise.all(
    found.map(async (r) => ({ file: r.file, args: r.args, shim: r.shim, onPath: r.onPath, version: await detectVersion(r) })),
  );
  let loggedIn: boolean | null = null;
  const launched = selected === null ? undefined : installs[selected];
  if (launched) loggedIn = vendor === 'claude' ? await claudeLoggedIn(launched) : await codexLoggedIn(launched);
  const listed = new Set(found.map(installKey));
  const offPath = outsidePath(vendor, folders, where.env).filter((file) => {
    const resolved = resolveChosen(file, where);
    return resolved !== null && !listed.has(installKey(resolved));
  });
  return { vendor, installs, selected, loggedIn, chosen, offPath, ...(chosenError ? { chosenError } : {}), ...(!found.length && onPath.nodeless ? { needsNode: true } : {}) };
}

/**
 * A CLI that PATH has only as a script, with no node here to run it: it is installed and cannot
 * start. Said in these words wherever it is said (the environment check, a session that is refused).
 */
export const needsNodeText = (vendor: Vendor): Words =>
  words(`${VENDOR_NAMES[vendor]}가 Node.js 스크립트로 설치되어 있는데, 실행할 node를 찾지 못했습니다.`, `${VENDOR_NAMES[vendor]} is installed as a Node.js script, and no node was found to run it.`);

/**
 * A CLI that lies where its installer put it, in a folder PATH does not lead to: it is told, with
 * its file, and not run. Said in these words wherever it is said, as the one above is.
 */
export const offPathText = (vendor: Vendor): Words =>
  words(`${VENDOR_NAMES[vendor]}가 PATH 밖에 설치되어 있어 쓰지 않습니다.`, `${VENDOR_NAMES[vendor]} is installed outside PATH and is not used.`);

/**
 * Why Claude would not run AgentHouse's hooks (status, usage): a managed policy, or the user's own
 * setting. Nothing else keeps them away: the relay has a command line for whichever shell Claude
 * runs it with, on whichever Node (`relayCommand`).
 */
type Blocker = HookBlocker | null;

/** What a look at the machine found: the facts of a report, and what keeps Claude's hooks from running, if anything does. */
interface Found {
  facts: Facts;
  blocker: Blocker;
}

/** What is said of the machine, each with what to do about it (`env-steps.ts`), for whoever reads it. */
function messagesFor(report: Facts, blocker: Blocker, reader: Reader): EnvMessage[] {
  const messages: EnvMessage[] = [];
  const { lang } = reader;
  const say = (ko: string, en: string) => (lang === 'en' ? en : ko);
  const { claude, codex } = report.clis;

  if (!claude.installs.length && !codex.installs.length) {
    // Installing is what helps where neither is anywhere. One that is there and cannot start (a script
    // with no node to run it, a file off PATH) has its own message below, which says what does.
    const there = [claude, codex].some((status) => status.needsNode || status.offPath.length);
    messages.push({
      id: 'ENV_NO_CLI',
      level: 'error',
      text: say('Claude Code 또는 Codex CLI가 필요합니다.', 'Claude Code or the Codex CLI is needed.'),
      ...(there ? {} : { command: installCommand('claude'), steps: noCliSteps(reader) }),
    });
  }
  for (const status of [claude, codex]) {
    const name = VENDOR_NAMES[status.vendor];
    const id = status.vendor.toUpperCase();
    if (status.chosenError) {
      // The file itself shows in the CLI's row, next to 변경.
      messages.push({
        id: `ENV_${id}_CHOSEN_UNUSABLE`,
        level: 'error',
        text: say(`지정한 ${name} 실행 파일을 쓸 수 없습니다. ${status.chosenError.ko}`, `The file chosen for ${name} cannot be used. ${status.chosenError.en}`),
        steps: unusableSteps(reader),
      });
      continue;
    }
    if (!status.installs.length) {
      // Only the desktop app's own Node can come here: a node of the user's runs the script itself.
      if (status.needsNode) messages.push({ id: `ENV_${id}_NEEDS_NODE`, level: 'warn', text: needsNodeText(status.vendor)[lang], steps: needsNodeSteps(status.vendor, reader) });
      if (status.offPath.length) {
        // Told with its file, and not run: a shell would not find it either, and which install runs is the user's to say.
        // A note while the other CLI starts, as one that is not installed is; with nothing to start, it is what to see to.
        messages.push({
          id: `ENV_${id}_OFF_PATH`,
          level: claude.installs.length || codex.installs.length ? 'info' : 'warn',
          text: offPathText(status.vendor)[lang],
          steps: offPathSteps(status.offPath, reader),
        });
      } else if (!status.needsNode && (claude.installs.length || codex.installs.length)) {
        messages.push({
          id: `ENV_${id}_MISSING`,
          level: 'info',
          text: say(`${name}가 설치되어 있지 않습니다.`, `${name} is not installed.`),
          command: installCommand(status.vendor),
          steps: missingSteps(status.vendor, reader),
        });
      }
      continue;
    }
    const selected = status.installs[status.selected ?? 0];
    // A file the user chose is the one they meant; the others are not worth a word.
    if (status.installs.length > 1 && selected && !status.chosen) {
      messages.push({
        id: `ENV_${id}_MULTIPLE_INSTALLS`,
        level: 'info',
        text: say(
          `${name}가 ${status.installs.length}곳에 설치되어 있습니다. 셸이 실행하는 버전(${selected.version ?? '미확인'})을 사용합니다.`,
          `${name} is installed in ${status.installs.length} places. The one your shell runs (${selected.version ?? 'version unknown'}) is used.`,
        ),
        steps: severalSteps(reader),
      });
    }
    if (status.loggedIn === false) {
      // The command names the file that runs: a chosen one that PATH does not lead to is no `claude` to a shell.
      messages.push({
        id: `ENV_${id}_NOT_LOGGED_IN`,
        level: 'warn',
        text: say(`${name}에 로그인되어 있지 않습니다.`, `${name} is not logged in.`),
        command: loginCommand(status.vendor, selected),
        steps: loginSteps(status.vendor, selected, reader),
      });
    }
  }
  if (claude.installs.length && blocker) {
    messages.push(
      blocker.by === 'managed'
        ? {
            id: 'ENV_CLAUDE_HOOKS_BLOCKED',
            level: 'warn',
            text: say('관리 정책이 hook을 막고 있어 Claude 상태와 사용량을 볼 수 없습니다. 터미널은 그대로 쓸 수 있습니다.', "A managed policy blocks hooks, so Claude's status and usage cannot be shown. The terminal works as it is."),
            steps: hookSteps(blocker, reader),
          }
        : {
            id: 'ENV_CLAUDE_HOOKS_DISABLED',
            level: 'warn',
            text: say('Claude 설정의 disableAllHooks 때문에 상태와 사용량을 볼 수 없습니다. 터미널은 그대로 쓸 수 있습니다.', "disableAllHooks in Claude's settings keeps its status and usage from being shown. The terminal works as it is."),
            steps: hookSteps(blocker, reader),
          },
    );
  }
  // The Codex that sessions run with, when it is one from before it told its terminal its state.
  const runs = codex.selected === null ? undefined : codex.installs[codex.selected];
  if (runs?.version && !versionAtLeast(runs.version, STATE_REPORT_SINCE)) {
    const since = STATE_REPORT_SINCE.join('.');
    messages.push({
      id: 'ENV_CODEX_NO_STATE',
      level: 'info',
      text: say(`Codex CLI ${runs.version} 버전은 상태를 알리지 않습니다. 상태와 승인 대기는 ${since}부터 보입니다.`, `Codex CLI ${runs.version} does not report its state. Status and approvals show from ${since} on.`),
      steps: codexUpdateSteps(runs, reader),
    });
  }
  if (report.node.eol) {
    messages.push({
      id: 'ENV_NODE_EOL',
      level: 'info',
      text: say(`Node.js ${report.node.major}은 보안 지원이 끝난 버전입니다.`, `Node.js ${report.node.major} no longer gets security fixes.`),
      // The desktop app's own Node is not the user's to change.
      ...(report.node.electron ? {} : { steps: oldNodeSteps(reader) }),
    });
  }
  return messages;
}

/** What the doctor asks the session host about. */
export interface HostFacts {
  /** The code the host started with. */
  build: string;
  stateDir: string;
  /** How the user ends the host: `pnpm stop`, or `pnpm dev:stop` in development; null in the desktop app, whose tray ends everything. */
  stopCommand: string | null;
  /** How the user starts AgentHouse again after that, where a command does it and whoever asks knows it. */
  startCommand?: string | null;
}

/** How AgentHouse ends and starts for whoever is told of this host: by its commands, or from the tray. */
const restartOf = (host: HostFacts): Restart => (host.stopCommand ? { stop: host.stopCommand, ...(host.startCommand ? { start: host.startCommand } : {}) } : 'tray');

/** Checks that must be current on every report and are quick: the session host. */
export async function hostMessages(host: HostFacts, lang: Lang = 'ko'): Promise<EnvMessage[]> {
  const messages: EnvMessage[] = [];
  const say = (ko: string, en: string) => (lang === 'en' ? en : ko);
  const reader: Reader = { lang, restart: restartOf(host) };
  // The command that ends it, where there is one: in the desktop app the steps say where that is done.
  const how = host.stopCommand ? { command: host.stopCommand } : {};
  if (host.build !== hostBuildId()) {
    messages.push({
      id: 'ENV_HOST_OUTDATED',
      level: 'warn',
      text: say('세션 호스트가 이전 코드로 실행 중입니다. 다시 시작하면 새 코드가 적용되고 실행 중인 세션은 끝납니다.', 'The session host runs older code. Restarting it applies the new code and ends the running sessions.'),
      ...how,
      steps: hostSteps('own', reader),
    });
  }
  if (await olderHosts(host.stateDir)) {
    messages.push({
      id: 'ENV_HOST_OLDER_VERSION',
      level: 'warn',
      text: say('이전 버전의 세션 호스트가 실행 중입니다. 그 세션은 여기에 보이지 않습니다.', 'A session host of an older version is running. Its sessions do not show here.'),
      ...how,
      steps: hostSteps('older', reader),
    });
  }
  return messages;
}

/** Detects the Node runtime and installed CLIs once a minute at most; CLI probes take a second or two. */
export class EnvService {
  private cached: { at: number; found: Found } | null = null;
  private inflight: Promise<Found> | null = null;
  // What a Codex was found to list, by its file and version: asking takes seconds, and a program lists the same until it is another.
  private readonly listed = new Map<string, Promise<CliModel[]>>();

  constructor(
    private readonly defaultCwd: string,
    private readonly host?: HostFacts,
    /** Where the user's choice of executables is kept; none, no choices. */
    private readonly stateDir: string | undefined = host?.stateDir,
    /** Where the CLIs are looked for, written as a PATH: this process's own, unless a check names its folders. */
    private readonly searchPath?: string,
    /** The Node that runs this: a script of the user's is started another way on the desktop app's own. */
    private readonly runtime: Runtime = process,
    /** The time, by which a look at the machine is a minute old: a test has a clock of its own. */
    private readonly now: () => number = Date.now,
    /**
     * Where a CLI is looked for that PATH does not lead to: where its installers put it. A check that
     * names its own PATH names these too, or none: the developer's own installs lie in the real ones.
     */
    private readonly folders: readonly string[] = searchPath === undefined ? installFolders() : [],
  ) {}

  /** Where a CLI, and a node for one that is a script, are looked for. */
  private where(): Required<Where> {
    return { env: this.searchPath === undefined ? process.env : { ...process.env, PATH: this.searchPath }, runtime: this.runtime };
  }

  /** The report, in the language of whoever asks: a page says which it speaks, a terminal is told in Korean. */
  async report(refresh = false, lang: Lang = 'ko'): Promise<EnvReport> {
    const { facts, blocker } = await this.found(refresh);
    const clis = { claude: spoken(facts.clis.claude, lang), codex: spoken(facts.clis.codex, lang) };
    const messages = [...messagesFor(facts, blocker, this.reader(lang)), ...this.postedLostMessages(facts, lang), ...(this.host ? await hostMessages(this.host, lang) : [])];
    return { ...facts, clis, messages };
  }

  /** Who is told: the page of this server, by its commands or in the desktop app's window, or with no host a terminal (the doctor). */
  private reader(lang: Lang): Reader {
    return { lang, restart: this.host ? restartOf(this.host) : null };
  }

  /**
   * A session of the Claude that would be launched was to post its hook events itself, and none came
   * (settings.json): its sessions are given commands for them, which is how it was before. Read at
   * every report: it is found out while sessions run.
   */
  private postedLostMessages(facts: Facts, lang: Lang): EnvMessage[] {
    const { claude } = facts.clis;
    const version = claude.selected === null ? null : (claude.installs[claude.selected]?.version ?? null);
    if (!this.stateDir || version === null || readAppSettings(this.stateDir).postedHooksLost !== version) return [];
    const text = lang === 'en' ? `Claude Code ${version}: the hook events it was to send itself did not arrive, so they are taken through commands as before.` : `Claude Code ${version}: 직접 보낸 hook이 오지 않아 이전처럼 명령으로 받습니다.`;
    return [{ id: 'ENV_CLAUDE_HOOKS_NOT_POSTED', level: 'info', text, steps: nothingSteps(this.reader(lang)) }];
  }

  async cli(vendor: Vendor, refresh = false, lang: Lang = 'ko'): Promise<CliStatus> {
    return spoken((await this.found(refresh)).facts.clis[vendor], lang);
  }

  /**
   * A CLI as it was found last, however long ago, and looked for only when it never was: for what is
   * asked all the time and has no use for a look of its own at the machine.
   */
  async known(vendor: Vendor): Promise<CliStatus> {
    return spoken((this.cached?.found ?? (await this.found(false))).facts.clis[vendor], 'ko');
  }

  /**
   * The models a new session of this CLI can be given, each with the effort levels it takes. Claude's
   * are its aliases, and every one takes every level. A Codex is asked for its own: the one that
   * would be launched, once for a file and a version. One that has no such list gives none, and the
   * model is typed as before.
   */
  async models(vendor: Vendor): Promise<CliModel[]> {
    if (vendor === 'claude') return CLAUDE_MODEL_ALIASES.map((id) => ({ id, efforts: [...CLAUDE_EFFORTS] }));
    const status = (await this.found(false)).facts.clis.codex;
    const install = status.selected === null ? undefined : status.installs[status.selected];
    if (!install) return [];
    const key = JSON.stringify([install.file, install.args, install.version]);
    const known = this.listed.get(key);
    if (known) return known;
    const asked = codexModels(install).then((models) => {
      // It gave no answer: whoever asks next has it asked again.
      if (models === null) this.listed.delete(key);
      return models ?? [];
    });
    this.listed.set(key, asked);
    return asked;
  }

  /** The permission modes a new session of the CLI takes: Claude's, or those the Codex that would be launched has. */
  async permissionModes(vendor: Vendor): Promise<string[]> {
    if (vendor === 'claude') return [...CLAUDE_PERMISSION_MODES];
    const status = (await this.found(false)).facts.clis.codex;
    const install = status.selected === null ? undefined : status.installs[status.selected];
    return install ? codexPermissionModes(install.version ?? null) : [];
  }

  /** Whether the look that `cli` last told of found this CLI as a script that no node here can run: why none of it starts, though it is installed. */
  async needsNode(vendor: Vendor): Promise<boolean> {
    return (await this.found(false)).facts.clis[vendor].needsNode === true;
  }

  /**
   * Makes this file the one to run for the CLI (null: the one the user's shell
   * runs again), once it is known to be that program: a full path, a file that
   * runs, and a `--version` naming it. Quotes around a pasted path are dropped.
   */
  async choose(vendor: Vendor, file: string | null, lang: Lang = 'ko'): Promise<CliStatus> {
    if (!this.stateDir) throw new CliChoiceError(words('상태 폴더가 없습니다.', 'There is no state folder.'));
    const settings = readAppSettings(this.stateDir);
    if (file === null) delete settings.cli[vendor];
    else {
      const chosen = file.trim().replace(/^"(.*)"$/, '$1');
      if (!path.isAbsolute(chosen)) throw new CliChoiceError(words('전체 경로를 입력하세요.', 'Enter the full path.'));
      const resolved = resolveChosen(chosen, this.where());
      if (!resolved) throw new CliChoiceError(unusable(chosen, this.where()));
      const { version, text } = await identify(resolved);
      if (!version) throw new CliChoiceError(words('버전을 확인하지 못했습니다.', 'Its version could not be read.'));
      if (!PRODUCT[vendor].test(text)) throw new CliChoiceError(words(`${VENDOR_NAMES[vendor]}가 아닙니다. (${text.split('\n')[0]})`, `It is not ${VENDOR_NAMES[vendor]}. (${text.split('\n')[0]})`));
      settings.cli[vendor] = chosen;
    }
    writeAppSettings(this.stateDir, settings);
    // A probe already under way still reads the old choice.
    await this.inflight?.catch(() => undefined);
    return this.cli(vendor, true, lang);
  }

  private found(refresh: boolean): Promise<Found> {
    if (!refresh && this.cached && this.now() - this.cached.at < CACHE_MS) return Promise.resolve(this.cached.found);
    if (this.inflight) return this.inflight;
    this.inflight = this.build().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async build(): Promise<Found> {
    const { node: version, electron } = this.runtime.versions;
    const major = Number(version.split('.')[0]);
    const chosen = this.stateDir ? readAppSettings(this.stateDir).cli : {};
    const where = this.where();
    const [claude, codex] = await Promise.all([probeCli('claude', chosen.claude ?? null, where, this.folders), probeCli('codex', chosen.codex ?? null, where, this.folders)]);
    const facts: Facts = {
      // The Node that runs the servers: a node of the user's, or the desktop app's own, which is Electron's.
      node: { version, major, supported: major >= 18, eol: EOL_MAJORS.has(major), ...(electron ? { electron } : {}) },
      platform: process.platform,
      windowsBuild: windowsBuild(),
      defaultCwd: this.defaultCwd,
      clis: { claude, codex },
    };
    const found = { facts, blocker: claudeHookBlocker() };
    this.cached = { at: this.now(), found };
    return found;
  }
}
