// What a pane shows of the changes in a session's folder, worked out from what
// the server read of git. Free of React.
import type { ChangedFile } from '@agenthouse/protocol';

// Files show their places at first while what is open stays this many lines: a page to read, and quick to draw.
export const OPEN_LINES = 400;

/** How many lines a file's changed places have, with the lines around them. */
export const linesOf = (file: ChangedFile): number => file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);

/**
 * The files that show their places before the user opens or folds any: from the top, each that
 * still fits. One that does not fit is folded, and those after it are still tried.
 */
export function openAtFirst(files: ChangedFile[]): Set<string> {
  const open = new Set<string>();
  let lines = 0;
  for (const file of files) {
    const own = linesOf(file);
    if (!own || lines + own > OPEN_LINES) continue;
    lines += own;
    open.add(file.path);
  }
  return open;
}

/** The lines that came and went, over all the files. */
export function totals(files: ChangedFile[]): { added: number; removed: number } {
  return files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
}

/** A path as the folder it is in (with its last `/`) and its name. A folder git lists as one thing (`inner/`) is named with its `/`. */
export function pathParts(path: string): [folder: string, name: string] {
  const cut = path.lastIndexOf('/', path.length - 2) + 1;
  return [path.slice(0, cut), path.slice(cut)];
}
