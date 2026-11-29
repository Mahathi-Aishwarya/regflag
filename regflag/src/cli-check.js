'use strict';
const { execFile } = require('child_process');
const { redact } = require('./util');

/**
 * A second opinion from the official Flagsmith CLI (@flagsmith/cli, v2).
 *
 * RegFlag proves every change with its own API client. This module asks the CLI,
 * a separate program written by the Flagsmith team, to evaluate the same test users
 * with `flagsmith evaluate`. If the two disagree, the plan does not pass.
 *
 * The CLI only reads here. `evaluate` is transient (it never stores an identity),
 * and RegFlag still makes every change itself through the Management API.
 */

/** Run a program without a shell, so nothing in the arguments can be interpreted as a command. */
function defaultRun(bin, args, { env, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(err.code === 'ENOENT' ? `"${bin}" was not found` : String(stderr || err.message).trim().slice(0, 300));
        e.code = err.code;
        reject(e);
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** "auto" uses the CLI when it is installed, "on" requires it, "off" never uses it. */
function parseMode(value) {
  const v = String(value || 'auto').trim().toLowerCase();
  if (['on', 'true', '1', 'required'].includes(v)) return 'on';
  if (['off', 'false', '0', 'no'].includes(v)) return 'off';
  return 'auto';
}

/** Turn the CLI's `flags` output (an object, or a list) into { name: { enabled, value } }. */
function normalizeFlags(data) {
  const raw = data && data.flags;
  const list = Array.isArray(raw) ? raw : Object.values(raw || {});
  const out = {};
  for (const f of list) {
    const name = f && (f.name || (f.feature && f.feature.name));
    if (name) out[name] = { enabled: !!f.enabled, value: f.value === undefined ? null : f.value };
  }
  return out;
}

/**
 * Returns null when the CLI is off (or missing in "auto" mode), otherwise an object with
 * `evaluate({ project, envKey, user })` that returns the flags the CLI resolves for a test user.
 */
async function createCli({ cfg, env = process.env, run = defaultRun, UserError = Error }) {
  const mode = parseMode(cfg.cliMode);
  if (mode === 'off') return null;
  const bin = cfg.cliBin || 'flagsmith';
  const childEnv = { ...env, FLAGSMITH_API_KEY: cfg.apiKey, FLAGSMITH_NO_INPUT: '1' };

  let version;
  try {
    const out = await run(bin, ['--version'], { env: childEnv });
    version = (out.stdout || out.stderr).trim().split(/\r?\n/)[0] || 'unknown version';
  } catch (e) {
    if (mode === 'on') {
      throw new UserError(`REGFLAG_CLI_CHECK is on, but the Flagsmith CLI could not be started (${e.message}). Install it with: npm install -g @flagsmith/cli`);
    }
    return null;
  }

  return {
    bin,
    version,
    async evaluate({ project, envKey, user }) {
      const args = ['evaluate', '--project', String(project), '--environment', String(envKey), '--identity', String(user.id)];
      for (const [k, v] of Object.entries(user.traits || {})) args.push('--trait', `${k}=${v}`);
      args.push('--json', '--no-input');
      let out;
      try {
        out = await run(bin, args, { env: childEnv });
      } catch (e) {
        throw new Error(redact(`The Flagsmith CLI failed for test user "${user.label || user.id}": ${e.message}`, [cfg.apiKey, envKey]));
      }
      let data;
      try {
        data = JSON.parse(out.stdout);
      } catch {
        throw new Error('The Flagsmith CLI did not return JSON for `evaluate`.');
      }
      return normalizeFlags(data);
    },
  };
}

module.exports = { createCli, parseMode, normalizeFlags, defaultRun };
