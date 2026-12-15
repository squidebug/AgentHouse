import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CliInstall, CliStatus, EnvReport } from '@agenthouse/protocol';
import { chosenPath, CUSTOM, describeIssue, initialChoice, issueKey, launchChoices, launchedKey, missingLabel, missingSteps, SHELL, startupIssues, stopsStartup } from '../src/cli-choice';

const install = (shim: string, onPath: boolean): CliInstall => ({ file: shim, args: [], shim, version: '2.1.0', onPath });
const status = (extra: Partial<CliStatus>): CliStatus => ({
  vendor: 'claude',
  installs: [install('C:\\a\\claude.cmd', true), install('C:\\b\\claude.cmd', true)],
  selected: 0,
  loggedIn: true,
  chosen: null,
  offPath: [],
  ...extra,
});
// A CLI none of which runs: nothing on PATH, and what was found off it.
const none = (...offPath: string[]): CliStatus => status({ installs: [], selected: null, loggedIn: null, offPath });

test('the dialog starts on what runs now: the shell\'s, another install on PATH, or the typed file', () => {
  assert.deepEqual(initialChoice(status({})), { value: SHELL, custom: '' });
  assert.deepEqual(initialChoice(status({ chosen: 'C:\\b\\claude.cmd', selected: 1 })), { value: 'install:1', custom: '' });
  assert.deepEqual(initialChoice(status({ chosen: 'C:\\a\\claude.cmd', selected: 0 })), { value: SHELL, custom: '' }, 'the shell\'s own, chosen');
  const typed = status({ chosen: 'D:\\tools\\claude.exe', selected: 2, installs: [...status({}).installs, install('D:\\tools\\claude.exe', false)] });
  assert.deepEqual(initialChoice(typed), { value: CUSTOM, custom: 'D:\\tools\\claude.exe' });
  assert.deepEqual(initialChoice(status({ chosen: 'D:\\gone.exe', selected: null, chosenError: '파일이 없습니다.' })), { value: CUSTOM, custom: 'D:\\gone.exe' }, 'to correct');
});

test('with nothing to run, the dialog starts on the file that was found off PATH, and saving it chooses that file', () => {
  const found = none('C:\\home\\.local\\bin\\claude.exe', 'C:\\other\\claude.cmd');
  assert.deepEqual(initialChoice(found), { value: 'off:0', custom: '' });
  assert.equal(chosenPath(found, 'off:0', ''), 'C:\\home\\.local\\bin\\claude.exe');
  assert.equal(chosenPath(found, 'off:1', ''), 'C:\\other\\claude.cmd');
  assert.equal(chosenPath(found, 'off:7', ''), null, 'no such file: the shell\'s own again');
  // Nothing found anywhere: the shell's own, which is none.
  assert.deepEqual(initialChoice(none()), { value: SHELL, custom: '' });
  // One that runs is what the dialog starts on: a file off PATH is only another to pick.
  assert.deepEqual(initialChoice(status({ offPath: ['C:\\home\\.local\\bin\\claude.exe'] })), { value: SHELL, custom: '' });
});

test('what each choice saves: null to follow PATH, an install\'s own path, or the typed text', () => {
  const s = status({});
  assert.equal(chosenPath(s, SHELL, 'ignored'), null);
  assert.equal(chosenPath(s, 'install:1', ''), 'C:\\b\\claude.cmd');
  assert.equal(chosenPath(s, CUSTOM, '  D:\\tools\\claude.exe  '), 'D:\\tools\\claude.exe');
});

test('the start screen stops for errors and warnings, not for notes', () => {
  const env = (levels: Array<'error' | 'warn' | 'info'>) => ({ messages: levels.map((level, i) => ({ id: `M${i}`, level, text: level })) }) as unknown as EnvReport;
  assert.deepEqual(startupIssues(env(['info', 'info'])), []);
  assert.deepEqual(
    startupIssues(env(['info', 'warn', 'error'])).map((m) => m.level),
    ['warn', 'error'],
  );
});

test('a warning stops the start screen once; an error, and a warning that says something new, every time', () => {
  const message = (id: string, level: 'error' | 'warn' | 'info', text = id) => ({ id, level, text });
  const env = (...messages: ReturnType<typeof message>[]) => ({ messages }) as unknown as EnvReport;
  const loggedOut = message('ENV_CODEX_NOT_LOGGED_IN', 'warn');
  assert.equal(stopsStartup(env(loggedOut), []), true);
  assert.equal(stopsStartup(env(loggedOut), [issueKey(loggedOut)]), false, 'the user went on past it before');
  assert.equal(stopsStartup(env(message('ENV_CODEX_NOT_LOGGED_IN', 'warn', 'other words')), [issueKey(loggedOut)]), true);
  assert.equal(stopsStartup(env(loggedOut, message('ENV_HOST_OUTDATED', 'warn')), [issueKey(loggedOut)]), true, 'one of them is new');
  const noCli = message('ENV_NO_CLI', 'error');
  assert.equal(stopsStartup(env(noCli), [issueKey(noCli)]), true, 'nothing runs without it');
  assert.equal(stopsStartup(env(message('ENV_NODE_EOL', 'info')), []), false);
});

test('a CLI none of which can start is told apart in its row: not installed, installed as a script with no node to run it, or off PATH', () => {
  const env = (ids: string[], claude = none()) => ({ messages: ids.map((id) => ({ id, level: 'warn', text: id })), clis: { claude, codex: none() } }) as unknown as EnvReport;
  assert.equal(missingLabel(env([]), 'claude'), '설치 필요');
  assert.equal(missingLabel(env(['ENV_CLAUDE_NEEDS_NODE']), 'claude'), 'node 필요', 'the environment check knows why, and says so in a message');
  assert.equal(missingLabel(env(['ENV_CLAUDE_NEEDS_NODE']), 'codex'), '설치 필요', 'only of the CLI it is said of');
  const off = env(['ENV_CLAUDE_OFF_PATH'], none('C:\\home\\.local\\bin\\claude.exe'));
  assert.equal(missingLabel(off, 'claude'), 'PATH 밖', 'it is there, where no shell looks');
  assert.equal(missingLabel(off, 'codex'), '설치 필요');
});

test('what to do about a CLI that cannot start is what the environment check said of it, else of there being none', () => {
  const step = (text: string) => [{ text }];
  const env = (...messages: Array<[string, string?]>) => ({ messages: messages.map(([id, text]) => ({ id, level: 'warn', text: id, ...(text ? { steps: step(text) } : {}) })) }) as unknown as EnvReport;
  assert.deepEqual(missingSteps(env(['ENV_NO_CLI', 'install one'], ['ENV_CLAUDE_OFF_PATH', 'pick it']), 'claude'), step('pick it'), 'the file that was found, before installing anything');
  assert.deepEqual(missingSteps(env(['ENV_NO_CLI', 'install one'], ['ENV_CLAUDE_OFF_PATH', 'pick it']), 'codex'), step('install one'));
  assert.deepEqual(missingSteps(env(['ENV_CODEX_MISSING', 'install codex']), 'codex'), step('install codex'));
  // Nothing can start and installing is not what helps: the message of both says nothing to do, and the CLI's own does.
  assert.deepEqual(missingSteps(env(['ENV_NO_CLI'], ['ENV_CLAUDE_NEEDS_NODE', 'without node']), 'claude'), step('without node'));
  assert.deepEqual(missingSteps(env(['ENV_NO_CLI'], ['ENV_CLAUDE_NEEDS_NODE', 'without node']), 'codex'), []);
});

test('a new session is offered what its CLI has: Claude its aliases, a Codex the models it lists, each with its own levels', () => {
  const listed = [
    { id: 'gpt-a', efforts: ['low', 'medium', 'high', 'max', 'ultra'] },
    { id: 'gpt-b', efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'gpt-old', efforts: ['low', 'medium', 'high'] },
  ];
  assert.deepEqual(launchChoices('claude', [], ''), { models: ['fable', 'opus', 'sonnet', 'haiku'], efforts: ['low', 'medium', 'high', 'xhigh', 'max'] });
  assert.deepEqual(launchChoices('claude', listed, 'gpt-a').models, ['fable', 'opus', 'sonnet', 'haiku'], 'a Codex list says nothing of Claude');
  // A Codex that lists nothing (an older one, or none told yet): the model is typed, the levels are the known ones.
  assert.deepEqual(launchChoices('codex', [], 'gpt-a'), { models: [], efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'] });
  // A model of its list has that model's levels.
  assert.deepEqual(launchChoices('codex', listed, 'gpt-a'), { models: ['gpt-a', 'gpt-b', 'gpt-old'], efforts: ['low', 'medium', 'high', 'max', 'ultra'] });
  assert.deepEqual(launchChoices('codex', listed, ' gpt-b ').efforts, ['low', 'medium', 'high', 'max']);
  // None, or one it does not list: what runs is not known, so only what every one of them takes.
  assert.deepEqual(launchChoices('codex', listed, '').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(launchChoices('codex', listed, 'gpt-typed').efforts, ['low', 'medium', 'high']);
  // One that takes no level has none to pick, and says nothing of the others.
  const plain = [...listed, { id: 'gpt-plain', efforts: [] }];
  assert.deepEqual(launchChoices('codex', plain, 'gpt-plain').efforts, []);
  assert.deepEqual(launchChoices('codex', plain, '').efforts, ['low', 'medium', 'high']);
  assert.deepEqual(launchChoices('codex', [{ id: 'gpt-plain', efforts: [] }], '').efforts, []);
});

test('the Codex a launch would run is told by its file and version: another one is asked for its list again', () => {
  const codex = (extra: Partial<CliStatus>) => ({ clis: { codex: status({ vendor: 'codex', ...extra }) } }) as unknown as EnvReport;
  const first = launchedKey(codex({}), 'codex');
  assert.equal(launchedKey(codex({}), 'codex'), first, 'the same check says the same');
  assert.notEqual(launchedKey(codex({ selected: 1 }), 'codex'), first, 'another install');
  assert.notEqual(launchedKey(codex({ installs: [{ ...install('C:\\a\\claude.cmd', true), version: '2.2.0' }] }), 'codex'), first, 'the same file, updated');
  assert.equal(launchedKey(codex({ selected: null }), 'codex'), '', 'none to launch');
  assert.equal(launchedKey(null, 'codex'), '', 'not checked yet');
});

test('an issue on the start screen is a short line, with 변경 when a file to choose is what fixes it', () => {
  const issue = (id: string, text = 'the server says') => describeIssue({ id, level: 'error', text });
  assert.deepEqual(issue('ENV_CLAUDE_CHOSEN_UNUSABLE'), { label: 'Claude Code 실행 파일을 쓸 수 없음', vendor: 'claude', change: true });
  assert.deepEqual(issue('ENV_CLAUDE_OFF_PATH'), { label: 'Claude Code가 PATH 밖에 있음', vendor: 'claude', change: true });
  assert.deepEqual(issue('ENV_CODEX_NOT_LOGGED_IN'), { label: 'Codex CLI 로그인 필요', vendor: 'codex', change: false });
  assert.deepEqual(issue('ENV_NO_CLI'), { label: 'Claude Code 또는 Codex 필요', vendor: null, change: false });
  assert.deepEqual(issue('ENV_HOST_OUTDATED'), { label: '세션 호스트가 이전 코드', vendor: null, change: false });
  assert.deepEqual(issue('ENV_SOMETHING_NEW', '새 문제'), { label: '새 문제', vendor: null, change: false }, 'the server\'s own words otherwise');
});
