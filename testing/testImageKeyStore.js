// AI Images key storage: the desktop store (electron/imageKeyStore.js, with a
// stand-in for safeStorage) and the browser's AES-GCM store
// (src/lib/encryptedKeyStore.js, with Node's WebCrypto and an in-memory
// IndexedDB stand-in). Run: node testing/testImageKeyStore.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { webcrypto } from 'node:crypto';
import { createImageKeyStore } from '../electron/imageKeyStore.js';
import { createEncryptedKeyStore } from '../src/lib/encryptedKeyStore.js';

const KEY = 'sk-proj-0a1b2c3d4e5f6a7b8c9d0e1f2a3b';
const OTHER = 'AIzaSyA0b1c2d3e4f5g6h7i8j9k0l1m2n3o4p5q';

// safeStorage stand-in: "encrypts" by reversing and tagging, so the file never
// holds the key as written.
const fakeSafeStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (text) => Buffer.from(`enc:${[...text].reverse().join('')}`),
  decryptString: (buf) => [...buf.toString().slice(4)].reverse().join(''),
});

test('desktop: keys are encrypted on disk, read back, cleared', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imgkeys-'));
  try {
    const file = join(dir, 'image-keys.json');
    const store = createImageKeyStore({ file, crypto: fakeSafeStorage() });
    await store.save('openai', KEY);
    await store.save('gemini', OTHER);
    await store.setDefault('openai');
    const raw = readFileSync(file, 'utf8');
    assert.ok(!raw.includes(KEY) && !raw.includes(OTHER), 'no plaintext key in the file');
    const again = createImageKeyStore({ file, crypto: fakeSafeStorage() });
    assert.equal(await again.keyFor('openai'), KEY);
    assert.equal(await again.keyFor('gemini'), OTHER);
    const described = await again.describe();
    assert.deepEqual(described, { keys: { gemini: OTHER.slice(-4), openai: KEY.slice(-4), openrouter: '' }, defaultProvider: 'openai', protection: 'keychain' });
    await again.clear('openai');
    assert.equal((await again.describe()).defaultProvider, '');
    await again.clear('gemini');
    assert.equal(existsSync(file), false, 'the file goes when the last key does');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('desktop: without a keychain keys are weak, and encrypted once one appears', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'imgkeys-'));
  try {
    const file = join(dir, 'image-keys.json');
    const plain = createImageKeyStore({ file, crypto: fakeSafeStorage(false) });
    await plain.save('openrouter', KEY);
    assert.equal((await plain.describe()).protection, 'weak');
    const upgraded = createImageKeyStore({ file, crypto: fakeSafeStorage(true) });
    assert.equal(await upgraded.keyFor('openrouter'), KEY);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(!readFileSync(file, 'utf8').includes(KEY), 're-encrypted on first read');
    assert.equal((await upgraded.describe()).protection, 'keychain');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Enough of IndexedDB for encryptedKeyStore.js: one database, one object
// store, get/add, async success callbacks. Stores CryptoKeys as-is, as
// browsers do (structured clone keeps them non-extractable).
const fakeIndexedDB = () => {
  const data = new Map();
  const req = (fn) => {
    const r = {};
    setTimeout(() => {
      try { r.result = fn(); r.onsuccess?.(); } catch (err) { r.error = err; r.onerror?.(); }
    });
    return r;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    close: () => {},
    transaction: () => ({
      objectStore: () => ({
        get: (id) => req(() => data.get(id)),
        add: (value, id) => req(() => { if (data.has(id)) throw new Error('exists'); data.set(id, value); return id; }),
      }),
    }),
  };
  return {
    data,
    open: () => {
      const r = {};
      setTimeout(() => { r.result = db; r.onupgradeneeded?.(); r.onsuccess?.(); });
      return r;
    },
  };
};

const memoryStorage = () => {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
};

test('browser: keys are AES-GCM encrypted under a non-extractable key', async () => {
  if (!globalThis.crypto) globalThis.crypto = webcrypto;
  const storage = memoryStorage();
  const indexedDB = fakeIndexedDB();
  const store = createEncryptedKeyStore({ storage, indexedDB, subtle: webcrypto.subtle });
  await store.save('openai', KEY);
  await store.save('gemini', OTHER);
  await store.setDefault('gemini');
  const raw = storage.getItem('appblips-image-keys');
  assert.ok(raw && !raw.includes(KEY) && !raw.includes(OTHER), 'only ciphertext in localStorage');
  const cryptoKey = indexedDB.data.get('image-keys');
  assert.equal(cryptoKey.extractable, false);
  await assert.rejects(webcrypto.subtle.exportKey('raw', cryptoKey));

  // A fresh page load (new store object) reads them back.
  const again = createEncryptedKeyStore({ storage, indexedDB, subtle: webcrypto.subtle });
  assert.equal(await again.keyFor('openai'), KEY);
  assert.equal(await again.keyFor('gemini'), OTHER);
  assert.deepEqual(await again.describe(), { keys: { gemini: OTHER.slice(-4), openai: KEY.slice(-4), openrouter: '' }, defaultProvider: 'gemini', protection: 'browser' });

  // Each save uses a fresh IV.
  const firstIv = JSON.parse(raw).keys.openai.iv;
  await again.save('openai', KEY);
  assert.notEqual(JSON.parse(storage.getItem('appblips-image-keys')).keys.openai.iv, firstIv);

  // Without the AES key (IndexedDB cleared), the ciphertext is useless.
  const lost = createEncryptedKeyStore({ storage, indexedDB: fakeIndexedDB(), subtle: webcrypto.subtle });
  assert.equal(await lost.keyFor('openai'), '');

  await again.clear('openai');
  await again.clear('gemini');
  assert.equal(storage.getItem('appblips-image-keys'), null);
});

test('browser: without IndexedDB keys live in memory only', async () => {
  const storage = memoryStorage();
  const store = createEncryptedKeyStore({ storage, indexedDB: null, subtle: webcrypto.subtle });
  await store.save('openrouter', KEY);
  assert.equal(await store.keyFor('openrouter'), KEY);
  assert.equal((await store.describe()).protection, 'memory');
  assert.equal(storage.map.size, 0, 'nothing written to storage');
});
