// The browser version's AI Images keys (Settings → Extensions → AI Images),
// encrypted in this browser. The keys are sealed with AES-GCM (256-bit, a
// fresh random 12-byte IV for every write) under a WebCrypto key that is
// created non-extractable and kept in IndexedDB: page scripts can use it to
// decrypt, but nothing (not even AppBlips) can read its raw bytes, so a copy
// of localStorage, a synced profile or a backup holds no readable key.
// Ciphertext and IVs live in localStorage.
//
// Where IndexedDB or WebCrypto is missing (some private windows, plain-http
// LAN addresses where crypto.subtle doesn't exist), keys are kept in memory
// only, until the page closes, and `protection` says so.
//
// The async store interface electron/server/imageGenApi.js expects:
// { describe, keyFor, save, clear, setDefault }.

const PROVIDERS = ['gemini', 'openai', 'openrouter'];
// fixed AppBlips id: kept so saved image keys survive any rename.
const STORAGE_KEY = 'appblips-image-keys';
const DB_NAME = 'appblips-keys';
const DB_STORE = 'keys';
const CRYPTO_KEY_ID = 'image-keys';

const toBase64 = (bytes) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

const idbRequest = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

function openDb(indexedDB) {
  const request = indexedDB.open(DB_NAME, 1);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains(DB_STORE)) request.result.createObjectStore(DB_STORE);
  };
  return idbRequest(request);
}

// The one AES-GCM key, made on first use. -> CryptoKey | null
async function loadCryptoKey({ indexedDB, subtle }, keyId = CRYPTO_KEY_ID) {
  if (!indexedDB || !subtle) return null;
  try {
    const db = await openDb(indexedDB);
    try {
      const existing = await idbRequest(db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(keyId));
      if (existing) return existing;
      const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      // add() fails if another tab saved one first; use whichever won.
      try {
        await idbRequest(db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).add(key, keyId));
        return key;
      } catch {
        return (await idbRequest(db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(keyId))) || null;
      }
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export function createValueCipher(loadKey) {
  return {
    async seal(value) {
      const key = await loadKey();
      if (!key) return null;
      const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
      const data = await globalThis.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)),
      );
      return { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
    },
    async unseal(value) {
      const key = await loadKey();
      if (!key) return null;
      const data = await globalThis.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(value.iv) }, key, fromBase64(value.data),
      );
      return JSON.parse(new TextDecoder().decode(data));
    },
  };
}

export function createBrowserCipher(keyId) {
  let key;
  return createValueCipher(() => (key ??= loadCryptoKey({
    indexedDB: globalThis.indexedDB, subtle: globalThis.crypto?.subtle,
  }, keyId)));
}

// `env` is injectable for tests: { storage, indexedDB, subtle }.
export function createEncryptedKeyStore(env = {}) {
  const storage = env.storage ?? (() => { try { return globalThis.localStorage; } catch { return null; } })();
  const subtle = env.subtle ?? globalThis.crypto?.subtle;
  const indexedDB = env.indexedDB ?? globalThis.indexedDB;
  let cryptoKeyPromise = null;
  const cryptoKey = () => (cryptoKeyPromise ??= loadCryptoKey({ indexedDB, subtle }));
  // Used when encryption isn't possible: { defaultProvider, keys: { id: key } }.
  let memory = { defaultProvider: '', keys: {} };

  // { defaultProvider, keys: { [id]: { hint, iv, data } } } from localStorage.
  const readSaved = () => {
    try {
      const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        const keys = {};
        for (const id of PROVIDERS) {
          const entry = saved.keys?.[id];
          if (entry && typeof entry.hint === 'string' && typeof entry.iv === 'string' && typeof entry.data === 'string') keys[id] = entry;
        }
        return { defaultProvider: PROVIDERS.includes(saved.defaultProvider) ? saved.defaultProvider : '', keys };
      }
    } catch { /* unreadable: nothing saved */ }
    return { defaultProvider: '', keys: {} };
  };
  const writeSaved = (state) => {
    try {
      if (Object.keys(state.keys).length || state.defaultProvider) storage.setItem(STORAGE_KEY, JSON.stringify(state));
      else storage.removeItem(STORAGE_KEY);
      return true;
    } catch {
      return false;
    }
  };

  return {
    async describe() {
      const key = await cryptoKey();
      if (!key || !storage) {
        return {
          keys: Object.fromEntries(PROVIDERS.map((id) => [id, memory.keys[id] ? memory.keys[id].slice(-4) : ''])),
          defaultProvider: memory.defaultProvider,
          protection: 'memory',
        };
      }
      const saved = readSaved();
      return {
        keys: Object.fromEntries(PROVIDERS.map((id) => [id, saved.keys[id]?.hint || memory.keys[id]?.slice(-4) || ''])),
        defaultProvider: saved.defaultProvider || memory.defaultProvider,
        protection: 'browser',
      };
    },
    async keyFor(id) {
      if (!PROVIDERS.includes(id)) return '';
      if (memory.keys[id]) return memory.keys[id];
      const key = await cryptoKey();
      const entry = readSaved().keys[id];
      if (!key || !entry) return '';
      try {
        const plain = await subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(entry.iv) }, key, fromBase64(entry.data));
        return new TextDecoder().decode(plain);
      } catch {
        return ''; // The key was replaced (site data partly cleared): save it again.
      }
    },
    async save(id, apiKey) {
      if (!PROVIDERS.includes(id)) return;
      const key = await cryptoKey();
      if (key && storage) {
        const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
        const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(apiKey)));
        const saved = readSaved();
        if (writeSaved({ ...saved, keys: { ...saved.keys, [id]: { hint: apiKey.slice(-4), iv: toBase64(iv), data: toBase64(data) } } })) {
          const keys = { ...memory.keys };
          delete keys[id];
          memory = { ...memory, keys };
          return;
        }
      }
      memory = { ...memory, keys: { ...memory.keys, [id]: apiKey } };
    },
    async clear(id) {
      const left = { ...memory.keys };
      delete left[id];
      memory = { defaultProvider: memory.defaultProvider === id ? '' : memory.defaultProvider, keys: left };
      if (!storage) return;
      const saved = readSaved();
      const keys = { ...saved.keys };
      delete keys[id];
      writeSaved({ defaultProvider: saved.defaultProvider === id ? '' : saved.defaultProvider, keys });
    },
    async setDefault(id) {
      if (!PROVIDERS.includes(id)) return;
      memory = { ...memory, defaultProvider: id };
      if ((await cryptoKey()) && storage) writeSaved({ ...readSaved(), defaultProvider: id });
    },
  };
}
