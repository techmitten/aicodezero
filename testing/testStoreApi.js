// /api/store/* (electron/server/storeApi.js): App Store reviews against a real
// SQLite database with the Worker's migration (node:sqlite behind a small
// D1-shaped adapter), and the apps' forwarding to the hosted server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  MAX_REVIEW_BODY, REVIEW_WRITES_PER_HOUR, createAppStoreApi, createStoreApi, readReview, visitorHash,
} from '../electron/server/storeApi.js';
import { checkTextWithKey } from '../electron/server/moderationApi.js';
import { sqliteD1 } from '../scripts/devStoreReviews.js';

const fakeD1 = () => sqliteD1(DatabaseSync);

const SLUGS = ['pinball-hero', 'shooter'];
const BASE = 'https://web.aicodezero.com';
const USERS = {
  ada: { userId: 'user_ada', email: 'ada@example.com', orgRole: '' },
  bo: { userId: 'user_bo', email: 'bo@example.com', orgRole: '' },
  admin: { userId: 'user_admin', email: 'admin@example.com', orgRole: 'org:admin' },
};

const setup = ({
  moderate = async () => ({ allowed: true }),
  env = { STORE_ADMIN_USER_IDS: 'user_admin' },
  verifyAuth = async (request) => {
    const auth = request.headers.get('authorization') || '';
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    return USERS[token] || null;
  },
} = {}) => {
  const db = fakeD1();
  const checked = [];
  const api = createStoreApi({
    slugs: SLUGS,
    moderate: async (text) => {
      checked.push(text);
      return moderate(text);
    },
    verifyAuth,
  });
  const call = (request) => api(request, env, { db });
  return { db, api, call, checked };
};

const get = (path, token = null) => new Request(`${BASE}${path}`, {
  headers: token ? { authorization: `Bearer ${token}` } : {},
});
const post = (body, { origin = null, token = 'ada' } = {}) => new Request(`${BASE}/api/store/reviews`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    ...(origin ? { origin } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const adminGet = (status = 'pending', token = 'admin') => new Request(`${BASE}/api/store/admin/reviews?status=${status}`, {
  headers: token ? { authorization: `Bearer ${token}` } : {},
});
const adminPost = (body, token = 'admin') => new Request(`${BASE}/api/store/admin/reviews`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

const review = (extra = {}) => ({ app: 'pinball-hero', name: 'Ada', rating: 5, body: 'Great flippers!', ...extra });

test('readReview checks every field', () => {
  const known = new Set(SLUGS);
  assert.deepEqual(readReview(review({ name: '  Ada   L ', body: ' a\r\n\n\n\nb ' }), known),
    { app: 'pinball-hero', name: 'Ada L', rating: 5, body: 'a\n\nb' });
  assert.match(readReview(review({ app: 'nope' }), known).error, /isn’t in the App Store/);
  assert.match(readReview(review({ app: '../x' }), known).error, /isn’t in the App Store/);
  for (const rating of [0, 6, 4.5, '5', null]) assert.match(readReview(review({ rating }), known).error, /1 to 5/);
  assert.match(readReview(review({ name: ' ' }), known).error, /name/);
  assert.match(readReview(review({ name: 'x'.repeat(41) }), known).error, /under 40/);
  assert.match(readReview(review({ body: 'x'.repeat(MAX_REVIEW_BODY + 1) }), known).error, /under 1000/);
  assert.match(readReview(review({ body: 42 }), known).error, /Invalid/);
  assert.equal(readReview(review({ body: undefined }), known).body, '');
  assert.match(readReview([], known).error, /Invalid/);
});

test('posting requires sign-in, starts pending, and approves into public reviews', async () => {
  const { call, checked, db } = setup();
  // Unauthenticated POST is rejected.
  assert.equal((await call(post(review(), { token: null }))).status, 401);

  let response = await call(post(review()));
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.review.rating, 5);
  assert.equal(saved.review.status, 'pending');
  assert.equal(checked[0], 'Ada\n\nGreat flippers!');

  // The user ID itself is never stored raw.
  const row = db.sqlite.prepare('SELECT visitor_hash FROM store_reviews').get();
  assert.equal(row.visitor_hash, await visitorHash('clerk:user_ada'));
  assert.ok(!row.visitor_hash.includes('user_ada'));

  await call(post(review({ name: 'Bo', rating: 3, body: '' }), { token: 'bo' }));
  await call(post(review({ app: 'shooter', rating: 1 }), { token: 'bo' }));

  // Pending reviews are visible only as `mine` for the signed-in user, not publicly.
  response = await call(get('/api/store/reviews?app=pinball-hero', 'ada'));
  let body = await response.json();
  assert.equal(body.count, 0);
  assert.equal(body.reviews.length, 0);
  assert.equal(body.mine.name, 'Ada');
  assert.equal(body.mine.status, 'pending');

  // Unauthenticated GET sees mine: null.
  const anon = await (await call(get('/api/store/reviews?app=pinball-hero'))).json();
  assert.equal(anon.mine, null);

  // Approve all three pending reviews via admin API.
  const pendingList = await (await call(adminGet('pending'))).json();
  assert.equal(pendingList.counts.pending, 3);
  for (const item of pendingList.reviews) {
    const res = await call(adminPost({ id: item.id, action: 'approve' }));
    assert.equal(res.status, 200);
  }

  response = await call(get('/api/store/reviews?app=pinball-hero', 'ada'));
  body = await response.json();
  assert.equal(body.count, 2);
  assert.equal(body.average, 4);
  assert.deepEqual(body.histogram, [0, 0, 1, 0, 1]);
  assert.deepEqual(body.reviews.map((r) => r.name).sort(), ['Ada', 'Bo']);
  assert.equal(body.mine.name, 'Ada');
  assert.equal(body.mine.status, 'approved');
  assert.equal(body.reviews[0].visitor_hash, undefined);

  const ratings = await (await call(get('/api/store/ratings'))).json();
  assert.deepEqual(ratings.ratings, { 'pinball-hero': { average: 4, count: 2 }, shooter: { average: 1, count: 1 } });

  // Writing again replaces the user's review and sends it back to pending.
  db.sqlite.exec("UPDATE store_reviews SET updated_at = datetime('now', '-2 minutes')");
  response = await call(post(review({ rating: 4, body: 'Changed my mind' })));
  assert.equal(response.status, 200);
  body = await (await call(get('/api/store/reviews?app=pinball-hero', 'ada'))).json();
  assert.equal(body.count, 1);
  assert.equal(body.mine.body, 'Changed my mind');
  assert.equal(body.mine.status, 'pending');

  // But not straight away.
  response = await call(post(review({ rating: 2 })));
  assert.equal(response.status, 429);
});

test('rejected/hidden reviews are left out, and stay rejected when edited', async () => {
  const { call, db } = setup();
  await call(post(review(), { token: 'ada' }));
  await call(post(review({ name: 'Bo', rating: 1 }), { token: 'bo' }));
  const pending = await (await call(adminGet('pending'))).json();
  const ada = pending.reviews.find((r) => r.name === 'Ada');
  const bo = pending.reviews.find((r) => r.name === 'Bo');
  await call(adminPost({ id: ada.id, action: 'approve' }));
  await call(adminPost({ id: bo.id, action: 'reject' }));
  db.sqlite.exec("UPDATE store_reviews SET updated_at = datetime('now', '-2 minutes')");

  let body = await (await call(get('/api/store/reviews?app=pinball-hero', 'ada'))).json();
  assert.equal(body.count, 1);
  assert.deepEqual(body.reviews.map((r) => r.name), ['Ada']);

  await call(post(review({ name: 'Bo', rating: 2 }), { token: 'bo' }));
  body = await (await call(get('/api/store/reviews?app=pinball-hero', 'bo'))).json();
  assert.equal(body.count, 1);
  assert.equal(body.mine.hidden, true);
  assert.equal(body.mine.status, 'rejected');
  const ratings = await (await call(get('/api/store/ratings'))).json();
  assert.deepEqual(ratings.ratings['pinball-hero'], { average: 5, count: 1 });
});

test('admin review endpoints enforce Clerk auth, admin permissions, and support delete', async () => {
  const unconfigured = setup({ verifyAuth: null, env: {} });
  assert.equal((await unconfigured.call(adminGet('pending'))).status, 503);

  const { call } = setup();
  assert.equal((await call(adminGet('pending', null))).status, 401);
  assert.equal((await call(adminGet('pending', 'ada'))).status, 403);
  assert.equal((await call(adminPost({ id: 1, action: 'approve' }, 'ada'))).status, 403);

  // Email allowlist also grants admin access.
  const byEmail = setup({ env: { STORE_ADMIN_EMAILS: 'ada@example.com' } });
  assert.equal((await byEmail.call(adminGet('pending', 'ada'))).status, 200);

  await call(post(review()));
  const list = await (await call(adminGet('all'))).json();
  assert.equal(list.reviews.length, 1);
  const del = await call(adminPost({ id: list.reviews[0].id, action: 'delete' }));
  assert.equal(del.status, 200);
  assert.equal((await (await call(adminGet('all'))).json()).reviews.length, 0);
});

test('moderation blocks, and a failed check saves nothing', async () => {
  let { call, db } = setup({ moderate: async () => ({ allowed: false, categories: ['harassment'] }) });
  let response = await call(post(review()));
  assert.equal(response.status, 422);
  assert.match((await response.json()).error, /Terms of Use/);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM store_reviews').get().n, 0);

  ({ call, db } = setup({ moderate: async () => { throw new Error('timeout'); } }));
  response = await call(post(review()));
  assert.equal(response.status, 502);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM store_reviews').get().n, 0);

  // Without a moderator or a key, the default check can't run: refused.
  const api = createStoreApi({ slugs: SLUGS, verifyAuth: async () => USERS.ada });
  response = await api(post(review()), {}, { db: fakeD1() });
  assert.equal(response.status, 502);
});

test('the default check uses the moderation policy', async () => {
  const flagged = { categories: { harassment: true }, category_scores: { harassment: 0.9 } };
  const clean = { categories: { violence: true }, category_scores: {} };
  const answer = (result) => async () => new Response(JSON.stringify({ results: [result] }), { status: 200 });
  assert.deepEqual(await checkTextWithKey('k', 'hi', { fetch: answer(flagged) }), { allowed: false, categories: ['harassment'] });
  assert.deepEqual(await checkTextWithKey('k', 'hi', { fetch: answer(clean) }), { allowed: true, categories: [] });
  const api = createStoreApi({ slugs: SLUGS, fetch: answer(flagged), verifyAuth: async () => USERS.ada });
  const response = await api(post(review()), { OPENAI_MODERATION_API_KEY: 'k' }, { db: fakeD1() });
  assert.equal(response.status, 422);
});

test('rate limit, bad requests, other sites', async () => {
  const { call, db } = setup();
  for (let i = 0; i < REVIEW_WRITES_PER_HOUR; i += 1) {
    db.sqlite.prepare("INSERT INTO store_reviews (app_slug, visitor_hash, name, rating) VALUES (?, ?, 'x', 3)")
      .run(`app-${i}`, await visitorHash('clerk:user_ada'));
  }
  let response = await call(post(review()));
  assert.equal(response.status, 429);
  assert.equal((await call(post(review(), { token: 'bo' }))).status, 200);

  assert.equal((await call(post('{nope', { token: 'bo' }))).status, 400);
  assert.equal((await call(post(review({ rating: 9 }), { token: 'bo' }))).status, 400);
  assert.equal((await call(post(review(), { origin: 'https://evil.example', token: 'bo' }))).status, 403);
  assert.equal((await call(post(review(), { origin: BASE, token: 'admin' }))).status, 200);
  assert.equal((await call(get('/api/store/reviews?app=unknown'))).status, 404);
  assert.equal((await call(get('/api/store/other'))).status, 404);
  assert.equal((await call(new Request(`${BASE}/api/store/reviews?app=shooter`, { method: 'DELETE' }))).status, 405);
  const api = createStoreApi({ slugs: SLUGS });
  assert.equal((await api(get('/api/store/ratings'), {}, { db: null })).status, 503);
});

test('the apps forward to the hosted server', async () => {
  const seen = [];
  const hosted = async (url, init) => {
    seen.push({ url, init });
    if (init.method === 'POST') return new Response(JSON.stringify({ error: 'busy' }), { status: 429 });
    return new Response(JSON.stringify({ count: 1, reviews: [] }), { status: 200 });
  };
  const api = createAppStoreApi({ fetch: hosted });
  let response = await api(new Request('appblips://app/api/store/reviews?app=shooter&x=<1>'), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { count: 1, reviews: [] });
  assert.equal(seen[0].url, 'https://web.aicodezero.com/api/store/reviews?app=shooter');
  assert.equal(seen[0].init.headers.origin, undefined);

  response = await api(new Request('appblips://app/api/store/reviews', { method: 'POST', body: JSON.stringify(review()) }), {});
  assert.equal(response.status, 429);
  assert.equal(seen[1].init.body, JSON.stringify(review()));

  await api(new Request('appblips://app/api/store/ratings'), {});
  assert.equal(seen[2].url, 'https://web.aicodezero.com/api/store/ratings');

  await api(new Request('appblips://app/api/store/admin/reviews?status=pending', { headers: { authorization: 'Bearer k' } }), {});
  assert.equal(seen[3].url, 'https://web.aicodezero.com/api/store/admin/reviews?status=pending');
  assert.equal(seen[3].init.headers.authorization, 'Bearer k');

  assert.equal((await api(new Request('appblips://app/api/store/admin'), {})).status, 404);
  const offline = createAppStoreApi({ fetch: async () => { throw new TypeError('fetch failed'); } });
  response = await offline(new Request('appblips://app/api/store/ratings'), {});
  assert.equal(response.status, 502);
  const garbage = createAppStoreApi({ fetch: async () => new Response('<html>', { status: 200 }) });
  assert.equal((await garbage(new Request('appblips://app/api/store/ratings'), {})).status, 502);
});
