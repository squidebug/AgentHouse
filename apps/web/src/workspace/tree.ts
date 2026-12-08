// The session tree: folders, sessions at the top, and the sessions the user
// placed under them. Kept free of React so it can be tested directly.
import type { SessionInfo, SessionLink } from '@agenthouse/protocol';

export interface SessionNode {
  session: SessionInfo;
  /** What places it under its parent; null at the top. */
  link: SessionLink | null;
  /** Sessions placed under it, in the order they started. */
  children: SessionNode[];
}

export interface FolderGroup {
  cwd: string;
  label: string;
  nodes: SessionNode[];
}

export function folderName(cwd: string): string {
  return cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;
}

/** The links that hold: both sessions listed, one level deep. */
export function validLinks(sessions: SessionInfo[], links: SessionLink[]): Map<string, SessionLink> {
  const ids = new Set(sessions.map((s) => s.id));
  const byChild = new Map(links.filter((l) => l.childId !== l.parentId && ids.has(l.childId) && ids.has(l.parentId)).map((l) => [l.childId, l]));
  // A parent placed under another session would nest deeper than the tree shows: its children go to the top.
  for (const link of [...byChild.values()]) if (byChild.has(link.parentId)) byChild.delete(link.childId);
  return byChild;
}

/** Which session each placed session sits under. */
export function parentsOf(sessions: SessionInfo[], links: SessionLink[]): Record<string, string> {
  return Object.fromEntries([...validLinks(sessions, links).values()].map((l) => [l.childId, l.parentId]));
}

/** The same, for the sessions delegated under another (they can be handed work). */
export function delegatesOf(sessions: SessionInfo[], links: SessionLink[]): Record<string, string> {
  return Object.fromEntries([...validLinks(sessions, links).values()].filter((l) => l.kind === 'delegate').map((l) => [l.childId, l.parentId]));
}

/** What a session can be placed under: one at the top that AgentHouse runs itself. In the order the tree lists them. */
export function topSessions(sessions: SessionInfo[], links: SessionLink[]): SessionInfo[] {
  return sessionTree(sessions, links)
    .flatMap((group) => group.nodes.map((node) => node.session))
    .filter((session) => !session.external);
}

/** The same session in the same place, with the same sessions under it: a row of the tree has nothing to draw again. */
export const sameNode = (a: SessionNode, b: SessionNode): boolean =>
  a.session === b.session &&
  a.link?.parentId === b.link?.parentId &&
  a.link?.kind === b.link?.kind &&
  a.children.length === b.children.length &&
  a.children.every((child, i) => sameNode(child, b.children[i]!));

/**
 * Sessions at the top, grouped by working folder in the order they started,
 * each with the sessions placed under it (whatever their folder).
 */
export function sessionTree(sessions: SessionInfo[], links: SessionLink[]): FolderGroup[] {
  const placed = validLinks(sessions, links);
  const nodes = new Map(sessions.map((session) => [session.id, { session, link: placed.get(session.id) ?? null, children: [] as SessionNode[] }]));
  const groups = new Map<string, SessionNode[]>();
  for (const node of nodes.values()) {
    const parent = node.link ? nodes.get(node.link.parentId) : undefined;
    if (parent) parent.children.push(node);
    else groups.set(node.session.cwd, [...(groups.get(node.session.cwd) ?? []), node]);
  }
  return [...groups].map(([cwd, list]) => ({ cwd, label: folderName(cwd), nodes: list }));
}

/** The tree with its ended sessions put away in one row at its foot. */
export interface EndedFold {
  /** The folders, without what is put away. */
  folders: FolderGroup[];
  /** What that row lists under itself, by folder: nothing while it is shut. */
  under: FolderGroup[];
  /** How many sessions the row stands for: those it lists, or those it hides. None, and there is no row. */
  count: number;
  /** Those of them no pane shows: what "remove all" takes off the list. */
  unused: SessionInfo[];
}

/**
 * Ended sessions stay listed until removed and would bury the running ones: those at the top with
 * nothing under them are put away in one row at the foot of the tree, like finished sub-agents.
 * Shut, the row hides them, but for one a pane shows: that one stays in its folder. Open, it lists
 * them all under itself, by folder, so a row opened in a pane from there stays where it was clicked.
 */
export function foldEnded(groups: FolderGroup[], shown: readonly string[], open: boolean): EndedFold {
  const away = (node: SessionNode) => node.session.state === 'exited' && !node.children.length && (open || !shown.includes(node.session.id));
  const part = (keep: (node: SessionNode) => boolean) => groups.map((group) => ({ ...group, nodes: group.nodes.filter(keep) })).filter((group) => group.nodes.length);
  const put = groups.flatMap((group) => group.nodes.filter(away)).map((node) => node.session);
  return {
    folders: part((node) => !away(node)),
    under: open ? part(away) : [],
    count: put.length,
    unused: put.filter((session) => !shown.includes(session.id)),
  };
}
