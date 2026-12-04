// Which character each session has in the page: a number, given by the web
// server the first time it lists the session and kept in faces.json, so a session
// has the same character in every browser and after a restart. What a number looks
// like is the page's to say (twelve animals, then the same twelve in other colors).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { SessionInfo } from '@agenthouse/protocol';
import { notSaved, writeJsonFile } from '../shared/state';

const FILE_VERSION = 1;
// The page has this many characters before it starts over with the same ones in other colors.
const KINDS = 12;
// The numbers of this many sessions that are not listed are kept, for the ones that come back.
const KEPT_UNLISTED = 200;

export const facesFile = (stateDir: string) => path.join(stateDir, 'faces.json');

export class Faces {
  private readonly faces = new Map<string, number>();

  constructor(private readonly file: string) {
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; faces?: unknown };
      if (data.version === FILE_VERSION && typeof data.faces === 'object' && data.faces !== null) {
        for (const [id, face] of Object.entries(data.faces)) if (Number.isSafeInteger(face) && (face as number) >= 0) this.faces.set(id, face as number);
      }
    } catch {
      // none yet, or unreadable: start over
    }
  }

  /**
   * The same sessions, each with its number. One that has none yet gets, in the order of the list,
   * the lowest number under twelve that no listed session has; when the ended ones hold the rest
   * of the twelve, the lowest that no running session has; and past twelve running, the next
   * number on. So the sessions on the page differ while they can, those that run differ before
   * the same character comes in other colors, and a session keeps its number while it is listed.
   * One that is not listed for a while has its number when it is listed again (a session started
   * elsewhere, which a web server that has just started does not know of yet), though by then
   * another may have been given the same; the oldest of those not listed are forgotten.
   */
  of(sessions: SessionInfo[]): SessionInfo[] {
    let changed = false;
    const listed = new Set(sessions.map((session) => session.id));
    const unlisted = [...this.faces.keys()].filter((id) => !listed.has(id));
    for (const id of unlisted.slice(0, Math.max(0, unlisted.length - KEPT_UNLISTED))) {
      this.faces.delete(id);
      changed = true;
    }
    const held = new Set<number>();
    const running = new Set<number>();
    for (const session of sessions) {
      const face = this.faces.get(session.id);
      if (face === undefined) continue;
      held.add(face);
      if (session.state === 'running') running.add(face);
    }
    const lowest = (taken: Set<number>, under = Infinity): number | null => {
      for (let face = 0; face < under; face += 1) if (!taken.has(face)) return face;
      return null;
    };
    for (const session of sessions) {
      if (this.faces.has(session.id)) continue;
      const face = lowest(held, KINDS) ?? lowest(running, KINDS) ?? lowest(held)!;
      held.add(face);
      running.add(face);
      this.faces.set(session.id, face);
      changed = true;
    }
    if (changed) this.save();
    return sessions.map((session) => ({ ...session, face: this.faces.get(session.id)! }));
  }

  private save(): void {
    try {
      writeJsonFile(this.file, { version: FILE_VERSION, faces: Object.fromEntries(this.faces) });
    } catch (error) {
      // Kept in memory; the next change tries again.
      notSaved(this.file, error);
    }
  }
}
