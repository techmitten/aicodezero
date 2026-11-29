// APPBLIPS_* settings from before the AI Code Zero rename keep working.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withLegacyEnv } from '../electron/server/legacyEnv.js';

test('an old APPBLIPS_* name fills in the missing AICODEZERO_* one', () => {
  const env = withLegacyEnv({ APPBLIPS_ALLOWED_HOSTS: 'box.lan', OTHER: '1' });
  assert.equal(env.AICODEZERO_ALLOWED_HOSTS, 'box.lan');
  assert.equal(env.OTHER, '1');
});

test('the new name wins when both are set', () => {
  const env = withLegacyEnv({ APPBLIPS_DATA_DIR: '/old', AICODEZERO_DATA_DIR: '/new' });
  assert.equal(env.AICODEZERO_DATA_DIR, '/new');
});
