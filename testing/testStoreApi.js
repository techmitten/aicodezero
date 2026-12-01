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
const get = (path) => new Request(`${BASE}${path}`);
const post = (body, { origin = null } = {}) => new Request(`${BASE}/api/store/reviews`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const setup = ({ moderate = async () => ({ allowed: true }) } = {}) => {
  const db = fakeD1();
  const checked = [];
  const api = createStoreApi({
    slugs: SLUGS,
    moderate: async (text) => {
      checked.push(text);
      return moderate(text);
    },
  });
  const call = (request, visitor = '203.0.113.5') => api(request, {}, { db, visitor });
  return { db, api, call, checked };
};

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

test('posting, reading back, and one review per visitor', async () => {
  const { call, checked, db } = setup();
  let response = await call(post(review()));
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.review.rating, 5);
  assert.equal(checked[0], 'Ada\n\nGreat flippers!');

  // The address itself is never stored.
  const row = db.sqlite.prepare('SELECT visitor_hash FROM store_reviews').get();
  assert.equal(row.visitor_hash, await visitorHash('203.0.113.5'));
  assert.ok(!row.visitor_hash.includes('203.0.113.5'));

  await call(post(review({ name: 'Bo', rating: 3, body: '' })), '198.51.100.7');
  await call(post(review({ app: 'shooter', rating: 1 })), '198.51.100.7');

  response = await call(get('/api/store/reviews?app=pinball-hero'));
  let body = await response.json();
  assert.equal(body.count, 2);
  assert.equal(body.average, 4);
  assert.deepEqual(body.histogram, [0, 0, 1, 0, 1]);
  assert.deepEqual(body.reviews.map((r) => r.name).sort(), ['Ada', 'Bo']);
  assert.equal(body.mine.name, 'Ada');
  assert.equal(body.reviews[0].visitor_hash, undefined);

  // Writing again replaces the visitor's review (once the short pause is over).
  db.sqlite.exec("UPDATE store_reviews SET updated_at = datetime('now', '-2 minutes')");
  response = await call(post(review({ rating: 4, body: 'Changed my mind' })));
  assert.equal(response.status, 200);
  body = await (await call(get('/api/store/reviews?app=pinball-hero'))).json();
  assert.equal(body.count, 2);
  assert.equal(body.mine.body, 'Changed my mind');

  // But not straight away.
  response = await call(post(review({ rating: 2 })));
  assert.equal(response.status, 429);

  const ratings = await (await call(get('/api/store/ratings'))).json();
  assert.deepEqual(ratings.ratings, { 'pinball-hero': { average: 3.5, count: 2 }, shooter: { average: 1, count: 1 } });
});

test('hidden reviews are left out, and stay hidden when edited', async () => {
  const { call, db } = setup();
  await call(post(review()));
  await call(post(review({ name: 'Bo', rating: 1 })), '198.51.100.7');
  db.sqlite.exec("UPDATE store_reviews SET hidden = 1, updated_at = datetime('now', '-2 minutes') WHERE name = 'Bo'");
  let body = await (await call(get('/api/store/reviews?app=pinball-hero'))).json();
  assert.equal(body.count, 1);
  assert.deepEqual(body.reviews.map((r) => r.name), ['Ada']);

  await call(post(review({ name: 'Bo', rating: 2 })), '198.51.100.7');
  body = await (await call(get('/api/store/reviews?app=pinball-hero'), '198.51.100.7')).json();
  assert.equal(body.count, 1);
  assert.equal(body.mine.hidden, true);
  const ratings = await (await call(get('/api/store/ratings'))).json();
  assert.deepEqual(ratings.ratings['pinball-hero'], { average: 5, count: 1 });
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
  const api = createStoreApi({ slugs: SLUGS });
  response = await api(post(review()), {}, { db: fakeD1(), visitor: '1.2.3.4' });
  assert.equal(response.status, 502);
});

test('the default check uses the moderation policy', async () => {
  const flagged = { categories: { harassment: true }, category_scores: { harassment: 0.9 } };
  const clean = { categories: { violence: true }, category_scores: {} };
  const answer = (result) => async () => new Response(JSON.stringify({ results: [result] }), { status: 200 });
  assert.deepEqual(await checkTextWithKey('k', 'hi', { fetch: answer(flagged) }), { allowed: false, categories: ['harassment'] });
  assert.deepEqual(await checkTextWithKey('k', 'hi', { fetch: answer(clean) }), { allowed: true, categories: [] });
  const api = createStoreApi({ slugs: SLUGS, fetch: answer(flagged) });
  const response = await api(post(review()), { OPENAI_MODERATION_API_KEY: 'k' }, { db: fakeD1(), visitor: '1.2.3.4' });
  assert.equal(response.status, 422);
});

test('rate limit, bad requests, other sites', async () => {
  const { call, db } = setup();
  for (let i = 0; i < REVIEW_WRITES_PER_HOUR; i += 1) {
    db.sqlite.prepare("INSERT INTO store_reviews (app_slug, visitor_hash, name, rating) VALUES (?, ?, 'x', 3)")
      .run(`app-${i}`, await visitorHash('203.0.113.5'));
  }
  let response = await call(post(review()));
  assert.equal(response.status, 429);
  assert.equal((await call(post(review()), '198.51.100.9')).status, 200);

  assert.equal((await call(post('{nope'), '198.51.100.10')).status, 400);
  assert.equal((await call(post(review({ rating: 9 })), '198.51.100.10')).status, 400);
  assert.equal((await call(post(review(), { origin: 'https://evil.example' }), '198.51.100.10')).status, 403);
  assert.equal((await call(post(review(), { origin: BASE }), '198.51.100.11')).status, 200);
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

  assert.equal((await api(new Request('appblips://app/api/store/admin'), {})).status, 404);
  const offline = createAppStoreApi({ fetch: async () => { throw new TypeError('fetch failed'); } });
  response = await offline(new Request('appblips://app/api/store/ratings'), {});
  assert.equal(response.status, 502);
  const garbage = createAppStoreApi({ fetch: async () => new Response('<html>', { status: 200 }) });
  assert.equal((await garbage(new Request('appblips://app/api/store/ratings'), {})).status, 502);
});
