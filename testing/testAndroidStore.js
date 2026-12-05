// Tests for src/lib/androidStore.js using an in-memory Capacitor Filesystem stub.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createAndroidBlobBackend,
  createAndroidPrefsStorage,
  createAndroidProjectBackend,
} from '../src/lib/androidStore.js';
import { sha256Hex, toBytes } from '../src/lib/codebase/hash.js';

const DIRECTORY = 'DATA';
const ENCODING = 'utf8';

function createFakeFilesystem() {
  const files = new Map(); // path -> string (utf8 text or base64)
  const dirs = new Set(['']);
  let writeCount = 0;

  const ensureDir = (dirPath) => {
    const parts = dirPath.split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      dirs.add(cur);
    }
  };

  return {
    files,
    dirs,
    get writeCount() { return writeCount; },
    resetWriteCount() { writeCount = 0; },

    async mkdir({ path, recursive }) {
      if (!recursive) {
        const parent = path.split('/').slice(0, -1).join('/');
        if (parent && !dirs.has(parent)) throw new Error('Parent directory does not exist');
      }
      ensureDir(path);
    },

    async readdir({ path }) {
      const prefix = path ? `${path}/` : '';
      if (path && !dirs.has(path)) throw new Error('Folder does not exist');
      const seen = new Map();
      for (const filePath of files.keys()) {
        if (!filePath.startsWith(prefix)) continue;
        const rest = filePath.slice(prefix.length);
        const slash = rest.indexOf('/');
        if (slash === -1) seen.set(rest, { name: rest, type: 'file' });
        else {
          const dirName = rest.slice(0, slash);
          if (!seen.has(dirName)) seen.set(dirName, { name: dirName, type: 'directory' });
        }
      }
      for (const dirPath of dirs) {
        if (!dirPath.startsWith(prefix) || dirPath === path) continue;
        const rest = dirPath.slice(prefix.length);
        if (!rest.includes('/')) seen.set(rest, { name: rest, type: 'directory' });
      }
      return { files: [...seen.values()] };
    },

    async readFile({ path }) {
      if (!files.has(path)) throw new Error('File does not exist');
      return { data: files.get(path) };
    },

    async writeFile({ path, data, recursive }) {
      const parent = path.split('/').slice(0, -1).join('/');
      if (parent && !dirs.has(parent)) {
        if (!recursive) throw new Error('Parent directory does not exist');
        ensureDir(parent);
      }
      files.set(path, data);
      writeCount++;
    },

    async deleteFile({ path }) {
      if (!files.has(path)) throw new Error('File does not exist');
      files.delete(path);
    },

    async rmdir({ path, recursive }) {
      if (!dirs.has(path)) throw new Error('Folder does not exist');
      const prefix = `${path}/`;
      if (!recursive) {
        const hasChildren = [...files.keys(), ...dirs].some((p) => p.startsWith(prefix));
        if (hasChildren) throw new Error('Directory not empty');
      }
      for (const key of [...files.keys()]) {
        if (key.startsWith(prefix)) files.delete(key);
      }
      for (const dir of [...dirs]) {
        if (dir === path || dir.startsWith(prefix)) dirs.delete(dir);
      }
    },
  };
}

test('prefs storage starts empty, coalesces writes, and persists across reloads', async () => {
  const filesystem = createFakeFilesystem();
  const prefs = createAndroidPrefsStorage({ filesystem, directory: DIRECTORY, encoding: ENCODING });
  await prefs.init();
  assert.equal(prefs.storage.length, 0);
  assert.equal(prefs.storage.getItem('orion-theme'), null);

  filesystem.resetWriteCount();
  prefs.storage.setItem('orion-theme', 'dark');
  prefs.storage.setItem('orion-chat-font', 'large');
  prefs.storage.setItem('temp', '1');
  prefs.storage.removeItem('temp');
  await prefs.flush();

  assert.equal(filesystem.writeCount, 1);
  assert.equal(prefs.storage.length, 2);
  assert.equal(prefs.storage.getItem('orion-theme'), 'dark');
  assert.equal(prefs.storage.getItem('orion-chat-font'), 'large');
  assert.ok(['orion-theme', 'orion-chat-font'].includes(prefs.storage.key(0)));
  assert.equal(prefs.storage.key(5), null);

  // Fresh instance reads saved preferences back from Directory.Data.
  const reloaded = createAndroidPrefsStorage({ filesystem, directory: DIRECTORY, encoding: ENCODING });
  await reloaded.init();
  assert.equal(reloaded.storage.getItem('orion-theme'), 'dark');
  assert.equal(reloaded.storage.getItem('orion-chat-font'), 'large');

  reloaded.storage.clear();
  await reloaded.flush();
  assert.deepEqual(JSON.parse(filesystem.files.get('aicodezero/prefs.json')), {});
});

test('prefs storage ignores corrupted JSON gracefully', async () => {
  const filesystem = createFakeFilesystem();
  await filesystem.writeFile({ path: 'aicodezero/prefs.json', data: '{broken', recursive: true });
  const prefs = createAndroidPrefsStorage({ filesystem, directory: DIRECTORY, encoding: ENCODING });
  await prefs.init();
  assert.equal(prefs.storage.length, 0);
});

test('project backend saves, lists, deletes, tracks orphan appData, and clears all', async () => {
  const filesystem = createFakeFilesystem();
  const prefs = createAndroidPrefsStorage({ filesystem, directory: DIRECTORY, encoding: ENCODING });
  await prefs.init();
  const blobs = createAndroidBlobBackend({ filesystem, directory: DIRECTORY });
  const projects = createAndroidProjectBackend({
    filesystem,
    directory: DIRECTORY,
    encoding: ENCODING,
    onClearAll: async () => {
      await prefs.flush();
      prefs.resetInMemory();
      blobs.resetKnown();
    },
  });

  assert.deepEqual(await projects.list(), { projects: [], orphanAppData: {} });

  const rowA = { id: 'proj_1', name: 'Timer', updatedAt: '2026-01-01T00:00:00Z', data: { versions: [] } };
  await projects.save(rowA);
  await projects.saveAppData('proj_1', { count: '42' });
  await projects.saveAppData('draft', { unsaved: 'yes' });
  prefs.storage.setItem('orion-current-project-id', 'proj_1');
  await prefs.flush();

  const listed = await projects.list();
  assert.equal(listed.projects.length, 1);
  assert.deepEqual(listed.projects[0].row, rowA);
  assert.deepEqual(listed.projects[0].appData, { count: '42' });
  assert.deepEqual(listed.orphanAppData, { draft: { unsaved: 'yes' } });

  await projects.saveAppData('proj_1', null);
  await projects.delete('proj_1');
  const afterDelete = await projects.list();
  assert.equal(afterDelete.projects.length, 0);
  assert.deepEqual(afterDelete.orphanAppData, { draft: { unsaved: 'yes' } });

  assert.throws(() => projects.save({ id: '../escape', name: 'x', data: {} }), /Invalid project id/);
  assert.throws(() => projects.delete('../escape'), /Invalid project id/);

  await projects.clearAll();
  assert.equal(prefs.storage.length, 0);
  assert.equal(filesystem.files.has('aicodezero/prefs.json'), false);
  assert.deepEqual(await projects.list(), { projects: [], orphanAppData: {} });
});

test('blob backend stores binary and text bytes, skips duplicates, and reads back', async () => {
  const filesystem = createFakeFilesystem();
  const blobs = createAndroidBlobBackend({ filesystem, directory: DIRECTORY });

  const textBytes = toBytes('console.log("hello android");');
  const binaryBytes = new Uint8Array([0, 1, 2, 254, 255, 137, 80, 78, 71]);
  const textHash = await sha256Hex(textBytes);
  const binHash = await sha256Hex(binaryBytes);

  await blobs.put('proj_1', [
    { hash: textHash, bytes: textBytes },
    { hash: binHash, bytes: binaryBytes },
    { hash: 'not-a-sha256', bytes: textBytes },
  ]);
  assert.equal(filesystem.writeCount, 2);

  // Second put for another project skips already-stored hashes.
  await blobs.put('proj_2', [
    { hash: textHash, bytes: textBytes },
    { hash: binHash, bytes: binaryBytes },
  ]);
  assert.equal(filesystem.writeCount, 2);

  // Fresh blob backend instance reads from disk and skips missing hashes.
  const fresh = createAndroidBlobBackend({ filesystem, directory: DIRECTORY });
  const missingHash = 'a'.repeat(64);
  const found = await fresh.get([textHash, binHash, missingHash, 'invalid']);
  assert.equal(found.length, 2);
  assert.deepEqual(found.find((item) => item.hash === textHash)?.bytes, textBytes);
  assert.deepEqual(found.find((item) => item.hash === binHash)?.bytes, binaryBytes);
});
