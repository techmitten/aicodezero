// lib/moderation.js: only what the user typed is checked, exactly as typed;
// nothing the app adds (quoted element source, its own wording) is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedText } from '../src/lib/moderation.js';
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
