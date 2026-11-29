'use strict';
const fs = require('fs');
const path = require('path');

/** Tiny .env reader for local runs. Existing environment variables always win. */
function loadDotEnv(cwd = process.cwd(), env = process.env) {
  const file = path.join(cwd, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2].replace(/^['"]|['"]$/g, '');
    if (env[m[1]] === undefined || env[m[1]] === '') env[m[1]] = value;
  }
}

function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  const file = path.resolve(cwd, env.REGFLAG_CONFIG || 'regflag.config.json');
  const fromFile = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const num = (value, fallback) => (value !== undefined && value !== '' && !Number.isNaN(Number(value)) ? Number(value) : fallback);
  return {
    cwd,
    project: env.REGFLAG_PROJECT || fromFile.project || 'RegFlag Demo',
    devEnvironment: fromFile.devEnvironment || 'Development',
    prodEnvironment: fromFile.prodEnvironment || 'Production',
    codePaths: fromFile.codePaths || ['.'],
    traitKeys: fromFile.traitKeys || ['country', 'age_group'],
    maxFlagsPerPlan: fromFile.maxFlagsPerPlan || 5,
    apiUrl: env.REGFLAG_API_URL || 'https://api.flagsmith.com/api/v1',
    edgeUrl: env.REGFLAG_EDGE_URL || 'https://edge.api.flagsmith.com/api/v1',
    apiKey: env.FLAGSMITH_API_KEY || '',
    // Second opinion from the official Flagsmith CLI: auto (use it if installed), on (require it) or off.
    cliMode: env.REGFLAG_CLI_CHECK || 'auto',
    cliBin: env.REGFLAG_CLI || 'flagsmith',
    outDir: env.REGFLAG_OUT || 'regflag-out',
    auditDir: env.REGFLAG_AUDIT_DIR || 'audit',
    pollTimeoutMs: num(env.REGFLAG_POLL_TIMEOUT_MS, 45000),
    pollIntervalMs: num(env.REGFLAG_POLL_INTERVAL_MS, 2000),
    approver: env.REGFLAG_APPROVER || env.GITHUB_ACTOR || env.USERNAME || env.USER || 'unknown',
  };
}

module.exports = { loadConfig, loadDotEnv };
