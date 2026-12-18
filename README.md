# AgentHouse

English · [한국어](README.ko.md)

A local web console that runs several Claude Code and Codex CLI sessions side by side in real terminals and shows, at a glance, what each one is doing. It opens in a browser tab or as a desktop app.

![The workspace: the session tree on the left, one session's conversation in the middle, another session's terminal on the right](screenshots/workspace.png)

## Features

### Workspace

- **Real terminals**: your installed Claude Code or Codex CLI, as it is, signed in with your own account. As in Windows Terminal, `Ctrl+C` copies a selection and `Ctrl+V` pastes.
- **Tabs and free splits**: a pane holds several sessions as tabs, and the room splits into up to six panes, side by side or one above the other. Drag a session to place it, and the gap between two panes to resize them.
- **Session tree**: each session shows whether it is working, waiting for an approval or idle, and under it what it started: sub-agents, background commands and scheduled prompts (`/loop`).
- **Conversation view**: instead of the terminal, the prompts, replies, tool calls and sub-agents, with model, effort and tokens per turn.
- **Flow view**: when a session and each of its sub-agents worked, as bars over time.
- **Message box**: Korean-safe typing, and one message to several sessions at once (drag them onto it; `Enter` sends, `Shift+Enter` makes a new line). A session waiting for an approval or an answer is skipped, so a message never answers a dialog.
- **Grouping and delegation**: put a session under another one, or hand one session's reply to another as work and get the answer back.
- **Sessions that outlive the server**: they keep running while the server restarts, and an ended session resumes where its conversation stopped.

### Dashboard

![The dashboard: a card for each session, in the order waiting for you, working, scheduled, idle](screenshots/dashboard.png)

Every session as a card, by what it is doing: waiting for you, working, on a schedule, idle, ended. A card says how long the session has been so, what it was last asked and answered, what runs in it now, and its folder, model, effort and context.

### Graph

![The graph: lines from each session to its sub-agents, its background commands and the session it delegated to](screenshots/graph.png)

Draws what runs under which session. Map is a tree of sessions, sub-agents, background commands and scheduled prompts tied by lines (an arrow for a delegation, a dashed line for a group). Flow lays out when every session worked, on one sheet.

### Usage

![Usage: the 5-hour window, the weekly window and what each day took, over the last seven days](screenshots/usage.png)

The Claude plan's 5-hour and weekly windows and what each day took, over the last seven days, as graphs or as a table, with where the week is heading at the pace so far.

### Desktop app (Windows)

The same page in a window of its own instead of a browser tab. The servers and the sessions are the same.

- **Keys for the terminal**: `Ctrl+W`, `Ctrl+T`, `Ctrl+R`, `F5` and the other keys a browser keeps for itself go to the terminal.
- **Stays in the tray**: with its window closed it still announces the sessions waiting for you, and its tray icon carries a dot while some wait. With the window open, the taskbar icon shows how many. Quitting it leaves the sessions running.
- **No Node.js needed**: the servers and the session host run on the runtime inside the app, which packs into one folder.

### Also

- **Sessions started elsewhere**: a Claude Code session started in a terminal or an editor shows too, marked External, read-only.
- **Notifications**: the bell at the top counts the sessions waiting for you, and a browser notification comes while the tab is in the background. Finished work can be announced as well.
- **Skills and memory**: a folder's skills, CLAUDE.md and memory notes, listed and edited.
- **Environment check**: at the start it checks the CLI, its login and the hooks, and says what to do when something is wrong.
- **Korean and English, light and dark**

## How it works

- Runs only on your machine (`127.0.0.1`), behind a one-time login address, a Host allowlist and an Origin check.
- Uses the CLI exactly as installed: no reinstall, no PATH changes.
- Never reads credential files and never proxies model traffic.
- Observes a Claude Code session through hooks and a status line passed to that session alone with `--settings`. Your settings files are not changed.
- Observes a Codex CLI session through what Codex tells its terminal and the conversation file it keeps. It is given no hook, and its settings files are not changed either.

## Run

Needs Node.js 20.19+ or 22.12+, pnpm, and Claude Code or the Codex CLI, installed and logged in.

```sh
pnpm install
pnpm build
pnpm start   # prints a login address and opens it in the browser
pnpm stop    # ends every session and the session host

pnpm desktop        # opens the desktop app instead of the browser (Windows)
pnpm desktop:pack   # packs it into a folder that runs without Node.js: apps/desktop/out
```

For Windows only: built and checked on Windows 11. macOS and Linux are not supported. A Codex CLI session shows its status, conversation and sub-agents, takes messages and delegated work, can be resumed, and starts in a mode of Codex's own `/permissions`; its AGENTS.md files and skills open under Skills and Memory (checked with Codex CLI 0.174.0 on Windows, signed in with an API key). Plan usage is shown for Claude Code only.

The screenshots show the made-up sessions of the UI check, with the page in Korean (English is a button in the top bar). The sessions named `ui-…` or `Fake` run a stand-in agent used for testing.

Working on the code: see [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE). AgentHouse is an independent project. It is not affiliated with or endorsed by Anthropic or OpenAI. "Claude Code" and "Codex" are used only to describe compatibility.
