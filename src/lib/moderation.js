// Content checks before AppBlips makes anything (electron/server/moderationApi.js):
// the user's prompt and attached image before a build or question, and an AI
// Images prompt and the image it made. The check runs on AppBlips' server,
// which holds the OpenAI moderation key; this page never sees it.
//
// A request that can't be checked (offline, the server busy or down) is
// refused like a blocked one: nothing goes out unchecked.
import { compressImageDataUrl } from './attachments.js';

// Images are scaled to at most 512 px before the check. OpenAI counts an
// image of about 1,000 px as roughly 2,000+ tokens against AppBlips' shared
// 5,000 tokens a minute (measured 2026-11-29); the image categories (sexual,
// self-harm, violence) don't need the detail. Never sent at full size: if
// scaling fails, the request is refused.
const CHECK_IMAGE_SIZE = 512;

// Only what the user wrote is checked, never code: fenced code blocks are
// left out. That covers the element source that click-to-edit and the Insert
// menu's Ask AI quote into their prompts (directEdits.js), and code the user
// pastes in fences. An unclosed fence drops the rest of the text.
const CODE_BLOCK_RE = /```[^\n]*\n[\s\S]*?(?:```|$)/g;
export const withoutCode = (text) => String(text || '').replace(CODE_BLOCK_RE, ' ').replace(/[ \t]*\n{3,}/g, '\n\n').trim();

const UNAVAILABLE = 'AppBlips couldn’t check this request right now, so it wasn’t sent. Check your internet connection and try again.';

const UNREADABLE = 'AppBlips couldn’t prepare this image to check it, so the request wasn’t sent. Try a different image.';

// -> a JPEG data URL of at most CHECK_IMAGE_SIZE px, or null.
const smaller = async (dataUrl) => {
  try {
    return await compressImageDataUrl(dataUrl, { maxDimension: CHECK_IMAGE_SIZE, quality: 0.8 });
  } catch {
    return null;
  }
};

// -> { allowed: true } | { allowed: false, message, unavailable? }
// Throws only an AbortError (when `signal` is aborted).
export async function checkContent({ text = '', images = [], signal = null } = {}) {
  const body = {
    text: withoutCode(text),
    images: await Promise.all(images.filter(Boolean).map(smaller)),
  };
  if (body.images.some((image) => !image)) return { allowed: false, unavailable: true, message: UNREADABLE };
  if (!body.text && !body.images.length) return { allowed: true };
  let response;
  try {
    response = await fetch('/api/moderation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    return { allowed: false, unavailable: true, message: UNAVAILABLE };
  }
  let result = null;
  try {
    result = await response.json();
  } catch { /* not JSON */ }
  if (response.ok && result?.allowed === true) return { allowed: true };
  if (response.ok && result?.allowed === false) {
    return { allowed: false, message: typeof result.message === 'string' && result.message ? result.message : 'AppBlips can’t help with this request.' };
  }
  return { allowed: false, unavailable: true, message: typeof result?.error === 'string' && result.error ? result.error : UNAVAILABLE };
}

// A refused check as an Error, for flows that report failures by throwing.
export class ContentBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContentBlockedError';
  }
}
