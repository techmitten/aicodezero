// GET /api/drive/token: the Google access token for Drive sync, for a visitor
// who signed in to their AI Code Zero account with Google. One Google sign-in
// (through Clerk) then covers both the account and the Drive backup.
//
// The Clerk Google connection asks for drive.file in the sign-in itself
// (falling back to externalAccount.reauthorize, lib/store/auth.jsx); that
// needs the Clerk instance to use the app's own Google OAuth client, in a
// Google Cloud project with the Drive API on. Clerk keeps Google's refresh token and hands out
// a fresh access token on each call, so sync doesn't pause every hour the way
// the popup sign-in (src/lib/googleDrive/auth.js) does.
//
//   200 { token, expiresAt, email }
//   401 not signed in · 403 signed in, but not with Google, or Drive not allowed
//   503 this server has no CLERK_SECRET_KEY
//
// Fetch primitives only, like the other handlers.
import { verifyClerkBearer } from './clerkAuth.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const CLERK_API = 'https://api.clerk.com/v1';

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

const hasDriveScope = (scopes) => (Array.isArray(scopes) ? scopes : String(scopes || '').split(/[\s,]+/)).includes(DRIVE_SCOPE);

// Clerk gives expires_at in seconds; treat anything that small as seconds.
const toMs = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
};

export function createDriveTokenApi({ fetch: fetchImpl = globalThis.fetch, verifyAuth = verifyClerkBearer } = {}) {
  return async function handleDriveTokenApi(request, env) {
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path !== '/api/drive/token') return json(404, { error: 'Not found.' });
    if (request.method !== 'GET') return json(405, { error: 'Method not allowed.' });
    const secretKey = String(env?.CLERK_SECRET_KEY ?? '').trim();
    if (!secretKey) return json(503, { error: 'Google sign-in through an AI Code Zero account is not set up on this server.', code: 'unconfigured' });

    const auth = await verifyAuth(request, env, { logPrefix: '[drive]' });
    if (!auth?.userId) return json(401, { error: 'Sign in to your AI Code Zero account first.', code: 'signed_out' });

    let rows;
    try {
      const res = await fetchImpl(`${CLERK_API}/users/${encodeURIComponent(auth.userId)}/oauth_access_tokens/oauth_google`, {
        headers: { authorization: `Bearer ${secretKey}` },
      });
      if (res.status === 404 || res.status === 422) return json(403, { error: 'This account isn’t signed in with Google.', code: 'no_google' });
      if (!res.ok) throw new Error(`Clerk answered ${res.status}`);
      const body = await res.json();
      rows = Array.isArray(body) ? body : Array.isArray(body?.data) ? body.data : [];
    } catch (err) {
      console.warn('[drive] could not read the Google token from Clerk:', err?.message || err);
      return json(502, { error: 'Could not reach Google through your account. Try again in a moment.' });
    }

    if (!rows.length) return json(403, { error: 'This account isn’t signed in with Google.', code: 'no_google' });
    const row = rows.find((r) => r?.token && hasDriveScope(r.scopes));
    if (!row) return json(403, { error: 'Your Google sign-in doesn’t include Drive access yet.', code: 'no_drive_scope' });
    return json(200, {
      token: String(row.token),
      // Without an expiry, assume Google's usual hour.
      expiresAt: toMs(row.expires_at) || Date.now() + 55 * 60 * 1000,
      email: String(row.provider_user_email || row.email_address || ''),
    });
  };
}
