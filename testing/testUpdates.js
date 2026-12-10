// Self-hosted update check (src/lib/updates.js).
// Run: node --test testing/testUpdates.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareVersions, parseLatestRelease, checkForUpdate, debUpdateCommand, CHECK_CACHE_KEY, CHECK_INTERVAL_MS, RELEASES_URL,
  isHostedWeb, isHostedWebHost,
} from '../src/lib/updates.js';
import { debInstall } from '../electron/debInstall.js';

const memoryStorage = () => {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
};
const release = (tag, extra = {}) => ({ tag_name: tag, html_url: `https://github.com/TechMitten/appblips/releases/tag/${tag}`, ...extra });
const github = (status, body, calls) => async (url) => {
  calls?.push(url);
  return new Response(JSON.stringify(body), { status });
};

test('compareVersions orders releases, with pre-releases before their release', () => {
  assert.ok(compareVersions('0.2.0', '0.1.0') > 0);
  assert.ok(compareVersions('v1.0.0', '0.9.9') > 0);
  assert.ok(compareVersions('0.10.0', '0.9.0') > 0);
  assert.ok(compareVersions('0.1.0', '0.1.1') < 0);
  assert.equal(compareVersions('0.1.0', 'v0.1.0'), 0);
  assert.ok(compareVersions('0.2.0', '0.2.0-beta.1') > 0);
  assert.ok(compareVersions('0.2.0-beta.2', '0.2.0-beta.1') > 0);
  assert.equal(compareVersions('garbage', '0.1.0'), 0);
});

test('parseLatestRelease skips drafts, pre-releases and odd tags, and only links into the repo', () => {
  assert.deepEqual(parseLatestRelease(release('v0.2.0')), { version: '0.2.0', url: 'https://github.com/TechMitten/appblips/releases/tag/v0.2.0' });
  // GitHub answers with the canonical lowercase owner; the .deb link must still be offered.
  const lower = 'https://github.com/techmitten/appblips/releases';
  assert.deepEqual(
    parseLatestRelease({ tag_name: 'v0.2.0', html_url: `${lower}/tag/v0.2.0`, assets: [{ name: 'AppBlips-0.2.0-amd64.deb', browser_download_url: `${lower}/download/v0.2.0/AppBlips-0.2.0-amd64.deb` }] }),
    { version: '0.2.0', url: `${lower}/tag/v0.2.0`, downloadUrl: `${lower}/download/v0.2.0/AppBlips-0.2.0-amd64.deb` },
  );
  assert.equal(parseLatestRelease({ tag_name: 'v0.2.0', assets: [{ name: 'a.deb', browser_download_url: 'https://github.com/techmitten/other/releases/download/v0.2.0/a.deb' }] }).downloadUrl, undefined);
  assert.equal(parseLatestRelease(release('v0.2.0', { draft: true })), null);
  assert.equal(parseLatestRelease(release('v0.2.0', { prerelease: true })), null);
  assert.equal(parseLatestRelease(release('nightly')), null);
  assert.equal(parseLatestRelease(release('v0.2.0', { html_url: 'https://evil.example/x' })).url, RELEASES_URL);
  assert.equal(parseLatestRelease(null), null);
});

test('checkForUpdate reports only newer releases', async () => {
  assert.deepEqual(
    await checkForUpdate({ current: '0.1.0', fetchImpl: github(200, release('v0.2.0')) }),
    { version: '0.2.0', url: 'https://github.com/TechMitten/appblips/releases/tag/v0.2.0' },
  );
  assert.equal(await checkForUpdate({ current: '0.2.0', fetchImpl: github(200, release('v0.2.0')) }), null);
  assert.equal(await checkForUpdate({ current: '0.3.0', fetchImpl: github(200, release('v0.2.0')) }), null);
});

test('no releases yet, or GitHub failing, means no update and no crash', async () => {
  assert.equal(await checkForUpdate({ current: '0.1.0', fetchImpl: github(404, { message: 'Not Found' }) }), null);
  assert.equal(await checkForUpdate({ current: '0.1.0', fetchImpl: github(403, { message: 'rate limited' }) }), null);
  assert.equal(await checkForUpdate({ current: '0.1.0', fetchImpl: async () => { throw new Error('offline'); } }), null);
});

test('answers are cached for the check interval, then refreshed', async () => {
  const storage = memoryStorage();
  const calls = [];
  const now = 1_000_000;
  await checkForUpdate({ current: '0.1.0', storage, now, fetchImpl: github(200, release('v0.2.0'), calls) });
  const cached = await checkForUpdate({ current: '0.1.0', storage, now: now + 1000, fetchImpl: github(200, release('v0.3.0'), calls) });
  assert.equal(calls.length, 1);
  assert.equal(cached.version, '0.2.0');
  const refreshed = await checkForUpdate({ current: '0.1.0', storage, now: now + CHECK_INTERVAL_MS + 1, fetchImpl: github(200, release('v0.3.0'), calls) });
  assert.equal(calls.length, 2);
  assert.equal(refreshed.version, '0.3.0');
  assert.ok(JSON.parse(storage.map.get(CHECK_CACHE_KEY)).checkedAt > now);
});

test('a forced check (Settings → Check now) skips the cache and reports failures', async () => {
  const storage = memoryStorage();
  const calls = [];
  const now = 1_000_000;
  await checkForUpdate({ current: '0.1.0', storage, now, fetchImpl: github(200, release('v0.2.0'), calls) });
  const forced = await checkForUpdate({ current: '0.1.0', storage, now: now + 1000, force: true, fetchImpl: github(200, release('v0.3.0'), calls) });
  assert.equal(calls.length, 2);
  assert.equal(forced.version, '0.3.0');
  await assert.rejects(checkForUpdate({ current: '0.1.0', storage, force: true, fetchImpl: github(403, { message: 'rate limited' }) }));
  assert.equal(await checkForUpdate({ current: '0.1.0', force: true, fetchImpl: github(404, { message: 'Not Found' }) }), null);
});

test('debUpdateCommand: the downloaded .deb by name', () => {
  assert.equal(debUpdateCommand({ downloadUrl: 'https://github.com/TechMitten/appblips/releases/download/v0.2.0/AppBlips-0.2.0.deb' }), 'sudo apt install ~/Downloads/AppBlips-0.2.0.deb');
  // Anything that isn't a plain file name never reaches the command.
  assert.equal(debUpdateCommand({ downloadUrl: 'https://github.com/x/y/releases/download/v1/a%3Brm%20-rf.deb' }), 'sudo apt install ~/Downloads/AppBlips-*.deb');
  assert.equal(debUpdateCommand({ downloadUrl: 'https://github.com/x/y/releases/download/v1/%E0%A4%A' }), 'sudo apt install ~/Downloads/AppBlips-*.deb');
  assert.equal(debUpdateCommand({}), 'sudo apt install ~/Downloads/AppBlips-*.deb');
});

test('debInstall: only packaged non-AppImage Linux', () => {
  assert.equal(debInstall({ isPackaged: false, platform: 'linux', env: {} }), null);
  assert.equal(debInstall({ isPackaged: true, platform: 'win32', env: {} }), null);
  assert.equal(debInstall({ isPackaged: true, platform: 'linux', env: { APPIMAGE: '/x.AppImage' } }), null);
  assert.equal(debInstall({ isPackaged: true, platform: 'linux', env: { SNAP: '/snap/aicodezero/1' } }), null);
  assert.deepEqual(debInstall({ isPackaged: true, platform: 'linux', env: {} }), { deb: true });
});

test('isHostedWebHost: only the hosted web version skips update checks', () => {
  assert.equal(isHostedWebHost('web.appblips.com'), true);
  assert.equal(isHostedWebHost('WEB.AppBlips.com'), true);
  for (const host of ['localhost', '127.0.0.1', 'appblips.com', 'web.appblips.com.evil.test', 'my-appblips.example', '', undefined]) {
    assert.equal(isHostedWebHost(host), false, String(host));
  }
  assert.equal(isHostedWeb, false); // no window in node
});
