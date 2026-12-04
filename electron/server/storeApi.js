// /api/store/*: App Store ratings and reviews.
//
// Reviews are one shared set, kept in the hosted Worker's D1 database
// (worker/migrations/0002_store_reviews.sql). Only the Worker behind
// web.aicodezero.com answers them (createStoreApi). The desktop app, the
// Android app and self-hosted servers forward every request there
// (createAppStoreApi), like content checks (moderationApi.js).
//
//   GET  /api/store/ratings              -> { ratings: { [slug]: { average, count } } }
//   GET  /api/store/reviews?app=<slug>   -> { average, count, histogram: [1★..5★],
//                                            reviews: [{ id, name, rating, body, createdAt }], mine }
//   POST /api/store/reviews { app, name, rating, body } -> { ok: true, review } (requires Clerk auth)
//   GET  /api/store/admin/reviews?status=pending|approved|rejected|all  (requires Clerk admin)
//   POST /api/store/admin/reviews { id, action: 'approve'|'reject'|'delete' } (requires Clerk admin)
//
// Reviewers and admins authenticate with Clerk (verified via CLERK_JWT_KEY /
// CLERK_SECRET_KEY). One review per app per user (writing again replaces it),
// a few writes an hour per user, and every name and text is checked with
// AI Code Zero's moderation model first. When the check can't run, the review
// isn't saved (fail closed). User IDs are stored only as a salted hash.
//
// New or edited reviews start as 'pending' until an admin approves them.
// To approve or reject via Wrangler CLI instead of the admin UI:
//   npx wrangler d1 execute appblips --remote --command "UPDATE store_reviews SET status = 'approved', hidden = 0 WHERE id = <id>"
//
// Fetch primitives only, like the other handlers.
import { verifyToken } from '@clerk/backend';
import { isForeignOrigin } from './chatProxy.js';
import { checkTextWithKey, moderationKey } from './moderationApi.js';

export const MAX_REVIEW_NAME = 40;
export const MAX_REVIEW_BODY = 1000;
export const REVIEW_WRITES_PER_HOUR = 10;
export const REVIEW_LIST_LIMIT = 50;
export const ADMIN_REVIEW_LIST_LIMIT = 100;
const ADMIN_STATUSES = new Set(['pending', 'approved', 'rejected', 'all']);
const ADMIN_ACTIONS = new Set(['approve', 'reject', 'delete']);
const MAX_BODY_BYTES = 8 * 1024;
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;

const BUSY = 'You’ve posted several reviews in the last hour. Try again later.';
const BLOCKED = 'This review may break our Terms of Use, so it wasn’t posted. Please edit it and try again.';
const UNAVAILABLE = 'Reviews can’t be posted right now. Try again in a moment.';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

// The posted review, checked: -> { app, name, rating, body } | { error }.
export function readReview(input, knownSlugs) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Invalid request.' };
  const app = typeof input.app === 'string' ? input.app : '';
  if (!SLUG_RE.test(app) || !knownSlugs.has(app)) return { error: 'That app isn’t in the App Store.' };
  const rating = input.rating;
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: 'Choose a rating from 1 to 5 stars.' };
  const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : '';
  if (!name) return { error: 'Enter the name to show with your review.' };
  if (name.length > MAX_REVIEW_NAME) return { error: `Keep your name under ${MAX_REVIEW_NAME} characters.` };
  if (input.body != null && typeof input.body !== 'string') return { error: 'Invalid request.' };
  const body = (input.body || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (body.length > MAX_REVIEW_BODY) return { error: `Keep your review under ${MAX_REVIEW_BODY} characters.` };
  return { app, name, rating, body };
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
// A visitor's address never reaches the database, only this hash.
export const visitorHash = async (visitor, salt = '') => hex(await crypto.subtle.digest(
  'SHA-256',
  new TextEncoder().encode(`aicodezero-store:${salt}:${visitor || 'unknown'}`),
));

const round1 = (n) => Math.round(n * 10) / 10;

const summary = (rows) => {
  const histogram = [0, 0, 0, 0, 0];
  for (const row of rows) {
    const rating = Number(row.rating);
    if (rating >= 1 && rating <= 5) histogram[rating - 1] += Number(row.n) || 0;
  }
  const count = histogram.reduce((a, b) => a + b, 0);
  const total = histogram.reduce((sum, n, i) => sum + n * (i + 1), 0);
  return { average: count ? round1(total / count) : 0, count, histogram };
};

const publicReview = (row) => ({
  id: Number(row.id),
  name: String(row.name),
  rating: Number(row.rating),
  body: String(row.body || ''),
  createdAt: String(row.updated_at || row.created_at || ''),
});

const adminReview = (row) => ({
  ...publicReview(row),
  app: String(row.app_slug),
  status: String(row.status || 'pending'),
  hidden: Boolean(row.hidden),
  updatedAt: String(row.updated_at || row.created_at || ''),
});

const readBearerToken = (request) => {
  const auth = request.headers.get('authorization') || '';
  return /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
};

const parseList = (value) => new Set(String(value || '').split(',').map((s) => s.trim()).filter(Boolean));

async function verifyClerkBearer(request, env) {
  const rawJwtKey = String(env?.CLERK_JWT_KEY ?? '').trim().replace(/\\n/g, '\n');
  const jwtKey = rawJwtKey.includes('-----END') ? rawJwtKey : '';
  const secretKey = String(env?.CLERK_SECRET_KEY ?? '').trim();
  if (!jwtKey && !secretKey) return { unconfigured: true };
  const token = readBearerToken(request);
  if (!token) return null;
  try {
    const payload = await verifyToken(token, {
      ...(jwtKey ? { jwtKey } : {}),
      ...(secretKey ? { secretKey } : {}),
    });
    if (!payload?.sub) return null;
    return {
      userId: String(payload.sub),
      email: typeof payload.email === 'string' ? payload.email : '',
      orgRole: typeof payload.org_role === 'string' ? payload.org_role : '',
      claims: payload,
    };
  } catch (err) {
    console.warn('[store] Clerk token verification failed:', err?.message || err);
    return null;
  }
}

async function fetchClerkPrimaryEmail(userId, secretKey, fetchImpl) {
  if (!secretKey || !userId) return '';
  try {
    const res = await fetchImpl(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, {
      headers: { authorization: `Bearer ${secretKey}` },
    });
    if (!res.ok) return '';
    const user = await res.json();
    const primary = user?.email_addresses?.find((e) => e.id === user.primary_email_address_id);
    return String(primary?.email_address || user?.email_addresses?.[0]?.email_address || '');
  } catch {
    return '';
  }
}

async function isStoreAdmin(auth, env, fetchImpl) {
  if (!auth?.userId) return false;
  if (auth.orgRole === 'org:admin') return true;
  if (auth.claims?.metadata?.role === 'admin' || auth.claims?.public_metadata?.role === 'admin') return true;
  const allowedIds = parseList(env?.STORE_ADMIN_USER_IDS);
  if (allowedIds.has(auth.userId)) return true;
  const allowedEmails = new Set([...parseList(env?.STORE_ADMIN_EMAILS)].map((e) => e.toLowerCase()));
  if (allowedEmails.size > 0) {
    let email = auth.email;
    if (!email) email = await fetchClerkPrimaryEmail(auth.userId, String(env?.CLERK_SECRET_KEY ?? '').trim(), fetchImpl);
    if (email && allowedEmails.has(email.toLowerCase())) return true;
  }
  return false;
}

// The handler for the Worker that holds the database. `slugs` is the set of
// published app slugs; `moderate(text)` -> { allowed } and throws when the
// check can't run (defaults to the OpenAI check with the Worker's key);
// `verifyAuth(request, env)` -> `{ userId, email?, orgRole?, claims? } | null`.
export function createStoreApi({ slugs, moderate = null, verifyAuth = null, fetch: fetchImpl = globalThis.fetch } = {}) {
  const knownSlugs = new Set(slugs);
  const authenticate = verifyAuth || verifyClerkBearer;
  return async function handleStoreApi(request, env, { db } = {}) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (!db) return json(503, { error: UNAVAILABLE });

    if (path === '/api/store/ratings') {
      if (request.method !== 'GET') return json(405, { error: 'Method not allowed.' });
      const { results = [] } = await db.prepare(
        "SELECT app_slug, rating, COUNT(*) AS n FROM store_reviews WHERE status = 'approved' AND hidden = 0 GROUP BY app_slug, rating",
      ).all();
      const byApp = {};
      for (const row of results) {
        if (!knownSlugs.has(row.app_slug)) continue;
        (byApp[row.app_slug] ||= []).push(row);
      }
      const ratings = {};
      for (const [slug, rows] of Object.entries(byApp)) {
        const { average, count } = summary(rows);
        ratings[slug] = { average, count };
      }
      return json(200, { ratings });
    }

    if (path === '/api/store/admin/reviews') {
      const auth = await authenticate(request, env);
      if (auth?.unconfigured) return json(503, { error: 'Clerk authentication is not configured on this server.' });
      if (!auth?.userId) return json(401, { error: 'Sign in to moderate reviews.' });
      if (!(await isStoreAdmin(auth, env, fetchImpl))) {
        return json(403, { error: 'You do not have permission to moderate reviews.' });
      }

      if (request.method === 'GET') {
        const statusParam = url.searchParams.get('status') || 'pending';
        if (!ADMIN_STATUSES.has(statusParam)) return json(400, { error: 'Invalid status filter.' });
        const countRows = await db.prepare('SELECT status, COUNT(*) AS n FROM store_reviews GROUP BY status').all();
        const counts = { pending: 0, approved: 0, rejected: 0 };
        for (const row of countRows.results || []) {
          if (row.status in counts) counts[row.status] = Number(row.n) || 0;
        }
        const listQuery = statusParam === 'all'
          ? db.prepare('SELECT id, app_slug, name, rating, body, status, hidden, created_at, updated_at FROM store_reviews ORDER BY updated_at DESC, id DESC LIMIT ?').bind(ADMIN_REVIEW_LIST_LIMIT)
          : db.prepare('SELECT id, app_slug, name, rating, body, status, hidden, created_at, updated_at FROM store_reviews WHERE status = ? ORDER BY updated_at DESC, id DESC LIMIT ?').bind(statusParam, ADMIN_REVIEW_LIST_LIMIT);
        const list = await listQuery.all();
        return json(200, { reviews: (list.results || []).map(adminReview), counts });
      }

      if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
      if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
      if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return json(413, { error: 'The request is too long.' });
      let input;
      try {
        input = await request.json();
      } catch {
        return json(400, { error: 'Invalid request.' });
      }
      const id = Number(input?.id);
      const action = typeof input?.action === 'string' ? input.action : '';
      if (!Number.isInteger(id) || id <= 0 || !ADMIN_ACTIONS.has(action)) {
        return json(400, { error: 'Invalid review moderation request.' });
      }
      if (action === 'delete') {
        const deleted = await db.prepare('DELETE FROM store_reviews WHERE id = ? RETURNING id').bind(id).first();
        if (!deleted) return json(404, { error: 'Review not found.' });
        return json(200, { ok: true, deleted: true, id: Number(deleted.id) });
      }
      const nextStatus = action === 'approve' ? 'approved' : 'rejected';
      const nextHidden = action === 'approve' ? 0 : 1;
      const updated = await db.prepare(
        "UPDATE store_reviews SET status = ?, hidden = ?, updated_at = datetime('now') WHERE id = ? RETURNING id, app_slug, name, rating, body, status, hidden, created_at, updated_at",
      ).bind(nextStatus, nextHidden, id).first();
      if (!updated) return json(404, { error: 'Review not found.' });
      return json(200, { ok: true, review: adminReview(updated) });
    }

    if (path !== '/api/store/reviews') return json(404, { error: 'Not found.' });

    if (request.method === 'GET') {
      const app = url.searchParams.get('app') || '';
      if (!knownSlugs.has(app)) return json(404, { error: 'That app isn’t in the App Store.' });
      const auth = readBearerToken(request) ? await authenticate(request, env) : null;
      const who = auth?.userId ? await visitorHash(`clerk:${auth.userId}`, env?.STORE_VISITOR_SALT) : null;
      const [counts, list, mine] = await Promise.all([
        db.prepare("SELECT rating, COUNT(*) AS n FROM store_reviews WHERE app_slug = ? AND status = 'approved' AND hidden = 0 GROUP BY rating").bind(app).all(),
        db.prepare(
          "SELECT id, name, rating, body, created_at, updated_at FROM store_reviews WHERE app_slug = ? AND status = 'approved' AND hidden = 0 ORDER BY updated_at DESC, id DESC LIMIT ?",
        ).bind(app, REVIEW_LIST_LIMIT).all(),
        who
          ? db.prepare('SELECT id, name, rating, body, created_at, updated_at, hidden, status FROM store_reviews WHERE app_slug = ? AND visitor_hash = ?').bind(app, who).first()
          : Promise.resolve(null),
      ]);
      return json(200, {
        ...summary(counts.results || []),
        reviews: (list.results || []).map(publicReview),
        mine: mine ? { ...publicReview(mine), hidden: Boolean(mine.hidden), status: String(mine.status || 'pending') } : null,
      });
    }

    if (request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    const auth = await authenticate(request, env);
    if (auth?.unconfigured) return json(503, { error: 'Review sign-in is not configured on this server.' });
    if (!auth?.userId) return json(401, { error: 'Sign in to leave a review.' });
    if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return json(413, { error: 'The review is too long.' });
    let input;
    try {
      input = await request.json();
    } catch {
      return json(400, { error: 'Invalid request.' });
    }
    const review = readReview(input, knownSlugs);
    if (review.error) return json(400, { error: review.error });

    const who = await visitorHash(`clerk:${auth.userId}`, env?.STORE_VISITOR_SALT);
    const recent = await db.prepare(
      "SELECT COUNT(*) AS n FROM store_reviews WHERE visitor_hash = ? AND updated_at > datetime('now', '-1 hour')",
    ).bind(who).first();
    if (Number(recent?.n) >= REVIEW_WRITES_PER_HOUR) return json(429, { error: BUSY });
    // Rewriting the same review only replaces one row, so it has its own
    // pace (each write costs a moderation check).
    const justSaved = await db.prepare(
      "SELECT 1 AS n FROM store_reviews WHERE app_slug = ? AND visitor_hash = ? AND updated_at > datetime('now', '-30 seconds')",
    ).bind(review.app, who).first();
    if (justSaved) return json(429, { error: 'You just saved this review. Wait a moment before changing it again.' });

    try {
      const check = moderate || ((text) => {
        const key = moderationKey(env);
        if (!key) throw new Error('no moderation key');
        return checkTextWithKey(key, text, { fetch: fetchImpl });
      });
      const result = await check(`${review.name}\n\n${review.body}`.trim());
      if (!result?.allowed) return json(422, { error: BLOCKED, blocked: true });
    } catch (err) {
      console.error('[store] the review check failed:', err?.message || err);
      return json(502, { error: UNAVAILABLE });
    }

    // Writing again replaces the visitor's review and sends it back for approval; a rejected/hidden one stays rejected.
    const saved = await db.prepare(
      `INSERT INTO store_reviews (app_slug, visitor_hash, name, rating, body, status) VALUES (?, ?, ?, ?, ?, 'pending')
       ON CONFLICT (app_slug, visitor_hash) DO UPDATE SET
         name = excluded.name,
         rating = excluded.rating,
         body = excluded.body,
         status = CASE WHEN store_reviews.status = 'rejected' OR store_reviews.hidden = 1 THEN 'rejected' ELSE 'pending' END,
         updated_at = datetime('now')
       RETURNING id, name, rating, body, status, created_at, updated_at`,
    ).bind(review.app, who, review.name, review.rating, review.body).first();
    return json(200, { ok: true, review: saved ? { ...publicReview(saved), status: String(saved.status || 'pending') } : null });
  };
}

// AI Code Zero's own apps and self-hosted servers have no reviews database:
// every request goes to the hosted server, so everyone sees the same reviews.
export const DEFAULT_STORE_URL = 'https://web.aicodezero.com';
const FORWARD_TIMEOUT_MS = 20_000;

export function createAppStoreApi({ fetch: fetchImpl = globalThis.fetch, base = DEFAULT_STORE_URL } = {}) {
  return async function handleAppStoreApi(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (path !== '/api/store/ratings' && path !== '/api/store/reviews' && path !== '/api/store/admin/reviews') {
      return json(404, { error: 'Not found.' });
    }
    if (request.method !== 'GET' && request.method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (request.method === 'POST' && isForeignOrigin(request, env)) return json(403, { error: 'Requests from other sites are not allowed.' });
    let body;
    if (request.method === 'POST') {
      try {
        body = await request.text();
      } catch {
        return json(400, { error: 'Invalid request.' });
      }
      if (body.length > MAX_BODY_BYTES) return json(413, { error: 'The review is too long.' });
    }
    // Only the app slug or admin status filter travels in the query.
    const params = new URLSearchParams();
    if (path === '/api/store/reviews') {
      const app = url.searchParams.get('app');
      if (app) params.set('app', app);
    } else if (path === '/api/store/admin/reviews') {
      const status = url.searchParams.get('status');
      if (status) params.set('status', status);
    }
    const qs = params.toString();
    const target = `${base}${path}${qs ? `?${qs}` : ''}`;
    const timeout = AbortSignal.timeout(FORWARD_TIMEOUT_MS);
    const signal = request.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([request.signal, timeout]) : timeout;
    const headers = {
      accept: 'application/json',
      ...(body != null ? { 'content-type': 'application/json' } : {}),
    };
    const auth = request.headers.get('authorization');
    if (auth) headers.authorization = auth;
    try {
      const response = await fetchImpl(target, {
        method: request.method,
        headers,
        body,
        signal,
      });
      const parsed = JSON.parse(await response.text());
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      return json(response.status, parsed);
    } catch (err) {
      if (request.signal?.aborted) throw err;
      console.error('[store] the hosted server could not be reached:', err?.message || err);
      return json(502, { error: request.method === 'POST' ? UNAVAILABLE : 'Reviews can’t be loaded right now.' });
    }
  };
}
