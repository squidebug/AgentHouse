import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { changesOf, countedFiles, gitProgram, MAX_LINES, patchedFiles } from '../src/web/changes';

describe('what git says of a change, as a page is told it', () => {
  test('the counts name each file once: its lines that came and went, a renamed one by both names, one that is not text', () => {
    const out = ['1\t2\tsrc/a b.ts', '0\t0\t', 'old name.md', 'docs/new name.md', '-\t-\tlogo.png', '12\t0\t한글.txt', ''].join('\0');
    assert.deepEqual(countedFiles(out), [
      { path: 'src/a b.ts', added: 1, removed: 2, binary: false },
      { path: 'docs/new name.md', from: 'old name.md', added: 0, removed: 0, binary: false },
      { path: 'logo.png', added: 0, removed: 0, binary: true },
      { path: '한글.txt', added: 12, removed: 0, binary: false },
    ]);
    assert.deepEqual(countedFiles(''), []);
  });

  test('a patch is its files in order, each with its places and every line numbered as it was and as it is', () => {
    const patch = [
      'diff --git a/config.ts b/config.ts',
      'index 1111111..2222222 100644',
      '--- a/config.ts',
      '+++ b/config.ts',
      '@@ -11,4 +11,4 @@ export const config = {',
      "   provider: 'pgway',",
      '-  retryDelayMs: 200,',
      '+  retryDelayMs: 2_000,\r',
      '   maxRetries: 3,',
      '@@ -40 +40,2 @@',
      ' last',
      '+added',
      '\\ No newline at end of file',
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      'index 3333333..0000000',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-diff --git a/x b/x',
      'diff --git a/was.md b/is.md',
      'similarity index 100%',
      'rename from was.md',
      'rename to is.md',
      'diff --git a/logo.png b/logo.png',
      'new file mode 100644',
      'Binary files /dev/null and b/logo.png differ',
      '',
    ].join('\n');
    const [config, gone, renamed, logo, ...more] = patchedFiles(patch);
    assert.deepEqual(more, []);
    assert.deepEqual(config, {
      state: 'changed',
      cut: false,
      hunks: [
        {
          head: 'export const config = {',
          lines: [
            { sign: ' ', was: 11, is: 11, text: "  provider: 'pgway'," },
            { sign: '-', was: 12, is: null, text: '  retryDelayMs: 200,' },
            { sign: '+', was: null, is: 12, text: '  retryDelayMs: 2_000,' },
            { sign: ' ', was: 13, is: 13, text: '  maxRetries: 3,' },
          ],
        },
        { head: '', lines: [{ sign: ' ', was: 40, is: 40, text: 'last' }, { sign: '+', was: null, is: 41, text: 'added' }] },
      ],
    });
    assert.deepEqual(gone, { state: 'gone', cut: false, hunks: [{ head: '', lines: [{ sign: '-', was: 1, is: null, text: 'diff --git a/x b/x' }] }] }, 'a line of a file is not taken for the start of the next file');
    assert.deepEqual(renamed, { state: 'renamed', cut: false, hunks: [] });
    assert.deepEqual(logo, { state: 'new', cut: false, hunks: [] });
  });

  test('of a file with more lines than a page is told, the first are kept and it says so', () => {
    const lines = Array.from({ length: MAX_LINES + 5 }, (_, at) => `+line ${at}`);
    const [file, next] = patchedFiles(['diff --git a/a b/a', '@@ -0,0 +1,9 @@', ...lines, '@@ -90 +99 @@', '+later', 'diff --git a/b b/b', '@@ -1 +1 @@', '+b'].join('\n'));
    assert.equal(file?.cut, true);
    assert.equal(file?.hunks.length, 1);
    assert.equal(file?.hunks[0]?.lines.length, MAX_LINES);
    assert.deepEqual(next, { state: 'changed', cut: false, hunks: [{ head: '', lines: [{ sign: '+', was: null, is: 1, text: 'b' }] }] }, 'the file after it is read from its own start');
  });
});

// The git of the machine the tests run on, in a folder of the test's own.
const git = gitProgram();

describe('the changes of a folder, asked of git', { skip: git ? false : 'no git on PATH' }, () => {
  const run = (cwd: string, ...args: string[]) => execFileSync(git!, ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'ignore' });

  test('without git, and outside a repository, it says which is missing', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-changes-'));
    try {
      assert.deepEqual(await changesOf(folder, null), { missing: 'git', branch: null, files: [], cut: false });
      // A temporary folder may itself lie in a repository on a developer's machine: a ceiling keeps git from looking above it.
      const before = process.env.GIT_CEILING_DIRECTORIES;
      process.env.GIT_CEILING_DIRECTORIES = path.dirname(folder);
      try {
        assert.deepEqual(await changesOf(folder, git), { missing: 'repository', branch: null, files: [], cut: false });
      } finally {
        if (before === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
        else process.env.GIT_CEILING_DIRECTORIES = before;
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test('what differs from the last commit, staged or not, with the files git does not know; asked from a folder inside, the whole repository', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-changes-'));
    try {
      run(folder, 'init', '-q', '-b', 'work');
      await mkdir(path.join(folder, 'src'));
      await writeFile(path.join(folder, 'src', 'config.ts'), 'one\ntwo\nthree\n');
      await writeFile(path.join(folder, 'old name.md'), 'kept as it is\n');
      await writeFile(path.join(folder, 'gone.txt'), 'bye\n');
      await writeFile(path.join(folder, '.gitignore'), 'ignored/\n');

      // Before its first commit, everything in it is new.
      const first = await changesOf(folder, git);
      assert.equal(first.branch, 'work');
      assert.deepEqual(first.files.map((file) => [file.path, file.state]), [['.gitignore', 'new'], ['gone.txt', 'new'], ['old name.md', 'new'], ['src/config.ts', 'new']]);

      run(folder, 'add', '-A');
      run(folder, 'commit', '-q', '-m', 'first');
      assert.deepEqual(await changesOf(folder, git), { branch: 'work', files: [], cut: false }, 'nothing changed since the commit');

      await writeFile(path.join(folder, 'src', 'config.ts'), 'one\n2\nthree\n');
      run(folder, 'add', 'src/config.ts');
      await writeFile(path.join(folder, 'src', 'config.ts'), 'one\n2\nthree\nfour\n');
      run(folder, 'mv', 'old name.md', 'new name.md');
      run(folder, 'rm', '-q', 'gone.txt');
      await writeFile(path.join(folder, 'src', '새 파일.ts'), 'a\r\nb\r\n');
      await writeFile(path.join(folder, 'blob.bin'), Buffer.from([1, 0, 2]));
      await mkdir(path.join(folder, 'ignored'));
      await writeFile(path.join(folder, 'ignored', 'secret.txt'), 'never listed\n');

      const changes = await changesOf(path.join(folder, 'src'), git);
      assert.equal(changes.cut, false);
      assert.deepEqual(
        changes.files.map((file) => [file.path, file.state, file.added, file.removed, file.binary]),
        [
          ['blob.bin', 'new', 0, 0, true],
          ['gone.txt', 'gone', 0, 1, false],
          ['new name.md', 'renamed', 0, 0, false],
          ['src/config.ts', 'changed', 2, 1, false],
          ['src/새 파일.ts', 'new', 2, 0, false],
        ],
      );
      const byPath = new Map(changes.files.map((file) => [file.path, file]));
      assert.equal(byPath.get('new name.md')?.from, 'old name.md');
      assert.deepEqual(byPath.get('src/config.ts')?.hunks, [
        {
          head: '',
          lines: [
            { sign: ' ', was: 1, is: 1, text: 'one' },
            { sign: '-', was: 2, is: null, text: 'two' },
            { sign: '+', was: null, is: 2, text: '2' },
            { sign: ' ', was: 3, is: 3, text: 'three' },
            { sign: '+', was: null, is: 4, text: 'four' },
          ],
        },
      ], 'what is staged and what is not, as one change');
      assert.deepEqual(byPath.get('src/새 파일.ts')?.hunks, [{ head: '', lines: [{ sign: '+', was: null, is: 1, text: 'a' }, { sign: '+', was: null, is: 2, text: 'b' }] }]);
      assert.deepEqual(byPath.get('blob.bin')?.hunks, []);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  test('a link git does not know is listed, and what it leads to is not read', async (t) => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-changes-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'agenthouse-changes-'));
    try {
      run(folder, 'init', '-q');
      await writeFile(path.join(outside, 'key.txt'), 'not for the page\n');
      try {
        await symlink(path.join(outside, 'key.txt'), path.join(folder, 'link.txt'), 'file');
      } catch {
        // Windows without the right to make links
        t.skip('links cannot be made here');
        return;
      }
      const { files } = await changesOf(folder, git);
      assert.deepEqual(files, [{ path: 'link.txt', state: 'new', added: 0, removed: 0, binary: false, hunks: [], cut: false }]);
    } finally {
      await rm(folder, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });
});
