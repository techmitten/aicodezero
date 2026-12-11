import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  REMIX_MANIFEST_PATH,
  REMIX_WIDGET_ID,
  buildRemixManifest,
  injectRemixWidget,
  parseRemixUrl,
} from '../src/lib/remix.js';
import { createRemixApi } from '../electron/server/remixApi.js';

describe('remix utilities', () => {
  it('builds a clean JSON remix manifest', () => {
    const raw = buildRemixManifest({
      projectName: 'My App',
      studioMode: 'game',
      files: { 'index.html': '<h1>Hi</h1>' },
    });
    const parsed = JSON.parse(raw);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.name, 'My App');
    assert.equal(parsed.studioMode, 'game');
    assert.deepEqual(parsed.files, { 'index.html': '<h1>Hi</h1>' });
  });

  it('injects the "Remix on AppBlips" widget once before </body>', () => {
    const html = '<!doctype html><html><body><main>Hello</main></body></html>';
    const injected = injectRemixWidget(html, { fallbackOrigin: 'https://demo.surge.sh' });
    assert.ok(injected.includes(`id="${REMIX_WIDGET_ID}"`));
    assert.ok(injected.includes('Remix on AppBlips'));
    assert.ok(!injected.includes('://remix?url='));
    assert.ok(injected.includes('https://web.appblips.com'));
    assert.ok(injected.indexOf(REMIX_WIDGET_ID) < injected.indexOf('</body>'));

    // Idempotent: calling twice does not duplicate the widget.
    const twice = injectRemixWidget(injected, { fallbackOrigin: 'https://demo.surge.sh' });
    assert.equal(twice, injected);
  });

  it('parses deep-link and web remix URLs and rejects unsafe schemes', () => {
    assert.equal(
      parseRemixUrl('aicodezero://remix?url=https%3A%2F%2Fmy-site.surge.sh'),
      'https://my-site.surge.sh',
    );
    assert.equal(
      parseRemixUrl('?remix=https%3A%2F%2Fexample.com%2Fabout.html'),
      'https://example.com',
    );
    assert.equal(parseRemixUrl('aicodezero://remix?url=javascript:alert(1)'), '');
    assert.equal(parseRemixUrl('?remix=file:///etc/passwd'), '');
    assert.equal(parseRemixUrl('aicodezero://other?url=https://example.com'), '');
    assert.equal(parseRemixUrl(''), '');
  });
});

describe('/api/remix handler', () => {
  it('fetches and returns a valid remix manifest', async () => {
    const manifest = buildRemixManifest({
      projectName: 'Space Invaders',
      studioMode: 'game',
      singleFile: true,
      files: { 'index.html': '<!doctype html><html><body>Game</body></html>' },
    });
    let fetchedUrl = '';
    const handle = createRemixApi({
      fetchImpl: async (url) => {
        fetchedUrl = url;
        return new Response(manifest, { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const res = await handle(new Request('http://localhost/api/remix?url=https%3A%2F%2Fspace.surge.sh'));
    assert.equal(res.status, 200);
    assert.equal(fetchedUrl, `https://space.surge.sh/${REMIX_MANIFEST_PATH}`);
    const body = await res.json();
    assert.equal(body.name, 'Space Invaders');
    assert.equal(body.studioMode, 'game');
    assert.equal(body.singleFile, true);
    assert.ok(body.files['index.html'].includes('Game'));
  });

  it('rejects private and loopback URLs', async () => {
    const handle = createRemixApi({ fetchImpl: async () => new Response('{}', { status: 200 }) });
    for (const bad of ['http://localhost:3000', 'http://127.0.0.1', 'http://192.168.1.5', 'http://169.254.169.254']) {
      const res = await handle(new Request(`http://localhost/api/remix?url=${encodeURIComponent(bad)}`));
      assert.equal(res.status, 400, `expected 400 for ${bad}`);
    }
  });

  it('returns 404 when the site has no remix manifest', async () => {
    const handle = createRemixApi({ fetchImpl: async () => new Response('Not found', { status: 404 }) });
    const res = await handle(new Request('http://localhost/api/remix?url=https%3A%2F%2Fno-remix.surge.sh'));
    assert.equal(res.status, 404);
  });
});
