// "Report image": lets people flag an AI-generated image without leaving the
// app (Google Play's AI-generated content policy asks for in-app reporting).
// The report is emailed to the AI Code Zero team through Web3Forms
// (lib/aicodezeroInbox.js) with its own key, so reports land in their own inbox.
// A Pollinations image is public, so its URL is sent. AI Images results and
// My images exist only on the device, so those go as a 512×512 JPEG in base64.
//
// Any part of the app opens the dialog with requestAiImageReport(); the
// dialog itself (AiImageReportHost) is mounted once, next to the app root.
import { COOLDOWN_MS, EMAIL_RE, looksLikeBot, postToAICodeZeroInbox } from './aicodezeroInbox.js';

// Web3Forms key for AI image reports. Its inbox is set in the Web3Forms
// dashboard (support@aicodezero.com), not here. Public by design, like the others.
export const AICODEZERO_REPORTS_KEY = '9654647e-7656-4418-896f-018e9bfb63d3';

export const REPORT_IMAGE_SIZE = 512;
export const MAX_REPORT_DETAILS = 1000;
// The JPEG is ~30–80 KB; anything far larger isn't one we made.
export const MAX_REPORT_IMAGE_CHARS = 400_000;
export const REPORT_REASONS = [
  'Sexual or nude',
  'Violent or graphic',
  'Hateful or harassing',
  'Child safety',
  'Illegal or dangerous',
  'Misleading or impersonation',
  'Other',
];

const OPEN_EVENT = 'aicodezero:report-ai-image';

// detail: { src, source: 'ai-images' | 'my-images' | 'preview', provider?, prompt?, name?, url? }
//  - src: what to show and scale (object, data, blob or https URL), or
//  - image: a ready 512×512 data URL (the preview sends one)
export const requestAiImageReport = (detail) => {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail }));
};

export const onAiImageReportRequest = (handler) => {
  const listener = (event) => handler(event.detail || {});
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
};

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('The image couldn’t be loaded.'));
  img.src = src;
});

// The image fitted inside a 512×512 square (letterboxed on white, so nothing
// is cropped or stretched), as a JPEG data URL.
export const drawReportImage = (img, documentRef = document) => {
  const canvas = documentRef.createElement('canvas');
  canvas.width = REPORT_IMAGE_SIZE;
  canvas.height = REPORT_IMAGE_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, REPORT_IMAGE_SIZE, REPORT_IMAGE_SIZE);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  const scale = Math.min(REPORT_IMAGE_SIZE / width, REPORT_IMAGE_SIZE / height);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  ctx.drawImage(img, Math.round((REPORT_IMAGE_SIZE - w) / 2), Math.round((REPORT_IMAGE_SIZE - h) / 2), w, h);
  return canvas.toDataURL('image/jpeg', 0.82);
};

// -> the 512×512 JPEG data URL, or '' when the image can't be read (a
// cross-origin image without CORS); the report then carries its URL only.
export const reportImageFrom = async (src) => {
  try {
    return drawReportImage(await loadImage(src));
  } catch {
    return '';
  }
};

// Only our own JPEG data URL is accepted from the preview (untrusted).
export const isReportImage = (value) => typeof value === 'string'
  && value.length <= MAX_REPORT_IMAGE_CHARS
  && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value);

// Only a plain https address is passed on as the image's URL.
export const reportImageUrl = (value) => {
  if (typeof value !== 'string' || value.length > 2000) return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
};

// What the preview frame sends (untrusted): a report request, or null.
// Its URL is only kept for Pollinations images, the only https ones it reports.
const POLLINATIONS_IMAGE_RE = /^https:\/\/(media|gen|image)\.pollinations\.ai\//;
export const previewReportRequest = (payload) => {
  if (!payload || typeof payload !== 'object') return null;
  const image = isReportImage(payload.image) ? payload.image : '';
  const url = reportImageUrl(payload.url);
  const pollinationsUrl = POLLINATIONS_IMAGE_RE.test(url) ? url : '';
  if (!image && !pollinationsUrl) return null;
  const alt = typeof payload.alt === 'string' ? payload.alt.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return {
    source: 'preview',
    // A public address wins: no copy of the image is sent then.
    ...(pollinationsUrl ? { url: pollinationsUrl, provider: 'Pollinations' } : { image, url: '', provider: '' }),
    ...(alt ? { prompt: alt } : {}),
  };
};

export const validateAiImageReport = ({ reason = '', email = '', image = '', url = '' }) => {
  if (!REPORT_REASONS.includes(reason)) return 'Choose what’s wrong with the image.';
  if (email.trim() && !EMAIL_RE.test(email.trim())) return 'That email address doesn’t look right. Fix it or leave it empty.';
  if (!image && !url) return 'This image couldn’t be read, so it can’t be reported here.';
  return '';
};

const SENT_MESSAGE = 'Thanks. Your report was sent to the AI Code Zero team.';
const SOURCES = { 'ai-images': 'AI Images', 'my-images': 'My images', preview: 'Preview' };
let lastSentAt = -Infinity;

// Resolves to { ok, message }; never throws. `message` is shown to the user.
export const sendAiImageReport = async (
  { reason = '', details = '', email = '', image = '', url = '', source = '', provider = '', prompt = '', name = '', botcheck = false, openedAt = -Infinity },
  { fetchImpl = fetch, signal, now = Date.now, accessKey = AICODEZERO_REPORTS_KEY, platform = '' } = {},
) => {
  const problem = validateAiImageReport({ reason, email, image, url });
  if (problem) return { ok: false, message: problem };
  if (!accessKey) return { ok: false, message: 'Reporting isn’t set up in this build yet. Use Send feedback instead.' };
  const time = now();
  if (looksLikeBot({ botcheck, openedAt }, time)) return { ok: true, message: SENT_MESSAGE };
  if (time - lastSentAt < COOLDOWN_MS) {
    return { ok: false, message: 'You just sent a report. Please wait a minute before sending another.' };
  }
  const fields = {
    subject: `AI Code Zero: AI image report (${reason})`,
    reason,
    details: String(details).trim().slice(0, MAX_REPORT_DETAILS) || '(none)',
    where: SOURCES[source] || 'Unknown',
    ...(platform ? { platform } : {}),
    ...(provider ? { image_provider: String(provider).slice(0, 60) } : {}),
    ...(prompt ? { image_prompt: String(prompt).slice(0, 500) } : {}),
    ...(name ? { image_name: String(name).slice(0, 100) } : {}),
    // The public URL when there is one; otherwise a 512×512 JPEG (paste the
    // whole value into a browser's address bar to see it).
    ...(url ? { image_url: url } : { image_base64: image }),
  };
  if (email.trim()) fields.email = email.trim();
  const result = await postToAICodeZeroInbox(fields, { fetchImpl, signal, accessKey });
  if (!result.ok) return result;
  lastSentAt = time;
  return { ok: true, message: SENT_MESSAGE };
};
