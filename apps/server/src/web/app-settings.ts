// What the user chose in AgentHouse that outlives the web server: which
// executable runs each CLI, and whether the sessions started outside AgentHouse
// are watched. And one thing it found out: the Claude Code whose hook events did
// not come when it was to post them itself. The web server writes the file (one
// writer); the doctor only reads it.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Vendor } from '@agenthouse/protocol';
import { writeJsonFile } from '../shared/state';

export interface AppSettings {
  /** Per CLI, the executable to run instead of the one the user's shell runs. */
  cli: Partial<Record<Vendor, string>>;
  /** The Claude Code sessions started elsewhere are looked for and shown; on until the user turns it off. */
  external: boolean;
  /**
   * The version of the Claude Code a session of which was to post its hook events itself, and sent none:
   * sessions of that version are given commands for them. Another version is tried anew.
   */
  postedHooksLost?: string;
}

const FILE_VERSION = 1;

export const appSettingsFile = (stateDir: string) => path.join(stateDir, 'settings.json');

/** The settings as saved; a file that is missing, unreadable or of another shape counts as no choice made. */
export function readAppSettings(stateDir: string): AppSettings {
  const cli: AppSettings['cli'] = {};
  let external = true;
  let postedHooksLost: string | undefined;
  try {
    const data = JSON.parse(readFileSync(appSettingsFile(stateDir), 'utf8')) as { version?: unknown; cli?: Record<string, unknown>; external?: unknown; postedHooksLost?: unknown };
    if (data.version === FILE_VERSION) {
      if (data.cli && typeof data.cli === 'object') {
        for (const vendor of ['claude', 'codex'] as const) {
          const file = data.cli[vendor];
          if (typeof file === 'string' && path.isAbsolute(file)) cli[vendor] = file;
        }
      }
      external = data.external !== false;
      if (typeof data.postedHooksLost === 'string' && /^[\w.+-]{1,40}$/.test(data.postedHooksLost)) postedHooksLost = data.postedHooksLost;
    }
  } catch {
    // none chosen
  }
  return { cli, external, ...(postedHooksLost ? { postedHooksLost } : {}) };
}

/** A choice that could not be saved is refused: the caller hears of it. */
export function writeAppSettings(stateDir: string, settings: AppSettings): void {
  // Only what was turned off is written down: a file without it is one from before, or one left as it came.
  writeJsonFile(appSettingsFile(stateDir), {
    version: FILE_VERSION,
    cli: settings.cli,
    ...(settings.external ? {} : { external: false }),
    ...(settings.postedHooksLost ? { postedHooksLost: settings.postedHooksLost } : {}),
  });
}
