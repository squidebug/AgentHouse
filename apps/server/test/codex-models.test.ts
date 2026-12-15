import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { listedModels, MODELS_ARGS } from '../src/codex/models';
import { buildLaunch, LaunchError } from '../src/web/cli/launch';
import { installFakeCodex, login, request, startServer } from './helpers';

// A list in the shape Codex 0.174.0 prints it (`codex debug models --bundled`), with what else a model comes with left out.
const level = (effort: string) => ({ effort, description: `${effort} reasoning` });
const entry = (slug: unknown, extra: Record<string, unknown> = {}) => ({
  slug,
  display_name: String(slug),
  visibility: 'list',
  priority: 1,
  default_reasoning_level: 'medium',
  supported_reasoning_levels: [level('low'), level('medium'), level('high')],
  ...extra,
});
const printed = (...models: unknown[]) => JSON.stringify({ models });

test('the models Codex offers for choosing, in its order, each with the levels it takes', () => {
  const list = listedModels(
    printed(
      entry('gpt-b', { priority: 2, supported_reasoning_levels: [level('low'), level('xhigh'), level('max'), level('ultra')] }),
      entry('gpt-hidden', { visibility: 'hide', priority: 0 }),
      entry('gpt-a', { priority: 1 }),
      entry('gpt-last', { priority: undefined, supported_reasoning_levels: [] }),
      entry('gpt-c', { priority: 2 }),
    ),
  );
  assert.deepEqual(list, [
    { id: 'gpt-a', efforts: ['low', 'medium', 'high'] },
    { id: 'gpt-b', efforts: ['low', 'xhigh', 'max', 'ultra'] },
    { id: 'gpt-c', efforts: ['low', 'medium', 'high'] },
    { id: 'gpt-last', efforts: [] },
  ]);
  assert.deepEqual(MODELS_ARGS, ['debug', 'models', '--bundled'], 'asked for the list it ships with: nothing is fetched');
});

test('a session is started with nothing but names: whatever else a list holds is left out', async () => {
  const list = listedModels(
    printed(
      entry('gpt-ok', { supported_reasoning_levels: [level('low'), 'high', level('high'), level('High'), level('x" --yolo'), { effort: 7 }, null, level('')] }),
      entry('gpt ok'),
      entry('--dangerously-bypass-approvals-and-sandbox'),
      entry('gpt-"quoted"'),
      entry('x'.repeat(81)),
      entry(42),
      entry('gpt-ok', { priority: 5 }),
      'gpt-text',
      null,
    ),
  );
  assert.deepEqual(list, [{ id: 'gpt-ok', efforts: ['low', 'high'] }], 'a name a launch takes, once; a level of letters, once');
  // Whatever it lists can be launched as it is.
  const codex = { file: 'codex.exe', args: [], version: '0.174.0' };
  for (const model of list) {
    for (const effort of model.efforts) {
      const spec = await buildLaunch({ vendor: 'codex', model: model.id, effort }, codex, process.cwd(), { efforts: model.efforts });
      assert.ok(spec.args.includes(`model_reasoning_effort="${effort}"`) && spec.args.includes(model.id));
    }
  }
});

test('what does not read as a list is no list', () => {
  for (const nothing of ['', 'error: unrecognized subcommand', '[]', 'null', '{"models":{}}', '{"models":"gpt-a"}', '{"model":[]}']) assert.deepEqual(listedModels(nothing), [], nothing);
  assert.equal(listedModels(printed(...Array.from({ length: 300 }, (_, i) => entry(`gpt-${i}`, { priority: i })))).length, 100, 'and a list without an end is cut');
});

test('a level is taken when the Codex that is launched lists it, and only as a name', async () => {
  const codex = { file: 'codex.exe', args: [], version: '0.174.0' };
  const args = async (effort: string, efforts?: string[]) => (await buildLaunch({ vendor: 'codex', effort }, codex, process.cwd(), efforts ? { efforts } : {})).args;
  assert.ok((await args('ultra', ['low', 'ultra'])).includes('model_reasoning_effort="ultra"'));
  assert.ok((await args('minimal')).includes('model_reasoning_effort="minimal"'), 'the ones every Codex is known to take stay');
  await assert.rejects(args('ultra'), LaunchError, 'not listed: not taken');
  await assert.rejects(args('ultra', ['max']), LaunchError);
  await assert.rejects(args('x" -c sandbox_mode="danger-full-access', ['x" -c sandbox_mode="danger-full-access']), LaunchError, 'listed or not, nothing but letters goes between the quotes');
  // Claude's levels are its own: a Codex's list adds nothing to them.
  await assert.rejects(buildLaunch({ vendor: 'claude', effort: 'ultra' }, { file: 'claude.exe', args: [] }, process.cwd(), { efforts: ['ultra'] }), LaunchError);
});

// With a server of its own, and no session started in this file: no terminal is opened here.
test('a Codex that has no list of its models gives none: the model is typed, and the levels are the ones known', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'agenthouse-codex-models-'));
  installFakeCodex(folder, '0.150.0');
  const app = await startServer({ cliPath: folder });
  try {
    const headers = { authorization: await login(app), origin: `http://127.0.0.1:${app.port}` };
    assert.deepEqual((await request(app.port, 'GET', '/api/cli/codex/models', { headers })).json, { models: [], permissionModes: ['ask-for-approval', 'approve-for-me', 'read-only'] }, "its permission modes are its version's all the same");
    const refused = await request(app.port, 'POST', '/api/sessions', { headers, body: { vendor: 'codex', effort: 'ultra' } });
    assert.deepEqual([refused.status, (refused.json as { code?: string }).code], [400, 'INVALID_OPTION'], 'a level it does not list is refused before anything runs');
  } finally {
    await app.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('without a Codex nothing is asked, and nothing is listed', async () => {
  const app = await startServer();
  try {
    const headers = { authorization: await login(app), origin: `http://127.0.0.1:${app.port}` };
    assert.deepEqual((await request(app.port, 'GET', '/api/cli/codex/models', { headers })).json, { models: [], permissionModes: [] });
    assert.equal((await request(app.port, 'GET', '/api/cli/codex/models', {})).status, 401, 'and only a page that is logged in is told');
  } finally {
    await app.close();
  }
});
