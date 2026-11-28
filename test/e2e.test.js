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

const RULE = 'No personalised ads for under-18s in country X.';

async function setup() {
  const mock = await createMockFlagsmith();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'regflag-e2e-'));
  fs.mkdirSync(path.join(cwd, 'app'));
  fs.writeFileSync(
    path.join(cwd, 'app', 'main.js'),
    "if (flagsmith.isEnabled('personalised_ads')) show();\nflagsmith.isEnabled('face_filter');\nflagsmith.isEnabled('ghost_flag');\n",
  );
  const env = {
    REGFLAG_API_URL: mock.apiUrl,
    REGFLAG_EDGE_URL: mock.edgeUrl,
    FLAGSMITH_API_KEY: 'test-key',
    REGFLAG_POLL_TIMEOUT_MS: '0',
    REGFLAG_APPROVER: 'tester',
  };
  const cfg = { ...loadConfig({ cwd, env }), codePaths: ['app'] };
  const client = new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey });
  return { mock, cwd, cfg, client, env };
}

async function proposed(t) {
  const ctx = await setup();
  t.after(() => ctx.mock.close());
  const planned = await engine.planCommand({ cfg: ctx.cfg, client: ctx.client, rule: RULE, env: ctx.env });
  assert.equal(planned.ok, true, JSON.stringify(planned.errors));
  const rehearsed = await engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: planned.bundle.planHash });
  return { ...ctx, planned, rehearsed, id: planned.bundle.planHash };
}

const evaluate = (ctx, envKey, traits) => ctx.client.evaluate(envKey, 'u1', traits);

test('plan and rehearse: proves the change in Development and leaves Development untouched', async (t) => {
  const ctx = await proposed(t);
  const { bundle } = ctx.planned;
  assert.deepEqual(bundle.plan.affected_flags.map((a) => a.flag), ['personalised_ads']);
  assert.deepEqual(bundle.missing.map((m) => m.key), ['ghost_flag']);
  assert.equal(bundle.usage.personalised_ads[0].file, 'app/main.js');

  assert.equal(ctx.rehearsed.ok, true);
  assert.match(ctx.rehearsed.report, /Verdict: PASS/);
  assert.match(ctx.rehearsed.report, /Minor in X/);
  assert.match(ctx.rehearsed.report, /app\/main\.js:1/);
  assert.ok(fs.existsSync(ctx.rehearsed.reportFile));

  // Development was put back; Production was never touched
  assert.deepEqual(ctx.mock.state.states['dev-env-key'][101].overrides, []);
  assert.deepEqual(ctx.mock.state.states['prod-env-key'][101].overrides, []);
  // the segment is shared across environments, so it stays
  assert.equal(ctx.mock.state.segments.length, 1);
});

test('apply needs the matching approval and then changes only the audience', async (t) => {
  const ctx = await proposed(t);
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: 'deadbeefdeadbeef' }), /Approval does not match/);
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: '' }), /Approval does not match/);

  const out = await engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id });
  assert.equal(out.record.approvedBy, 'tester');
  assert.match(out.report, /Approved by: \*\*tester\*\*/);

  const minorInX = await evaluate(ctx, 'prod-env-key', { country: 'X', age_group: 'minor' });
  const adultInX = await evaluate(ctx, 'prod-env-key', { country: 'X', age_group: 'adult' });
  const minorInY = await evaluate(ctx, 'prod-env-key', { country: 'Y', age_group: 'minor' });
  assert.equal(minorInX.personalised_ads.enabled, false);
  assert.equal(adultInX.personalised_ads.enabled, true);
  assert.equal(minorInY.personalised_ads.enabled, true);
  assert.equal(minorInX.face_filter.enabled, true);
  assert.equal(minorInX.ai_chat.enabled, true);

  const audit = JSON.parse(fs.readFileSync(path.join(ctx.cwd, 'audit', `${ctx.id}.json`), 'utf8'));
  assert.equal(audit.environment, 'Production');
  assert.equal(audit.changes[0].flag, 'personalised_ads');
  assert.equal(audit.changes[0].previous, null);
  assert.ok(!JSON.stringify(audit).includes('test-key'));

  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id }), /already applied/);
});

test('undo restores Production and cannot be repeated', async (t) => {
  const ctx = await proposed(t);
  await engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id });
  await engine.undoCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id });
  assert.deepEqual(ctx.mock.state.states['prod-env-key'][101].overrides, []);
  const minorInX = await evaluate(ctx, 'prod-env-key', { country: 'X', age_group: 'minor' });
  assert.equal(minorInX.personalised_ads.enabled, true);
  await assert.rejects(engine.undoCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id }), /already undone/);
});

test('an undone plan can be applied again and the old audit record is kept', async (t) => {
  const ctx = await proposed(t);
  await engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id });
  await engine.undoCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id });
  const again = await engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id });
  assert.equal(again.record.undoneAt, null);
  assert.equal(ctx.mock.state.states['prod-env-key'][101].overrides.length, 1);
  const files = fs.readdirSync(path.join(ctx.cwd, 'audit'));
  assert.ok(files.some((f) => /\.undone-\d+\.json$/.test(f)), `expected an archived record in ${files.join(', ')}`);
  // applying twice in a row (without an undo) is still refused
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id }), /already applied/);
});

test('a stale plan is refused when Production changed after planning', async (t) => {
  const ctx = await proposed(t);
  ctx.mock.state.segments.push({ id: 900, name: 'someone else', description: '', project: 1, rules: [{ type: 'ALL', conditions: [{ operator: 'EQUAL', property: 'plan', value: 'pro' }], rules: [] }] });
  ctx.mock.state.states['prod-env-key'][101].overrides.push({ segmentId: 900, enabled: false, priority: 0 });
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id }), /stale/);
  // nothing of ours was written
  assert.equal(ctx.mock.state.states['prod-env-key'][101].overrides.length, 1);
});

test('a tampered plan file is refused', async (t) => {
  const ctx = await proposed(t);
  const file = path.join(ctx.cwd, 'regflag-out', ctx.id, 'bundle.json');
  const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
  bundle.plan.affected_flags.push({ flag: 'ai_chat', action: 'override_segment', override: { enabled: false }, reason: 'sneaky' });
  fs.writeFileSync(file, JSON.stringify(bundle));
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id }), /fingerprint/);
});

test('a rule that matches nothing is rejected and nothing is written', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.mock.close());
  const planned = await engine.planCommand({ cfg: ctx.cfg, client: ctx.client, rule: 'Please make the weather nicer in Paris.', env: ctx.env });
  assert.equal(planned.ok, false);
  assert.match(planned.report, /could not make a safe plan/);
  assert.equal(ctx.mock.state.segments.length, 0);
});

test('rehearsal fails and Development is restored when the change does not take effect', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.mock.close());
  const planned = await engine.planCommand({ cfg: ctx.cfg, client: ctx.client, rule: RULE, env: ctx.env });
  // Simulate Flagsmith not applying the override: every user always sees every flag on.
  ctx.client.evaluate = async () => ({ personalised_ads: { enabled: true }, face_filter: { enabled: true }, ai_chat: { enabled: true } });
  const out = await engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: planned.bundle.planHash });
  assert.equal(out.ok, false);
  assert.match(out.report, /Verdict: FAIL/);
  assert.match(out.report, /MISMATCH/);
  assert.deepEqual(ctx.mock.state.states['dev-env-key'][101].overrides, []);
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: planned.bundle.planHash, approve: planned.bundle.planHash }), /no passing rehearsal/);
});

test('a failed verification in Production rolls the change back', async (t) => {
  const ctx = await proposed(t);
  const real = ctx.client.evaluate.bind(ctx.client);
  let prodCalls = 0;
  ctx.client.evaluate = async (envKey, id, traits) => {
    if (envKey === 'prod-env-key') {
      prodCalls += 1;
      // first 3 calls are the "before" snapshot; later calls (verification) lie
      if (prodCalls > 3) return { personalised_ads: { enabled: true }, face_filter: { enabled: true }, ai_chat: { enabled: true } };
    }
    return real(envKey, id, traits);
  };
  await assert.rejects(engine.applyCommand({ cfg: ctx.cfg, client: ctx.client, planId: ctx.id, approve: ctx.id }), /rolled back/);
  assert.deepEqual(ctx.mock.state.states['prod-env-key'][101].overrides, []);
  assert.ok(!fs.existsSync(path.join(ctx.cwd, 'audit', `${ctx.id}.json`)));
});

test('plan ids are validated (no path tricks)', async (t) => {
  const ctx = await setup();
  t.after(() => ctx.mock.close());
  await assert.rejects(engine.rehearseCommand({ cfg: ctx.cfg, client: ctx.client, planId: '../../etc/passwd' }), /16 hexadecimal/);
  await assert.rejects(engine.undoCommand({ cfg: ctx.cfg, client: ctx.client, planId: '..\\..\\x' }), /16 hexadecimal/);
});
