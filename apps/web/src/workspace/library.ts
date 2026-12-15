// Skills and memory are the user's and a folder's, not a session's: every
// session (and sub-agent) of a folder shares them. Each CLI keeps its own
// (Claude Code: CLAUDE.md and `.claude`; Codex: AGENTS.md and its skill
// folders), so a folder both run in has an entry for each. Kept free of React
// so it can be tested directly.
import { VENDOR_NAMES, type SessionInfo } from '@agenthouse/protocol';
import { folderName } from './tree';

/** Whose notes a session reads: Codex's, or Claude's (the test double stands in for Claude Code). */
export type NotesOf = 'claude' | 'codex';
export const notesOf = (vendor: SessionInfo['vendor']): NotesOf => (vendor === 'codex' ? 'codex' : 'claude');

export interface LibraryFolder {
  /** Tells it from the others: its folder, and whose notes. */
  key: string;
  cwd: string;
  cli: NotesOf;
  /** The folder's own name, as the tree heads its sessions with; with the CLI's name where both CLIs run there. */
  label: string;
  /** The session the folder's skills and memory are read through: its latest with a conversation, else its latest. */
  sessionId: string;
  /** The skills and commands the folder's sessions ran, by name. */
  used: string[];
}

/** The folders sessions run in, an entry for each CLI there, in the order the sessions are listed. */
export function libraryFolders(sessions: SessionInfo[]): LibraryFolder[] {
  const byFolder = new Map<string, SessionInfo[]>();
  const clis = new Map<string, Set<NotesOf>>();
  for (const session of sessions) {
    const cli = notesOf(session.vendor);
    const key = `${cli}:${session.cwd}`;
    byFolder.set(key, [...(byFolder.get(key) ?? []), session]);
    clis.set(session.cwd, new Set([...(clis.get(session.cwd) ?? []), cli]));
  }
  return [...byFolder].map(([key, list]) => {
    const { cwd, vendor } = list[0]!;
    const cli = notesOf(vendor);
    const latest = (candidates: SessionInfo[]) => [...candidates].sort((a, b) => b.startedAt - a.startedAt)[0];
    const talked = list.filter((session) => session.transcripts.length > 0);
    // One of AgentHouse's own first: a session only watched names its transcript before it is written.
    const through = latest(talked.filter((session) => !session.external)) ?? latest(talked) ?? latest(list)!;
    const label = clis.get(cwd)!.size > 1 ? `${folderName(cwd)} · ${VENDOR_NAMES[cli]}` : folderName(cwd);
    return { key, cwd, cli, label, sessionId: through.id, used: [...new Set(list.flatMap((session) => session.invoked))] };
  });
}

/** The folder to show first: the one of the session the user is at (its CLI's, where both run there), else the first. */
export function startFolder(folders: LibraryFolder[], cwd: string | undefined, vendor?: SessionInfo['vendor']): LibraryFolder | undefined {
  const cli = vendor === undefined ? undefined : notesOf(vendor);
  return folders.find((folder) => folder.cwd === cwd && (cli === undefined || folder.cli === cli)) ?? folders.find((folder) => folder.cwd === cwd) ?? folders[0];
}
