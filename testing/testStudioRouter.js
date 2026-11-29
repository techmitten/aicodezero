// Run: node --test testing/testStudioRouter.js
// Tests the smart studio picker's parsing, descriptions, and AI routing call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { parseStudioChoice, describeStudioChoice, STUDIO_ROUTER_SYSTEM_PROMPT } from '../src/lib/prompts.js';

const storageMap = new Map();
const mockStorage = {
  get length() { return storageMap.size; },
  getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
  setItem: (key, value) => { storageMap.set(key, String(value)); },
  removeItem: (key) => { storageMap.delete(key); },
};

globalThis.window = { localStorage: mockStorage };
globalThis.localStorage = mockStorage;

test('parseStudioChoice extracts app, website, or game from model replies', () => {
  const cases = {
    app: 'app',
    App: 'app',
    'website.': 'website',
    '**game**': 'game',
    '  website\n': 'website',
    '': null,
    codebase: null,
    other: null,
  };
  for (const [reply, want] of Object.entries(cases)) {
    assert.equal(parseStudioChoice(reply), want, `parse ${JSON.stringify(reply)}`);
  }
  assert.equal(parseStudioChoice(undefined), null);
});

test('describeStudioChoice explains each studio and failure fallback', () => {
  assert.match(describeStudioChoice('app'), /^Studio: App Studio/);
  assert.match(describeStudioChoice('website'), /^Studio: Website Studio/);
  assert.match(describeStudioChoice('game'), /^Studio: Game Studio/);
  assert.match(describeStudioChoice('app', { failed: true }), /unavailable/);
});

test('routeStudioMode calls AI with the studio router prompt and falls back cleanly', async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom' });
  const savedFetch = globalThis.fetch;
  try {
    const { routeStudioMode } = await server.ssrLoadModule('/src/lib/llm.js');
    mockStorage.setItem('orion-provider', JSON.stringify({
      id: 'openai',
      model: 'gpt-4o',
      apiKey: 'sk-test',
    }));

    let capturedBody = null;
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return Response.json({ choices: [{ message: { content: 'website' } }] });
    };
    const picked = await routeStudioMode({ requestText: 'A landing page for my bakery' });
    assert.equal(picked.studio, 'website');
    assert.match(picked.note, /Website Studio/);
    assert.equal(capturedBody.messages[0].content, STUDIO_ROUTER_SYSTEM_PROMPT);
    assert.match(capturedBody.messages[1].content, /bakery/);

    globalThis.fetch = async () => Response.json({ choices: [{ message: { content: 'unknown' } }] });
    const unusable = await routeStudioMode({ requestText: 'Something ambiguous' });
    assert.equal(unusable.studio, 'app');
    assert.match(unusable.note, /App Studio/);

    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400 });
    const failed = await routeStudioMode({ requestText: 'Something ambiguous' });
    assert.equal(failed.studio, 'app');
    assert.equal(failed.failed, true);
    assert.match(failed.note, /unavailable/);
  } finally {
    globalThis.fetch = savedFetch;
    await server.close();
  }
});
