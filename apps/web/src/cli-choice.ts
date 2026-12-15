import {
  CLAUDE_EFFORTS,
  CLAUDE_MODEL_ALIASES,
  CODEX_EFFORTS,
  CODEX_PERMISSION_MODES,
  CODEX_PERMISSION_NAMES,
  VENDOR_NAMES,
  type CliModel,
  type CliStatus,
  type CodexPermissionMode,
  type EnvMessage,
  type EnvReport,
  type SessionVendor,
  type Vendor,
} from '@agenthouse/protocol';
import { t } from './strings';

/**
 * What the new-session window offers for a CLI: models to pick from (another can be typed), and the
 * effort levels for the model that stands in its field. Claude's are the same whatever the model. A
 * Codex lists its own (`listed`, what the server read of the one that would be launched): a model
 * of that list has its levels, and any other, or none, the levels every listed model takes, so that
 * what is picked can run. A Codex that lists nothing has the levels known of every Codex.
 */
export function launchChoices(vendor: Vendor, listed: readonly CliModel[], model: string): { models: string[]; efforts: readonly string[] } {
  if (vendor === 'claude') return { models: [...CLAUDE_MODEL_ALIASES], efforts: CLAUDE_EFFORTS };
  if (!listed.length) return { models: [], efforts: CODEX_EFFORTS };
  const models = listed.map((one) => one.id);
  const chosen = listed.find((one) => one.id === model.trim());
  if (chosen) return { models, efforts: chosen.efforts };
  // One that takes no level at all says nothing of the levels the others share.
  const leveled = listed.filter((one) => one.efforts.length);
  return { models, efforts: leveled.length ? leveled[0]!.efforts.filter((level) => leveled.every((one) => one.efforts.includes(level))) : [] };
}

/** How the page names a permission mode: Codex's as Codex names its presets, Claude's as they are. */
export function permissionName(vendor: SessionVendor, mode: string): string {
  return vendor === 'codex' && (CODEX_PERMISSION_MODES as readonly string[]).includes(mode) ? CODEX_PERMISSION_NAMES[mode as CodexPermissionMode] : mode;
}

/** The Codex a launch would run, as the environment check found it: what it lists is asked for again when this is another. */
export function launchedKey(env: EnvReport | null, vendor: Vendor): string {
  const status = env?.clis[vendor];
  const install = status && status.selected !== null ? status.installs[status.selected] : undefined;
  return install ? [install.file, ...install.args, install.version ?? ''].join('\n') : '';
}

/** Radio values of the executable dialog: follow PATH, a typed file, or `install:<index>`. */
export const SHELL = 'shell';
export const CUSTOM = 'custom';

/**
 * Where the dialog starts: the file chosen (one of those on PATH, or typed), else
 * the shell's. The first install on PATH is the shell's, so choosing it is shown
 * as following PATH; a chosen file that cannot run is shown typed, to correct.
 */
export function initialChoice(status: CliStatus): { value: string; custom: string } {
  if (!status.chosen) return { value: SHELL, custom: '' };
  const install = status.selected === null ? undefined : status.installs[status.selected];
  if (install?.onPath) return { value: status.selected === firstOnPath(status) ? SHELL : `install:${status.selected}`, custom: '' };
  return { value: CUSTOM, custom: status.chosen };
}

/** The path to save for a radio value: null to follow PATH again. */
export function chosenPath(status: CliStatus, value: string, custom: string): string | null {
  if (value === SHELL) return null;
  if (value === CUSTOM) return custom.trim();
  return status.installs[Number(value.slice('install:'.length))]?.shim ?? null;
}

export function firstOnPath(status: CliStatus): number {
  return status.installs.findIndex((install) => install.onPath);
}

/**
 * What a CLI's row says when none of it can start: that it is not installed, or that it is, as a
 * script with no node to run it. The environment check knows which, and says the second in a message.
 */
export function missingLabel(env: EnvReport, vendor: Vendor): string {
  return env.messages.some((message) => message.id === `ENV_${vendor.toUpperCase()}_NEEDS_NODE`) ? t.needsNode : t.notInstalled;
}

/** What the start screen lists: errors and warnings. Notes (no Codex, an old Node) stay in the environment check. */
export function startupIssues(env: EnvReport): EnvMessage[] {
  return env.messages.filter((message) => message.level !== 'info');
}

/** What tells an issue from the ones the user went on past before: which it is and what it says. */
export const issueKey = (message: EnvMessage) => `${message.id}\n${message.text}`;

/**
 * Whether the start screen stops. At an error, always. At a warning, only the
 * first time: one the user went on past (`passed`, the keys kept from then) may
 * be one they cannot or will not fix, like a CLI they do not log in to.
 */
export function stopsStartup(env: EnvReport, passed: readonly string[]): boolean {
  return startupIssues(env).some((message) => message.level === 'error' || !passed.includes(issueKey(message)));
}

/**
 * An issue as one line of the start screen: a short label (the server's
 * sentence otherwise), the CLI it is about, and whether 변경 fixes it.
 */
export function describeIssue(message: EnvMessage): { label: string; vendor: Vendor | null; change: boolean } {
  const match = /^ENV_(CLAUDE|CODEX)_(.+)$/.exec(message.id);
  const vendor = match ? (match[1]!.toLowerCase() as Vendor) : null;
  const cli = vendor ? VENDOR_NAMES[vendor] : '';
  const kind = match?.[2] ?? message.id;
  const labels: Record<string, string> = {
    ENV_NO_CLI: t.issue.noCli,
    CHOSEN_UNUSABLE: t.issue.fileUnusable(cli),
    NOT_LOGGED_IN: t.issue.loggedOut(cli),
    HOOKS_BLOCKED: t.issue.hooksBlocked,
    HOOKS_DISABLED: t.issue.hooksOff,
    ENV_HOST_OUTDATED: t.issue.hostOutdated,
    ENV_HOST_OLDER_VERSION: t.issue.hostOlder,
  };
  return { label: labels[kind] ?? message.text, vendor, change: kind === 'CHOSEN_UNUSABLE' };
}
