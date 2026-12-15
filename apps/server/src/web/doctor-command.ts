// `agenthouse doctor`: the app's environment check in the terminal, without
// starting anything, plus what matters before the app can come up at all
// (node-pty, the state folder, the port). It changes nothing and reads no
// credentials: logins are asked of the CLIs themselves.
import { createRequire } from 'node:module';
import net from 'node:net';
import { VENDOR_NAMES, type CliStatus, type EnvMessage, type EnvReport, type EnvStep } from '@agenthouse/protocol';
import { gitBashPath } from '../claude/settings';
import { AGENTS_JSON_SINCE, HTTP_HOOKS_SINCE, SUBAGENT_STATUS_LINE_SINCE, versionAtLeast } from '../claude/versions';
import { hostBuildId } from '../shared/build';
import { readAppSettings } from './app-settings';
import { commandShell, postedHooksBlocker } from './cli/launch';
import { EnvService } from './doctor';
import { hostSteps, installCommand, loginCommand, type Reader } from './env-steps';
import { hostSummary, olderHosts } from './host-client';
import { webServerAnswering } from './instance';
import { stateDirProblem } from './state-dir';

export type CheckLevel = 'ok' | 'info' | 'warn' | 'error';

export interface Check {
  level: CheckLevel;
  label: string;
  detail: string;
  /** What fixes it, to copy. */
  command?: string;
  /** What to do about it, in order, as the environment check says it: printed in place of the command. */
  steps?: EnvStep[];
}

export interface DoctorOptions {
  stateDir: string;
  /** The port the web server takes when it is free. */
  port: number;
  /** Ends the session host: `pnpm stop`. */
  stopCommand: string;
  /** Starts AgentHouse again after that: `pnpm start`. */
  startCommand?: string;
  /** Puts AgentHouse's own dependencies back, node-pty among them. */
  installCommand: string;
}

const MARK: Record<CheckLevel, string> = { ok: '✓', info: '·', warn: '⚠', error: '✗' };

// Terminal columns: Hangul and other wide characters take two.
const columns = (text: string) => [...text].reduce((sum, char) => sum + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿＀-｠]/.test(char) ? 2 : 1), 0);

/** What to do about a check, under its line: the steps by their numbers (one alone is no list), each with what it has to copy; else the one command. */
function fixLines(check: Check): string[] {
  if (!check.steps?.length) return check.command ? [`    → ${check.command}`] : [];
  const numbered = check.steps.length > 1;
  return check.steps.flatMap((step, index) => [`    ${numbered ? `${index + 1}.` : '→'} ${step.text}`, ...(step.code ?? []).map((one) => `       ${one.label ? `${one.label}: ` : ''}${one.text}`)]);
}

/** The checks as lines for a terminal, a fix under the line it fixes, and a last line that sums them up. */
export function formatChecks(checks: Check[]): string {
  const width = Math.max(...checks.map((check) => columns(check.label)));
  const lines = checks.flatMap((check) => [`${MARK[check.level]} ${check.label}${' '.repeat(width - columns(check.label))}  ${check.detail}`, ...fixLines(check)]);
  const errors = checks.filter((check) => check.level === 'error').length;
  const warnings = checks.filter((check) => check.level === 'warn').length;
  const summary = errors ? `문제 ${errors}개${warnings ? ` · 주의 ${warnings}개` : ''}` : warnings ? `실행할 수 있음 · 주의 ${warnings}개` : '실행할 수 있음';
  return `${lines.join('\n')}\n\n${summary}\n`;
}

/** What the environment check said to do about one thing, by its id: the steps, or its one command, or nothing. */
function fixOf(messages: readonly EnvMessage[], id: string): Pick<Check, 'command' | 'steps'> {
  const said = messages.find((message) => message.id === id);
  return said?.steps?.length ? { steps: said.steps } : said?.command ? { command: said.command } : {};
}

/**
 * With neither CLI nothing runs. Said when the environment check says it, and with what it says to
 * do: it knows whether installing is what helps (not where a CLI is there and cannot start).
 */
export function noCliCheck(messages: readonly EnvMessage[]): Check[] {
  const none = messages.find((message) => message.id === 'ENV_NO_CLI');
  return none ? [{ level: 'error', label: 'CLI', detail: none.text, ...fixOf(messages, 'ENV_NO_CLI') }] : [];
}

/** What is said of one CLI. `messages`: what the environment check said, which alone knows why a CLI that is there cannot start. */
export function cliChecks(status: CliStatus, other: CliStatus, messages: readonly EnvMessage[] = []): Check[] {
  const name = VENDOR_NAMES[status.vendor];
  const id = status.vendor.toUpperCase();
  // Chosen in the environment check, and gone or not a program now: nothing of this CLI launches.
  const unusable: Check[] = status.chosenError ? [{ level: 'error', label: name, detail: `지정한 파일을 쓸 수 없음: ${status.chosenError} · ${status.chosen}`, ...fixOf(messages, `ENV_${id}_CHOSEN_UNUSABLE`) }] : [];
  if (!status.installs.length && !status.chosenError) {
    // AgentHouse runs what the user's shell would; this one the shell does not find either. A line
    // for each file, and under the last what to do about them, without the files it would name again.
    // A note while the other CLI starts, as the environment check has it.
    const said = messages.find((message) => message.id === `ENV_${id}_OFF_PATH`);
    const level = said?.level === 'info' ? 'info' : 'warn';
    const choose = said?.steps?.map(({ text }) => ({ text }));
    const elsewhere = status.offPath.map((file, index): Check => ({ level, label: name, detail: `PATH 밖에 있어 쓰지 않음 · ${file}`, ...(choose && index === status.offPath.length - 1 ? { steps: choose } : {}) }));
    // There, as a script that no node here can run: said as the environment check says it, with no command that would install it.
    const nodeless = messages.find((message) => message.id === `ENV_${id}_NEEDS_NODE`);
    if (nodeless) return [{ level: 'warn', label: name, detail: nodeless.text, ...fixOf(messages, nodeless.id) }, ...elsewhere];
    if (elsewhere.length) return elsewhere;
    // With neither CLI, one line says so for both.
    return other.installs.length ? [{ level: 'info', label: name, detail: '없음', command: installCommand(status.vendor), ...fixOf(messages, `ENV_${id}_MISSING`) }] : [];
  }
  return [
    ...unusable,
    ...status.installs.map((install, index): Check => {
      const version = install.version ?? '버전 확인 못 함';
      if (index !== status.selected) return { level: 'info', label: name, detail: `${version} · 쓰지 않음 · ${install.shim}` };
      const how = status.chosen ? '지정함 · ' : '';
      if (status.loggedIn === false) return { level: 'warn', label: name, detail: `${version} · ${how}로그인 안 됨 · ${install.shim}`, command: loginCommand(status.vendor, install), ...fixOf(messages, `ENV_${id}_NOT_LOGGED_IN`) };
      return { level: 'ok', label: name, detail: `${version} · ${how}${status.loggedIn ? '로그인됨' : '로그인 확인 못 함'} · ${install.shim}` };
    }),
  ];
}

/** What an older Claude Code turns off (features are gated by version, the terminal works either way). */
function claudeFeatureChecks(status: CliStatus): Check[] {
  const version = status.selected === null ? null : (status.installs[status.selected]?.version ?? null);
  if (!version) return [];
  const checks: Check[] = [];
  if (!versionAtLeast(version, AGENTS_JSON_SINCE)) {
    checks.push({ level: 'warn', label: 'Claude Code', detail: `${version}: Esc·대화상자 다시 확인 없음 (2.1.145 이상)`, command: 'claude update' });
  }
  if (!versionAtLeast(version, SUBAGENT_STATUS_LINE_SINCE)) {
    checks.push({ level: 'info', label: 'Claude Code', detail: `${version}: 서브에이전트 모델·토큰 없음 (2.1.322 이상)`, command: 'claude update' });
  }
  if (!versionAtLeast(version, HTTP_HOOKS_SINCE)) {
    checks.push({ level: 'info', label: 'Claude Code', detail: `${version}: hook마다 셸을 띄움 (${HTTP_HOOKS_SINCE.join('.')} 이상은 직접 보냄)`, command: 'claude update' });
  }
  return checks;
}

/** Why a session's hook events come through commands and are not posted by Claude itself, in a few words; none for a Claude that is too old for it, which has its own line. */
const NOT_POSTED: Record<'version' | 'lost' | 'policy' | 'proxy', string> = {
  version: '',
  lost: ' · 직접 보낸 hook이 오지 않아 명령으로 받음',
  policy: ' · allowedHttpHookUrls 설정이 있어 명령으로 받음',
  proxy: ' · 프록시 설정이 있어 명령으로 받음',
};

function hookCheck(report: EnvReport, stateDir: string): Check {
  const problem = report.messages.find((m) => ['ENV_CLAUDE_HOOKS_BLOCKED', 'ENV_CLAUDE_HOOKS_DISABLED'].includes(m.id));
  if (problem) return { level: 'warn', label: 'hook', detail: problem.text, ...fixOf(report.messages, problem.id) };
  // The shell Claude runs a command with here: the one the relay's command line is written for.
  const shell = process.platform !== 'win32' ? 'sh' : commandShell() === 'bash' ? `Git Bash · ${gitBashPath()}` : 'PowerShell';
  // Which way a session started in this folder would get its events: posted by Claude itself, or through the shell.
  const { claude } = report.clis;
  const version = claude.selected === null ? null : (claude.installs[claude.selected]?.version ?? null);
  const blocker = postedHooksBlocker(version, report.defaultCwd, readAppSettings(stateDir).postedHooksLost ?? null);
  return { level: 'ok', label: 'hook', detail: blocker === null ? `Claude가 직접 보냄 · 시작과 상태줄은 ${shell}` : `${shell}${NOT_POSTED[blocker]}` };
}

function windowsCheck(build: number | null): Check[] {
  if (build === null) return [];
  if (build < 17763) return [{ level: 'error', label: 'Windows', detail: `빌드 ${build}: ConPTY 없음 (1809, 빌드 17763 이상)` }];
  if (build < 21376) return [{ level: 'warn', label: 'Windows', detail: `빌드 ${build}: 창 크기를 바꾸면 줄을 다시 맞추지 못함 (빌드 21376 이상)` }];
  return [{ level: 'ok', label: 'Windows', detail: `빌드 ${build}` }];
}

function nodePtyCheck(installCommand: string): Check {
  try {
    createRequire(import.meta.url)('node-pty');
    return { level: 'ok', label: 'node-pty', detail: '불러옴' };
  } catch (error) {
    return { level: 'error', label: 'node-pty', detail: `불러오지 못함: ${String((error as Error).message).split('\n')[0]}`, command: installCommand };
  }
}

/** Whether something already listens on the port (127.0.0.1). */
function portTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(true));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(false)));
  });
}

async function hostChecks(options: DoctorOptions): Promise<Check[]> {
  const checks: Check[] = [];
  // A host that is to start anew is ended and started by AgentHouse's commands, after what its sessions do.
  const reader: Reader = { lang: 'ko', restart: { stop: options.stopCommand, ...(options.startCommand ? { start: options.startCommand } : {}) } };
  const host = await hostSummary(options.stateDir);
  if (!host) checks.push({ level: 'info', label: '세션 호스트', detail: '실행 중 아님 · 시작할 때 띄움' });
  else if (host.build !== hostBuildId()) {
    checks.push({ level: 'warn', label: '세션 호스트', detail: `이전 코드로 실행 중 · 세션 ${host.running}개 · 다시 시작하면 끝남`, command: options.stopCommand, steps: hostSteps('own', reader) });
  } else checks.push({ level: 'ok', label: '세션 호스트', detail: `실행 중 · 세션 ${host.running}개` });
  const older = await olderHosts(options.stateDir);
  if (older) checks.push({ level: 'warn', label: '세션 호스트', detail: `이전 버전 ${older}개 실행 중 · 그 세션은 보이지 않음`, command: options.stopCommand, steps: hostSteps('older', reader) });

  const web = await webServerAnswering(options.stateDir);
  if (web) checks.push({ level: 'ok', label: '웹 서버', detail: `실행 중 · ${web.url}` });
  else if (await portTaken(options.port)) checks.push({ level: 'warn', label: '웹 서버', detail: `포트 ${options.port}을 다른 프로그램이 씀 · 다른 포트로 엶` });
  else checks.push({ level: 'info', label: '웹 서버', detail: `실행 중 아님 · 포트 ${options.port} 비어 있음` });
  return checks;
}

/** Every check, in the order a user would fix them. */
export async function runChecks(options: DoctorOptions): Promise<Check[]> {
  const report = await new EnvService(process.cwd(), undefined, options.stateDir).report(true);
  const { claude, codex } = report.clis;
  const checks: Check[] = [];

  const node = report.node;
  const which = node.electron ? `${node.version} · Electron ${node.electron}` : node.version;
  checks.push(node.eol ? { level: 'warn', label: 'Node.js', detail: `${which} · 보안 지원이 끝난 버전`, ...fixOf(report.messages, 'ENV_NODE_EOL') } : { level: 'ok', label: 'Node.js', detail: which });
  checks.push(nodePtyCheck(options.installCommand));
  checks.push(...windowsCheck(report.windowsBuild));

  checks.push(...noCliCheck(report.messages));
  for (const [status, other] of [
    [claude, codex],
    [codex, claude],
  ] as const) {
    checks.push(...cliChecks(status, other, report.messages));
    if (status.vendor === 'claude' && status.installs.length) checks.push(...claudeFeatureChecks(status), hookCheck(report, options.stateDir));
  }

  const folder = await stateDirProblem(options.stateDir, false);
  checks.push(folder ? { level: 'error', label: '상태 폴더', detail: `${folder} · ${options.stateDir}` } : { level: 'ok', label: '상태 폴더', detail: options.stateDir });
  checks.push(...(await hostChecks(options)));
  return checks;
}

/** Prints the checks (or JSON); the exit code is 1 when something keeps AgentHouse from running. */
export async function doctor(options: DoctorOptions & { json: boolean }): Promise<number> {
  const checks = await runChecks(options);
  const ok = !checks.some((check) => check.level === 'error');
  process.stdout.write(options.json ? `${JSON.stringify({ ok, checks }, null, 2)}\n` : formatChecks(checks));
  return ok ? 0 : 1;
}
