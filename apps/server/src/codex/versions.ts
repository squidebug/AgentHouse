// Since which version the Codex CLI has what AgentHouse uses of it. Each was found by
// looking through its release tags (rust-v0.N.0) for the first that has the code. A user
// keeps the CLI they have: what an older one lacks is left out, never asked for.

/** `thread-id` as an item of the terminal's title (`tui.terminal_title`): how a session says which conversation it is in. */
export const TITLE_THREAD_ID_SINCE = [0, 131, 0];
/** `--no-daemon`: the session works in its own process, not through the background server Codex shares between its windows. */
export const NO_DAEMON_SINCE = [0, 156, 0];
/** The state it reports to its terminal (OSC 7501); an older one says nothing, and only that it runs is known. */
export const STATE_REPORT_SINCE = [0, 163, 0];
/** `approvals_reviewer`: who an approval goes to, the user or a reviewer Codex runs (`auto_review`, before that `guardian_subagent`). */
export const APPROVALS_REVIEWER_SINCE = [0, 115, 0];
/** `--approve-for-me`: its preset Approve for me, approvals that a reviewer of Codex's own decides. */
export const APPROVE_FOR_ME_SINCE = [0, 147, 0];
