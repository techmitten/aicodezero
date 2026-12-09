import test from 'node:test';
import assert from 'node:assert/strict';
import { historyReply, normalizeReaction, splitReaction, REACTION_EMOJIS, REACTION_NOTE } from '../src/lib/reactions.js';

test('a leading tag becomes the reaction and leaves the text', () => {
  assert.deepEqual(splitReaction('[react:🎉] Building your party planner now.'), { reaction: '🎉', text: 'Building your party planner now.' });
  assert.deepEqual(splitReaction('  [react: 🔥 ]\nNice idea!'), { reaction: '🔥', text: 'Nice idea!' });
});

test('a reply without a tag is unchanged', () => {
  assert.deepEqual(splitReaction('Adding a dark mode toggle.'), { reaction: null, text: 'Adding a dark mode toggle.' });
  assert.deepEqual(splitReaction(''), { reaction: null, text: '' });
  assert.deepEqual(splitReaction(null), { reaction: null, text: '' });
});

test('a tag still streaming is held back', () => {
  for (const partial of ['[', '[re', '[react', '[react:', '[react:🎉']) {
    assert.deepEqual(splitReaction(partial), { reaction: null, text: '' }, partial);
  }
  // Ordinary text that only starts like a bracket is not held.
  assert.equal(splitReaction('[x] done').text, '[x] done');
});

test('emoji outside the palette are dropped but the tag is still removed', () => {
  assert.deepEqual(splitReaction('[react:🦄] Sure.'), { reaction: null, text: 'Sure.' });
  assert.deepEqual(splitReaction('[react:none] Sure.'), { reaction: null, text: 'Sure.' });
});

test('stray tags later in the reply are removed', () => {
  assert.equal(splitReaction('Done. [react:👍] Anything else?').text, 'Done. Anything else?');
});

test('variation selectors do not matter', () => {
  assert.equal(normalizeReaction('❤'), '❤️');
  assert.equal(normalizeReaction('❤️'), '❤️');
  assert.equal(normalizeReaction('x'), null);
});

test('the prompt note offers the whole palette', () => {
  for (const emoji of REACTION_EMOJIS) assert.ok(REACTION_NOTE.includes(emoji));
});

test('history carries the person\'s reaction as a note on the reply', () => {
  assert.equal(historyReply('Added a timer.', '🔥'), 'Added a timer.\n\n[The user reacted to this reply with 🔥]');
  assert.equal(historyReply('', '❤'), '[The user reacted to this reply with ❤️]');
  assert.equal(historyReply('Added a timer.', undefined), 'Added a timer.');
  assert.equal(historyReply('Added a timer.', '🦄'), 'Added a timer.');
});

test('a copied history note never shows in a new reply', () => {
  assert.equal(splitReaction('Done! [The user reacted to this reply with 🔥]').text, 'Done!');
});
