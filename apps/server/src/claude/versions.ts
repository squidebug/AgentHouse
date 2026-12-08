// Since which version Claude Code has what AgentHouse uses of it. A user keeps
// the CLI they have: what an older one lacks is left out, never asked for.

/** `claude agents --json` (lists sessions as idle, busy or waiting) arrived in 2.1.145. */
export const AGENTS_JSON_SINCE = [2, 1, 145];
/**
 * The sub-agent status line (each sub-agent's model and tokens), first checked on
 * 2.1.322; older versions may have it too, but an unknown settings key is not risked.
 */
export const SUBAGENT_STATUS_LINE_SINCE = [2, 1, 322];
/**
 * A hook that names the shell its command is written for (`shell`: bash or powershell), first
 * checked on 2.1.331; an older version runs it with the shell it would pick anyway.
 */
export const HOOK_SHELL_SINCE = [2, 1, 331];

export { versionAtLeast } from '../shared/version';
