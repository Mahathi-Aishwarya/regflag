'use strict';
const path = require('path');
const { loadConfig } = require('../regflag/src/config');
const { FlagsmithClient } = require('../regflag/src/flagsmith');

/**
 * The demo app needs the Production environment's client-side key.
 * Use FLAGSMITH_ENV_KEY when it is set. Otherwise look the key up with the
 * Organisation API key, so `npm run demo` works with only a .env file.
 * Returns an empty string when neither is available.
 */
async function resolveEnvKey({ env = process.env, cwd = path.join(__dirname, '..'), fetchImpl } = {}) {
  if (env.FLAGSMITH_ENV_KEY) return env.FLAGSMITH_ENV_KEY;
  if (!env.FLAGSMITH_API_KEY) return '';

  const cfg = loadConfig({ cwd, env });
  const client = new FlagsmithClient({
    apiUrl: cfg.apiUrl,
    edgeUrl: cfg.edgeUrl,
    apiKey: cfg.apiKey,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const project = await client.findProject(cfg.project);
  if (!project) throw new Error(`Flagsmith project "${cfg.project}" was not found (check regflag.config.json or REGFLAG_PROJECT).`);
  const prod = (await client.listEnvironments(project.id)).find((e) => e.name === cfg.prodEnvironment);
  if (!prod) throw new Error(`Environment "${cfg.prodEnvironment}" was not found in project "${project.name}".`);
  return prod.api_key;
}

module.exports = { resolveEnvKey };
