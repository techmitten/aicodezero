// worker/agentLimitsStore.js: the Agent studio's daily spend and sandboxes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentLimitsStore } from '../worker/agentLimitsStore.js';
import { memoryStorage } from './helpers/memoryStorage.js';

const DAY1 = Date.parse('2026-12-01T10:00:00Z');
const DAY2 = Date.parse('2026-12-02T00:00:01Z');

test('spend is counted per user and in total', async () => {
  const store = createAgentLimitsStore(memoryStorage(), { now: () => DAY1 });
  await store.charge('alice', 0.02);
  await store.charge('alice', 0.03);
  await store.charge('bob', 0.5);
  assert.deepEqual(await store.spent('alice'), { user: 0.05, total: 0.55 });
  assert.deepEqual(await store.spent('carol'), { user: 0, total: 0.55 });
});

test('ignores empty, negative and non-numeric charges', async () => {
  const store = createAgentLimitsStore(memoryStorage(), { now: () => DAY1 });
  await store.charge('alice', 0);
  await store.charge('alice', -1);
  await store.charge('alice', 'x');
  await store.charge('', 1);
  assert.deepEqual(await store.spent('alice'), { user: 0, total: 0 });
});

test('a new UTC day starts from zero and drops the old counts', async () => {
  let now = DAY1;
  const storage = memoryStorage();
  const store = createAgentLimitsStore(storage, { now: () => now });
  await store.charge('alice', 0.09);
  now = DAY2;
  assert.deepEqual(await store.spent('alice'), { user: 0, total: 0 });
  await store.charge('alice', 0.01);
  assert.deepEqual(await store.spent('alice'), { user: 0.01, total: 0.01 });
  assert.ok([...storage.map.keys()].every((key) => !key.includes('2026-12-01')));
});

test('each user has their own sandbox record', async () => {
  const store = createAgentLimitsStore(memoryStorage(), { now: () => DAY1 });
  await store.setSandbox('alice', { conversationId: 'c1', sandboxId: 'sbA', startedAt: DAY1, lastUsed: DAY1 });
  assert.equal(await store.sandbox('bob'), null);
  assert.equal((await store.sandbox('alice')).sandboxId, 'sbA');
  assert.deepEqual((await store.sandboxes()).map(([user, r]) => [user, r.sandboxId]), [['alice', 'sbA']]);
  assert.equal((await store.clearSandbox('alice')).sandboxId, 'sbA');
  assert.equal(await store.sandbox('alice'), null);
  assert.equal(await store.clearSandbox('alice'), null);
});
