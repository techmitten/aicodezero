// Run: node testing/testStore.js
// The App Store catalog (lib/store/catalog.js, store/catalog.json,
// scripts/buildStore.js) and "Submit to the App Store" (lib/store/submit.js),
// with a fake fetch so nothing is really sent.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const {
  normalizeProjectUrl, validateStoreSubmission: validateShowcaseSubmission,
  sendStoreSubmission: send, MAX_DESCRIPTION_LENGTH, MIN_SCREENSHOTS, MAX_SCREENSHOTS,
} = await import('../src/lib/store/submit.js');
const { isStoreIcon, isStoreScreenshot, makeStoreIcon, makeStoreScreenshot } = await import('../src/lib/store/images.js');
const { MIN_FILL_MS, COOLDOWN_MS } = await import('../src/lib/aicodezeroInbox.js');
const {
  APPS_DOMAIN, ICON_FILES, PREVIEW_APPS_DOMAIN, appUrl, catalogUrl, checkEntry, filterEntries, mediaUrl, publishedEntries, readCatalog,
} = await import('../src/lib/store/catalog.js');
const { buildStore } = await import('../scripts/buildStore.js');
const { linksIn, localPath, slugify } = await import('../scripts/storeAdd.js');

const storeDir = fileURLToPath(new URL('../store', import.meta.url));
const catalog = JSON.parse(readFileSync(join(storeDir, 'catalog.json'), 'utf8'));

// Every approved app in the repo is publishable, has its files, and has a
// custom domain on the apps Worker.
const published = publishedEntries(catalog);
assert.ok(published.length >= 4);
const wrangler = readFileSync(fileURLToPath(new URL('../wrangler.apps.jsonc', import.meta.url)), 'utf8');
for (const entry of catalog.filter((e) => e.status === 'approved')) {
  assert.equal(checkEntry(entry), '', `${entry.slug}: ${checkEntry(entry)}`);
  for (const file of ['index.html', ...ICON_FILES, ...entry.screenshots]) {
    assert.ok(existsSync(join(storeDir, 'apps', entry.slug, file)), `missing store/apps/${entry.slug}/${file}`);
  }
  assert.ok(wrangler.includes(`"pattern": "${entry.slug}.${APPS_DOMAIN}", "custom_domain": true`), `${entry.slug} has no domain in wrangler.apps.jsonc`);
}
assert.equal(new Set(catalog.map((e) => e.slug)).size, catalog.length, 'duplicate slug');
assert.equal(appUrl('pinball-hero'), 'https://pinball-hero.apps.aicodezero.com/');
assert.equal(mediaUrl('shooter', 'icon-192.png'), 'https://apps.aicodezero.com/media/shooter/icon-192.png');
assert.equal(catalogUrl(), 'https://apps.aicodezero.com/catalog.json');
// The local preview (npm run dev, npm run store:preview) is plain http.
assert.equal(appUrl('shooter', PREVIEW_APPS_DOMAIN), 'http://shooter.localhost:8790/');
assert.equal(mediaUrl('shooter', 'icon-192.png', PREVIEW_APPS_DOMAIN), 'http://localhost:8790/media/shooter/icon-192.png');
assert.equal(catalogUrl(PREVIEW_APPS_DOMAIN), 'http://localhost:8790/catalog.json');

// Only approved, well-formed entries are published, once each, with public fields only.
const sample = { ...catalog[0] };
const entries = [
  { ...sample, slug: 'one', sourceUrl: 'https://x.surge.sh/' },
  { ...sample, slug: 'two', status: 'pending' },
  { ...sample, slug: 'three', status: 'rejected' },
  { ...sample, slug: 'Bad_Slug' },
  { ...sample, slug: 'four', kind: 'tool' },
  { ...sample, slug: 'five', screenshots: ['../../etc/passwd'] },
  { ...sample, slug: 'one', name: 'Duplicate' },
];
assert.deepEqual(publishedEntries(entries).map((e) => e.slug), ['one']);
assert.equal(publishedEntries(entries)[0].sourceUrl, undefined);
assert.equal(publishedEntries(entries)[0].status, undefined);
assert.deepEqual(publishedEntries(null), []);
// What arrives from the network is checked the same way.
assert.deepEqual(readCatalog({ apps: [entries[0], { slug: 'x' }] }).map((e) => e.slug), ['one']);
assert.deepEqual(readCatalog('nope'), []);

// Search and filter.
assert.deepEqual(filterEntries(published, { kind: 'game' }).map((e) => e.kind).filter((k) => k !== 'game'), []);
assert.ok(filterEntries(published, { query: 'pinball' }).some((e) => e.slug === 'pinball-hero'));
assert.equal(filterEntries(published, { query: 'PINBALL neon' }).length, 1);
assert.equal(filterEntries(published, { query: 'zzz-nothing' }).length, 0);

// The build copies approved apps only, and refuses an approved app with a missing file.
{
  const root = mkdtempSync(join(tmpdir(), 'store-'));
  const make = (slug, files) => {
    mkdirSync(join(root, 'apps', slug), { recursive: true });
    for (const file of files) writeFileSync(join(root, 'apps', slug, file), 'x');
  };
  make('one', ['index.html', 'icon-192.png', 'icon-512.png', 'screenshot-1.webp']);
  make('two', ['index.html', 'icon-192.png', 'icon-512.png', 'screenshot-1.webp']);
  writeFileSync(join(root, 'catalog.json'), JSON.stringify(entries.slice(0, 2)));
  const out = join(root, 'dist');
  const { published: built, skipped } = buildStore({ root, out });
  assert.deepEqual(built.map((e) => e.slug), ['one']);
  assert.deepEqual(skipped.map((s) => s.slug), ['two']);
  assert.ok(existsSync(join(out, 'one', 'index.html')));
  assert.ok(!existsSync(join(out, 'two')));
  assert.deepEqual(JSON.parse(readFileSync(join(out, 'catalog.json'), 'utf8')).apps.map((e) => e.slug), ['one']);
  rmSync(join(root, 'apps', 'one', 'icon-512.png'));
  assert.throws(() => buildStore({ root, out }), /icon-512\.png is missing/);
  rmSync(root, { recursive: true, force: true });
}

// store:add helpers.
assert.equal(slugify("Ray's Ski Resort!"), 'ray-s-ski-resort');
assert.equal(slugify('Café Olé'), 'cafe-ole');
assert.equal(localPath(new URL('https://a.surge.sh/'), true), 'index.html');
assert.equal(localPath(new URL('https://a.surge.sh/about'), true), 'about.html');
assert.equal(localPath(new URL('https://a.surge.sh/img/cat.png'), false), 'img/cat.png');
assert.equal(localPath(new URL('https://a.surge.sh/.env'), false), '');
const base = new URL('https://a.surge.sh/');
assert.deepEqual(linksIn(
  '<a href="/about">x</a><img src="img/cat.png" srcset="img/a.png 1x, img/b.png 2x"><script src="https://cdn.example.com/x.js"></script><a href="mailto:a@b.c"></a><div style="background:url(\'bg.jpg\')"></div><a href="#top"></a>',
  base,
).sort(), ['https://a.surge.sh/about', 'https://a.surge.sh/bg.jpg', 'https://a.surge.sh/img/a.png', 'https://a.surge.sh/img/b.png', 'https://a.surge.sh/img/cat.png']);

// Addresses: public http(s) pages only; a missing scheme means https.
assert.equal(normalizeProjectUrl('  my-site.surge.sh '), 'https://my-site.surge.sh/');
assert.equal(normalizeProjectUrl('https://example.com/game?x=1'), 'https://example.com/game?x=1');
assert.equal(normalizeProjectUrl('http://example.com'), 'http://example.com/');
for (const bad of ['', 'localhost:3000', 'http://localhost', 'https://192.168.1.4', 'file:///C:/site.html',
  'javascript:alert(1)', 'https://user:pw@example.com', 'ftp://example.com', 'https://printer.local', 'not a url',
  `https://example.com/${'x'.repeat(600)}`]) {
  assert.equal(normalizeProjectUrl(bad), '', bad);
}

const good = {
  name: ' Ada ', email: ' ada@example.com ', projectName: ' Pixel Pets ', projectUrl: 'pixel-pets.surge.sh',
  kind: 'game', category: 'Puzzle', secondaryCategory: 'Arcade', description: ' A game about pixel pets. ',
  consent: true,
};
// Tiny stand-ins for what lib/store/images.js produces (a real canvas isn't
// available in Node): an icon and two screenshots as base64 data URLs.
const ICON = 'data:image/png;base64,iVBORw0KGgo=';
const SHOTS = ['data:image/jpeg;base64,/9j/4AAQ', 'data:image/jpeg;base64,/9j/4AAQSk'];
good.icon = ICON;
good.screenshots = SHOTS;
assert.equal(isStoreIcon(ICON), true);
assert.equal(isStoreScreenshot(SHOTS[0]), true);
assert.equal(isStoreIcon('https://example.com/icon.png'), false);
assert.equal(isStoreScreenshot(`data:image/png;base64,${'A'.repeat(500_000)}`), false);
// Picked files are checked before anything is read (the drawing itself needs a browser).
await assert.rejects(makeStoreIcon(null), /isn’t an image/);
await assert.rejects(makeStoreScreenshot({ type: 'text/plain', size: 10 }), /isn’t an image/);
await assert.rejects(makeStoreScreenshot({ type: 'image/png', size: 11 * 1024 * 1024 }), /too big/);

assert.equal(validateShowcaseSubmission(good), '');
assert.match(validateShowcaseSubmission({ ...good, name: ' ' }), /name/);
assert.match(validateShowcaseSubmission({ ...good, email: '' }), /email/);
assert.match(validateShowcaseSubmission({ ...good, email: 'nope' }), /email/);
assert.match(validateShowcaseSubmission({ ...good, projectName: '' }), /project’s name/);
assert.match(validateShowcaseSubmission({ ...good, projectUrl: '' }), /address/);
assert.match(validateShowcaseSubmission({ ...good, projectUrl: 'http://localhost:5175' }), /doesn’t look right/);
assert.match(validateShowcaseSubmission({ ...good, kind: 'tool' }), /app or a game/);
assert.match(validateShowcaseSubmission({ ...good, category: '' }), /Choose a category/);
// The kind picks the list: an app category isn't offered for a game.
assert.match(validateShowcaseSubmission({ ...good, category: 'Productivity' }), /Choose a category/);
assert.match(validateShowcaseSubmission({ ...good, secondaryCategory: 'Puzzle' }), /different from the first/);
assert.match(validateShowcaseSubmission({ ...good, secondaryCategory: 'Nope' }), /second category/);
assert.equal(validateShowcaseSubmission({ ...good, secondaryCategory: '' }), '');
assert.match(validateShowcaseSubmission({ ...good, description: ' ' }), /Tell us about/);
assert.match(validateShowcaseSubmission({ ...good, icon: '' }), /icon image/);
assert.match(validateShowcaseSubmission({ ...good, icon: 'https://example.com/icon.png' }), /icon image/);
assert.match(validateShowcaseSubmission({ ...good, screenshots: SHOTS.slice(0, MIN_SCREENSHOTS - 1) }), /at least 2/);
assert.match(validateShowcaseSubmission({ ...good, screenshots: [SHOTS[0], 'nope'] }), /couldn’t be read/);
assert.match(validateShowcaseSubmission({ ...good, screenshots: Array(MAX_SCREENSHOTS + 1).fill(SHOTS[0]) }), /at most 4/);
assert.match(validateShowcaseSubmission({ ...good, consent: false }), /Tick/);

// A clock the test moves by hand, as in testConnectorRequest.js.
let clock = 1_000_000;
const now = () => clock;
const sendShowcaseSubmission = (fields, options) => {
  clock += COOLDOWN_MS;
  return send({ openedAt: clock - MIN_FILL_MS, ...fields }, { now, ...options });
};
const calls = [];
const replying = (status, json) => async (url, init) => {
  calls.push({ url, init, body: JSON.parse(init.body) });
  return { ok: status < 400, json: async () => json };
};

// Invalid input never reaches the network.
let result = await sendShowcaseSubmission({ ...good, consent: false }, { fetchImpl: replying(200, { success: true }) });
assert.equal(result.ok, false);
assert.equal(calls.length, 0);

// A good submission posts trimmed, normalized fields to the AI Code Zero inbox,
// with the sender's email as the reply-to.
result = await sendShowcaseSubmission(
  { ...good, description: ` ${'x'.repeat(MAX_DESCRIPTION_LENGTH + 20)} ` },
  { fetchImpl: replying(200, { success: true }) },
);
assert.deepEqual(result, { ok: true, message: 'Thanks! Your project was submitted.' });
assert.equal(calls[0].url, 'https://api.web3forms.com/submit');
assert.equal(calls[0].init.method, 'POST');
const { body } = calls[0];
assert.equal(body.access_key, '5c60bd75-0740-4d36-b7c4-6df294a1cda9');
assert.equal(body.subject, 'App Store submission: Pixel Pets');
assert.equal(body.name, 'Ada');
assert.equal(body.email, 'ada@example.com');
assert.equal(body.project_name, 'Pixel Pets');
assert.equal(body.project_url, 'https://pixel-pets.surge.sh/');
assert.equal(body.project_type, 'Game');
assert.equal(body.category, 'Puzzle');
assert.equal(body.secondary_category, 'Arcade');
assert.equal(body.description.length, MAX_DESCRIPTION_LENGTH);
assert.equal(body.permission_to_feature, 'Yes');
assert.equal(body.icon_base64, ICON);
assert.equal(body.screenshot_count, 2);
assert.equal(body.screenshot_1_base64, SHOTS[0]);
assert.equal(body.screenshot_2_base64, SHOTS[1]);
assert.equal(typeof body.app_version, 'string');
assert.equal(body.botcheck, false);

await sendShowcaseSubmission({ ...good, secondaryCategory: '' }, { fetchImpl: replying(200, { success: true }) });
assert.equal(calls[1].body.description, 'A game about pixel pets.');
assert.equal(calls[1].body.secondary_category, '(none)');

// Failures come back as messages, never throws.
result = await sendShowcaseSubmission(good, { fetchImpl: replying(400, { success: false, message: 'Invalid access key' }) });
assert.deepEqual(result, { ok: false, message: 'It wasn’t sent: Invalid access key' });
result = await sendShowcaseSubmission(good, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
assert.match(result.message, /internet connection/);

// Bot protection: honeypot or a too-fast send looks sent but isn't.
let before = calls.length;
result = await sendShowcaseSubmission({ ...good, botcheck: true }, { fetchImpl: replying(200, { success: true }) });
assert.equal(result.ok, true);
result = await sendShowcaseSubmission({ ...good, openedAt: clock + COOLDOWN_MS - 1 }, { fetchImpl: replying(200, { success: true }) });
assert.equal(result.ok, true);
assert.equal(calls.length, before);

// Cooldown between real sends.
clock += COOLDOWN_MS;
result = await send({ ...good, openedAt: 0 }, { fetchImpl: replying(200, { success: true }), now });
assert.equal(result.ok, true);
before = calls.length;
clock += COOLDOWN_MS - 1;
result = await send({ ...good, openedAt: 0 }, { fetchImpl: replying(200, { success: true }), now });
assert.match(result.message, /wait a minute/);
assert.equal(calls.length, before);

console.log('ok');
