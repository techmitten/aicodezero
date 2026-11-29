// --- Preview Storage Manager ---
// Manages project-scoped localStorage persistence for generated apps running
// inside the origin-isolated preview iframe. The parent window persists storage
// per project under `orion-preview-storage:<projectId>` and hydrates the iframe
// on load, synchronizing mutations over postMessage. In the desktop app the
// same maps are kept on disk, next to each project (lib/desktop.js).

import { safeStorage } from './config.js';
import { usesProjectStore, createAppDataStorage, reportStorageError } from './desktop.js';

const overflowReported = new Set(); // project ids told about the 2 MB limit
import { logError, logWarn } from './errorLog.js';

const STORAGE_PREFIX = 'orion-preview-storage:';
const MAX_STORAGE_BYTES = 2 * 1024 * 1024; // 2MB quota per project
const MAX_KEY_LENGTH = 256;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const projectStore = createAppDataStorage(STORAGE_PREFIX);
const previewStore = () => (usesProjectStore() ? projectStore : safeStorage('local'));

export const getPreviewStorageKey = (projectId) => {
  return `${STORAGE_PREFIX}${projectId || 'draft'}`;
};

/**
 * Load the stored key-value pairs for a given project.
 * @param {string|null} projectId
 * @returns {Record<string, string>}
 */
export const loadPreviewStorage = (projectId) => {
  try {
    const store = previewStore();
    if (!store) return {};
    const raw = store.getItem(getPreviewStorageKey(projectId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logWarn(`Saved app data for project ${projectId || 'draft'} is not an object, ignoring it`);
      return {};
    }

    const clean = Object.create(null);
    for (const [k, v] of Object.entries(parsed)) {
      if (!FORBIDDEN_KEYS.has(k) && typeof k === 'string' && k.length <= MAX_KEY_LENGTH) {
        clean[k] = String(v ?? '');
      }
    }
    return clean;
  } catch (err) {
    logWarn(`Could not load saved app data for project ${projectId || 'draft'}`, err);
    return {};
  }
};

/**
 * Persist the given store map for a project.
 * @param {string|null} projectId
 * @param {Record<string, string>} storeMap
 * @returns {boolean}
 */
export const savePreviewStorage = (projectId, storeMap) => {
  try {
    const store = previewStore();
    if (!store) return false;

    const clean = Object.create(null);
    if (storeMap && typeof storeMap === 'object' && !Array.isArray(storeMap)) {
      for (const [k, v] of Object.entries(storeMap)) {
        if (!FORBIDDEN_KEYS.has(k) && typeof k === 'string' && k.length <= MAX_KEY_LENGTH) {
          clean[k] = String(v ?? '');
        }
      }
    }

    const serialized = JSON.stringify(clean);
    if (serialized.length > MAX_STORAGE_BYTES) {
      logError(`App data for project ${projectId || 'draft'} is over the 2MB limit (${serialized.length} chars), not saved`);
      // Once per project, so an app writing every frame doesn't flood the notice.
      if (!overflowReported.has(projectId || 'draft')) {
        overflowReported.add(projectId || 'draft');
        reportStorageError('This app stores more data than AI Code Zero keeps per project (2 MB), so its latest data is not saved. Clear its data from the preview toolbar, or ask the AI to store less.');
      }
      return false;
    }

    store.setItem(getPreviewStorageKey(projectId), serialized);
    return true;
  } catch (err) {
    logError(`Could not save app data for project ${projectId || 'draft'}`, err);
    return false;
  }
};

/**
 * Clear the preview storage for a project.
 * @param {string|null} projectId
 */
export const clearPreviewStorage = (projectId) => {
  try {
    const store = previewStore();
    store?.removeItem(getPreviewStorageKey(projectId));
  } catch (err) {
    logWarn(`Could not clear app data for project ${projectId || 'draft'}`, err);
  }
};

/**
 * Clear the preview storage of every project (used when the workspace is
 * reset, so a fresh start isn't haunted by the previous project's app data).
 */
export const clearAllPreviewStorage = () => {
  try {
    const store = previewStore();
    if (!store) return;
    const keys = [];
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key && key.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => store.removeItem(key));
  } catch (err) {
    logWarn('Could not clear the app data of every project', err);
  }
};

/**
 * Migrate preview storage from one project id to another (e.g. 'draft' -> actual project id).
 * @param {string} fromProjectId
 * @param {string} toProjectId
 */
export const migratePreviewStorage = (fromProjectId, toProjectId) => {
  const fromKey = getPreviewStorageKey(fromProjectId);
  const toKey = getPreviewStorageKey(toProjectId);
  if (fromKey === toKey) return;

  try {
    const store = previewStore();
    if (!store) return;
    const existing = store.getItem(fromKey);
    if (existing) {
      if (!store.getItem(toKey)) {
        store.setItem(toKey, existing);
      }
      store.removeItem(fromKey);
    }
  } catch (err) {
    logWarn(`Could not move app data from project ${fromProjectId || 'draft'} to ${toProjectId || 'draft'}`, err);
  }
};

/**
 * Apply a mutation from the preview iframe to an in-memory store object.
 * @param {Record<string, string>} storeObj
 * @param {string} action
 * @param {any} payload
 * @returns {boolean} true if storeObj was modified
 */
export const applyStorageChange = (storeObj, action, payload) => {
  if (!storeObj || typeof storeObj !== 'object') return false;

  if (action === 'storage_set') {
    const key = payload?.key;
    if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH) return false;
    if (FORBIDDEN_KEYS.has(key)) return false;
    storeObj[key] = String(payload?.value ?? '');
    return true;
  }

  if (action === 'storage_remove') {
    const key = payload?.key;
    if (typeof key !== 'string' || FORBIDDEN_KEYS.has(key)) return false;
    if (key in storeObj) {
      delete storeObj[key];
      return true;
    }
    return false;
  }

  if (action === 'storage_clear') {
    let changed = false;
    for (const k of Object.keys(storeObj)) {
      delete storeObj[k];
      changed = true;
    }
    return changed;
  }

  return false;
};
