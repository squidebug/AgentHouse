// Since which version the Codex CLI has what AgentHouse uses of it. Each was found by
// looking through its release tags (rust-v0.N.0) for the first that has the code. A user
// keeps the CLI they have: what an older one lacks is left out, never asked for.

/** `thread-id` as an item of the terminal's title (`tui.terminal_title`): how a session says which conversation it is in. */
export const TITLE_THREAD_ID_SINCE = [0, 131, 0];
/** `--no-daemon`: the session works in its own process, not through the background server Codex shares between its windows. */
export const NO_DAEMON_SINCE = [0, 156, 0];
/** The state it reports to its terminal (OSC 7501); an older one says nothing, and only that it runs is known. */
export const STATE_REPORT_SINCE = [0, 163, 0];
