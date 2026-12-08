import { open, stat } from 'node:fs/promises';
import type { ConversationEntry, ConversationServerMessage, EntryDetail, LatestWords, SessionInfo, TranscriptSegment } from '@agenthouse/protocol';
import { latestWords } from '../claude/transcript';
import { CHUNK_BYTES, LineReader, yieldToOthers, type LineRange } from '../shared/lines';
import { MAX_LINE_BYTES, readTail, tailLines } from '../shared/tail';
import type { SessionManager } from './manager';
import { conversationFor, isTranscript, transcriptKindOf, type TranscriptKind } from './transcripts';

// A transcript grows while its session works; hook events also prompt a read.
const POLL_MS = 1000;
// A view switched away and back within this reuses what was read.
const KEEP_MS = 60_000;

type Listener = (message: ConversationServerMessage) => void;

// For a glance at a session: the end of its transcript, this much at first and more while no prompt is in it.
const TAIL_BYTES = 256 * 1024;
const TAIL_MAX_BYTES = 4 * 1024 * 1024;
// What was read for a glance is kept until its transcript changes, for this many transcripts (a few words each).
const GLANCES_KEPT = 200;

/**
 * The entries of the end of a transcript: as much of it as holds its latest
 * prompt, up to a limit (a turn that wrote more than that since its prompt
 * shows what it said, without the prompt). Read like a conversation, in pieces.
 */
async function tailEntries(file: string, kind: TranscriptKind): Promise<ConversationEntry[]> {
  for (let want = TAIL_BYTES; ; want *= 4) {
    const tail = await readTail(file, want);
    if (!tail) return [];
    const builder = conversationFor(kind);
    let parsed = tail.start;
    for (const line of tailLines(tail)) {
      try {
        builder.add(JSON.parse(line.text), [line.start, line.end]);
      } catch {
        // a line still being written
      }
      if (line.end - parsed >= CHUNK_BYTES) {
        parsed = line.end;
        await yieldToOthers();
      }
    }
    const { entries } = builder.snapshot();
    if (tail.start === 0 || want >= TAIL_MAX_BYTES || entries.some((entry) => entry.kind === 'prompt')) return entries;
  }
}

async function readLines(file: string, ranges: LineRange[]): Promise<unknown[]> {
  const handle = await open(file, 'r');
  try {
    const records: unknown[] = [];
    for (const [start, end] of ranges) {
      const buffer = Buffer.alloc(Math.min(end - start, MAX_LINE_BYTES));
      await handle.read(buffer, 0, buffer.length, start);
      try {
        records.push(JSON.parse(buffer.toString('utf8')));
      } catch {
        records.push(null);
      }
    }
    return records;
  } finally {
    await handle.close();
  }
}

/** One session's conversation: its transcripts read and followed while someone views it. */
class Conversation {
  private builder: ReturnType<typeof conversationFor>;
  private readers: LineReader[];
  private readonly listeners = new Set<Listener>();
  private ready = false;
  private running: Promise<void> | null = null;
  private again = false;
  private poll: NodeJS.Timeout | undefined;
  private idle: NodeJS.Timeout | undefined;
  private disposed = false;

  constructor(
    private segments: TranscriptSegment[],
    /** Which CLI wrote them: a session's transcripts are all its own CLI's. */
    private readonly kind: TranscriptKind,
    private readonly onIdle: () => void,
  ) {
    this.builder = conversationFor(kind);
    this.readers = segments.map((s) => new LineReader(s.path));
    this.pump();
  }

  /** The session's transcripts changed: a new one after /clear is followed; anything else starts over. */
  setSegments(segments: TranscriptSegment[]): void {
    if (!this.segments.every((s, i) => segments[i]?.path === s.path)) {
      this.restart(segments);
      return;
    }
    for (const segment of segments.slice(this.readers.length)) this.readers.push(new LineReader(segment.path));
    this.segments = segments;
  }

  subscribe(listener: Listener): () => void {
    clearTimeout(this.idle);
    this.listeners.add(listener);
    if (this.ready) listener({ type: 'reset', ...this.builder.snapshot() });
    this.poll ??= setInterval(() => this.pump(), POLL_MS);
    this.poll.unref();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      clearInterval(this.poll);
      this.poll = undefined;
      this.idle = setTimeout(this.onIdle, KEEP_MS);
      this.idle.unref();
    };
  }

  /** Something happened in the session; its transcript has probably grown. */
  nudge(): void {
    if (this.listeners.size) this.pump();
  }

  async detail(entryId: string): Promise<EntryDetail | null> {
    const entry = this.builder.entry(entryId);
    if (!entry) return null;
    const source = this.builder.sources.get(entryId);
    const file = source ? this.segments[source.segment]?.path : undefined;
    if (!source || !file) return { truncated: false };
    return this.builder.detail(entry, await readLines(file, source.lines));
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.poll);
    clearTimeout(this.idle);
    this.listeners.clear();
  }

  private restart(segments: TranscriptSegment[]): void {
    this.segments = segments;
    this.builder = conversationFor(this.kind);
    this.readers = segments.map((s) => new LineReader(s.path));
    this.ready = false;
    this.pump();
  }

  private pump(): void {
    if (this.disposed) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.readAll()
      .catch(() => {})
      .finally(() => {
        this.running = null;
        if (!this.again) return;
        this.again = false;
        this.pump();
      });
  }

  private async readAll(): Promise<void> {
    const { builder, readers } = this;
    for (const [i, reader] of readers.entries()) {
      if (reader.done) continue;
      const result = await reader.read((text, range) => {
        if (!reader.started) {
          reader.started = true;
          builder.startSegment(i, this.segments[i]?.since ?? null);
        }
        let record: unknown;
        try {
          record = JSON.parse(text);
        } catch {
          return; // not a record (a line cut short by a crash)
        }
        builder.add(record, range);
      });
      if (builder !== this.builder || this.disposed) return;
      if (result === 'shrunk') return this.restart(this.segments);
      if (result === 'read' && i < readers.length - 1) reader.done = true;
    }
    if (!this.ready) {
      this.ready = true;
      builder.takeChanges();
      this.broadcast({ type: 'reset', ...builder.snapshot() });
      return;
    }
    const changes = builder.takeChanges();
    if (changes) this.broadcast({ type: 'update', ...changes });
  }

  private broadcast(message: ConversationServerMessage): void {
    for (const listener of this.listeners) listener(message);
  }
}

/**
 * The transcripts AgentHouse may read: the session's CLI's own, as the host
 * reported them or sessions.json kept them. A sub-agent has one, next to the
 * session's.
 */
function transcriptsOf(session: SessionInfo, agentId: string | null): TranscriptSegment[] {
  const kind = transcriptKindOf(session.vendor);
  if (agentId === null) return session.transcripts.filter((t) => isTranscript(kind, t.path));
  const agent = session.agents.find((a) => a.id === agentId);
  if (!agent?.transcriptPath || !isTranscript(kind, agent.transcriptPath)) return [];
  return [{ vendorSessionId: null, path: agent.transcriptPath, since: agent.startedAt }];
}

const keyOf = (sessionId: string, agentId: string | null) => `${sessionId}
${agentId ?? ''}`;

/**
 * The conversation views of the sessions and their sub-agents, read in the web
 * server: a transcript is read once, then followed as it grows, while a browser
 * shows it (and a minute after, for switching back and forth).
 */
export class Conversations {
  private readonly open = new Map<string, { sessionId: string; agentId: string | null; conversation: Conversation }>();
  /** What `latest` read, by transcript, with the file's size and time of change then; the ones asked for longest ago go first. */
  private readonly glances = new Map<string, { state: string; words: Promise<LatestWords> }>();
  private readonly onChange = () => {
    for (const [key, { sessionId, agentId, conversation }] of this.open) {
      const session = this.manager.get(sessionId);
      if (!session) {
        conversation.dispose();
        this.open.delete(key);
        continue;
      }
      conversation.setSegments(transcriptsOf(session, agentId));
      conversation.nudge();
    }
  };

  constructor(private readonly manager: SessionManager) {
    manager.on('change', this.onChange);
  }

  /** Whether there is a transcript to show: the session's, or with an agent id that sub-agent's. */
  available(sessionId: string, agentId: string | null = null): boolean {
    const session = this.manager.get(sessionId);
    return Boolean(session && transcriptsOf(session, agentId).length);
  }

  /** Sends the conversation to the listener as it is read and grows; null when there is no transcript. */
  subscribe(sessionId: string, listener: Listener, agentId: string | null = null): (() => void) | null {
    const session = this.manager.get(sessionId);
    const segments = session ? transcriptsOf(session, agentId) : [];
    if (!segments.length) return null;
    const key = keyOf(sessionId, agentId);
    let conversation = this.open.get(key)?.conversation;
    if (!conversation) {
      const created = new Conversation(segments, transcriptKindOf(session!.vendor), () => {
        created.dispose();
        if (this.open.get(key)?.conversation === created) this.open.delete(key);
      });
      conversation = created;
      this.open.set(key, { sessionId, agentId, conversation: created });
    }
    return conversation.subscribe(listener);
  }

  /**
   * What the session was last asked and what it last said, for a glance at many
   * sessions: from the end of its latest transcript alone, read when asked for.
   * A conversation after /clear starts with neither.
   */
  async latest(sessionId: string): Promise<LatestWords> {
    const session = this.manager.get(sessionId);
    const file = session ? transcriptsOf(session, null).at(-1)?.path : undefined;
    const state = file
      ? await stat(file).then(
          (info) => `${info.size}:${info.mtimeMs}`,
          () => null,
        )
      : null;
    if (!file || state === null) return latestWords([]);
    // A file as it was when its end was last read says nothing new: every card of a dashboard asks each time it is come to.
    let glance = this.glances.get(file);
    this.glances.delete(file);
    if (glance?.state !== state) {
      const read = { state, words: tailEntries(file, transcriptKindOf(session!.vendor)).then(latestWords) };
      // A read that failed is not what the file says: the next one reads again.
      read.words.catch(() => {
        if (this.glances.get(file) === read) this.glances.delete(file);
      });
      glance = read;
    }
    this.glances.set(file, glance);
    for (const oldest of this.glances.keys()) {
      if (this.glances.size <= GLANCES_KEPT) break;
      this.glances.delete(oldest);
    }
    return glance.words;
  }

  /** The full content of one entry of a conversation being viewed. */
  detail(sessionId: string, entryId: string, agentId: string | null = null): Promise<EntryDetail | null> {
    return this.open.get(keyOf(sessionId, agentId))?.conversation.detail(entryId) ?? Promise.resolve(null);
  }

  close(): void {
    this.manager.off('change', this.onChange);
    for (const { conversation } of this.open.values()) conversation.dispose();
    this.open.clear();
    this.glances.clear();
  }
}
