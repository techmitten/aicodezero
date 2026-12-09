// Shared Clerk Bearer token verification for server-side API routes
// (/api/store/*, /api/drive/token). Uses @clerk/backend verifyToken with
// CLERK_JWT_KEY and/or CLERK_SECRET_KEY so the same code runs on Cloudflare
// Workers (nodejs_compat), Node (server.js / Vite), and Electron.

import { verifyToken } from '@clerk/backend';

export const readBearerToken = (request) => {
  const auth = request.headers.get('authorization') || '';
  return /^Bearer\s+/i.test(auth) ? auth.replace(/^Bearer\s+/i, '').trim() : '';
};

export async function verifyClerkBearer(request, env, { logPrefix = '[auth]' } = {}) {
  const rawJwtKey = String(env?.CLERK_JWT_KEY ?? '').trim().replace(/\\n/g, '\n');
  const jwtKey = rawJwtKey.includes('-----END') ? rawJwtKey : '';
  const secretKey = String(env?.CLERK_SECRET_KEY ?? '').trim();
  if (!jwtKey && !secretKey) return { unconfigured: true };
  const token = readBearerToken(request);
  if (!token) return null;
  try {
    const payload = await verifyToken(token, {
      ...(jwtKey ? { jwtKey } : {}),
      ...(secretKey ? { secretKey } : {}),
    });
    if (!payload?.sub) return null;
    return {
      userId: String(payload.sub),
      email: typeof payload.email === 'string' ? payload.email : '',
      orgRole: typeof payload.org_role === 'string' ? payload.org_role : '',
      claims: payload,
    };
  } catch (err) {
    console.warn(`${logPrefix} Clerk token verification failed:`, err?.message || err);
    return null;
  }
}
