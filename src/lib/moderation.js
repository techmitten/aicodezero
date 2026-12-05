// Content checks before AI Code Zero makes anything (electron/server/moderationApi.js):
// the user's prompt and attached image before a build or question, an AI
// Images prompt and the image it made, and each Pollinations image a build
// asks for and the image it made (pollinations.js). The check runs on AI Code Zero's server,
// which holds the OpenAI moderation key; this page never sees it.
//
// A request that can't be checked (offline, the server busy or down) is
// refused like a blocked one: nothing goes out unchecked.
import { compressImageDataUrl } from './attachments.js';

// Images are scaled to at most 512 px before the check. OpenAI counts an
// image of about 1,000 px as roughly 2,000+ tokens against AI Code Zero's shared
// 5,000 tokens a minute (measured 2026-11-29); the image categories (sexual,
// self-harm, violence) don't need the detail. Never sent at full size: if
// scaling fails, the request is refused.
const CHECK_IMAGE_SIZE = 512;

// Only what the user typed is checked (the chat box, a click-to-edit or Ask
// AI instruction, a clarifying question's own answer), exactly as typed,
// code included. Nothing the app adds is sent: quoted element source, its
// own wording around an instruction, or answer choices the AI wrote.
//
// Click-to-edit and Ask AI can leave their request in the chat box for the
// user to send later: the app's wording and quoted source around the typed
// instruction. -> the chat box text with each such request, where it is still
// as the app wrote it, cut down to its instruction. Whatever the user typed
// or changed around it stays.
// `prefills`: [{ text, instruction }] as the app put them in the chat box.
export const typedText = (text, prefills = []) => {
  let typed = String(text || '');
  for (const { text: prefill, instruction = '' } of prefills) {
    const at = instruction ? prefill.lastIndexOf(instruction) : -1;
    const appParts = at < 0 ? [prefill] : [prefill.slice(0, at), prefill.slice(at + instruction.length)];
    for (const part of appParts) {
      if (part.trim()) typed = typed.replace(part, '\n');
    }
  }
  return typed.trim();
};

const UNAVAILABLE = 'AI Code Zero couldn’t check this request right now, so it wasn’t sent. Check your internet connection and try again.';

const UNREADABLE = 'AI Code Zero couldn’t prepare this image to check it, so the request wasn’t sent. Try a different image.';

// -> a JPEG data URL of at most CHECK_IMAGE_SIZE px, or null.
const smaller = async (dataUrl) => {
  try {
    return await compressImageDataUrl(dataUrl, { maxDimension: CHECK_IMAGE_SIZE, quality: 0.8 });
  } catch {
    return null;
  }
};

// Server limit per /api/moderation request (electron/server/moderationApi.js).
// Longer inputs (such as large live-agent file attachments) are split into
// overlapping chunks so boundary text cannot evade checks.
const MAX_TEXT_CHUNK = 60_000;
const TEXT_CHUNK_OVERLAP = 200;

export function splitModerationText(text, maxChunk = MAX_TEXT_CHUNK, overlap = TEXT_CHUNK_OVERLAP) {
  const value = String(text || '').trim();
  if (!value) return [];
  if (value.length <= maxChunk) return [value];
  const step = Math.max(1, maxChunk - Math.min(overlap, maxChunk - 1));
  const chunks = [];
  for (let i = 0; i < value.length; i += step) {
    chunks.push(value.slice(i, i + maxChunk));
    if (i + maxChunk >= value.length) break;
  }
  return chunks;
}

async function postModeration(body, signal) {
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
  if (response.ok && result?.allowed === true) {
    return { allowed: true, ...(typeof result.passToken === 'string' && result.passToken ? { passToken: result.passToken } : {}) };
  }
  if (response.ok && result?.allowed === false) {
    return { allowed: false, message: typeof result.message === 'string' && result.message ? result.message : 'This request may violate our Terms of Use, if you believe this was an error, contact us.' };
  }
  return { allowed: false, unavailable: true, message: typeof result?.error === 'string' && result.error ? result.error : UNAVAILABLE };
}

// -> { allowed: true, passToken? } | { allowed: false, message, unavailable? }
// `text` is what the user typed (typedText), sent as it is.
// Throws only an AbortError (when `signal` is aborted).
export async function checkContent({ text = '', images = [], splitAt = null, signal = null } = {}) {
  const chunks = splitModerationText(text);
  const compressedImages = await Promise.all(images.filter(Boolean).map(smaller));
  if (compressedImages.some((image) => !image)) return { allowed: false, unavailable: true, message: UNREADABLE };
  if (!chunks.length && !compressedImages.length) return { allowed: true };

  if (!chunks.length) {
    return postModeration({ text: '', images: compressedImages }, signal);
  }
  let passToken = '';
  for (let i = 0; i < chunks.length; i += 1) {
    const result = await postModeration(
      {
        text: chunks[i],
        images: i === 0 ? compressedImages : [],
        ...(i === 0 && Number.isInteger(splitAt) && splitAt >= 0 && splitAt <= chunks[0].length ? { splitAt } : {}),
      },
      signal,
    );
    if (!result.allowed) return result;
    if (i === 0 && result.passToken) passToken = result.passToken;
  }
  return { allowed: true, ...(passToken ? { passToken } : {}) };
}

// A refused check as an Error, for flows that report failures by throwing.
export class ContentBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ContentBlockedError';
  }
}
