// Run: node testing/testAiImageReport.js
// "Report AI image" (lib/aiImageReport.js) with a fake fetch so nothing is
// really sent, the filter for what the preview frame may ask for, and the
// AI-made flag on My images (lib/galleryImages.js).
import assert from 'node:assert/strict';

const {
  sendAiImageReport: send, validateAiImageReport, previewReportRequest, isReportImage, reportImageUrl,
  REPORT_REASONS, MAX_REPORT_IMAGE_CHARS,
} = await import('../src/lib/aiImageReport.js');
const { MIN_FILL_MS, COOLDOWN_MS, WEB3FORMS_URL } = await import('../src/lib/aicodezeroInbox.js');
const { normalizeGallery, isAiGalleryImage } = await import('../src/lib/galleryImages.js');

const KEY = 'test-reports-key';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgK';
let clock = 1_000_000;
const now = () => clock;
const sendReport = (fields, options) => {
  clock += COOLDOWN_MS;
  return send({ openedAt: clock - MIN_FILL_MS, ...fields }, { now, accessKey: KEY, ...options });
};
const calls = [];
const replying = (status, json) => async (url, init) => {
  calls.push({ url, body: JSON.parse(init.body) });
  return { ok: status < 400, json: async () => json };
};

// Sends the reason, details, image as base64 and context to Web3Forms with the reports key.
{
  calls.length = 0;
  const result = await sendReport({
    reason: 'Violent or graphic', details: '  gore  ', email: 'a@b.co', image: JPEG,
    source: 'ai-images', provider: 'Gemini', prompt: 'a fox',
  }, { fetchImpl: replying(200, { success: true }), platform: 'android' });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  const { url, body } = calls[0];
  assert.equal(url, WEB3FORMS_URL);
  assert.equal(body.access_key, KEY);
  assert.equal(body.subject, 'AI Code Zero: AI image report (Violent or graphic)');
  assert.equal(body.reason, 'Violent or graphic');
  assert.equal(body.details, 'gore');
  assert.equal(body.image_base64, JPEG);
  assert.equal('image_url' in body, false);
  assert.equal(body.where, 'AI Images');
  assert.equal(body.platform, 'android');
  assert.equal(body.image_provider, 'Gemini');
  assert.equal(body.image_prompt, 'a fox');
  assert.equal(body.email, 'a@b.co');
  assert.equal(body.botcheck, false);
}

// A Pollinations image goes by its public URL only (no copy), and no email means no reply-to.
{
  calls.length = 0;
  const result = await sendReport({
    reason: 'Other', url: 'https://media.pollinations.ai/abc', source: 'preview',
  }, { fetchImpl: replying(200, { success: true }) });
  assert.equal(result.ok, true);
  assert.equal(calls[0].body.image_url, 'https://media.pollinations.ai/abc');
  assert.equal('image_base64' in calls[0].body, false);
  assert.equal('email' in calls[0].body, false);
}

// Nothing is sent without a reason, with a bad email, without an image, or without a key.
{
  calls.length = 0;
  const fetchImpl = replying(200, { success: true });
  assert.equal((await sendReport({ reason: '', image: JPEG }, { fetchImpl })).ok, false);
  assert.equal((await sendReport({ reason: 'Other', image: JPEG, email: 'nope' }, { fetchImpl })).ok, false);
  assert.equal((await sendReport({ reason: 'Other' }, { fetchImpl })).ok, false);
  const noKey = await sendReport({ reason: 'Other', image: JPEG }, { fetchImpl, accessKey: '' });
  assert.equal(noKey.ok, false);
  assert.match(noKey.message, /isn’t set up/);
  assert.equal(calls.length, 0);
  assert.equal(validateAiImageReport({ reason: REPORT_REASONS[0], image: JPEG }), '');
}

// Bots get a fake success; a second report within the cooldown is refused; a Web3Forms error is shown.
{
  calls.length = 0;
  const fetchImpl = replying(200, { success: true });
  clock += COOLDOWN_MS;
  const bot = await send({ reason: 'Other', image: JPEG, openedAt: clock }, { now, accessKey: KEY, fetchImpl });
  assert.equal(bot.ok, true);
  assert.equal(calls.length, 0);
  await sendReport({ reason: 'Other', image: JPEG }, { fetchImpl });
  const again = await send({ reason: 'Other', image: JPEG, openedAt: clock - MIN_FILL_MS }, { now, accessKey: KEY, fetchImpl });
  assert.equal(again.ok, false);
  assert.match(again.message, /wait a minute/);
  const failed = await sendReport({ reason: 'Other', image: JPEG }, { fetchImpl: replying(400, { success: false, message: 'Bad key' }) });
  assert.equal(failed.ok, false);
  assert.match(failed.message, /Bad key/);
}

// The preview is untrusted: only our JPEG data URL and Pollinations https URLs get through.
{
  assert.equal(isReportImage(JPEG), true);
  assert.equal(isReportImage('data:image/png;base64,AAAA'), false);
  assert.equal(isReportImage('data:image/jpeg;base64,AA"><script>'), false);
  assert.equal(isReportImage(`data:image/jpeg;base64,${'A'.repeat(MAX_REPORT_IMAGE_CHARS)}`), false);
  assert.equal(reportImageUrl('javascript:alert(1)'), '');
  assert.equal(reportImageUrl('https://user:pw@x.com/a.png'), '');
  assert.equal(reportImageUrl('http://media.pollinations.ai/a'), '');

  assert.deepEqual(previewReportRequest({ image: JPEG, alt: '  a  red\nfox ' }), {
    source: 'preview', image: JPEG, url: '', provider: '', prompt: 'a red fox',
  });
  assert.deepEqual(previewReportRequest({ image: '', url: 'https://gen.pollinations.ai/image/fox?seed=1' }), {
    source: 'preview', url: 'https://gen.pollinations.ai/image/fox?seed=1', provider: 'Pollinations',
  });
  // A public URL wins even if a copy came along.
  assert.equal('image' in previewReportRequest({ image: JPEG, url: 'https://media.pollinations.ai/x' }), false);
  assert.equal(previewReportRequest({ url: 'https://evil.example/track.png' }), null);
  assert.equal(previewReportRequest({ image: 'data:text/html;base64,PGgxPg==' }), null);
  assert.equal(previewReportRequest(null), null);
  assert.equal(previewReportRequest('x'), null);
}

// My images: the AI flag is kept, and older AI images are recognised by their default note.
{
  const hash = 'a'.repeat(64);
  const base = { hash, name: 'fox.webp', type: 'image/webp', width: 1, height: 1, size: 1 };
  assert.equal(normalizeGallery([{ ...base, ai: true }])[0].ai, true);
  assert.equal(normalizeGallery([{ ...base, note: 'AI image (Gemini): a fox' }])[0].ai, true);
  assert.equal('ai' in normalizeGallery([{ ...base, note: 'our team photo' }])[0], false);
  assert.equal(isAiGalleryImage({ note: 'AI image (OpenAI): x' }), true);
  assert.equal(isAiGalleryImage({ name: 'ai-fox.webp' }), false);
}

console.log('testAiImageReport: all passed');
