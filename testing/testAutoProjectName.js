// Run: node --test testing/testAutoProjectName.js
// Tests AI project auto-naming: reply parsing, collision avoidance, and fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { parseProjectName, makeUniqueProjectName, PROJECT_NAME_SYSTEM_PROMPT, CHAT_NAME_SYSTEM_PROMPT } from '../src/lib/prompts.js';

const storageMap = new Map();
const mockStorage = {
  get length() { return storageMap.size; },
  getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
  setItem: (key, value) => { storageMap.set(key, String(value)); },
  removeItem: (key) => { storageMap.delete(key); },
};

globalThis.window = { localStorage: mockStorage };
globalThis.localStorage = mockStorage;

test('parseProjectName cleans quotes, markdown, and trailing punctuation', () => {
  assert.equal(parseProjectName('"Sunrise Bakery."'), 'Sunrise Bakery');
  assert.equal(parseProjectName('**Nebula Blaster!**\nMore text'), 'Nebula Blaster');
  assert.equal(parseProjectName('  Habit   Pulse  '), 'Habit Pulse');
  assert.equal(parseProjectName(''), '');
  assert.equal(parseProjectName(undefined), '');
});

test('makeUniqueProjectName avoids case-insensitive collisions', () => {
  assert.equal(makeUniqueProjectName('Sunrise Bakery', ['Habit Pulse']), 'Sunrise Bakery');
  assert.equal(makeUniqueProjectName('Sunrise Bakery', ['sunrise bakery']), 'Sunrise Bakery 2');
  assert.equal(makeUniqueProjectName('Sunrise Bakery', ['Sunrise Bakery', 'sunrise bakery 2']), 'Sunrise Bakery 3');
  assert.equal(makeUniqueProjectName('', []), 'My Project');
});

test('generateProjectName calls AI, deduplicates against existing names, and falls back on error', async () => {
  const server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom' });
  const savedFetch = globalThis.fetch;
  try {
    const { generateProjectName } = await server.ssrLoadModule('/src/lib/llm.js');
    mockStorage.setItem('orion-provider', JSON.stringify({
      id: 'openai',
      model: 'gpt-4o',
      apiKey: 'sk-test',
    }));

    let capturedBody = null;
    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return Response.json({ choices: [{ message: { content: '"Sunrise Bakery"' } }] });
    };
    const name = await generateProjectName({
      requestText: 'A warm website for my bakery',
      existingNames: ['Sunrise Bakery'],
    });
    assert.equal(name, 'Sunrise Bakery 2');
    assert.equal(capturedBody.messages[0].content, PROJECT_NAME_SYSTEM_PROMPT);
    assert.match(capturedBody.messages[1].content, /bakery/);

    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400 });
    const fallback = await generateProjectName({
      requestText: 'A timer app',
      existingNames: ['My Project'],
    });
    assert.equal(fallback, 'My Project 2');

    globalThis.fetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return Response.json({ choices: [{ message: { content: 'React useEffect Guide' } }] });
    };
    const chatName = await generateProjectName({
      requestText: 'How does React useEffect work?',
      existingNames: ['React useEffect Guide'],
      isAsk: true,
    });
    assert.equal(chatName, 'React useEffect Guide 2');
    assert.equal(capturedBody.messages[0].content, CHAT_NAME_SYSTEM_PROMPT);

    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'bad request' } }), { status: 400 });
    const chatFallback = await generateProjectName({
      requestText: 'Explain quantum computing',
      existingNames: ['My Chat'],
      isAsk: true,
    });
    assert.equal(chatFallback, 'My Chat 2');
  } finally {
    globalThis.fetch = savedFetch;
    await server.close();
  }
});
