// lib/moderation.js: only what the user typed is checked, exactly as typed;
// nothing the app adds (quoted element source, its own wording) is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkContent, splitModerationText, typedText } from '../src/lib/moderation.js';
import { buildElementEditPrompt, buildSpotEditPrompt } from '../src/lib/directEdits.js';

test('what the user typed is checked as typed, code and fences included', () => {
  for (const text of [
    'a plain prompt',
    'use `inline code` words',
    'make it blue\n```html\n<div class="hero">Kill all enemies</div>\n```\nand bigger',
    '```\nan unclosed fence and everything after it',
    '```js\nconst x = 1;\n```',
  ]) {
    assert.equal(typedText(text), text);
  }
});

const code = '<!DOCTYPE html><html><body><section id="hero"><h1>SECRET SOURCE TEXT</h1></section></body></html>';
const element = { tag: 'h1', outerHTML: '<h1>SECRET SOURCE TEXT</h1>', text: 'SECRET SOURCE TEXT', parentTag: 'section' };
const prefills = (instruction) => [
  buildElementEditPrompt(element, instruction, { code, page: 'index.html' }),
  buildSpotEditPrompt({ element }, instruction, { code, page: 'index.html' }),
];

test('a click-to-edit or Ask AI request left in the chat box comes down to its instruction', () => {
  for (const prefill of prefills('make it red')) {
    assert.match(prefill, /```html\n<h1>SECRET SOURCE TEXT<\/h1>/, 'the AI still gets the element’s source');
    assert.equal(typedText(prefill, [{ text: prefill, instruction: 'make it red' }]), 'make it red');
    // Typed around it: kept as typed.
    const box = `first this\n${prefill}\n\`\`\`\nmy own code\n\`\`\``;
    assert.equal(typedText(box, [{ text: prefill, instruction: 'make it red' }]), 'first this\n\nmake it red\n```\nmy own code\n```');
  }
});

test('no instruction: the whole request is the app’s; changed text is the user’s', () => {
  const [prefill] = prefills('');
  assert.equal(typedText(prefill, [{ text: prefill, instruction: '' }]), '');
  const [withInstruction] = prefills('make it red');
  const changed = withInstruction.replace('SECRET SOURCE TEXT</h1>', 'SECRET SOURCE TEXT</h1> plus my words');
  assert.match(typedText(changed, [{ text: withInstruction, instruction: 'make it red' }]), /plus my words/, 'an edited request is checked as the user left it');
});

test('splitModerationText splits oversized text with overlap', () => {
  assert.deepEqual(splitModerationText('   '), []);
  assert.deepEqual(splitModerationText('hello', 10, 2), ['hello']);
  const chunks = splitModerationText('abcdefghij', 4, 1);
  assert.deepEqual(chunks, ['abcd', 'defg', 'ghij']);
});

test('checkContent chunks text over 60,000 chars and stops on first blocked chunk', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.text);
    const blocked = calls.length === 2;
    return new Response(JSON.stringify(blocked ? { allowed: false, message: 'Blocked chunk' } : { allowed: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const longText = `${'a'.repeat(60_000)}${'b'.repeat(60_000)}${'c'.repeat(10_000)}`;
    const result = await checkContent({ text: longText });
    assert.equal(result.allowed, false);
    assert.equal(result.message, 'Blocked chunk');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].length, 60_000);
    assert.equal(calls[1].length, 60_000);
    assert.ok(calls[1].startsWith('a'.repeat(200)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
