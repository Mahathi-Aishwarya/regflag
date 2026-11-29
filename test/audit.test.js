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
const { listAudit, formatAudit } = require('../regflag/src/audit');

const record = (planHash, appliedAt, extra = {}) => ({
  planHash,
  appliedAt,
  approvedBy: 'reviewer',
  environment: 'Production',
  audience: 'age_group = minor AND country = X',
  changes: [{ flag: 'personalised_ads', flagId: 101, enabled: false, previous: null }],
  undoneAt: null,
  ...extra,
});

test('lists entries newest first and skips files that are not audit records', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'regflag-audit-'));
  fs.mkdirSync(path.join(dir, 'audit'));
  fs.writeFileSync(path.join(dir, 'audit', 'aaaa.json'), JSON.stringify(record('aaaaaaaaaaaaaaaa', '2026-11-28T10:00:00.000Z')));
  fs.writeFileSync(path.join(dir, 'audit', 'bbbb.json'), JSON.stringify(record('bbbbbbbbbbbbbbbb', '2026-11-29T10:00:00.000Z')));
  fs.writeFileSync(path.join(dir, 'audit', 'broken.json'), '{not json');
  fs.writeFileSync(path.join(dir, 'audit', 'other.json'), JSON.stringify({ hello: 'world' }));
  fs.writeFileSync(path.join(dir, 'audit', 'note.md'), '# not json');
  const entries = listAudit({ cwd: dir, auditDir: 'audit' });
  assert.deepEqual(entries.map((e) => e.planHash), ['bbbbbbbbbbbbbbbb', 'aaaaaaaaaaaaaaaa']);
  assert.deepEqual(listAudit({ cwd: dir, auditDir: 'missing' }), []);
});

test('formatAudit shows active and undone plans, and an empty list', () => {
  assert.equal(formatAudit([]), 'No audit entries yet.');
  const text = formatAudit([
    { ...record('aaaaaaaaaaaaaaaa', '2026-11-29T10:00:00.000Z'), flags: ['personalised_ads -> off'], undoneAt: null },
    { ...record('bbbbbbbbbbbbbbbb', '2026-11-28T10:00:00.000Z'), flags: ['ai_chat -> off'], undoneAt: '2026-11-28T11:00:00.000Z', undoneBy: 'someone' },
  ]);
  assert.match(text, /2 audit entries/);
  assert.match(text, /aaaaaaaaaaaaaaaa {2}applied 2026-11-29T10:00:00.000Z by reviewer in Production/);
  assert.match(text, /status: {3}active/);
  assert.match(text, /status: {3}undone 2026-11-28T11:00:00.000Z by someone/);
  assert.match(text, /changes: {2}personalised_ads -> off/);
});

test('the audit list follows a real apply and undo', async (t) => {
  const mock = await createMockFlagsmith();
  t.after(() => mock.close());
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'regflag-audit-e2e-'));
  const env = {
    REGFLAG_API_URL: mock.apiUrl,
    REGFLAG_EDGE_URL: mock.edgeUrl,
    FLAGSMITH_API_KEY: 'test-key',
    REGFLAG_POLL_TIMEOUT_MS: '0',
    REGFLAG_APPROVER: 'tester',
  };
  const cfg = { ...loadConfig({ cwd, env }), codePaths: ['.'] };
  const client = new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey });
  const planned = await engine.planCommand({ cfg, client, rule: 'No personalised ads for under-18s in country X.', env });
  const id = planned.bundle.planHash;
  await engine.rehearseCommand({ cfg, client, planId: id });

  assert.deepEqual(listAudit(cfg), []);
  await engine.applyCommand({ cfg, client, planId: id, approve: id });
  let [entry] = listAudit(cfg);
  assert.equal(entry.planHash, id);
  assert.equal(entry.approvedBy, 'tester');
  assert.deepEqual(entry.flags, ['personalised_ads -> off']);
  assert.equal(entry.undoneAt, null);

  await engine.undoCommand({ cfg, client, planId: id });
  [entry] = listAudit(cfg);
  assert.ok(entry.undoneAt);
  assert.equal(entry.undoneBy, 'tester');
});
