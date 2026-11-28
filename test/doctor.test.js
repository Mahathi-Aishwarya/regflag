'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { createMockFlagsmith } = require('../mock/server');
const { FlagsmithClient } = require('../regflag/src/flagsmith');
const { loadConfig } = require('../regflag/src/config');
const { runDoctor } = require('../regflag/src/doctor');

async function setup(t, overrides = {}) {
  const mock = await createMockFlagsmith();
  t.after(() => mock.close());
  const env = { REGFLAG_API_URL: mock.apiUrl, REGFLAG_EDGE_URL: mock.edgeUrl, FLAGSMITH_API_KEY: 'test-key' };
  const cfg = { ...loadConfig({ cwd: path.resolve(__dirname, '..'), env }), codePaths: ['demo-app'], ...overrides };
  const client = new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey });
  return { mock, cfg, client };
}

const failed = (checks) => checks.filter((c) => !c.ok).map((c) => c.name);

test('doctor passes on a healthy setup', async (t) => {
  const { cfg, client } = await setup(t);
  const checks = await runDoctor({ cfg, client, env: {} });
  assert.deepEqual(failed(checks), []);
  assert.ok(checks.some((c) => /Flags can be read from "Production"/.test(c.name)));
  assert.ok(checks.some((c) => c.name === 'The project has flags' && c.detail === '3 flags'));
});

test('doctor names flags that have no description', async (t) => {
  const { mock, cfg, client } = await setup(t);
  mock.state.features[1].description = '';
  const checks = await runDoctor({ cfg, client, env: {} });
  assert.deepEqual(failed(checks), ['Every flag has a description']);
  assert.match(checks.find((c) => !c.ok).detail, /face_filter/);
});

test('doctor stops with a clear message when the project name is wrong', async (t) => {
  const { cfg, client } = await setup(t, { project: 'Nope' });
  const checks = await runDoctor({ cfg, client, env: {} });
  assert.deepEqual(failed(checks), ['Project "Nope" exists']);
  assert.ok(!checks.some((c) => /Environment/.test(c.name)));
});

test('doctor reports a missing Flagsmith key without calling Flagsmith', async (t) => {
  const { cfg } = await setup(t, { apiKey: '' });
  const checks = await runDoctor({ cfg, client: null, env: {} });
  assert.deepEqual(failed(checks), ['FLAGSMITH_API_KEY is set']);
});

test('doctor checks the AI provider settings', async (t) => {
  const { cfg, client } = await setup(t);
  const run = async (env) => (await runDoctor({ cfg, client, env })).find((c) => c.name === 'AI brain');
  assert.equal((await run({})).ok, true);
  assert.match((await run({ REGFLAG_AI_PROVIDER: 'gemini' })).detail, /REGFLAG_AI_API_KEY/);
  assert.match((await run({ REGFLAG_AI_PROVIDER: 'gemini', REGFLAG_AI_API_KEY: 'k' })).detail, /REGFLAG_AI_MODEL/);
  assert.equal((await run({ REGFLAG_AI_PROVIDER: 'anthropic', REGFLAG_AI_API_KEY: 'k' })).ok, true);
  assert.match((await run({ REGFLAG_AI_PROVIDER: 'wat' })).detail, /unknown provider/);
});
