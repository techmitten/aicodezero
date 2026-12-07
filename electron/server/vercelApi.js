// /api/vercel/*: publishes Live Agent projects to Vercel, supporting static
// sites, Node.js/Next.js/Vite apps, and Python serverless apps via Vercel's
// direct file-upload Deployments API (no GitHub repo required).
// Used by all hosts (electron/main.js, server.js, vite.config.js, worker/index.js,
// src/lib/android.js), so Fetch primitives only, like surgeApi.js.
//
//   GET    /api/vercel            -> { signedIn, username, email }
//   DELETE /api/vercel            -> sign out (forget the token)
//   POST   /api/vercel/token      -> { token } validates & saves a Personal Access Token
//   POST   /api/vercel/publish    -> { name, files, projectSettings? } creates a deployment
//   POST   /api/vercel/status     -> { id } polls deployment build status
//   POST   /api/vercel/unpublish  -> { name } deletes the Vercel project
//
// `tokens` is { describe, keyFor, save, clear }: browserKeys.js in the browser
// version, electron/surgeStore.js (OS keychain) on desktop, Android Keystore on Android.
import { isForeignOrigin } from './chatProxy.js';

const VERCEL_API = 'https://api.vercel.com';
const UNREACHABLE = 'Couldn’t reach Vercel. Check your internet connection and try again.';

const PROJECT_NAME_RE = /^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$/;
const DEPLOYMENT_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_FILES = 250;
const MAX_SINGLE_FILE_BYTES = 4 * 1024 * 1024; // 4 MB per file (base64 inline limit)
const MAX_TOTAL_BYTES = 15 * 1024 * 1024; // 15 MB total upload

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

// Stored id format: "username" or "username|email" so we keep both without changing store shape.
const parseAccountId = (id) => {
  if (typeof id !== 'string' || !id) return { username: '', email: '' };
  const sep = id.indexOf('|');
  if (sep === -1) return { username: id, email: '' };
  return { username: id.slice(0, sep), email: id.slice(sep + 1) };
};

const formatAccountId = (username, email) => {
  const u = String(username || '').trim();
  const e = String(email || '').trim();
  if (u && e && u !== e) return `${u}|${e}`;
  return u || e;
};

const savedToken = (tokens) => {
  const { id, hasKey } = tokens.describe();
  return hasKey ? tokens.keyFor(id) : '';
};

const isSafeVercelPath = (filePath) => {
  if (typeof filePath !== 'string' || !filePath || filePath.length > 500) return false;
  if (filePath.startsWith('/') || filePath.endsWith('/') || filePath.includes('\\') || filePath.includes('\0')) return false;
  const segments = filePath.split('/');
  return segments.every((seg) => seg && seg !== '.' && seg !== '..');
};

const isValidBase64 = (value) => typeof value === 'string' && value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value);

const decodedByteLength = (b64) => {
  if (!b64) return 0;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
};

async function fetchVercelUser(token, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(`${VERCEL_API}/v2/user`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { error: UNREACHABLE, status: 502 };
  }
  const data = await readJson(response);
  if (response.status === 401 || response.status === 403) {
    return { error: 'That Vercel token isn’t valid or has expired.', status: 401, signedOut: true };
  }
  if (!response.ok) {
    const message = data?.error?.message || `Vercel returned an error (${response.status}).`;
    return { error: message, status: 502 };
  }
  const user = data?.user || data || {};
  const username = typeof user.username === 'string' ? user.username : '';
  const email = typeof user.email === 'string' ? user.email : '';
  if (!username && !email) {
    return { error: 'Vercel didn’t return an account profile for that token.', status: 502 };
  }
  return { username: username || email, email };
}

function status(tokens) {
  const { id, hasKey } = tokens.describe();
  const { username, email } = parseAccountId(id);
  return json({
    signedIn: Boolean(hasKey && (username || email)),
    username: hasKey ? username : '',
    email: hasKey ? email : '',
  });
}

async function saveToken(body, tokens, fetchImpl) {
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  if (!token) return json({ error: 'Paste your Vercel Access Token to continue.' }, 400);
  if (token.length < 10 || token.length > 512 || /\s/.test(token)) {
    return json({ error: 'That doesn’t look like a Vercel Access Token.' }, 400);
  }
  const user = await fetchVercelUser(token, fetchImpl);
  if (user.error) return json({ error: user.error }, user.status || 400);
  await tokens.save(formatAccountId(user.username, user.email), token);
  return json({ signedIn: true, username: user.username, email: user.email });
}

function normalizeVercelUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const clean = raw.trim().replace(/^https?:\/\//i, '');
  return `https://${clean}`;
}

async function publish(body, tokens, fetchImpl) {
  const token = savedToken(tokens);
  if (!token) return json({ error: 'Connect your Vercel account before publishing.', signedOut: true }, 401);

  const name = typeof body?.name === 'string' ? body.name.trim().toLowerCase() : '';
  if (!PROJECT_NAME_RE.test(name) || name.includes('---')) {
    return json({ error: 'Project name must use lowercase letters, numbers, dots, underscores, or single dashes.' }, 400);
  }

  const rawFiles = Array.isArray(body?.files) ? body.files : [];
  if (!rawFiles.length) return json({ error: 'There are no files to publish.' }, 400);
  if (rawFiles.length > MAX_FILES) {
    return json({ error: `Projects up to ${MAX_FILES} files can be published directly to Vercel.` }, 400);
  }

  const files = [];
  const seen = new Set();
  let totalBytes = 0;
  for (const entry of rawFiles) {
    const file = typeof entry?.file === 'string' ? entry.file : '';
    const data = typeof entry?.data === 'string' ? entry.data : '';
    if (!isSafeVercelPath(file)) {
      return json({ error: `Invalid file path: ${file || '(empty)'}` }, 400);
    }
    if (seen.has(file)) continue;
    seen.add(file);
    if (!isValidBase64(data)) {
      return json({ error: `File ${file} isn’t valid base64 data.` }, 400);
    }
    const size = decodedByteLength(data);
    if (size > MAX_SINGLE_FILE_BYTES) {
      return json({ error: `${file} is larger than the 4 MB single-file upload limit.` }, 413);
    }
    totalBytes += size;
    if (totalBytes > MAX_TOTAL_BYTES) {
      return json({ error: 'This project is larger than the 15 MB direct-upload limit.' }, 413);
    }
    files.push({ file, data, encoding: 'base64' });
  }

  const payload = {
    name,
    files,
    target: 'production',
  };
  if (body?.projectSettings && typeof body.projectSettings === 'object' && !Array.isArray(body.projectSettings)) {
    const allowed = {};
    if (body.projectSettings.framework === null || typeof body.projectSettings.framework === 'string') {
      allowed.framework = body.projectSettings.framework;
    }
    if (typeof body.projectSettings.buildCommand === 'string' || body.projectSettings.buildCommand === null) {
      allowed.buildCommand = body.projectSettings.buildCommand;
    }
    if (typeof body.projectSettings.outputDirectory === 'string' || body.projectSettings.outputDirectory === null) {
      allowed.outputDirectory = body.projectSettings.outputDirectory;
    }
    if (Object.keys(allowed).length) payload.projectSettings = allowed;
  }

  let response;
  try {
    response = await fetchImpl(`${VERCEL_API}/v13/deployments?skipAutoDetectionConfirmation=1`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    return json({ error: UNREACHABLE }, 502);
  }

  const data = await readJson(response);
  if (response.status === 401 || response.status === 403) {
    return json({ error: 'Your Vercel session expired. Connect your Vercel account again.', signedOut: true }, 401);
  }
  if (response.status === 429) {
    return json({ error: 'Vercel rate-limited this publish. Wait a minute and try again.' }, 429);
  }
  if (!response.ok) {
    const message = data?.error?.message || `Vercel couldn’t publish this project (error ${response.status}).`;
    return json({ error: message }, response.status >= 400 && response.status < 500 ? response.status : 502);
  }

  const aliases = Array.isArray(data?.alias) ? data.alias.filter((a) => typeof a === 'string' && a) : [];
  const primaryUrl = normalizeVercelUrl(aliases[0] || data?.url || `${name}.vercel.app`);
  const deploymentUrl = normalizeVercelUrl(data?.url || '');
  return json({
    id: data?.id || '',
    projectName: data?.name || name,
    url: primaryUrl,
    deploymentUrl,
    readyState: data?.readyState || data?.status || 'BUILDING',
    inspectorUrl: typeof data?.inspectorUrl === 'string' ? data.inspectorUrl : '',
  });
}

async function deploymentStatus(body, tokens, fetchImpl) {
  const token = savedToken(tokens);
  if (!token) return json({ error: 'Connect your Vercel account first.', signedOut: true }, 401);
  const id = typeof body?.id === 'string' ? body.id.trim() : '';
  if (!DEPLOYMENT_ID_RE.test(id)) return json({ error: 'Invalid deployment ID.' }, 400);

  let response;
  try {
    response = await fetchImpl(`${VERCEL_API}/v13/deployments/${encodeURIComponent(id)}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return json({ error: UNREACHABLE }, 502);
  }
  const data = await readJson(response);
  if (response.status === 401 || response.status === 403) {
    return json({ error: 'Your Vercel session expired. Connect your Vercel account again.', signedOut: true }, 401);
  }
  if (!response.ok) {
    return json({ error: data?.error?.message || `Couldn’t check deployment status (error ${response.status}).` }, 502);
  }

  const aliases = Array.isArray(data?.alias) ? data.alias.filter((a) => typeof a === 'string' && a) : [];
  const url = normalizeVercelUrl(aliases[0] || data?.url || '');
  const readyState = data?.readyState || data?.status || 'BUILDING';
  const errorMessage = data?.errorMessage || data?.error?.message || '';
  return json({
    id: data?.id || id,
    readyState,
    url,
    inspectorUrl: typeof data?.inspectorUrl === 'string' ? data.inspectorUrl : '',
    ...(errorMessage ? { errorMessage } : {}),
  });
}

async function unpublish(body, tokens, fetchImpl) {
  const token = savedToken(tokens);
  if (!token) return json({ error: 'Connect your Vercel account first.', signedOut: true }, 401);
  const name = typeof body?.name === 'string' ? body.name.trim().toLowerCase() : '';
  if (!PROJECT_NAME_RE.test(name)) return json({ error: 'Invalid Vercel project name.' }, 400);

  let response;
  try {
    response = await fetchImpl(`${VERCEL_API}/v9/projects/${encodeURIComponent(name)}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return json({ error: UNREACHABLE }, 502);
  }
  if (response.status === 401 || response.status === 403) {
    return json({ error: 'Your Vercel session expired. Connect your Vercel account again.', signedOut: true }, 401);
  }
  if (response.status === 404 || response.status === 204 || response.ok) {
    return json({ removed: true });
  }
  const data = await readJson(response);
  return json({ error: data?.error?.message || `Couldn’t remove the project from Vercel (error ${response.status}).` }, 502);
}

export async function handleVercelApi(request, env = {}, tokens, { fetch: fetchImpl = globalThis.fetch } = {}) {
  if (isForeignOrigin(request, env)) {
    return json({ error: 'Cross-origin requests are not allowed.' }, 403);
  }
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  if (path === '/api/vercel') {
    if (request.method === 'GET') return status(tokens);
    if (request.method === 'DELETE') {
      await tokens.clear();
      return json({ signedIn: false, username: '', email: '' });
    }
    return json({ error: 'Method not allowed.' }, 405);
  }
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400);
  }

  switch (path) {
    case '/api/vercel/token':
      return saveToken(body, tokens, fetchImpl);
    case '/api/vercel/publish':
      return publish(body, tokens, fetchImpl);
    case '/api/vercel/status':
      return deploymentStatus(body, tokens, fetchImpl);
    case '/api/vercel/unpublish':
      return unpublish(body, tokens, fetchImpl);
    default:
      return json({ error: 'Not found.' }, 404);
  }
}
