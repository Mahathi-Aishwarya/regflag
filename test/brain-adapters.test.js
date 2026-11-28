'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { proposePlan } = require('../regflag/src/brain');

const FEATURES = [{ id: 1, name: 'personalised_ads', description: 'Shows ads' }];
const BASE = { rule: 'No ads for minors in X.', features: FEATURES, traitKeys: ['country', 'age_group'] };
const PLAN = { rule_summary: 'ok', affected_flags: [] };

function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => reply };
  };
  fn.calls = calls;
  return fn;
}

test('gemini: key goes in a header, the model is in the URL, JSON mode is requested', async () => {
  const fetchImpl = fakeFetch({ candidates: [{ content: { parts: [{ text: JSON.stringify(PLAN) }] } }] });
  const out = await proposePlan({
    ...BASE,
    env: { REGFLAG_AI_PROVIDER: 'gemini', REGFLAG_AI_API_KEY: 'gem-secret-key', REGFLAG_AI_MODEL: 'some-model' },
    fetchImpl,
  });
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/models/some-model:generateContent');
  assert.ok(!call.url.includes('gem-secret-key'));
  assert.equal(call.init.headers['x-goog-api-key'], 'gem-secret-key');
  assert.equal(call.body.generationConfig.responseMimeType, 'application/json');
  assert.match(call.body.systemInstruction.parts[0].text, /UNTRUSTED DATA/);
  assert.match(call.body.contents[0].parts[0].text, /No ads for minors in X\./);
  assert.deepEqual(out.raw, PLAN);
  assert.equal(out.provider, 'gemini:some-model');
});

test('openai-compatible: bearer key, custom base URL, JSON mode, system and user messages', async () => {
  const fetchImpl = fakeFetch({ choices: [{ message: { content: JSON.stringify(PLAN) } }] });
  const out = await proposePlan({
    ...BASE,
    env: {
      REGFLAG_AI_PROVIDER: 'openai',
      REGFLAG_AI_API_KEY: 'oa-secret',
      REGFLAG_AI_MODEL: 'm1',
      REGFLAG_AI_BASE_URL: 'https://llm.example.test/v1/',
    },
    fetchImpl,
  });
  const call = fetchImpl.calls[0];
  assert.equal(call.url, 'https://llm.example.test/v1/chat/completions');
  assert.equal(call.init.headers.authorization, 'Bearer oa-secret');
  assert.deepEqual(call.body.response_format, { type: 'json_object' });
  assert.deepEqual(call.body.messages.map((m) => m.role), ['system', 'user']);
  assert.equal(call.body.temperature, 0);
  assert.deepEqual(out.raw, PLAN);
});

test('an API error is reported with the status and message, never the key', async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid key' } }) });
  await assert.rejects(
    proposePlan({ ...BASE, env: { REGFLAG_AI_PROVIDER: 'openai', REGFLAG_AI_API_KEY: 'oa-secret', REGFLAG_AI_MODEL: 'm1' }, fetchImpl }),
    (err) => {
      assert.match(err.message, /401: invalid key/);
      assert.ok(!err.message.includes('oa-secret'));
      return true;
    },
  );
});

test('an unknown provider is refused', async () => {
  await assert.rejects(
    proposePlan({ ...BASE, env: { REGFLAG_AI_PROVIDER: 'wat', REGFLAG_AI_API_KEY: 'k', REGFLAG_AI_MODEL: 'm' }, fetchImpl: fakeFetch({}) }),
    /Unknown REGFLAG_AI_PROVIDER/,
  );
});
