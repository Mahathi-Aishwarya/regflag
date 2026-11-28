'use strict';
/**
 * One-command demo that needs no accounts and no keys:
 *   npm run offline-demo
 * It starts a mock Flagsmith, then runs the real RegFlag engine:
 * plan -> rehearse -> (human approval) -> apply -> undo.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMockFlagsmith } = require('../mock/server');
const { FlagsmithClient } = require('../regflag/src/flagsmith');
const engine = require('../regflag/src/engine');
const { loadConfig } = require('../regflag/src/config');

const RULE = fs.readFileSync(path.join(__dirname, '..', 'examples', 'rule.txt'), 'utf8').trim();
const PERSONAS = [
  { label: 'Minor in X', traits: { country: 'X', age_group: 'minor' } },
  { label: 'Adult in X', traits: { country: 'X', age_group: 'adult' } },
  { label: 'Minor in Y', traits: { country: 'Y', age_group: 'minor' } },
];

async function showProduction(client, title) {
  console.log(`\n${title}`);
  for (const p of PERSONAS) {
    const flags = await client.evaluate('prod-env-key', 'demo-' + p.label, p.traits);
    const ads = flags.personalised_ads.enabled ? 'ON ' : 'OFF';
    console.log(`  ${p.label.padEnd(12)} personalised_ads=${ads}  face_filter=${flags.face_filter.enabled ? 'ON' : 'OFF'}  ai_chat=${flags.ai_chat.enabled ? 'ON' : 'OFF'}`);
  }
}

async function main() {
  const mock = await createMockFlagsmith();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'regflag-demo-'));
  const env = {
    REGFLAG_API_URL: mock.apiUrl,
    REGFLAG_EDGE_URL: mock.edgeUrl,
    FLAGSMITH_API_KEY: 'mock-key',
    REGFLAG_POLL_TIMEOUT_MS: '0',
    REGFLAG_APPROVER: 'demo-reviewer',
    REGFLAG_OUT: path.join(work, 'out'),
    REGFLAG_AUDIT_DIR: path.join(work, 'audit'),
  };
  const cfg = { ...loadConfig({ cwd: path.join(__dirname, '..'), env }), codePaths: ['demo-app'] };
  const client = new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey });

  try {
    console.log('RegFlag offline demo (mock Flagsmith, offline stand-in brain)');
    console.log(`\nRule: ${RULE}`);
    await showProduction(client, 'Production BEFORE:');

    console.log('\n1. Plan: the brain reads the rule and the flag descriptions, the checker validates the proposal');
    const planned = await engine.planCommand({ cfg, client, rule: RULE, env });
    if (!planned.ok) throw new Error('Plan rejected: ' + planned.errors.join('; '));
    const id = planned.bundle.planHash;
    const a = planned.bundle.plan.affected_flags.map((f) => `${f.flag} -> ${f.override.enabled ? 'ON' : 'OFF'}`).join(', ');
    console.log(`   plan ${id}: ${a} for "${planned.bundle.plan.segment.name}"`);

    console.log('\n2. Rehearse in Development and prove it on test users');
    const rehearsal = await engine.rehearseCommand({ cfg, client, planId: id });
    console.log(`   rehearsal ${rehearsal.ok ? 'PASSED' : 'FAILED'}; evidence pack: ${rehearsal.reportFile}`);
    if (!rehearsal.ok) throw new Error('Rehearsal failed');

    console.log('\n3. A required reviewer approves (in GitHub this is the "production" environment gate)');
    console.log(`   approval recorded for plan ${id}`);

    console.log('\n4. Apply to Production');
    await engine.applyCommand({ cfg, client, planId: id, approve: id });
    await showProduction(client, 'Production AFTER apply:');

    console.log('\n5. Undo');
    await engine.undoCommand({ cfg, client, planId: id });
    await showProduction(client, 'Production AFTER undo:');
    console.log(`\nAudit entry: ${path.join(work, 'audit', id + '.json')}`);
  } finally {
    await mock.close();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
