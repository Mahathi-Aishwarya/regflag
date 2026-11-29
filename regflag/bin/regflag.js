#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { loadConfig, loadDotEnv } = require('../src/config');
const { FlagsmithClient } = require('../src/flagsmith');
const engine = require('../src/engine');
const { redact } = require('../src/util');
const { ruleFromIssueBody } = require('../src/issue');
const { runDoctor } = require('../src/doctor');
const { listAudit, formatAudit } = require('../src/audit');
const { createCli } = require('../src/cli-check');

const HELP = `RegFlag: turn a new rule into safe, approved Flagsmith flag changes

Usage: regflag <command> [options]

Commands:
  doctor                        Check the setup (key, project, environments, flags) before a real run
  flags                         List flags and where the code uses them
  plan      --rule "text"       Ask the brain for a plan and check it (also: --rule-file, --issue-event)
  rehearse  --id <plan id>      Try the plan in Development, prove it on test users, put Development back
  propose   --rule "text"       plan + rehearse in one step, and write the evidence pack
  apply     --id <id> --approve <id>   Apply to Production (only after a human approved)
  undo      --id <id>           Restore Production to how it was before the plan
  audit     [--json]            List applied plans: who approved, what changed, and whether undone

Environment: FLAGSMITH_API_KEY, REGFLAG_AI_PROVIDER, REGFLAG_AI_API_KEY (see .env.example)
  REGFLAG_CLI_CHECK=auto|on|off   Second opinion from the official Flagsmith CLI (default auto: used if installed)
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) args[a.slice(2, eq)] = a.slice(eq + 1);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) args[a.slice(2)] = argv[(i += 1)];
      else args[a.slice(2)] = true;
    } else {
      args._.push(a);
    }
  }
  return args;
}

function readRule(args) {
  if (args.rule && args.rule !== true) return String(args.rule);
  if (args['rule-file']) return fs.readFileSync(String(args['rule-file']), 'utf8');
  if (args['issue-event']) {
    const event = JSON.parse(fs.readFileSync(String(args['issue-event']), 'utf8'));
    if (!event.issue) throw new engine.UserError('The event file has no issue.');
    return ruleFromIssueBody(event.issue.body);
  }
  throw new engine.UserError('Give the rule with --rule "text", --rule-file path, or --issue-event path.');
}

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function writeReport(cfg, report) {
  const file = path.resolve(cfg.cwd, cfg.outDir, 'report.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, report);
  return file;
}

async function main() {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  if (!command || command === 'help' || args.help) {
    console.log(HELP);
    return 0;
  }

  const cfg = loadConfig();

  if (command === 'audit') {
    const entries = listAudit(cfg);
    console.log(args.json ? JSON.stringify(entries, null, 2) : formatAudit(entries));
    return 0;
  }

  if (command === 'doctor') {
    const checker = cfg.apiKey ? new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey }) : null;
    const checks = await runDoctor({ cfg, client: checker });
    for (const c of checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name}${c.detail ? ' - ' + c.detail : ''}`);
    return checks.every((c) => c.ok) ? 0 : 1;
  }

  if (!cfg.apiKey) throw new engine.UserError('FLAGSMITH_API_KEY is not set. Create an Organisation API key in Flagsmith and set it as an environment variable.');
  const client = new FlagsmithClient({ apiUrl: cfg.apiUrl, edgeUrl: cfg.edgeUrl, apiKey: cfg.apiKey });
  const log = (m) => console.error(m);

  if (command === 'flags') {
    const out = await engine.listFlags({ cfg, client });
    if (args.json) {
      console.log(JSON.stringify(out, null, 2));
      return 0;
    }
    console.log(`Project: ${out.project} (${out.filesScanned} code files scanned)`);
    for (const f of out.features) {
      const where = (out.usage[f.name] || []).slice(0, 3).map((u) => `${u.file}:${u.line}`).join(', ') || 'not found in code';
      console.log(`- ${f.name}: ${f.description || '(no description)'}  [${where}]`);
    }
    for (const m of out.missing) console.log(`! "${m.key}" is used in code (${m.file}:${m.line}) but is not in Flagsmith`);
    return 0;
  }

  if (command === 'plan' || command === 'propose') {
    const planned = await engine.planCommand({ cfg, client, rule: readRule(args) });
    if (!planned.ok) {
      writeReport(cfg, planned.report);
      setOutput('status', 'rejected');
      console.error('Plan rejected by the safety checker:');
      for (const e of planned.errors) console.error(`  - ${e}`);
      return 2;
    }
    const { bundle } = planned;
    setOutput('plan_hash', bundle.planHash);
    console.log(`Plan ${bundle.planHash} (brain: ${bundle.provider})`);
    console.log(`Segment "${bundle.plan.segment.name}"; flags: ${bundle.plan.affected_flags.map((a) => `${a.flag} -> ${a.override.enabled ? 'on' : 'off'}`).join(', ')}`);
    if (command === 'plan') {
      setOutput('status', 'planned');
      return 0;
    }
    args.id = bundle.planHash;
  }

  if (command === 'rehearse' || command === 'propose') {
    const cli = await createCli({ cfg, UserError: engine.UserError });
    if (cli) log(`Flagsmith CLI cross-check on (${cli.version}).`);
    const out = await engine.rehearseCommand({ cfg, client, planId: args.id, log, cli });
    writeReport(cfg, out.report);
    setOutput('plan_hash', out.bundle.planHash);
    setOutput('status', out.ok ? 'pass' : 'fail');
    console.log(out.ok ? `Rehearsal PASSED. Evidence pack: ${out.reportFile}` : `Rehearsal FAILED. Evidence pack: ${out.reportFile}`);
    return out.ok ? 0 : 1;
  }

  if (command === 'apply') {
    const cli = await createCli({ cfg, UserError: engine.UserError });
    if (cli) log(`Flagsmith CLI cross-check on (${cli.version}).`);
    const out = await engine.applyCommand({ cfg, client, planId: args.id, approve: args.approve === true ? '' : args.approve, log, cli });
    writeReport(cfg, out.report);
    console.log(`Applied plan ${out.record.planHash} to ${out.record.environment}. Audit entry: ${cfg.auditDir}/${out.record.planHash}.json`);
    return 0;
  }

  if (command === 'undo') {
    const out = await engine.undoCommand({ cfg, client, planId: args.id });
    writeReport(cfg, out.report);
    console.log(`Undid plan ${args.id}.`);
    return 0;
  }

  throw new engine.UserError(`Unknown command "${command}". Run regflag help.`);
}

main().then(
  (code) => process.exit(code),
  (err) => {
    const secrets = [process.env.FLAGSMITH_API_KEY, process.env.REGFLAG_AI_API_KEY];
    console.error(redact(err instanceof engine.UserError ? err.message : `Error: ${err.message}`, secrets));
    process.exit(err instanceof engine.UserError ? 2 : 1);
  },
);
