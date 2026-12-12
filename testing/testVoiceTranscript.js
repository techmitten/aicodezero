// Whisper's sound tags are taken out of voice transcripts (src/lib/voiceTranscript.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTranscript } from '../src/lib/voiceTranscript.js';

test('a recording of only sounds gives no text', () => {
  for (const text of ['[MUSIC]', ' [Clears throat] ', '[BLANK_AUDIO]', '(laughs)', '*sighs*', '♪', '♪ ♪', '[Music] [Applause]', '[MUSIC].', '']) {
    assert.equal(cleanTranscript(text), '', JSON.stringify(text));
  }
});

test('tags are removed from speech, keeping the words apart', () => {
  assert.equal(cleanTranscript('[Clears throat] Build a todo app'), 'Build a todo app');
  assert.equal(cleanTranscript('Build a todo app [MUSIC]'), 'Build a todo app');
  assert.equal(cleanTranscript('Build a [BLANK_AUDIO] todo app'), 'Build a todo app');
  assert.equal(cleanTranscript('Build a[BLANK_AUDIO]todo app'), 'Build a todo app');
  assert.equal(cleanTranscript('Make it blue [coughs], with a header.'), 'Make it blue, with a header.');
  assert.equal(cleanTranscript('Hello. (laughs) Make a game.'), 'Hello. Make a game.');
  assert.equal(cleanTranscript('[Music]. Make a game'), 'Make a game');
  assert.equal(cleanTranscript('♪ Make a game ♪'), 'Make a game');
  assert.equal(cleanTranscript('Okay *sighs* make it red'), 'Okay make it red');
});

test('speech without tags is unchanged', () => {
  assert.equal(cleanTranscript('Build a calculator, please!'), 'Build a calculator, please!');
  assert.equal(cleanTranscript('Ask not what your country can do for you.'), 'Ask not what your country can do for you.');
});
