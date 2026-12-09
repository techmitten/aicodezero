// /api/store/*: App Store votes.
//
// Votes are one shared set, kept in the hosted Worker's D1 database
// (worker/migrations/0004_store_votes.sql). Only the Worker behind
// web.aicodezero.com answers them (createStoreApi). The desktop app, the
// Android app and self-hosted servers forward every request there
// (createAppStoreApi), like content checks (moderationApi.js).
//
//   GET  /api/store/ratings           -> { ratings: { [slug]: { up, down } } }
//   GET  /api/store/votes?app=<slug>  -> { up, down, mine: 1 | -1 | 0 }
//   POST /api/store/votes { app, vote: 1 | -1 | 0 } -> { ok: true, up, down, mine }
//
// No account and no approval: a vote is a thumbs up or down with no text, so
// there's nothing to moderate. One vote per app per visitor (the visitor's
// address, stored only as a salted hash); voting again changes it and 0
// takes it back. A visitor can change votes a limited number of times an hour.
//
// Fetch primitives only, like the other handlers.
import { isForeignOrigin } from './chatProxy.js';

export const VOTE_WRITES_PER_HOUR = 60;
const MAX_BODY_BYTES = 1024;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;

const BUSY = 'You’ve voted a lot in the last hour. Try again later.';
const UNAVAILABLE = 'Votes can’t be saved right now. Try again in a moment.';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

// The posted vote, checked: -> { app, vote } | { error }.
export function readVote(input, knownSlugs) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Invalid request.' };
  const app = typeof input.app === 'string' ? input.app : '';
  if (!SLUG_RE.test(app) || !knownSlugs.has(app)) return { error: 'That app isn’t in the App Store.' };
  const vote = input.vote;
  if (vote !== 1 && vote !== -1 && vote !== 0) return { error: 'Vote up, down, or take your vote back.' };
  return { app, vote };
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
// A visitor's address never reaches the database, only this hash.
export const visitorHash = async (visitor, salt = '') => hex(await crypto.subtle.digest(
  'SHA-256',
  new TextEncoder().encode(`aicodezero-store:${salt}:${visitor || 'unknown'}`),
));

async function tally(db, app, who) {
  const [counts, mine] = await Promise.all([
    db.prepare('SELECT SUM(vote = 1) AS up, SUM(vote = -1) AS down FROM store_votes WHERE app_slug = ?').bind(app).first(),
    who ? db.prepare('SELECT vote FROM store_votes WHERE app_slug = ? AND visitor_hash = ?').bind(app, who).first() : null,
  ]);
  return { up: Number(counts?.up) || 0, down: Number(counts?.down) || 0, mine: Number(mine?.vote) || 0 };
}

// The handler for the Worker that holds the database. `slugs` is the set of
// published app slugs; the host passes `visitor` (the client's address).
export function createStoreApi({ slugs } = {}) {
  const knownSlugs = new Set(slugs);
  return async function handleStoreApi(request, env, { db, visitor = '' } = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (!db) return json(503, { error: UNAVAILABLE });

    if (path === '/api/store/ratings') {
      if (request.method !== 'GET') return json(405, { error: 'Method not allowed.' });
      const { results = [] } = await db.prepare(
        'SELECT app_slug, SUM(vote = 1) AS up, SUM(vote = -1) AS down FROM store_votes GROUP BY app_slug',
      ).all();
      const ratings = {};
      for (const row of results) {
        if (knownSlugs.has(row.app_slug)) ratings[row.app_slug] = { up: Number(row.up) || 0, down: Number(row.down) || 0 };
      }
      return json(200, { ratings });
    }

    if (path !== '/api/store/votes') return json(404, { error: 'Not found.' });
    const who = visitor ? await visitorHash(visitor, env?.STORE_VISITOR_SALT) : '';

    if (request.method === 'GET') {
      const app = url.searchParams.get('app') || '';
      if (!knownSlugs.has(app)) return json(404, { error: 'That app isn’t in the App Store.' });
      return json(200, await tally(db, app, who));
    }

    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    if (!who) return json(400, { error: 'Your vote couldn’t be counted.' });
    if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return json(413, { error: 'The request is too long.' });
    let input;
    try {
      input = await request.json();
    } catch {
      return json(400, { error: 'Invalid request.' });
    }
    const vote = readVote(input, knownSlugs);
    if (vote.error) return json(400, { error: vote.error });

    const recent = await db.prepare(
      "SELECT COUNT(*) AS n FROM store_votes WHERE visitor_hash = ? AND updated_at > datetime('now', '-1 hour')",
    ).bind(who).first();
    if (Number(recent?.n) >= VOTE_WRITES_PER_HOUR) return json(429, { error: BUSY });

    if (vote.vote === 0) {
      await db.prepare('DELETE FROM store_votes WHERE app_slug = ? AND visitor_hash = ?').bind(vote.app, who).run();
    } else {
      await db.prepare(
        `INSERT INTO store_votes (app_slug, visitor_hash, vote) VALUES (?, ?, ?)
         ON CONFLICT (app_slug, visitor_hash) DO UPDATE SET vote = excluded.vote, updated_at = datetime('now')`,
      ).bind(vote.app, who, vote.vote).run();
    }
    return json(200, { ok: true, ...(await tally(db, vote.app, who)) });
  };
}

// AI Code Zero's own apps and self-hosted servers have no votes database:
// every request goes to the hosted server, so everyone sees the same votes.
export const DEFAULT_STORE_URL = 'https://web.aicodezero.com';
const FORWARD_TIMEOUT_MS = 20_000;

export function createAppStoreApi({ fetch: fetchImpl = globalThis.fetch, base = DEFAULT_STORE_URL } = {}) {
  return async function handleAppStoreApi(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (path !== '/api/store/ratings' && path !== '/api/store/votes') return json(404, { error: 'Not found.' });
    if (request.method !== 'GET' && request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (request.method === 'POST' && isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    let body;
    if (request.method === 'POST') {
      try {
        body = await request.text();
      } catch {
        return json(400, { error: 'Invalid request.' });
      }
      if (body.length > MAX_BODY_BYTES) return json(413, { error: 'The request is too long.' });
    }
    // Only the app slug travels in the query.
    const app = path === '/api/store/votes' ? url.searchParams.get('app') : '';
    const target = `${base}${path}${app ? `?app=${encodeURIComponent(app)}` : ''}`;
    const timeout = AbortSignal.timeout(FORWARD_TIMEOUT_MS);
    const signal = request.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, timeout]) : timeout;
    try {
      const response = await fetchImpl(target, {
        method: request.method,
        headers: { accept: 'application/json', ...(body != null ? { 'content-type': 'application/json' } : {}) },
        body,
        signal,
      });
      const parsed = JSON.parse(await response.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      return json(response.status, parsed);
    } catch (err) {
      if (request.signal?.aborted) throw err;
      console.error('[store] the hosted server could not be reached:', err?.message || err);
      return json(502, { error: request.method === 'POST' ? UNAVAILABLE : 'Votes can’t be loaded right now.' });
    }
  };
}
