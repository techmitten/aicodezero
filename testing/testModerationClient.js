// lib/moderation.js: only the user's words are checked, never code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutCode } from '../src/lib/moderation.js';
import { buildElementEditPrompt, buildSpotEditPrompt } from '../src/lib/directEdits.js';

test('fenced code is left out of the checked text', () => {
  assert.equal(withoutCode('make it blue\n```html\n<div class="hero">Kill all enemies</div>\n```\nand bigger'), 'make it blue\n \nand bigger');
  assert.equal(withoutCode('fix this:\n```\nconst x = 1;'), 'fix this:', 'an unclosed fence drops the rest');
  assert.equal(withoutCode('a plain prompt'), 'a plain prompt');
  assert.equal(withoutCode('```js\nonly code\n```'), '');
  assert.equal(withoutCode('use `inline code` words'), 'use `inline code` words', 'inline code stays (it is part of the sentence)');
});

test('click-to-edit prompts keep only the instruction and the surrounding wording', () => {
  const code = '<!DOCTYPE html><html><body><section id="hero"><h1>SECRET SOURCE TEXT</h1></section></body></html>';
  const element = { tag: 'h1', outerHTML: '<h1>SECRET SOURCE TEXT</h1>', text: 'make the heading red is not here', parentTag: 'section' };
  for (const prompt of [
    buildElementEditPrompt(element, 'make the heading red', { code, page: 'index.html' }),
    buildSpotEditPrompt({ element }, 'make the heading red', { code, page: 'index.html' }),
  ]) {
    assert.match(prompt, /```html\n[\s\S]*<h1>SECRET SOURCE TEXT<\/h1>/, 'the AI still gets the element’s source');
    const checked = withoutCode(prompt);
    assert.match(checked, /make the heading red/);
    assert.equal(checked.includes('</h1>'), false, checked);
    assert.equal(checked.includes('```'), false, checked);
  }
});
