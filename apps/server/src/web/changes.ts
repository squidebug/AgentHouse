// What is changed in a session's folder and not committed, as git tells it: the
// files that differ from the last commit, each with the places that changed, and
// the files git does not know yet. Read when a page asks, and only read: nothing
// here writes to the repository, its index included.
import { execFile } from 'node:child_process';
import { lstat, open } from 'node:fs/promises';
import path from 'node:path';
import type { ChangedFile, ChangeHunk, ChangeLine, Changes } from '@agenthouse/protocol';
import { childEnv } from '../shared/child-env';
import { findOnPath } from './cli/resolve';

// A page is told this much at most: of the files, of one file's lines, of a file git does not know.
export const MAX_FILES = 200;
export const MAX_LINES = 1500;
const MAX_ALL_LINES = 20_000;
const MAX_NEW_BYTES = 256 * 1024;
// What git may print, and how long it may take, before its answer is given up.
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
// The tree with nothing in it, which every repository knows: what a repository without a commit is compared with.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * The git the user's shell runs: the first on PATH that is a program (found as the CLIs are, never
 * in the current folder). Null without one.
 */
export function gitProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  return findOnPath('git', env).find((file) => process.platform !== 'win32' || /\.exe$/i.test(file)) ?? null;
}

// A repository's own configuration can name programs for git to run. None of them is run for a
// page's question: no file system monitor, no pager, and (with each diff) no diff or text
// conversion program. Paths are printed as they are, not escaped byte by byte.
const QUIET = ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false'];
const PLAIN = ['--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', '-M'];

interface Said {
  ok: boolean;
  out: string;
}

/** What git prints for a question, asked in a folder. Not `ok` when it failed, took too long or printed too much. */
function ask(git: string, cwd: string, args: string[]): Promise<Said> {
  return new Promise((resolve) => {
    execFile(
      git,
      [...QUIET, ...args],
      { cwd, env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0' }, timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout) => resolve({ ok: !error, out: String(stdout ?? '') }),
    );
  });
}

interface Counted {
  path: string;
  from?: string;
  added: number;
  removed: number;
  binary: boolean;
}

/**
 * The files of `git diff --numstat -z`, in its order: `added<TAB>removed<TAB>path<NUL>`, a renamed one
 * as `added<TAB>removed<TAB><NUL>from<NUL>to<NUL>`, and `-` for both counts of a file that is not text.
 */
export function countedFiles(out: string): Counted[] {
  const parts = out.split('\0');
  const files: Counted[] = [];
  for (let at = 0; at < parts.length; at += 1) {
    const found = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(parts[at]!);
    if (!found) continue;
    const [, added, removed, name] = found as unknown as [string, string, string, string];
    const counts = { added: Number(added) || 0, removed: Number(removed) || 0, binary: added === '-' };
    if (name) files.push({ path: name, ...counts });
    else {
      const [from, to] = [parts[at + 1], parts[at + 2]];
      at += 2;
      if (from && to) files.push({ path: to, from, ...counts });
    }
  }
  return files;
}

/** What a patch says of one file: what became of it, and its changed places (`cut` when they are more than a page is told). */
interface Patched {
  state: ChangedFile['state'];
  hunks: ChangeHunk[];
  cut: boolean;
}

/**
 * A patch of `git diff` as its files, in its order. Which file each is, the counts tell
 * (`countedFiles`, asked for with the same words): a patch writes a path so that a blank in it
 * cannot be told from the blank between its two names.
 */
export function patchedFiles(patch: string): Patched[] {
  const files: Patched[] = [];
  let file: Patched | null = null;
  let hunk: ChangeHunk | null = null;
  let lines = 0;
  let [was, is] = [0, 0];
  for (const raw of patch.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      file = { state: 'changed', hunks: [], cut: false };
      files.push(file);
      hunk = null;
      lines = 0;
      continue;
    }
    if (!file) continue;
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
    if (head) {
      [was, is] = [Number(head[1]), Number(head[2])];
      hunk = null;
      if (lines >= MAX_LINES) file.cut = true;
      else file.hunks.push((hunk = { head: head[3]!.replace(/\r$/, ''), lines: [] }));
      continue;
    }
    if (!hunk) {
      // Before its first place a file says what became of it. After a place that was cut, its lines are passed over.
      if (file.hunks.length || file.cut) continue;
      if (raw.startsWith('new file mode')) file.state = 'new';
      else if (raw.startsWith('deleted file mode')) file.state = 'gone';
      else if (raw.startsWith('rename from ')) file.state = 'renamed';
      continue;
    }
    const sign = raw[0];
    // `\ No newline at end of file`, and the empty piece after the last line, are no lines of the file.
    if (sign !== '+' && sign !== '-' && sign !== ' ') continue;
    if (lines >= MAX_LINES) {
      file.cut = true;
      hunk = null;
      continue;
    }
    const line: ChangeLine = { sign, was: sign === '+' ? null : was, is: sign === '-' ? null : is, text: raw.slice(1).replace(/\r$/, '') };
    if (sign !== '+') was += 1;
    if (sign !== '-') is += 1;
    hunk.lines.push(line);
    lines += 1;
  }
  return files;
}

/** A file git does not know yet, as one that is all new. Only a file of its own is read: not what a link leads to. */
async function unknownFile(root: string, name: string): Promise<ChangedFile> {
  const file: ChangedFile = { path: name, state: 'new', added: 0, removed: 0, binary: false, hunks: [], cut: false };
  try {
    const full = path.join(root, name);
    if (!(await lstat(full)).isFile()) return file;
    const handle = await open(full, 'r');
    let bytes: Buffer;
    try {
      const buffer = Buffer.alloc(MAX_NEW_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      bytes = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
    if (bytes.includes(0)) return { ...file, binary: true };
    const over = bytes.length > MAX_NEW_BYTES;
    const text = bytes.subarray(0, MAX_NEW_BYTES).toString('utf8');
    const all = text.split('\n');
    // The piece after the last line end is no line; of a file read in part, it is a line cut short.
    if (all.at(-1) === '' || over) all.pop();
    const shown = all.slice(0, MAX_LINES);
    const lines = shown.map((words, index): ChangeLine => ({ sign: '+', was: null, is: index + 1, text: words.replace(/\r$/, '') }));
    return { ...file, added: all.length, hunks: lines.length ? [{ head: '', lines }] : [], cut: over || all.length > shown.length };
  } catch {
    // gone since git listed it, or not to be read: listed without its lines
    return file;
  }
}

/**
 * What is changed in a folder's repository and not committed: against the last commit (staged or
 * not), with the files git does not know and does not ignore. The whole repository the folder is in,
 * by paths from its top.
 */
export async function changesOf(cwd: string, git: string | null = gitProgram()): Promise<Changes> {
  const none: Changes = { branch: null, files: [], cut: false };
  if (!git) return { ...none, missing: 'git' };
  const top = await ask(git, cwd, ['rev-parse', '--show-toplevel']);
  const root = top.out.replace(/\r?\n$/, '');
  if (!top.ok || !root) return { ...none, missing: 'repository' };
  const [branch, commit] = await Promise.all([ask(git, root, ['symbolic-ref', '--short', '-q', 'HEAD']), ask(git, root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])]);
  const against = commit.ok ? 'HEAD' : EMPTY_TREE;
  const [counts, patch, others] = await Promise.all([
    ask(git, root, ['diff', '--numstat', '-z', ...PLAIN, against, '--']),
    ask(git, root, ['diff', '--unified=3', ...PLAIN, against, '--']),
    ask(git, root, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const counted = countedFiles(counts.out);
  const patched = patch.ok ? patchedFiles(patch.out) : [];
  // The two answers list the same files in the same order. Should they not (a file changed between
  // the two questions), no place is put under a name that may not be its own.
  const paired = patched.length === counted.length;
  const known = counted.map((file, index): ChangedFile => {
    const places = paired ? patched[index]! : { state: file.from ? ('renamed' as const) : ('changed' as const), hunks: [], cut: !file.binary };
    return { ...file, ...places };
  });
  const unknown = others.ok ? others.out.split('\0').filter(Boolean) : [];
  const total = known.length + unknown.length;
  const room = Math.max(0, MAX_FILES - known.length);
  const added = await Promise.all(unknown.slice(0, room).map((name) => unknownFile(root, name)));
  const files = [...known.slice(0, MAX_FILES), ...added].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  // All of it together stays an answer a page can take: past that many lines, a file is listed without its places.
  let lines = 0;
  for (const file of files) {
    const own = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    if (lines + own > MAX_ALL_LINES) Object.assign(file, { hunks: [], cut: true });
    else lines += own;
  }
  return { branch: branch.ok ? branch.out.trim() || null : null, files, cut: total > files.length || !counts.ok };
}
