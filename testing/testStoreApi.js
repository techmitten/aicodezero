// /api/store/* (electron/server/storeApi.js): App Store votes against a real
// SQLite database with the Worker's migration (node:sqlite behind a small
// D1-shaped adapter), and the apps' forwarding to the hosted server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  VOTE_WRITES_PER_HOUR, createAppStoreApi, createStoreApi, readVote, visitorHash,
} from '../electron/server/storeApi.js';
import { sqliteD1 } from '../scripts/devStoreVotes.js';

const SLUGS = ['pinball-hero', 'shooter'];
const BASE = 'https://web.aicodezero.com';

const setup = () => {
  const db = sqliteD1(DatabaseSync);
  const api = createStoreApi({ slugs: SLUGS });
  const call = (request, visitor = '1.1.1.1') => api(request, {}, { db, visitor });
  return { db, call };
};

const get = (path) => new Request(`${BASE}${path}`);
const vote = (app, value, { origin = null } = {}) => new Request(`${BASE}/api/store/votes`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
  body: typeof app === 'string' && value === undefined ? app : JSON.stringify({ app, vote: value }),
});

test('readVote checks every field', () => {
  const known = new Set(SLUGS);
  assert.deepEqual(readVote({ app: 'shooter', vote: 1 }, known), { app: 'shooter', vote: 1 });
  assert.deepEqual(readVote({ app: 'shooter', vote: -1 }, known), { app: 'shooter', vote: -1 });
  assert.deepEqual(readVote({ app: 'shooter', vote: 0 }, known), { app: 'shooter', vote: 0 });
  assert.ok(readVote({ app: 'shooter', vote: 2 }, known).error);
  assert.ok(readVote({ app: 'shooter', vote: '1' }, known).error);
  assert.ok(readVote({ app: 'nope', vote: 1 }, known).error);
  assert.ok(readVote(null, known).error);
  assert.ok(readVote([], known).error);
});

test('anyone can vote without signing in; one vote per visitor, changeable and removable', async () => {
  const { call, db } = setup();
  let body = await (await call(get('/api/store/votes?app=shooter'))).json();
  assert.deepEqual(body, { up: 0, down: 0, mine: 0 });

  body = await (await call(vote('shooter', 1))).json();
  assert.deepEqual(body, { ok: true, up: 1, down: 0, mine: 1 });
  // The same visitor voting again changes their vote, not the count.
  body = await (await call(vote('shooter', -1))).json();
  assert.deepEqual(body, { ok: true, up: 0, down: 1, mine: -1 });
  body = await (await call(vote('shooter', 1), '2.2.2.2')).json();
  assert.deepEqual(body, { ok: true, up: 1, down: 1, mine: 1 });
  await call(vote('pinball-hero', 1), '2.2.2.2');

  // Shown right away: no approval step.
  body = await (await call(get('/api/store/votes?app=shooter'), '3.3.3.3')).json();
  assert.deepEqual(body, { up: 1, down: 1, mine: 0 });
  body = await (await call(get('/api/store/ratings'))).json();
  assert.deepEqual(body.ratings, { shooter: { up: 1, down: 1 }, 'pinball-hero': { up: 1, down: 0 } });

  // 0 takes the vote back.
  body = await (await call(vote('shooter', 0))).json();
  assert.deepEqual(body, { ok: true, up: 1, down: 0, mine: 0 });

  // Only a hash of the address is stored.
  const rows = db.sqlite.prepare('SELECT visitor_hash FROM store_votes').all();
  assert.ok(rows.every((row) => /^[0-9a-f]{64}$/.test(row.visitor_hash)));
  assert.ok(!JSON.stringify(rows).includes('2.2.2.2'));
});

test('rate limit, bad requests, other sites', async () => {
  const { call, db } = setup();
  const who = await visitorHash('1.1.1.1');
  for (let i = 0; i < VOTE_WRITES_PER_HOUR; i += 1) {
    db.sqlite.prepare('INSERT INTO store_votes (app_slug, visitor_hash, vote) VALUES (?, ?, 1)').run(`app-${i}`, who);
  }
  assert.equal((await call(vote('shooter', 1))).status, 429);
  assert.equal((await call(vote('shooter', 1), '9.9.9.9')).status, 200);

  assert.equal((await call(vote('{nope'), '9.9.9.9')).status, 400);
  assert.equal((await call(vote('shooter', 5), '9.9.9.9')).status, 400);
  assert.equal((await call(vote('shooter', 1), '')).status, 400);
  assert.equal((await call(vote('shooter', 1, { origin: 'https://evil.example' }), '9.9.9.9')).status, 403);
  assert.equal((await call(vote('shooter', 1, { origin: BASE }), '9.9.9.9')).status, 200);
  assert.equal((await call(get('/api/store/votes?app=unknown'))).status, 404);
  assert.equal((await call(get('/api/store/reviews?app=shooter'))).status, 404);
  assert.equal((await call(new Request(`${BASE}/api/store/votes?app=shooter`, { method: 'DELETE' }))).status, 405);
  const api = createStoreApi({ slugs: SLUGS });
  assert.equal((await api(get('/api/store/ratings'), {}, { db: null })).status, 503);
});

test('the apps forward to the hosted server', async () => {
  const seen = [];
  const hosted = async (url, init) => {
    seen.push({ url, init });
    if (init.method === 'POST') return new Response(JSON.stringify({ error: 'busy' }), { status: 429 });
    return new Response(JSON.stringify({ up: 1, down: 0, mine: 0 }), { status: 200 });
  };
  const api = createAppStoreApi({ fetch: hosted });
  let response = await api(new Request('appblips://app/api/store/votes?app=shooter&x=<1>'), {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { up: 1, down: 0, mine: 0 });
  assert.equal(seen[0].url, 'https://web.aicodezero.com/api/store/votes?app=shooter');
  assert.equal(seen[0].init.headers.origin, undefined);

  const payload = JSON.stringify({ app: 'shooter', vote: 1 });
  response = await api(new Request('appblips://app/api/store/votes', { method: 'POST', body: payload }), {});
  assert.equal(response.status, 429);
  assert.equal(seen[1].init.body, payload);

  await api(new Request('appblips://app/api/store/ratings'), {});
  assert.equal(seen[2].url, 'https://web.aicodezero.com/api/store/ratings');

  assert.equal((await api(new Request('appblips://app/api/store/reviews?app=shooter'), {})).status, 404);
  assert.equal((await api(new Request('appblips://app/api/store/admin/reviews'), {})).status, 404);
  const offline = createAppStoreApi({ fetch: async () => { throw new TypeError('fetch failed'); } });
  response = await offline(new Request('appblips://app/api/store/ratings'), {});
  assert.equal(response.status, 502);
  const garbage = createAppStoreApi({ fetch: async () => new Response('<html>', { status: 200 }) });
  assert.equal((await garbage(new Request('appblips://app/api/store/ratings'), {})).status, 502);
});
