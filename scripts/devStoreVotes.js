// App Store reviews for `npm run dev` (vite.config.js): the hosted Worker's
// own handler (createStoreApi) on an in-memory SQLite database with its
// migration, so ratings and reviews work before anything is deployed. They
// start empty and are gone when the dev server stops.
//
// Reviews are checked like on the Worker when the .env has an
// OPENAI_MODERATION_API_KEY, and posted unchecked without one.
import { readFileSync } from 'node:fs';
import { createStoreApi } from '../electron/server/storeApi.js';
import { moderationKey } from '../electron/server/moderationApi.js';

const MIGRATIONS = [
  readFileSync(new URL('../worker/migrations/0002_store_reviews.sql', import.meta.url), 'utf8'),
  readFileSync(new URL('../worker/migrations/0003_store_reviews_status.sql', import.meta.url), 'utf8'),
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

// -> (request, env, visitor) => Response, or null when this Node has no
// node:sqlite (before 22.13 it needs --experimental-sqlite).
export async function createDevStoreReviews({ slugs }) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return null;
  }
  const db = sqliteD1(DatabaseSync);
  const allowAll = async () => ({ allowed: true });
  let handlers = null;
  const handlerFor = (env) => {
    handlers ||= { checked: createStoreApi({ slugs: slugs() }), unchecked: createStoreApi({ slugs: slugs(), moderate: allowAll }) };
    return moderationKey(env) ? handlers.checked : handlers.unchecked;
  };
  return {
    handle: (request, env, visitor) => handlerFor(env)(
      request,
      {
        ...env,
        CLERK_JWT_KEY: env?.CLERK_JWT_KEY || process.env.CLERK_JWT_KEY || '',
        CLERK_SECRET_KEY: env?.CLERK_SECRET_KEY || process.env.CLERK_SECRET_KEY || '',
        STORE_ADMIN_USER_IDS: env?.STORE_ADMIN_USER_IDS || process.env.STORE_ADMIN_USER_IDS || '',
        STORE_ADMIN_EMAILS: env?.STORE_ADMIN_EMAILS || process.env.STORE_ADMIN_EMAILS || '',
      },
      { db, visitor },
    ),
    // The app list changed (store/catalog.json was edited).
    reset: () => { handlers = null; },
  };
}
