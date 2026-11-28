// AI Images (Settings → Extensions): the key and generate endpoints
// (electron/server/imageGenApi.js) against stubbed Gemini, OpenAI and
// OpenRouter. No network. Run: node testing/testImageGenApi.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleImageGenApi } from '../electron/server/imageGenApi.js';

const ORIGIN = 'http://localhost:5175';
const KEYS = {
  gemini: 'AIzaSyA0b1c2d3e4f5g6h7i8j9k0l1m2n3o4p5q',
  openai: 'sk-proj-0a1b2c3d4e5f6a7b8c9d0e1f2a3b',
  openrouter: 'sk-or-v1-0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d',
};
const PNG = Buffer.from('fake image bytes').toString('base64');

const memoryStore = () => {
  let state = { defaultProvider: '', keys: {} };
  return {
    async describe() {
      return {
        keys: Object.fromEntries(['gemini', 'openai', 'openrouter'].map((id) => [id, state.keys[id] ? state.keys[id].slice(-4) : ''])),
        defaultProvider: state.defaultProvider,
        protection: 'memory',
      };
    },
    keyFor: async (id) => state.keys[id] || '',
    save: async (id, key) => { state = { ...state, keys: { ...state.keys, [id]: key } }; },
    clear: async (id) => {
      const keys = { ...state.keys };
      delete keys[id];
      state = { defaultProvider: state.defaultProvider === id ? '' : state.defaultProvider, keys };
    },
    setDefault: async (id) => { state = { ...state, defaultProvider: id }; },
  };
};

const request = (path, { method = 'GET', body, origin = ORIGIN } = {}) => new Request(`${ORIGIN}${path}`, {
  method,
  headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(origin ? { origin } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

const call = async (path, options, store, fetch) => {
  const response = await handleImageGenApi(request(path, options), {}, store, { fetch });
  return { status: response.status, body: await response.json() };
};

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// A stub of all three providers. Records each call. `missing` lists models
// that answer 404; `override(url, init)` may return a Response first.
const stubProviders = ({ missing = [], override } = {}) => {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const headers = new Headers(init.headers);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method: init.method || 'GET', headers, body });
    const early = override?.(String(url), { ...init, headers, body });
    if (early) return early;
    const u = new URL(url);
    if (u.host === 'generativelanguage.googleapis.com') {
      if (headers.get('x-goog-api-key') !== KEYS.gemini) return jsonResponse({ error: { message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 400);
      if (u.pathname === '/v1beta/models') return jsonResponse({ models: [] });
      const model = decodeURIComponent(u.pathname.split('/models/')[1]).replace(/:generateContent$/, '');
      if (missing.includes(model)) return jsonResponse({ error: { message: `models/${model} is not found` } }, 404);
      return jsonResponse({ candidates: [{ content: { parts: [{ text: 'Here you go' }, { inlineData: { mimeType: 'image/png', data: PNG } }] } }] });
    }
    if (u.host === 'api.openai.com') {
      if (headers.get('authorization') !== `Bearer ${KEYS.openai}`) return jsonResponse({ error: { message: 'Incorrect API key provided' } }, 401);
      if (u.pathname === '/v1/models') return jsonResponse({ data: [] });
      if (missing.includes(body.model)) return jsonResponse({ error: { message: `The model ${body.model} does not exist`, code: 'model_not_found' } }, 404);
      return jsonResponse({ data: [{ b64_json: PNG }] });
    }
    if (u.host === 'openrouter.ai') {
      if (headers.get('authorization') !== `Bearer ${KEYS.openrouter}`) return jsonResponse({ error: { message: 'No auth credentials found' } }, 401);
      if (u.pathname === '/api/v1/key') return jsonResponse({ data: { label: 'x' } });
      if (missing.includes(body.model)) return jsonResponse({ error: { message: `${body.model} is not a valid model ID` } }, 400);
      return jsonResponse({ choices: [{ message: { content: '', images: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } }] } }] });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetch, calls };
};

const saveAll = async (store, fetch) => {
  for (const [provider, key] of Object.entries(KEYS)) {
    const { status } = await call('/api/images/ai/key', { method: 'POST', body: { provider, key } }, store, fetch);
    assert.equal(status, 200);
  }
};

test('status starts empty and only shows hints', async () => {
  const store = memoryStore();
  const { fetch } = stubProviders();
  assert.deepEqual((await call('/api/images/ai', {}, store, fetch)).body, {
    keys: { gemini: '', openai: '', openrouter: '' }, defaultProvider: '', protection: 'memory',
  });
  await saveAll(store, fetch);
  const { body } = await call('/api/images/ai', {}, store, fetch);
  assert.deepEqual(body.keys, { gemini: KEYS.gemini.slice(-4), openai: KEYS.openai.slice(-4), openrouter: KEYS.openrouter.slice(-4) });
  assert.equal(body.defaultProvider, 'gemini', 'the first key saved becomes the default');
  assert.ok(!JSON.stringify(body).includes(KEYS.openai), 'never the key itself');
});

test('a key is checked with the provider before it is saved', async () => {
  const store = memoryStore();
  const { fetch, calls } = stubProviders();
  const bad = await call('/api/images/ai/key', { method: 'POST', body: { provider: 'openai', key: 'sk-wrongwrongwrongwrongwrong' } }, store, fetch);
  assert.equal(bad.status, 401);
  assert.match(bad.body.error, /OpenAI didn’t accept that key/);
  assert.equal(await store.keyFor('openai'), '');
  const badGemini = await call('/api/images/ai/key', { method: 'POST', body: { provider: 'gemini', key: 'AIzaSyWRONGWRONGWRONGWRONGWRONGWRONGWRO' } }, store, fetch);
  assert.equal(badGemini.status, 401, 'Gemini’s 400 API_KEY_INVALID counts as a bad key');
  const malformed = await call('/api/images/ai/key', { method: 'POST', body: { provider: 'openrouter', key: 'sk-not-openrouter-key-123456789' } }, store, fetch);
  assert.equal(malformed.status, 400);
  assert.match(malformed.body.error, /sk-or-/);
  const unknown = await call('/api/images/ai/key', { method: 'POST', body: { provider: 'dalle', key: 'x' } }, store, fetch);
  assert.equal(unknown.status, 400);
  assert.equal(calls.length, 2, 'malformed keys and unknown providers never reach a provider');
});

test('remove a key and set the default', async () => {
  const store = memoryStore();
  const { fetch } = stubProviders();
  await saveAll(store, fetch);
  let { body } = await call('/api/images/ai/default', { method: 'POST', body: { provider: 'openrouter' } }, store, fetch);
  assert.equal(body.defaultProvider, 'openrouter');
  ({ body } = await call('/api/images/ai/key?provider=openrouter', { method: 'DELETE' }, store, fetch));
  assert.equal(body.keys.openrouter, '');
  assert.equal(body.defaultProvider, 'gemini', 'falls back to a provider that still has a key');
  const noKey = await call('/api/images/ai/default', { method: 'POST', body: { provider: 'openrouter' } }, store, fetch);
  assert.equal(noKey.status, 400);
});

test('Gemini: generateContent with the aspect ratio, image read from inlineData', async () => {
  const store = memoryStore();
  const { fetch, calls } = stubProviders();
  await saveAll(store, fetch);
  const { status, body } = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'gemini', prompt: ' a red fox ', aspect: '16:9' } }, store, fetch);
  assert.equal(status, 200);
  assert.deepEqual(body.image, { base64: PNG, mimeType: 'image/png', provider: 'gemini', model: 'gemini-3.1-flash-image' });
  const sent = calls.at(-1);
  assert.equal(sent.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent');
  assert.equal(sent.headers.get('x-goog-api-key'), KEYS.gemini);
  assert.equal(sent.body.contents[0].parts[0].text, 'a red fox');
  assert.equal(sent.body.generationConfig.imageConfig.aspectRatio, '16:9');
});

test('OpenAI: images/generations with a size for the aspect, b64_json', async () => {
  const store = memoryStore();
  const { fetch, calls } = stubProviders();
  await saveAll(store, fetch);
  const { status, body } = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openai', prompt: 'a red fox', aspect: '9:16' } }, store, fetch);
  assert.equal(status, 200);
  assert.equal(body.image.mimeType, 'image/webp');
  assert.equal(body.image.base64, PNG);
  const sent = calls.at(-1);
  assert.equal(sent.url, 'https://api.openai.com/v1/images/generations');
  assert.equal(sent.headers.get('authorization'), `Bearer ${KEYS.openai}`);
  assert.deepEqual({ model: sent.body.model, size: sent.body.size, n: sent.body.n }, { model: 'gpt-image-2', size: '1024x1536', n: 1 });
});

test('OpenRouter: chat completions with image modality, data URL read back', async () => {
  const store = memoryStore();
  const { fetch, calls } = stubProviders();
  await saveAll(store, fetch);
  const { status, body } = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openrouter', prompt: 'a red fox', aspect: '4:3' } }, store, fetch);
  assert.equal(status, 200);
  assert.deepEqual({ base64: body.image.base64, mimeType: body.image.mimeType }, { base64: PNG, mimeType: 'image/png' });
  const sent = calls.at(-1);
  assert.equal(sent.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.deepEqual(sent.body.modalities, ['image', 'text']);
  assert.equal(sent.body.image_config.aspect_ratio, '4:3');
});

test('the default provider is used when none is named; a missing model falls back to the next', async () => {
  const store = memoryStore();
  const { fetch, calls } = stubProviders({ missing: ['gemini-3.1-flash-image', 'gpt-image-2', 'google/gemini-3.1-flash-image'] });
  await saveAll(store, fetch);
  let { status, body } = await call('/api/images/ai/generate', { method: 'POST', body: { prompt: 'fox' } }, store, fetch);
  assert.equal(status, 200);
  assert.equal(body.image.provider, 'gemini');
  assert.equal(body.image.model, 'gemini-3.1-flash-image-preview');
  assert.ok(calls.at(-1).body.generationConfig.imageConfig.aspectRatio === '1:1', 'an unknown or missing aspect is square');
  ({ status, body } = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openai', prompt: 'fox' } }, store, fetch));
  assert.equal(body.image.model, 'gpt-image-1.5');
  ({ status, body } = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openrouter', prompt: 'fox' } }, store, fetch));
  assert.equal(status, 200);
  assert.equal(body.image.model, 'google/gemini-2.5-flash-image');
});

test('errors: no key, empty prompt, refusal, rejected key, unverified OpenAI org', async () => {
  const store = memoryStore();
  let stub = stubProviders();
  const noKey = await call('/api/images/ai/generate', { method: 'POST', body: { prompt: 'fox' } }, store, stub.fetch);
  assert.equal(noKey.status, 401);
  assert.equal(noKey.body.needsKey, true);
  await saveAll(store, stub.fetch);
  const empty = await call('/api/images/ai/generate', { method: 'POST', body: { prompt: '   ' } }, store, stub.fetch);
  assert.equal(empty.status, 400);

  stub = stubProviders({ override: (url) => (url.includes(':generateContent') ? jsonResponse({ candidates: [{ content: { parts: [{ text: 'I can’t make that.' }] }, finishReason: 'STOP' }] }) : null) });
  const refused = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'gemini', prompt: 'x' } }, store, stub.fetch);
  assert.equal(refused.status, 422);
  assert.match(refused.body.error, /I can’t make that/);

  stub = stubProviders({ override: (url) => (url.includes('/images/generations') ? jsonResponse({ error: { message: 'Incorrect API key' } }, 401) : null) });
  const rejected = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openai', prompt: 'x' } }, store, stub.fetch);
  assert.equal(rejected.status, 401);
  assert.equal(rejected.body.badKey, true);
  assert.match(rejected.body.error, /Settings → Extensions → AI Images/);

  stub = stubProviders({ override: (url) => (url.includes('/images/generations') ? jsonResponse({ error: { message: 'Your organization must be verified to use the model gpt-image-2.' } }, 403) : null) });
  const unverified = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openai', prompt: 'x' } }, store, stub.fetch);
  assert.equal(unverified.status, 403);
  assert.match(unverified.body.error, /verified organizations/);

  stub = stubProviders({ override: (url) => (url.includes('/images/generations') ? jsonResponse({ data: [{ b64_json: PNG }], output_format: 'gif' }) : null) });
  const oddType = await call('/api/images/ai/generate', { method: 'POST', body: { provider: 'openai', prompt: 'x' } }, store, stub.fetch);
  assert.equal(oddType.status, 502, 'only PNG, JPEG and WebP are passed on');
});

test('other sites can’t use the saved keys', async () => {
  const store = memoryStore();
  const { fetch, calls } = stubProviders();
  await saveAll(store, fetch);
  const before = calls.length;
  const { status } = await call('/api/images/ai/generate', { method: 'POST', body: { prompt: 'fox' }, origin: 'https://evil.example' }, store, fetch);
  assert.equal(status, 403);
  assert.equal((await call('/api/images/ai', { origin: 'https://evil.example' }, store, fetch)).status, 403);
  assert.equal(calls.length, before);
});
