// AI Images (Settings → Extensions): images made with the user's own Gemini,
// OpenAI or OpenRouter key, added to the open project's My images. The keys
// live behind /api/images/ai (electron/server/imageGenApi.js): the OS
// keychain on desktop, the Android Keystore, or encrypted in this browser
// (encryptedKeyStore.js). The page only keeps whether the extension is on and the
// last four characters of each key, so the menus know what to offer.
import { MAX_GALLERY_NOTE } from './galleryImages.js';
import { AI_IMAGE_PROVIDER_IDS, loadConnectors, saveConnectors } from './connectors.js';
import { checkContent } from './moderation.js';

export const AI_IMAGE_PROVIDERS = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    placeholder: 'AIza…',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyLinkLabel: 'Get a key in Google AI Studio',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    placeholder: 'sk-…',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyLinkLabel: 'Get a key from OpenAI',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    placeholder: 'sk-or-…',
    keyUrl: 'https://openrouter.ai/settings/keys',
    keyLinkLabel: 'Get a key from OpenRouter',
  },
];
export const aiImageProviderName = (id) => AI_IMAGE_PROVIDERS.find((p) => p.id === id)?.name || id;

// As electron/server/imageGenApi.js.
export const MAX_AI_IMAGE_PROMPT = 4000;

export const AI_IMAGE_ASPECTS = [
  { value: '1:1', label: 'Square (1:1)' },
  { value: '16:9', label: 'Wide (16:9)' },
  { value: '4:3', label: 'Landscape (4:3)' },
  { value: '3:4', label: 'Portrait (3:4)' },
  { value: '9:16', label: 'Tall (9:16)' },
];

// The aspect closest to an element's on-page shape.
export const aspectForRect = (rect) => {
  const ratio = rect?.width && rect?.height ? rect.width / rect.height : 0;
  if (!ratio) return '1:1';
  const options = [['1:1', 1], ['16:9', 16 / 9], ['4:3', 4 / 3], ['3:4', 3 / 4], ['9:16', 9 / 16]];
  return options.reduce((best, option) => (Math.abs(Math.log(ratio / option[1])) < Math.abs(Math.log(ratio / best[1])) ? option : best))[0];
};

// ---- Saved state (no keys, only hints) --------------------------------------
// The AI Images extension's state lives with the other connectors
// (lib/connectors.js): { enabled, keys: { gemini, openai, openrouter } (the
// last four characters of each saved key), defaultProvider }.

export const loadAiImages = () => loadConnectors()['ai-images'];

// Providers with a key saved.
export const aiImageProvidersWithKey = (state) => AI_IMAGE_PROVIDERS.filter((p) => state?.keys?.[p.id]);
// On and at least one key: what the menus check.
export const aiImagesReady = (state) => Boolean(state?.enabled) && aiImageProvidersWithKey(state).length > 0;

// The connector fields a key store status ({ keys, defaultProvider }) sets.
export const aiImagesFields = (status) => ({
  keys: Object.fromEntries(AI_IMAGE_PROVIDER_IDS.map((id) => [id, typeof status?.keys?.[id] === 'string' ? status.keys[id] : ''])),
  defaultProvider: typeof status?.defaultProvider === 'string' ? status.defaultProvider : '',
});

// ---- API ----------------------------------------------------------------------

async function call(path, { method = 'GET', body, signal } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') return { error: 'Stopped.', aborted: true };
    return { error: 'Couldn’t reach the image service. Try again.' };
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) return { ...(result || {}), error: result?.error || `The image service couldn’t answer (error ${response.status}).` };
  return result;
}

export const aiImagesStatus = () => call('/api/images/ai');
export const saveAiImageKey = (provider, key) => call('/api/images/ai/key', { method: 'POST', body: { provider, key } });
export const forgetAiImageKey = (provider) => call(`/api/images/ai/key?provider=${encodeURIComponent(provider)}`, { method: 'DELETE' });
export const setDefaultAiImageProvider = (provider) => call('/api/images/ai/default', { method: 'POST', body: { provider } });

const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

// A short file name from the prompt: "a red fox in snow" -> ai-red-fox-in-snow.webp
export const aiImageFileName = (prompt, mimeType) => {
  const stem = String(prompt || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word && !['a', 'an', 'the', 'of', 'with', 'and'].includes(word))
    .slice(0, 5)
    .join('-')
    .slice(0, 34);
  return `ai-${stem || 'image'}.${EXTENSIONS[mimeType] || 'png'}`;
};

export const aiImageNote = (prompt, provider) => `AI image (${aiImageProviderName(provider)}): ${String(prompt || '').replace(/\s+/g, ' ').trim()}`.slice(0, MAX_GALLERY_NOTE);

// Makes one image. -> { file, note, url, provider, model } | { error, needsKey?, aborted?, blocked? }
// `url` is an object URL for a preview; revoke it when done.
// The prompt is checked before it goes to the image service, and the image it
// made before it is shown (lib/moderation.js); a check that can't run refuses.
const STOPPED = { error: 'Stopped.', aborted: true };
const check = async (input) => {
  try {
    return await checkContent(input);
  } catch (err) {
    if (err?.name === 'AbortError') return { aborted: true };
    throw err;
  }
};

export async function generateAiImage({ provider, prompt, aspect, signal }) {
  const promptCheck = await check({ text: prompt, signal });
  if (promptCheck.aborted) return STOPPED;
  if (!promptCheck.allowed) return { error: promptCheck.message, blocked: true };
  const result = await call('/api/images/ai/generate', { method: 'POST', body: { provider, prompt, aspect }, signal });
  if (result.error) return result;
  const { base64, mimeType, provider: used, model } = result.image || {};
  if (!base64 || !EXTENSIONS[mimeType]) return { error: 'The image service sent an image AppBlips can’t use. Try again.' };
  const imageCheck = await check({ images: [`data:${mimeType};base64,${base64}`], signal });
  if (imageCheck.aborted) return STOPPED;
  if (!imageCheck.allowed) {
    return { error: imageCheck.unavailable ? imageCheck.message : 'The image that was made can’t be shown because it goes against AppBlips’ content rules. Try describing it differently.', blocked: true };
  }
  let bytes;
  try {
    bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return { error: 'The image service sent an image AppBlips can’t use. Try again.' };
  }
  const file = new File([bytes], aiImageFileName(prompt, mimeType), { type: mimeType });
  return { file, note: aiImageNote(prompt, used), url: URL.createObjectURL(file), provider: used, model };
}

// The key store has the last word on which keys exist (cleared site data, a
// new computer, another window), so the saved hints are refreshed from it.
// Saves only when something changed.
export async function syncAiImagesStatus() {
  const status = await aiImagesStatus();
  if (status.error) return;
  const connectors = loadConnectors();
  const current = connectors['ai-images'];
  const fields = aiImagesFields(status);
  if (JSON.stringify([current.keys, current.defaultProvider]) === JSON.stringify([fields.keys, fields.defaultProvider])) return;
  saveConnectors({ ...connectors, 'ai-images': { ...current, ...fields } });
}
