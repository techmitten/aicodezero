import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { listProviderModels } from '../electron/server/providerModels.js';
import { USER_PROVIDER_OPTIONS } from '../electron/server/providers.js';
import { createProviderStore } from '../electron/providerStore.js';
import { handleProviderApi } from '../electron/server/providerApi.js';

const catalog = () => new Response(JSON.stringify({ data: [
  { id: 'z', name: 'Zulu' }, { id: 'a', name: 'Alpha' }, { id: 'z', name: 'Zulu' }, { id: 'bare' }, { name: 'invalid' },
] }));

// Anthropic lists models through its SDK (tested in testAnthropic.js).
for (const { id, baseUrl, local } of USER_PROVIDER_OPTIONS.filter((option) => option.id !== 'anthropic')) {
  test(`${id} discovers models without a selected model`, async () => {
    const models = await listProviderModels({ id, apiKey: local ? '' : 'test-key', baseUrl: local ? 'http://127.0.0.1:9999/v1/' : 'https://evil.invalid' }, {
      fetchImpl: async (url, options) => {
        assert.equal(url, `${local ? 'http://127.0.0.1:9999/v1' : baseUrl}/models`);
        assert.equal(options.headers.Authorization, local ? undefined : 'Bearer test-key');
        assert.equal(options.redirect, 'error');
        return catalog();
      },
    });
    assert.deepEqual(models, [{ id: 'a', label: 'Alpha' }, { id: 'bare', label: 'bare' }, { id: 'z', label: 'Zulu' }]);
  });
}

test('OpenRouter can fetch its public catalog before key entry', async () => {
  await listProviderModels({ id: 'openrouter' }, { fetchImpl: async (_url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    return catalog();
  } });
});

test('OpenRouter image and audio generators are left out of the model list', async () => {
  const arch = (output_modalities) => ({ architecture: { output_modalities } });
  const models = await listProviderModels({ id: 'openrouter' }, { fetchImpl: async () => Response.json({ data: [
    { id: 'chat', name: 'Chat', ...arch(['text']) },
    { id: 'painter', name: 'Painter', ...arch(['image', 'text']) },
    { id: 'singer', name: 'Singer', ...arch(['text', 'audio']) },
    { id: 'plain', name: 'Plain' },
  ] }) });
  assert.deepEqual(models.map((m) => m.id), ['chat', 'plain']);
});

test('discovery validates credentials before fetching', async () => {
  const fetchImpl = () => { assert.fail('Invalid settings must not reach fetch'); };
  for (const input of [
    { id: 'unknown' }, { id: 'openai' }, { id: 'gemini', apiKey: 'bad key' }, { id: 'ollama' }, { id: 'lmstudio' },
  ]) await assert.rejects(listProviderModels(input, { fetchImpl }));
});

test('discovery reports auth, network, HTTP and malformed-response errors without provider bodies', async () => {
  for (const [fetchImpl, message] of [
    [async () => new Response('private upstream detail', { status: 401 }), /rejected the API key/],
    [async () => new Response('private upstream detail', { status: 429 }), /HTTP 429/],
    [async () => { throw new Error('private upstream detail'); }, /Could not reach/],
    [async () => new Response('not json'), /invalid model list/],
    [async () => new Response('{}'), /invalid model list/],
  ]) await assert.rejects(listProviderModels({ id: 'deepseek', apiKey: 'secret' }, { fetchImpl }), message);
  assert.deepEqual(await listProviderModels({ id: 'openrouter' }, { fetchImpl: async () => new Response('{"data":[]}') }), []);
});

test('desktop discovery reuses only the matching saved key and accepts draft replacement keys', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'aicodezero-models-'));
  try {
    const store = createProviderStore({ file: join(dir, 'provider.json'), crypto: {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptString: (value) => value.toString(),
    } });
    await store.set({ enabled: true, id: 'openai', model: 'gpt-4.1', apiKey: 'saved-key' });
    let expected = 'saved-key';
    t.mock.method(globalThis, 'fetch', async (_url, options) => {
      assert.equal(options.headers.Authorization, `Bearer ${expected}`);
      return catalog();
    });
    assert.ok((await store.listModels({ id: 'openai', apiKey: '' })).length);
    expected = 'replacement';
    await store.listModels({ id: 'openai', apiKey: 'replacement' });
    await assert.rejects(store.listModels({ id: 'gemini' }), /key is empty/);
    assert.equal(store.describe().apiKey, undefined);
    assert.equal(store.keyFor('openai'), 'saved-key');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('browser discovery reuses the matching saved key the browser sent', async (t) => {
  let state = { id: '', key: '' };
  const keys = {
    keyFor: (id) => (id && id === state.id ? state.key : ''),
    describe: () => ({ id: state.id, hasKey: Boolean(state.key) }),
    async save(id, key) { state = { id, key }; },
    async clear() { state = { id: '', key: '' }; },
  };
  await keys.save('gemini', 'saved-key');
  const list = (body) => handleProviderApi(new Request('http://localhost:3000/api/provider/models', {
    method: 'POST',
    headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), {}, keys);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(String(url), /generativelanguage/);
    assert.equal(options.headers.Authorization, 'Bearer saved-key');
    return catalog();
  });
  const gemini = await list({ id: 'gemini' });
  assert.equal(gemini.status, 200);
  assert.ok((await gemini.json()).length);
  const openai = await list({ id: 'openai' });
  assert.equal(openai.status, 400);
  assert.match((await openai.json()).error, /key is empty/);
});

test('OpenRouter hides uncensored models, matched on id and name only', async () => {
  const models = await listProviderModels({ id: 'openrouter' }, { fetchImpl: async () => Response.json({ data: [
    { id: 'cognitivecomputations/dolphin-mistral-24b-venice-edition', name: 'Venice: Uncensored' },
    { id: 'someone/llama-3-abliterated', name: 'Llama 3' },
    { id: 'someone/plain', name: 'Totally Uncensored Chat' },
    { id: 'ok/model', name: 'Fine', description: 'Better than uncensored Venice models' },
  ] }) });
  assert.deepEqual(models, [{ id: 'ok/model', label: 'Fine' }]);
});

test('local providers list models without a key only when allowLocal is enabled', async () => {
  for (const [id, baseUrl] of [['lmstudio', 'http://192.168.1.20:1234/v1'], ['ollama', 'http://ollama:11434/v1']]) {
    const models = await listProviderModels({ id, baseUrl }, {
      allowLocal: true,
      fetchImpl: async (url, options) => {
        assert.equal(url, `${baseUrl}/models`);
        assert.equal(options.headers.Authorization, undefined);
        return catalog();
      },
    });
    assert.deepEqual(models.map((m) => m.id), ['a', 'bare', 'z']);
  }

  // Docker host rewriting via baseUrlFor
  await listProviderModels({ id: 'ollama', baseUrl: 'http://localhost:11434/v1' }, {
    allowLocal: true,
    baseUrlFor: () => 'http://host.docker.internal:11434/v1',
    fetchImpl: async (url) => {
      assert.equal(url, 'http://host.docker.internal:11434/v1/models');
      return catalog();
    },
  });
});
