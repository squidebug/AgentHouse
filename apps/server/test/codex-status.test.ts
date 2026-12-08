import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { SessionStatus } from '@agenthouse/protocol';
import { initialStatus } from '../src/claude/status';
import { applyState, blockedStatus, dialogReason, inputOnScreen, OscReader, stateReport, titleThread, type StateReport } from '../src/codex/status';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const osc = (body: string, end = `${ESC}\\`) => `${ESC}]${body}${end}`;
const THREAD = '018f6b1e-7a3c-7d21-9b4e-3c5a7f9d1e20';

describe('the sequences a terminal program says things in', () => {
  test('each is found whole, whichever of its two ends it has, among whatever else is printed', () => {
    const reader = new OscReader();
    assert.deepEqual(reader.read(`hello ${osc('0;a title', BEL)}${ESC}[2J${ESC}[1;32mgreen${ESC}[0m ${osc('7501;state=idle:app=codex')} bye`), ['0;a title', '7501;state=idle:app=codex']);
    assert.deepEqual(reader.read('plain text, and nothing begun'), []);
  });

  test('one that comes in pieces is found once its end has come, wherever it was cut', () => {
    const stream = `a${osc('7501;state=working:app=codex')}b${osc(`0;${THREAD.slice(0, 29)}...`, BEL)}c${osc('7501;state=done:app=codex')}`;
    const expected = ['7501;state=working:app=codex', `0;${THREAD.slice(0, 29)}...`, '7501;state=done:app=codex'];
    for (let first = 0; first <= stream.length; first += 1) {
      for (const second of [first, Math.min(stream.length, first + 1), Math.min(stream.length, first + 7), stream.length]) {
        const reader = new OscReader();
        const found = [stream.slice(0, first), stream.slice(first, second), stream.slice(second)].flatMap((piece) => reader.read(piece));
        assert.deepEqual(found, expected, `cut at ${first} and ${second}`);
      }
    }
  });

  test('one that is broken off, or goes on and on, is let go of', () => {
    const reader = new OscReader();
    // Another sequence begins inside it: it never ends, and what follows is read as it comes.
    assert.deepEqual(reader.read(`${ESC}]7501;state=idle${ESC}[0m${osc('7501;state=done:app=codex')}`), ['7501;state=done:app=codex']);
    assert.deepEqual(reader.read(`${ESC}]never ended ${'x'.repeat(10_000)}`), []);
    assert.deepEqual(reader.read(`${'y'.repeat(10)}${BEL}${osc('0;next', BEL)}`), ['0;next'], 'what was let go of does not come back with a later end');
  });
});

describe('what Codex tells its terminal', () => {
  test('its state, with what a blocked one waits for and what a dialog of its start is', () => {
    const report = (body: string) => stateReport(`7501;${body}`);
    assert.deepEqual(report('state=idle:app=codex'), { state: 'idle', kind: null, id: null });
    assert.deepEqual(report('state=blocked:app=codex:kind=permission'), { state: 'blocked', kind: 'permission', id: null });
    assert.deepEqual(report('state=blocked:app=codex:kind=permission:id=startup/trust'), { state: 'blocked', kind: 'permission', id: 'startup/trust' });
    assert.deepEqual(report('state=clear:id=startup/trust'), { state: 'clear', kind: null, id: 'startup/trust' });
    assert.deepEqual(report('state=clear'), { state: 'clear', kind: null, id: null });
  });

  test('nothing else is taken for it: another sequence, another program, a state it has no name for', () => {
    assert.equal(stateReport('0;state=idle:app=codex'), null);
    assert.equal(stateReport('7501;state=idle:app=other'), null);
    assert.equal(stateReport('7501;state=idle'), null, 'a state names its program');
    assert.equal(stateReport('7501;state=dancing:app=codex'), null);
    assert.equal(stateReport('7501;app=codex'), null);
    assert.deepEqual(stateReport(`7501;state=blocked:app=codex:kind=${'k'.repeat(200)}:id=<script>`), { state: 'blocked', kind: null, id: null }, 'a word that is none is left out');
  });

  test('the conversation it is in, as its title names it: whole or cut short', () => {
    assert.equal(titleThread(`0;${THREAD.slice(0, 29)}...`), THREAD.slice(0, 29));
    assert.equal(titleThread(`2;${THREAD}`), THREAD);
    assert.equal(titleThread('0;C:\\Program Files\\nodejs\\node.exe'), null);
    assert.equal(titleThread(`0;${THREAD.slice(0, 29)}... | Working`), null, 'a title of more than the id is the user\'s own');
    assert.equal(titleThread('0;'), null);
    assert.equal(titleThread(`7501;${THREAD}`), null);
  });
});

describe('Codex\'s input, as its screen shows it', () => {
  const rule = String.fromCharCode(0x2500).repeat(120);
  const mark = String.fromCharCode(0x203a);
  const head = ['  >_ OpenAI Codex (v0.174.0)', '     ~/work/shop', ''];

  test('it is the last thing on the screen: between two rules, with a line under it', () => {
    assert.deepEqual(inputOnScreen([...head, rule, `${mark} Ask Codex to do anything`, rule, '  ? for shortcuts', '', '']), [`${mark} Ask Codex to do anything`]);
    assert.deepEqual(inputOnScreen([...head, rule, `${mark} first line   `, '  second line', rule, '  gpt-6.2-sol low', '']), [`${mark} first line`, '  second line']);
    // At work: what it is doing stands above the input.
    assert.deepEqual(inputOnScreen([...head, '  Working (3s, esc to interrupt)', '', rule, `${mark} next`, rule, '  ? for shortcuts']), [`${mark} next`]);
  });

  test('the line under it runs on into more where the terminal is narrow or the conversation is called something long', () => {
    // As 0.174.0 drew it at 120 columns, in the first turn of a conversation named after a long prompt.
    const under = ['  GPT-6.2-Sol low · ~\\work\\shop · Ignore the filler lines below. Filler line 01:', '  nothing to d…', '  ← for agents · ? for shortcuts'];
    assert.deepEqual(inputOnScreen([...head, rule, `${mark} Ask Codex to do anything`, rule, ...under, '']), [`${mark} Ask Codex to do anything`]);
    const narrow = String.fromCharCode(0x2500).repeat(30);
    const wrapped = ['  GPT-6.2-Sol low ·', '  ~\\work\\shop · Reply with', '  the word five', '  ← for agents · ? for', '  shortcuts'];
    assert.deepEqual(inputOnScreen([...head, narrow, `${mark} hello`, narrow, ...wrapped]), [`${mark} hello`]);
    // Not without end: a screen of lines under a rule is something else.
    assert.equal(inputOnScreen([...head, rule, `${mark} hello`, rule, ...Array.from({ length: 11 }, (_, i) => `  line ${i}`)]), null);
  });

  test('a selection that stands in its place is no input, whatever the conversation above it holds', () => {
    const selection = ['  Set up the Codex agent sandbox to protect your files.', `${mark} 1. Set up default sandbox (requires Administrator permissions)`, '  2. Use non-admin sandbox', '  3. Quit', '  enter select, esc back'];
    assert.equal(inputOnScreen([...head, ...selection, '']), null);
    // An earlier prompt drawn the same way, further up.
    assert.equal(inputOnScreen([...head, rule, `${mark} an earlier prompt`, rule, ...selection]), null);
    // A list to choose from that opened under the input: one of its lines has the mark.
    assert.equal(inputOnScreen([...head, rule, `${mark} hello`, rule, '  Select Model and Effort', `${mark} 1. GPT-6.2-Sol (current)`, '  2. GPT-6.2-Astra']), null);
    assert.equal(inputOnScreen([...head, rule, `${mark} hello`, rule, `  ${mark} 1. Trust and continue`, '    2. Back']), null, 'the mark set in');
  });

  test('what is not known for its input is none', () => {
    assert.equal(inputOnScreen([]), null);
    assert.equal(inputOnScreen(['', '', '']), null);
    assert.equal(inputOnScreen([...head, `${mark} Ask Codex to do anything`, '  ? for shortcuts']), null, 'no rules');
    assert.equal(inputOnScreen([...head, rule, '  no mark', rule, '  ? for shortcuts']), null);
    assert.equal(inputOnScreen([...head, rule, rule, '  ? for shortcuts']), null);
    assert.equal(inputOnScreen([...head, rule, `${mark} only one rule`]), null);
  });
});

describe('a Codex session\'s status from its reports', () => {
  const say = (state: StateReport['state'], kind: string | null = null): StateReport => ({ state, kind, id: null });
  const run = (reports: StateReport[], from: SessionStatus = initialStatus()) => reports.reduce<SessionStatus[]>((seen, report, i) => [...seen, applyState(seen.at(-1) ?? from, report, 1000 + i)], []);
  const told = (status: SessionStatus) => [status.value, status.reason, status.error];

  test('a turn: idle, at work, done; the idle that follows once the user types says nothing new', () => {
    const [idle, working, done, after] = run([say('idle'), say('working'), say('done'), say('idle')]);
    assert.deepEqual([idle, working, done].map((s) => told(s!)), [
      ['idle', null, false],
      ['working', null, false],
      ['idle', null, false],
    ]);
    assert.equal(after, done, 'the very same status: its time is when the turn ended');
    assert.equal(done!.at, 1002);
  });

  test('a turn cut short goes from work, or from a question, straight to idle', () => {
    assert.deepEqual(told(run([say('idle'), say('working'), say('idle')]).at(-1)!), ['idle', 'interrupted', false]);
    // An approval refused with Esc: at work again for a moment, then idle.
    assert.deepEqual(told(run([say('working'), say('blocked', 'permission'), say('working'), say('idle')]).at(-1)!), ['idle', 'interrupted', false]);
    assert.deepEqual(told(run([say('working'), say('blocked', 'question'), say('idle')]).at(-1)!), ['idle', 'interrupted', false]);
  });

  test('what it waits for: an approval, or an answer', () => {
    assert.deepEqual(told(run([say('working'), say('blocked', 'permission')]).at(-1)!), ['awaiting_permission', null, false]);
    assert.deepEqual(told(run([say('working'), say('blocked', 'question')]).at(-1)!), ['awaiting_input', 'question', false]);
    assert.deepEqual(told(run([say('working'), say('blocked', 'auth')]).at(-1)!), ['awaiting_input', 'auth', false]);
    assert.deepEqual(told(run([say('working'), say('blocked')]).at(-1)!), ['awaiting_input', 'question', false], 'one that does not say what for');
    const [, first, again] = run([say('working'), say('blocked', 'permission'), say('blocked', 'permission')]);
    assert.equal(again, first, 'said twice, it has waited since the first');
  });

  test('a turn that failed is idle with an error, until the next one', () => {
    const [, failed, after, next, done] = run([say('working'), say('error'), say('idle'), say('working'), say('done')]);
    assert.deepEqual(told(failed!), ['idle', null, true], 'why, the terminal is not told');
    assert.equal(after, failed);
    assert.deepEqual([told(next!), told(done!)], [
      ['working', null, false],
      ['idle', null, false],
    ]);
  });

  test('what it takes back as it leaves changes nothing, and nothing changes one that has ended', () => {
    const [idle, cleared] = run([say('idle'), say('clear')]);
    assert.equal(cleared, idle);
    const exited: SessionStatus = { value: 'exited', reason: null, tool: null, error: false, at: 5 };
    assert.equal(applyState(exited, say('working')), exited);
  });

  test('a dialog of its start is named after what it asks', () => {
    assert.equal(dialogReason('startup/trust'), 'trust');
    assert.equal(dialogReason('update'), 'update');
    assert.deepEqual(told(blockedStatus('permission', 1, 'trust')), ['awaiting_permission', 'trust', false]);
    assert.deepEqual(told(blockedStatus('question', 1, 'update')), ['awaiting_input', 'update', false]);
  });
});
