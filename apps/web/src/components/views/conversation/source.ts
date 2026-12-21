// Whose conversation a view shows, what the user had opened in it, and how
// the full content of one of its entries is asked for.
import { useEffect, useState, type DragEvent } from 'react';
import type { ConversationEntry, DelegationInfo, EntryDetail } from '@agenthouse/protocol';
import { api } from '../../../api/client';

// The newest turns first; older ones a page at a time.
export const PAGE = 20;

/**
 * What the user had in front of them in a conversation: how far back it shows,
 * where it was scrolled to and what was opened. A pane draws one view at a
 * time, so switching to the terminal and back makes this view anew; without
 * this it would come back at the bottom with everything folded.
 */
export interface ViewMemory {
  shown: number;
  /** Distance from the end of the page to the top of the view; null while it follows the newest turn. */
  fromBottom: number | null;
  open: Set<string>;
}

// For as long as the page lives; a reload starts every conversation at its end.
const memories = new Map<string, ViewMemory>();
const MAX_MEMORIES = 50;

export function memoryOf(sessionId: string, agentId: string | null): ViewMemory {
  const key = `${sessionId}\n${agentId ?? ''}`;
  let memory = memories.get(key);
  if (!memory) {
    memory = { shown: PAGE, fromBottom: null, open: new Set() };
    memories.set(key, memory);
    if (memories.size > MAX_MEMORIES) memories.delete(memories.keys().next().value!);
  }
  return memory;
}

/** A session delegated under the one whose conversation this is: an answer can be handed to it. */
export interface DelegateTarget {
  id: string;
  title: string;
}

/** What the session delegated, shown after the turn it came from. */
export interface DelegationView {
  tasks: DelegationInfo[];
  titleOf: (sessionId: string) => string;
  onDeliver?: ((task: DelegationInfo) => void) | undefined;
}

/** Whose conversation it is: a session's, or one of its sub-agents'. */
export interface ConversationSource {
  sessionId: string;
  agentId: string | null;
  memory: ViewMemory;
  /** Opens a sub-agent's own conversation, from its block. */
  onOpenAgent?: ((agentId: string) => void) | undefined;
  delegates?: DelegateTarget[] | undefined;
  onDelegate?: ((childId: string, text: string) => void) | undefined;
  /** Starts dragging a piece of the conversation (to a delegate's chip or pane). */
  onDragText?: ((entryId: string, text: string) => (event: DragEvent) => void) | undefined;
}

/** Whether a part of the conversation is opened, remembered with the conversation. */
export function useOpen(source: ConversationSource, id: string): [boolean, (open: boolean) => void] {
  const { memory } = source;
  const [open, setOpen] = useState(() => memory.open.has(id));
  const set = (next: boolean) => {
    if (next) memory.open.add(id);
    else memory.open.delete(id);
    setOpen(next);
  };
  return [open, set];
}

/** An entry's full content as far as it has come: there, on its way, or not come (`retry` asks again). */
export interface Detail {
  detail: EntryDetail | null;
  failed: boolean;
  retry: () => void;
}

/** The full content of an entry, loaded the first time it is opened (again if its state changed). */
export function useDetail(source: ConversationSource, entry: ConversationEntry, open: boolean): Detail {
  const { sessionId, agentId } = source;
  const [loaded, setLoaded] = useState<{ key: string; detail: EntryDetail | null; failed: boolean } | null>(null);
  const key = `${entry.id}:${'state' in entry ? entry.state : ''}`;
  useEffect(() => {
    if (!open || loaded?.key === key) return;
    let current = true;
    api
      .entry(sessionId, entry.id, agentId)
      .then((detail) => current && setLoaded({ key, detail, failed: false }))
      .catch(() => current && setLoaded({ key, detail: null, failed: true }));
    return () => {
      current = false;
    };
  }, [open, key, sessionId, agentId, entry.id, loaded?.key]);
  // Forgetting what came (or did not) asks for it again while the entry is open.
  const retry = () => setLoaded(null);
  return loaded?.key === key ? { detail: loaded.detail, failed: loaded.failed, retry } : { detail: null, failed: false, retry };
}
