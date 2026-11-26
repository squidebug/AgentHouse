// What the app keeps between its runs, in its own folder of the state folder:
// small JSON files, written the way the servers write theirs there (whole or
// not at all, for the user alone).
import { readFileSync } from 'node:fs';
import { writeJsonFile } from '../../server/src/shared/state';

/** What a file holds; undefined when there is none, or it is not JSON. */
export function readKept(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Nothing the app keeps is worth stopping for: what could not be written is as it was before. */
export function writeKept(file: string, value: unknown): void {
  try {
    writeJsonFile(file, value);
  } catch {
    // not kept
  }
}
