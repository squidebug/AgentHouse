import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { MemoryFile, SessionInfo, SkillInfo } from '@agenthouse/protocol';
import { obj } from '../claude/json';
import { noteHeader, noteInside, noteStart } from '../claude/notes';
import { namesHost } from '../shared/conversation-file';
import { isCodexRollout } from './rollout';

// What the Codex CLI reads into a session by itself, as 0.174.0 does it on Windows (seen with
// `codex debug prompt-input`, which prints what the model is given without asking it anything,
// and read in its source, `core/src/agents_md.rs`, `codex-home/src/instructions` and
// `ext/skills/src/host_roots.rs`):
//  - Instructions: one file of its home folder, for every project (AGENTS.override.md, else
//    AGENTS.md: the first that is not empty), then one in each folder from the project's root (the
//    nearest folder at or above the session's with a `.git`; the session's folder alone when there
//    is none) down to the session's: AGENTS.override.md where there is one, else AGENTS.md. Nothing
//    above the root is read. (Its settings can name other root markers and other file names; the
//    defaults are taken here, as the user's settings are not read.)
//  - Skills: a SKILL.md each, whose header names it and says what it is for, in a folder anywhere
//    under `.agents/skills` or `.codex/skills` of those same folders (a `.codex` that is its home
//    folder is not the project's), under `skills` of its home folder and `.agents/skills` of the
//    user's (the user's own), and under `skills/.system` of its home folder (Codex's own).
//  - The skills a conversation was given are in its file: a developer message near its start holds
//    a `<skills_instructions>` block with the folders they lie in (`` - `r0` = `<path>` ``) and a
//    line for each (`- name: what it is for (file: r0/<folder>/SKILL.md)`).
// Listed for the user to read and edit; only files that exist, and only notes (see noteInside).

const MAX_SKILLS = 500;
// How far below a skills folder a skill's own folder is looked for, as Codex looks.
const SKILL_DEPTH = 6;
// The listing comes with the first turn; this much of the file is read for it.
const HEAD_BYTES = 4 * 1024 * 1024;
const ABOUT_CHARS = 300;
// A name names a file in a request: only what a skill can be called.
const NAME = /^[A-Za-z0-9][\w.-]{0,63}(?::[\w.-]{1,64})?$/;
const SKILL_FILE = 'SKILL.md';

const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

/** Where a Codex session's notes are besides its own folders: Codex's home folder (`CODEX_HOME`), and the user's. */
export interface CodexDirs {
  home: string;
  user: string;
}

/**
 * The folders a session's project notes come from: its project's root (the
 * nearest folder at or above the session's with a `.git`) down to its own
 * folder; outside a project, its own folder alone.
 */
export async function projectFolders(cwd: string): Promise<string[]> {
  const start = path.resolve(cwd);
  const folders: string[] = [];
  for (let dir = start; ; ) {
    folders.unshift(dir);
    if (await exists(path.join(dir, '.git'))) return folders;
    const up = path.dirname(dir);
    if (up === dir) return [start];
    dir = up;
  }
}

const INSTRUCTIONS = ['AGENTS.override.md', 'AGENTS.md'];

/** The file of a project's folder Codex reads: AGENTS.override.md where there is one, else AGENTS.md. */
async function instructionsIn(dir: string): Promise<string | null> {
  for (const name of INSTRUCTIONS) if (await exists(path.join(dir, name))) return name;
  return null;
}

/** The user's file Codex reads: the first that is not empty; where both are, the first that is there. */
async function userInstructions(home: string): Promise<string | null> {
  let first: string | null = null;
  for (const name of INSTRUCTIONS) {
    const start = await noteStart(path.join(home, name)).catch(() => null);
    if (start === null) continue;
    if (start.trim()) return name;
    first ??= name;
  }
  return first;
}

/**
 * The instruction files Codex reads into a session, as they are on disk now:
 * the user's, then the project's from its root down to the session's folder.
 * A file of the project is named as it lies from the session's folder.
 */
export async function codexInstructionFiles(session: Pick<SessionInfo, 'cwd'>, { home }: Pick<CodexDirs, 'home'>): Promise<MemoryFile[]> {
  const none = { title: null, about: null, type: null };
  const files: MemoryFile[] = [];
  const user = await userInstructions(home);
  const userReal = user && (await noteInside(home, path.join(home, user)));
  if (user && userReal) files.push({ id: 'user', kind: 'instructions', scope: 'user', name: user, path: userReal, ...none });
  const folders = await projectFolders(session.cwd);
  for (const dir of folders) {
    const name = await instructionsIn(dir);
    const real = name && (await noteInside(folders[0]!, path.join(dir, name)));
    if (!name || !real) continue;
    const shown = path.relative(path.resolve(session.cwd), path.join(dir, name)).replace(/\\/g, '/');
    files.push({ id: `project:${shown}`, kind: 'instructions', scope: 'project', name: shown, path: real, ...none });
  }
  return files;
}

interface SkillRoot {
  dir: string;
  source: 'project' | 'user';
}

/** The folders the project's and the user's own skills lie in: the session's folder's first, then those above it, then the user's. */
async function skillRoots(cwd: string, { home, user }: CodexDirs): Promise<SkillRoot[]> {
  const codex = path.resolve(home).toLowerCase();
  const project = (await projectFolders(cwd)).reverse().flatMap((dir) => [
    path.join(dir, '.agents', 'skills'),
    ...(path.resolve(dir, '.codex').toLowerCase() === codex ? [] : [path.join(dir, '.codex', 'skills')]),
  ]);
  return [...project.map((dir) => ({ dir, source: 'project' as const })), { dir: path.join(home, 'skills'), source: 'user' }, { dir: path.join(user, '.agents', 'skills'), source: 'user' }];
}

interface FoundSkill {
  name: string;
  about: string | null;
  /** Its SKILL.md, by its real path. */
  path: string;
}

/**
 * The skills under a skills folder: a folder each with a SKILL.md, at most a
 * few folders down, named by its header (else by its folder). A folder whose
 * name begins with a dot (Codex's own `.system`) and a link are not looked into.
 */
async function skillsUnder(root: string): Promise<FoundSkill[]> {
  const found: FoundSkill[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (found.length >= MAX_SKILLS) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    if (entries.some((entry) => entry.isFile() && entry.name === SKILL_FILE)) {
      const real = await noteInside(root, path.join(dir, SKILL_FILE));
      if (!real) return;
      const header = await noteStart(real).then(noteHeader, () => ({ title: null, about: null }));
      const name = header.title ?? path.basename(dir);
      if (NAME.test(name) && !name.includes(':')) found.push({ name, about: header.about, path: real });
      return;
    }
    if (depth >= SKILL_DEPTH) return;
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) await walk(path.join(dir, entry.name), depth + 1);
    }
  };
  await walk(root, 0);
  return found;
}

/** The project's and the user's own skills, by name: where a name is in more than one folder, the first folder's. */
async function ownSkills(cwd: string, dirs: CodexDirs): Promise<Map<string, FoundSkill & { source: SkillRoot['source'] }>> {
  const skills = new Map<string, FoundSkill & { source: SkillRoot['source'] }>();
  for (const root of await skillRoots(cwd, dirs)) {
    for (const skill of await skillsUnder(root.dir)) if (!skills.has(skill.name) && skills.size < MAX_SKILLS) skills.set(skill.name, { ...skill, source: root.source });
  }
  return skills;
}

/**
 * The file a skill of the project or of the user is written in (its SKILL.md),
 * when it is a note of the folder it lies in. A skill of Codex's own or of a
 * plugin has none to edit.
 */
export async function codexSkillFile(cwd: string, dirs: CodexDirs, name: string): Promise<{ source: 'project' | 'user'; path: string } | null> {
  if (!NAME.test(name) || name.includes(':')) return null;
  const skill = (await ownSkills(cwd, dirs)).get(name);
  return skill ? { source: skill.source, path: skill.path } : null;
}

export interface ListedCodexSkill {
  name: string;
  about: string | null;
  /** Its SKILL.md as the listing names it, when it does. */
  file: string | null;
}

/** The skills of a `<skills_instructions>` block, in its order. */
export function skillsOfListing(text: string): ListedCodexSkill[] {
  const start = text.indexOf('<skills_instructions>');
  const end = text.indexOf('</skills_instructions>', start);
  if (start < 0 || end < 0) return [];
  const block = text.slice(start, end);
  const roots = new Map<string, string>();
  for (const [, id, dir] of block.matchAll(/^- `(r\d+)` = `([^`\r\n]+)`\s*$/gm)) roots.set(id!, dir!);
  const available = block.slice(Math.max(0, block.indexOf('### Available skills')));
  const skills: ListedCodexSkill[] = [];
  const seen = new Set<string>();
  for (const line of available.split(/\r?\n/)) {
    if (/^#{1,3} /.test(line) && !line.startsWith('### Available skills')) break;
    const match = line.match(/^- ([^:\s][^:]*?): (.*)$/);
    if (!match || !NAME.test(match[1]!) || seen.has(match[1]!) || skills.length >= MAX_SKILLS) continue;
    seen.add(match[1]!);
    const file = match[2]!.match(/\s*\(file: (r\d+)\/([^)]+)\)\s*$/);
    const about = (file ? match[2]!.slice(0, file.index) : match[2]!).trim();
    const dir = file ? roots.get(file[1]!) : undefined;
    skills.push({ name: match[1]!, about: about ? about.slice(0, ABOUT_CHARS) : null, file: dir ? path.join(dir, file![2]!) : null });
  }
  return skills;
}

/** The text of a developer message record of a Codex conversation file; null for any other record. */
function developerText(record: unknown): string | null {
  const payload = obj(obj(record)?.payload);
  if (obj(record)?.type !== 'response_item' || payload?.type !== 'message' || payload.role !== 'developer' || !Array.isArray(payload.content)) return null;
  return payload.content.map((part) => obj(part)?.text).filter((text): text is string => typeof text === 'string').join('\n');
}

/** The skills a Codex conversation file lists, in its order; none when it has no listing (or cannot be read). */
export async function listedCodexSkills(rollout: string): Promise<ListedCodexSkill[]> {
  const stream = createReadStream(rollout, { encoding: 'utf8', end: HEAD_BYTES - 1 });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes('skills_instructions')) continue;
      let text: string | null = null;
      try {
        text = developerText(JSON.parse(line));
      } catch {
        // the line the read was cut in
      }
      const skills = text ? skillsOfListing(text) : [];
      if (skills.length) return skills;
    }
  } catch {
    // gone, or not ours to read
  } finally {
    lines.close();
    stream.destroy();
  }
  return [];
}

/** Where a skill of a listing comes from, by the folder its file lies in: Codex's own, the project's, the user's, a plugin's. */
function sourceOf(file: string | null, roots: SkillRoot[], home: string): SkillInfo['source'] {
  if (!file) return 'builtin';
  const inside = (dir: string) => {
    const rel = path.relative(dir, file);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  if (inside(path.join(home, 'skills', '.system'))) return 'builtin';
  const root = roots.find((candidate) => inside(candidate.dir));
  if (root) return root.source;
  return inside(path.join(home, 'plugins')) ? 'plugin' : 'builtin';
}

/**
 * The skills of a Codex session's conversation (its latest, after /new), with
 * where each comes from and whether its file can be edited, then the project's
 * and the user's own that lie in their folders and no listing names: written
 * since the conversation began, or there is no conversation yet.
 */
export async function codexSkillsOf(session: Pick<SessionInfo, 'cwd' | 'transcripts' | 'invoked'>, dirs: CodexDirs): Promise<SkillInfo[]> {
  const { home } = dirs;
  const rollout = [...session.transcripts].reverse().find((segment) => isCodexRollout(segment.path, home));
  const used = new Set(session.invoked);
  // Codex names a file by its real path; a folder may be named in a short form (a temp folder's 8.3 name).
  const real = (file: string) => realpath(file).catch(() => path.resolve(file));
  // A file the listing names is text of the conversation's file, which holds others' words too: one
  // on another machine, or named as a device, is held against the folders as it is written and
  // never asked of the file system (namesHost says why).
  const named = (file: string) => (namesHost(file) ? path.resolve(file) : real(file));
  const realRoots = async () => Promise.all((await skillRoots(session.cwd, dirs)).map(async (root) => ({ ...root, dir: await real(root.dir) })));
  const [listed, own, roots, realHome] = await Promise.all([rollout ? listedCodexSkills(rollout.path) : Promise.resolve([]), ownSkills(session.cwd, dirs), realRoots(), real(home)]);
  const skills: SkillInfo[] = await Promise.all(
    listed.map(async ({ name, about, file }): Promise<SkillInfo> => {
      const source = sourceOf(file && (await named(file)), roots, realHome);
      return { name, about, source, used: used.has(name), editable: own.get(name)?.source === source };
    }),
  );
  const known = new Set(skills.map((skill) => skill.name));
  for (const [name, skill] of own) {
    if (known.has(name) || skills.length >= MAX_SKILLS) continue;
    skills.push({ name, about: skill.about, source: skill.source, used: used.has(name), editable: true });
  }
  return skills;
}
