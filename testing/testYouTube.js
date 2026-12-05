// Standalone test for the right-click menu's Add Video link parsing
// (src/lib/youtube.js). Run directly with node:
//
//   node --test testing/testYouTube.js

import assert from 'node:assert';
import { test } from 'node:test';
import { parseYouTubeUrl, youTubeEmbedUrl } from '../src/lib/youtube.js';

const ID = 'dQw4w9WgXcQ';

test('parses every common video link shape', () => {
  for (const url of [
    `https://www.youtube.com/watch?v=${ID}`,
    `https://youtube.com/watch?v=${ID}&feature=share`,
    `https://m.youtube.com/watch?v=${ID}`,
    `https://youtu.be/${ID}`,
    `https://www.youtube.com/embed/${ID}`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/live/${ID}`,
    `www.youtube.com/watch?v=${ID}`,
    `youtu.be/${ID}`,
    `  ${ID}  `,
  ]) {
    assert.deepStrictEqual(parseYouTubeUrl(url), { kind: 'video', id: ID, start: 0 }, url);
  }
});

test('keeps the start time', () => {
  assert.strictEqual(parseYouTubeUrl(`https://youtu.be/${ID}?t=90`).start, 90);
  assert.strictEqual(parseYouTubeUrl(`https://www.youtube.com/watch?v=${ID}&t=1m30s`).start, 90);
  assert.strictEqual(parseYouTubeUrl(`https://www.youtube.com/watch?v=${ID}&t=junk`).start, 0);
  assert.strictEqual(youTubeEmbedUrl({ kind: 'video', id: ID, start: 90 }), `https://www.youtube.com/embed/${ID}?start=90`);
});

test('parses playlists', () => {
  assert.deepStrictEqual(parseYouTubeUrl('https://www.youtube.com/playlist?list=PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG'), { kind: 'list', id: 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG' });
  assert.strictEqual(youTubeEmbedUrl({ kind: 'list', id: 'PLabc' }), 'https://www.youtube.com/embed/videoseries?list=PLabc');
  // A video inside a playlist embeds the video.
  assert.strictEqual(parseYouTubeUrl(`https://www.youtube.com/watch?v=${ID}&list=PLabc`).kind, 'video');
});

test('refuses anything that is not a YouTube video or playlist', () => {
  for (const url of [
    '', 'hello', 'https://vimeo.com/123456', `https://evil.com/watch?v=${ID}`,
    'https://www.youtube.com/@somechannel', 'https://www.youtube.com/results?search_query=x',
    'https://www.youtube.com/watch?v=short', `javascript:alert(1)//youtu.be/${ID}`,
  ]) {
    assert.strictEqual(parseYouTubeUrl(url), null, url);
  }
  assert.strictEqual(youTubeEmbedUrl({ kind: 'video', id: '"><x' }), null);
  assert.strictEqual(youTubeEmbedUrl(null), null);
});
