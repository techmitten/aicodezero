// The App Store's apps Worker (apps-worker/index.js, pwa.js): host to app,
// the catalog and media, and the PWA parts added to every app. Runs on the
// real store/dist (built here) behind a fake ASSETS binding.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStore } from '../scripts/buildStore.js';
import worker, { resetCatalogCache, slugForHost } from '../apps-worker/index.js';
import { injectPwa, manifestFor } from '../apps-worker/pwa.js';

const DIST = fileURLToPath(new URL('../store/dist', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp' };

// Workers static assets, as configured (html_handling: none): the file at
// exactly that path, or 404.
const ASSETS = {
  fetch: async (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname);
    const file = join(DIST, path);
    if (!file.startsWith(DIST) || !existsSync(file) || path.endsWith('/')) return new Response('nf', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream' } });
  },
};
const env = { ASSETS };
const fetchAt = (url, init) => worker.fetch(new Request(url, init), env);

before(() => {
  buildStore();
  resetCatalogCache();
});

test('slugForHost', () => {
  assert.equal(slugForHost('apps.aicodezero.com'), '');
  assert.equal(slugForHost('Pinball-Hero.apps.aicodezero.com'), 'pinball-hero');
  assert.equal(slugForHost('a.b.apps.aicodezero.com'), null);
  assert.equal(slugForHost('web.aicodezero.com'), null);
  assert.equal(slugForHost('evilapps.aicodezero.com'), null);
  assert.equal(slugForHost('pinball-hero.localhost', 'localhost'), 'pinball-hero');
});

test('catalog and media on apps.aicodezero.com', async () => {
  let response = await fetchAt('https://apps.aicodezero.com/catalog.json');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  const { apps } = await response.json();
  assert.ok(apps.some((app) => app.slug === 'pinball-hero'));
  assert.ok(apps.every((app) => app.status === undefined));

  response = await fetchAt('https://apps.aicodezero.com/media/pinball-hero/icon-192.png');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal((await fetchAt('https://apps.aicodezero.com/media/pinball-hero/index.html')).status, 404);
  assert.equal((await fetchAt('https://apps.aicodezero.com/media/unknown/icon-192.png')).status, 404);
  assert.equal((await fetchAt('https://apps.aicodezero.com/pinball-hero/index.html')).status, 404);
  assert.equal((await fetchAt('https://apps.aicodezero.com/')).status, 302);
});

test('each app on its own subdomain, with the PWA parts', async () => {
  let response = await fetchAt('https://pinball-hero.apps.aicodezero.com/');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.equal(response.headers.get('x-frame-options'), null);
  const html = await response.text();
  assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest">/);
  assert.match(html, /navigator\.serviceWorker\.register\("\/sw\.js"\)/);
  assert.match(html, /beforeinstallprompt/);
  assert.match(html, /role="dialog"/);
  assert.match(html, /Install this app on your device/);
  assert.match(html, /acz-install-curtain/);
  assert.match(html, /body\{visibility:hidden\}/);
  assert.match(html, /if\s*\(!window\.closed\)\s*reveal\(\)/);
  assert.ok(html.indexOf('rel="manifest"') < html.indexOf('</head>'));

  response = await fetchAt('https://pinball-hero.apps.aicodezero.com/manifest.webmanifest');
  const manifest = await response.json();
  assert.equal(manifest.name, 'Pinball Hero');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, '/');
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ['192x192', '512x512']);

  response = await fetchAt('https://pinball-hero.apps.aicodezero.com/sw.js');
  assert.match(response.headers.get('content-type'), /javascript/);
  assert.match(await response.text(), /addEventListener\('fetch'/);

  assert.equal((await fetchAt('https://pinball-hero.apps.aicodezero.com/icon-512.png')).status, 200);
  assert.equal((await fetchAt('https://pinball-hero.apps.aicodezero.com/index.html')).status, 200);
  assert.equal((await fetchAt('https://pinball-hero.apps.aicodezero.com/missing.js')).status, 404);
  assert.equal((await fetchAt('https://pinball-hero.apps.aicodezero.com/%2e%2e/shooter/index.html')).status, 404);
  assert.equal((await fetchAt('https://pinball-hero.apps.aicodezero.com/', { method: 'POST' })).status, 405);
  assert.equal((await fetchAt('https://not-approved.apps.aicodezero.com/')).status, 404);
  assert.equal((await fetchAt('https://example.com/')).status, 404);
  assert.equal((await worker.fetch(new Request('http://shooter.localhost:8787/'), { ...env, APPS_DOMAIN: 'localhost' })).status, 200);
});

test('injectPwa', () => {
  const entry = { name: 'A </script><b>', themeColor: '#112233', background: '#000000', description: 'x', kind: 'game' };
  const page = injectPwa('<!doctype html><html><head><link rel="manifest" href="/old.json"><title>t</title></head><body></body></html>', entry);
  assert.equal((page.match(/rel="manifest"/g) || []).length, 1);
  assert.ok(!page.includes('/old.json'));
  assert.ok(!page.includes('</script><b>'), 'the name cannot close the script tag');
  assert.match(page, /^<!doctype html><html><head>\n<link rel="manifest"/);
  assert.match(injectPwa('<!DOCTYPE html><p>hi', entry), /^<!DOCTYPE html>\n<link rel="manifest"/);
  assert.match(injectPwa('<p>hi', entry), /^<link rel="manifest"/);
  assert.equal(manifestFor({ ...entry, name: 'Ray\'s Barber Shop' }).short_name, 'Ray\'s Barber');
  assert.deepEqual(manifestFor({ ...entry, kind: 'game' }).categories, ['games']);
});
