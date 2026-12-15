// What the environment check says to do about what it found: the steps of a message, in order, each
// with what it has to copy (a command to run, the file it names). They are made here for whoever
// reads them, a page, the desktop app's window or a terminal, in the two languages the page speaks.
// They name the page's own buttons as its catalogs do (`recheck`, `change`, `shellDefault`,
// `environment` in `apps/web/src/strings/`): a word changed there is changed here.
import path from 'node:path';
import { VENDOR_NAMES, type CliInstall, type EnvCode, type EnvStep, type Vendor } from '@agenthouse/protocol';
import { calledByPowerShell, quotedForBash } from './cli/quote';
import { codexInstallerFolder, npmGlobalFolder } from './cli/resolve';
import type { Lang } from './words';

const isWindows = process.platform === 'win32';

/**
 * How AgentHouse ends and starts where the steps are read: by its commands (the page of
 * `pnpm start`; not every caller knows `start`), from the tray (the desktop app), or not at all
 * (null: the doctor in a terminal, which starts nothing).
 */
export type Restart = { stop: string; start?: string } | 'tray' | null;

/** Who the steps are for. */
export interface Reader {
  lang: Lang;
  restart: Restart;
}

/**
 * How each CLI is installed, as its own documentation puts first for the system: on Windows its
 * installer, a line for PowerShell that needs neither Node.js nor an administrator; elsewhere npm.
 * Claude Code's installer leaves PATH as it is, and Codex's puts its folder on PATH for what
 * starts afterwards: what they installed is found where they put it (`installFolders`).
 * (code.claude.com/docs/en/setup, learn.chatgpt.com/docs/codex/cli and the two scripts, 2026-12-15)
 */
const INSTALL: Record<Vendor, string> = isWindows
  ? { claude: 'irm https://claude.ai/install.ps1 | iex', codex: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"' }
  : { claude: 'npm i -g @anthropic-ai/claude-code', codex: 'npm i -g @openai/codex' };

export const installCommand = (vendor: Vendor): string => INSTALL[vendor];

const PROGRAM: Record<Vendor, string> = { claude: 'claude', codex: 'codex' };
/** What logs a CLI in from a terminal: it opens a browser for the account. */
const LOGIN: Record<Vendor, string> = { claude: 'auth login', codex: 'login' };

/** An install as a terminal can be told of it: the file a shell is given, and whether PATH leads to it. */
type Runs = Pick<CliInstall, 'shim' | 'onPath'>;

/**
 * A command of a CLI as a terminal takes it: by its name where PATH leads to the file that runs
 * (or none runs yet), else by that file, written as PowerShell takes a path to call, or sh (`quote.ts`:
 * whatever the folder is called, the line runs that file and nothing else).
 */
function commandOf(vendor: Vendor, args: string, runs?: Runs): string {
  const rest = args ? ` ${args}` : '';
  if (!runs || runs.onPath) return `${PROGRAM[vendor]}${rest}`;
  return isWindows ? `& ${calledByPowerShell(runs.shim)}${rest}` : `${quotedForBash(runs.shim)}${rest}`;
}

/** The command that logs the CLI in, for the install that runs. */
export const loginCommand = (vendor: Vendor, runs?: Runs): string => commandOf(vendor, LOGIN[vendor], runs);

const pick = (lang: Lang, ko: string, en: string): string => (lang === 'en' ? en : ko);
const code = (text: string, label?: string): EnvCode => (label ? { text, label } : { text });
/** Where a command is typed. Both installers are lines for PowerShell. */
const terminal = (lang: Lang): string => (isWindows ? 'PowerShell' : pick(lang, '터미널', 'a terminal'));
/** Where a file is chosen: the button next to the CLI, which a terminal has to say where to find. */
const underChange = ({ lang, restart }: Reader): string =>
  restart === null ? pick(lang, 'AgentHouse 환경 점검의 변경에서', "under Change in AgentHouse's environment check") : pick(lang, '변경에서', 'under Change');

/**
 * What follows an install: looking again, and what to do when that finds nothing. A server finds
 * a new install where its installer put it; one installed elsewhere it finds by the PATH it was
 * started with, so only a server started afterwards finds it.
 */
function afterInstall({ lang, restart }: Reader): EnvStep {
  if (restart === null) return { text: pick(lang, '설치가 끝나면 새 터미널에서 다시 점검', 'When it is installed, run the check again in a new terminal') };
  if (restart === 'tray') {
    return { text: pick(lang, '설치가 끝나면 다시 확인 · 그대로면 트레이 메뉴에서 종료한 뒤 다시 열기', 'When it is installed, check again · if nothing changes, quit from the tray menu and open AgentHouse again') };
  }
  const { start } = restart;
  return {
    text: pick(
      lang,
      `설치가 끝나면 다시 확인 · 그대로면 Ctrl+C로 끝내고 새 터미널에서 ${start ?? '다시 시작'}`,
      `When it is installed, check again · if nothing changes, end AgentHouse with Ctrl+C and ${start ? `run ${start}` : 'start it'} in a new terminal`,
    ),
  };
}

/** Neither CLI is anywhere: one of them is installed. */
export function noCliSteps(reader: Reader): EnvStep[] {
  const { lang } = reader;
  return [
    {
      text: pick(lang, `${terminal(lang)}에서 둘 중 하나를 설치`, `Install one of the two in ${terminal(lang)}`),
      code: (['claude', 'codex'] as const).map((vendor) => code(INSTALL[vendor], VENDOR_NAMES[vendor])),
    },
    afterInstall(reader),
  ];
}

/** One CLI is not there, and the other is: it is installed by whoever wants it. */
export function missingSteps(vendor: Vendor, reader: Reader): EnvStep[] {
  const { lang } = reader;
  return [{ text: pick(lang, `쓰려면 ${terminal(lang)}에서 설치`, `To use it, install it in ${terminal(lang)}`), code: [code(INSTALL[vendor])] }, afterInstall(reader)];
}

/** It lies where its installer put it, off PATH: the user chooses that file, and it runs. */
export function offPathSteps(files: readonly string[], reader: Reader): EnvStep[] {
  const { lang } = reader;
  return [{ text: pick(lang, `쓰려면 ${underChange(reader)} 이 파일을 고르고 저장`, `To use it, pick this file ${underChange(reader)} and save`), code: files.map((file) => code(file)) }];
}

/** It is installed as a script and no node is there to run it: its own installer puts a program there that needs none. */
export function needsNodeSteps(vendor: Vendor, reader: Reader): EnvStep[] {
  const { lang } = reader;
  // Elsewhere the line that installs it is npm's, which would put the same script there again.
  if (!isWindows) return [{ text: pick(lang, 'node를 PATH에 두고 다시 확인', 'Put a node on PATH, then check again') }];
  return [{ text: pick(lang, `${terminal(lang)}에서 node 없이 실행되는 것을 설치`, `In ${terminal(lang)}, install the one that runs without node`), code: [code(INSTALL[vendor])] }, afterInstall(reader)];
}

/**
 * It is not logged in: the command that opens a browser for it, for the file that runs, named by
 * the account it logs in (Claude's default is the subscription, Codex's the ChatGPT account), and
 * what the same CLI has for an account that is billed another way: Claude's own option for its
 * Console, and Codex itself, which asks on its first screen (its command for a key takes the key
 * from a pipe, and what a shell on Windows puts into a pipe is not the same in every one).
 */
export function loginSteps(vendor: Vendor, runs: Runs | undefined, reader: Reader): EnvStep[] {
  const { lang, restart } = reader;
  const ways =
    vendor === 'claude'
      ? [code(loginCommand('claude', runs), pick(lang, 'Claude 구독', 'Claude subscription')), code(commandOf('claude', `${LOGIN.claude} --console`, runs), pick(lang, 'API 과금 (Console)', 'API billing (Console)'))]
      : [code(loginCommand('codex', runs), pick(lang, 'ChatGPT 계정', 'ChatGPT account')), code(commandOf('codex', '', runs), pick(lang, 'API 키는 첫 화면에서 선택', 'An API key is chosen on its first screen'))];
  const login: EnvStep = { text: pick(lang, `${terminal(lang)}에서 로그인 · 브라우저가 열립니다`, `Log in from ${terminal(lang)} · a browser opens`), code: ways };
  return restart === null ? [login] : [login, { text: pick(lang, '로그인이 끝나면 다시 확인', 'When you are logged in, check again') }];
}

/** The file the user chose cannot run: another is chosen, or the shell's own again. */
export function unusableSteps(reader: Reader): EnvStep[] {
  const { lang } = reader;
  return [{ text: pick(lang, `${underChange(reader)} 다른 파일을 고르거나 셸 기본으로 되돌리기`, `Pick another file ${underChange(reader)}, or go back to Shell default`) }];
}

/** Several installs: the shell's own runs, and another is the user's to choose. */
export function severalSteps(reader: Reader): EnvStep[] {
  const { lang } = reader;
  return [{ text: pick(lang, `다른 것을 쓰려면 ${underChange(reader)} 고르기`, `To use another, pick it ${underChange(reader)}`) }];
}

/** A setting keeps Claude's hooks away: the file that has it, and who can change it. */
export function hookSteps(blocker: { by: 'managed' | 'user'; file: string; key: string }, { lang }: Reader): EnvStep[] {
  const text =
    blocker.by === 'managed'
      ? pick(lang, `관리자가 둔 설정입니다 (${blocker.key}) · 풀려면 관리자에게 요청`, `Set by an administrator (${blocker.key}) · ask them to lift it`)
      : pick(lang, `이 파일에서 ${blocker.key}를 지우거나 false로 바꾼 뒤 다시 확인`, `In this file, remove ${blocker.key} or set it to false, then check again`);
  return [{ text, code: [code(blocker.file)] }];
}

/** The session host is to start anew: its sessions end with it, so what they do is finished first. */
export function hostSteps(sessions: 'own' | 'older', { lang, restart }: Reader): EnvStep[] {
  const first: EnvStep = {
    text:
      sessions === 'own'
        ? pick(lang, '하던 일을 마무리 · 실행 중인 세션은 끝납니다', 'Finish what is under way · the running sessions end')
        : pick(lang, '그 세션에서 하던 일을 마무리 · 함께 끝납니다', 'Finish what is under way in its sessions · they end with it'),
  };
  if (restart === null) return [first];
  if (restart === 'tray') return [first, { text: pick(lang, '트레이 메뉴에서 모두 끝낸 뒤 다시 열기', 'End everything from the tray menu, then open AgentHouse again') }];
  return [first, { text: pick(lang, '터미널에서 끝내고 다시 시작', 'End it from a terminal and start it again'), code: [code(restart.stop), ...(restart.start ? [code(restart.start)] : [])] }];
}

/**
 * How a Codex is brought up to date, where its folder says how it was installed: in the one its own
 * installer uses, by that installer again, which updates what it put there; in npm's own, by npm.
 * A file anywhere else is the user's own doing, and no command is offered for it.
 */
function codexUpdate(shim: string, env: NodeJS.ProcessEnv): string | null {
  const folder = path.dirname(shim).toLowerCase();
  if (folder === codexInstallerFolder(env)?.toLowerCase()) return INSTALL.codex;
  if (folder === npmGlobalFolder(env)?.toLowerCase()) return 'npm install -g @openai/codex';
  return null;
}

/** A Codex from before it told its state: a newer one tells it, and the terminal works either way. */
export function codexUpdateSteps(runs: Runs | undefined, { lang }: Reader, env: NodeJS.ProcessEnv = process.env): EnvStep[] {
  const update = runs ? codexUpdate(runs.shim, env) : null;
  return [{ text: pick(lang, '올리면 보입니다 · 지금도 터미널은 그대로 쓸 수 있습니다', 'Updating it shows them · the terminal works as it is'), ...(update ? { code: [code(update)] } : {}) }];
}

/** A Node past its support runs the servers: nothing has to be done, and it is the user's to change. */
export function oldNodeSteps({ lang }: Reader): EnvStep[] {
  return [{ text: pick(lang, '그대로 쓸 수 있습니다 · 바꾸려면 Node.js LTS를 설치한 뒤 AgentHouse를 다시 시작', 'It works as it is · to change it, install Node.js LTS and start AgentHouse again') }];
}

/** Hook events come through commands again: that is how they came before, and nothing is to be done. */
export function nothingSteps({ lang }: Reader): EnvStep[] {
  return [{ text: pick(lang, '할 일 없음 · 상태는 그대로 보입니다', 'Nothing to do · status shows as before') }];
}
