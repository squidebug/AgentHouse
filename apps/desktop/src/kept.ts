// What the app keeps between its runs, in its own folder of the state folder:
// small JSON files, each written whole or not at all, like the others there.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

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
    writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch {
    // not kept
  }
}
