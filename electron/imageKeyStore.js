// The desktop app's AI Images keys (Settings → Extensions → AI Images): one key
// for each image provider (Gemini, OpenAI, OpenRouter) and which one is the
// default. Each key is encrypted with safeStorage (the OS keychain) like the
// AI key (providerStore.js) and only decrypted in the main process for
// server/imageGenApi.js; the renderer learns the last four characters.
//
// The store interface imageGenApi.js expects (async, so the browser version
// can use WebCrypto): { describe, keyFor, save, clear, setDefault }.
// Plain Node apart from the injected `crypto`.
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { writeFileAtomic } from './projectStore.js';

const PROVIDERS = ['gemini', 'openai', 'openrouter'];

export function createImageKeyStore({ file, crypto }) {
  // keys: { [provider]: { hint, cipher } | { hint, plain } }
  let state = { defaultProvider: '', keys: {} };
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    if (saved && typeof saved === 'object') {
      const keys = {};
      for (const id of PROVIDERS) {
        const entry = saved.keys?.[id];
        if (entry && typeof entry.hint === 'string' && (typeof entry.cipher === 'string' || typeof entry.plain === 'string')) keys[id] = entry;
      }
      state = { defaultProvider: PROVIDERS.includes(saved.defaultProvider) ? saved.defaultProvider : '', keys };
    }
  } catch (err) {
    // JSON.parse messages quote part of the file, which holds the keys.
    if (err.code !== 'ENOENT') console.warn('[imageKeyStore] ignoring unreadable', file, err instanceof SyntaxError ? 'not valid JSON' : err);
  }

  const persist = () => (Object.keys(state.keys).length || state.defaultProvider
    ? writeFileAtomic(file, JSON.stringify(state, null, 2))
    : rm(file, { force: true }));

  const encrypt = (key) => (crypto.isEncryptionAvailable()
    ? { cipher: crypto.encryptString(key).toString('base64') }
    : { plain: key });

  const decrypt = (id) => {
    const entry = state.keys[id];
    if (!entry) return '';
    try {
      if (typeof entry.cipher === 'string') return crypto.decryptString(Buffer.from(entry.cipher, 'base64'));
      if (typeof entry.plain === 'string') {
        // Saved while no keychain was available: encrypt it now that one is.
        if (crypto.isEncryptionAvailable()) {
          state = { ...state, keys: { ...state.keys, [id]: { hint: entry.hint, ...encrypt(entry.plain) } } };
          persist().catch((err) => console.warn('[imageKeyStore] could not re-encrypt a saved key:', err));
        }
        return entry.plain;
      }
    } catch (err) {
      console.warn('[imageKeyStore] could not decrypt a saved key:', err);
    }
    return '';
  };

  // As providerStore.js: Linux without a keyring falls back to a hardcoded
  // key ('basic_text'), and no encryption at all stores keys plain.
  const weak = () => !crypto.isEncryptionAvailable()
    || crypto.getSelectedStorageBackend?.() === 'basic_text'
    || Object.values(state.keys).some((entry) => typeof entry.plain === 'string');

  return {
    async describe() {
      return {
        keys: Object.fromEntries(PROVIDERS.map((id) => [id, state.keys[id]?.hint || ''])),
        defaultProvider: state.defaultProvider,
        protection: weak() ? 'weak' : 'keychain',
      };
    },
    async keyFor(id) {
      return PROVIDERS.includes(id) ? decrypt(id) : '';
    },
    async save(id, key) {
      if (!PROVIDERS.includes(id)) return;
      state = { ...state, keys: { ...state.keys, [id]: { hint: key.slice(-4), ...encrypt(key) } } };
      await persist();
    },
    async clear(id) {
      const keys = { ...state.keys };
      delete keys[id];
      state = { defaultProvider: state.defaultProvider === id ? '' : state.defaultProvider, keys };
      await persist();
    },
    async setDefault(id) {
      if (!PROVIDERS.includes(id)) return;
      state = { ...state, defaultProvider: id };
      await persist();
    },
  };
}
