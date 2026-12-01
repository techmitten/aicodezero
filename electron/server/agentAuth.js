// Sign-in for the Agent studio (agentApi.js). The agent runs on the hosted
// server's own Pollinations key, so each request must carry a Clerk session
// token (Google or GitHub sign-in, src/lib/agentSignIn.js), and spending is
// counted per signed-in user.
//
//   CLERK_PUBLISHABLE_KEY  pk_live_… / pk_test_…, sent to the page to load Clerk
//   CLERK_JWT_KEY          the instance's PEM public key (Clerk dashboard →
//                          API keys → JWT public key), so tokens are checked
//                          here with no request to Clerk
//   CLERK_SECRET_KEY       instead of CLERK_JWT_KEY (Clerk then fetches the key)
//
// Fetch primitives and @clerk/backend only, so server.js and the Cloudflare
// Worker can share it.
import { verifyToken } from '@clerk/backend';

const read = (env, name) => String(env?.[name] ?? '').trim();

const isCompletePem = (value) => value && (!value.includes('-----BEGIN') || value.includes('-----END'));

export const SIGN_IN_REQUIRED = 'Sign in with Google or GitHub to use the Agent.';

// The Clerk settings, or null when they are missing or don't match.
export const agentSignInConfig = (env) => {
  const publishableKey = read(env, 'CLERK_PUBLISHABLE_KEY');
  const isTest = publishableKey.startsWith('pk_test_');
  if (!isTest && !publishableKey.startsWith('pk_live_')) return null;
  // Hosts often store a PEM on one line with literal \n.
  const rawJwtKey = read(env, 'CLERK_JWT_KEY').replace(/\\n/g, '\n');
  const jwtKey = isCompletePem(rawJwtKey) ? rawJwtKey : '';
  const rawSecretKey = read(env, 'CLERK_SECRET_KEY');
  const secretKey = rawSecretKey.startsWith(isTest ? 'sk_test_' : 'sk_live_') ? rawSecretKey : '';
  if (!jwtKey && !secretKey) return null;
  return { publishableKey, ...(jwtKey ? { jwtKey } : { secretKey }) };
};

// { user } (the Clerk user id) or { refused } (send 401). Tokens must be
// signed by the instance's key, unexpired, and issued to this page's origin.
export async function checkAgentSignIn(request, env, { verify = verifyToken } = {}) {
  const config = agentSignInConfig(env);
  if (!config) return { refused: SIGN_IN_REQUIRED };
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return { refused: SIGN_IN_REQUIRED };
  let origin = '';
  try { origin = new URL(request.url).origin; } catch { /* no origin */ }
  const authorizedParties = origin ? [origin] : [];
  try {
    const claims = await verify(token, config.jwtKey
      ? { jwtKey: config.jwtKey, authorizedParties }
      : { secretKey: config.secretKey, authorizedParties });
    if (typeof claims?.sub !== 'string' || !claims.sub) return { refused: SIGN_IN_REQUIRED };
    return { user: claims.sub };
  } catch {
    // Expired, for another site, or not Clerk's: the page signs in again.
    return { refused: SIGN_IN_REQUIRED };
  }
}
