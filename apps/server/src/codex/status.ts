import type { SessionStatus, StatusValue } from '@agenthouse/protocol';

// What the Codex CLI tells the terminal it runs in about itself, as escape
// sequences among its output (checked with 0.174.0; its source: tui/src/terminal_program_status.rs):
//  - its state, as OSC 7501: `state=<idle|working|blocked|done|error>:app=codex`, a blocked one
//    with `:kind=<permission|question|auth>`. `done` and `error` say how the latest turn ended and
//    stay until the user does something in that terminal; then it is `idle`. A turn cut short
//    (Esc, an approval refused) goes from `working` to `idle` with neither.
//  - a dialog it shows as it starts, apart from that: the same with `:id=startup/trust` (or
//    `startup/hooks`, `startup/update`), and `state=clear:id=<id>` when the dialog is gone.
//  - `state=clear` as it leaves.
//  - the conversation it is in, in its title (OSC 0 or 2), when started with
//    `tui.terminal_title=["thread-id"]`: the thread's id, cut to 29 characters and three dots.
// Windows' ConPTY passes OSC 7501 on as it is, and a title as OSC 0.

const ESC = '\x1b';
const SEQUENCE = /\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
// What Codex says in one is a line of text: a sequence that goes on past this is not one read here.
const MAX_OPEN = 4096;

/** Finds the OSC sequences in a terminal's output as it comes, in pieces: one may begin in a piece and end in a later one. */
export class OscReader {
  private open = '';

  /** What stands between `ESC ]` and its end, for each sequence that ends in this piece. */
  read(data: string): string[] {
    if (!this.open && !data.includes(ESC)) return [];
    const text = this.open + data;
    this.open = '';
    const found: string[] = [];
    let end = 0;
    SEQUENCE.lastIndex = 0;
    for (let match = SEQUENCE.exec(text); match !== null; match = SEQUENCE.exec(text)) {
      found.push(match[1]!);
      end = SEQUENCE.lastIndex;
    }
    // One begun and not ended is kept for the next piece, and so is an ESC at the very end, which may begin one.
    const start = text.lastIndexOf(`${ESC}]`);
    if (start >= end && unfinished(text.slice(start + 2))) this.open = text.slice(start);
    else if (text.endsWith(ESC)) this.open = ESC;
    return found;
  }
}

/** Whether what follows `ESC ]` may still become a sequence: nothing in it breaks one off, but for an ESC at its very end (the start of its end). */
function unfinished(body: string): boolean {
  if (body.length > MAX_OPEN) return false;
  const esc = body.indexOf(ESC);
  return esc === -1 || esc === body.length - 1;
}

export interface StateReport {
  state: 'idle' | 'working' | 'blocked' | 'done' | 'error' | 'clear';
  /** What a blocked one waits for: `permission`, `question` or `auth`. */
  kind: string | null;
  /** What the report is about when not the conversation itself: a dialog shown at the start (`startup/trust`). */
  id: string | null;
}

const STATES = new Set(['idle', 'working', 'blocked', 'done', 'error', 'clear']);
const WORD = /^[\w./-]{1,64}$/;

/** Codex's report of its state in an OSC sequence; null for any other sequence, and for another program's report. */
export function stateReport(osc: string): StateReport | null {
  if (!osc.startsWith('7501;')) return null;
  const fields = new Map<string, string>();
  for (const part of osc.slice(5).split(':')) {
    const at = part.indexOf('=');
    if (at > 0) fields.set(part.slice(0, at), part.slice(at + 1));
  }
  const state = fields.get('state');
  if (state === undefined || !STATES.has(state)) return null;
  // What is taken back names no program.
  if (state !== 'clear' && fields.get('app') !== 'codex') return null;
  const word = (name: string) => {
    const value = fields.get(name);
    return value !== undefined && WORD.test(value) ? value : null;
  };
  return { state: state as StateReport['state'], kind: word('kind'), id: word('id') };
}

// A thread's id as a title of nothing else shows it: whole, or its start (29 characters as of 0.174.0) and three dots.
const TITLE = /^[02];([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{5,12})(?:\.\.\.)?$/;

/** The thread a title names: its id, or as much of it as the title has. Null for any other title (a folder, a program). */
export const titleThread = (osc: string): string | null => TITLE.exec(osc)?.[1] ?? null;

// Codex's own input as it draws it (checked with 0.174.0): last on the screen, between two rules
// that span it, its first line after the mark `› `. Under the lower rule it says its model, the
// folder and what the conversation is called, in a line that runs on into more where the terminal
// is narrow or that name is long (a first prompt of several lines, until Codex has a name for it),
// and a line of keys. Something to choose from has the mark on one of its lines.
const RULE = /^─{10,}$/;
const MARK = '› ';
const LINES_UNDER = 10;

/**
 * The lines of Codex's input as its screen shows them, or null when the screen shows none. Its
 * state does not tell: it calls itself idle while a selection stands where the input would be
 * (the Windows sandbox setup at its start, a list the user opened), and a key sent then chooses in
 * it. What is not known for its input is taken for none: a Codex that draws it another way gets no text.
 */
export function inputOnScreen(rows: readonly string[]): string[] | null {
  const lines = rows.map((row) => row.trimEnd());
  const last = lastIndex(lines, (line) => line !== '');
  // The lowest rule is the one under the input: what stands under it tells about the input, in a
  // few lines, and none of them is one to choose.
  const bottom = lastIndex(lines, (line) => RULE.test(line));
  if (bottom === -1 || last - bottom > LINES_UNDER) return null;
  if (lines.slice(bottom + 1, last + 1).some((line) => line.trimStart().startsWith(MARK))) return null;
  const top = lastIndex(lines.slice(0, bottom), (line) => RULE.test(line));
  if (top === -1 || top + 1 === bottom || !lines[top + 1]!.startsWith(MARK)) return null;
  return lines.slice(top + 1, bottom);
}

function lastIndex(lines: readonly string[], is: (line: string) => boolean): number {
  for (let i = lines.length - 1; i >= 0; i -= 1) if (is(lines[i]!)) return i;
  return -1;
}

function status(value: StatusValue, at: number, extra: Partial<SessionStatus> = {}): SessionStatus {
  return { value, reason: null, tool: null, error: false, at, ...extra };
}

/** Waiting for the user, as a status: an approval, or something to answer. */
export function blockedStatus(kind: string | null, at: number, reason: string | null = null): SessionStatus {
  if (kind === 'permission') return status('awaiting_permission', at, { reason });
  return status('awaiting_input', at, { reason: reason ?? kind ?? 'question' });
}

/** What a dialog at the start is called, from its id (`startup/trust`: `trust`). */
export const dialogReason = (id: string): string => id.slice(id.lastIndexOf('/') + 1);

/**
 * The status after a report about the conversation itself. Each report says where
 * the turn is; the one before tells what an `idle` means: after `done` or `error`
 * nothing new, after work or a question that the turn was cut short.
 */
export function applyState(current: SessionStatus, report: StateReport, at = Date.now()): SessionStatus {
  if (current.value === 'exited') return current;
  switch (report.state) {
    case 'working':
      return current.value === 'working' ? current : status('working', at);
    case 'blocked': {
      const next = blockedStatus(report.kind, at);
      return current.value === next.value && current.reason === next.reason ? current : next;
    }
    case 'done':
      return status('idle', at);
    case 'error':
      // Why, its conversation's file may say (rollout.ts).
      return status('idle', at, { error: true });
    case 'idle':
      if (current.value === 'idle') return current;
      return status('idle', at, current.value === 'working' || current.value === 'awaiting_permission' || current.value === 'awaiting_input' ? { reason: 'interrupted' } : {});
    default:
      // Taken back: it is leaving, and its end says the rest.
      return current;
  }
}
