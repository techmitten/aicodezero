// Google Drive project sync engine (src/lib/googleDrive/sync.js) against an
// in-memory Drive and project store.
// Run: node --test testing/testDriveSync.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createDriveSync, rowBlobHashes, DRIVE_FILE_FORMAT } from '../src/lib/googleDrive/sync.js';
import { validateSyncedRow, validateBackupRow } from '../src/lib/projectBackup.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const sha = (content) => createHash('sha256').update(typeof content === 'string' ? content : Buffer.from(content)).digest('hex');
const md5 = (bytes) => createHash('md5').update(Buffer.from(bytes)).digest('hex');

// Just enough of Drive: folders, files with appProperties, md5s, trash.
function fakeDrive() {
  const files = new Map(); // id -> { id, name, parents, appProperties, mimeType, bytes, trashed }
  let next = 1;
  const calls = { upload: 0, trash: 0 };
  const put = (file) => { files.set(file.id, file); return file; };
  const matches = (file, query) => {
    if (file.trashed) return false;
    const parent = /'([^']+)' in parents/.exec(query)?.[1];
    if (parent && !file.parents?.includes(parent)) return false;
    const marker = /value=?\s*'([^']+)' }/.exec(query)?.[1];
    if (marker && file.appProperties?.aicodezero !== marker) return false;
    if (query.includes('mimeType') && file.mimeType !== 'application/vnd.google-apps.folder') return false;
    return true;
  };
  const view = (file) => ({ id: file.id, name: file.name, md5Checksum: file.bytes ? md5(file.bytes) : undefined, appProperties: { ...file.appProperties } });
  const api = {
    async listFiles(query) { return [...files.values()].filter((f) => matches(f, query)).map(view); },
    async findOrCreateFolder({ name, parentId, marker }) {
      const found = [...files.values()].find((f) => !f.trashed && f.mimeType === 'application/vnd.google-apps.folder' && f.appProperties.aicodezero === marker && (!parentId || f.parents?.includes(parentId)));
      if (found) return found.id;
      return put({ id: `f${next++}`, name, parents: parentId ? [parentId] : [], appProperties: { aicodezero: marker }, mimeType: 'application/vnd.google-apps.folder' }).id;
    },
    async upload({ id, name, parents, appProperties, mimeType, body }) {
      calls.upload += 1;
      const bytes = typeof body === 'string' ? encoder.encode(body) : body;
      if (id) {
        const file = files.get(id);
        if (!file) return null;
        Object.assign(file, { name, appProperties, bytes });
        return view(file);
      }
      return view(put({ id: `f${next++}`, name, parents, appProperties, mimeType, bytes }));
    },
    async download(id) { return files.get(id)?.bytes || null; },
    async trash(id) { calls.trash += 1; const file = files.get(id); if (file) file.trashed = true; },
  };
  const projectFiles = () => [...files.values()].filter((f) => !f.trashed && f.appProperties?.aicodezero === 'project');
  const projectJson = (projectId) => JSON.parse(decoder.decode(projectFiles().find((f) => f.appProperties.projectId === projectId).bytes));
  return { api, files, calls, projectFiles, projectJson };
}

// One browser: its rows, app data, blob store, change listeners and bookkeeping.
function fakeBrowser(drive, { rows = [], blobs = new Map() } = {}) {
  let saved = rows.map((r) => structuredClone(r));
  const appData = new Map();
  const listeners = new Set();
  let persisted = null;
  const notify = (id, deleted = false) => listeners.forEach((l) => l({ id, deleted }));
  const store = {
    readRows: () => structuredClone(saved),
    writeRows(next) {
      const before = new Map(saved.map((r) => [r.id, JSON.stringify(r)]));
      saved = structuredClone(next);
      for (const row of saved) if (before.get(row.id) !== JSON.stringify(row)) notify(row.id);
      for (const id of before.keys()) if (!saved.some((r) => r.id === id)) notify(id, true);
    },
    readAppData: (id) => appData.get(id) || {},
    writeAppData: (id, map) => { appData.set(id, map); },
    onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const sync = createDriveSync({
    api: drive.api,
    store,
    blobs: {
      async read(_id, hashes) { return new Map(hashes.filter((h) => blobs.has(h)).map((h) => [h, blobs.get(h)])); },
      async write(_id, entries) { for (const [h, b] of entries) blobs.set(h, b); },
    },
    persist: { load: () => persisted && structuredClone(persisted), save: (s) => { persisted = structuredClone(s); } },
    hash: async (content) => sha(content),
    debounceMs: 10,
  });
  return {
    sync, store, blobs, appData,
    edit(id, change) {
      store.writeRows(store.readRows().map((r) => (r.id === id ? { ...r, ...change } : r)));
    },
  };
}

const row = (id, name, updatedAt, extra = {}) => ({
  id, name, updatedAt, data: { versions: [{ files: { 'index.html': `<p>${name}</p>` } }], currentVersionIndex: 0, ...extra },
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('connecting uploads every local project, then edits are pushed after the debounce', async () => {
  const drive = fakeDrive();
  const a = fakeBrowser(drive, { rows: [row('1', 'One', '2026-01-01T00:00:00Z'), row('2', 'Two', '2026-01-02T00:00:00Z')] });
  await a.sync.connect('me@example.com');
  assert.equal(a.sync.status.state, 'idle');
  assert.deepEqual(drive.projectFiles().map((f) => f.appProperties.projectId).sort(), ['1', '2']);
  assert.equal(drive.projectJson('1').format, DRIVE_FILE_FORMAT);

  const uploads = drive.calls.upload;
  a.edit('1', { name: 'One!', updatedAt: '2026-01-03T00:00:00Z' });
  a.edit('1', { name: 'One!!', updatedAt: '2026-01-04T00:00:00Z' });
  await wait(40);
  await a.sync.syncNow();
  assert.equal(drive.calls.upload, uploads + 1, 'two quick edits make one upload');
  assert.equal(drive.projectJson('1').row.name, 'One!!');
});

test('a second browser pulls projects, including codebase blobs, and does not upload them back', async () => {
  const drive = fakeDrive();
  const text = 'export default 1;';
  const textHash = sha(text);
  const codebase = {
    id: 'cb', name: 'Codebase', updatedAt: '2026-02-01T00:00:00Z',
    data: { studioMode: 'codebase', versions: [{ tree: { 'src/main.js': textHash } }], currentVersionIndex: 0 },
  };
  const a = fakeBrowser(drive, { rows: [codebase], blobs: new Map([[textHash, encoder.encode(text)]]) });
  await a.sync.connect('me@example.com');
  const blobUploads = drive.calls.upload;

  const b = fakeBrowser(drive);
  await b.sync.connect('me@example.com');
  assert.deepEqual(b.store.readRows(), [codebase]);
  assert.equal(decoder.decode(b.blobs.get(textHash)), text);
  assert.equal(drive.calls.upload, blobUploads, 'nothing new to upload');
});

test('a newer copy on Drive replaces an unchanged local project', async () => {
  const drive = fakeDrive();
  const a = fakeBrowser(drive, { rows: [row('1', 'One', '2026-01-01T00:00:00Z')] });
  await a.sync.connect('me@example.com');
  const b = fakeBrowser(drive);
  await b.sync.connect('me@example.com');

  const pulled = [];
  b.sync.onPulled((ids) => pulled.push(...ids));
  a.edit('1', { name: 'Edited in A', updatedAt: '2026-01-05T00:00:00Z' });
  await wait(40);
  await a.sync.syncNow();
  await b.sync.syncNow();
  assert.equal(b.store.readRows()[0].name, 'Edited in A');
  assert.deepEqual(pulled, ['1']);
});

test('a project changed in both browsers keeps both copies', async () => {
  const drive = fakeDrive();
  const a = fakeBrowser(drive, { rows: [row('1', 'One', '2026-01-01T00:00:00Z')] });
  await a.sync.connect('me@example.com');
  const b = fakeBrowser(drive);
  await b.sync.connect('me@example.com');

  a.edit('1', { name: 'A version', updatedAt: '2026-01-05T00:00:00Z' });
  await wait(40);
  await a.sync.syncNow();
  // B edits while A's change is already on Drive.
  b.edit('1', { name: 'B version', updatedAt: '2026-01-06T00:00:00Z' });
  await b.sync.syncNow();

  const names = b.store.readRows().map((r) => r.name).sort();
  assert.deepEqual(names, ['A version (from Drive)', 'B version']);
  assert.equal(drive.projectJson('1').row.name, 'B version', 'B\'s copy went up over the Drive file');
  assert.equal(drive.projectFiles().length, 2, 'the copy is synced as its own project');
});

test('deleting locally trashes the Drive file; a file removed from Drive never deletes the local project', async () => {
  const drive = fakeDrive();
  const a = fakeBrowser(drive, { rows: [row('1', 'One', '2026-01-01T00:00:00Z'), row('2', 'Two', '2026-01-01T00:00:00Z')] });
  await a.sync.connect('me@example.com');

  a.store.writeRows(a.store.readRows().filter((r) => r.id !== '1'));
  await a.sync.syncNow();
  assert.deepEqual(drive.projectFiles().map((f) => f.appProperties.projectId), ['2']);
  assert.equal(drive.calls.trash, 1);

  // Removed in Drive by the user.
  drive.projectFiles()[0].trashed = true;
  await a.sync.syncNow();
  assert.deepEqual(a.store.readRows().map((r) => r.id), ['2'], 'still here');
  assert.deepEqual(drive.projectFiles().map((f) => f.appProperties.projectId), ['2'], 'and uploaded again');
});

test('malformed or mismatched files on Drive are skipped', async () => {
  const drive = fakeDrive();
  const a = fakeBrowser(drive);
  await a.sync.connect('me@example.com');
  const rootId = [...drive.files.values()].find((f) => f.appProperties.aicodezero === 'root').id;
  const add = (projectId, body) => drive.api.upload({ name: 'x.json', parents: [rootId], appProperties: { aicodezero: 'project', projectId }, mimeType: 'application/json', body });
  await add('bad1', 'not json');
  await add('bad2', JSON.stringify({ format: DRIVE_FILE_FORMAT, version: 1, row: row('other', 'X', '2026-01-01T00:00:00Z') }));
  await add('bad3', JSON.stringify({ format: DRIVE_FILE_FORMAT, version: 1, row: { id: 'bad3', name: 'X', data: { studioMode: 'codebase', versions: [{ tree: { a: 'nothash' } }] } } }));
  await add('ok', JSON.stringify({ format: DRIVE_FILE_FORMAT, version: 1, row: row('ok', 'Fine', '2026-01-01T00:00:00Z'), appData: { score: '3', __proto__x: 1 } }));
  await a.sync.syncNow();
  assert.deepEqual(a.store.readRows().map((r) => r.id), ['ok']);
  assert.deepEqual({ ...a.appData.get('ok') }, { score: '3' });
});

test('a blob whose bytes do not match its name is not stored', async () => {
  const drive = fakeDrive();
  const goodHash = sha('real');
  const a = fakeBrowser(drive, { rows: [{ id: 'cb', name: 'C', updatedAt: '2026-01-01T00:00:00Z', data: { studioMode: 'codebase', versions: [{ tree: { 'a.js': goodHash } }] } }], blobs: new Map([[goodHash, encoder.encode('real')]]) });
  await a.sync.connect('me@example.com');
  const blob = [...drive.files.values()].find((f) => f.name === goodHash);
  blob.bytes = encoder.encode('tampered');
  const b = fakeBrowser(drive);
  await b.sync.connect('me@example.com');
  assert.equal(b.blobs.has(goodHash), false);
});

test('sign-in errors pause sync instead of failing', async () => {
  const drive = fakeDrive();
  const a = fakeBrowser(drive, { rows: [row('1', 'One', '2026-01-01T00:00:00Z')] });
  const err = Object.assign(new Error('Sign in again'), { name: 'DriveAuthRequired' });
  drive.api.findOrCreateFolder = async () => { throw err; };
  await a.sync.connect('me@example.com');
  assert.equal(a.sync.status.state, 'paused');
  await a.sync.disconnect();
  assert.equal(a.sync.status.state, 'off');
  assert.equal(a.sync.enabled, false);
});

test('rowBlobHashes and validateSyncedRow cover codebases and gallery images', () => {
  const h1 = 'a'.repeat(64);
  const h2 = 'b'.repeat(64);
  const h3 = 'c'.repeat(64);
  const codebase = { id: 'x', name: 'X', data: { studioMode: 'codebase', versions: [{ tree: { 'a.js': h1 }, assets: { 'logo.png': h2 } }], images: [{ hash: h3 }, { hash: 'nope' }] } };
  assert.deepEqual(rowBlobHashes(codebase).sort(), [h1, h2, h3]);
  assert.equal(validateSyncedRow(codebase), true);
  assert.equal(validateBackupRow(codebase), false, 'backups still leave codebases out');
  assert.equal(validateSyncedRow({ ...codebase, data: { ...codebase.data, versions: [{ tree: { 'a.js': '../x' } }] } }), false);
  assert.equal(validateSyncedRow(row('y', 'Y', '2026-01-01T00:00:00Z')), true);
});
