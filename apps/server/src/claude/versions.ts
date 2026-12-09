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
/**
 * Hooks of type "http": Claude posts an event to an address itself, and no program is started for
 * it. As checked on 2.1.337: they are taken from --settings, sent to a loopback address with the
 * headers as written (also with a proxy in the environment), waited for, and an empty 204 is an
 * answer; none is sent for SessionStart. Claude has had them since 2.1.63, and its changelog says
 * that until 2.1.340 some computers refused them at localhost: where they do not come, that is
 * noticed and the next session is given commands again (`host/observer.ts`, `web/manager.ts`).
 */
export const HTTP_HOOKS_SINCE = [2, 1, 337];

export { versionAtLeast } from '../shared/version';
