// What is changed in a session's folder and not committed, as git tells it: the
// files that differ from the last commit, each with the places that changed, and
// the files git does not know yet. Read when a page asks, and only read: nothing
// here writes to the repository, its index included.
import { execFile } from 'node:child_process';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ChangedFile, ChangeHunk, ChangeLine, Changes } from '@agenthouse/protocol';
import { childEnv, envWithout } from '../shared/child-env';
import { findOnPath } from './cli/resolve';

// A page is told this much at most: of the files, of one file's lines, of a file git does not know.
export const MAX_FILES = 200;
export const MAX_LINES = 1500;
const MAX_ALL_LINES = 20_000;
// A line is told this far, and all the lines of an answer together this far: a file of one line can be megabytes.
export const MAX_LINE_CHARS = 2000;
const MAX_ALL_CHARS = 4_000_000;
const MAX_NEW_BYTES = 256 * 1024;
// What git may print, and how long it may take, before its answer is given up.
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
// The tree with nothing in it, which every repository knows: what a repository without a commit is compared with.
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/**
 * The first git on PATH that is a program (found as the CLIs are, never in the current folder; on
 * Windows an exe, not a script of that name). Null without one.
 */
export function gitProgram(env: NodeJS.ProcessEnv = process.env): string | null {
  return findOnPath('git', env).find((file) => process.platform !== 'win32' || /\.exe$/i.test(file)) ?? null;
}

// A repository's own configuration can name programs for git to run. Those that can be turned off
// are, for a page's question: no file system monitor, no pager, and (with each diff) no diff or
// text conversion program. A filter the repository names for its files (`filter.<name>.clean`)
// cannot be: git runs it to compare a file, as it does for `git status` in a terminal there. A
// folder that only looks like the inside of a repository is not taken for one. What the user set
// for the look of a diff does not change what is read here (an empty line stays a line).
const QUIET = ['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-c', 'safe.bareRepository=explicit', '-c', 'diff.suppressBlankEmpty=false'];
const PLAIN = ['--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', '-M'];

/**
 * The environment git is asked in: the server's own without what would point git at another
 * repository, index or configuration than the folder's (`GIT_DIR` and the like, which a server
 * started from a git hook inherits), and with no question asked on a terminal.
 */
export function gitEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env = childEnv(source);
  return { ...envWithout(env, Object.keys(env).filter((name) => /^GIT_/i.test(name))), GIT_TERMINAL_PROMPT: '0' };
}

interface Said {
  ok: boolean;
  /** Git ran and said no by its exit code: not a timeout, not an answer too long, not a git that did not start. */
  no: boolean;
  out: string;
}

/** What git prints for a question, asked in a folder. Not `ok` when it failed, took too long or printed too much. */
function ask(git: string, cwd: string, args: string[]): Promise<Said> {
  return new Promise((resolve) => {
    execFile(
      git,
      [...QUIET, ...args],
      { cwd, env: gitEnv(), timeout: TIMEOUT_MS, windowsHide: true, encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES },
      (error, stdout) => resolve({ ok: !error, no: !!error && typeof error.code === 'number' && !error.killed, out: String(stdout ?? '') }),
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

/** A line as a page is told it: without its line end, and no longer than a line may be. */
const told = (words: string): string => words.replace(/\r$/, '').slice(0, MAX_LINE_CHARS);
const tooLong = (words: string): boolean => words.length > MAX_LINE_CHARS + 1;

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
      else file.hunks.push((hunk = { head: told(head[3]!), lines: [] }));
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
    const words = raw.slice(1);
    if (tooLong(words)) file.cut = true;
    const line: ChangeLine = { sign, was: sign === '+' ? null : was, is: sign === '-' ? null : is, text: told(words) };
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
    const lines = shown.map((words, index): ChangeLine => ({ sign: '+', was: null, is: index + 1, text: told(words) }));
    return { ...file, added: all.length, hunks: lines.length ? [{ head: '', lines }] : [], cut: over || all.length > shown.length || shown.some(tooLong) };
  } catch {
    // gone since git listed it, or not to be read: listed without its lines
    return file;
  }
}

/** A path as it really is, links followed; one that is not there, as it is written. */
async function real(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch {
    return path.resolve(file);
  }
}

const inside = (folder: string, file: string): boolean => {
  const from = path.relative(folder, file);
  return from === '' || (!from.startsWith('..') && !path.isAbsolute(from));
};

/**
 * What is changed in a folder's repository and not committed: against the last commit (staged or
 * not), with the files git does not know and does not ignore. The whole repository the folder is in,
 * by paths from its top. `keepOut` names files and folders that are never read, whatever repository
 * they lie in (the state folder, the CLIs' credentials): git is asked for everything but them, so
 * they are neither listed nor compared, and a repository inside one of them is not read at all.
 */
export async function changesOf(cwd: string, git: string | null = gitProgram(), keepOut: readonly string[] = []): Promise<Changes> {
  const none: Changes = { branch: null, files: [], cut: false };
  if (!git) return { ...none, missing: 'git' };
  if (!(await stat(cwd).then((found) => found.isDirectory(), () => false))) return { ...none, missing: 'folder' };
  const top = await ask(git, cwd, ['rev-parse', '--show-toplevel']);
  const root = top.out.replace(/\r?\n$/, '');
  if (!top.ok || !root) return { ...none, missing: 'repository' };
  const rootReal = await real(root);
  // A repository whose configuration names another folder for its files (`core.worktree`) is not this folder's.
  if (!inside(rootReal, await real(cwd))) return { ...none, missing: 'repository' };
  const kept = await Promise.all(keepOut.map(real));
  if (kept.some((one) => inside(one, rootReal))) return { ...none, cut: true };
  const magic = process.platform === 'win32' ? 'top,exclude,literal,icase' : 'top,exclude,literal';
  const all = ['--', ':(top)', ...kept.filter((one) => inside(rootReal, one)).map((one) => `:(${magic})${path.relative(rootReal, one).split(path.sep).join('/')}`)];
  const [branch, commit] = await Promise.all([ask(git, root, ['symbolic-ref', '--short', '-q', 'HEAD']), ask(git, root, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])]);
  // No commit yet is git's own answer; a git that gave none (too slow) says nothing of the repository.
  if (!commit.ok && !commit.no) return { ...none, cut: true };
  const against = commit.ok ? 'HEAD' : EMPTY_TREE;
  const [counts, patch, others] = await Promise.all([
    ask(git, root, ['diff', '--numstat', '-z', ...PLAIN, against, ...all]),
    ask(git, root, ['diff', '--unified=3', ...PLAIN, against, ...all]),
    ask(git, root, ['ls-files', '--others', '--exclude-standard', '-z', ...all]),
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
  // All of it together stays an answer a page can take: past that many lines, or that much text, a file is listed without its places.
  let [lines, chars] = [0, 0];
  for (const file of files) {
    const own = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    const text = file.hunks.reduce((sum, hunk) => hunk.lines.reduce((size, line) => size + line.text.length, sum), 0);
    if (lines + own > MAX_ALL_LINES || chars + text > MAX_ALL_CHARS) Object.assign(file, { hunks: [], cut: true });
    else [lines, chars] = [lines + own, chars + text];
  }
  // Whatever git did not answer, the page is told that it sees a part.
  return { branch: branch.ok ? branch.out.trim() || null : null, files, cut: total > files.length || !counts.ok || !patch.ok || !others.ok };
}
