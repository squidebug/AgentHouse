#!/usr/bin/env node
// Stand-in for the Codex CLI, so what AgentHouse reads of one can be tested without a login or
// the network. It does what the real one (0.174.0) was seen to do where AgentHouse looks:
//  - `--version` and `login status` answer as Codex does, and `debug models --bundled` prints a
//    list of models of its own.
//  - In a terminal it tells its state as OSC 7501 (idle, working, blocked, done, error, and a
//    dialog of its start apart from those), and with `-c tui.terminal_title=['thread-id']` it names
//    its conversation in the title, cut as Codex cuts it. FAKE_CODEX_VERSION makes it an older
//    one, which tells no state (before 0.163.0).
//  - It writes the conversation's file under CODEX_HOME as Codex does, from the first turn on,
//    and `resume <id>` goes on in the file that conversation has. Without CODEX_HOME it writes
//    nothing: tests point it at a temporary folder, never at ~/.codex. The file begins, as
//    Codex's does, with the skills the conversation was given (see skillsListing).
//  - A paste is keys to it, as on Windows: it shows them a moment after the last one, and an
//    Enter that comes too soon after them is a line of the paste, not the end of the prompt.
// What a prompt holds decides the turn: "tool" runs a command, "patch" changes a file,
// "approval" waits for an approval (Esc refuses it, which ends the turn), "question" asks,
// "fail" ends in an error, "slow" works for two seconds (Esc cuts it short), "/new" starts
// another conversation. A file named .fake-codex-untrusted in its folder makes it ask at its
// start whether the folder is trusted, until a key is pressed.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION = process.env.FAKE_CODEX_VERSION || '0.174.0';
const args = process.argv.slice(2);
if (args.join(' ') === '--version') {
  console.log(`codex-cli ${VERSION}`);
  process.exit(0);
}
if (args.join(' ') === 'login status') {
  console.log('Logged in using an API key');
  process.exit(0);
}

const atLeast = (minimum) => {
  const have = VERSION.split('.').map(Number);
  for (let i = 0; i < minimum.length; i += 1) if ((have[i] ?? 0) !== minimum[i]) return (have[i] ?? 0) > minimum[i];
  return true;
};

// `debug models --bundled`: the list of models it came with, in the shape Codex prints it (the
// models are made up, and listed out of their order). One made older than the Codex that was seen
// to have the command refuses its arguments, as a program does with arguments it does not know.
if (args.join(' ') === 'debug models --bundled') {
  if (!atLeast([0, 174, 0])) {
    console.error("error: unexpected argument '--bundled' found");
    process.exit(2);
  }
  const levels = (...names) => names.map((effort) => ({ effort, description: `${effort} reasoning` }));
  console.log(
    JSON.stringify({
      models: [
        { slug: 'gpt-fake-large', display_name: 'GPT Fake Large', visibility: 'list', priority: 2, default_reasoning_level: 'low', supported_reasoning_levels: levels('low', 'medium', 'high', 'ultra') },
        { slug: 'gpt-fake-review', display_name: 'Fake Review', visibility: 'hide', priority: 3, default_reasoning_level: 'low', supported_reasoning_levels: levels('low') },
        { slug: 'gpt-fake', display_name: 'GPT Fake', visibility: 'list', priority: 1, default_reasoning_level: 'medium', supported_reasoning_levels: levels('low', 'medium', 'high') },
      ],
    }),
  );
  process.exit(0);
}
const out = (text) => process.stdout.write(text);
const tellsState = atLeast([0, 163, 0]);
const state = (text) => {
  if (tellsState) out(`\x1b]7501;state=${text}\x1b\\`);
};
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : (args[i + 1] ?? null);
};
/** The values given with -c, by their key. */
const overrides = new Map();
for (let i = 0; i < args.length - 1; i += 1) {
  if (args[i] !== '-c') continue;
  const at = args[i + 1].indexOf('=');
  if (at > 0) overrides.set(args[i + 1].slice(0, at), args[i + 1].slice(at + 1));
}
// The permissions it runs with, as Codex takes them from its options: `--approve-for-me` is a
// preset of three settings (since 0.147.0, and not with `-s`, as Codex's own parser has it).
const autoReview = args.includes('--approve-for-me');
if (autoReview && !atLeast([0, 147, 0])) {
  console.error("error: unexpected argument '--approve-for-me' found");
  process.exit(2);
}
if (autoReview && args.includes('-s')) {
  console.error("error: the argument '--approve-for-me' cannot be used with '--sandbox <SANDBOX_MODE>'");
  process.exit(2);
}
const permissions = {
  approval_policy: autoReview ? 'on-request' : (option('-a') ?? 'on-request'),
  approvals_reviewer: autoReview ? 'auto_review' : (overrides.get('approvals_reviewer') ?? 'user').replace(/"/g, ''),
  sandbox_policy: { type: autoReview ? 'workspace-write' : (option('-s') ?? 'read-only') },
};
const model = option('-m') ?? 'gpt-fake';
const effort = (overrides.get('model_reasoning_effort') ?? '"medium"').replace(/"/g, '');
const titled = overrides.get('tui.terminal_title') === "['thread-id']";
const WINDOW = 475_000;

/** An id as Codex makes them: a UUID of version 7, which begins with the time. */
function threadId(now = Date.now()) {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(now, 0, 6);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const home = process.env.CODEX_HOME || null;
const two = (n) => String(n).padStart(2, '0');
/** Where a conversation that begins now has its file: the folder of the day, in local time. */
function newFile(id) {
  const now = new Date();
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())];
  const time = `${day.join('-')}T${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}`;
  return path.join(home, 'sessions', ...day.map(String), `rollout-${time}-${id}.jsonl`);
}
/** The file a conversation has already, wherever under the sessions folder. */
function fileOf(id, folder = path.join(home, 'sessions')) {
  let names;
  try {
    names = readdirSync(folder);
  } catch {
    return null;
  }
  for (const name of names) {
    const file = path.join(folder, name);
    if (statSync(file).isDirectory()) {
      const found = fileOf(id, file);
      if (found) return found;
    } else if (name.endsWith(`-${id}.jsonl`)) return file;
  }
  return null;
}

const resumed = args[0] === 'resume' ? (args[1] ?? null) : null;
let thread = resumed ?? threadId();
let file = resumed && home ? fileOf(resumed) : null;
let ordinal = 0;
/** The tokens of the conversation so far, as a token count tells them. */
let total = { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
let settingsTold = false;

/**
 * The skills a conversation is given, as Codex lists them for the model in a developer message
 * near the start of its file: the folders they lie in, then a line each. The stand-in's are those
 * of its folder's `.agents/skills`, its home's `skills` and the user's `.agents/skills`, a folder each
 * with a SKILL.md, named by the folder.
 */
function skillsListing() {
  const roots = [path.join(process.cwd(), '.agents', 'skills'), path.join(home, 'skills'), path.join(os.homedir(), '.agents', 'skills')];
  const lines = roots.flatMap((root, i) => {
    let names = [];
    try {
      names = readdirSync(root).filter((name) => existsSync(path.join(root, name, 'SKILL.md')));
    } catch {
      // no such folder
    }
    return names.map((name) => `- ${name}: a skill the stand-in found (file: r${i}/${name}/SKILL.md)`);
  });
  return ['<skills_instructions>', '## Skills', '### Skill roots', ...roots.map((root, i) => `- \`r${i}\` = \`${root.replace(/\\/g, '/')}\``), '### Available skills', ...lines, '</skills_instructions>'].join('\n');
}

function write(type, payload) {
  if (!home) return;
  if (!file) {
    file = newFile(thread);
    mkdirSync(path.dirname(file), { recursive: true });
    ordinal = 0;
    appendFileSync(
      file,
      `${JSON.stringify({ timestamp: new Date().toISOString(), ordinal: (ordinal += 1) - 1, type: 'session_meta', payload: { session_id: thread, id: thread, timestamp: new Date().toISOString(), cwd: process.cwd(), originator: 'codex-tui', cli_version: VERSION, source: 'cli', model_provider: 'openai', history_mode: 'paginated' } })}\n`,
    );
    appendFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), ordinal: (ordinal += 1) - 1, type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: skillsListing() }] } })}\n`);
  }
  appendFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), ordinal: (ordinal += 1) - 1, type, payload })}\n`);
}
const event = (type, payload = {}) => write('event_msg', { type, ...payload });
const item = (turn, content) => event('item_completed', { thread_id: thread, turn_id: turn, item: content, started_at_ms: Date.now(), completed_at_ms: Date.now() });

function showTitle() {
  if (titled) out(`\x1b]0;${thread.slice(0, 29)}...\x07`);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A dialog takes the next key: what it was. */
let answer = null;
const key = () =>
  new Promise((resolve) => {
    answer = resolve;
  });
/** A turn at work is cut short by Esc. */
let cut = null;
/** How the turn before ended is told until the user does something. */
let ended = false;
let working = false;

/** One answer of the model: what it said, and the tokens it took. */
function answered(turn, text, phase) {
  const id = `msg_${randomBytes(12).toString('hex')}`;
  item(turn, { type: 'AgentMessage', id, content: [{ type: 'Text', text }], phase });
  // The same again as the model's own item, which Codex writes next to it.
  write('response_item', { type: 'message', id, role: 'assistant', content: [{ type: 'output_text', text }], phase });
  const usage = { input_tokens: 15_400 + total.output_tokens, cached_input_tokens: total.total_tokens ? 15_000 : 0, cache_write_input_tokens: total.total_tokens ? 0 : 15_000, output_tokens: 40, reasoning_output_tokens: 0, total_tokens: 15_440 + total.output_tokens };
  total = Object.fromEntries(Object.keys(total).map((name) => [name, total[name] + usage[name]]));
  write('token_usage_record', { thread_id: thread, turn_id: turn, session_id: thread, response_id: `resp_${randomBytes(12).toString('hex')}`, model, usage, turn_token_usage: usage, thread_token_usage: total });
  event('token_count', { info: { total_token_usage: total, last_token_usage: usage, last_usage_includes_reasoning: true, model_context_window: WINDOW }, rate_limits: null });
}

function command(turn, line, status, extra = {}) {
  item(turn, { type: 'CommandExecution', id: `exec-${threadId()}`, command: ['bash', '-lc', line], cwd: `file://${process.cwd().replace(/\\/g, '/').replace(/^(?!\/)/, '/')}`, parsed_cmd: [{ type: 'unknown', cmd: line }], source: 'agent', status, ...extra });
}

async function turn(prompt) {
  const id = threadId();
  const started = Date.now();
  working = true;
  ended = false;
  event('task_started', { turn_id: id, root_turn_id: id, started_at: Math.floor(started / 1000), model_context_window: WINDOW, collaboration_mode_kind: 'default' });
  write('turn_context', { turn_id: id, cwd: process.cwd(), ...permissions, model, effort });
  if (!settingsTold) {
    settingsTold = true;
    event('thread_settings_applied', { thread_id: thread, thread_settings: { model, reasoning_effort: effort, cwd: process.cwd() } });
  }
  write('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] });
  item(id, { type: 'UserMessage', id: threadId(), client_id: threadId(), content: [{ type: 'text', text: prompt, text_elements: [] }] });
  state('working:app=codex');
  out(`TURN ${JSON.stringify(prompt)}\r\n`);
  const done = (last, error) => {
    event('task_complete', { turn_id: id, last_agent_message: last, started_at: Math.floor(started / 1000), completed_at: Math.floor(Date.now() / 1000), duration_ms: Date.now() - started, ...(error ? { error } : {}) });
    working = false;
    ended = true;
    // What the screen shows comes before the state that says so.
    out(error ? 'FAILED\r\n' : `ANSWER ${JSON.stringify(last)}\r\n`);
    drawInput();
    state(error ? 'error:app=codex' : 'done:app=codex');
  };
  const aborted = () => {
    event('turn_aborted', { turn_id: id, root_turn_id: id, reason: 'interrupted', duration_ms: Date.now() - started });
    working = false;
    // Codex says nothing of a turn that was cut short but that it is idle again.
    out('ABORTED\r\n');
    drawInput();
    state('idle:app=codex');
  };

  await pause(100);
  if (prompt.includes('fail')) return done(null, { message: 'The model `no-such-model` does not exist or you do not have access to it.', codex_error_info: 'model_not_found' });
  if (prompt.includes('slow')) {
    const stopped = await Promise.race([
      pause(2000).then(() => false),
      new Promise((resolve) => {
        cut = () => resolve(true);
      }),
    ]);
    cut = null;
    if (stopped) return aborted();
  }
  if (prompt.includes('approval') || prompt.includes('question')) {
    const line = 'printf hello > note.txt';
    answered(id, 'I will write the note.', 'commentary');
    state(`blocked:app=codex:kind=${prompt.includes('approval') ? 'permission' : 'question'}`);
    out('ASKING\r\n');
    const pressed = await key();
    state('working:app=codex');
    if (pressed.includes('\x1b')) {
      command(id, line, 'declined');
      return aborted();
    }
    command(id, line, 'completed', { aggregated_output: '', exit_code: 0 });
  }
  if (prompt.includes('tool')) command(id, 'echo fake-tool-output', 'completed', { aggregated_output: 'fake-tool-output\n', exit_code: 0 });
  if (prompt.includes('patch')) {
    const changed = path.join(process.cwd(), 'notes.txt');
    item(id, { type: 'FileChange', id: `patch-${threadId()}`, changes: { [changed]: { type: 'update', unified_diff: '@@ -1,2 +1,2 @@\n one\n-two\n+2\n', move_path: null } }, status: 'completed' });
  }
  const last = `fake answer: ${prompt}`;
  answered(id, last, 'final_answer');
  done(last);
}

function submit(prompt) {
  if (prompt === '/new') {
    thread = threadId();
    file = null;
    settingsTold = false;
    total = Object.fromEntries(Object.keys(total).map((name) => [name, 0]));
    showTitle();
    out('NEW\r\n');
    drawInput();
    return;
  }
  if (prompt === '/quit') return leave();
  void turn(prompt);
}

function leave() {
  if (titled) out('\x1b]0;\x07');
  state('clear');
  out('bye\r\n');
  process.exit(0);
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
out('\x1b[?2004h');
// What it was started with, a line each, short enough that no terminal breaks it. Only then does
// it say that it is ready: a test that waits for that word has the whole report to read.
args.forEach((arg, i) => out(`REPORT arg${i}=${arg}\r\n`));
if (resumed) out(`REPORT file=${file ? 'found' : 'none'}\r\n`);
out('fake-codex ready\r\n');

// What is in the input line, and when the last key of a paste came: until it shows, and for a
// moment after its last key, an Enter is a line of it (Codex: 60 ms and 120 ms on Windows). The
// keys of a paste come one after the other (Codex 0.174.0 on Windows: 1,888 characters showed after 1.4 s).
const KEY_TAKES_MS = 0.5;
const SHOWS_AFTER_MS = 60;
const ENTER_IS_LINE_MS = 120;
let composer = '';
let unread = '';
let lastPasteKey = 0;
let showing = null;

// The input as Codex draws it, last on the screen: between two rules, its first line after the
// mark, and one line under it.
const RULE = String.fromCharCode(0x2500).repeat(40);
const MARK = String.fromCharCode(0x203a);
function drawInput() {
  // A long text shows as its size alone (Codex 0.174.0: 292 characters as they are, 1,888 so).
  const text = composer.length > 1000 ? `[Pasted Content ${composer.length} chars]` : composer;
  const lines = (text || 'Ask the stand-in to do anything').split('\n');
  out(`${RULE}\r\n${lines.map((line, i) => `${i ? '  ' : `${MARK} `}${line}`).join('\r\n')}\r\n${RULE}\r\n  ? for shortcuts\r\n`);
}

function show() {
  showing = null;
  drawInput();
}

// A selection that stands in place of the input, of which Codex's state says nothing: it goes on
// calling itself idle (its Windows sandbox setup at the start). A number or Enter chooses, Esc goes back.
let choosing = false;
function drawSelection() {
  choosing = true;
  out(`  Set up the stand-in sandbox.\r\n${MARK} 1. Set up default sandbox\r\n  2. Use non-admin sandbox\r\n  3. Quit\r\n  enter select, esc back\r\n`);
}
function choose(chunk) {
  const chosen = chunk === '\x1b' ? null : /[123\r]/.exec(chunk.replace(/\x1b\[20[01]~/g, ''))?.[0];
  if (chosen === undefined) return;
  choosing = false;
  if (chosen) out(`CHOSE ${chosen === '\r' ? '1' : chosen}\r\n`);
  drawInput();
}

function typed(text) {
  if (!text) return;
  composer += text;
  // Three keys or more at once are a paste to Codex, which holds them back for a moment.
  if (text.length < 3 && !showing) return show();
  // Its keys take their time to come, and Codex prints before they show (it draws nothing new).
  lastPasteKey = Math.max(lastPasteKey, Date.now()) + text.length * KEY_TAKES_MS;
  if (!showing) out('\x1b[?25l\x1b[?25h');
  clearTimeout(showing);
  showing = setTimeout(show, lastPasteKey - Date.now() + SHOWS_AFTER_MS);
}

function enter() {
  if (showing || Date.now() - lastPasteKey <= ENTER_IS_LINE_MS) {
    out('REPORT enter=line\r\n');
    return typed('\n');
  }
  const prompt = composer.trim();
  composer = '';
  if (prompt) submit(prompt);
}

function input(chunk) {
  if (chunk.includes('\x03')) return leave();
  if (choosing) return choose(chunk);
  if (answer) {
    const go = answer;
    answer = null;
    return go(chunk);
  }
  if (working) {
    if (chunk.includes('\x1b') && cut) cut();
    return;
  }
  // How the turn before ended stays told until the user does something here.
  if (ended) {
    ended = false;
    state('idle:app=codex');
  }
  // Esc with nothing to cut short or to answer does nothing.
  if (chunk === '\x1b') return;
  // A paste's marks may come in pieces; its line breaks are \r, as an Enter is.
  unread += chunk;
  const pasting = unread.lastIndexOf('\x1b[200~') > unread.lastIndexOf('\x1b[201~');
  if (pasting || /\x1b(\[(2(0[01]?)?)?)?$/.test(unread)) return;
  const text = unread;
  unread = '';
  const pasteEnd = text.lastIndexOf('\x1b[201~');
  const pasted = pasteEnd === -1 ? '' : text.slice(0, pasteEnd).replace(/\x1b\[20[01]~/g, '').replace(/\r/g, '\n');
  const after = pasteEnd === -1 ? text : text.slice(pasteEnd + 6);
  typed(pasted);
  for (const part of after.split(/(\r)/)) {
    if (part === '\r') enter();
    else typed(part);
  }
}

async function start() {
  if (existsSync(path.join(process.cwd(), '.fake-codex-untrusted'))) {
    state('blocked:app=codex:kind=permission:id=startup/trust');
    out('TRUST?\r\n');
    await key();
    state('clear:id=startup/trust');
    await pause(50);
  }
  showTitle();
  state('idle:app=codex');
  // A file named .fake-codex-sandbox in its folder: the selection, while it calls itself idle.
  if (existsSync(path.join(process.cwd(), '.fake-codex-sandbox'))) drawSelection();
  else drawInput();
}

process.stdin.on('data', input);
void start();
