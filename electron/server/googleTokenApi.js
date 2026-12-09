// /api/google/token: lets Google Drive sync (src/lib/googleDrive/auth.js)
// stay signed in. Google's browser-only token flow gives an access token for
// about an hour and no refresh token, so every reopen asked the user to
// reconnect. The authorization-code flow does give a refresh token, but
// swapping a code or refreshing needs the OAuth client's secret, which can't
// live in the page. This route holds it and does only those two swaps.
//
//   GET  /api/google/token                  -> { refresh: boolean }  (is it set up here?)
//   POST /api/google/token { code, redirectUri }
//                                           -> { accessToken, expiresIn, refreshToken? }
//   POST /api/google/token { refreshToken } -> { accessToken, expiresIn }
//
// Nothing is stored: the refresh token stays in the visitor's browser and
// only passes through here when it is used. Settings: GOOGLE_CLIENT_ID (the
// same public ID the client is built with) and GOOGLE_CLIENT_SECRET. Without
// them GET says { refresh: false } and the page keeps the hourly sign-in.
// Fetch primitives only, so the Worker, server.js and the Vite dev server can
// all mount it.

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TIMEOUT_MS = 10000;
const MAX_FIELD = 2048;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

const credentials = (env = {}) => {
  const clientId = env.GOOGLE_CLIENT_ID || env.VITE_GOOGLE_CLIENT_ID || '';
  const clientSecret = env.GOOGLE_CLIENT_SECRET || '';
  return clientId && clientSecret ? { clientId, clientSecret } : null;
};

const field = (value) => (typeof value === 'string' && value.length > 0 && value.length <= MAX_FIELD ? value : '');

export async function handleGoogleTokenApi(request, env, { fetch: fetchImpl = (...args) => globalThis.fetch(...args) } = {}) {
  const creds = credentials(env);
  if (request.method === 'GET') return json({ refresh: Boolean(creds) });
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!creds) return json({ error: 'Google sign-in refresh is not set up on this server.' }, 501);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }
  const code = field(body?.code);
  const refreshToken = field(body?.refreshToken);
  if (!code === !refreshToken) return json({ error: 'Send either code or refreshToken.' }, 400);
  // The page's own root, where the sign-in popup came back to
  // (src/lib/googleDrive/authReturn.js). Google checks it against the
  // client's registered redirect URIs.
  let redirectUri = '';
  if (code) {
    try {
      const url = new URL(field(body?.redirectUri));
      if (/^https?:$/.test(url.protocol) && url.pathname === '/' && !url.search && !url.hash) redirectUri = url.href;
    } catch { /* not a URL */ }
    if (!redirectUri) return json({ error: 'Invalid redirectUri.' }, 400);
  }

  const params = new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret });
  if (code) {
    params.set('grant_type', 'authorization_code');
    params.set('code', code);
    params.set('redirect_uri', redirectUri);
  } else {
    params.set('grant_type', 'refresh_token');
    params.set('refresh_token', refreshToken);
  }

  let response;
  try {
    response = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return json({ error: 'Could not reach Google. Try again.' }, 502);
  }
  let data = null;
  try { data = await response.json(); } catch { /* not JSON */ }
  if (!response.ok || typeof data?.access_token !== 'string') {
    // invalid_grant: the refresh token was revoked or expired, or the code was
    // already used. The page asks the user to sign in again.
    if (data?.error === 'invalid_grant') return json({ error: 'Google sign-in expired.', reauth: true }, 401);
    return json({ error: `Google sign-in failed${data?.error ? ` (${data.error})` : ''}.` }, 502);
  }
  return json({
    accessToken: data.access_token,
    expiresIn: Number(data.expires_in) || 3600,
    ...(typeof data.refresh_token === 'string' ? { refreshToken: data.refresh_token } : {}),
    scope: typeof data.scope === 'string' ? data.scope : '',
  });
}
