'use strict';
const { ALLOWED_OPERATORS, matchesConditions } = require('./segments');

const ACTION = 'override_segment';

function asString(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

/**
 * Turn whatever the AI returned into one predictable shape.
 * (The checker below then decides if that shape is acceptable.)
 */
function normalizePlan(raw) {
  const plan = raw && typeof raw === 'object' ? raw : {};
  const segment = plan.segment && typeof plan.segment === 'object' ? plan.segment : {};
  let name = asString(segment.name) || 'rule segment';
  if (!name.toLowerCase().startsWith('regflag:')) name = 'regflag: ' + name;

  return {
    rule_summary: asString(plan.rule_summary),
    segment: {
      name: name.slice(0, 120),
      description: asString(segment.description),
      conditions: (Array.isArray(segment.conditions) ? segment.conditions : []).map((c) => ({
        property: asString(c && c.property),
        operator: asString(c && c.operator).toUpperCase(),
        value: asString(c && c.value),
      })),
    },
    affected_flags: (Array.isArray(plan.affected_flags) ? plan.affected_flags : []).map((a) => ({
      flag: asString(a && a.flag),
      action: asString(a && a.action) || ACTION,
      override: { enabled: a && a.override ? a.override.enabled : undefined },
      reason: asString(a && a.reason),
    })),
    unchanged_flags: (Array.isArray(plan.unchanged_flags) ? plan.unchanged_flags : []).map((u) => ({
      flag: asString(u && u.flag),
      reason: asString(u && u.reason),
    })),
    test_users: (Array.isArray(plan.test_users) ? plan.test_users : []).map((t) => ({
      id: asString(t && t.id),
      label: asString(t && t.label) || asString(t && t.id),
      traits: Object.fromEntries(Object.entries((t && t.traits) || {}).map(([k, v]) => [k, asString(v)])),
    })),
  };
}

/**
 * The safety net between the AI and Flagsmith. Nothing is rehearsed or applied
 * unless this returns ok: true.
 */
function checkPlan(plan, { features, traitKeys, maxFlags = 5 }) {
  const errors = [];
  const warnings = [];
  const names = new Set(features.map((f) => f.name));

  if (!plan.rule_summary) errors.push('rule_summary is missing');

  // Segment
  const conds = plan.segment.conditions;
  if (conds.length === 0) errors.push('The segment needs at least one condition');
  if (conds.length > 5) errors.push('The segment has too many conditions (limit 5)');
  conds.forEach((c, i) => {
    if (!traitKeys.includes(c.property)) {
      errors.push(`segment.conditions[${i}]: trait "${c.property}" is not allowed (allowed: ${traitKeys.join(', ')})`);
    }
    if (!ALLOWED_OPERATORS.includes(c.operator)) {
      errors.push(`segment.conditions[${i}]: operator "${c.operator}" is not allowed (allowed: ${ALLOWED_OPERATORS.join(', ')})`);
    }
    if (c.value === '') errors.push(`segment.conditions[${i}]: value is empty`);
  });

  // Affected flags
  const affected = plan.affected_flags;
  if (affected.length === 0) errors.push('affected_flags must list at least one flag');
  if (affected.length > maxFlags) errors.push(`Too many affected flags (${affected.length}); the limit is ${maxFlags}`);
  const seen = new Set();
  affected.forEach((a, i) => {
    const where = `affected_flags[${i}]`;
    if (!names.has(a.flag)) errors.push(`${where}: flag "${a.flag}" does not exist in Flagsmith`);
    if (seen.has(a.flag)) errors.push(`${where}: flag "${a.flag}" is listed twice`);
    seen.add(a.flag);
    if (a.action !== ACTION) errors.push(`${where}: action must be "${ACTION}" (RegFlag never deletes flags or edits their defaults)`);
    if (typeof a.override.enabled !== 'boolean') errors.push(`${where}: override.enabled must be true or false`);
    if (!a.reason) errors.push(`${where}: reason is missing`);
  });

  // Flags left alone
  plan.unchanged_flags.forEach((u, i) => {
    if (!names.has(u.flag)) errors.push(`unchanged_flags[${i}]: flag "${u.flag}" does not exist in Flagsmith`);
    if (seen.has(u.flag)) errors.push(`unchanged_flags[${i}]: flag "${u.flag}" is also in affected_flags`);
  });

  // Test users (the proof needs people inside and outside the segment)
  const users = plan.test_users;
  if (users.length < 2) errors.push('test_users needs at least 2 users');
  if (users.length > 8) errors.push('test_users has too many users (limit 8)');
  const ids = new Set();
  users.forEach((t, i) => {
    const where = `test_users[${i}]`;
    if (!t.id) errors.push(`${where}: id is missing`);
    if (ids.has(t.id)) errors.push(`${where}: id "${t.id}" is used twice`);
    ids.add(t.id);
    for (const key of Object.keys(t.traits)) {
      if (!traitKeys.includes(key)) errors.push(`${where}: trait "${key}" is not allowed (allowed: ${traitKeys.join(', ')})`);
    }
  });
  if (errors.length === 0) {
    const inside = users.filter((t) => matchesConditions(t.traits, conds));
    const outside = users.length - inside.length;
    if (inside.length === 0) errors.push('No test user is inside the segment, so the change cannot be proven');
    if (outside === 0) errors.push('No test user is outside the segment, so we cannot show other users are unaffected');
    if (conds.length >= 2) {
      const nearMisses = users.filter((t) => {
        const failing = conds.filter((c) => !matchesConditions(t.traits, [c]));
        return failing.length === 1;
      });
      if (nearMisses.length === 0) warnings.push('No test user fails exactly one condition; the proof is weaker');
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

module.exports = { normalizePlan, checkPlan, ACTION };
