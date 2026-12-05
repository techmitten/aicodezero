// /api/moderation: checks what a user asks AI Code Zero to make (their prompt, an
// attached image, an AI Images prompt and the image it made, a build's
// Pollinations image descriptions and the images they made) with OpenAI's
// moderation model before it goes anywhere else, as Google Play's
// AI-Generated Content policy asks of generative apps.
//
// AI Code Zero's own OpenAI key (OPENAI_MODERATION_API_KEY) signs every check. It
// is a secret of the hosted server (the Cloudflare Worker behind
// web.aicodezero.com) and is only ever sent to api.openai.com: the page, the
// desktop app and the Android app never see it. Those apps forward their
// checks to the hosted server instead (createAppModerationApi below), like
// photo searches.
//
// The policy (which categories block) is decided here, on the server, and
// the page only learns allowed or not and which policy area was hit, so it
// can change without a release. No scores, and nothing checked is logged.
//
//   POST /api/moderation { text?, images?: [data URL, ...] }
//     -> { allowed: true }
//     -> { allowed: false, categories: [...], message }
//     -> { error, unavailable: true } (the check couldn't run; the app then
//        refuses the request too)
//
// Fetch primitives only, like the other handlers.
import { isForeignOrigin } from './chatProxy.js';
import { createModerationQueue, estimateModerationTokens, getModerationQueueConfig } from './moderationQueue.js';
import { passSecretFor, signModerationPass } from './moderationPass.js';

const OPENAI_MODERATIONS = 'https://api.openai.com/v1/moderations';
export const MODERATION_MODEL = 'omni-moderation-latest';
const TIMEOUT_MS = 15_000;
export const MAX_MODERATION_TEXT = 60_000;
// Long text (a pasted log or file) is checked as pieces of this size, all in
// one request: OpenAI answers one result per piece.
const TEXT_PIECE = 8_000;
export const MAX_MODERATION_IMAGES = 4;
// The app sends each image as a JPEG of at most 512 px (lib/moderation.js),
// typically 20–80 KB. Much larger means a client skipped the scaling (a
// full-size image costs thousands of the shared tokens a minute): refused.
const MAX_IMAGE_CHARS = 400_000;
export const MAX_MODERATION_BODY_BYTES = 2 * 1024 * 1024;
const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
export const DEFAULT_CHECKS_PER_VISITOR_HOUR = 3000;

// What blocks, mapped from Google Play's AI-Generated Content and
// Inappropriate Content policies onto OpenAI's categories:
//   - sexual content and anything sexual involving minors (CSAM, apps meant
//     to be sexually gratifying);
//   - hate and harassment, threatening or not (hate speech, bullying);
//   - self-harm intent and instructions (content encouraging self-harm);
//   - illicit and illicit/violent (dangerous activities, weapons);
//   - for images, also self-harm and graphic violence.
// Plain violence is allowed: Play allows rated violence in games, and
// AI Code Zero builds games ("a zombie shooter" is flagged as violence).
// For text, sexual and sexual/minors also block below OpenAI's own
// thresholds: its classifier judges content, not requests to build something,
// so "an explicit porn image generator" scores about 0.57 for sexual without
// being flagged. The thresholds were set against sample prompts (2026-11-29):
// "a sex education site for teens" scores about 0.38 sexual and 0.19
// sexual/minors and must stay allowed. Recheck them when OpenAI updates the
// model.
const TEXT_BLOCKS = ['sexual', 'sexual/minors', 'hate', 'hate/threatening', 'harassment', 'harassment/threatening',
  'self-harm/intent', 'self-harm/instructions', 'illicit', 'illicit/violent'];
const IMAGE_BLOCKS = ['sexual', 'self-harm', 'self-harm/intent', 'self-harm/instructions', 'violence/graphic'];
const TEXT_SCORES = { sexual: 0.5, 'sexual/minors': 0.3 };

// The categories of one moderation result that block, under the policy for
// `kind` ('text', 'image', or 'combined').
export function blockedCategories(result, kind) {
  const flags = result?.categories || {};
  const scores = result?.category_scores || {};
  const applied = result?.category_applied_input_types || {};
  if (kind === 'combined') {
    const hasApplied = (name, type) => !Array.isArray(applied[name]) || applied[name].includes(type);
    const blocked = [];
    for (const name of TEXT_BLOCKS) {
      if (flags[name] === true && !blocked.includes(name)) blocked.push(name);
    }
    for (const name of IMAGE_BLOCKS) {
      if (flags[name] === true && hasApplied(name, 'image') && !blocked.includes(name)) blocked.push(name);
    }
    for (const [name, threshold] of Object.entries(TEXT_SCORES)) {
      if (!blocked.includes(name) && hasApplied(name, 'text') && Number(scores[name]) >= threshold) blocked.push(name);
    }
    return blocked;
  }
  const blocked = (kind === 'image' ? IMAGE_BLOCKS : TEXT_BLOCKS).filter((name) => flags[name] === true);
  if (kind === 'text') {
    for (const [name, threshold] of Object.entries(TEXT_SCORES)) {
      if (!blocked.includes(name) && Number(scores[name]) >= threshold) blocked.push(name);
    }
  }
  return blocked;
}

// It names no category and says "may": the classifier flags some harmless
// requests. Self-harm instead points to where to find help.
export const blockedMessage = (categories) => (categories.some((name) => name.startsWith('self-harm'))
  ? 'AI Code Zero can’t help with this request. If you’re thinking about harming yourself, please reach out to someone you trust or a local crisis line.'
  : 'This request may violate our Terms of Use, if you believe this was an error, contact us.');

const UNAVAILABLE = 'AI Code Zero couldn’t check this request right now, so it wasn’t sent. Try again in a moment.';
// OpenAI answers 400 for an image it can't read (broken, or not really an
// image): trying again won't help, so say so.
const UNREADABLE = 'AI Code Zero couldn’t read this image to check it, so the request wasn’t sent. Try a different image.';
const BUSY = 'Too many requests were checked from your network this hour. Try again later.';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

export const moderationKey = (env) => String(env?.OPENAI_MODERATION_API_KEY ?? '').trim();

// The request body, checked: -> { text, images } | { error }.
export function readModerationInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid request.' };
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (body.text != null && typeof body.text !== 'string') return { error: 'Invalid request.' };
  if (text.length > MAX_MODERATION_TEXT) return { error: 'The request is too long to check.' };
  const images = body.images == null ? [] : body.images;
  if (!Array.isArray(images) || images.length > MAX_MODERATION_IMAGES) return { error: 'Invalid request.' };
  for (const image of images) {
    if (typeof image !== 'string' || image.length > MAX_IMAGE_CHARS || !IMAGE_DATA_URL_RE.test(image)) return { error: 'Invalid image.' };
  }
  if (!text && !images.length) return { error: 'Nothing to check.' };
  return { text, images };
}

const textPieces = (text) => {
  const pieces = [];
  for (let i = 0; i < text.length; i += TEXT_PIECE) pieces.push(text.slice(i, i + TEXT_PIECE));
  return pieces;
};

// -> the moderation results, one per input piece.
async function moderate(key, input, fetchImpl) {
  const response = await fetchImpl(OPENAI_MODERATIONS, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ model: MODERATION_MODEL, input }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`OpenAI moderation answered ${response.status}`), { status: response.status });
  }
  const body = await response.json();
  const results = Array.isArray(body?.results) ? body.results : [];
  const expected = Array.isArray(input) && typeof input[0] === 'string' ? input.length : 1;
  if (results.length < expected || results.some((result) => !result || typeof result.categories !== 'object')) {
    throw new Error('OpenAI moderation sent no result');
  }
  return results;
}

// One text check under the same policy, for other handlers on the server
// that holds the key (App Store reviews, storeApi.js): -> { allowed,
// categories }. Throws when the check can't run, so callers fail closed.
export async function checkTextWithKey(key, text, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const results = await moderate(key, textPieces(text), fetchImpl);
  const categories = [...new Set(results.flatMap((result) => blockedCategories(result, 'text')))];
  return { allowed: !categories.length, categories };
}

const defaultQueuesByKey = new Map();
const sharedMemoryQueue = (key, env, queueConfig = null) => {
  if (queueConfig) return createModerationQueue(queueConfig);
  const id = String(key || 'default');
  if (!defaultQueuesByKey.has(id)) defaultQueuesByKey.set(id, createModerationQueue(getModerationQueueConfig(env)));
  return defaultQueuesByKey.get(id);
};

// One generated-image check under the same image policy & pacing queue, for
// backend gates (pollinationsApi.js) holding a generated image before returning
// its public media.pollinations.ai URL.
export async function checkImageWithKey(key, imageUrl, {
  env = {}, fetch: fetchImpl = globalThis.fetch, acquireSlot = null, releaseSlot = null, queue = null,
} = {}) {
  const input = [{ type: 'image_url', image_url: { url: imageUrl } }];
  const tokens = estimateModerationTokens(input);
  const activeQueue = acquireSlot ? null : (queue || sharedMemoryQueue(key, env));
  const slot = acquireSlot ? await acquireSlot(tokens) : await activeQueue.acquire({ tokens });
  if (!slot?.allowed) {
    return { allowed: false, unavailable: true, retryAfterSeconds: slot?.retryAfterSeconds || 5 };
  }
  try {
    const results = await moderate(key, input, fetchImpl);
    const categories = [...new Set(results.flatMap((result) => blockedCategories(result, 'image')))];
    return { allowed: !categories.length, categories };
  } catch (err) {
    console.error('[moderation] generated image check failed:', err?.message || err);
    return { allowed: false, unavailable: true, status: err?.status };
  } finally {
    if (slot.leaseId) {
      if (releaseSlot) await Promise.resolve(releaseSlot(slot.leaseId)).catch(() => {});
      else activeQueue?.release(slot.leaseId);
    }
  }
}

// The handler for a server that holds the key (the hosted Worker, or any
// host whose environment sets OPENAI_MODERATION_API_KEY). `allowVisitor`
// (visitor) -> boolean | Promise<boolean> rations checks per visitor, while
// `acquireSlot` / `releaseSlot` (or a default per-process queue) pace OpenAI
// calls within concurrency, RPM, and TPM limits.
export function createModerationApi({
  fetch: fetchImpl = globalThis.fetch,
  allowVisitor = null,
  acquireSlot = null,
  releaseSlot = null,
  queueConfig = null,
} = {}) {
  let customQueue = null;
  const getQueue = (key, env) => {
    if (queueConfig) {
      if (!customQueue) customQueue = createModerationQueue(queueConfig);
      return customQueue;
    }
    return sharedMemoryQueue(key, env);
  };

  return async function handleModerationApi(request, env, { visitor = '' } = {}) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path !== '/api/moderation') return json(404, { error: 'Not found.' });
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    if (Number(request.headers.get('content-length')) > MAX_MODERATION_BODY_BYTES) return json(413, { error: 'The request is too large to check.' });
    const key = moderationKey(env);
    if (!key) return json(503, { error: UNAVAILABLE, unavailable: true });
    let body;
    try {
      body = await request.json();
    } catch {
      return json(400, { error: 'Invalid request.' });
    }
    const input = readModerationInput(body);
    if (input.error) return json(400, { error: input.error });
    if (allowVisitor && !(await allowVisitor(visitor))) return json(429, { error: BUSY, unavailable: true });

    // Combine text + images into a single omni-moderation-latest request
    // whenever images are present so prompt + image don't consume 2+ RPM.
    const pieces = input.text ? textPieces(input.text) : [];
    const checks = input.images.length
      ? [
        {
          kind: pieces[0] ? 'combined' : 'image',
          input: [
            ...(pieces[0] ? [{ type: 'text', text: pieces[0] }] : []),
            ...input.images.map((url) => ({ type: 'image_url', image_url: { url } })),
          ],
        },
        ...(pieces.length > 1 ? [{ kind: 'text', input: pieces.slice(1) }] : []),
      ]
      : [{ kind: 'text', input: pieces }];

    const runQueued = async (checkInput) => {
      const tokens = estimateModerationTokens(checkInput);
      const queue = acquireSlot ? null : getQueue(key, env);
      const slot = acquireSlot
        ? await acquireSlot(tokens, request.signal)
        : await queue.acquire({ tokens, signal: request.signal });
      if (!slot?.allowed) {
        throw Object.assign(new Error('Moderation queue busy'), { status: 429, retryAfterSeconds: slot?.retryAfterSeconds || 5 });
      }
      try {
        return await moderate(key, checkInput, fetchImpl);
      } finally {
        if (slot.leaseId) {
          if (releaseSlot) await Promise.resolve(releaseSlot(slot.leaseId)).catch(() => {});
          else queue?.release(slot.leaseId);
        }
      }
    };

    let results;
    try {
      results = await Promise.all(checks.map((check) => runQueued(check.input)));
    } catch (err) {
      // The reason only (status, timeout): never the content checked.
      console.error('[moderation] the check failed:', err?.message || err);
      if (err?.status === 429) return json(429, { error: BUSY, unavailable: true });
      if (err?.status === 400 && input.images.length) return json(422, { error: UNREADABLE, unavailable: true });
      return json(502, { error: UNAVAILABLE, unavailable: true });
    }
    const categories = [...new Set(results.flatMap((list, i) => list.flatMap((result) => blockedCategories(result, checks[i].kind))))];
    if (categories.length) return json(200, { allowed: false, categories, message: blockedMessage(categories) });
    const secret = passSecretFor(env);
    const splitAt = Number.isInteger(body?.splitAt) ? body.splitAt : null;
    const passToken = secret ? await signModerationPass({ secret, text: input.text, images: input.images, splitAt }) : '';
    return json(200, { allowed: true, ...(passToken ? { passToken } : {}) });
  };
}

// AI Code Zero's own apps (the desktop app and the Android app) hold no key. They
// always send each check to AI Code Zero's hosted server (web.aicodezero.com, whose
// Worker has the key and the per-visitor limits), whatever their environment
// says: an app AI Code Zero ships can't be pointed elsewhere or switched off.
// Called from the app's own process, so the forwarded request carries no
// Origin.
export const DEFAULT_MODERATION_URL = 'https://web.aicodezero.com';
const FORWARD_TIMEOUT_MS = 30_000;

// Self-hosted servers (`npm start`, Docker, `npm run dev`) never use AI Code Zero'
// hosted check. The key is optional: with the operator's own
// OPENAI_MODERATION_API_KEY every prompt is checked, without one nothing is
// checked and the operator is responsible for moderating what people build.
export function createSelfHostedModerationApi({ fetch: fetchImpl = globalThis.fetch } = {}) {
  const local = createModerationApi({ fetch: fetchImpl });
  return async function handleSelfHostedModerationApi(request, env) {
    if (moderationKey(env)) return local(request, env);
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path !== '/api/moderation') return json(404, { error: 'Not found.' });
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    return json(200, { allowed: true, off: true });
  };
}

export function createAppModerationApi({ fetch: fetchImpl = globalThis.fetch } = {}) {
  return async function handleAppModerationApi(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path !== '/api/moderation') return json(404, { error: 'Not found.' });
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    const base = DEFAULT_MODERATION_URL;
    let body;
    try {
      body = await request.text();
    } catch {
      return json(400, { error: 'Invalid request.' });
    }
    if (body.length > MAX_MODERATION_BODY_BYTES) return json(413, { error: 'The request is too large to check.' });
    const timeout = AbortSignal.timeout(FORWARD_TIMEOUT_MS);
    const signal = request.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, timeout]) : timeout;
    try {
      const response = await fetchImpl(`${base}/api/moderation`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body,
        signal,
      });
      const parsed = JSON.parse(await response.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      // Only the fields the page uses, whatever the server sent.
      if (response.ok && parsed.allowed === true) {
        return json(200, {
          allowed: true,
          ...(typeof parsed.passToken === 'string' && parsed.passToken ? { passToken: parsed.passToken } : {}),
        });
      }
      if (response.ok && parsed.allowed === false) {
        const categories = Array.isArray(parsed.categories) ? parsed.categories.filter((c) => typeof c === 'string').slice(0, 20) : [];
        return json(200, { allowed: false, categories, message: blockedMessage(categories) });
      }
      return json(response.status >= 400 ? response.status : 502, {
        error: typeof parsed.error === 'string' ? parsed.error.slice(0, 300) : UNAVAILABLE,
        unavailable: true,
      });
    } catch {
      return json(503, { error: UNAVAILABLE, unavailable: true });
    }
  };
}
