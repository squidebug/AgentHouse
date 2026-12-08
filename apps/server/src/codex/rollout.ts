import { readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { obj, type Json } from '../claude/json';
import { LineReader } from '../shared/lines';

// Where the Codex CLI keeps a conversation (a thread), as of 0.174.0: one file,
// `<home>/sessions/YYYY/MM/DD/rollout-<local time>-<thread id>.jsonl`, in the folder of the day
// the thread began. It is made when the thread's first turn starts, and a thread taken up again
// (`codex resume <id>`) goes on in the same file. Each line is `{ timestamp, type, payload }`.

/** Codex's own folder: CODEX_HOME, or ~/.codex. */
export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

/**
 * Whether a path is one of Codex's conversation files: a .jsonl file under
 * `<home>/sessions/`. Such a path is opened later, and may come from a file
 * (sessions.json): a UNC path (\\host\share) would make Windows send the user's
 * credentials to that host, so such paths and device paths are refused.
 */
export function isCodexRollout(file: string, home: string): boolean {
  if (/^(\\\\|\/\/)/.test(file) || !path.isAbsolute(file) || !file.toLowerCase().endsWith('.jsonl')) return false;
  const sessions = path.resolve(home, 'sessions') + path.sep;
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase().startsWith(sessions.toLowerCase()) : resolved.startsWith(sessions);
}

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A thread's id as Codex writes it (a UUID), which is also what `codex resume` takes. */
export const isThreadId = (value: unknown): value is string => typeof value === 'string' && THREAD_ID.test(value);

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When a thread began, which its id says: Codex's are UUIDs of version 7, whose
 * first twelve digits are the time in milliseconds. Null for an id of another kind.
 */
export function threadBegan(id: string): number | null {
  if (id[14] !== '7') return null;
  const ms = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  // Between 2020 and 2100: anything else is no time a thread began at.
  return Number.isFinite(ms) && ms > 1_577_836_800_000 && ms < 4_102_444_800_000 ? ms : null;
}

const dayFolder = (home: string, at: number): string => {
  const day = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return path.join(home, 'sessions', String(day.getFullYear()), two(day.getMonth() + 1), two(day.getDate()));
};

/**
 * The file of a thread, named by its id or by the start of it (a title shows
 * 29 of its 36 characters). Looked for in the folder of the day the id says it
 * began, and the days next to it (the folder is named in local time); for an id
 * that says no day, today's and yesterday's. Null while there is none: the file
 * comes with the thread's first turn.
 */
export async function findRollout(home: string, thread: string, now = Date.now()): Promise<{ path: string; id: string } | null> {
  if (!/^[0-9a-f-]{29,36}$/.test(thread)) return null;
  const began = threadBegan(thread);
  const days = began === null ? [now, now - DAY_MS] : [began, began - DAY_MS, began + DAY_MS];
  for (const folder of new Set(days.map((at) => dayFolder(home, at)))) {
    let names: string[];
    try {
      names = await readdir(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.startsWith('rollout-') || !name.endsWith('.jsonl')) continue;
      const id = name.slice(-'.jsonl'.length - 36, -'.jsonl'.length);
      if (isThreadId(id) && id.startsWith(thread)) return { path: path.join(folder, name), id };
    }
  }
  return null;
}

// Codex takes this much of a context window for what is in it whatever is said (its own
// instructions and tools), and shows the share in use of the rest (protocol.rs, BASELINE_TOKENS).
const BASELINE_TOKENS = 12_000;

/** The share of the context window in use, in whole percent, as Codex itself counts and shows it. */
export function contextUsedPct(tokens: number, window: number): number | null {
  if (!(window > BASELINE_TOKENS) || !(tokens >= 0)) return null;
  const used = Math.max(0, tokens - BASELINE_TOKENS);
  return Math.min(100, Math.round((used / (window - BASELINE_TOKENS)) * 100));
}

/** What a conversation file says of how its session runs now. */
export interface RolloutFacts {
  model: string | null;
  effort: string | null;
  contextWindow: number | null;
  /** The tokens in the context window after the latest answer. */
  contextTokens: number | null;
  /** Codex's word for the error the latest turn ended with (`model_not_found`); null when it had none for it, when the turn ended well, and while none has ended. */
  error: string | null;
}

const NAME_CHARS = 80;
const name = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, NAME_CHARS) : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

/**
 * Codex's word for a kind of error (`model_not_found`), which stands alone or
 * names what it carries (`{ http_connection_failed: { http_status_code } }`).
 * Null for none, and for `other`, which says nothing.
 */
function errorWord(info: unknown): string | null {
  const word = name(info) ?? name(Object.keys(obj(info) ?? {})[0]);
  return word !== null && word !== 'other' && /^[a-z_]+$/.test(word) ? word : null;
}

// The lines that say any of it; the others (the instructions, every message) are not parsed.
const TELLING = ['"turn_context"', '"thread_settings_applied"', '"task_started"', '"token_count"', '"task_complete"'];

/** One line's record, when it is of a kind that says how the session runs; else null. */
function telling(text: string): Json | null {
  if (!TELLING.some((mark) => text.includes(mark))) return null;
  try {
    return obj(JSON.parse(text));
  } catch {
    return null; // a line still being written
  }
}

/** A conversation file followed as it grows, for the model, the effort and the context its session runs with. */
export class RolloutFollower {
  private readonly reader: LineReader;
  private current: RolloutFacts = { model: null, effort: null, contextWindow: null, contextTokens: null, error: null };

  constructor(readonly path: string) {
    this.reader = new LineReader(path);
  }

  get facts(): RolloutFacts {
    return this.current;
  }

  /** Reads what the file has gained since the last time; true when it says something new. */
  async read(): Promise<boolean> {
    const before = this.current;
    let next = before;
    await this.reader.read((text) => {
      const record = telling(text);
      if (record) next = apply(next, record);
    });
    this.current = next;
    return next !== before;
  }
}

function apply(facts: RolloutFacts, record: Json): RolloutFacts {
  const payload = obj(record.payload);
  if (!payload) return facts;
  const set = (update: Partial<RolloutFacts>): RolloutFacts => {
    const next = { ...facts, ...update };
    return (Object.keys(next) as Array<keyof RolloutFacts>).every((key) => next[key] === facts[key]) ? facts : next;
  };
  if (record.type === 'turn_context') return set({ model: name(payload.model) ?? facts.model, effort: name(payload.effort) ?? facts.effort });
  if (record.type !== 'event_msg') return facts;
  switch (payload.type) {
    case 'thread_settings_applied': {
      const settings = obj(payload.thread_settings);
      return set({ model: name(settings?.model) ?? facts.model, effort: name(settings?.reasoning_effort) ?? facts.effort });
    }
    case 'task_started':
      return set({ contextWindow: count(payload.model_context_window) ?? facts.contextWindow, error: null });
    case 'token_count': {
      const info = obj(payload.info);
      return set({
        contextWindow: count(info?.model_context_window) ?? facts.contextWindow,
        contextTokens: count(obj(info?.last_token_usage)?.total_tokens) ?? facts.contextTokens,
      });
    }
    case 'task_complete':
      return set({ error: errorWord(obj(payload.error)?.codex_error_info) });
    default:
      return facts;
  }
}
