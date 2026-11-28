'use strict';
const { unwrap, redact } = require('./util');

class FlagsmithError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Overrides come back as { segment_overrides: [{ segment: { id }, enabled, priority, value }] }. */
function normalizeOverrides(data) {
  const list = (data && (data.segment_overrides || data.segmentOverrides)) || [];
  return list
    .map((o) => ({
      segmentId: Number(o.segment && typeof o.segment === 'object' ? o.segment.id : o.segment),
      enabled: !!o.enabled,
      priority: Number(o.priority === undefined || o.priority === null ? 0 : o.priority),
    }))
    .sort((a, b) => a.segmentId - b.segmentId);
}

/**
 * Small client for the Flagsmith Management API (and the SDK evaluation API).
 *
 * Segment overrides use the /api/__future__/ routes, the same ones the official
 * Flagsmith CLI v2 uses, because the older /api/v1/ create route refuses
 * environments that use v2 feature versioning.
 */
class FlagsmithClient {
  constructor({ apiUrl, edgeUrl, apiKey, fetchImpl = fetch }) {
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.edgeUrl = edgeUrl.replace(/\/+$/, '');
    this.rootUrl = this.apiUrl.replace(/\/api\/v1$/, '');
    this.apiKey = apiKey;
    this.fetch = fetchImpl;
  }

  async request(method, url, { body, headers = {} } = {}) {
    const res = await this.fetch(url, {
      method,
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!res.ok) {
      const code = data && typeof data === 'object' ? data.code : undefined;
      if (res.status === 409 && code === 'change_requests_enabled') {
        throw new FlagsmithError('This environment requires change requests, so RegFlag cannot write to it directly.', { status: 409, code });
      }
      const detail = redact(typeof data === 'string' ? data : JSON.stringify(data), [this.apiKey]).slice(0, 300);
      throw new FlagsmithError(`Flagsmith ${method} ${new URL(url).pathname} failed with ${res.status}: ${detail}`, { status: res.status, code });
    }
    return data;
  }

  manage(method, pathAndQuery, body) {
    return this.request(method, `${this.apiUrl}${pathAndQuery}`, { body, headers: { authorization: `Api-Key ${this.apiKey}` } });
  }

  future(method, pathAndQuery, body) {
    return this.request(method, `${this.rootUrl}/api/__future__${pathAndQuery}`, { body, headers: { authorization: `Api-Key ${this.apiKey}` } });
  }

  async listProjects() {
    return unwrap(await this.manage('GET', '/projects/'));
  }

  async findProject(nameOrId) {
    const all = await this.listProjects();
    return all.find((p) => String(p.id) === String(nameOrId) || p.name === nameOrId) || null;
  }

  async listEnvironments(projectId) {
    return unwrap(await this.manage('GET', `/environments/?project=${projectId}`));
  }

  async listFeatures(projectId) {
    return unwrap(await this.manage('GET', `/projects/${projectId}/features/?page_size=999`));
  }

  async listSegments(projectId) {
    return unwrap(await this.manage('GET', `/projects/${projectId}/segments/?page_size=999`));
  }

  async createSegment(projectId, { name, description, conditions }) {
    return this.manage('POST', `/projects/${projectId}/segments/`, {
      name,
      description: description || '',
      rules: [
        {
          type: 'ALL',
          conditions: conditions.map((c) => ({ operator: c.operator, property: c.property, value: c.value })),
          rules: [],
        },
      ],
    });
  }

  /** Segment overrides of one feature in one environment: [{ segmentId, enabled, priority }]. */
  async getSegmentOverrides(env, featureId) {
    return normalizeOverrides(await this.future('GET', `/environments/${env.api_key}/features/${featureId}/`));
  }

  async setSegmentOverride(env, featureId, segmentId, { enabled, priority }) {
    const data = await this.future('PATCH', `/environments/${env.api_key}/features/${featureId}/`, {
      segment_overrides: [{ segment: { id: segmentId }, enabled, priority }],
    });
    return normalizeOverrides(data);
  }

  async deleteSegmentOverride(env, featureId, segmentId) {
    await this.future('DELETE', `/environments/${env.api_key}/features/${featureId}/segment-overrides/${segmentId}/`);
  }

  /** What would this user see? Uses the SDK API with a transient identity (nothing is stored). */
  async evaluate(envKey, identifier, traits) {
    const data = await this.request('POST', `${this.edgeUrl}/identities/`, {
      headers: { 'x-environment-key': envKey },
      body: {
        identifier,
        traits: Object.entries(traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })),
        transient: true,
      },
    });
    const out = {};
    for (const f of (data && data.flags) || []) {
      out[f.feature.name] = { enabled: !!f.enabled, value: f.feature_state_value === undefined ? null : f.feature_state_value };
    }
    return out;
  }
}

module.exports = { FlagsmithClient, FlagsmithError, normalizeOverrides };
