'use strict';
const { describeConditions } = require('./segments');

/** Keep user-supplied text from pinging people or breaking tables. */
function safe(text) {
  return String(text).replace(/@/g, '@​').replace(/\r/g, '');
}

function cell(text) {
  return safe(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function stateText(state) {
  if (!state) return 'n/a';
  return state.enabled ? 'on' : 'off';
}

function renderEvidence({ rule, plan, planHash, usage = {}, missing = [], rehearsal, projectName, devEnv, prodEnv, provider, needsApproval = true }) {
  const out = [];
  const pass = rehearsal.passed;

  out.push('## RegFlag evidence pack');
  out.push('');
  out.push(
    pass
      ? `**Verdict: PASS.** The rehearsal in \`${devEnv}\` matched every expectation.`
      : `**Verdict: FAIL.** The rehearsal in \`${devEnv}\` did not match. Do not approve this plan.`,
  );
  out.push('');
  const cli = rehearsal.cli;
  if (cli && cli.used) {
    out.push(
      cli.ok
        ? `Second opinion: the official **Flagsmith CLI** (\`${safe(cli.command)}\`, ${safe(cli.version)}) resolved the same result for every test user.`
        : `Second opinion: the official **Flagsmith CLI** (\`${safe(cli.command)}\`) disagreed on: ${(cli.mismatches || []).map(safe).join('; ')}.`,
    );
    out.push('');
  }
  out.push(`Plan \`${planHash}\` · Project \`${safe(projectName)}\` · Brain \`${safe(provider)}\``);
  out.push('');

  out.push('### Rule');
  out.push('');
  out.push(safe(rule).split('\n').map((l) => `> ${l}`).join('\n'));
  out.push('');
  out.push(`Reading of the rule: ${safe(plan.rule_summary)}`);
  out.push('');

  out.push(`### What would change in \`${prodEnv}\``);
  out.push('');
  out.push(`Audience (segment \`${safe(plan.segment.name)}\`): **${safe(describeConditions(plan.segment.conditions))}**`);
  out.push('');
  out.push('| Flag | Change for the audience | Why | Used in code |');
  out.push('| --- | --- | --- | --- |');
  for (const a of plan.affected_flags) {
    const where = (usage[a.flag] || []).slice(0, 3).map((u) => `${u.file}:${u.line}`).join(', ') || 'not found in scanned code';
    out.push(`| \`${cell(a.flag)}\` | turn ${a.override.enabled ? 'ON' : 'OFF'} | ${cell(a.reason)} | ${cell(where)} |`);
  }
  out.push('');

  out.push('### Flags left alone');
  out.push('');
  if (plan.unchanged_flags.length === 0) {
    out.push('None listed.');
  } else {
    out.push('| Flag | Why |');
    out.push('| --- | --- |');
    for (const u of plan.unchanged_flags) out.push(`| \`${cell(u.flag)}\` | ${cell(u.reason)} |`);
  }
  out.push('');

  out.push(`### Proof: test users in \`${devEnv}\``);
  out.push('');
  out.push('| Test user | Traits | In audience | Flag | Before | After | Expected | Result |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const u of rehearsal.users) {
    const traits = Object.entries(u.traits).map(([k, v]) => `${k} = ${v}`).join(', ');
    for (const c of u.checks) {
      out.push(
        `| ${cell(u.label)} | ${cell(traits)} | ${u.inAudience ? 'yes' : 'no'} | \`${cell(c.flag)}\` | ${stateText(c.before)} | ${stateText(c.after)} | ${c.expected} | ${c.ok ? 'OK' : '**MISMATCH**'} |`,
      );
    }
  }
  out.push('');

  if (missing.length) {
    out.push('### Heads-up: flag names in code that Flagsmith does not know');
    out.push('');
    for (const m of missing.slice(0, 10)) out.push(`- \`${cell(m.key)}\` at ${cell(m.file)}:${m.line}`);
    out.push('');
  }

  out.push('### Next');
  out.push('');
  if (pass && needsApproval) {
    out.push(`A required reviewer must approve the \`production\` environment in the Actions run. Only then is plan \`${planHash}\` applied to \`${prodEnv}\`.`);
  } else if (!pass) {
    out.push('Fix the rule or the flag descriptions, then re-label the issue to plan again.');
  }
  out.push(`To undo later, run the **RegFlag undo** workflow with plan id \`${planHash}\`.`);
  out.push('');
  out.push('_Made-up demo rules are not legal advice. A human always decides._');
  return out.join('\n');
}

function renderRejection({ rule, errors, warnings = [], provider }) {
  const out = [];
  out.push('## RegFlag could not make a safe plan');
  out.push('');
  out.push('Nothing was changed in Flagsmith. The safety checker rejected the proposal:');
  out.push('');
  for (const e of errors) out.push(`- ${safe(e)}`);
  if (warnings.length) {
    out.push('');
    out.push('Warnings:');
    for (const w of warnings) out.push(`- ${safe(w)}`);
  }
  out.push('');
  out.push(`Brain \`${safe(provider)}\``);
  out.push('');
  out.push('### Rule as received');
  out.push('');
  out.push(safe(rule).split('\n').map((l) => `> ${l}`).join('\n'));
  out.push('');
  out.push('Check that the flags have clear descriptions and the rule names the audience, then re-apply the label to plan again.');
  return out.join('\n');
}

module.exports = { renderEvidence, renderRejection, safe };
