// What the environment check says to do, for the UI check. What it says depends on what the machine
// has, and the check's own server runs on the developer's: so each of these scenes is a server of
// its own with a made-up machine around it, a PATH with none of the developer's programs, a profile
// folder of its own (where an installer would put a CLI) and a state folder of its own. Three of
// them: neither CLI anywhere, a Claude Code that is not logged in, and a Claude Code that lies where
// its own installer puts it, which PATH does not lead to.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** What the page of screenshots calls these scenes (the name of their files, without the mode). */
export const GUIDE_SCENES = {
  'guide-none': '안내 · CLI 없음',
  'guide-none-launch': '안내 · CLI 없음 · 새 세션',
  'guide-login': '안내 · 로그인 필요',
  'guide-login-environment': '안내 · 로그인 필요 · 환경 점검',
  'guide-off-path': '안내 · PATH 밖에 설치됨',
  'guide-off-path-choice': '안내 · PATH 밖에 설치됨 · 실행 파일',
};

/**
 * A machine of its own under `root`: the environment a server is started with, the profile folder
 * and a folder to work in. Of the real environment it keeps what Windows needs to start a program,
 * and nothing that leads to the developer's programs, profile or state.
 */
function machine(root) {
  const profile = path.join(root, 'profile');
  const folders = { USERPROFILE: profile, HOME: profile, APPDATA: path.join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(profile, 'AppData', 'Local') };
  const work = path.join(root, 'work');
  for (const folder of [...Object.values(folders), work]) mkdirSync(folder, { recursive: true });
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const replaced = new Set(['PATH', ...Object.keys(folders), 'AGENTHOUSE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME']);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !replaced.has(name.toUpperCase())));
  Object.assign(env, folders, { PATH: [path.join(windows, 'System32'), windows].join(path.delimiter), AGENTHOUSE_HOME: path.join(root, 'home'), CLAUDE_CONFIG_DIR: path.join(root, 'claude') });
  return { profile, work, env };
}

/**
 * The scenes, each in both modes, and what is checked in them. `installFakeClaude(bin, version,
 * loggedIn)` puts a stand-in Claude Code into a folder and gives back its file; `check` counts.
 */
export async function guideScenes({ browser, runtime, main, scratch, out, check, installFakeClaude, errors }) {
  const settle = async (page) => {
    await page.mouse.move(1, 899);
    await page.locator('body').evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.waitForTimeout(700);
  };
  const shoot = async (page, scene) => {
    for (const mode of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme: mode });
      await settle(page);
      await page.screenshot({ path: path.join(out, `${scene}-${mode}.png`) });
    }
    await page.emulateMedia({ colorScheme: 'dark' });
  };
  /** What stands in the page to copy: the commands and files of the steps. */
  const toCopy = (within) => within.locator('code').allTextContents();
  const workspace = (page) => page.getByRole('heading', { name: 'AgentHouse', level: 1 });

  /** A server on that machine and a page of it, for as long as `scenes` takes. One machine that fails leaves the others their turn. */
  async function onMachine(name, { work, env: own }, scenes) {
    const env = { ...own, ...runtime.env };
    const server = spawn(runtime.file, [main, '--port', '0', '--json', '--cwd', work], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, locale: 'ko-KR' });
    page.on('console', (message) => message.type() === 'error' && errors.push(`${name}: ${message.text()}`));
    page.on('pageerror', (error) => errors.push(`${name}: ${error.message}`));
    try {
      const first = await new Promise((resolve, reject) => {
        createInterface({ input: server.stdout }).once('line', resolve);
        server.once('exit', (code) => reject(new Error(`its server ended before it said where it listens (exit ${code})`)));
      });
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto(JSON.parse(first).url);
      await scenes(page);
    } catch (error) {
      check(false, `the scenes of the machine "${name}" ran to the end`, error.message.split('\n')[0]);
      await page.screenshot({ path: path.join(out, 'failed.png') }).catch(() => {});
    } finally {
      await page.close();
      server.kill();
      try {
        execFileSync(runtime.file, [main, '--stop'], { env, stdio: 'ignore' });
      } catch {
        // its host may already be gone
      }
    }
  }

  // 1. Neither CLI anywhere: one of them is installed, each by a line to copy.
  await onMachine('none', machine(path.join(scratch, 'machine-none')), async (page) => {
    await page.getByText('Claude Code 또는 Codex 필요').waitFor({ timeout: 30_000 });
    const lines = await toCopy(page);
    check(
      lines.length === 2 && lines.every((line) => /install\.ps1|npm i -g/.test(line)) && (await page.getByText('둘 중 하나를 설치', { exact: false }).isVisible()) && (await page.getByText('설치가 끝나면 다시 확인', { exact: false }).isVisible()),
      'with neither CLI the start screen says what to do, in order: a line to copy that installs each, then to check again',
      lines.join(' | '),
    );
    await shoot(page, 'guide-none');
    await page.getByRole('button', { name: '계속' }).click();
    await workspace(page).waitFor({ timeout: 20_000 });
    await page.getByRole('complementary', { name: '세션' }).getByRole('button', { name: '새 세션' }).click();
    const launcher = page.getByRole('dialog', { name: '새 세션' });
    await launcher.getByText('둘 중 하나를 설치', { exact: false }).waitFor({ timeout: 10_000 });
    check((await toCopy(launcher)).length === 2 && (await launcher.getByRole('button', { name: '시작' }).isDisabled()), 'the new session window says the same, and starts nothing');
    await shoot(page, 'guide-none-launch');
  });

  // 2. Claude Code on PATH and not logged in, no Codex: the commands that log it in, and how the other is installed.
  const loggedOut = machine(path.join(scratch, 'machine-login'));
  const bin = path.join(scratch, 'machine-login', 'bin');
  installFakeClaude(bin, '2.1.400', false);
  loggedOut.env.PATH = [bin, loggedOut.env.PATH].join(path.delimiter);
  await onMachine('login', loggedOut, async (page) => {
    await page.getByText('Claude Code 로그인 필요').waitFor({ timeout: 30_000 });
    const lines = await toCopy(page);
    check(
      lines.join(' | ') === 'claude auth login | claude auth login --console' && (await page.getByText('로그인이 끝나면 다시 확인').isVisible()),
      'a CLI that is not logged in: the commands that log it in, by the account each is for, then to check again',
      lines.join(' | '),
    );
    await shoot(page, 'guide-login');
    await page.getByRole('button', { name: '계속' }).click();
    await workspace(page).waitFor({ timeout: 20_000 });
    await page.getByRole('button', { name: '환경 점검' }).click();
    const popover = page.locator('.MuiPopover-paper');
    await popover.getByText('Codex CLI가 설치되어 있지 않습니다.').waitFor({ timeout: 10_000 });
    const all = await toCopy(popover);
    check(all.length === 3 && all[0] === 'claude auth login' && /codex/.test(all[2] ?? ''), 'the environment check says the same, and of the CLI that is not there how it is installed', all.join(' | '));
    await shoot(page, 'guide-login-environment');
  });

  // 3. Claude Code where its own installer puts it, which PATH does not lead to: found, told with its file, and run once it is chosen.
  const offPath = machine(path.join(scratch, 'machine-off-path'));
  const file = installFakeClaude(path.join(offPath.profile, '.local', 'bin'), '2.1.400', true);
  await onMachine('off PATH', offPath, async (page) => {
    await page.getByText('Claude Code가 PATH 밖에 있음').waitFor({ timeout: 30_000 });
    const lines = await toCopy(page);
    check(lines.length === 1 && lines[0] === file && (await page.getByText('쓰려면 변경에서 이 파일을 고르고 저장').isVisible()), 'a CLI that its installer put off PATH is found and told with its file, not as one to install', lines.join(' | '));
    await shoot(page, 'guide-off-path');
    await page.getByRole('button', { name: 'Claude Code 실행 파일 변경' }).click();
    const dialog = page.getByRole('dialog', { name: 'Claude Code 실행 파일' });
    await dialog.waitFor({ timeout: 10_000 });
    check(await dialog.getByRole('radio', { name: /^PATH 밖/ }).isChecked(), 'the window that picks the file starts on the one that was found');
    await shoot(page, 'guide-off-path-choice');
    await dialog.getByRole('button', { name: '저장' }).click();
    // Chosen, it is the one that runs: nothing is left for the start screen to stop at.
    await workspace(page).waitFor({ timeout: 30_000 });
    await page.getByRole('button', { name: '환경 점검' }).click();
    await page.getByText('2.1.400 · 지정함').waitFor({ timeout: 10_000 });
    check((await page.getByText(file).isVisible()) && (await page.getByText('PATH 밖', { exact: false }).count()) === 0, 'saved, it runs: the start screen lets the workspace in, and the environment check shows the file as the one chosen');
  });
}
