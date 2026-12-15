import type { AgentInfo, SessionStatus } from '@agenthouse/protocol';
import { initialStatus, unobservedStatus } from '../claude/status';
import { CodexAgents } from '../codex/agents';
import { codexHome, contextUsedPct, findRollout, RolloutFollower } from '../codex/rollout';
import { applyState, blockedStatus, dialogReason, inputOnScreen, OscReader, stateReport, titleThread, type StateReport } from '../codex/status';
import { STATE_REPORT_SINCE } from '../codex/versions';
import { versionAtLeast } from '../shared/version';
import { Observer, type PasteSettle } from './observer';

// Codex reports its state within a second of its start; none by then means it does not (a terminal
// it takes for one that cannot show it), and only that it runs is known.
const FIRST_REPORT_WAIT_MS = 30_000;
// A conversation's file is written as the turn goes: looked at when its state changes, a moment
// after that (the last lines of a turn come with its end), and now and then while it works or
// waits. For a Codex that tells no state, now and then is all there is.
const LOOK_AGAIN_MS = [400, 2000];
const WATCH_MS = 3000;

// On Windows a paste reaches Codex as keys, and it takes an Enter that follows them closely for a
// line of the paste (120 ms after the last key; it shows the paste 60 ms after it). So Enter waits
// until the paste shows, and then for longer than that.
const PASTE_SETTLE: PasteSettle = { shown: true, quietMs: 250 };

export interface CodexObserverOptions {
  env: NodeJS.ProcessEnv;
  /** The CLI's version, which says whether it reports its state at all. */
  version: string | null;
  /** The thread it was started to go on with (`codex resume <id>`); null for a new one, which its title names. */
  thread: string | null;
}

/**
 * A Codex session, observed through what it tells its terminal (its state, and
 * in its title the conversation it is in) and through the file it keeps of that
 * conversation (the model, the effort, the context in use, the sub-agents it
 * started, each followed through a file of its own: codex/agents.ts). Nothing of
 * the user's Codex is changed for it: no hook, no file of its settings.
 */
export class CodexObserver extends Observer {
  private readonly osc = new OscReader();
  private readonly home: string;
  private readonly subagents: CodexAgents;
  /** What the conversation itself reported last. */
  private main: SessionStatus;
  /** The dialogs Codex reports apart from it, by their id: what it asks as it starts. */
  private readonly dialogs = new Map<string, SessionStatus>();
  /** The thread it is in, as its title shows it: the id, or the start of it. */
  private thread: string | null = null;
  private follower: RolloutFollower | null = null;
  private looking: Promise<void> | null = null;
  private lookAgain = false;
  private readonly timers = new Set<NodeJS.Timeout>();
  private watching: NodeJS.Timeout | undefined;
  private readonly firstReport: NodeJS.Timeout | undefined;
  private done = false;

  constructor(options: CodexObserverOptions) {
    const reports = versionAtLeast(options.version, STATE_REPORT_SINCE);
    super(options.thread, reports ? initialStatus() : unobservedStatus());
    this.main = this.status;
    this.home = codexHome(options.env);
    this.subagents = new CodexAgents(this.home, Date.now());
    this.watch();
    // One it goes on with has its file already: the conversation shows before the title names it.
    if (options.thread !== null) {
      this.thread = options.thread;
      this.look();
    }
    if (reports) {
      this.firstReport = setTimeout(() => {
        if (this.main.value === 'starting') this.setMain(unobservedStatus());
      }, FIRST_REPORT_WAIT_MS);
      this.firstReport.unref();
    }
  }

  get agents(): AgentInfo[] {
    return this.subagents.agents;
  }

  /** Codex calls itself idle while a selection stands where its input would be: its screen says. */
  get readsScreen(): boolean {
    return true;
  }

  inputOn(rows: readonly string[]): string[] | null {
    return inputOnScreen(rows);
  }

  get pasteSettle(): PasteSettle {
    return PASTE_SETTLE;
  }

  /** The CLI's output, as it comes: its reports are among it. */
  output(data: string): void {
    if (this.done) return;
    for (const sequence of this.osc.read(data)) {
      const report = stateReport(sequence);
      if (report) this.onReport(report);
      else {
        const thread = titleThread(sequence);
        if (thread !== null) this.onThread(thread);
      }
    }
  }

  /**
   * Text and Enter go to a session that is idle or at work (Codex queues what
   * comes during a turn), never to one that shows a dialog or has not said yet
   * that it started: its folder trust question may be up. One that reports
   * nothing (an older Codex) takes them as before.
   */
  acceptsInput(): boolean {
    return this.status.value === 'idle' || this.status.value === 'working' || this.status.value === 'unobserved';
  }

  exited(code: number, at: number): void {
    this.done = true;
    clearTimeout(this.firstReport);
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    super.exited(code, at);
    this.subagents.ended(at);
    this.main = this.status;
    this.watch();
  }

  private onReport(report: StateReport): void {
    clearTimeout(this.firstReport);
    const at = Date.now();
    if (this.telemetry.level !== 'full') {
      this.telemetry = { ...this.telemetry, level: 'full' };
      this.emit('change');
    }
    if (report.id !== null) {
      // A dialog of its own: it is there until taken back, whatever the conversation says meanwhile.
      if (report.state === 'blocked') this.dialogs.set(report.id, blockedStatus(report.kind, at, dialogReason(report.id)));
      else this.dialogs.delete(report.id);
      this.setStatus(this.shown());
      return;
    }
    const before = this.main;
    this.setMain(applyState(before, report, at));
    // A turn began or ended: its file has something new.
    if (this.main !== before) this.lookSoon();
  }

  /** The title names a thread: the one it started with, another after /new or /resume. */
  private onThread(thread: string): void {
    if (this.thread !== null && (thread.startsWith(this.thread) || this.thread.startsWith(thread))) return;
    const another = this.thread !== null;
    this.thread = thread;
    this.follower = null;
    // The context in use was the other conversation's.
    if (another && this.telemetry.contextPct !== null) {
      this.telemetry = { ...this.telemetry, contextPct: null };
      this.emit('change');
    }
    // One taken up again has its file already; a new one gets it with its first turn.
    this.look();
  }

  /** A dialog comes first: the newest of them, else what the conversation says. */
  private shown(): SessionStatus {
    if (this.main.value === 'exited') return this.main;
    let newest: SessionStatus | null = null;
    for (const dialog of this.dialogs.values()) if (!newest || dialog.at >= newest.at) newest = dialog;
    return newest ?? this.main;
  }

  private setMain(next: SessionStatus): void {
    this.main = next;
    this.watch();
    this.setStatus(this.shown());
  }

  /**
   * While it works or waits, while a sub-agent of it works (its turn may have ended meanwhile), and
   * all the while for one that tells no state, the files are looked at now and then: nothing else
   * says that they grew.
   */
  private watch(): void {
    const on = !this.done && ((this.main.value !== 'idle' && this.main.value !== 'starting') || this.subagents.busy);
    if (on === (this.watching !== undefined)) return;
    if (on) {
      this.watching = setInterval(() => this.look(), WATCH_MS);
      this.watching.unref();
    } else {
      clearInterval(this.watching);
      this.watching = undefined;
    }
  }

  private lookSoon(): void {
    this.look();
    for (const delay of LOOK_AGAIN_MS) {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        this.look();
      }, delay);
      timer.unref();
      this.timers.add(timer);
    }
  }

  /** Looks at the conversation's file, one look at a time. */
  private look(): void {
    if (this.done || this.thread === null) return;
    if (this.looking) {
      this.lookAgain = true;
      return;
    }
    this.looking = this.read()
      .catch(() => {})
      .finally(() => {
        this.looking = null;
        if (!this.lookAgain) return;
        this.lookAgain = false;
        this.look();
      });
  }

  private async read(): Promise<void> {
    const thread = this.thread;
    if (thread === null) return;
    if (!this.follower) {
      const found = await findRollout(this.home, thread);
      if (!found || this.done || this.thread !== thread) return;
      this.follower = new RolloutFollower(found.path);
      this.vendorSessionId = found.id;
      // A thread come back to (/resume to an earlier one of this session) is listed where it was.
      if (this.transcripts.at(-1)?.path !== found.path) this.transcripts = [...this.transcripts.filter((t) => t.path !== found.path), { vendorSessionId: found.id, path: found.path, since: Date.now() }];
      this.emit('change');
    }
    const follower = this.follower;
    await follower.read();
    const agents = await this.subagents.read(follower);
    if (this.done || this.follower !== follower) return;
    // What the file says is held against what is shown each time: the state a line belongs to may come after the line.
    const { model, effort, contextWindow, contextTokens, error } = follower.facts;
    const next = {
      ...this.telemetry,
      model: model ?? this.telemetry.model,
      effort: effort ?? this.telemetry.effort,
      contextWindow: contextWindow ?? this.telemetry.contextWindow,
      contextPct: contextTokens !== null && contextWindow !== null ? contextUsedPct(contextTokens, contextWindow) : this.telemetry.contextPct,
    };
    let changed = false;
    if (JSON.stringify(next) !== JSON.stringify(this.telemetry)) {
      this.telemetry = next;
      changed = true;
    }
    // A turn that failed says so in the terminal; why, the file says.
    if (error !== null && this.main.value === 'idle' && this.main.error && this.main.reason !== error) {
      this.main = { ...this.main, reason: error };
      const shown = this.shown();
      if (shown !== this.status) {
        this.status = shown;
        changed = true;
      }
    }
    if (agents) {
      changed = true;
      this.watch();
    }
    if (changed) this.emit('change');
  }
}
