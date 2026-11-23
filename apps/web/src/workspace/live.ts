// What the server tells every page, as it stands: the sessions, how they are
// placed under one another, the work handed over, the plan's usage. Kept free
// of React so it can be tested directly.
import { isAsking, takesInput, type AccountLimits, type DelegationInfo, type EventServerMessage, type SessionInfo, type SessionLink } from '@agenthouse/protocol';
import { keepUnchanged } from './sessions';
import type { DropContext } from './state';
import { kept, sameList, sameRecord } from './store';
import { delegatesOf, parentsOf } from './tree';

export interface Live {
  /** Every session: those the server lists, and before them one started from this page that it does not list yet. */
  sessions: SessionInfo[];
  byId: ReadonlyMap<string, SessionInfo>;
  links: SessionLink[];
  delegations: DelegationInfo[];
  limits: AccountLimits[];
  /** The sessions started outside AgentHouse are watched (the server's setting). */
  external: boolean;
  connected: boolean;
  /** The first list has arrived. */
  loaded: boolean;
  /** Sessions waiting for an approval or an answer. */
  asking: SessionInfo[];
  /** Where sessions ran before, the latest first. */
  folders: string[];
  /** The session each session delegated under another works for. */
  delegates: Record<string, string>;
  /** What the rules of dragging and dropping need to know of the sessions. */
  drop: DropContext;
  /** As the server listed them last. */
  listed: SessionInfo[];
  /** Started from this page, until the server's list has them. */
  launched: Record<string, SessionInfo>;
}

export const initialLive: Live = {
  sessions: [],
  byId: new Map(),
  links: [],
  delegations: [],
  limits: [],
  external: true,
  connected: true,
  loaded: false,
  asking: [],
  folders: [],
  delegates: {},
  drop: { runningIds: [], parents: {}, delegates: {}, externalIds: [] },
  listed: [],
  launched: {},
};

/**
 * Everything that is told from the sessions and how they are placed. Each part stays the object it
 * was while it says the same, so a status one session reports is news only to what reads that session.
 */
function told(live: Live, listed: SessionInfo[], launched: Record<string, SessionInfo>, links: SessionLink[]): Live {
  const byId = new Map<string, SessionInfo>(Object.entries(launched));
  for (const session of listed) byId.set(session.id, session);
  const sessions = kept(live.sessions, [...byId.values()], sameList);
  const delegates = kept(live.delegates, delegatesOf(sessions, links), sameRecord);
  const drop: Required<DropContext> = {
    runningIds: kept(live.drop.runningIds, sessions.filter(takesInput).map((session) => session.id), sameList),
    parents: kept(live.drop.parents ?? {}, parentsOf(sessions, links), sameRecord),
    delegates,
    externalIds: kept(live.drop.externalIds ?? [], sessions.filter((session) => session.external).map((session) => session.id), sameList),
  };
  const sameDrop = drop.runningIds === live.drop.runningIds && drop.parents === live.drop.parents && drop.delegates === live.drop.delegates && drop.externalIds === live.drop.externalIds;
  return {
    ...live,
    listed,
    launched,
    links,
    sessions,
    byId: sessions === live.sessions ? live.byId : byId,
    asking: kept(live.asking, listed.filter((session) => isAsking(session.status.value)), sameList),
    folders: kept(live.folders, [...new Set([...sessions].sort((a, b) => b.startedAt - a.startedAt).map((session) => session.cwd))], sameList),
    delegates,
    drop: sameDrop ? live.drop : drop,
  };
}

/** What the server said, taken in. The very same state when it said nothing new. */
export function receive(live: Live, message: EventServerMessage): Live {
  switch (message.type) {
    case 'sessions': {
      const listed = keepUnchanged(live.listed, message.sessions);
      // Listed by the server now: no longer this page's to add.
      const ids = new Set(listed.map((session) => session.id));
      const waiting = Object.entries(live.launched).filter(([id]) => !ids.has(id));
      const launched = waiting.length === Object.keys(live.launched).length ? live.launched : Object.fromEntries(waiting);
      if (listed === live.listed && launched === live.launched && live.loaded) return live;
      return { ...told(live, listed, launched, live.links), loaded: true };
    }
    case 'links':
      return told(live, live.listed, live.launched, message.links);
    case 'limits':
      return { ...live, limits: message.limits };
    case 'delegations':
      return { ...live, delegations: message.delegations };
    case 'external':
      return live.external === message.on ? live : { ...live, external: message.on };
    default:
      return live;
  }
}

/** A session started from this page shows at once, before the server's next list has it. */
export const withLaunched = (live: Live, session: SessionInfo): Live => told(live, live.listed, { ...live.launched, [session.id]: session }, live.links);

export const withConnected = (live: Live, connected: boolean): Live => (live.connected === connected ? live : { ...live, connected });
