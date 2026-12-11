// /api/remix: fetches a published site's `aicodezero-remix.json` manifest
// server-side so browser hosts avoid CORS restrictions on Surge or custom domains.
// Shared across all hosts (electron/main.js, server.js, vite.config.js, worker/index.js).
import { MAX_FILES, MAX_FILES_BYTES, validateFileName } from '../../src/lib/pages.js';
import { REMIX_MANIFEST_PATH } from '../../src/lib/remix.js';

const VALID_STUDIO_MODES = new Set(['app', 'website', 'game']);
const FETCH_TIMEOUT_MS = 12_000;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});

// Reject loopback, private-network, and link-local hosts to prevent SSRF.
const isPrivateHost = (hostname) => {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '::1' || h === '0.0.0.0') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^fc|^fd|^fe80:/i.test(h)) return true;
  return false;
};

export function createRemixApi({ fetchImpl = fetch } = {}) {
  return async function handleRemix(request) {
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    const reqUrl = new URL(request.url, 'http://localhost');
    const raw = (reqUrl.searchParams.get('url') || '').trim();
    if (!raw) return json({ error: 'Missing site URL.' }, 400);

    let target;
    try {
      target = new URL(raw);
    } catch {
      return json({ error: 'Invalid site URL.' }, 400);
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return json({ error: 'Invalid site URL.' }, 400);
    }
    if (isPrivateHost(target.hostname)) {
      return json({ error: 'Cannot remix a private or local address.' }, 400);
    }

    const manifestUrl = `${target.origin}/${REMIX_MANIFEST_PATH}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(manifestUrl, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      return json({ error: 'Couldn’t reach that published site. Check that it is still online.' }, 502);
    }
    clearTimeout(timer);

    if (!response.ok) {
      return json({ error: 'This site does not have remixing enabled.' }, 404);
    }

    let text;
    try {
      text = await response.text();
    } catch {
      return json({ error: 'Couldn’t read the project from that site.' }, 502);
    }
    if (text.length > MAX_FILES_BYTES + 8192) {
      return json({ error: 'This project is too large to remix.' }, 413);
    }

    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return json({ error: 'The remix data on this site is invalid.' }, 502);
    }

    if (!data || typeof data !== 'object' || !data.files || typeof data.files !== 'object' || Array.isArray(data.files)) {
      return json({ error: 'The remix data on this site is invalid.' }, 502);
    }

    const names = Object.keys(data.files);
    if (!names.length || names.length > MAX_FILES) {
      return json({ error: 'The remix data on this site is invalid.' }, 502);
    }

    const files = {};
    let totalBytes = 0;
    for (const name of names) {
      if (!validateFileName(name)) continue;
      const content = data.files[name];
      if (typeof content !== 'string') continue;
      totalBytes += content.length;
      if (totalBytes > MAX_FILES_BYTES) {
        return json({ error: 'This project is too large to remix.' }, 413);
      }
      files[name] = content;
    }

    if (!Object.keys(files).length) {
      return json({ error: 'No pages found in this project.' }, 502);
    }

    const name = typeof data.name === 'string' && data.name.trim()
      ? data.name.trim().slice(0, 80)
      : target.hostname;
    const studioMode = VALID_STUDIO_MODES.has(data.studioMode) ? data.studioMode : 'app';

    const singleFile = data.singleFile === true && Object.keys(files).length === 1 && Boolean(files['index.html']);
    return json({ name, studioMode, files, sourceUrl: target.origin, ...(singleFile ? { singleFile } : {}) });
  };
}
