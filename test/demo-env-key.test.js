'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { createMockFlagsmith } = require('../mock/server');
const { resolveEnvKey } = require('../demo-app/env-key');

const ROOT = path.resolve(__dirname, '..');

test('uses FLAGSMITH_ENV_KEY as given, without calling Flagsmith', async () => {
  const fetchImpl = async () => {
    throw new Error('Flagsmith must not be called');
  };
  const key = await resolveEnvKey({ env: { FLAGSMITH_ENV_KEY: 'given-key', FLAGSMITH_API_KEY: 'k' }, cwd: ROOT, fetchImpl });
  assert.equal(key, 'given-key');
});

test('returns an empty key when nothing is configured', async () => {
  assert.equal(await resolveEnvKey({ env: {}, cwd: ROOT }), '');
});

test('looks up the Production client key with the organisation API key', async (t) => {
  const mock = await createMockFlagsmith();
  t.after(() => mock.close());
  const key = await resolveEnvKey({
    env: { FLAGSMITH_API_KEY: 'org-key', REGFLAG_API_URL: mock.apiUrl, REGFLAG_EDGE_URL: mock.edgeUrl },
    cwd: ROOT,
  });
  assert.equal(key, 'prod-env-key');
});

test('explains when the project or the environment is missing', async (t) => {
  const mock = await createMockFlagsmith();
  t.after(() => mock.close());
  const base = { FLAGSMITH_API_KEY: 'org-key', REGFLAG_API_URL: mock.apiUrl, REGFLAG_EDGE_URL: mock.edgeUrl };
  await assert.rejects(resolveEnvKey({ env: { ...base, REGFLAG_PROJECT: 'Nope' }, cwd: ROOT }), /project "Nope" was not found/);
  mock.state.environments = mock.state.environments.filter((e) => e.name !== 'Production');
  await assert.rejects(resolveEnvKey({ env: base, cwd: ROOT }), /Environment "Production" was not found/);
});
