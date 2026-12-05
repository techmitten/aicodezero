// Android device storage using Capacitor's @capacitor/filesystem plugin in
// Directory.Data (Android's app-private internal files directory,
// Context.getFilesDir()). Other apps cannot read it, Android does not evict it
// as browser cache, and it requires no storage permissions on any Android
// version.
//
// Layout under Directory.Data:
//   aicodezero/prefs.json            app settings & UI preferences (safeStorage('local'))
//   aicodezero/projects/<id>.json    saved project rows ({ id, name, updatedAt, data })
//   aicodezero/app-data/<id>.json    each generated app's isolated storage map
//   aicodezero/blobs/<sha256>        content-addressed codebase files & binary assets
//
// Factory functions accept injectable filesystem bindings so Node unit tests can
// verify the full store without an Android device.
import { HASH_RE } from './codebase/paths.js';
import { logWarn } from './errorLog.js';
import { bytesToBase64 } from './siteImages.js';

const ROOT_DIR = 'aicodezero';
const PROJECTS_DIR = `${ROOT_DIR}/projects`;
const APP_DATA_DIR = `${ROOT_DIR}/app-data`;
const BLOBS_DIR = `${ROOT_DIR}/blobs`;
const PREFS_FILE = `${ROOT_DIR}/prefs.json`;
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const isNotFoundError = (err) => /not\s*exist|enoent|no such file|cannot find|not found/i.test(String(err?.message || err || ''));

const assertValidId = (id) => {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Invalid project id.');
};

async function safeReaddir(filesystem, directory, path) {
  try {
    const { files } = await filesystem.readdir({ path, directory });
    return Array.isArray(files) ? files : [];
  } catch (err) {
    if (isNotFoundError(err)) return [];
    throw err;
  }
}

async function readJsonFile(filesystem, directory, encoding, path) {
  try {
    const { data } = await filesystem.readFile({ path, directory, encoding });
    if (typeof data !== 'string') return null;
    return JSON.parse(data);
  } catch (err) {
    if (isNotFoundError(err)) return null;
    if (err instanceof SyntaxError) {
      logWarn(`Saved file ${path} is not valid JSON, ignoring it`);
      return null;
    }
    throw err;
  }
}

async function deleteIfExists(filesystem, directory, path) {
  try {
    await filesystem.deleteFile({ path, directory });
  } catch (err) {
    if (!isNotFoundError(err)) throw err;
  }
}

async function ensureBaseDirs(filesystem, directory) {
  await Promise.all([
    filesystem.mkdir({ path: PROJECTS_DIR, directory, recursive: true }).catch(() => {}),
    filesystem.mkdir({ path: APP_DATA_DIR, directory, recursive: true }).catch(() => {}),
    filesystem.mkdir({ path: BLOBS_DIR, directory, recursive: true }).catch(() => {}),
  ]);
}

/**
 * Creates a Storage-compatible preferences store backed by `aicodezero/prefs.json`
 * in Android's app-private Directory.Data. Reads are served synchronously from an
 * in-memory map loaded at startup; writes are coalesced and flushed in the
 * background.
 */
export function createAndroidPrefsStorage({ filesystem, directory, encoding, onError } = {}) {
  const values = new Map();
  let dirty = false;
  let scheduled = false;
  let activeWrite = null;

  const pump = async () => {
    scheduled = false;
    if (activeWrite) return activeWrite;
    activeWrite = (async () => {
      while (dirty) {
        dirty = false;
        const json = JSON.stringify(Object.fromEntries(values));
        try {
          await filesystem.writeFile({
            path: PREFS_FILE,
            data: json,
            directory,
            encoding,
            recursive: true,
          });
        } catch (err) {
          onError?.('Saving preferences', err);
        }
      }
    })().finally(() => {
      activeWrite = null;
    });
    return activeWrite;
  };

  const scheduleWrite = () => {
    dirty = true;
    if (!scheduled && !activeWrite) {
      scheduled = true;
      queueMicrotask(() => { void pump(); });
    }
  };

  const storage = {
    get length() { return values.size; },
    key(index) {
      const keys = [...values.keys()];
      return index >= 0 && index < keys.length ? keys[index] : null;
    },
    getItem(key) {
      const k = String(key);
      return values.has(k) ? values.get(k) : null;
    },
    setItem(key, value) {
      const k = String(key);
      const v = String(value);
      if (values.get(k) === v) return;
      values.set(k, v);
      scheduleWrite();
    },
    removeItem(key) {
      if (values.delete(String(key))) scheduleWrite();
    },
    clear() {
      if (!values.size) return;
      values.clear();
      scheduleWrite();
    },
  };

  return {
    storage,
    async init() {
      const rootEntries = await safeReaddir(filesystem, directory, ROOT_DIR);
      const hasPrefs = rootEntries.some((entry) => entry?.name === 'prefs.json');
      if (!hasPrefs) return;
      const parsed = await readJsonFile(filesystem, directory, encoding, PREFS_FILE);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string') values.set(k, v);
        }
      }
    },
    async flush() {
      if (scheduled || dirty || activeWrite) await pump();
    },
    resetInMemory() {
      values.clear();
      dirty = false;
    },
  };
}

/**
 * Creates the project & generated-app storage backend (`{ list, save, delete,
 * saveAppData, clearAll }`) backed by `aicodezero/projects` and `aicodezero/app-data`.
 */
export function createAndroidProjectBackend({ filesystem, directory, encoding, onClearAll } = {}) {
  // Per-project queue keeps saves, app-data updates, and deletes in order.
  const queues = new Map();
  const enqueue = (id, task) => {
    const prev = queues.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    const tracked = next.finally(() => {
      if (queues.get(id) === tracked) queues.delete(id);
    });
    queues.set(id, tracked);
    return next;
  };

  return {
    async list() {
      await ensureBaseDirs(filesystem, directory);
      const [projectEntries, appDataEntries] = await Promise.all([
        safeReaddir(filesystem, directory, PROJECTS_DIR),
        safeReaddir(filesystem, directory, APP_DATA_DIR),
      ]);

      const appDataMap = new Map();
      await Promise.all(appDataEntries.map(async (entry) => {
        const name = entry?.name;
        if (!name || !name.endsWith('.json')) return;
        const id = name.slice(0, -5);
        if (!ID_RE.test(id)) return;
        const data = await readJsonFile(filesystem, directory, encoding, `${APP_DATA_DIR}/${name}`);
        if (data && typeof data === 'object' && !Array.isArray(data)) appDataMap.set(id, data);
      }));

      const projects = [];
      await Promise.all(projectEntries.map(async (entry) => {
        const name = entry?.name;
        if (!name || !name.endsWith('.json')) return;
        const id = name.slice(0, -5);
        if (!ID_RE.test(id)) return;
        const row = await readJsonFile(filesystem, directory, encoding, `${PROJECTS_DIR}/${name}`);
        if (!row || typeof row !== 'object' || typeof row.id !== 'string') return;
        const appData = appDataMap.get(row.id) || null;
        appDataMap.delete(row.id);
        projects.push({ row, appData });
      }));

      return { projects, orphanAppData: Object.fromEntries(appDataMap) };
    },

    save(row) {
      assertValidId(row?.id);
      return enqueue(row.id, () => filesystem.writeFile({
        path: `${PROJECTS_DIR}/${row.id}.json`,
        data: JSON.stringify(row),
        directory,
        encoding,
        recursive: true,
      }));
    },

    delete(id) {
      assertValidId(id);
      return enqueue(id, () => deleteIfExists(filesystem, directory, `${PROJECTS_DIR}/${id}.json`));
    },

    saveAppData(id, map) {
      assertValidId(id);
      return enqueue(id, () => (map === null
        ? deleteIfExists(filesystem, directory, `${APP_DATA_DIR}/${id}.json`)
        : filesystem.writeFile({
            path: `${APP_DATA_DIR}/${id}.json`,
            data: JSON.stringify(map),
            directory,
            encoding,
            recursive: true,
          })));
    },

    async clearAll() {
      await Promise.allSettled([...queues.values()]);
      await onClearAll?.();
      try {
        await filesystem.rmdir({ path: ROOT_DIR, directory, recursive: true });
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
      }
      await ensureBaseDirs(filesystem, directory);
    },
  };
}

/**
 * Creates the content-addressed blob store backend backed by `aicodezero/blobs/<sha256>`.
 */
export function createAndroidBlobBackend({ filesystem, directory } = {}) {
  const known = new Set();
  let knownLoaded = false;

  const ensureKnown = async () => {
    if (knownLoaded) return;
    const entries = await safeReaddir(filesystem, directory, BLOBS_DIR);
    for (const entry of entries) {
      if (entry?.name && HASH_RE.test(entry.name)) known.add(entry.name);
    }
    knownLoaded = true;
  };

  return {
    async put(_projectId, entries) {
      await ensureKnown();
      const missing = entries.filter(({ hash }) => HASH_RE.test(hash) && !known.has(hash));
      for (const { hash, bytes } of missing) {
        await filesystem.writeFile({
          path: `${BLOBS_DIR}/${hash}`,
          data: bytesToBase64(bytes),
          directory,
          recursive: true,
        });
        known.add(hash);
      }
    },

    async get(hashes) {
      const out = [];
      for (const hash of hashes) {
        if (!HASH_RE.test(hash)) continue;
        try {
          const { data } = await filesystem.readFile({ path: `${BLOBS_DIR}/${hash}`, directory });
          if (typeof data !== 'string') continue;
          known.add(hash);
          out.push({ hash, bytes: base64ToBytes(data) });
        } catch (err) {
          if (!isNotFoundError(err)) throw err;
        }
      }
      return out;
    },

    resetKnown() {
      known.clear();
      knownLoaded = false;
    },
  };
}

/**
 * Initializes Android Directory.Data storage and wires it into config.js,
 * blobStore.js, desktop.js, and (best-effort) window.localStorage.
 */
export async function installAndroidStorage({ onError } = {}) {
  const [
    { Filesystem, Directory, Encoding },
    { setLocalPrefsStorage },
    { setAndroidBlobBackend },
    { setProjectStoreBackend },
  ] = await Promise.all([
    import('@capacitor/filesystem'),
    import('./config.js'),
    import('./blobStore.js'),
    import('./desktop.js'),
  ]);

  const directory = Directory.Data;
  const encoding = Encoding.UTF8;

  const prefs = createAndroidPrefsStorage({ filesystem: Filesystem, directory, encoding, onError });
  await prefs.init();

  setLocalPrefsStorage(prefs.storage);
  if (typeof window !== 'undefined') {
    try {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get: () => prefs.storage,
      });
    } catch {
      // Some WebViews mark window.localStorage non-configurable; safeStorage('local') still uses prefs.storage.
    }
  }

  const blobs = createAndroidBlobBackend({ filesystem: Filesystem, directory });
  setAndroidBlobBackend(blobs);

  const projects = createAndroidProjectBackend({
    filesystem: Filesystem,
    directory,
    encoding,
    onClearAll: async () => {
      await prefs.flush();
      prefs.resetInMemory();
      blobs.resetKnown();
    },
  });
  setProjectStoreBackend(projects);
}
