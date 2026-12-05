import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  COOKIE_CONSENT_KEY,
  COOKIE_CONSENT_VERSION,
  applyCookieConsent,
  isWebRuntime,
  loadCookieConsent,
  onCookieConsentChange,
  onOpenCookiePreferences,
  openCookiePreferences,
  parseCookieConsent,
  saveCookieConsent,
} from '../src/lib/cookieConsent.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test('parseCookieConsent validates version and analytics boolean', () => {
  assert.equal(parseCookieConsent(null), null);
  assert.equal(parseCookieConsent('not-json'), null);
  assert.equal(parseCookieConsent(JSON.stringify({ version: 0, analytics: true })), null);
  assert.equal(parseCookieConsent(JSON.stringify({ version: COOKIE_CONSENT_VERSION, analytics: 'yes' })), null);

  const valid = parseCookieConsent(JSON.stringify({
    version: COOKIE_CONSENT_VERSION,
    necessary: true,
    analytics: false,
    updatedAt: '2026-12-05T00:00:00.000Z',
  }));
  assert.deepEqual(valid, {
    version: COOKIE_CONSENT_VERSION,
    necessary: true,
    analytics: false,
    updatedAt: '2026-12-05T00:00:00.000Z',
  });
});

test('saveCookieConsent persists consent, updates storage flags, and notifies listeners', () => {
  const storage = createMemoryStorage();
  const seen = [];
  const unsubscribe = onCookieConsentChange((record) => seen.push(record));

  try {
    const rejected = saveCookieConsent({ analytics: false }, { web: true, storage });
    assert.equal(rejected.necessary, true);
    assert.equal(rejected.analytics, false);
    assert.equal(storage.getItem('umami.disabled'), '1');
    assert.deepEqual(loadCookieConsent(storage), rejected);

    const accepted = saveCookieConsent({ analytics: true }, { web: true, storage });
    assert.equal(accepted.analytics, true);
    assert.equal(storage.getItem('umami.disabled'), null);
    assert.deepEqual(loadCookieConsent(storage), accepted);
    assert.equal(seen.length, 2);
  } finally {
    unsubscribe();
  }
});

test('applyCookieConsent is a no-op outside web runtime', () => {
  const storage = createMemoryStorage();
  applyCookieConsent({ version: COOKIE_CONSENT_VERSION, analytics: false }, { web: false, storage });
  assert.equal(storage.getItem('umami.disabled'), null);
});

test('isWebRuntime returns false in Node (no window) and openCookiePreferences notifies listeners', () => {
  assert.equal(isWebRuntime(), false);
  let called = 0;
  const unsubscribe = onOpenCookiePreferences(() => {
    called += 1;
  });
  try {
    openCookiePreferences();
    assert.equal(called, 1);
  } finally {
    unsubscribe();
  }
});

test('index.html gates Umami and Clarity behind orion-cookie-consent', () => {
  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  assert.match(html, new RegExp(COOKIE_CONSENT_KEY));
  assert.match(html, /analyticsAllowed/);
  assert.match(html, /!isDesktop && !isAndroid && analyticsAllowed/);
});
