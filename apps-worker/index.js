// The App Store's apps, on Cloudflare Workers (wrangler.apps.jsonc): every
// approved app on its own origin, installable as a PWA.
//
//   https://apps.aicodezero.com/catalog.json         the published catalog
//   https://apps.aicodezero.com/media/<slug>/<file>  icons and screenshots
//   https://<slug>.apps.aicodezero.com/...            the app itself
//
// Apps are generated code, so they never run on web.aicodezero.com (whose
// storage holds visitors' keys), and each has its own subdomain, so one app
// can't read another's saved data. The files come from store/dist, built by
// scripts/buildStore.js from store/apps and the approved entries of
// store/catalog.json; this Worker adds the manifest, the service worker and
// the install button (pwa.js).
//
//   https://preview.aicodezero.com/p/<id>           a draft made through the
//                                                     connector for Claude
//
// Drafts (electron/server/mcpDrafts.js) come from the D1 database the
// app-blips Worker writes. They share one host, so each is served as an
// opaque origin (CSP sandbox without allow-same-origin): no draft can reach
// another's storage. DRAFTS_HOST and EDITOR_ORIGIN override that host and
// the editor the badge links to.
//
// APPS_DOMAIN overrides the domain for scripts/storePreview.js ("localhost",
// for http://pinball-hero.localhost:8790/).
import { ICON_FILES, SCREENSHOT_RE, SLUG_RE } from '../src/lib/store/catalog.js';
import { DRAFT_ID_RE, PREVIEW_CSP, createD1DraftStore, editorUrl, renderDraftPreview } from '../electron/server/mcpDrafts.js';
import { MANIFEST_PATH, SW_PATH, injectPwa, manifestFor, serviceWorkerFor } from './pwa.js';

const DEFAULT_DOMAIN = 'apps.aicodezero.com';
const HOME = 'https://www.aicodezero.com/';
const DEFAULT_DRAFTS_HOST = 'preview.aicodezero.com';
const DEFAULT_EDITOR_ORIGIN = 'https://web.aicodezero.com';

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000',
};

const text = (status, body) => new Response(body, {
  status,
  headers: { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
});

const assetRequest = (path) => new Request(new URL(path, 'https://assets.invalid'));

// The catalog, read once per isolate from the deployed files.
let catalogPromise = null;
export const resetCatalogCache = () => { catalogPromise = null; };
const loadCatalog = (env) => {
  catalogPromise ||= env.ASSETS.fetch(assetRequest('/catalog.json'))
    .then((response) => (response.ok ? response.json() : { apps: [] }))
    .then((body) => new Map((body.apps || []).map((entry) => [entry.slug, entry])))
    .catch((err) => {
      catalogPromise = null;
      throw err;
    });
  return catalogPromise;
};

const withHeaders = (response, extra) => {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries({ ...BASE_HEADERS, ...extra })) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

// The app's slug from the request's host, '' for the catalog host, or null
// for a host this Worker doesn't serve.
export function slugForHost(hostname, domain = DEFAULT_DOMAIN) {
  const host = hostname.toLowerCase();
  if (host === domain) return '';
  if (!host.endsWith(`.${domain}`)) return null;
  const label = host.slice(0, -domain.length - 1);
  return SLUG_RE.test(label) ? label : null;
}

async function serveCatalogHost(request, env, url) {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' };
  if (url.pathname === '/catalog.json') {
    const response = await env.ASSETS.fetch(assetRequest('/catalog.json'));
    return withHeaders(response, { ...cors, 'cache-control': 'public, max-age=300' });
  }
  const media = url.pathname.match(/^\/media\/([a-z0-9-]+)\/([A-Za-z0-9.-]+)$/);
  if (media) {
    const [, slug, file] = media;
    const catalog = await loadCatalog(env);
    if (!catalog.has(slug) || !(ICON_FILES.includes(file) || SCREENSHOT_RE.test(file))) return text(404, 'Not found');
    const response = await env.ASSETS.fetch(assetRequest(`/${slug}/${file}`));
    if (!response.ok) return text(404, 'Not found');
    return withHeaders(response, { ...cors, 'cache-control': 'public, max-age=86400' });
  }
  if (url.pathname === '/') return Response.redirect(HOME, 302);
  return text(404, 'Not found');
}

async function serveApp(request, env, url, entry) {
  if (url.pathname === MANIFEST_PATH) {
    return new Response(JSON.stringify(manifestFor(entry)), {
      headers: { ...BASE_HEADERS, 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=300' },
    });
  }
  if (url.pathname === SW_PATH) {
    return new Response(serviceWorkerFor(`${entry.version}-${entry.updatedAt}`), {
      headers: { ...BASE_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' },
    });
  }
  // Folder addresses are their index.html; nothing climbs out of the app.
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return text(400, 'Bad request');
  }
  if (path.split('/').some((part) => part === '..' || part.startsWith('.'))) return text(404, 'Not found');
  if (path.endsWith('/')) path += 'index.html';
  let response = await env.ASSETS.fetch(assetRequest(`/${entry.slug}${path}`));
  // "/about" for "/about.html", as on most static hosts.
  if (response.status === 404 && !/\.[a-z0-9]+$/i.test(path)) {
    response = await env.ASSETS.fetch(assetRequest(`/${entry.slug}${path}.html`));
  }
  if (!response.ok) {
    if (response.status === 404) return text(404, 'Not found');
    return withHeaders(response, {});
  }
  const type = response.headers.get('content-type') || '';
  if (type.includes('text/html')) {
    const html = injectPwa(await response.text(), entry);
    return new Response(request.method === 'HEAD' ? null : html, {
      headers: { ...BASE_HEADERS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' },
    });
  }
  return withHeaders(response, { 'cache-control': 'public, max-age=3600' });
}

async function serveDraft(request, env, url) {
  const match = url.pathname.match(/^\/p\/([^/]+)$/);
  if (!match || !DRAFT_ID_RE.test(match[1]) || !env.DB) return text(404, 'Not found');
  const draft = await createD1DraftStore(env.DB).get(match[1], Date.now());
  if (!draft) return text(404, 'This draft has expired or doesn’t exist.');
  const html = renderDraftPreview(draft.html, { editor: editorUrl(env.EDITOR_ORIGIN || DEFAULT_EDITOR_ORIGIN, draft.id) });
  return new Response(request.method === 'HEAD' ? null : html, {
    headers: {
      ...BASE_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': PREVIEW_CSP,
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Method not allowed');
    try {
      if (url.hostname.toLowerCase() === (env.DRAFTS_HOST || DEFAULT_DRAFTS_HOST)) return await serveDraft(request, env, url);
      const slug = slugForHost(url.hostname, env.APPS_DOMAIN || DEFAULT_DOMAIN);
      if (slug === null) return text(404, 'Not found');
      if (slug === '') return await serveCatalogHost(request, env, url);
      const entry = (await loadCatalog(env)).get(slug);
      if (!entry) return text(404, 'This app isn’t in the AI Code Zero App Store.');
      return await serveApp(request, env, url, entry);
    } catch (err) {
      console.error('[apps] request failed:', url.hostname, url.pathname, err);
      return text(500, 'Internal error.');
    }
  },
};
