import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleGoogleTokenApi } from '../electron/server/googleTokenApi.js';

const ENV = { GOOGLE_CLIENT_ID: 'id.apps', GOOGLE_CLIENT_SECRET: 'shh' };
const post = (body) => new Request('http://localhost/api/google/token', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const googleReplies = (status, body, seen = []) => async (url, init) => {
  seen.push({ url, params: new URLSearchParams(init.body) });
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};

test('GET says whether refresh is set up', async () => {
  const get = new Request('http://localhost/api/google/token');
  assert.deepEqual(await (await handleGoogleTokenApi(get, ENV)).json(), { refresh: true });
  assert.deepEqual(await (await handleGoogleTokenApi(get, { GOOGLE_CLIENT_ID: 'id' })).json(), { refresh: false });
});

test('POST without a secret is refused', async () => {
  const response = await handleGoogleTokenApi(post({ refreshToken: 'r' }), { GOOGLE_CLIENT_ID: 'id' });
  assert.equal(response.status, 501);
});

test('exchanges a code with the redirect URI and the secret', async () => {
  const seen = [];
  const fetch = googleReplies(200, { access_token: 'a', expires_in: 3599, refresh_token: 'r', scope: 'x' }, seen);
  const response = await handleGoogleTokenApi(post({ code: 'c', redirectUri: 'https://web.example/' }), ENV, { fetch });
  assert.deepEqual(await response.json(), { accessToken: 'a', expiresIn: 3599, refreshToken: 'r', scope: 'x' });
  const { params } = seen[0];
  assert.equal(params.get('grant_type'), 'authorization_code');
  assert.equal(params.get('code'), 'c');
  assert.equal(params.get('redirect_uri'), 'https://web.example/');
  assert.equal(params.get('client_secret'), 'shh');
});

test('refreshes an access token', async () => {
  const seen = [];
  const fetch = googleReplies(200, { access_token: 'a2', expires_in: 3600 }, seen);
  const response = await handleGoogleTokenApi(post({ refreshToken: 'r' }), ENV, { fetch });
  assert.deepEqual(await response.json(), { accessToken: 'a2', expiresIn: 3600, scope: '' });
  assert.equal(seen[0].params.get('grant_type'), 'refresh_token');
  assert.equal(seen[0].params.get('refresh_token'), 'r');
});

test('a revoked refresh token asks for a new sign-in', async () => {
  const fetch = googleReplies(400, { error: 'invalid_grant' });
  const response = await handleGoogleTokenApi(post({ refreshToken: 'r' }), ENV, { fetch });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).reauth, true);
});

test('rejects bad bodies and redirect URIs', async () => {
  const fetch = () => assert.fail('Google should not be called');
  for (const body of [{}, { code: 'c', refreshToken: 'r' }, { code: 'c' }, { code: 'c', redirectUri: 'https://web.example/x' }, { code: 'c', redirectUri: 'javascript:alert(1)' }]) {
    const response = await handleGoogleTokenApi(post(body), ENV, { fetch });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
});
