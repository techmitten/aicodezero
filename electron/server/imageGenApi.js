// /api/images/ai/*: the AI Images extension (Settings → Extensions). The user saves
// their own key for one or more image providers (Google Gemini, OpenAI,
// OpenRouter) and makes images with it, which land in the project's My
// images. Fetch primitives only, so every host runs the same code:
// electron/main.js (keys in the OS keychain, electron/imageKeyStore.js),
// android.js (Android Keystore) and the browser version, where browserDirect.js
// runs it inside the page (keys encrypted in this browser,
// src/lib/encryptedKeyStore.js) so the key goes straight to the provider.
//
// The page only ever sees the last four characters of a key. Every provider
// address is fixed here, so a saved key can't be sent anywhere else.
//
//   GET    /api/images/ai            -> { keys: { gemini, openai, openrouter }, defaultProvider, protection }
//   POST   /api/images/ai/key        { provider, key }   -> the status above | { error }
//   DELETE /api/images/ai/key?provider=<id>              -> the status above
//   POST   /api/images/ai/default    { provider }        -> the status above | { error }
//   POST   /api/images/ai/generate   { provider?, prompt, aspect } -> { image: { base64, mimeType, provider, model } } | { error }
//
// `store` is async: { describe() -> { keys: {id: hint|''}, defaultProvider, protection },
// keyFor(id), save(id, key), clear(id), setDefault(id) }.
import { isForeignOrigin } from './chatProxy.js';

export const AI_IMAGE_PROVIDER_IDS = ['gemini', 'openai', 'openrouter'];

// Models are tried in order: when a newer one isn't available to this key or
// region (404, model not found), the next one answers.
const PROVIDERS = {
  gemini: {
    name: 'Google Gemini',
    models: ['gemini-3.1-flash-image', 'gemini-3.1-flash-image-preview', 'gemini-2.5-flash-image'],
    keyRe: /^[A-Za-z0-9_.-]{30,200}$/,
    keyExample: 'It starts with AIza and is about 39 characters long.',
  },
  openai: {
    name: 'OpenAI',
    models: ['gpt-image-2', 'gpt-image-1.5', 'gpt-image-1'],
    keyRe: /^sk-[A-Za-z0-9_-]{20,256}$/,
    keyExample: 'It starts with sk-.',
  },
  openrouter: {
    name: 'OpenRouter',
    models: ['google/gemini-3.1-flash-image', 'google/gemini-2.5-flash-image'],
    keyRe: /^sk-or-[A-Za-z0-9_-]{20,256}$/,
    keyExample: 'It starts with sk-or-.',
  },
};

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
const OPENAI_API = 'https://api.openai.com/v1';
const OPENROUTER_API = 'https://openrouter.ai/api/v1';

export const AI_IMAGE_ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
// GPT Image models take three sizes; each aspect gets the closest.
const OPENAI_SIZES = { '1:1': '1024x1024', '16:9': '1536x1024', '4:3': '1536x1024', '9:16': '1024x1536', '3:4': '1024x1536' };
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const MAX_AI_IMAGE_PROMPT = 4000;
// Base64 of a 20 MB image, far above what any of these models returns.
const MAX_BASE64 = 28 * 1024 * 1024;
const TIMEOUT_MS = 180_000;
const SETTINGS = 'Settings → Extensions → AI Images';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

const unreachable = (p) => `Couldn’t reach ${PROVIDERS[p].name}. Check your internet connection and try again.`;
const badKey = (p) => `${PROVIDERS[p].name} didn’t accept your API key. Check it in ${SETTINGS}.`;

// The request's own signal (Stop in the page) plus a time limit.
const signalFor = (request) => {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return request?.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, timeout]) : timeout;
};

// The readable part of a provider's error body, capped for display.
async function errorText(response) {
  try {
    const body = await response.json();
    const message = body?.error?.message || body?.error || body?.message;
    return typeof message === 'string' ? message.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  } catch {
    return '';
  }
}

// One call to a provider: -> { body } | { status, error, badKey?, modelMissing? }.
async function call(provider, url, { method = 'GET', headers = {}, body, signal }, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
    });
  } catch (err) {
    if (err?.name === 'TimeoutError' || signal?.reason?.name === 'TimeoutError') {
      return { status: 504, error: `${PROVIDERS[provider].name} took too long to make the image. Try again.` };
    }
    if (signal?.aborted) return { status: 499, error: 'Stopped.' };
    return { status: 502, error: unreachable(provider) };
  }
  if (response.ok) {
    try {
      const parsed = await response.json();
      if (parsed && typeof parsed === 'object') return { body: parsed };
    } catch { /* fall through */ }
    return { status: 502, error: `${PROVIDERS[provider].name} sent an answer AI Code Zero couldn’t read. Try again.` };
  }
  const detail = await errorText(response);
  const { status } = response;
  // Gemini answers a bad key with 400 API_KEY_INVALID.
  if (status === 401 || (provider === 'gemini' && status === 400 && /api[ _-]?key/i.test(detail))) {
    return { status: 401, error: badKey(provider), badKey: true };
  }
  if (status === 403) {
    if (provider === 'openai' && /verif/i.test(detail)) {
      return { status: 403, error: 'OpenAI only makes images for verified organizations. Verify yours at platform.openai.com → Settings → Organization → General, then try again.' };
    }
    if (provider === 'gemini' && /api[ _-]?key|permission/i.test(detail)) return { status: 401, error: badKey(provider), badKey: true };
    return { status: 403, error: detail ? `${PROVIDERS[provider].name} refused the request: ${detail}` : badKey(provider), modelMissing: /model/i.test(detail) };
  }
  if (status === 404 || (status === 400 && /model/i.test(detail) && /not (?:found|exist|supported|available)|not a valid model|invalid model|unknown model|no endpoints|does not have access/i.test(detail))) {
    return { status: 404, error: `${PROVIDERS[provider].name} doesn’t offer an image model to this key.${detail ? ` (${detail})` : ''}`, modelMissing: true };
  }
  if (status === 402) return { status: 402, error: `Your ${PROVIDERS[provider].name} account is out of credits. Add credits, then try again.` };
  if (status === 429) return { status: 429, error: `${PROVIDERS[provider].name} is limiting requests (too many, or the key’s quota is used up). Try again in a minute.${detail ? ` (${detail})` : ''}` };
  if (status === 400) return { status: 400, error: detail ? `${PROVIDERS[provider].name} couldn’t make that image: ${detail}` : `${PROVIDERS[provider].name} couldn’t make that image. Try a different description.` };
  return { status: 502, error: `${PROVIDERS[provider].name} couldn’t answer (error ${status}). Try again.` };
}

// A cheap authenticated request that makes nothing: is the key real?
function checkKey(provider, key, fetchImpl, signal) {
  if (provider === 'gemini') return call(provider, `${GEMINI_API}/models?pageSize=1`, { headers: { 'x-goog-api-key': key }, signal }, fetchImpl);
  if (provider === 'openai') return call(provider, `${OPENAI_API}/models`, { headers: { authorization: `Bearer ${key}` }, signal }, fetchImpl);
  return call(provider, `${OPENROUTER_API}/key`, { headers: { authorization: `Bearer ${key}` }, signal }, fetchImpl);
}

const fromDataUrl = (url) => {
  const match = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(url || ''));
  return match ? { mimeType: match[1].toLowerCase(), base64: match[2].replace(/\s+/g, '') } : null;
};

// -> { image: { base64, mimeType } } | { refusal } from each provider's reply.
function readGemini(body) {
  const candidate = body?.candidates?.[0];
  const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
  const inline = parts.map((part) => part?.inlineData || part?.inline_data).find((data) => data?.data);
  if (inline) return { image: { base64: inline.data, mimeType: String(inline.mimeType || inline.mime_type || 'image/png').toLowerCase() } };
  const said = parts.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(' ').trim();
  const blocked = body?.promptFeedback?.blockReason || (/SAFETY|PROHIBITED|BLOCK|IMAGE_OTHER/i.test(candidate?.finishReason || '') ? candidate.finishReason : '');
  return { refusal: said || (blocked ? 'it was blocked by Google’s safety filters' : '') };
}

function readOpenAI(body) {
  const data = body?.data?.[0];
  if (data?.b64_json) return { image: { base64: data.b64_json, mimeType: `image/${body.output_format || 'webp'}`.replace('image/jpg', 'image/jpeg') } };
  return { refusal: '' };
}

function readOpenRouter(body) {
  const message = body?.choices?.[0]?.message;
  const images = Array.isArray(message?.images) ? message.images : [];
  for (const entry of images) {
    const image = fromDataUrl(entry?.image_url?.url || entry?.url);
    if (image) return { image };
  }
  const said = typeof message?.content === 'string' ? message.content.trim() : '';
  return { refusal: said };
}

function generateOnce(provider, model, key, { prompt, aspect }, fetchImpl, signal) {
  if (provider === 'gemini') {
    return call(provider, `${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': key },
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: aspect } },
      },
      signal,
    }, fetchImpl).then((r) => (r.body ? readGemini(r.body) : r));
  }
  if (provider === 'openai') {
    return call(provider, `${OPENAI_API}/images/generations`, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}` },
      body: { model, prompt, n: 1, size: OPENAI_SIZES[aspect], output_format: 'webp' },
      signal,
    }, fetchImpl).then((r) => (r.body ? readOpenAI({ output_format: 'webp', ...r.body }) : r));
  }
  return call(provider, `${OPENROUTER_API}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'x-title': 'AI Code Zero' },
    body: {
      model,
      messages: [{ role: 'user', content: prompt }],
      modalities: ['image', 'text'],
      image_config: { aspect_ratio: aspect },
    },
    signal,
  }, fetchImpl).then((r) => (r.body ? readOpenRouter(r.body) : r));
}

async function status(store) {
  const { keys = {}, defaultProvider = '', protection = '' } = await store.describe();
  const hints = Object.fromEntries(AI_IMAGE_PROVIDER_IDS.map((id) => [id, typeof keys[id] === 'string' ? keys[id] : '']));
  const usable = AI_IMAGE_PROVIDER_IDS.filter((id) => hints[id]);
  return {
    keys: hints,
    defaultProvider: usable.includes(defaultProvider) ? defaultProvider : usable[0] || '',
    protection,
  };
}

async function saveKey({ provider, key }, store, fetchImpl, request) {
  if (!PROVIDERS[provider]) return json({ error: 'Choose Google Gemini, OpenAI or OpenRouter.' }, 400);
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!PROVIDERS[provider].keyRe.test(trimmed)) {
    return json({ error: `That doesn’t look like a ${PROVIDERS[provider].name} API key. ${PROVIDERS[provider].keyExample}` }, 400);
  }
  const result = await checkKey(provider, trimmed, fetchImpl, signalFor(request));
  if (result.error) {
    return json({ error: result.badKey ? `${PROVIDERS[provider].name} didn’t accept that key. Copy it again from your ${PROVIDERS[provider].name} account.` : result.error }, result.status);
  }
  await store.save(provider, trimmed);
  const before = await status(store);
  // The first key saved becomes the default.
  if (!before.defaultProvider || !before.keys[before.defaultProvider]) await store.setDefault(provider);
  return json(await status(store));
}

async function setDefault({ provider }, store) {
  const current = await status(store);
  if (!PROVIDERS[provider] || !current.keys[provider]) return json({ error: 'Save a key for that provider first.' }, 400);
  await store.setDefault(provider);
  return json(await status(store));
}

async function generate({ provider, prompt, aspect }, store, fetchImpl, request) {
  const current = await status(store);
  const id = provider ? String(provider) : current.defaultProvider;
  if (!id) return json({ error: `Add an API key for an image provider first, in ${SETTINGS}.`, needsKey: true }, 401);
  if (!PROVIDERS[id]) return json({ error: 'Choose Google Gemini, OpenAI or OpenRouter.' }, 400);
  if (!current.keys[id]) return json({ error: `Add your ${PROVIDERS[id].name} API key first, in ${SETTINGS}.`, needsKey: true }, 401);
  const text = typeof prompt === 'string' ? prompt.trim().slice(0, MAX_AI_IMAGE_PROMPT) : '';
  if (!text) return json({ error: 'Describe the image you want.' }, 400);
  const shape = AI_IMAGE_ASPECTS.includes(aspect) ? aspect : '1:1';
  const key = await store.keyFor(id);
  if (!key) return json({ error: `Add your ${PROVIDERS[id].name} API key again, in ${SETTINGS}. The saved one couldn’t be read.`, needsKey: true }, 401);

  const signal = signalFor(request);
  let last = null;
  for (const model of PROVIDERS[id].models) {
    const result = await generateOnce(id, model, key, { prompt: text, aspect: shape }, fetchImpl, signal);
    if (result.image) {
      const { base64, mimeType } = result.image;
      if (!IMAGE_TYPES.has(mimeType) || typeof base64 !== 'string' || !base64 || base64.length > MAX_BASE64) {
        return json({ error: `${PROVIDERS[id].name} sent an image AI Code Zero can’t use. Try again.` }, 502);
      }
      return json({ image: { base64, mimeType, provider: id, model } });
    }
    if (result.error) {
      last = result;
      if (result.modelMissing) continue;
      return json({ error: result.error, ...(result.badKey ? { badKey: true } : {}) }, result.status);
    }
    // An answer without an image: the model declined.
    return json({
      error: result.refusal
        ? `${PROVIDERS[id].name} didn’t make an image: ${result.refusal.slice(0, 300)}`
        : `${PROVIDERS[id].name} didn’t make an image. Try describing it differently.`,
    }, 422);
  }
  return json({ error: last?.error || `${PROVIDERS[id].name} doesn’t offer an image model to this key.` }, last?.status || 404);
}

export async function handleImageGenApi(request, env, store, { fetch: fetchImpl = globalThis.fetch } = {}) {
  // Only AI Code Zero's own page may spend the saved keys. A JSON body also forces
  // a CORS preflight, which other sites can't pass.
  if (isForeignOrigin(request, env)) return json({ error: 'Not allowed.' }, 403);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');

  if (path === '/api/images/ai') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    return json(await status(store));
  }
  if (path === '/api/images/ai/key' && request.method === 'DELETE') {
    const provider = url.searchParams.get('provider');
    if (!PROVIDERS[provider]) return json({ error: 'Unknown provider.' }, 400);
    await store.clear(provider);
    return json(await status(store));
  }
  const actions = {
    '/api/images/ai/key': saveKey,
    '/api/images/ai/default': setDefault,
    '/api/images/ai/generate': generate,
  };
  if (!actions[path]) return json({ error: 'Not found.' }, 404);
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return json({ error: 'Invalid request.' }, 400);
  let body;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);
  return actions[path](body, store, fetchImpl, request);
}
