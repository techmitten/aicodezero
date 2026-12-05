// Content-addressed file store for imported codebases (file text and binary
// assets, keyed by sha256). The desktop app keeps blobs on disk in each
// project's blobs/ folder (electron/projectStore.js, over IPC); the browser
// dev build (`npm run dev`) uses IndexedDB. Reads are served from an
// in-memory cache that load paths fill first (ensure), so unpacking a saved
// version stays synchronous.
import { desktopBridge, isDesktop } from './desktop.js';
import { HASH_RE } from './codebase/paths.js';
import { toBytes } from './codebase/hash.js';

const bytesCache = new Map(); // hash -> Uint8Array
const textCache = new Map(); // hash -> string
// projectId -> Set of hashes known to be in IndexedDB (browser only). The
// desktop app asks main what is missing before every save instead: its
// cleanup deletes blobs no version references any more, so a hash stored
// once may be gone by the time the same content comes back.
const stored = new Map();
const decoder = new TextDecoder();
let androidBlobs = null;

/** Registers the Android Directory.Data blob backend. */
export const setAndroidBlobBackend = (backend) => {
  androidBlobs = backend || null;
};

// Electron's IPC moves structured clones; keep each call well under main's
// per-call cap.
const MAX_BATCH_BYTES = 12 * 1024 * 1024;

function storedFor(projectId) {
  let set = stored.get(projectId);
  if (!set) { set = new Set(); stored.set(projectId, set); }
  return set;
}

// --- IndexedDB backend (web/dev only) ---
let dbPromise = null;
let currentDb = null; // the connection dbPromise resolved to
// Forgets a connection that can't be used any more, so the next openDb()
// makes a new one.
function dropDb(db) {
  if (currentDb !== db) return;
  currentDb = null;
  dbPromise = null;
}
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      // legacy AppBlips id: kept so stored images survive the AI Code Zero rename.
      const request = indexedDB.open('appblips-blobs', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('blobs');
      request.onsuccess = () => {
        const db = request.result;
        currentDb = db;
        // The browser can close the connection under the page (site data
        // cleared, a backing-store error, an automated browser resetting
        // storage); another tab's delete waits for this one to close.
        db.onclose = () => dropDb(db);
        db.onversionchange = () => { db.close(); dropDb(db); };
        resolve(db);
      };
      request.onerror = () => {
        dbPromise = null;
        reject(request.error);
      };
    });
  }
  return dbPromise;
}

// A transaction on a live connection. One the browser has closed throws
// InvalidStateError, sometimes before its close event arrives: drop it and
// open the database again, once.
async function blobTransaction(mode) {
  const db = await openDb();
  try {
    return db.transaction('blobs', mode);
  } catch (err) {
    if (err?.name !== 'InvalidStateError') throw err;
    dropDb(db);
    return (await openDb()).transaction('blobs', mode);
  }
}

async function idbPut(entries) {
  const tx = await blobTransaction('readwrite');
  await new Promise((resolve, reject) => {
    for (const { hash, bytes } of entries) tx.objectStore('blobs').put(bytes, hash);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(hashes) {
  const tx = await blobTransaction('readonly');
  return new Promise((resolve, reject) => {
    const out = [];
    for (const hash of hashes) {
      const request = tx.objectStore('blobs').get(hash);
      request.onsuccess = () => { if (request.result) out.push({ hash, bytes: new Uint8Array(request.result) }); };
    }
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

function remember(hash, bytes) {
  bytesCache.set(hash, bytes);
}

// Holds bytes in memory only, for files added before their project has an
// id (images uploaded ahead of the first build); putBlobs stores them once
// it does.
export function cacheBlobs(entries) {
  for (const [hash, bytes] of entries) if (HASH_RE.test(hash)) remember(hash, bytes);
}

// entries: Map<hash, string | Uint8Array>. Writes only what this project
// hasn't stored yet; resolves once everything is persisted.
export async function putBlobs(projectId, entries) {
  const known = storedFor(projectId);
  const candidates = new Map();
  for (const [hash, content] of entries) {
    if (!HASH_RE.test(hash)) continue;
    if (typeof content === 'string') textCache.set(hash, content);
    else remember(hash, content);
    if (isDesktop || !known.has(hash)) candidates.set(hash, content);
  }
  if (!candidates.size) return;
  if (isDesktop) {
    const missing = await desktopBridge.blobs.missing(projectId, [...candidates.keys()]);
    const pending = missing.map((hash) => ({ hash, bytes: toBytes(candidates.get(hash)) }));
    let batch = [];
    let size = 0;
    const flush = async () => {
      if (!batch.length) return;
      await desktopBridge.blobs.put(projectId, batch);
      batch = [];
      size = 0;
    };
    for (const entry of pending) {
      if (size + entry.bytes.length > MAX_BATCH_BYTES) await flush();
      batch.push(entry);
      size += entry.bytes.length;
    }
    await flush();
    return;
  }
  const pending = [...candidates].map(([hash, content]) => ({ hash, bytes: toBytes(content) }));
  if (androidBlobs) await androidBlobs.put(projectId, pending);
  else await idbPut(pending);
  for (const { hash } of pending) known.add(hash);
}

// Loads any of `hashes` not yet in memory. Hashes that come back are known
// to be stored for this project (ones only in memory may belong to another
// project, or to nothing yet, so they are not).
export async function ensureBlobs(projectId, hashes) {
  const known = storedFor(projectId);
  const missing = [...hashes].filter((h) => HASH_RE.test(h) && !bytesCache.has(h) && !textCache.has(h));
  if (!missing.length) return;
  const found = isDesktop
    ? await desktopBridge.blobs.get(projectId, missing)
    : androidBlobs
      ? await androidBlobs.get(missing)
      : await idbGet(missing);
  for (const { hash, bytes } of found || []) {
    remember(hash, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    known.add(hash);
  }
}

export function blobText(hash) {
  if (textCache.has(hash)) return textCache.get(hash);
  const bytes = bytesCache.get(hash);
  if (!bytes) return undefined;
  const text = decoder.decode(bytes);
  textCache.set(hash, text);
  return text;
}

export function blobBytes(hash) {
  if (bytesCache.has(hash)) return bytesCache.get(hash);
  const text = textCache.get(hash);
  return text === undefined ? undefined : toBytes(text);
}

// Saving under a new id (first save of an import) re-uses what is cached.
export function forgetProjectBlobs(projectId) {
  stored.delete(projectId);
}
