'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMockFlagsmith } = require('../mock/server');
const { FlagsmithClient } = require('../regflag/src/flagsmith');
const engine = require('../regflag/src/engine');
const { loadConfig } = require('../regflag/src/config');
const { createCli, parseMode, normalizeFlags } = require('../regflag/src/cli-check');

const RULE = 'No personalised ads for under-18s in country X.';
const cliCfg = (extra = {}) => ({ apiKey: 'secret-api-key-123', cliMode: 'auto', cliBin: 'flagsmith', ...extra });

test('parseMode understands on, off and auto', () => {
  assert.equal(parseMode(undefined), 'auto');
  assert.equal(parseMode('ON'), 'on');
  assert.equal(parseMode('true'), 'on');
  assert.equal(parseMode('off'), 'off');
  assert.equal(parseMode('nonsense'), 'auto');
});

test('createCli: off never runs, auto skips a missing CLI, on refuses to continue without it', async () => {
  const missing = async () => {
    const e = new Error('"flagsmith" was not found');
    e.code = 'ENOENT';
    throw e;
  };
  assert.equal(await createCli({ cfg: cliCfg({ cliMode: 'off' }), run: missing }), null);
  assert.equal(await createCli({ cfg: cliCfg({ cliMode: 'auto' }), run: missing }), null);
  await assert.rejects(
    createCli({ cfg: cliCfg({ cliMode: 'on' }), run: missing, UserError: engine.UserError }),
    (e) => e instanceof engine.UserError && /npm install -g @flagsmith\/cli/.test(e.message),
  );
  const cli = await createCli({ cfg: cliCfg(), run: async () => ({ stdout: 'flagsmith version 2.0.0\n', stderr: '' }) });
  assert.equal(cli.version, 'flagsmith version 2.0.0');
});

test('cli.evaluate builds the right command, reads the JSON, and never leaks the API key', async () => {
  const calls = [];
  const run = async (bin, args, opts) => {
    calls.push({ bin, args, env: opts.env });
    if (args[0] === '--version') return { stdout: 'flagsmith 2.0.0', stderr: '' };
    return { stdout: JSON.stringify({ flags: { personalised_ads: { name: 'personalised_ads', enabled: false, value: null }, ai_chat: { name: 'ai_chat', enabled: true } } }), stderr: '' };
  };
  const cli = await createCli({ cfg: cliCfg(), run });
  const flags = await cli.evaluate({ project: 56926, envKey: 'ENVKEY-0123456789', user: { id: 'u1', label: 'Minor in X', traits: { country: 'X', age_group: 'minor' } } });
  assert.deepEqual(flags, { personalised_ads: { enabled: false, value: null }, ai_chat: { enabled: true, value: null } });

  const call = calls[1];
  assert.equal(call.bin, 'flagsmith');
  assert.deepEqual(call.args, ['evaluate', '--project', '56926', '--environment', 'ENVKEY-0123456789', '--identity', 'u1', '--trait', 'country=X', '--trait', 'age_group=minor', '--json', '--no-input']);
  assert.ok(!call.args.includes('--persist'), 'must stay transient');
  assert.equal(call.env.FLAGSMITH_API_KEY, 'secret-api-key-123');
  assert.equal(call.env.FLAGSMITH_NO_INPUT, '1');

  const failing = await createCli({
    cfg: cliCfg(),
    run: async (bin, args) => {
      if (args[0] === '--version') return { stdout: 'v', stderr: '' };
      throw new Error('401 for secret-api-key-123 on ENVKEY-0123456789');
    },
  });
  await assert.rejects(failing.evaluate({ project: 1, envKey: 'ENVKEY-0123456789', user: { id: 'u1', traits: {} } }), (e) => !/secret-api-key-123|ENVKEY-0123456789/.test(e.message) && /Flagsmith CLI failed/.test(e.message));
});

test('normalizeFlags accepts an object or a list', () => {
  assert.deepEqual(normalizeFlags({ flags: [{ name: 'a', enabled: true, value: 5 }] }), { a: { enabled: true, value: 5 } });
  assert.deepEqual(normalizeFlags({}), {});
  assert.deepEqual(normalizeFlags(null), {});
});

// ---- End to end against the mock Flagsmith, with a fake CLI -------------------------------

async function setup(t) {
  const mock = await createMockFlagsmith();
  t.after(() => mock.close());
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'regflag-cli-'));
  fs.mkdirSync(path.join(cwd, 'app'));
  fs.writeFileSync(path.join(cwd, 'app', 'main.js'), "if (flagsmith.isEnabled('personalised_ads')) show();\nflagsmith.isEnabled('face_filter');\n");
  const env = { REGFLAG_API_URL: mock.apiUrl, REGFLAG_EDGE_URL: mock.edgeUrl, FLAGSMITH_API_KEY: 'test-key', REGFLAG_POLL_TIMEOUT_MS: '0', REGFLAG_APPROVER: 'tester' };
  const cfg = { ...loadConfig({ cwd, env }), codePaths: ['app'] };
  const client = new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey });
  const planned = await engine.planCommand({ cfg, client, rule: RULE, env });
  assert.equal(planned.ok, true);
  return { mock, cwd, cfg, client, id: planned.bundle.planHash };
}

const agreeingCli = (client) => ({
  version: 'flagsmith test 0.0.0',
  evaluate: async ({ envKey, user }) => client.evaluate(envKey, user.id, user.traits),
});
const disagreeingCli = () => ({
  version: 'flagsmith test 0.0.0',
  evaluate: async () => ({ personalised_ads: { enabled: true, value: null }, face_filter: { enabled: true, value: null }, ai_chat: { enabled: true, value: null } }),
});

test('rehearse and apply record a CLI second opinion when the CLI agrees', async (t) => {
  const ctx = await setup(t);
  const cli = agreeingCli(ctx.client);

  const rehearsed = await engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, cli });
  assert.equal(rehearsed.ok, true);
  assert.equal(rehearsed.bundle.rehearsal.cli.used, true);
  assert.equal(rehearsed.bundle.rehearsal.cli.ok, true);
  assert.match(rehearsed.report, /Flagsmith CLI/);
  assert.match(rehearsed.report, /resolved the same result/);

  const applied = await engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id, cli });
  assert.equal(applied.record.verification.cli.agrees, true);
  assert.equal(applied.record.verification.cli.tool, '@flagsmith/cli');
  assert.match(applied.report, /Cross-checked with the official Flagsmith CLI/);
  const audit = JSON.parse(fs.readFileSync(path.join(ctx.cwd, 'audit', `${ctx.id}.json`), 'utf8'));
  assert.equal(audit.verification.cli.agrees, true);
});

test('without a CLI everything still works and the record says so', async (t) => {
  const ctx = await setup(t);
  const rehearsed = await engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id });
  assert.equal(rehearsed.ok, true);
  assert.deepEqual(rehearsed.bundle.rehearsal.cli, { used: false });
  assert.doesNotMatch(rehearsed.report, /Second opinion/);
  const applied = await engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id });
  assert.deepEqual(applied.record.verification.cli, { used: false });
  assert.doesNotMatch(applied.report, /Cross-checked/);
});

test('a CLI that disagrees fails the rehearsal', async (t) => {
  const ctx = await setup(t);
  const rehearsed = await engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, cli: disagreeingCli() });
  assert.equal(rehearsed.ok, false);
  assert.equal(rehearsed.bundle.rehearsal.cli.ok, false);
  assert.match(rehearsed.report, /Verdict: FAIL/);
  assert.match(rehearsed.report, /disagreed on: Minor in X: personalised_ads/);
  // Development is still put back
  assert.deepEqual(ctx.mock.state.states['dev-env-key'][101].overrides, []);
});

test('a CLI that disagrees during apply rolls Production back', async (t) => {
  const ctx = await setup(t);
  const rehearsed = await engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id });
  assert.equal(rehearsed.ok, true);
  await assert.rejects(
    engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id, cli: disagreeingCli() }),
    /Flagsmith CLI disagrees.*rolled back/,
  );
  assert.deepEqual(ctx.mock.state.states['prod-env-key'][101].overrides, []);
  assert.ok(!fs.existsSync(path.join(ctx.cwd, 'audit', `${ctx.id}.json`)), 'no audit entry for a change that was rolled back');
});
