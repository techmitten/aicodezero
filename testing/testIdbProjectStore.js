// The browser project store reconnects when the browser closes its IndexedDB
// connection (site data cleared, backing-store error, an automated browser
// resetting storage) instead of failing every later save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIdbProjectBackend } from '../src/lib/idbProjectStore.js';

const later = (fn) => setTimeout(fn, 0);

// Just enough of IndexedDB for the store: put/delete on one shared map per
// store, and connections that can be closed "by the browser".
function fakeIdb() {
  const data = { rows: new Map(), appData: new Map() };
  const connections = [];
  const request = (run) => {
    const req = {};
    later(() => { req.result = run(); req.onsuccess?.(); });
    return req;
  };
  const connect = () => {
    const db = {
      closed: false,
      close() { db.closed = true; },
      transaction(stores) {
        if (db.closed) {
          const err = new Error("Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.");
          err.name = 'InvalidStateError';
          throw err;
        }
        const tx = {
          objectStore: (name) => ({
            put: (value, key) => data[name].set(key, value),
            delete: (key) => data[name].delete(key),
            getAllKeys: () => request(() => [...data[name].keys()]),
            getAll: () => request(() => [...data[name].values()]),
          }),
        };
        later(() => tx.oncomplete?.());
        void stores;
        return tx;
      },
      createObjectStore() {},
    };
    connections.push(db);
    return db;
  };
  return {
    data,
    connections,
    open: () => request(connect),
    // What the browser does: the connection stops working at once, and its
    // close event may come later (or, in this test, not before the next save).
    forceClose(db, { fireEvent = false } = {}) {
      db.closed = true;
      if (fireEvent) db.onclose?.();
    },
  };
}

test('a save after the browser closed the connection reopens the database', async () => {
  const idb = fakeIdb();
  const store = createIdbProjectBackend({ idb, storage: null });
  await store.save({ id: 'a', name: 'first' });
  assert.equal(idb.connections.length, 1);

  idb.forceClose(idb.connections[0]);
  await store.save({ id: 'a', name: 'second' });
  assert.equal(idb.connections.length, 2);
  assert.equal(idb.data.rows.get('a').name, 'second');
});

test('the close event drops the connection before the next save', async () => {
  const idb = fakeIdb();
  const store = createIdbProjectBackend({ idb, storage: null });
  await store.save({ id: 'a', name: 'first' });

  idb.forceClose(idb.connections[0], { fireEvent: true });
  await store.save({ id: 'b', name: 'other' });
  assert.equal(idb.connections.length, 2);
  assert.equal(idb.data.rows.get('b').name, 'other');
  const { projects } = await store.list();
  assert.deepEqual(projects.map((p) => p.row.id).sort(), ['a', 'b']);
});

test('another tab deleting the database closes this connection', async () => {
  const idb = fakeIdb();
  const store = createIdbProjectBackend({ idb, storage: null });
  await store.save({ id: 'a', name: 'first' });
  const [db] = idb.connections;
  db.onversionchange();
  assert.equal(db.closed, true);
  await store.save({ id: 'a', name: 'second' });
  assert.equal(idb.connections.length, 2);
});
