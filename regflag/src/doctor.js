'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Setup check: finds the common problems before a real run.
 * Returns [{ name, ok, detail }]. Nothing is written to Flagsmith.
 */
async function runDoctor({ cfg, client, env = process.env }) {
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });

  for (const p of cfg.codePaths) {
    const abs = path.resolve(cfg.cwd, p);
    const exists = fs.existsSync(abs);
    add(`Code path "${p}" exists`, exists, exists ? '' : `looked in ${abs}`);
  }

  const provider = (env.REGFLAG_AI_PROVIDER || 'mock').toLowerCase();
  if (provider === 'mock') add('AI brain', true, 'offline stand-in (set REGFLAG_AI_PROVIDER for real rules)');
  else if (!['anthropic', 'gemini', 'openai'].includes(provider)) add('AI brain', false, `unknown provider "${provider}"`);
  else if (!env.REGFLAG_AI_API_KEY) add('AI brain', false, `provider "${provider}" needs REGFLAG_AI_API_KEY`);
  else if (provider !== 'anthropic' && !env.REGFLAG_AI_MODEL) add('AI brain', false, `provider "${provider}" needs REGFLAG_AI_MODEL`);
  else add('AI brain', true, `${provider} is configured`);

  if (!cfg.apiKey || !client) {
    add('FLAGSMITH_API_KEY is set', false, 'set it in your environment or in .env');
    return checks;
  }
  add('FLAGSMITH_API_KEY is set', true);

  let project;
  try {
    project = await client.findProject(cfg.project);
  } catch (e) {
    add('Flagsmith accepts the API key', false, e.message);
    return checks;
  }
  add('Flagsmith accepts the API key', true);
  add(`Project "${cfg.project}" exists`, !!project, project ? `id ${project.id}` : 'check "project" in regflag.config.json or REGFLAG_PROJECT');
  if (!project) return checks;

  const envs = await client.listEnvironments(project.id);
  for (const name of [cfg.devEnvironment, cfg.prodEnvironment]) {
    const found = envs.find((e) => e.name === name);
    add(`Environment "${name}" exists`, !!found, found ? '' : `found: ${envs.map((e) => e.name).join(', ') || 'none'}`);
    if (!found) continue;
    try {
      const flags = await client.evaluate(found.api_key, 'regflag-doctor', {});
      add(`Flags can be read from "${name}"`, true, `${Object.keys(flags).length} flags returned`);
    } catch (e) {
      add(`Flags can be read from "${name}"`, false, e.message);
    }
  }

  const features = (await client.listFeatures(project.id)).filter((f) => !f.is_archived);
  add('The project has flags', features.length > 0, `${features.length} flags`);
  const undescribed = features.filter((f) => !f.description || !f.description.trim()).map((f) => f.name);
  add(
    'Every flag has a description',
    undescribed.length === 0,
    undescribed.length ? `missing: ${undescribed.join(', ')} (the AI reads descriptions to pick flags)` : '',
  );

  try {
    const segments = await client.listSegments(project.id);
    add('Segments can be listed', true, `${segments.length} existing`);
  } catch (e) {
    add('Segments can be listed', false, e.message);
  }
  return checks;
}

module.exports = { runDoctor };
