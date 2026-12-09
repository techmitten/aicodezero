// App Store votes for `npm run dev` (vite.config.js): the hosted Worker's
// own handler (createStoreApi) on an in-memory SQLite database with its
// migration, so votes work before anything is deployed. They start empty
// and are gone when the dev server stops.
import { readFileSync } from 'node:fs';
import { createStoreApi } from '../electron/server/storeApi.js';

const MIGRATIONS = [
  readFileSync(new URL('../worker/migrations/0004_store_votes.sql', import.meta.url), 'utf8'),
];

// The D1 calls storeApi.js makes: prepare().bind().all() / first() / run().
export function sqliteD1(DatabaseSync) {
  const sqlite = new DatabaseSync(':memory:');
  for (const sql of MIGRATIONS) sqlite.exec(sql);
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
    first: async () => sqlite.prepare(sql).get(...params) ?? null,
    run: async () => sqlite.prepare(sql).run(...params),
  });
  return { prepare: (sql) => statement(sql), sqlite };
}

// -> { handle(request, env, visitor), reset() }, or null when this Node has
// no node:sqlite (before 22.13 it needs --experimental-sqlite).
export async function createDevStoreVotes({ slugs }) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return null;
  }
  const db = sqliteD1(DatabaseSync);
  let handler = null;
  return {
    handle: (request, env, visitor) => (handler ||= createStoreApi({ slugs: slugs() }))(request, env, { db, visitor }),
    // The app list changed (store/catalog.json was edited).
    reset: () => { handler = null; },
  };
}
