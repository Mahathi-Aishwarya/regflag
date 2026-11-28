'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { FlagsmithClient, FlagsmithError, normalizeOverrides } = require('../regflag/src/flagsmith');

/** A fake fetch that records calls and answers with whatever the handler returns. */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return { ok: r.status < 400, status: r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
  };
  fn.calls = calls;
  return fn;
}

const make = (handler, apiKey = 'org-key-123456') =>
  new FlagsmithClient({
    apiUrl: 'https://flagsmith.test/api/v1/',
    edgeUrl: 'https://edge.test/api/v1/',
    apiKey,
    fetchImpl: fakeFetch(handler),
  });

test('management calls send the organisation key; evaluation uses the environment key instead', async () => {
  const client = make((url) => (url.includes('/identities/') ? { status: 200, body: { flags: [] } } : { status: 200, body: [] }));
  await client.listProjects();
  await client.evaluate('env-key-abc', 'user-1', { country: 'X', age_group: 'minor' });

  const [manage, evaluate] = client.fetch.calls;
  assert.equal(manage.url, 'https://flagsmith.test/api/v1/projects/');
  assert.equal(manage.init.headers.authorization, 'Api-Key org-key-123456');

  assert.equal(evaluate.url, 'https://edge.test/api/v1/identities/');
  assert.equal(evaluate.init.headers['x-environment-key'], 'env-key-abc');
  assert.equal(evaluate.init.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(evaluate.init.body), {
    identifier: 'user-1',
    traits: [{ trait_key: 'country', trait_value: 'X' }, { trait_key: 'age_group', trait_value: 'minor' }],
    transient: true,
  });
});

test('errors never contain the API key, even if the server echoes it', async () => {
  const client = make(() => ({ status: 400, body: { detail: 'bad request from Api-Key org-key-123456' } }));
  await assert.rejects(client.listProjects(), (err) => {
    assert.ok(err instanceof FlagsmithError);
    assert.equal(err.status, 400);
    assert.ok(!err.message.includes('org-key-123456'), err.message);
    assert.match(err.message, /\*\*\*/);
    return true;
  });
});

test('an environment that needs change requests gives a clear message', async () => {
  const client = make(() => ({ status: 409, body: { code: 'change_requests_enabled' } }));
  await assert.rejects(client.setSegmentOverride({ api_key: 'e' }, 1, 2, { enabled: false, priority: 0 }), (err) => {
    assert.equal(err.status, 409);
    assert.match(err.message, /requires change requests/);
    return true;
  });
});

test('segment overrides use the __future__ routes with the documented body', async () => {
  const client = make(() => ({ status: 200, body: { segment_overrides: [] } }));
  await client.setSegmentOverride({ api_key: 'ENV' }, 101, 500, { enabled: false, priority: 0 });
  await client.deleteSegmentOverride({ api_key: 'ENV' }, 101, 500);
  const [patch, del] = client.fetch.calls;
  assert.equal(patch.init.method, 'PATCH');
  assert.equal(patch.url, 'https://flagsmith.test/api/__future__/environments/ENV/features/101/');
  assert.deepEqual(JSON.parse(patch.init.body), { segment_overrides: [{ segment: { id: 500 }, enabled: false, priority: 0 }] });
  assert.equal(del.init.method, 'DELETE');
  assert.equal(del.url, 'https://flagsmith.test/api/__future__/environments/ENV/features/101/segment-overrides/500/');
});

test('overrides are normalised from either response shape', () => {
  const out = normalizeOverrides({
    segment_overrides: [
      { segment: { id: '9' }, enabled: 1, priority: '3' },
      { segment: 4, enabled: false },
    ],
  });
  assert.deepEqual(out, [
    { segmentId: 4, enabled: false, priority: 0 },
    { segmentId: 9, enabled: true, priority: 3 },
  ]);
  assert.deepEqual(normalizeOverrides(null), []);
});

test('a segment is created with one ALL rule holding every condition', async () => {
  const client = make(() => ({ status: 201, body: { id: 7 } }));
  await client.createSegment(1, {
    name: 'regflag: test',
    description: 'd',
    conditions: [{ property: 'country', operator: 'EQUAL', value: 'X', extra: 'ignored' }],
  });
  const body = JSON.parse(client.fetch.calls[0].init.body);
  assert.deepEqual(body, {
    name: 'regflag: test',
    description: 'd',
    rules: [{ type: 'ALL', conditions: [{ operator: 'EQUAL', property: 'country', value: 'X' }], rules: [] }],
  });
});
