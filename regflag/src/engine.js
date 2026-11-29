'use strict';
const fs = require('fs');
const path = require('path');
const { scanRepo } = require('./scanner');
const { proposePlan } = require('./brain');
const { normalizePlan, checkPlan } = require('./checker');
const { matchesConditions, describeConditions } = require('./segments');
const { renderEvidence, renderRejection, safe } = require('./evidence');
const { hashPlan, sleep, canonical } = require('./util');

const MAX_RULE_CHARS = 4000;

/** An error with a message that is safe and useful to show to a person. */
class UserError extends Error {}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function assertId(id) {
  if (!/^[a-f0-9]{16}$/.test(String(id))) throw new UserError('Plan id must be 16 hexadecimal characters');
  return String(id);
}

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function bundleFile(cfg, id) {
  return path.resolve(cfg.cwd, cfg.outDir, id, 'bundle.json');
}

function loadBundle(cfg, id) {
  const file = bundleFile(cfg, assertId(id));
  if (!fs.existsSync(file)) throw new UserError(`No saved plan "${id}" (looked in ${file})`);
  const bundle = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (hashPlan(bundle.plan) !== bundle.planHash) {
    throw new UserError('The saved plan does not match its fingerprint. It was changed after planning, so it is refused.');
  }
  return bundle;
}

function saveBundle(cfg, bundle) {
  return writeFile(bundleFile(cfg, bundle.planHash), JSON.stringify(bundle, null, 2));
}

function auditFile(cfg, id, ext) {
  return path.resolve(cfg.cwd, cfg.auditDir, `${id}.${ext}`);
}

// ---------------------------------------------------------------------------
// Flagsmith helpers
// ---------------------------------------------------------------------------

async function resolveContext(cfg, client) {
  const project = await client.findProject(cfg.project);
  if (!project) throw new UserError(`Flagsmith project "${cfg.project}" was not found. Set "project" in regflag.config.json or REGFLAG_PROJECT.`);
  const envs = await client.listEnvironments(project.id);
  const dev = envs.find((e) => e.name === cfg.devEnvironment);
  const prod = envs.find((e) => e.name === cfg.prodEnvironment);
  if (!dev) throw new UserError(`Environment "${cfg.devEnvironment}" was not found in project "${project.name}".`);
  if (!prod) throw new UserError(`Environment "${cfg.prodEnvironment}" was not found in project "${project.name}".`);
  const features = (await client.listFeatures(project.id)).filter((f) => !f.is_archived);
  return { project, dev, prod, features };
}

function featureByName(ctx, name) {
  const f = ctx.features.find((x) => x.name === name);
  if (!f) throw new UserError(`Flag "${name}" no longer exists in Flagsmith.`);
  return f;
}

async function snapshotOverrides(client, env, ctx, flagNames) {
  const out = {};
  for (const name of flagNames) out[name] = await client.getSegmentOverrides(env, featureByName(ctx, name).id);
  return out;
}

function byCondition(a, b) {
  return `${a.property}|${a.operator}|${a.value}`.localeCompare(`${b.property}|${b.operator}|${b.value}`);
}

function conditionsOf(segment) {
  const rules = segment.rules || [];
  if (rules.length !== 1 || (rules[0].rules || []).length > 0) return null;
  return (rules[0].conditions || [])
    .map((c) => ({ property: c.property, operator: c.operator, value: String(c.value) }))
    .sort(byCondition);
}

async function ensureSegment(client, projectId, segment) {
  const existing = (await client.listSegments(projectId)).find((s) => s.name === segment.name);
  if (existing) {
    const theirs = conditionsOf(existing);
    const ours = segment.conditions.map((c) => ({ property: c.property, operator: c.operator, value: String(c.value) })).sort(byCondition);
    if (!theirs || canonical(theirs) !== canonical(ours)) {
      throw new UserError(`A segment named "${segment.name}" already exists with different conditions. Rename or delete it in Flagsmith, then plan again.`);
    }
    return { id: Number(existing.id), created: false };
  }
  const created = await client.createSegment(projectId, segment);
  return { id: Number(created.id), created: true };
}

function pickPriority(existing, segmentId) {
  const same = existing.find((o) => o.segmentId === segmentId);
  if (same) return same.priority;
  return existing.length ? Math.max(...existing.map((o) => o.priority)) + 1 : 0;
}

async function evaluateAll(client, envKey, users) {
  const out = {};
  for (const u of users) out[u.id] = await client.evaluate(envKey, u.id, u.traits);
  return out;
}

function stateOf(flags, name) {
  return (flags && flags[name]) || { enabled: false, value: null };
}

/** Compare what each test user sees after the change with what we expect. */
function buildChecks({ plan, users, before, after, features }) {
  const affected = new Map(plan.affected_flags.map((a) => [a.flag, a.override.enabled]));
  return users.map((u) => {
    const inAudience = matchesConditions(u.traits, plan.segment.conditions);
    const checks = features.map((f) => {
      const b = stateOf(before[u.id], f.name);
      const a = stateOf(after[u.id], f.name);
      if (inAudience && affected.has(f.name)) {
        const want = affected.get(f.name);
        return { flag: f.name, before: b, after: a, expected: want ? 'on' : 'off', ok: a.enabled === want };
      }
      return { flag: f.name, before: b, after: a, expected: 'unchanged', ok: a.enabled === b.enabled };
    });
    return { id: u.id, label: u.label, traits: u.traits, inAudience, checks };
  });
}

async function waitForExpected({ cfg, client, env, users, plan, features, before }) {
  const deadline = Date.now() + cfg.pollTimeoutMs;
  for (;;) {
    const after = await evaluateAll(client, env.api_key, users);
    const rows = buildChecks({ plan, users, before, after, features });
    const ok = rows.every((r) => r.checks.every((c) => c.ok));
    if (ok || Date.now() >= deadline) return { rows, ok };
    await sleep(cfg.pollIntervalMs);
  }
}

/**
 * Second opinion: ask the official Flagsmith CLI to evaluate the same test users and compare
 * with what we expect. Returns { used: false } when no CLI is available.
 */
async function crossCheckWithCli({ cfg, cli, ctx, env, users, plan, before }) {
  if (!cli) return { used: false };
  const deadline = Date.now() + cfg.pollTimeoutMs;
  for (;;) {
    const after = {};
    for (const u of users) after[u.id] = await cli.evaluate({ project: ctx.project.id, envKey: env.api_key, user: u });
    const rows = buildChecks({ plan, users, before, after, features: ctx.features });
    const ok = rows.every((r) => r.checks.every((c) => c.ok));
    if (ok || Date.now() >= deadline) {
      const mismatches = [];
      for (const r of rows) for (const c of r.checks) if (!c.ok) mismatches.push(`${r.label}: ${c.flag} (expected ${c.expected})`);
      return { used: true, ok, version: cli.version, command: 'flagsmith evaluate', mismatches };
    }
    await sleep(cfg.pollIntervalMs);
  }
}

async function restoreOverrides(client, env, seg, changed, log) {
  for (const c of [...changed].reverse()) {
    try {
      if (c.prev) await client.setSegmentOverride(env, c.feature.id, seg.id, { enabled: c.prev.enabled, priority: c.prev.priority });
      else await client.deleteSegmentOverride(env, c.feature.id, seg.id);
    } catch (e) {
      log(`Warning: could not restore ${c.feature.name} in ${env.name}: ${e.message}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function listFlags({ cfg, client }) {
  const ctx = await resolveContext(cfg, client);
  const scan = scanRepo({ roots: cfg.codePaths, flagNames: ctx.features.map((f) => f.name), cwd: cfg.cwd });
  return { project: ctx.project.name, features: ctx.features, usage: scan.usage, missing: scan.missingInFlagsmith, filesScanned: scan.filesScanned };
}

/** Step 1: read the rule, scan the code, ask the brain, check the plan. */
async function planCommand({ cfg, client, rule, env = process.env, fetchImpl = fetch }) {
  let text = String(rule || '').trim();
  if (!text) throw new UserError('The rule text is empty.');
  if (text.length > MAX_RULE_CHARS) text = text.slice(0, MAX_RULE_CHARS);

  const ctx = await resolveContext(cfg, client);
  const scan = scanRepo({ roots: cfg.codePaths, flagNames: ctx.features.map((f) => f.name), cwd: cfg.cwd });
  const { raw, provider } = await proposePlan({ rule: text, features: ctx.features, traitKeys: cfg.traitKeys, usage: scan.usage, env, fetchImpl });
  const plan = normalizePlan(raw);
  const check = checkPlan(plan, { features: ctx.features, traitKeys: cfg.traitKeys, maxFlags: cfg.maxFlagsPerPlan });
  if (!check.ok) {
    return { ok: false, errors: check.errors, warnings: check.warnings, provider, rule: text, report: renderRejection({ rule: text, errors: check.errors, warnings: check.warnings, provider }) };
  }

  const flagNames = plan.affected_flags.map((a) => a.flag);
  const bundle = {
    version: 1,
    planHash: hashPlan(plan),
    createdAt: new Date().toISOString(),
    rule: text,
    provider,
    project: { id: ctx.project.id, name: ctx.project.name },
    devEnv: ctx.dev.name,
    prodEnv: ctx.prod.name,
    plan,
    usage: scan.usage,
    missing: scan.missingInFlagsmith,
    warnings: check.warnings,
    snapshot: {
      dev: await snapshotOverrides(client, ctx.dev, ctx, flagNames),
      prod: await snapshotOverrides(client, ctx.prod, ctx, flagNames),
    },
  };
  saveBundle(cfg, bundle);
  return { ok: true, bundle, warnings: check.warnings };
}

/** Step 2: try the plan in Development, prove it on test users, then put Development back. */
async function rehearseCommand({ cfg, client, planId, log = () => {}, cli = null }) {
  const bundle = loadBundle(cfg, planId);
  const ctx = await resolveContext(cfg, client);
  const { plan } = bundle;
  const users = plan.test_users;

  const seg = await ensureSegment(client, ctx.project.id, plan.segment);
  const before = await evaluateAll(client, ctx.dev.api_key, users);
  const changed = [];
  let result;
  let cliResult = { used: false };
  try {
    for (const a of plan.affected_flags) {
      const feature = featureByName(ctx, a.flag);
      const existing = await client.getSegmentOverrides(ctx.dev, feature.id);
      const prev = existing.find((o) => o.segmentId === seg.id) || null;
      await client.setSegmentOverride(ctx.dev, feature.id, seg.id, { enabled: a.override.enabled, priority: pickPriority(existing, seg.id) });
      changed.push({ feature, prev });
    }
    result = await waitForExpected({ cfg, client, env: ctx.dev, users, plan, features: ctx.features, before });
    cliResult = await crossCheckWithCli({ cfg, cli, ctx, env: ctx.dev, users, plan, before });
  } finally {
    await restoreOverrides(client, ctx.dev, seg, changed, log);
  }

  bundle.rehearsal = {
    passed: result.ok && (!cliResult.used || cliResult.ok),
    env: ctx.dev.name,
    at: new Date().toISOString(),
    segment: { id: seg.id, name: plan.segment.name, created: seg.created },
    users: result.rows,
    cli: cliResult,
  };
  saveBundle(cfg, bundle);
  const report = renderEvidence({
    rule: bundle.rule,
    plan,
    planHash: bundle.planHash,
    usage: bundle.usage,
    missing: bundle.missing,
    rehearsal: bundle.rehearsal,
    projectName: bundle.project.name,
    devEnv: bundle.devEnv,
    prodEnv: bundle.prodEnv,
    provider: bundle.provider,
  });
  const reportFile = writeFile(path.resolve(cfg.cwd, cfg.outDir, bundle.planHash, 'evidence.md'), report);
  return { ok: bundle.rehearsal.passed, bundle, report, reportFile };
}

/** An undone plan may be applied again. Keep its old audit record next to the new one. */
function archiveUndoneAudit(cfg, id) {
  const json = auditFile(cfg, id, 'json');
  if (!fs.existsSync(json)) return;
  const stamp = String(JSON.parse(fs.readFileSync(json, 'utf8')).undoneAt || Date.now()).replace(/[^0-9]/g, '');
  for (const ext of ['json', 'md']) {
    const from = auditFile(cfg, id, ext);
    if (fs.existsSync(from)) fs.renameSync(from, path.resolve(cfg.cwd, cfg.auditDir, `${id}.undone-${stamp}.${ext}`));
  }
}

/** Step 3: apply to Production. Only after approval, only if nothing changed since planning. */
async function applyCommand({ cfg, client, planId, approve, log = () => {}, cli = null }) {
  const bundle = loadBundle(cfg, planId);
  if (approve !== bundle.planHash) {
    throw new UserError(`Approval does not match this plan. Pass --approve ${bundle.planHash} only after a human has approved it.`);
  }
  if (!bundle.rehearsal || !bundle.rehearsal.passed) throw new UserError('This plan has no passing rehearsal, so it cannot be applied.');
  const priorAudit = auditFile(cfg, bundle.planHash, 'json');
  if (fs.existsSync(priorAudit) && !JSON.parse(fs.readFileSync(priorAudit, 'utf8')).undoneAt) {
    throw new UserError('This plan was already applied. See its audit entry.');
  }

  const ctx = await resolveContext(cfg, client);
  const { plan } = bundle;
  const users = plan.test_users;
  const flagNames = plan.affected_flags.map((a) => a.flag);

  const current = await snapshotOverrides(client, ctx.prod, ctx, flagNames);
  if (canonical(current) !== canonical(bundle.snapshot.prod)) {
    throw new UserError(`${ctx.prod.name} changed since this plan was made, so the plan is stale and was refused. Plan again.`);
  }

  const seg = await ensureSegment(client, ctx.project.id, plan.segment);
  const before = await evaluateAll(client, ctx.prod.api_key, users);
  const changed = [];
  try {
    for (const a of plan.affected_flags) {
      const feature = featureByName(ctx, a.flag);
      const existing = current[a.flag];
      const prev = existing.find((o) => o.segmentId === seg.id) || null;
      await client.setSegmentOverride(ctx.prod, feature.id, seg.id, { enabled: a.override.enabled, priority: pickPriority(existing, seg.id) });
      changed.push({ feature, prev });
    }
    const result = await waitForExpected({ cfg, client, env: ctx.prod, users, plan, features: ctx.features, before });
    if (!result.ok) throw new UserError(`Verification in ${ctx.prod.name} failed, so the change was rolled back.`);
    const cliResult = await crossCheckWithCli({ cfg, cli, ctx, env: ctx.prod, users, plan, before });
    if (cliResult.used && !cliResult.ok) {
      throw new UserError(`The Flagsmith CLI disagrees with RegFlag's own check in ${ctx.prod.name} (${cliResult.mismatches.join('; ')}), so the change was rolled back.`);
    }

    const record = {
      planHash: bundle.planHash,
      appliedAt: new Date().toISOString(),
      approvedBy: cfg.approver,
      rule: bundle.rule,
      brain: bundle.provider,
      project: bundle.project.name,
      environment: ctx.prod.name,
      segment: {
        id: seg.id,
        name: plan.segment.name,
        // The rehearsal usually creates the segment, so check both steps.
        createdByRegFlag: seg.created || !!(bundle.rehearsal && bundle.rehearsal.segment && bundle.rehearsal.segment.created),
      },
      audience: describeConditions(plan.segment.conditions),
      changes: changed.map((c, i) => ({
        flag: c.feature.name,
        flagId: c.feature.id,
        enabled: plan.affected_flags[i].override.enabled,
        previous: c.prev,
      })),
      verification: {
        testUsers: users.length,
        allExpectationsMet: true,
        cli: cliResult.used ? { tool: '@flagsmith/cli', version: cliResult.version, command: cliResult.command, agrees: true } : { used: false },
      },
      undoneAt: null,
    };
    archiveUndoneAudit(cfg, bundle.planHash);
    writeFile(auditFile(cfg, bundle.planHash, 'json'), JSON.stringify(record, null, 2));
    const report = renderApplied(record);
    writeFile(auditFile(cfg, bundle.planHash, 'md'), report);
    return { ok: true, record, report };
  } catch (e) {
    await restoreOverrides(client, ctx.prod, seg, changed, log);
    throw e;
  }
}

function renderApplied(record) {
  const lines = [];
  lines.push(`## RegFlag applied plan \`${record.planHash}\``);
  lines.push('');
  lines.push(`Applied to \`${safe(record.environment)}\` in project \`${safe(record.project)}\` at ${record.appliedAt}. Approved by: **${safe(record.approvedBy)}**.`);
  lines.push('');
  lines.push(`Audience: **${safe(record.audience)}**`);
  lines.push('');
  lines.push('| Flag | Now, for the audience | Before |');
  lines.push('| --- | --- | --- |');
  for (const c of record.changes) {
    lines.push(`| \`${safe(c.flag)}\` | ${c.enabled ? 'ON' : 'OFF'} | ${c.previous ? `override was ${c.previous.enabled ? 'ON' : 'OFF'}` : 'no override'} |`);
  }
  lines.push('');
  lines.push(`Verified in ${safe(record.environment)} with ${record.verification.testUsers} test users: every expectation was met.`);
  lines.push('');
  if (record.verification.cli && record.verification.cli.agrees) {
    lines.push(`Cross-checked with the official Flagsmith CLI (\`${safe(record.verification.cli.command)}\`, ${safe(record.verification.cli.version)}): it resolved the same result for every test user.`);
    lines.push('');
  }
  lines.push(`To undo, run the **RegFlag undo** workflow with plan id \`${record.planHash}\`, or \`regflag undo --id ${record.planHash}\`.`);
  return lines.join('\n');
}

/** Put Production back exactly as it was before the plan was applied. */
async function undoCommand({ cfg, client, planId }) {
  const id = assertId(planId);
  const file = auditFile(cfg, id, 'json');
  if (!fs.existsSync(file)) throw new UserError(`No audit entry for plan ${id}, so there is nothing to undo.`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (record.undoneAt) throw new UserError(`Plan ${id} was already undone at ${record.undoneAt}.`);

  const ctx = await resolveContext(cfg, client);
  const prod = ctx.prod;
  for (const c of [...record.changes].reverse()) {
    if (c.previous) {
      await client.setSegmentOverride(prod, c.flagId, record.segment.id, { enabled: c.previous.enabled, priority: c.previous.priority });
    } else {
      try {
        await client.deleteSegmentOverride(prod, c.flagId, record.segment.id);
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    }
  }
  record.undoneAt = new Date().toISOString();
  record.undoneBy = cfg.approver;
  writeFile(file, JSON.stringify(record, null, 2));
  const report = [
    `## RegFlag undid plan \`${id}\``,
    '',
    `${safe(record.environment)} was restored to its state before the plan, at ${record.undoneAt} by **${safe(cfg.approver)}**.`,
  ].join('\n');
  writeFile(auditFile(cfg, id, 'md'), `${fs.readFileSync(auditFile(cfg, id, 'md'), 'utf8')}\n\n---\n\n${report}\n`);
  return { ok: true, record, report };
}

module.exports = {
  UserError,
  listFlags,
  planCommand,
  rehearseCommand,
  applyCommand,
  undoCommand,
  buildChecks,
  loadBundle,
};
