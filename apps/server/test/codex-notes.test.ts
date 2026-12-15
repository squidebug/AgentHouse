import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import type { SessionInfo } from '@agenthouse/protocol';
import { codexInstructionFiles, codexSkillFile, codexSkillsOf, listedCodexSkills, projectFolders, skillsOfListing } from '../src/codex/notes';
import { namesHost } from '../src/shared/conversation-file';

// What Codex 0.174.0 reads into a session by itself was seen with `codex debug prompt-input` in a
// folder of marker files (facts §3.2): these folders are laid out the same way.
const scratch = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-codex-notes-'));
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const skill = (dir: string, name: string | null, about: string) => put(path.join(dir, 'SKILL.md'), [...(name ? ['---', `name: ${name}`, `description: ${about}`, '---'] : []), 'What to do.'].join('\n'));
const session = (cwd: string, transcripts: string[] = []) => ({ cwd, transcripts: transcripts.map((file) => ({ vendorSessionId: null, path: file, since: 0 })), invoked: [] }) as unknown as SessionInfo;

const home = path.join(scratch, 'codex-home');
// The user's own folder, for its `.agents/skills`: never the real one.
const user = path.join(scratch, 'user-home');
const dirs = { home, user };
const outer = path.join(scratch, 'outer');
const repo = path.join(outer, 'repo');
const sub = path.join(repo, 'sub');
mkdirSync(path.join(repo, '.git'), { recursive: true });
mkdirSync(sub, { recursive: true });

after(() => rmSync(scratch, { recursive: true, force: true }));

describe('the folders of a project', () => {
  test("they run from the nearest folder with a .git down to the session's", async () => {
    assert.deepEqual(await projectFolders(sub), [repo, sub]);
    assert.deepEqual(await projectFolders(repo), [repo]);
  });

  test("outside a project the session's folder is the only one", async (t) => {
    const loose = path.join(scratch, 'loose', 'deeper');
    mkdirSync(loose, { recursive: true });
    // A folder above the temporary one may be a project of its own (a home folder kept in git).
    for (let dir = scratch; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, '.git'))) return t.skip(`${dir} has a .git`);
    }
    assert.deepEqual(await projectFolders(loose), [loose]);
  });
});

describe('the instruction files', () => {
  put(path.join(outer, 'AGENTS.md'), 'above the root');
  put(path.join(repo, 'AGENTS.md'), 'plain');
  put(path.join(repo, 'AGENTS.override.md'), 'override');
  put(path.join(sub, 'AGENTS.md'), 'nearest');
  put(path.join(home, 'AGENTS.md'), 'every project');

  test("the user's, then one a folder from the root down: an override where there is one; nothing above the root", async () => {
    const files = await codexInstructionFiles(session(sub), dirs);
    assert.deepEqual(
      files.map((file) => [file.id, file.kind, file.scope, file.name]),
      [
        ['user', 'instructions', 'user', 'AGENTS.md'],
        ['project:../AGENTS.override.md', 'instructions', 'project', '../AGENTS.override.md'],
        ['project:AGENTS.md', 'instructions', 'project', 'AGENTS.md'],
      ],
    );
    assert.ok(files.every((file) => path.isAbsolute(file.path)));
  });

  test("the user's override is the one read for every project", async () => {
    const other = path.join(scratch, 'home-with-override');
    put(path.join(other, 'AGENTS.md'), 'plain');
    put(path.join(other, 'AGENTS.override.md'), 'override');
    assert.deepEqual(
      (await codexInstructionFiles(session(repo), { home: other })).map((file) => [file.scope, file.name]),
      [
        ['user', 'AGENTS.override.md'],
        ['project', 'AGENTS.override.md'],
      ],
    );
    // An override with nothing in it is passed over, as Codex passes it over; in a project's folder it is not.
    put(path.join(other, 'AGENTS.override.md'), ' \n\t\n');
    put(path.join(repo, 'AGENTS.override.md'), '');
    assert.deepEqual(
      (await codexInstructionFiles(session(repo), { home: other })).map((file) => [file.scope, file.name]),
      [
        ['user', 'AGENTS.md'],
        ['project', 'AGENTS.override.md'],
      ],
    );
    put(path.join(repo, 'AGENTS.override.md'), 'override');
  });
});

describe('the skills', () => {
  skill(path.join(sub, '.agents', 'skills', 'near'), 'shared', 'the nearest one');
  skill(path.join(repo, '.agents', 'skills', 'far'), 'shared', 'the one above');
  skill(path.join(repo, '.codex', 'skills', 'group', 'deep'), 'deep-one', 'two folders down');
  skill(path.join(repo, '.agents', 'skills', 'folder-x'), null, '');
  skill(path.join(home, 'skills', 'mine'), 'mine', "the user's own");
  skill(path.join(user, '.agents', 'skills', 'theirs'), 'theirs', "the user's own, in their own folder");
  skill(path.join(home, 'skills', '.system', 'sys'), 'sys', "Codex's own");
  skill(path.join(outer, '.agents', 'skills', 'outside'), 'outside', 'above the root');

  test("a skill's file is found by the name its header gives, the nearest folder's first", async () => {
    const shared = await codexSkillFile(sub, dirs, 'shared');
    assert.equal(shared?.source, 'project');
    // A file is given by its real path; the temporary folder may be named in its short form.
    assert.equal(path.relative(realpathSync.native(sub), shared!.path), path.join('.agents', 'skills', 'near', 'SKILL.md'));
    assert.equal((await codexSkillFile(sub, dirs, 'deep-one'))?.source, 'project', '.codex/skills too, and a folder further down');
    assert.equal((await codexSkillFile(sub, dirs, 'folder-x'))?.source, 'project', 'one without a header is named by its folder');
    assert.equal((await codexSkillFile(sub, dirs, 'mine'))?.source, 'user');
    assert.equal((await codexSkillFile(sub, dirs, 'theirs'))?.source, 'user', "and in the user's own .agents/skills");
    assert.equal(await codexSkillFile(sub, dirs, 'sys'), null, "Codex's own has none to edit");
    assert.equal(await codexSkillFile(sub, dirs, 'outside'), null, 'nothing above the root');
    assert.equal(await codexSkillFile(sub, dirs, '../mine'), null, 'a name is no path');
  });

  const listing = (roots: string[], lines: string[]) =>
    [
      '<skills_instructions>',
      '## Skills',
      'A skill is a set of local instructions to follow that is stored in a `SKILL.md` file.',
      '### Skill roots',
      ...roots.map((root, i) => `- \`r${i}\` = \`${root.replace(/\\/g, '/')}\``),
      '### Available skills',
      ...lines,
      '</skills_instructions>',
      '<permissions instructions>',
      '- Pipes',
      '</permissions instructions>',
    ].join('\n');

  test('a listing gives each skill with what it is for and its file, in its order', () => {
    const text = listing(
      [path.join(sub, '.agents', 'skills'), path.join(home, 'skills', '.system')],
      ['- shared: the nearest one (file: r0/near/SKILL.md)', "- sys: Codex's own (with a remark) (file: r1/sys/SKILL.md)", '- not a name: skipped (file: r0/x/SKILL.md)', '- bare: no file named'],
    );
    assert.deepEqual(
      skillsOfListing(text).map((s) => [s.name, s.about, s.file && path.relative(scratch, s.file)]),
      [
        ['shared', 'the nearest one', path.join('outer', 'repo', 'sub', '.agents', 'skills', 'near', 'SKILL.md')],
        ['sys', "Codex's own (with a remark)", path.join('codex-home', 'skills', '.system', 'sys', 'SKILL.md')],
        ['bare', 'no file named', null],
      ],
    );
    assert.deepEqual(skillsOfListing('no listing here'), []);
  });

  test("a conversation's skills come from its file, then the project's and the user's own that it was not given", async () => {
    const rollout = path.join(home, 'sessions', '2026', '12', '10', 'rollout-2026-12-10T09-00-00-01a2b3c4-0000-7000-8000-000000000001.jsonl');
    const text = listing([path.join(sub, '.agents', 'skills'), path.join(home, 'skills', '.system')], ['- shared: the nearest one (file: r0/near/SKILL.md)', "- sys: Codex's own (file: r1/sys/SKILL.md)"]);    put(
      rollout,
      [
        { timestamp: '2026-12-10T00:00:00.000Z', type: 'session_meta', payload: { id: '01a2b3c4-0000-7000-8000-000000000001', cwd: sub } },
        { timestamp: '2026-12-10T00:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions instructions>x</permissions instructions>' }, { type: 'input_text', text }] } },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n') + '\n',
    );
    assert.deepEqual((await listedCodexSkills(rollout)).map((s) => s.name), ['shared', 'sys']);
    assert.deepEqual(
      (await codexSkillsOf(session(sub, [rollout]), dirs)).map((s) => [s.name, s.source, s.editable]),
      [
        ['shared', 'project', true],
        ['sys', 'builtin', false],
        // Then by folder: the session's, the ones above it (.agents before .codex), the user's.
        ['folder-x', 'project', true],
        ['deep-one', 'project', true],
        ['mine', 'user', true],
        ['theirs', 'user', true],
      ],
    );
    assert.deepEqual(
      (await codexSkillsOf(session(sub, [path.join(scratch, 'elsewhere.jsonl')]), dirs)).map((s) => s.name),
      ['shared', 'folder-x', 'deep-one', 'mine', 'theirs'],
      "a file outside Codex's sessions folder is not read; what lies in the folders is listed all the same",
    );
  });

  test('a file the listing names on another machine, or as a device, is not asked of the file system', async () => {
    assert.deepEqual(['//host/share/skills', '\\\\host\\share\\skills', '//?/skills', '\\\\.\\pipe\\x'].map(namesHost), [true, true, true, true]);
    assert.deepEqual([path.join(sub, 'x'), 'skills/x', ''].map(namesHost), [false, false, false]);
    // The project's own skill, named through the device form of its folder: looked up, it would be
    // found where the project's skills are. Held as it is written, it lies in no folder known here.
    const device = `//?/${path.join(sub, '.agents', 'skills').replace(/\\/g, '/')}`;
    const rollout = path.join(home, 'sessions', '2026', '12', '10', 'rollout-2026-12-10T09-00-00-01a2b3c4-0000-7000-8000-000000000002.jsonl');
    const text = listing([device], ['- shared: the nearest one (file: r0/near/SKILL.md)']);
    put(rollout, JSON.stringify({ timestamp: '2026-12-10T00:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] } }) + '\n');
    const [shared] = await codexSkillsOf(session(sub, [rollout]), dirs);
    assert.deepEqual([shared?.name, shared?.source, shared?.editable], ['shared', 'builtin', false]);
  });

  test("a .codex folder that is Codex's own home holds the user's skills, not the project's", async () => {
    const project = path.join(scratch, 'home-project');
    const own = path.join(project, '.codex');
    skill(path.join(own, 'skills', 'kept'), 'kept', 'in the home folder');
    assert.equal((await codexSkillFile(project, { home: own, user }, 'kept'))?.source, 'user');
    assert.equal((await codexSkillFile(project, { home: path.join(scratch, 'elsewhere'), user }, 'kept'))?.source, 'project', 'where it is not the home folder, it is the project folder it seems');
  });
});
