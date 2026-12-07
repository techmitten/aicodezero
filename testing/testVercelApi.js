// Vercel publishing API handler (electron/server/vercelApi.js).
// Run: node --test testing/testVercelApi.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleVercelApi } from '../electron/server/vercelApi.js';

function memoryStore() {
  let state = { id: '', key: '' };
  return {
    describe: () => ({ id: state.id, hasKey: Boolean(state.key) }),
    keyFor: (id) => (id && id === state.id ? state.key : ''),
    async save(id, key) { state = { id, key }; },
    async clear() { state = { id: '', key: '' }; },
  };
}

const req = (path, { method = 'GET', body, origin = 'http://127.0.0.1:5175' } = {}) => new Request(
  `http://127.0.0.1:5175${path}`,
  {
    method,
    headers: {
      origin,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  },
);

test('GET /api/vercel reports signed-out state', async () => {
  const store = memoryStore();
  const res1 = await handleVercelApi(req('/api/vercel'), {}, store);
  assert.equal(res1.status, 200);
  assert.deepEqual(await res1.json(), {
    signedIn: false,
    username: '',
    email: '',
  });
});

test('POST /api/vercel/token validates token against /v2/user and saves it', async () => {
  const store = memoryStore();
  const mockFetch = async (url, init) => {
    assert.equal(url, 'https://api.vercel.com/v2/user');
    assert.equal(init.headers.authorization, 'Bearer vercel_test_token_123');
    return new Response(JSON.stringify({ user: { username: 'alex', email: 'alex@example.com' } }), { status: 200 });
  };

  const res = await handleVercelApi(
    req('/api/vercel/token', { method: 'POST', body: { token: 'vercel_test_token_123' } }),
    {},
    store,
    { fetch: mockFetch },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { signedIn: true, username: 'alex', email: 'alex@example.com' });

  const statusRes = await handleVercelApi(req('/api/vercel'), {}, store);
  assert.deepEqual(await statusRes.json(), {
    signedIn: true,
    username: 'alex',
    email: 'alex@example.com',
  });

  const signOutRes = await handleVercelApi(req('/api/vercel', { method: 'DELETE' }), {}, store);
  assert.equal(signOutRes.status, 200);
  assert.equal(store.describe().hasKey, false);
});

test('POST /api/vercel/publish, /status, and /unpublish call Vercel REST endpoints', async () => {
  const store = memoryStore();
  await store.save('alex|alex@example.com', 'tok_live_123456');

  const seenCalls = [];
  const mockFetch = async (url, init) => {
    seenCalls.push({ url, method: init?.method || 'GET', body: init?.body });
    if (url.startsWith('https://api.vercel.com/v13/deployments?')) {
      const payload = JSON.parse(init.body);
      assert.equal(payload.name, 'my-agent-app');
      assert.equal(payload.target, 'production');
      assert.equal(payload.files.length, 1);
      assert.equal(payload.files[0].encoding, 'base64');
      return new Response(JSON.stringify({
        id: 'dpl_abc123456789',
        name: 'my-agent-app',
        url: 'my-agent-app-xyz.vercel.app',
        alias: ['my-agent-app.vercel.app'],
        readyState: 'BUILDING',
        inspectorUrl: 'https://vercel.com/alex/my-agent-app/dpl_abc123456789',
      }), { status: 200 });
    }
    if (url === 'https://api.vercel.com/v13/deployments/dpl_abc123456789') {
      return new Response(JSON.stringify({
        id: 'dpl_abc123456789',
        readyState: 'READY',
        alias: ['my-agent-app.vercel.app'],
        inspectorUrl: 'https://vercel.com/alex/my-agent-app/dpl_abc123456789',
      }), { status: 200 });
    }
    if (url === 'https://api.vercel.com/v9/projects/my-agent-app' && init.method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    throw new Error(`Unexpected call: ${url}`);
  };

  const pubRes = await handleVercelApi(
    req('/api/vercel/publish', {
      method: 'POST',
      body: {
        name: 'my-agent-app',
        files: [{ file: 'index.html', data: btoa('<h1>Hello</h1>') }],
        projectSettings: { framework: null },
      },
    }),
    {},
    store,
    { fetch: mockFetch },
  );
  assert.equal(pubRes.status, 200);
  const pubData = await pubRes.json();
  assert.equal(pubData.id, 'dpl_abc123456789');
  assert.equal(pubData.url, 'https://my-agent-app.vercel.app');
  assert.equal(pubData.readyState, 'BUILDING');

  const pollRes = await handleVercelApi(
    req('/api/vercel/status', { method: 'POST', body: { id: 'dpl_abc123456789' } }),
    {},
    store,
    { fetch: mockFetch },
  );
  assert.equal(pollRes.status, 200);
  const pollData = await pollRes.json();
  assert.equal(pollData.readyState, 'READY');
  assert.equal(pollData.url, 'https://my-agent-app.vercel.app');

  const delRes = await handleVercelApi(
    req('/api/vercel/unpublish', { method: 'POST', body: { name: 'my-agent-app' } }),
    {},
    store,
    { fetch: mockFetch },
  );
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { removed: true });
  assert.equal(seenCalls.length, 3);
});

test('handleVercelApi rejects foreign origins and path traversal', async () => {
  const store = memoryStore();
  await store.save('alex', 'tok_live_123456');

  const cross = await handleVercelApi(
    req('/api/vercel', { origin: 'https://evil.example' }),
    {},
    store,
  );
  assert.equal(cross.status, 403);

  const traversal = await handleVercelApi(
    req('/api/vercel/publish', {
      method: 'POST',
      body: {
        name: 'my-agent-app',
        files: [{ file: '../secret.txt', data: btoa('nope') }],
      },
    }),
    {},
    store,
  );
  assert.equal(traversal.status, 400);
});
