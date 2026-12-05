// The Cloudflare Worker's per-visitor Unsplash search counts
// (worker/unsplashLimitsStore.js), run against an in-memory stand-in for the
// Durable Object's storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createUnsplashLimitsStore } from '../worker/unsplashLimitsStore.js';

// The parts of the Durable Object storage API the store uses.
const memoryStorage = () => {
  const data = new Map();
  return {
    data,
    async list() { return new Map([...data].map(([k, v]) => [k, structuredClone(v)])); },
    async put(key, value) { data.set(key, structuredClone(value)); },
    async delete(keys) { for (const k of [].concat(keys)) data.delete(k); },
  };
};

test('Unsplash searches are limited per visitor per hour, across restarts', async () => {
  let clock = Date.UTC(2026, 10, 17, 10);
  const storage = memoryStorage();
  const store = createUnsplashLimitsStore(storage, { now: () => clock, perHour: 2 });
  assert.equal(await store.allow('v1'), true);
  assert.equal(await store.allow('v1'), true);
  const restarted = createUnsplashLimitsStore(storage, { now: () => clock, perHour: 2 });
  assert.equal(await restarted.allow('v1'), false);
  assert.equal(await restarted.allow('v2'), true);
  clock += 3_600_000;
  assert.equal(await restarted.allow('v1'), true);
});

test('a restart deletes counts whose hour is over, and anything else stored', async () => {
  let clock = Date.UTC(2026, 10, 17, 10);
  const storage = memoryStorage();
  await createUnsplashLimitsStore(storage, { now: () => clock, perHour: 2 }).allow('old');
  storage.data.set('stray', { start: clock });
  clock += 3_600_000;
  await createUnsplashLimitsStore(storage, { now: () => clock, perHour: 2 }).allow('new');
  assert.deepEqual([...storage.data.keys()], ['u:new']);
});

test('no limit when perHour is 0', async () => {
  const store = createUnsplashLimitsStore(memoryStorage(), { perHour: 0 });
  for (let i = 0; i < 5; i += 1) assert.equal(await store.allow('v1'), true);
});

test('a prefix keeps another limit’s counts (moderation checks) under its own keys', async () => {
  const storage = memoryStorage();
  const store = createUnsplashLimitsStore(storage, { perHour: 1, prefix: 'm:' });
  assert.equal(await store.allow('v'), true);
  assert.equal(await store.allow('v'), false);
  assert.deepEqual([...(await storage.list()).keys()], ['m:v']);
  const restarted = createUnsplashLimitsStore(storage, { perHour: 1, prefix: 'm:' });
  assert.equal(await restarted.allow('v'), false, 'the saved count survives a restart');
});

test('minIntervalMs enforces a per-visitor cooldown and check() distinguishes cooldown vs hourly', async () => {
  let clock = Date.UTC(2026, 10, 17, 10);
  const storage = memoryStorage();
  const store = createUnsplashLimitsStore(storage, { now: () => clock, perHour: 2, minIntervalMs: 10_000, prefix: 'a:' });
  assert.deepEqual(await store.check('v1'), { allowed: true });
  clock += 3_000;
  const cd = await store.check('v1');
  assert.equal(cd.allowed, false);
  assert.equal(cd.reason, 'cooldown');
  assert.equal(cd.retryAfterSeconds, 7);

  // Another visitor is unaffected, and v1 survives a DO restart.
  assert.deepEqual(await store.check('v2'), { allowed: true });
  const restarted = createUnsplashLimitsStore(storage, { now: () => clock, perHour: 2, minIntervalMs: 10_000, prefix: 'a:' });
  assert.equal((await restarted.check('v1')).reason, 'cooldown');

  clock += 7_000;
  assert.deepEqual(await restarted.check('v1'), { allowed: true });
  clock += 10_000;
  const hourly = await restarted.check('v1');
  assert.equal(hourly.allowed, false);
  assert.equal(hourly.reason, 'hourly');
  assert.ok(hourly.retryAfterSeconds > 0);
});
