import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { CliStatus, EnvMessage, EnvReport } from '@agenthouse/protocol';
import { claudeHookBlocker } from '../src/claude/settings';
import { hostBuildId } from '../src/shared/build';
import { writeAppSettings } from '../src/web/app-settings';
import { outsidePath } from '../src/web/cli/resolve';
import { EnvService, type HostFacts } from '../src/web/doctor';
import { cliChecks, formatChecks, noCliCheck, type Check } from '../src/web/doctor-command';
import { codexUpdateSteps, hookSteps, hostSteps, installCommand, loginCommand, loginSteps } from '../src/web/env-steps';
import { installFakeClaude, installFakeCodex, login, request, startServer } from './helpers';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isWindows = process.platform === 'win32';
// What is said of the CLIs: a note on the Node that runs the test is the machine's, not the test's.
const ofClis = (messages: EnvMessage[]) => messages.filter((m) => /^ENV_(NO_CLI|CLAUDE|CODEX)/.test(m.id));

test('checks line up, Hangul taking two columns, with a fix under its check and a sum at the end', () => {
  const checks: Check[] = [
    { level: 'ok', label: 'Node.js', detail: '22.16.0' },
    { level: 'error', label: '상태 폴더', detail: '다른 계정의 폴더입니다.', command: 'pnpm stop' },
    { level: 'warn', label: 'hook', detail: 'x' },
    { level: 'info', label: 'Codex CLI', detail: '없음' },
  ];
  assert.equal(
    formatChecks(checks),
    ['✓ Node.js    22.16.0', '✗ 상태 폴더  다른 계정의 폴더입니다.', '    → pnpm stop', '⚠ hook       x', '· Codex CLI  없음', '', '문제 1개 · 주의 1개', ''].join('\n'),
  );
  assert.match(formatChecks([{ level: 'warn', label: 'a', detail: 'b' }]), /\n\n실행할 수 있음 · 주의 1개\n$/);
  assert.match(formatChecks([{ level: 'ok', label: 'a', detail: 'b' }]), /\n\n실행할 수 있음\n$/);
});

test('what to do is printed under its check: steps by their numbers, each with what it has to copy, and one step alone as a line', () => {
  const checks: Check[] = [
    { level: 'error', label: 'CLI', detail: '필요', steps: [{ text: '설치', code: [{ text: 'a', label: 'A' }, { text: 'b' }] }, { text: '다시 점검' }] },
    // The steps say what the one command would: it is not printed a second time.
    { level: 'warn', label: 'x', detail: 'y', command: 'c', steps: [{ text: '로그인', code: [{ text: 'c' }] }] },
  ];
  assert.equal(formatChecks(checks), ['✗ CLI  필요', '    1. 설치', '       A: a', '       b', '    2. 다시 점검', '⚠ x    y', '    → 로그인', '       c', '', '문제 1개 · 주의 1개', ''].join('\n'));
});

test('an install off the user\'s PATH is found in the usual folders; one on PATH is not reported', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-doctor-'));
  const saved = process.env.PATH;
  try {
    const file = path.join(dir, isWindows ? 'claude.cmd' : 'claude');
    writeFileSync(file, '');
    if (!isWindows) chmodSync(file, 0o755);
    process.env.PATH = os.tmpdir();
    assert.deepEqual(outsidePath('claude', [dir]), [file]);
    process.env.PATH = dir;
    assert.deepEqual(outsidePath('claude', [dir]), [], 'the shell runs that one, and so does AgentHouse');
    // Asked of another PATH than this process's own, as a server that was told where to look asks.
    assert.deepEqual(outsidePath('claude', [dir], { ...process.env, PATH: os.tmpdir() }), [file]);
  } finally {
    process.env.PATH = saved;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('with neither CLI anywhere the check says how one is installed, to whoever reads it: a terminal, a page, the desktop app', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-steps-none-'));
  try {
    const host = (stopCommand: string | null, startCommand?: string): HostFacts => ({ build: hostBuildId(), stateDir: path.join(dir, 'state'), stopCommand, ...(startCommand ? { startCommand } : {}) });
    const said = async (facts?: HostFacts, lang: 'ko' | 'en' = 'ko') => ofClis((await new EnvService(dir, facts, undefined, path.join(dir, 'empty')).report(true, lang)).messages);

    // A terminal (the doctor): one of the two is installed, each by its own installer, and the check is run again.
    const [none, ...rest] = await said();
    assert.deepEqual([none?.id, none?.level, none?.command, rest.length], ['ENV_NO_CLI', 'error', installCommand('claude'), 0]);
    assert.deepEqual(none?.steps?.[0]?.code, [
      { text: installCommand('claude'), label: 'Claude Code' },
      { text: installCommand('codex'), label: 'Codex CLI' },
    ]);
    assert.deepEqual(none?.steps?.map((step) => step.text), [`${isWindows ? 'PowerShell' : '터미널'}에서 둘 중 하나를 설치`, '설치가 끝나면 새 터미널에서 다시 점검']);
    if (isWindows) assert.deepEqual([installCommand('claude'), installCommand('codex')], ['irm https://claude.ai/install.ps1 | iex', 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"']);
    // The doctor prints those steps under its line.
    assert.deepEqual(noCliCheck(none ? [none] : []), [{ level: 'error', label: 'CLI', detail: none?.text, steps: none?.steps }]);

    // A page: looking again is its button. One that still finds nothing is started again, by its command or from the tray.
    assert.equal((await said(host('pnpm stop', 'pnpm start')))[0]?.steps?.[1]?.text, '설치가 끝나면 다시 확인 · 그대로면 Ctrl+C로 끝내고 새 터미널에서 pnpm start');
    assert.equal((await said(host('pnpm stop')))[0]?.steps?.[1]?.text, '설치가 끝나면 다시 확인 · 그대로면 Ctrl+C로 끝내고 새 터미널에서 다시 시작');
    assert.equal((await said(host(null)))[0]?.steps?.[1]?.text, '설치가 끝나면 다시 확인 · 그대로면 트레이 메뉴에서 종료한 뒤 다시 열기');
    // In English for a page that speaks it: no word of it is left in Korean.
    for (const facts of [undefined, host('pnpm stop', 'pnpm start'), host(null)]) {
      const english = JSON.stringify(await said(facts, 'en'));
      assert.ok(!/[ㄱ-ㆎ가-힣]/.test(english) && /Install one of the two/.test(english), english);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a CLI that lies where its installer put it, off PATH, is told with its file and runs once the user chose it', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-steps-off-'));
  try {
    const stateDir = path.join(dir, 'state');
    const folder = path.join(dir, 'installed');
    const file = installFakeClaude(folder, '2.1.500');
    // No folder of PATH has it; the folder an installer uses does.
    const env = new EnvService(dir, undefined, stateDir, path.join(dir, 'empty'), process, Date.now, [folder]);
    const before = await env.report(true);
    assert.deepEqual([before.clis.claude.installs, before.clis.claude.selected, before.clis.claude.offPath, before.clis.codex.offPath], [[], null, [file], []], 'found, and not run');
    const [none, off, ...rest] = ofClis(before.messages);
    // Nothing can start, and installing is not what helps: the message of the file that was found says what does.
    assert.deepEqual([none?.id, none?.level, none?.command, none?.steps], ['ENV_NO_CLI', 'error', undefined, undefined]);
    assert.deepEqual([off?.id, off?.level, off?.text, rest.length], ['ENV_CLAUDE_OFF_PATH', 'warn', 'Claude Code가 PATH 밖에 설치되어 있어 쓰지 않습니다.', 0]);
    assert.deepEqual(off?.steps, [{ text: '쓰려면 AgentHouse 환경 점검의 변경에서 이 파일을 고르고 저장', code: [{ text: file }] }]);
    // The doctor says the same of it: its line names the file, so what to do under it does not name it again.
    assert.deepEqual(cliChecks(before.clis.claude, before.clis.codex, before.messages), [
      { level: 'warn', label: 'Claude Code', detail: `PATH 밖에 있어 쓰지 않음 · ${file}`, steps: [{ text: '쓰려면 AgentHouse 환경 점검의 변경에서 이 파일을 고르고 저장' }] },
    ]);
    // To a page the button is next to the CLI, and needs no place named.
    const page = new EnvService(dir, { build: hostBuildId(), stateDir, stopCommand: 'pnpm stop' }, stateDir, path.join(dir, 'empty'), process, Date.now, [folder]);
    assert.equal(ofClis((await page.report(true)).messages)[1]?.steps?.[0]?.text, '쓰려면 변경에서 이 파일을 고르고 저장');
    assert.equal(ofClis((await page.report(false, 'en')).messages)[1]?.steps?.[0]?.text, 'To use it, pick this file under Change and save');

    // Chosen, it is the one that runs, and no longer one that lies about unused.
    const chosen = await env.choose('claude', file);
    assert.deepEqual([chosen.installs.map((install) => [install.shim, install.version, install.onPath]), chosen.selected, chosen.loggedIn, chosen.offPath], [[[file, '2.1.500', false]], 0, true, []]);
    assert.deepEqual(
      ofClis((await env.report()).messages).map((m) => [m.id, m.level]),
      [['ENV_CODEX_MISSING', 'info']],
      'the other CLI is a note now: one can start',
    );

    // While the other CLI starts it is a note, as a CLI that is not installed is: nothing stops for it.
    const codexBin = path.join(dir, 'codex-bin');
    installFakeCodex(codexBin);
    const both = await new EnvService(dir, undefined, path.join(dir, 'state-of-both'), codexBin, process, Date.now, [folder]).report(true);
    assert.deepEqual(
      ofClis(both.messages).map((m) => [m.id, m.level]),
      [['ENV_CLAUDE_OFF_PATH', 'info']],
    );

    // A server that was told a PATH and no such folders looks in none: the developer's own installs lie in the real ones.
    const told = await new EnvService(dir, undefined, undefined, path.join(dir, 'empty')).report(true);
    assert.deepEqual([told.clis.claude.offPath, told.clis.codex.offPath], [[], []]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a session of a CLI that lies off PATH is refused for that reason, and starts once its file is chosen', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-off-path-start-'));
  const folder = path.join(dir, 'installed');
  const file = installFakeClaude(folder, '2.1.500');
  const server = await startServer({ cliPath: path.join(dir, 'empty'), cliFolders: [folder] });
  try {
    const headers = { authorization: await login(server), origin: `http://127.0.0.1:${server.port}` };
    const launch = () => request(server.port, 'POST', '/api/sessions', { headers, body: { vendor: 'claude', cwd: dir } });
    // No command to install it: it is installed, and the environment check says where.
    const refused = await launch();
    assert.deepEqual([refused.status, refused.json], [409, { error: 'Claude Code가 PATH 밖에 설치되어 있어 쓰지 않습니다.', code: 'ENV_CLI_MISSING' }]);
    const env = (await request(server.port, 'GET', '/api/env', { headers })).json as EnvReport;
    assert.deepEqual([env.clis.claude.offPath, env.messages.find((m) => m.id === 'ENV_CLAUDE_OFF_PATH')?.steps?.[0]?.code], [[file], [{ text: file }]]);
    // Chosen as the page's window for it does, it is the one a session runs.
    const chosen = await request(server.port, 'PUT', '/api/cli/claude', { headers, body: { path: file } });
    assert.deepEqual([chosen.status, (chosen.json as CliStatus).chosen, (chosen.json as CliStatus).offPath], [200, file, []]);
    const started = await launch();
    assert.equal((started.json as { vendor?: string }).vendor, 'claude', JSON.stringify(started.json));
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a CLI that is not logged in is told with the command that logs in the file that runs', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-steps-login-'));
  try {
    const stateDir = path.join(dir, 'state');
    const bin = path.join(dir, 'bin');
    const file = installFakeClaude(bin, '2.1.500', false);
    const loggedOut = (messages: EnvMessage[]) => messages.find((m) => m.id === 'ENV_CLAUDE_NOT_LOGGED_IN');

    // On PATH: a shell knows it by its name.
    const onPath = loggedOut((await new EnvService(dir, undefined, undefined, bin).report(true)).messages);
    assert.deepEqual([onPath?.level, onPath?.command], ['warn', 'claude auth login']);
    assert.deepEqual(onPath?.steps, [
      {
        text: `${isWindows ? 'PowerShell' : '터미널'}에서 로그인 · 브라우저가 열립니다`,
        code: [
          { text: 'claude auth login', label: 'Claude 구독' },
          { text: 'claude auth login --console', label: 'API 과금 (Console)' },
        ],
      },
    ]);
    // A page has a button to look again with: that is its second step.
    const page = loggedOut((await new EnvService(dir, { build: hostBuildId(), stateDir, stopCommand: 'pnpm stop' }, stateDir, bin).report(true)).messages);
    assert.deepEqual(page?.steps?.map((step) => step.text).slice(1), ['로그인이 끝나면 다시 확인']);

    // Chosen from where PATH does not lead: no shell knows it as `claude`, so the command names the file.
    const env = new EnvService(dir, undefined, stateDir, path.join(dir, 'empty'));
    await env.choose('claude', file);
    const chosen = loggedOut((await env.report()).messages);
    const byFile = isWindows ? `& '${file}' auth login` : `'${file}' auth login`;
    assert.deepEqual([chosen?.command, chosen?.steps?.[0]?.code?.map((one) => one.text)], [byFile, [byFile, `${byFile} --console`]]);
    // The doctor gives the same steps under the line of the install that runs.
    const report = await env.report();
    assert.deepEqual(
      cliChecks(report.clis.claude, report.clis.codex, report.messages).map((check) => [check.level, check.steps]),
      [['warn', chosen?.steps]],
    );

    // A file with a quote in its name is still one word to the shell.
    const quoted = loginSteps('claude', { shim: path.join(dir, "it's", 'claude.exe'), onPath: false }, { lang: 'ko', restart: null })[0]?.code?.[0]?.text ?? '';
    assert.ok(isWindows ? quoted.includes("it''s") : quoted.includes("it'\\''s"), quoted);
    // Codex logs in by its own command; a key is given on its first screen, so the other line starts it.
    assert.deepEqual(loginSteps('codex', { shim: 'codex', onPath: true }, { lang: 'en', restart: null })[0]?.code, [
      { text: 'codex login', label: 'ChatGPT account' },
      { text: 'codex', label: 'An API key is chosen on its first screen' },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the command for a file PATH does not lead to is written so that PowerShell runs that file, whatever its folder is called', { skip: !isWindows }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-steps-quote-'));
  try {
    // A folder a user's machine may have. The four letters after (x86) are the typographic single quotes, which
    // PowerShell reads as '; ]x[ is no valid pattern, and PowerShell looks a program's path up as one.
    const tick = '`';
    const quotes = String.fromCharCode(0x2018, 0x2019, 0x201a, 0x201b);
    const odd = path.join(dir, `it's a 폴더 $HOME (x86) ${quotes} ]x[ ${tick}y`);
    mkdirSync(odd, { recursive: true });
    // What stands in for the CLI says what it was given.
    const shim = path.join(odd, 'claude.cmd');
    writeFileSync(shim, '@echo off\r\necho given %*\r\n');
    const command = loginCommand('claude', { shim, onPath: false });
    const twice = [...quotes].map((quote) => quote + quote).join('');
    assert.equal(command, `& '${path.join(dir, `it''s a 폴더 $HOME (x86) ${twice} ${tick}]x${tick}[ ${tick}${tick}y`, 'claude.cmd')}' auth login`);
    // Read by PowerShell itself, the line starts that file and gives it the rest.
    const powershell = `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const ran = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8' });
    assert.deepEqual([ran.status, ran.stdout.trim()], [0, 'given auth login'], ran.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('what the notes say to do: an older Codex by how it was installed, hooks by the file that keeps them away, a host by who restarts it', () => {
  const reader = { lang: 'ko', restart: null } as const;
  // A newer Codex is offered by the command of how this one was installed, which its folder says, and by none where it does not.
  const env = { LOCALAPPDATA: path.join(os.tmpdir(), 'local'), APPDATA: path.join(os.tmpdir(), 'roaming') };
  const update = (shim: string) => codexUpdateSteps({ shim, onPath: true }, reader, env)[0]?.code?.map((one) => one.text);
  if (isWindows) {
    assert.deepEqual(update(path.join(env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe')), [installCommand('codex')], 'its own installer updates what it installed');
    assert.deepEqual(update(path.join(env.APPDATA, 'NPM', 'codex.cmd')), ['npm install -g @openai/codex'], 'a folder is the same in any case');
  }
  assert.equal(update(path.join(os.tmpdir(), 'tools', 'codex.exe')), undefined, 'a file of the user\'s own doing: no command is guessed');
  assert.equal(codexUpdateSteps(undefined, reader, env)[0]?.text, '올리면 보입니다 · 지금도 터미널은 그대로 쓸 수 있습니다');

  // The file that has the setting is named: the user's own to change, an administrator's to ask for.
  assert.deepEqual(hookSteps({ by: 'user', file: 'settings.json', key: 'disableAllHooks' }, reader), [{ text: '이 파일에서 disableAllHooks를 지우거나 false로 바꾼 뒤 다시 확인', code: [{ text: 'settings.json' }] }]);
  assert.deepEqual(hookSteps({ by: 'managed', file: 'managed-settings.json', key: 'allowManagedHooksOnly' }, { lang: 'en', restart: 'tray' }), [
    { text: 'Set by an administrator (allowManagedHooksOnly) · ask them to lift it', code: [{ text: 'managed-settings.json' }] },
  ]);

  // A host that is to start anew: what runs is finished first, then whoever reads it ends and starts it their way.
  assert.deepEqual(
    hostSteps('own', { lang: 'en', restart: 'tray' }).map((step) => step.text),
    ['Finish what is under way · the running sessions end', 'End everything from the tray menu, then open AgentHouse again'],
  );
  assert.deepEqual(hostSteps('older', { lang: 'ko', restart: { stop: 'pnpm stop' } })[1], { text: '터미널에서 끝내고 다시 시작', code: [{ text: 'pnpm stop' }] });
});

test('what keeps Claude\'s hooks away is told with the file that has the setting', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-hooks-off-'));
  try {
    const file = path.join(dir, 'settings.json');
    const env = { ...process.env, CLAUDE_CONFIG_DIR: dir };
    // A policy of this machine's administrator comes first, wherever the user's own file stands: nothing is said of the user's then.
    const managed = claudeHookBlocker(env);
    assert.ok(managed === null || managed.by === 'managed', JSON.stringify(managed));
    writeFileSync(file, JSON.stringify({ disableAllHooks: true }));
    assert.deepEqual(claudeHookBlocker(env), managed ?? { by: 'user', file, key: 'disableAllHooks' });
    writeFileSync(file, JSON.stringify({ disableAllHooks: false }));
    assert.deepEqual(claudeHookBlocker(env), managed);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runDoctor(env: NodeJS.ProcessEnv): { status: number | null; ok: boolean; checks: Check[] } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts', 'doctor', '--json'], { cwd: serverDir, env, encoding: 'utf8', timeout: 60_000 });
  const report = JSON.parse(result.stdout) as { ok: boolean; checks: Check[] };
  return { status: result.status, ...report };
}

test('doctor: without a CLI on PATH it fails; with one, that is the one it reports, logged in', () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-doctor-home-'));
  const bin = path.join(home, 'bin');
  mkdirSync(bin);
  // A home of its own, so no real install in the usual folders shows up.
  const base = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), AGENTHOUSE_HOME: path.join(home, '.agenthouse') };
  const system = isWindows ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')] : [path.dirname(process.execPath), '/usr/bin', '/bin'];
  try {
    const none = runDoctor({ ...base, PATH: system.join(path.delimiter) });
    assert.equal(none.status, 1);
    assert.equal(none.ok, false);
    const noCli = none.checks.find((c) => c.level === 'error' && c.label === 'CLI');
    assert.ok(noCli, JSON.stringify(none.checks));
    assert.equal(noCli.steps?.[0]?.code?.[0]?.text, installCommand('claude'), 'with what installs one');
    assert.ok(none.checks.some((c) => c.label === 'node-pty' && c.level === 'ok'));
    assert.ok(none.checks.some((c) => c.label === '상태 폴더' && c.level === 'ok'), 'a folder not made yet is fine');

    const fake = installFakeClaude(bin);
    const found = runDoctor({ ...base, PATH: [bin, ...system].join(path.delimiter) });
    const claude = found.checks.filter((c) => c.label === 'Claude Code');
    assert.equal(found.status, 0, JSON.stringify(found.checks));
    assert.equal(claude.length, 1);
    assert.equal(claude[0]?.level, 'ok');
    assert.match(claude[0]?.detail ?? '', /^9\.9\.9 · 로그인됨 · .*claude(\.cmd)?$/);

    // Chosen in the environment check: off PATH, it is still the one run, and said so.
    writeAppSettings(base.AGENTHOUSE_HOME, { cli: { claude: fake }, external: true });
    const chosen = runDoctor({ ...base, PATH: system.join(path.delimiter) });
    assert.equal(chosen.status, 0, JSON.stringify(chosen.checks));
    assert.match(chosen.checks.find((c) => c.label === 'Claude Code')?.detail ?? '', /^9\.9\.9 · 지정함 · 로그인됨 · /);

    rmSync(bin, { recursive: true, force: true });
    const gone = runDoctor({ ...base, PATH: system.join(path.delimiter) });
    assert.equal(gone.status, 1);
    const unusable = gone.checks.find((c) => c.label === 'Claude Code' && c.level === 'error');
    assert.ok(unusable?.detail.includes('파일이 없습니다'), JSON.stringify(gone.checks));
    assert.deepEqual(unusable?.steps, [{ text: 'AgentHouse 환경 점검의 변경에서 다른 파일을 고르거나 셸 기본으로 되돌리기' }]);
    // Nothing else of either CLI is anywhere: installing one is what helps as well.
    assert.equal(gone.checks.find((c) => c.label === 'CLI')?.steps?.[0]?.code?.[0]?.text, installCommand('claude'));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
