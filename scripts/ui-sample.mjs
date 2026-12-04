// What the UI check shows that the fake agent cannot make. A made-up ended
// Claude Code session: a registry entry as an earlier session host would have
// left it in sessions.json, and its two transcripts (before and after /clear) in
// Claude's format. Made-up sessions started outside AgentHouse, and a made-up
// month of plan usage, and a made-up change in the session folder that is not
// committed yet. Synthetic content only.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ANSWER = `## 정리한 내용

- 설치 순서를 위로 옮겼습니다.
- \`pnpm dev\` 설명을 짧게 줄였습니다.

| 항목 | 전 | 후 |
|---|---|---|
| 줄 수 | 212 | 148 |
| 제목 | 9 | 6 |

\`\`\`sh
pnpm install
pnpm build
\`\`\`

테스트 하나가 실패합니다. 자세한 내용은 [문서](https://example.com/docs)를 보세요.`;

// The change the answer of running prose below tells of: three files of a made-up project, as they
// were committed and as they are now.
const CHANGED = {
  'src/payment/config.ts': [
    "// 결제 대행사와 주고받는 설정. 시간은 모두 밀리초다.\nexport const PROVIDER = 'pgway';\nexport const TIMEOUT_MS = 5_000;\nexport const RETRY_DELAY_MS = 200;\nexport const MAX_RETRIES = 3;\n",
    "// 결제 대행사와 주고받는 설정. 시간은 모두 밀리초다.\nexport const PROVIDER = 'pgway';\nexport const TIMEOUT_MS = 5_000;\nexport const RETRY_DELAY_MS = 2_000;\nexport const MAX_RETRIES = 3;\n",
  ],
  'src/payment/retry.test.ts': [
    "import { expect, it } from 'vitest';\nimport { MAX_RETRIES, RETRY_DELAY_MS } from './config';\nimport { retry } from './retry';\n\nit('정한 횟수만큼 다시 시도한다', async () => {\n  const calls = await retry(() => Promise.reject(new Error('timeout')));\n  expect(calls).toHaveLength(MAX_RETRIES);\n});\n\nit('마지막 재시도 뒤에는 실패를 돌려준다', async () => {\n  await expect(retry(() => Promise.reject(new Error('declined')))).rejects.toThrow('declined');\n});\n",
    "import { expect, it } from 'vitest';\nimport { MAX_RETRIES, RETRY_DELAY_MS } from './config';\nimport { retry } from './retry';\n\nit('정한 횟수만큼 다시 시도한다', async () => {\n  const calls = await retry(() => Promise.reject(new Error('timeout')));\n  expect(calls).toHaveLength(MAX_RETRIES);\n});\n\nit('재시도 간격이 대행사의 응답 시간보다 길다', () => {\n  const slowest = 1_500;\n  expect(RETRY_DELAY_MS).toBeGreaterThan(slowest);\n});\n\nit('마지막 재시도 뒤에는 실패를 돌려준다', async () => {\n  await expect(retry(() => Promise.reject(new Error('declined')))).rejects.toThrow('declined');\n});\n",
  ],
  'docs/payment.md': [
    '# 결제\n\n## 재시도\n\n실패하면 200밀리초 뒤에 다시 시도한다.\n세 번까지 한다.\n',
    '# 결제\n\n## 재시도\n\n실패하면 2초 뒤에 다시 시도한다. 간격은 대행사의 응답 시간보다\n길어야 한다(`retry.test.ts`가 지킨다).\n세 번까지 한다.\n',
  ],
};

/**
 * Makes a folder a repository on a branch of its own, with all that is in it committed and the
 * made-up change above not yet: what the changes view of a session in that folder reads. `git` is
 * the program to run. Nothing of the developer's own git setup takes part: no name, no hook, no signing.
 */
export function writeSampleChange({ git, cwd }) {
  const run = (...args) =>
    execFileSync(git, ['-c', 'user.name=ui-check', '-c', 'user.email=ui-check@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', `core.hooksPath=${path.join(cwd, '.git', 'no-hooks')}`, ...args], { cwd, stdio: 'ignore' });
  const write = (at) => {
    for (const [name, versions] of Object.entries(CHANGED)) {
      mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
      writeFileSync(path.join(cwd, name), versions[at]);
    }
  };
  run('init', '-q');
  run('symbolic-ref', 'HEAD', 'refs/heads/fix/retry-delay');
  write(0);
  run('add', '-A');
  run('commit', '-q', '--no-verify', '-m', 'sample');
  write(1);
}

/** An answer of running prose, as an agent writes one: five paragraphs, fourteen sentences, two names in code. */
export const PROSE = [
  '어제 배포에서 결제 재시도 간격이 2초에서 200밀리초로 바뀌었습니다. 결제 대행사의 응답이 1초 안팎으로 느려지는 시간대에는 첫 요청이 끝나기도 전에 재시도가 나가고, 대행사는 같은 주문의 두 번째 요청을 중복으로 보고 거절합니다. 실패 184건 가운데 171건이 이 중복 거절이었습니다.',
  '간격이 바뀐 것은 설정 파일을 정리하면서 단위를 초에서 밀리초로 옮길 때 값 하나가 빠졌기 때문입니다. 코드는 그대로이고 설정만 달라졌으므로 배포 전 테스트는 모두 통과했습니다. `src/payment/config.ts`의 `RETRY_DELAY_MS`가 2000이어야 하는데 200으로 들어가 있습니다.',
  '값을 2000으로 되돌린 상태에서 결제 테스트 42개를 돌렸고 모두 통과했습니다. 되돌리기만 하면 실패는 배포 전 수준으로 돌아갈 것으로 봅니다. 다만 운영 환경의 설정은 제가 바꾸지 않았으므로, 배포는 직접 해 주셔야 합니다.',
  '같은 일이 다시 생기지 않게 하려면 두 가지를 권합니다. 설정 값의 단위를 이름에 적는 것, 그리고 재시도 간격이 대행사의 응답 시간보다 짧아지면 실패하는 테스트를 하나 두는 것입니다. 둘 다 30분 안쪽의 일입니다.',
  '남은 실패 13건은 시간 초과 9건과 카드 거절 4건으로, 이번 변경과 상관없이 평소에도 나오던 수준입니다. 따로 손댈 것은 없고, 되돌린 뒤 하루 동안 실패 건수를 지켜보면 충분합니다.',
];

const REPORT = `**구조 요약**

1. \`apps/server\`: 웹 서버와 세션 호스트
2. \`apps/web\`: React 화면
3. \`packages/protocol\`: 공통 타입`;

/**
 * Made-up Claude Code sessions started outside AgentHouse (a terminal, an editor): the list the fake
 * agent prints in place of `claude agents --json` (agents.json in the config folder), and the
 * transcripts of the two that were asked something, where Claude would write them. One waits for an
 * approval, one works, one was only just started. Returns the entries of the list.
 */
export function writeOutsideSessions({ config, cwd, other }) {
  const now = Date.now();
  let n = 0;
  const transcript = (session, records) => {
    const dir = path.join(config, 'projects', session.cwd.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `${session.sessionId}.jsonl`), records.map((record) => `${JSON.stringify(record)}\n`).join(''));
  };
  const writer = (session, model, effort, start) => {
    let clock = start;
    const at = (seconds = 3) => new Date((clock += seconds * 1000)).toISOString();
    const base = { cwd: session.cwd, sessionId: session.sessionId, version: '2.1.326', userType: 'external', entrypoint: 'cli', isSidechain: false };
    const usage = (output) => ({ input_tokens: 6, cache_read_input_tokens: 30_000 + output * 2, cache_creation_input_tokens: 900, output_tokens: output });
    return {
      ask: (text) => ({ ...base, type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' }, uuid: `ou${(n += 1)}`, timestamp: at() }),
      say: (id, block, output = 200) => ({ ...base, type: 'assistant', effort, message: { id, model, role: 'assistant', content: [block], usage: usage(output) }, uuid: `oa${(n += 1)}`, timestamp: at() }),
      got: (id, content) => ({ ...base, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: false }] }, toolUseResult: { stdout: content, stderr: '', interrupted: false }, uuid: `ou${(n += 1)}`, timestamp: at() }),
      done: (ms) => ({ ...base, type: 'system', subtype: 'turn_duration', durationMs: ms, uuid: `os${(n += 1)}`, timestamp: at() }),
    };
  };
  const use = (id, name, input) => ({ type: 'tool_use', id, name, input });

  const asks = { pid: 40101, cwd, kind: 'interactive', startedAt: now - 1_500_000, sessionId: '11111111-1111-4111-8111-111111111111', name: `${path.basename(cwd)}-14`, status: 'waiting', waitingFor: 'permission prompt' };
  const digs = { pid: 40102, cwd: other, kind: 'interactive', startedAt: now - 5_400_000, sessionId: '22222222-2222-4222-8222-222222222222', name: '로그 조사', status: 'busy' };
  const fresh = { pid: 40103, cwd: other, kind: 'interactive', startedAt: now - 20_000, sessionId: '33333333-3333-4333-8333-333333333333', name: `${path.basename(other)}-7`, status: 'idle' };

  const first = writer(asks, 'claude-sonnet-5-5', 'medium', now - 120_000);
  transcript(asks, [
    first.ask('주문 테이블에 인덱스를 추가하는 마이그레이션을 만들어 줘'),
    first.say('om1', use('ot1', 'Read', { file_path: path.join(cwd, 'db', 'schema.sql') })),
    first.got('ot1', '     1\tCREATE TABLE orders (id bigint primary key, placed_at timestamptz);\n'),
    first.say('om2', use('ot2', 'Bash', { command: 'pnpm migrate:new add-orders-index', description: 'Create the migration' })),
  ]);
  const second = writer(digs, 'claude-opus-5-5', 'high', now - 3_000_000);
  const earlier = [
    second.ask('배포 스크립트가 어디에 있는지 찾아 줘'),
    second.say('om3', { type: 'text', text: '배포 스크립트는 `scripts/deploy.sh` 하나이고, CI에서는 `.github/workflows/deploy.yml`이 이것을 부릅니다.' }, 420),
    second.done(38_000),
  ];
  const latest = writer(digs, 'claude-opus-5-5', 'high', now - 360_000);
  transcript(digs, [
    ...earlier,
    latest.ask('어제 배포 뒤 오류 로그를 유형별로 묶어 줘'),
    latest.say('om4', use('ot3', 'Bash', { command: 'ls logs/', description: 'List the logs' })),
    latest.got('ot3', 'app-11-16.log\nworker-11-16.log'),
    latest.say('om5', use('ot4', 'Read', { file_path: path.join(other, 'logs', 'app-11-16.log') })),
    latest.got('ot4', '     1\t2026-11-16T02:14:07Z ERROR payment timeout\n'),
    latest.say('om6', use('ot5', 'Grep', { pattern: 'ERROR|FATAL', path: path.join(other, 'logs') })),
    latest.got('ot5', 'logs/app-11-16.log:1: ERROR payment timeout'),
    latest.say('om7', use('ot6', 'Read', { file_path: path.join(other, 'logs', 'worker-11-16.log') })),
  ]);

  const list = [asks, digs, fresh];
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, 'agents.json'), JSON.stringify(list));
  return list;
}

/**
 * A made-up month of plan usage in the state folder, as the usage log keeps it (a line whenever the
 * share used of either window changes): the fake agent reports none. Working days with their hours,
 * 5-hour windows that begin with the first use, a weekly window that starts over on a Friday morning.
 * All of it is moved in time so that it ends a moment ago, forty minutes before its 5-hour window
 * starts over. Returns what the two windows stand at.
 */
export function writeUsageLog({ home }) {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  // The afternoon the made-up month ends on, a Wednesday.
  const end = new Date(2026, 10, 18, 14, 20).getTime();
  const dayStart = (time) => new Date(time).setHours(0, 0, 0, 0);
  let seed = 341;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const from = dayStart(end) - 31 * DAY;
  const friday = new Date(from);
  friday.setHours(9, 0, 0, 0);
  while (friday.getDay() !== 5 || friday.getTime() <= from) friday.setDate(friday.getDate() + 1);
  let week = { resetsAt: friday.getTime(), pct: 0 };
  let five = null;
  let day = -1;
  let hours = [];
  const readings = [];
  for (let time = from; time <= end; time += 10 * 60_000) {
    const date = new Date(time);
    if (dayStart(time) !== day) {
      // The hours worked on this day, and how hard.
      day = dayStart(time);
      const weekend = date.getDay() === 0 || date.getDay() === 6;
      const strength = 0.45 + rand() * 0.75;
      hours = [];
      if (!weekend) {
        hours.push([9.5 + rand() * 0.8, 12 + rand() * 0.5, strength], [13 + rand() * 0.7, 17.5 + rand() * 1.8, strength]);
        const late = 20 + rand();
        if (rand() < 0.3) hours.push([late, late + 1.5 + rand() * 1.5, strength * 0.5]);
      } else {
        const start = 10 + rand() * 4;
        if (rand() < 0.45) hours.push([start, start + 2 + rand() * 2, 0.4 + rand() * 0.4]);
      }
    }
    if (five && time >= five.resetsAt) five = null;
    if (time >= week.resetsAt) week = { resetsAt: week.resetsAt + 7 * DAY, pct: 0 };
    const hour = date.getHours() + date.getMinutes() / 60;
    const working = hours.find(([start, stop]) => hour >= start && hour < stop);
    const burst = rand() < 0.75 ? 0.3 + rand() * 1.6 : 0;
    if (!working || !burst) continue;
    // At a limit nothing more is used until that window starts over.
    if ((five && five.pct >= 100) || week.pct >= 100) continue;
    if (!five) five = { resetsAt: new Date(time).setMinutes(0, 0, 0) + 5 * HOUR, pct: 0 };
    const before = `${Math.floor(five.pct)} ${Math.floor(week.pct)}`;
    const used = working[2] * 5.6 * burst;
    five.pct = Math.min(100, five.pct + used);
    week.pct = Math.min(100, week.pct + used * 0.085);
    const reading = { at: time, fiveHour: { usedPct: Math.floor(five.pct), resetsAt: five.resetsAt }, sevenDay: { usedPct: Math.floor(week.pct), resetsAt: week.resetsAt } };
    if (`${reading.fiveHour.usedPct} ${reading.sevenDay.usedPct}` !== before || !readings.length) readings.push(reading);
  }

  // To the minute, so that the times to start over stay on one.
  const moved = Math.floor((Date.now() - end) / 60_000) * 60_000;
  const files = new Map();
  for (const { at, fiveHour, sevenDay } of readings) {
    const line = { v: 1, vendor: 'claude', fiveHour: { ...fiveHour, resetsAt: fiveHour.resetsAt + moved }, sevenDay: { ...sevenDay, resetsAt: sevenDay.resetsAt + moved }, at: at + moved };
    // A file per month, by the month of the reading in UTC, as the log names them.
    const month = new Date(line.at).toISOString().slice(0, 7);
    files.set(month, `${files.get(month) ?? ''}${JSON.stringify(line)}\n`);
  }
  mkdirSync(path.join(home, 'usage'), { recursive: true });
  for (const [month, text] of files) writeFileSync(path.join(home, 'usage', `limits-${month}.jsonl`), text);
  const last = readings.at(-1);
  return { fiveHour: last.fiveHour.usedPct, sevenDay: last.sevenDay.usedPct };
}

export function writeSampleSession({ home, config, cwd }) {
  const dir = path.join(config, 'projects', 'sample');
  mkdirSync(dir, { recursive: true });
  let clock = Date.now() - 3_600_000;
  let n = 0;
  const at = (seconds = 2) => new Date((clock += seconds * 1000)).toISOString();
  const base = (session) => ({ cwd, sessionId: session, version: '2.1.322', userType: 'external', entrypoint: 'cli', isSidechain: false });
  const usage = (output) => ({ input_tokens: 4, cache_read_input_tokens: 45_000 + output * 3, cache_creation_input_tokens: 1200, output_tokens: output });
  const user = (session, content, extra = {}) => ({ ...base(session), type: 'user', message: { role: 'user', content }, uuid: `u${(n += 1)}`, timestamp: at(), ...extra });
  const reply = (session, id, block, out = 300) => ({ ...base(session), type: 'assistant', effort: 'high', message: { id, model: 'claude-opus-5-5', role: 'assistant', content: [block], usage: usage(out) }, uuid: `a${(n += 1)}`, timestamp: at() });
  const use = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const result = (session, id, content, extra = {}, isError = false) =>
    user(session, [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }], { toolUseResult: { stdout: content, stderr: '', interrupted: false }, ...extra });
  const done = (session, ms) => ({ ...base(session), type: 'system', subtype: 'turn_duration', durationMs: ms, uuid: `s${(n += 1)}`, timestamp: at() });

  // At the head of the conversation, a turn whose answer is running prose.
  const prose = [
    user('sample-1', '어제 배포 뒤 결제 실패가 늘었어. 원인을 찾아서 정리해 줘', { origin: { kind: 'human' } }),
    reply('sample-1', 'p1', { type: 'thinking', thinking: '실패 로그의 유형부터 세어 보겠습니다.' }),
    reply('sample-1', 'p1', use('s1', 'Bash', { command: 'grep -c "payment failed" logs/app.log', description: 'Count the failures' })),
    result('sample-1', 's1', '184'),
    reply('sample-1', 'p2', use('s2', 'Read', { file_path: path.join(cwd, 'src', 'payment', 'config.ts') })),
    result('sample-1', 's2', '     3\texport const RETRY_DELAY_MS = 200;\n'),
    reply('sample-1', 'p3', use('s3', 'Bash', { command: 'pnpm test payment', description: 'Run the payment tests' })),
    result('sample-1', 's3', '# pass 42\n# fail 0'),
    reply('sample-1', 'p4', { type: 'text', text: PROSE.join('\n\n') }, 1100),
    done('sample-1', 312_000),
  ];
  const first = [
    ...prose,
    user('sample-1', 'README를 정리하고 테스트를 돌려 줘', { origin: { kind: 'human' } }),
    reply('sample-1', 'm1', { type: 'thinking', thinking: 'README 구조부터 보겠습니다. 설치 안내가 아래에 있습니다.' }),
    reply('sample-1', 'm1', use('t1', 'Read', { file_path: path.join(cwd, 'README.md') })),
    result('sample-1', 't1', '     1\t# Shop\n     2\t\n     3\tA small shop.\n'),
    reply('sample-1', 'm2', use('t2', 'Grep', { pattern: 'TODO', path: path.join(cwd, 'src') })),
    result('sample-1', 't2', 'src/cart.ts:12: // TODO: tax'),
    reply('sample-1', 'm3', use('t3', 'Edit', { file_path: path.join(cwd, 'README.md'), old_string: 'A small shop.', new_string: 'A small shop. Install first.' })),
    result('sample-1', 't3', 'The file README.md has been updated.', {
      toolUseResult: { filePath: path.join(cwd, 'README.md'), structuredPatch: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: ['-A small shop.', '+A small shop. Install first.'] }] },
    }),
    reply('sample-1', 'm4', use('t4', 'Bash', { command: 'pnpm test', description: 'Run the tests' })),
    result('sample-1', 't4', 'Error: Exit code 1\nnot ok 3 - cart totals', { toolUseResult: 'Error: Exit code 1' }, true),
    reply('sample-1', 'm5', { type: 'text', text: ANSWER }, 640),
    done('sample-1', 83_000),
    user('sample-1', '프로젝트 구조를 조사해 줘', { origin: { kind: 'human' } }),
    reply('sample-1', 'm6', use('t5', 'Agent', { subagent_type: 'Explore', description: '폴더 구조 조사', prompt: '구조를 요약해 줘' })),
    result('sample-1', 't5', REPORT, { toolUseResult: { agentId: 'a1b2c3', status: 'completed' } }),
    reply('sample-1', 'm7', { type: 'text', text: '세 부분으로 나뉩니다. 서버, 화면, 공통 타입입니다.' }, 120),
    done('sample-1', 41_000),
    user('sample-1', '모든 파일을 한 줄씩 설명해 줘', { origin: { kind: 'human' } }),
    reply('sample-1', 'm8', { type: 'text', text: '첫 파일부터 시작합니다.' }, 40),
    user('sample-1', [{ type: 'text', text: '[Request interrupted by user]' }]),
  ];
  const second = [
    user('sample-2', '<command-name>/clear</command-name>\n<command-message>clear</command-message>\n<command-args></command-args>'),
    user('sample-2', '새 작업: 장바구니 세금 계산을 고쳐 줘', { origin: { kind: 'human' } }),
    reply('sample-2', 'm9', { type: 'text', text: '`src/cart.ts`의 세금 계산부터 보겠습니다.' }, 60),
    done('sample-2', 9000),
  ];
  const files = [path.join(dir, 'sample-1.jsonl'), path.join(dir, 'sample-2.jsonl')];
  writeFileSync(files[0], first.map((r) => `${JSON.stringify(r)}\n`).join(''));
  writeFileSync(files[1], second.map((r) => `${JSON.stringify(r)}\n`).join(''));

  const ended = Date.now() - 600_000;
  const session = {
    id: 'sample-ended-session',
    vendor: 'claude',
    title: 'readme-cleanup',
    cwd,
    model: 'opus',
    effort: 'high',
    permissionMode: null,
    cli: { file: 'claude.exe', version: '2.1.322' },
    vendorSessionId: 'sample-2',
    pid: 1,
    cols: 120,
    rows: 32,
    startedAt: Date.now() - 3_600_000,
    state: 'exited',
    exit: { code: null, signal: null, at: ended },
    screen: false,
    status: { value: 'exited', reason: null, tool: null, error: false, at: ended },
    telemetry: { level: 'full', model: 'Opus 5.5', effort: 'high', contextPct: 31, contextWindow: 1_000_000, costUsd: 1.2 },
    transcripts: files.map((file, i) => ({ vendorSessionId: `sample-${i + 1}`, path: file, since: Date.now() - 3_600_000 + i * 1_800_000 })),
  };
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: [session] }));
  return session;
}
