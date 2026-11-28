'use strict';
const crypto = require('crypto');

/** JSON with sorted keys, so the same data always gives the same text (and hash). */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/** Short fingerprint of a plan. Approval is tied to this value. */
function hashPlan(plan) {
  return sha256(canonical(plan)).slice(0, 16);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';
}

/** Remove secrets from any text before it is printed or posted. */
function redact(text, secrets) {
  let out = String(text);
  for (const s of secrets) {
    if (s && String(s).length > 6) out = out.split(String(s)).join('***');
  }
  return out;
}

/** Flagsmith list endpoints return either an array or { results: [...] }. */
function unwrap(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.results)) return body.results;
  return [];
}

module.exports = { canonical, sha256, hashPlan, sleep, slug, redact, unwrap };
