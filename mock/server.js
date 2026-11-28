'use strict';
/**
 * A tiny fake Flagsmith, used for tests and offline demos.
 * It mimics only the endpoints RegFlag calls, with the same shapes.
 *   node mock/server.js   ->  http://127.0.0.1:4010
 */
const http = require('http');
const { matchesConditions } = require('../regflag/src/segments');

function seed() {
  const feature = (id, name, description) => ({ id, name, description, tags: [], is_archived: false, type: 'STANDARD' });
  const features = [
    feature(101, 'personalised_ads', "Shows ads tailored to the user's activity"),
    feature(102, 'face_filter', 'Camera filter that uses face detection'),
    feature(103, 'ai_chat', 'Chatbot that talks to users'),
  ];
  const envState = () => Object.fromEntries(features.map((f) => [f.id, { enabled: true, overrides: [] }]));
  return {
    projects: [{ id: 1, name: 'RegFlag Demo' }],
    environments: [
      { id: 11, name: 'Development', api_key: 'dev-env-key', project: 1 },
      { id: 12, name: 'Production', api_key: 'prod-env-key', project: 1 },
    ],
    features,
    segments: [],
    nextSegmentId: 500,
    states: { 'dev-env-key': envState(), 'prod-env-key': envState() },
  };
}

function overridesBody(state, featureState) {
  return {
    environment_default: { enabled: featureState.enabled, value: null },
    segment_overrides: featureState.overrides.map((o) => {
      const seg = state.segments.find((s) => s.id === o.segmentId);
      return { segment: { id: o.segmentId, name: seg ? seg.name : undefined }, priority: o.priority, enabled: o.enabled, value: null };
    }),
  };
}

function evaluate(state, envKey, identifier, traits) {
  const traitMap = Object.fromEntries(traits.map((t) => [t.trait_key, t.trait_value]));
  return state.features.map((f) => {
    const fs = state.states[envKey][f.id];
    let enabled = fs.enabled;
    const sorted = [...fs.overrides].sort((a, b) => a.priority - b.priority);
    for (const o of sorted) {
      const seg = state.segments.find((s) => s.id === o.segmentId);
      const conds = seg && seg.rules[0] ? seg.rules[0].conditions : [];
      if (seg && conds.length && matchesConditions(traitMap, conds)) {
        enabled = o.enabled;
        break;
      }
    }
    return { feature: { id: f.id, name: f.name, type: 'STANDARD' }, enabled, feature_state_value: null };
  });
}

function createMockFlagsmith({ port = 0, host = '127.0.0.1' } = {}) {
  const state = seed();
  const calls = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://mock');
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(data === undefined ? '' : JSON.stringify(data));
      };
      const p = url.pathname;
      calls.push(`${req.method} ${p}`);

      // SDK API: authenticated by the environment key
      if (req.method === 'POST' && p === '/api/v1/identities/') {
        const envKey = req.headers['x-environment-key'];
        if (!state.states[envKey]) return send(401, { detail: 'Invalid environment key' });
        return send(200, { identifier: body.identifier, traits: body.traits || [], flags: evaluate(state, envKey, body.identifier, body.traits || []) });
      }

      // Management API: authenticated by an Organisation API key
      const auth = req.headers.authorization || '';
      if (!/^Api-Key\s+\S+/.test(auth)) return send(401, { detail: 'Authentication credentials were not provided.' });

      let m;
      if (req.method === 'GET' && p === '/api/v1/projects/') return send(200, state.projects);
      if (req.method === 'GET' && p === '/api/v1/environments/') {
        const results = state.environments.filter((e) => String(e.project) === url.searchParams.get('project'));
        return send(200, { count: results.length, next: null, previous: null, results });
      }
      if ((m = p.match(/^\/api\/v1\/projects\/(\d+)\/features\/$/)) && req.method === 'GET') {
        return send(200, { count: state.features.length, next: null, previous: null, results: state.features });
      }
      if ((m = p.match(/^\/api\/v1\/projects\/(\d+)\/segments\/$/))) {
        if (req.method === 'GET') return send(200, { count: state.segments.length, next: null, previous: null, results: state.segments });
        if (req.method === 'POST') {
          if (!body || !body.name || !Array.isArray(body.rules) || body.rules.length === 0) return send(400, { rules: ['This field is required.'] });
          const segment = { id: state.nextSegmentId++, name: body.name, description: body.description || '', project: Number(m[1]), rules: body.rules };
          state.segments.push(segment);
          return send(201, segment);
        }
      }
      if ((m = p.match(/^\/api\/__future__\/environments\/([^/]+)\/features\/(\d+)\/$/))) {
        const envState = state.states[m[1]];
        const featureState = envState && envState[m[2]];
        if (!featureState) return send(404, { detail: 'Not found.' });
        if (req.method === 'GET') return send(200, overridesBody(state, featureState));
        if (req.method === 'PATCH') {
          for (const o of (body && body.segment_overrides) || []) {
            const segmentId = o.segment.id;
            if (!state.segments.find((s) => s.id === segmentId)) return send(400, { detail: 'Unknown segment.' });
            const existing = featureState.overrides.find((x) => x.segmentId === segmentId);
            if (featureState.overrides.some((x) => x.segmentId !== segmentId && x.priority === o.priority)) {
              return send(400, { detail: 'Duplicate priority.' });
            }
            if (existing) {
              if (o.enabled !== undefined) existing.enabled = o.enabled;
              if (o.priority !== undefined) existing.priority = o.priority;
            } else {
              featureState.overrides.push({ segmentId, enabled: !!o.enabled, priority: o.priority === undefined ? 0 : o.priority });
            }
          }
          return send(200, overridesBody(state, featureState));
        }
      }
      if ((m = p.match(/^\/api\/__future__\/environments\/([^/]+)\/features\/(\d+)\/segment-overrides\/(\d+)\/$/)) && req.method === 'DELETE') {
        const featureState = state.states[m[1]] && state.states[m[1]][m[2]];
        if (!featureState) return send(404, { detail: 'Not found.' });
        const index = featureState.overrides.findIndex((o) => o.segmentId === Number(m[3]));
        if (index === -1) return send(404, { detail: 'No override for this segment.' });
        featureState.overrides.splice(index, 1);
        return send(200, overridesBody(state, featureState));
      }
      return send(404, { detail: `No mock route for ${req.method} ${p}` });
    });
  });

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const { port: actual } = server.address();
      const url = `http://${host}:${actual}`;
      resolve({
        url,
        apiUrl: `${url}/api/v1`,
        edgeUrl: `${url}/api/v1`,
        state,
        calls,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

module.exports = { createMockFlagsmith };

if (require.main === module) {
  createMockFlagsmith({ port: Number(process.env.PORT || 4010) }).then((mock) => {
    console.log(`Mock Flagsmith running at ${mock.url}`);
    console.log('Use it with:');
    console.log(`  REGFLAG_API_URL=${mock.apiUrl} REGFLAG_EDGE_URL=${mock.edgeUrl} FLAGSMITH_API_KEY=mock-key`);
    console.log('  Production environment key (for the demo app): prod-env-key');
  });
}
