import { safeStorage } from '../config.js';
import { logError, logWarn } from '../errorLog.js';
import { onProjectStoreChange } from '../desktop.js';
import { readProjectRows, writeProjectRows } from '../projectsStorage.js';
import { loadPreviewStorage, savePreviewStorage } from '../previewStorage.js';
import { ensureBlobs, blobBytes, putBlobs } from '../blobStore.js';
import { sha256Hex } from '../codebase/hash.js';
import { driveSyncAvailable } from './config.js';
import { getDriveToken, requestDriveToken, requestAccountDriveToken, revokeDriveToken, forgetDriveToken, hasDriveAccount } from './auth.js';

export { DRIVE_SCOPE, setDriveAccountTokenGetter } from './auth.js';
import { createDriveApi } from './api.js';
import { createDriveSync } from './sync.js';

// Google Drive sync for the browser version, wired to the real project store
// (sync.js has the logic). Settings → Data turns it on; App starts it on load.

const STATE_KEY = 'aicodezero-drive-sync';

const api = createDriveApi({ getToken: getDriveToken, onUnauthorized: forgetDriveToken });

const persist = {
  load() {
    try { return JSON.parse(safeStorage('local')?.getItem(STATE_KEY) || 'null'); } catch { return null; }
  },
  save(state) {
    try {
      if (state.enabled) safeStorage('local')?.setItem(STATE_KEY, JSON.stringify(state));
      else safeStorage('local')?.removeItem(STATE_KEY);
    } catch (err) {
      logWarn('Could not save the Google Drive sync state', err);
    }
  },
};

const store = {
  readRows: readProjectRows,
  writeRows: writeProjectRows,
  readAppData: loadPreviewStorage,
  writeAppData: savePreviewStorage,
  onChange: onProjectStoreChange,
};

const blobs = {
  async read(projectId, hashes) {
    await ensureBlobs(projectId, hashes);
    const found = new Map();
    for (const hash of hashes) {
      const bytes = blobBytes(hash);
      if (bytes) found.set(hash, bytes);
    }
    return found;
  },
  write: (projectId, entries) => putBlobs(projectId, entries),
};

// Two tabs syncing at once would upload the same changes twice.
const withLock = (task) => (typeof navigator !== 'undefined' && navigator.locks
  ? navigator.locks.request('aicodezero-drive-sync', task)
  : task());

const engine = createDriveSync({
  api, store, blobs, persist, hash: sha256Hex, withLock,
  log: { error: logError, warn: logWarn },
});

// Coming back to the tab picks up what other browsers synced meanwhile, at
// most this often.
const REFOCUS_SYNC_MS = 2 * 60 * 1000;
let lastFullSync = 0;
let watchingFocus = false;
const syncAll = () => {
  lastFullSync = Date.now();
  return engine.syncNow();
};
function watchFocus() {
  if (watchingFocus || typeof document === 'undefined') return;
  watchingFocus = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !engine.enabled) return;
    if (engine.status.state === 'paused' || Date.now() - lastFullSync < REFOCUS_SYNC_MS) return;
    syncAll();
  });
}

export const driveSync = {
  available: driveSyncAvailable,
  get status() { return engine.status; },
  get email() { return engine.email; },
  get enabled() { return engine.enabled; },
  onStatus: (listener) => engine.onStatus(listener),
  onPulled: (listener) => engine.onPulled(listener),

  /** On app load: resumes sync if it was turned on. */
  start() {
    if (!driveSyncAvailable()) return Promise.resolve();
    watchFocus();
    lastFullSync = Date.now();
    return engine.start();
  },

  /** Settings → Data → Connect (from a click: opens Google's sign-in). */
  async connect() {
    await requestDriveToken();
    const { email } = await api.about();
    watchFocus();
    lastFullSync = Date.now();
    await engine.connect(email);
  },

  /** True when the AI Code Zero account's Google sign-in already allows Drive. */
  get accountReady() { return hasDriveAccount(); },

  /**
   * Turns sync on with the account's Google sign-in: no popup, so it can run
   * on its own after the sign-in redirect comes back.
   */
  async connectWithAccount() {
    await requestAccountDriveToken();
    const { email } = await api.about();
    watchFocus();
    lastFullSync = Date.now();
    await engine.connect(email);
  },

  /** Reconnect after the sign-in expired (from a click). */
  async reconnect() {
    await requestDriveToken({ hint: engine.email });
    const { email } = await api.about();
    if (engine.email && email && email !== engine.email) {
      await revokeDriveToken();
      throw new Error(`Sync is connected to ${engine.email}, but you signed in as ${email}. Reconnect with ${engine.email}, or disconnect and connect the other account.`);
    }
    await syncAll();
  },

  syncNow: syncAll,

  /** Turns sync off and signs out of Google. Files on Drive stay. */
  async disconnect() {
    await engine.disconnect();
    await revokeDriveToken();
  },
};
