// Google Drive project sync engine. IndexedDB stays the working copy; Drive
// is a mirror of it that other browsers can pull from. No React and no
// browser globals: index.js wires in the real Drive client and project
// store, testing/testDriveSync.js fakes them.
//
// Layout in the user's Drive (scope drive.file: only what this app created):
//   AI Code Zero/                 folder, appProperties { aicodezero: 'root' }
//     <name> (<id>).json          one per project, appProperties
//                                 { aicodezero: 'project', projectId, updatedAt },
//                                 content { format, version, row, appData }
//     blobs/<sha256>              codebase file text/assets and gallery images,
//                                 content-addressed and shared by all projects
//
// `row` is the project row exactly as saved locally, so an imported codebase
// keeps its versions as { path: sha256 } trees and pulling one is a row write
// plus the blobs this browser doesn't have yet.
//
// Bookkeeping (persist.load/save) records, per project, the Drive file, its
// md5 when last synced, and the hash of the local content that was synced:
//   remote md5 changed  + local hash unchanged -> pull (replace local)
//   remote unchanged    + local hash changed   -> push
//   both changed                               -> keep both: the Drive copy
//                                                 is added as "Name (from Drive)"
// Nothing is ever overwritten without a copy, a file removed from Drive never
// deletes the local project, and deleting a project here moves its Drive file
// to Drive's trash.
import { validateSyncedRow, cleanAppData } from '../projectBackup.js';
import { referencedTextHashes, referencedAssetHashes } from '../codebase/versions.js';
import { HASH_RE } from '../codebase/paths.js';
import { q } from './api.js';
import { isDriveAuthRequired } from './errors.js';

export const DRIVE_FILE_FORMAT = 'aicodezero-drive-project';
export const DRIVE_FILE_VERSION = 1;
export const DRIVE_FOLDER_NAME = 'AI Code Zero';
const PROJECT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_NAME_LENGTH = 200;
const BLOB_CONCURRENCY = 4;
const decoder = new TextDecoder();

/** Every blob (codebase text/assets, gallery images) a saved row refers to. */
export function rowBlobHashes(row) {
  const data = row?.data || {};
  const hashes = new Set();
  if (data.studioMode === 'codebase') {
    for (const hash of referencedTextHashes(data.versions)) hashes.add(hash);
    for (const hash of referencedAssetHashes(data.versions)) hashes.add(hash);
  }
  for (const image of Array.isArray(data.images) ? data.images : []) hashes.add(image?.hash);
  return [...hashes].filter((hash) => typeof hash === 'string' && HASH_RE.test(hash));
}

// Readable in a Drive listing, unique by id.
const fileNameFor = (row) => `${String(row.name || 'Untitled App').replace(/[\\/]/g, '-').slice(0, 80)} (${row.id}).json`;

const time = (row) => Date.parse(row?.updatedAt || '') || 0;

async function mapLimit(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const emptyState = () => ({ enabled: false, email: '', files: {}, deleted: {}, lastSyncedAt: null });

function normalizeState(saved) {
  const state = { ...emptyState(), ...(saved && typeof saved === 'object' ? saved : {}) };
  if (!state.files || typeof state.files !== 'object') state.files = {};
  if (!state.deleted || typeof state.deleted !== 'object') state.deleted = {};
  return state;
}

/**
 * @param {object} deps
 * @param {object} deps.api      lib/googleDrive/api.js client
 * @param {object} deps.store    { readRows(), writeRows(rows), readAppData(id), writeAppData(id, map), onChange(listener) }
 * @param {object} deps.blobs    { read(projectId, hashes) -> Map<hash, Uint8Array>, write(projectId, Map) }
 * @param {object} deps.persist  { load(), save(state) } for the bookkeeping
 * @param {Function} deps.hash   async (string | Uint8Array) -> sha256 hex
 */
export function createDriveSync({
  api, store, blobs, persist, hash,
  debounceMs = 4000,
  now = () => new Date(),
  newId = () => `${Date.now()}${Math.random().toString(36).slice(2, 8)}`,
  withLock = (task) => task(),
  log = { error: () => {}, warn: () => {} },
}) {
  let state = normalizeState(persist.load());
  let status = { state: state.enabled ? 'idle' : 'off', lastSyncedAt: state.lastSyncedAt, message: '' };
  const statusListeners = new Set();
  const pulledListeners = new Set();
  const timers = new Map(); // project id -> debounce timer
  let unsubscribe = null;
  let chain = Promise.resolve();
  // Per session: the folders, and which blobs Drive already has.
  let folders = null; // { rootId, blobsId }
  let blobIndex = null; // Map<hash, fileId>
  // Pushes wait for one successful pull, so a project that already has a
  // Drive file (from another browser) is matched to it, not uploaded twice.
  let pulledOnce = false;

  const save = () => persist.save(state);
  // Another tab may have synced since: work from the latest bookkeeping.
  const reload = () => {
    const latest = normalizeState(persist.load());
    if (!latest.enabled) return false;
    state = latest;
    return true;
  };

  const setStatus = (next) => {
    status = { ...status, ...next };
    for (const listener of statusListeners) listener(status);
  };

  // Runs sync tasks one at a time (and one tab at a time, via withLock).
  // A task never throws to its caller: failures become the status.
  function run(task) {
    const result = chain.then(async () => {
      if (!state.enabled) return;
      setStatus({ state: 'syncing', message: '' });
      try {
        await withLock(async () => {
          if (!reload()) return;
          await task();
        });
        if (!state.enabled) return;
        state.lastSyncedAt = now().toISOString();
        save();
        setStatus({ state: 'idle', lastSyncedAt: state.lastSyncedAt, message: '' });
      } catch (err) {
        if (!state.enabled) return;
        if (isDriveAuthRequired(err)) {
          setStatus({ state: 'paused', message: err.message });
          return;
        }
        log.error('Google Drive sync failed', err);
        // A folder deleted from Drive: find or make it again next time.
        if (err?.status === 404) { folders = null; blobIndex = null; }
        setStatus({ state: 'error', message: err?.message || 'Google Drive sync failed.' });
      }
    });
    chain = result;
    return result;
  }

  async function ensureFolders() {
    if (folders) return folders;
    const rootId = await api.findOrCreateFolder({ name: DRIVE_FOLDER_NAME, marker: 'root' });
    const blobsId = await api.findOrCreateFolder({ name: 'blobs', parentId: rootId, marker: 'blobs' });
    folders = { rootId, blobsId };
    return folders;
  }

  async function ensureBlobIndex() {
    if (blobIndex) return blobIndex;
    const { blobsId } = await ensureFolders();
    const files = await api.listFiles(`${q(blobsId)} in parents and trashed = false`, 'id,name');
    blobIndex = new Map();
    for (const file of files) if (HASH_RE.test(file.name)) blobIndex.set(file.name, file.id);
    return blobIndex;
  }

  // The project as it would go to Drive, and the hash that says whether it
  // changed since the last sync.
  async function localEntry(id) {
    const row = store.readRows().find((r) => r.id === id);
    if (!row) return null;
    const appData = store.readAppData(id);
    const body = JSON.stringify({
      format: DRIVE_FILE_FORMAT,
      version: DRIVE_FILE_VERSION,
      row,
      appData: appData && Object.keys(appData).length ? appData : null,
    });
    return { row, body, hash: await hash(body) };
  }

  async function uploadBlobs(projectId, row) {
    const index = await ensureBlobIndex();
    const missing = rowBlobHashes(row).filter((h) => !index.has(h));
    if (!missing.length) return;
    const bytes = await blobs.read(projectId, missing);
    const lost = missing.filter((h) => !bytes.has(h));
    if (lost.length) log.warn(`${lost.length} file(s) of project ${projectId} are missing locally and were not uploaded to Google Drive`);
    const { blobsId } = await ensureFolders();
    await mapLimit([...bytes], BLOB_CONCURRENCY, async ([h, content]) => {
      const file = await api.upload({ name: h, parents: [blobsId], appProperties: { aicodezero: 'blob' }, mimeType: 'application/octet-stream', body: content });
      index.set(h, file.id);
    });
  }

  async function downloadBlobs(projectId, row) {
    const needed = rowBlobHashes(row);
    if (!needed.length) return;
    const have = await blobs.read(projectId, needed);
    const missing = needed.filter((h) => !have.has(h));
    if (!missing.length) return;
    const index = await ensureBlobIndex();
    const fetched = new Map();
    await mapLimit(missing, BLOB_CONCURRENCY, async (h) => {
      const fileId = index.get(h);
      const bytes = fileId ? await api.download(fileId) : null;
      // Drive content is untrusted: keep only bytes that match their name.
      if (bytes && (await hash(bytes)) === h) fetched.set(h, bytes);
      else log.warn(`Google Drive is missing file ${h} of project ${projectId}`);
    });
    if (fetched.size) await blobs.write(projectId, fetched);
  }

  async function pushOne(id) {
    if (!pulledOnce) return;
    const entry = await localEntry(id);
    if (!entry) return;
    const record = state.files[id];
    if (record?.hash === entry.hash) return;
    await uploadBlobs(id, entry.row);
    const { rootId } = await ensureFolders();
    const meta = {
      name: fileNameFor(entry.row),
      appProperties: { aicodezero: 'project', projectId: id, updatedAt: entry.row.updatedAt || '' },
      mimeType: 'application/json',
      body: entry.body,
    };
    // A file deleted for good from Drive (null): make a new one.
    const file = (record?.fileId && await api.upload({ id: record.fileId, ...meta }))
      || await api.upload({ ...meta, parents: [rootId] });
    state.files[id] = { fileId: file.id, md5: file.md5Checksum || '', hash: entry.hash };
    save();
  }

  async function trashOne(id) {
    const fileId = state.deleted[id];
    if (fileId) await api.trash(fileId);
    delete state.deleted[id];
    save();
  }

  // Saves a project from Drive locally; returns its hash as it is now saved.
  async function applyRemote(entry) {
    await downloadBlobs(entry.row.id, entry.row);
    const rows = store.readRows();
    const at = rows.findIndex((r) => r.id === entry.row.id);
    if (at === -1) rows.push(entry.row);
    else rows[at] = entry.row;
    store.writeRows(rows);
    store.writeAppData(entry.row.id, entry.appData || {});
    return (await localEntry(entry.row.id))?.hash || null;
  }

  async function readRemote(file) {
    const bytes = await api.download(file.id);
    if (!bytes) return null;
    let parsed;
    try { parsed = JSON.parse(decoder.decode(bytes)); } catch { return null; }
    if (!parsed || parsed.format !== DRIVE_FILE_FORMAT || parsed.version !== DRIVE_FILE_VERSION) return null;
    if (!validateSyncedRow(parsed.row) || parsed.row.id !== file.appProperties?.projectId) return null;
    return { row: parsed.row, appData: cleanAppData(parsed.appData) };
  }

  async function pull() {
    const { rootId } = await ensureFolders();
    const remote = await api.listFiles(
      `${q(rootId)} in parents and trashed = false and appProperties has { key='aicodezero' and value='project' }`,
      'id,name,md5Checksum,appProperties',
    );
    const localIds = new Set(store.readRows().map((r) => r.id));
    const seen = new Set();
    const pulled = [];
    let skipped = 0;
    for (const file of remote) {
      const id = file.appProperties?.projectId;
      if (typeof id !== 'string' || !PROJECT_ID_RE.test(id) || seen.has(id)) continue;
      seen.add(id);
      if (state.deleted[id]) continue; // deleted here, trash still pending
      const record = state.files[id];
      const remoteChanged = !record || record.fileId !== file.id || record.md5 !== (file.md5Checksum || '');
      const local = localIds.has(id) ? await localEntry(id) : null;
      if (!remoteChanged) {
        // Unchanged on Drive and gone here: deleted while sync wasn't watching.
        if (!local) {
          state.deleted[id] = file.id;
          delete state.files[id];
        }
        continue;
      }
      const entry = await readRemote(file);
      if (!entry) {
        skipped += 1;
        log.warn(`Skipped ${file.name} in Google Drive: it is not a valid AI Code Zero project`);
        continue;
      }
      const synced = (contentHash) => { state.files[id] = { fileId: file.id, md5: file.md5Checksum || '', hash: contentHash }; };
      const localChanged = local && (!record || record.hash !== local.hash);
      if (!localChanged) {
        synced(await applyRemote(entry));
        pulled.push(id);
      } else if (!record && time(entry.row) <= time(local.row)) {
        // First sync of a project both sides have, and this browser's copy is
        // at least as new: it goes up over the Drive copy.
        synced(null);
      } else {
        // Changed in both places: keep this browser's copy (pushed next) and
        // add Drive's as a separate project.
        const copyId = newId();
        const name = `${entry.row.name || 'Untitled App'} (from Drive)`.slice(0, MAX_NAME_LENGTH);
        await applyRemote({ row: { ...entry.row, id: copyId, name }, appData: entry.appData });
        synced(null);
        pulled.push(copyId);
      }
      save();
    }
    // Files gone from Drive: forget them; the local project stays and is
    // uploaded again with its next sync.
    for (const id of Object.keys(state.files)) {
      if (!seen.has(id)) delete state.files[id];
    }
    save();
    pulledOnce = true;
    if (pulled.length) for (const listener of pulledListeners) listener(pulled);
    if (skipped) log.warn(`Google Drive sync skipped ${skipped} file(s) it could not read`);
  }

  async function fullSync() {
    for (const id of Object.keys(state.deleted)) await trashOne(id);
    await pull();
    for (const row of store.readRows()) await pushOne(row.id);
  }

  function onStoreChange({ id, deleted }) {
    if (!state.enabled) return;
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (deleted) {
      const fileId = state.files[id]?.fileId;
      if (!fileId) return;
      delete state.files[id];
      state.deleted[id] = fileId;
      save();
      run(() => trashOne(id));
      return;
    }
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      run(() => pushOne(id));
    }, debounceMs));
  }

  function stopWatching() {
    unsubscribe?.();
    unsubscribe = null;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  return {
    get status() { return status; },
    get email() { return state.email; },
    get enabled() { return state.enabled; },
    onStatus(listener) {
      statusListeners.add(listener);
      listener(status);
      return () => statusListeners.delete(listener);
    },
    onPulled(listener) {
      pulledListeners.add(listener);
      return () => pulledListeners.delete(listener);
    },
    /** Starts watching the store and syncs, if sync is on. */
    start() {
      if (!state.enabled) return Promise.resolve();
      unsubscribe ||= store.onChange(onStoreChange);
      return run(fullSync);
    },
    /** Turns sync on for `email`'s Drive and runs the first sync. */
    connect(email) {
      const previous = state.email === email ? state : emptyState();
      state = { ...previous, enabled: true, email };
      folders = null;
      blobIndex = null;
      pulledOnce = false;
      save();
      setStatus({ state: 'idle', message: '' });
      return this.start();
    },
    syncNow() {
      return run(fullSync);
    },
    /** Turns sync off. Files on Drive stay. */
    async disconnect() {
      stopWatching();
      await chain;
      state = emptyState();
      save();
      folders = null;
      blobIndex = null;
      pulledOnce = false;
      setStatus({ state: 'off', lastSyncedAt: null, message: '' });
    },
  };
}
