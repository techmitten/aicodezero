// /api/drive/token: swaps a Clerk session for the account's Google token
// with drive.file (electron/server/driveTokenApi.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDriveTokenApi, DRIVE_SCOPE } from '../electron/server/driveTokenApi.js';

const ENV = { CLERK_SECRET_KEY: 'sk_test_x' };
const req = (path = '/api/drive/token', init = {}) => new Request(`http://localhost${path}`, init);
const signedIn = async () => ({ userId: 'user_1' });
const signedOut = async () => null;

const clerkAnswer = (status, body) => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.authorization });
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, calls };
};

test('without CLERK_SECRET_KEY it says so', async () => {
  const handle = createDriveTokenApi({ verifyAuth: signedIn });
  const res = await handle(req(), {});
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, 'unconfigured');
});

test('only GET /api/drive/token', async () => {
  const handle = createDriveTokenApi({ verifyAuth: signedIn });
  assert.equal((await handle(req('/api/drive/other'), ENV)).status, 404);
  assert.equal((await handle(req(undefined, { method: 'POST' }), ENV)).status, 405);
});

test('signed out is 401', async () => {
  const handle = createDriveTokenApi({ verifyAuth: signedOut });
  const res = await handle(req(), ENV);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, 'signed_out');
});

test('returns the Google token that allows drive.file', async () => {
  const { fetch, calls } = clerkAnswer(200, { data: [
    { token: 'ya29.old', scopes: ['openid', 'email'] },
    { token: 'ya29.drive', scopes: ['openid', DRIVE_SCOPE], expires_at: 2_000_000_000 },
  ] });
  const handle = createDriveTokenApi({ fetch, verifyAuth: signedIn });
  const res = await handle(req(), ENV);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.token, 'ya29.drive');
  assert.equal(body.expiresAt, 2_000_000_000_000);
  assert.equal(calls[0].url, 'https://api.clerk.com/v1/users/user_1/oauth_access_tokens/oauth_google');
  assert.equal(calls[0].auth, 'Bearer sk_test_x');
});

test('a plain array answer works too', async () => {
  const { fetch } = clerkAnswer(200, [{ token: 't', scopes: `openid ${DRIVE_SCOPE}` }]);
  const res = await createDriveTokenApi({ fetch, verifyAuth: signedIn })(req(), ENV);
  assert.equal(res.status, 200);
  assert.ok((await res.json()).expiresAt > Date.now());
});

test('a Google sign-in without Drive is 403 no_drive_scope', async () => {
  const { fetch } = clerkAnswer(200, { data: [{ token: 't', scopes: ['openid'] }] });
  const res = await createDriveTokenApi({ fetch, verifyAuth: signedIn })(req(), ENV);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'no_drive_scope');
});

test('no Google sign-in is 403 no_google', async () => {
  const { fetch } = clerkAnswer(200, { data: [] });
  const res = await createDriveTokenApi({ fetch, verifyAuth: signedIn })(req(), ENV);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'no_google');
});

test('Clerk failing is 502 and leaks nothing', async () => {
  const { fetch } = clerkAnswer(500, { errors: [{ message: 'secret detail' }] });
  const res = await createDriveTokenApi({ fetch, verifyAuth: signedIn })(req(), ENV);
  assert.equal(res.status, 502);
  assert.doesNotMatch(await res.text(), /secret detail/);
});
