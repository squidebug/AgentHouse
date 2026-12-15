import type { AgentInfo } from '@agenthouse/protocol';
import { oneLine } from '../shared/conversation-log';
import { findRollout, RolloutFollower, type SpawnedAgent } from './rollout';

// A Codex session's sub-agents, as 0.174.0 has them: of either of its two kinds, the one the model
// uses (rollout.ts, SpawnedAgent; read in its source, `core/src/tools/handlers/multi_agents` and
// `multi_agents_v2`, `rollout/src/policy.rs`, and seen in the files of the second). Each is a
// conversation of its own with a file of its own, where the session's files are. What started it is
// in the file of the conversation that started it, the session's or another sub-agent's, and so is
// what was said of it since. Its own file says what Codex calls it (the second kind's nickname is
// there alone), what it runs with, the tokens it took and whether a turn of it is under way; until
// it has one, what the other file said of it stands. They run in the session's Codex process: one
// from before the process began (a conversation taken up again) runs no longer, whatever its file
// said last, and none runs once the process ended.

// The records' times are Codex's clock, the same as this one: this much is allowed between them.
const CLOCK_SLACK_MS = 1000;

/** What Codex's terminal calls a sub-agent: its nickname, and its role in brackets. */
export function agentLabel(nickname: string | null, role: string | null): string {
  if (nickname && role) return `${nickname} [${role}]`;
  return nickname ?? role ?? 'agent';
}

/** The name a sub-agent of the second kind was given for its task: the last part of its path (`/root/explorer`). */
export function taskName(path: string | null): string | null {
  return path?.split('/').filter(Boolean).at(-1) ?? null;
}

interface Child {
  spawn: SpawnedAgent;
  /** The sub-agent that started it; null when the session's own conversation did. */
  parentId: string | null;
  follower: RolloutFollower | null;
}

/** The sub-agents of one Codex session, followed through their files. */
export class CodexAgents {
  private readonly children = new Map<string, Child>();
  private list: AgentInfo[] = [];
  private exitedAt: number | null = null;

  /** `since`: when the session's process began. */
  constructor(
    private readonly home: string,
    private readonly since: number,
  ) {}

  /** In the order they were started. */
  get agents(): AgentInfo[] {
    return this.list;
  }

  /** Whether one of them is at work: the session's own state does not say. */
  get busy(): boolean {
    return this.list.some((agent) => agent.state === 'running');
  }

  /**
   * Reads what the sub-agents' files have gained, after the session's own was read: true when
   * anything said of them changed. A sub-agent's file is looked for until it is there (it comes
   * with its first turn), and read as it grows; the sub-agents it starts are followed the same way.
   */
  async read(main: RolloutFollower): Promise<boolean> {
    this.learn(null, main);
    // A Map is gone through with what is added to it meanwhile: a sub-agent's own are read in the same pass.
    for (const [id, child] of this.children) {
      if (!child.follower) {
        const found = await findRollout(this.home, id).catch(() => null);
        if (found) child.follower = new RolloutFollower(found.path);
      }
      if (!child.follower) continue;
      await child.follower.read().catch(() => false);
      this.learn(id, child.follower);
    }
    return this.refresh();
  }

  /** The session's process ended: none of them runs any longer. True when that changed what is said of them. */
  ended(at: number): boolean {
    this.exitedAt ??= at;
    return this.refresh();
  }

  /** What the file of `parentId`'s conversation (null: the session's own) says of the sub-agents it started; only that file says it. */
  private learn(parentId: string | null, follower: RolloutFollower): void {
    for (const spawn of follower.spawned.values()) {
      const child = this.children.get(spawn.id);
      if (!child) {
        if (spawn.id !== parentId) this.children.set(spawn.id, { spawn, parentId, follower: null });
      } else if (child.parentId === parentId) child.spawn = spawn;
    }
  }

  private refresh(): boolean {
    const next = [...this.children.values()].map((child) => this.info(child));
    if (JSON.stringify(next) === JSON.stringify(this.list)) return false;
    this.list = next;
    return true;
  }

  private info({ spawn, parentId, follower }: Child): AgentInfo {
    const facts = follower?.facts ?? null;
    // What tells last how it is: its own file (a turn begun, or ended), or what its starter's file said.
    const started = facts?.turnStartedAt ?? null;
    const ended = facts?.turnEndedAt ?? null;
    const own = started === null ? null : ended !== null && ended >= started ? { running: false, at: ended } : { running: true, at: started };
    const told = spawn.said === null ? null : { running: spawn.said === 'running', at: spawn.saidAt };
    const latest = !own ? told : !told || own.at >= told.at ? own : told;
    // Started, and nothing said of it since: at work.
    let running = latest ? latest.running : true;
    let at = latest?.at ?? spawn.at;
    // Where its own file says when its turn ended, that is when it stopped, though more was said since.
    if (!running && own && !own.running) at = Math.min(at, own.at);
    if (running && this.exitedAt !== null) [running, at] = [false, this.exitedAt];
    else if (running && at < this.since - CLOCK_SLACK_MS) running = false;
    // What it is called: the first kind's call names it; the second kind's own file does.
    const me = follower?.identity ?? null;
    const nickname = spawn.nickname ?? me?.nickname ?? null;
    const role = spawn.role ?? me?.role ?? null;
    const task = taskName(spawn.path ?? me?.path ?? null);
    return {
      id: spawn.id,
      parentId,
      agentType: nickname || role ? agentLabel(nickname, role) : (task ?? agentLabel(null, null)),
      // What it was asked, or the name its task was given where what it was asked is sealed.
      description: spawn.prompt ? oneLine(spawn.prompt) : task,
      state: running ? 'running' : 'stopped',
      tool: null,
      asking: false,
      model: facts?.model ?? spawn.model,
      tokens: facts?.totalTokens ?? null,
      startedAt: spawn.at,
      endedAt: running ? null : at,
      transcriptPath: follower?.path ?? null,
    };
  }
}
