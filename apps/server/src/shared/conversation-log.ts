import type { ConversationEntry, ConversationTurn, EntryDetail } from '@agenthouse/protocol';
import type { LineRange } from './lines';

// What a conversation view is made of, whichever CLI wrote the transcript: turns and the
// entries in them, with what changed since it was last asked for. A CLI's own reader
// (claude/transcript.ts, codex/transcript.ts) puts its records into it.

export const PROMPT_CHARS = 20_000;
export const TEXT_CHARS = 100_000;
export const SUMMARY_CHARS = 300;
export const NOTICE_CHARS = 500;
const DETAIL_CHARS = 200_000;
const DETAIL_ITEMS = 500;
const DETAIL_DEPTH = 6;

/** Where an entry's full content is, to load it when the user opens the entry. */
export interface EntrySource {
  segment: number;
  lines: LineRange[];
}

export const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
export const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

export function cut(text: string, max: number): { text: string; truncated: boolean } {
  return text.length > max ? { text: text.slice(0, max), truncated: true } : { text, truncated: false };
}

const firstLine = (text: string) => text.split(/\r?\n/, 1)[0] ?? '';

/** The first line of a text, cut where it is long, with a mark when more follows. */
export const oneLine = (text: string, max = SUMMARY_CHARS) => {
  const trimmed = text.trim();
  const line = firstLine(trimmed);
  if (line.length > max) return `${line.slice(0, max)}…`;
  return line.length < trimmed.length ? `${line} …` : line;
};

/** A file path relative to the session's folder, when it is inside it. */
export function shortPath(file: string, cwd: string | null): string {
  if (!cwd) return file;
  const norm = (p: string) => p.replace(/\\/g, '/');
  const base = norm(cwd).replace(/\/$/, '');
  const target = norm(file);
  const inside = process.platform === 'win32' ? target.toLowerCase().startsWith(`${base.toLowerCase()}/`) : target.startsWith(`${base}/`);
  return inside ? target.slice(base.length + 1) : file;
}

/** A value to show, cut where it is too long, too many or too deep; `state.truncated` says that something was left out. */
export function clip(value: unknown, state: { truncated: boolean }, depth = 0): unknown {
  if (typeof value === 'string') {
    if (value.length <= DETAIL_CHARS) return value;
    state.truncated = true;
    return value.slice(0, DETAIL_CHARS);
  }
  if (!value || typeof value !== 'object') return value;
  if (depth > DETAIL_DEPTH) {
    state.truncated = true;
    return '…';
  }
  if (Array.isArray(value)) {
    if (value.length > DETAIL_ITEMS) state.truncated = true;
    return value.slice(0, DETAIL_ITEMS).map((item) => clip(item, state, depth + 1));
  }
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item, state, depth + 1)]));
}

/**
 * The conversation as it is built from transcript records, in file order, one
 * transcript (segment) after another. It keeps what changed since the last
 * takeChanges(), so a growing transcript is sent as small updates.
 */
export abstract class ConversationLog {
  private readonly turnList: ConversationTurn[] = [];
  protected readonly entries = new Map<string, ConversationEntry>();
  /** Where each entry's full content is, for details. */
  readonly sources = new Map<string, EntrySource>();
  private readonly turnEntries: number[] = [];
  private readonly changedTurns = new Set<number>();
  private readonly changedEntries = new Set<string>();
  protected segment = 0;
  protected serial = 0;

  /** One transcript record and where its line is. */
  abstract add(record: unknown, line: LineRange): void;

  /** An entry's full content from the records its source lines hold (in the order of EntrySource.lines). */
  abstract detail(entry: ConversationEntry, records: unknown[]): EntryDetail;

  /** Records from here on are from the next transcript (the CLI started a new conversation: /clear, /new, /resume). */
  startSegment(segment: number, at: number | null): void {
    this.segment = segment;
    if (segment === 0) return;
    this.newTurn(at);
    this.put({ kind: 'notice', id: this.key(`cleared`), turn: this.turnIndex(), at, notice: 'cleared', text: '' });
  }

  get turns(): readonly ConversationTurn[] {
    return this.turnList;
  }

  entry(id: string): ConversationEntry | undefined {
    return this.entries.get(id);
  }

  /** Everything so far; what changed stays pending for takeChanges(). */
  snapshot(): { turns: ConversationTurn[]; entries: ConversationEntry[] } {
    return { turns: [...this.turnList], entries: [...this.entries.values()] };
  }

  takeChanges(): { turns: ConversationTurn[]; entries: ConversationEntry[] } | null {
    if (!this.changedTurns.size && !this.changedEntries.size) return null;
    const turns = [...this.changedTurns].sort((a, b) => a - b).map((i) => this.turnList[i]!);
    const entries = [...this.changedEntries].map((id) => this.entries.get(id)!).filter(Boolean);
    this.changedTurns.clear();
    this.changedEntries.clear();
    return { turns, entries };
  }

  protected key(id: string): string {
    return `s${this.segment}-${id}`;
  }

  protected turnIndex(): number {
    if (!this.turnList.length) this.newTurn(null);
    return this.turnList.length - 1;
  }

  protected newTurn(at: number | null): void {
    const last = this.turnList.length - 1;
    // A turn with nothing in it yet (e.g. right after /clear) takes the prompt.
    if (last >= 0 && this.turnEntries[last] === 0 && this.turnList[last]!.segment === this.segment) return;
    this.turnList.push({
      index: this.turnList.length,
      segment: this.segment,
      startedAt: at,
      endedAt: at,
      model: null,
      effort: null,
      usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0 },
      durationMs: null,
      interrupted: false,
    });
    this.turnEntries.push(0);
    this.changedTurns.add(this.turnList.length - 1);
  }

  protected touchTurn(update: (turn: ConversationTurn) => ConversationTurn): void {
    const index = this.turnIndex();
    this.turnList[index] = update(this.turnList[index]!);
    this.changedTurns.add(index);
  }

  /** The record's time, when there is a turn for it to be part of: the turn began no later and ended no earlier. */
  protected within(at: number | null): void {
    if (at && this.turnList.length) this.touchTurn((turn) => ({ ...turn, startedAt: turn.startedAt ?? at, endedAt: Math.max(turn.endedAt ?? at, at) }));
  }

  protected put(entry: ConversationEntry, source?: EntrySource): void {
    if (!this.entries.has(entry.id)) this.turnEntries[entry.turn] = (this.turnEntries[entry.turn] ?? 0) + 1;
    this.entries.set(entry.id, entry);
    this.changedEntries.add(entry.id);
    if (source) this.sources.set(entry.id, source);
  }

  protected source(...lines: LineRange[]): EntrySource {
    return { segment: this.segment, lines };
  }

  protected interrupted(at: number | null): void {
    this.touchTurn((turn) => ({ ...turn, interrupted: true }));
    this.put({ kind: 'notice', id: this.key(`interrupt-${(this.serial += 1)}`), turn: this.turnIndex(), at, notice: 'interrupted', text: '' });
  }
}
