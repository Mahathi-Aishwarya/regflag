'use strict';
/**
 * SocialApp demo: a pretend app whose features are switched by Flagsmith flags.
 * It reads flags for three made-up personas from the SDK API, so you can watch
 * a RegFlag change land in Production.
 *
 *   FLAGSMITH_ENV_KEY=<Production environment key> node demo-app/server.js
 *   (offline: REGFLAG_EDGE_URL=http://127.0.0.1:4010/api/v1 FLAGSMITH_ENV_KEY=prod-env-key)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PERSONAS = {
  'minor-x': { label: 'Minor in X', identifier: 'demo-minor-x', traits: { country: 'X', age_group: 'minor' } },
  'adult-x': { label: 'Adult in X', identifier: 'demo-adult-x', traits: { country: 'X', age_group: 'adult' } },
  'minor-y': { label: 'Minor in Y', identifier: 'demo-minor-y', traits: { country: 'Y', age_group: 'minor' } },
};

const PORT = Number(process.env.PORT || 3000);
const EDGE_URL = (process.env.REGFLAG_EDGE_URL || 'https://edge.api.flagsmith.com/api/v1').replace(/\/+$/, '');
const ENV_KEY = process.env.FLAGSMITH_ENV_KEY || '';

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

async function flagsFor(personaId) {
  const persona = PERSONAS[personaId];
  if (!persona) return null;
  if (!ENV_KEY) throw new Error('FLAGSMITH_ENV_KEY is not set. Use the Production environment key.');
  const res = await fetch(`${EDGE_URL}/identities/`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-environment-key': ENV_KEY },
    body: JSON.stringify({
      identifier: persona.identifier,
      traits: Object.entries(persona.traits).map(([trait_key, trait_value]) => ({ trait_key, trait_value })),
      transient: true,
    }),
  });
  if (!res.ok) throw new Error(`Flagsmith answered with status ${res.status}`);
  const data = await res.json();
  const flags = {};
  for (const f of data.flags || []) flags[f.feature.name] = { enabled: !!f.enabled };
  return flags;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  if (req.method === 'GET' && STATIC[url.pathname]) {
    const [file, type] = STATIC[url.pathname];
    res.writeHead(200, { 'content-type': type });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', file)));
  }
  if (req.method === 'GET' && url.pathname === '/api/personas') {
    return json(200, Object.entries(PERSONAS).map(([id, p]) => ({ id, label: p.label, traits: p.traits })));
  }
  if (req.method === 'GET' && url.pathname === '/api/flags') {
    const id = url.searchParams.get('persona');
    try {
      const flags = await flagsFor(id);
      if (!flags) return json(404, { error: 'Unknown persona' });
      return json(200, { persona: { id, label: PERSONAS[id].label, traits: PERSONAS[id].traits }, flags });
    } catch (e) {
      return json(502, { error: e.message });
    }
  }
  return json(404, { error: 'Not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`SocialApp demo on http://127.0.0.1:${PORT} (flags from ${EDGE_URL})`);
});
