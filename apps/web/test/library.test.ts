import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionInfo } from '@agenthouse/protocol';
import { libraryFolders, startFolder } from '../src/workspace/library';

const session = (id: string, cwd: string, extra: Partial<SessionInfo> = {}) => ({ id, vendor: 'claude', cwd, startedAt: 0, transcripts: [], invoked: [], ...extra }) as unknown as SessionInfo;
const talked = [{ vendorSessionId: 'x', path: 'x.jsonl', since: 0 }];

test("skills and memory are a folder's: one entry per folder, in the order the sessions are listed", () => {
  const folders = libraryFolders([
    session('a', 'C:\\work\\api', { startedAt: 1, invoked: ['loop'] }),
    session('b', '/home/me/web', { startedAt: 2 }),
    session('c', 'C:\\work\\api', { startedAt: 3, invoked: ['deploy', 'loop'] }),
    session('codex', '/home/me/other', { vendor: 'codex' }),
    session('fake', '/home/me/test', { vendor: 'fake' }),
  ]);
  assert.deepEqual(
    folders.map((f) => [f.cwd, f.cli, f.label, f.sessionId, f.used]),
    [
      ['C:\\work\\api', 'claude', 'api', 'c', ['loop', 'deploy']],
      ['/home/me/web', 'claude', 'web', 'b', []],
      ['/home/me/other', 'codex', 'other', 'codex', []],
      ['/home/me/test', 'claude', 'test', 'fake', []],
    ],
    "a folder's latest session stands for it, what any of its sessions ran is used, and Codex's folder is Codex's (the test double's is Claude's)",
  );
});

test('a folder both CLIs run in has an entry for each, named with the CLI', () => {
  const folders = libraryFolders([session('claude', '/w/app', { startedAt: 1 }), session('codex', '/w/app', { vendor: 'codex', startedAt: 2 }), session('other', '/w/lib', { vendor: 'codex' })]);
  assert.deepEqual(
    folders.map((f) => [f.key, f.label, f.sessionId]),
    [
      ['claude:/w/app', 'app · Claude Code', 'claude'],
      ['codex:/w/app', 'app · Codex CLI', 'codex'],
      ['codex:/w/lib', 'lib', 'other'],
    ],
    "each CLI keeps its own notes: Claude's are not read through a Codex session, nor the other way round",
  );
  assert.equal(new Set(folders.map((f) => f.key)).size, folders.length, 'the keys tell them apart');
});

test('a folder is read through its latest session that has a conversation, when one has', () => {
  const folders = libraryFolders([session('old', '/w', { startedAt: 1, transcripts: talked }), session('new', '/w', { startedAt: 2 })]);
  assert.equal(folders[0]?.sessionId, 'old', 'the listing of skills is in a transcript');
  assert.equal(libraryFolders([session('one', '/w', { startedAt: 1, transcripts: talked }), session('two', '/w', { startedAt: 2, transcripts: talked })])[0]?.sessionId, 'two');
  // A session started outside AgentHouse names its transcript before anything is in it: one of AgentHouse's own goes first.
  const outside = session('outside', '/w', { startedAt: 3, transcripts: talked, external: true });
  assert.equal(libraryFolders([session('own', '/w', { startedAt: 1, transcripts: talked }), outside])[0]?.sessionId, 'own');
  assert.deepEqual(libraryFolders([outside]).map((f) => [f.cwd, f.sessionId]), [['/w', 'outside']], 'a folder only such a session runs in has its skills and memory too');
});

test("the window opens on the folder of the session the user is at, else on the first", () => {
  const folders = libraryFolders([session('a', '/one'), session('b', '/two')]);
  assert.equal(startFolder(folders, '/two')?.cwd, '/two');
  assert.equal(startFolder(folders, '/gone')?.cwd, '/one');
  assert.equal(startFolder(folders, undefined)?.cwd, '/one');
  assert.equal(startFolder([], '/one'), undefined);
  const both = libraryFolders([session('claude', '/w'), session('codex', '/w', { vendor: 'codex' })]);
  assert.equal(startFolder(both, '/w', 'codex')?.key, 'codex:/w', "a Codex session's folder opens on Codex's notes");
  assert.equal(startFolder(both, '/w', 'claude')?.key, 'claude:/w');
  assert.equal(startFolder(both, '/w', 'fake')?.key, 'claude:/w', "the test double's are Claude's");
});
