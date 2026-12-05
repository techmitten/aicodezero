// Run: node testing/testUmamiTracking.js
// Verifies that Umami and Clarity tracking in index.html runs only on the web
// version (not in the Electron desktop app or the Capacitor Android app) and
// only after analytics consent is granted via orion-cookie-consent.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

assert.ok(html.includes('https://umami.techmitten.com/script.js'), 'contains Umami script URL');
assert.ok(html.includes('d5b8a23c-5f0b-41ee-a4b1-508e45512d23'), 'contains Umami website ID');

// Extract the tracking inline script from index.html
const segment = html.split('<script>').find((s) => s.includes('https://umami.techmitten.com/script.js'));
assert.ok(segment, 'found Umami script tag in index.html');
const scriptSource = segment.split('</script>')[0].trim();

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
  };
}

function runWithMocks(win, storage = createStorage()) {
  const appended = [];
  const inserted = [];
  const anchorScript = {
    parentNode: {
      insertBefore(node) {
        inserted.push(node);
      },
    },
  };
  const doc = {
    head: {
      appendChild(node) {
        appended.push(node);
      },
    },
    getElementsByTagName(tag) {
      return tag === 'script' ? [anchorScript] : [];
    },
    createElement(tag) {
      const attrs = {};
      return {
        tagName: tag.toUpperCase(),
        defer: false,
        async: 0,
        src: '',
        setAttribute(k, v) {
          attrs[k] = String(v);
        },
        getAttribute(k) {
          return attrs[k];
        },
      };
    },
  };

  const fn = new Function('window', 'document', 'localStorage', scriptSource);
  fn(win, doc, storage);
  return { appended, inserted };
}

const ACCEPTED_CONSENT = JSON.stringify({ version: 1, necessary: true, analytics: true });
const REJECTED_CONSENT = JSON.stringify({ version: 1, necessary: true, analytics: false });

// 1. Web version without consent: should not inject Umami or Clarity
{
  const win = { location: { protocol: 'https:' } };
  const { appended, inserted } = runWithMocks(win, createStorage());
  assert.equal(appended.length, 0);
  assert.equal(inserted.length, 0);
}

// 2. Web version with rejected analytics consent: should not inject
{
  const win = { location: { protocol: 'https:' } };
  const { appended, inserted } = runWithMocks(win, createStorage({ 'orion-cookie-consent': REJECTED_CONSENT }));
  assert.equal(appended.length, 0);
  assert.equal(inserted.length, 0);
}

// 3. Web version with accepted analytics consent: should inject Umami and Clarity
{
  const win = { location: { protocol: 'https:' } };
  const { appended, inserted } = runWithMocks(win, createStorage({ 'orion-cookie-consent': ACCEPTED_CONSENT }));
  assert.equal(appended.length, 1);
  assert.equal(appended[0].defer, true);
  assert.equal(appended[0].src, 'https://umami.techmitten.com/script.js');
  assert.equal(appended[0].getAttribute('data-website-id'), 'd5b8a23c-5f0b-41ee-a4b1-508e45512d23');
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].src, 'https://www.clarity.ms/tag/zo1p7or7gh');
}

// 4. Desktop app via window.aicodezeroDesktop: should not inject even with consent
{
  const win = {
    location: { protocol: 'https:' },
    aicodezeroDesktop: {},
  };
  const { appended, inserted } = runWithMocks(win, createStorage({ 'orion-cookie-consent': ACCEPTED_CONSENT }));
  assert.equal(appended.length, 0);
  assert.equal(inserted.length, 0);
}

// 5. Desktop app via appblips: protocol: should not inject even with consent
{
  const win = { location: { protocol: 'appblips:' } };
  const { appended, inserted } = runWithMocks(win, createStorage({ 'orion-cookie-consent': ACCEPTED_CONSENT }));
  assert.equal(appended.length, 0);
  assert.equal(inserted.length, 0);
}

// 6. Android app via window.androidBridge: should not inject even with consent
{
  const win = {
    location: { protocol: 'https:' },
    androidBridge: {},
  };
  const { appended, inserted } = runWithMocks(win, createStorage({ 'orion-cookie-consent': ACCEPTED_CONSENT }));
  assert.equal(appended.length, 0);
  assert.equal(inserted.length, 0);
}

// 7. Android app via window.Capacitor.getPlatform(): should not inject even with consent
{
  const win = {
    location: { protocol: 'https:' },
    Capacitor: { getPlatform: () => 'android' },
  };
  const { appended, inserted } = runWithMocks(win, createStorage({ 'orion-cookie-consent': ACCEPTED_CONSENT }));
  assert.equal(appended.length, 0);
  assert.equal(inserted.length, 0);
}

console.log('ok');
