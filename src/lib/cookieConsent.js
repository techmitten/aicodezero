import { safeStorage } from './config.js';
import { isDesktop } from './desktop.js';
import { isAndroidApp } from './saveFile.js';

export const COOKIE_CONSENT_KEY = 'orion-cookie-consent';
export const COOKIE_CONSENT_VERSION = 1;

const UMAMI_SCRIPT_SRC = 'https://umami.techmitten.com/script.js';
const UMAMI_WEBSITE_ID = 'd5b8a23c-5f0b-41ee-a4b1-508e45512d23';
const CLARITY_PROJECT_ID = 'zo1p7or7gh';
const CLARITY_SCRIPT_SRC = `https://www.clarity.ms/tag/${CLARITY_PROJECT_ID}`;
const CLARITY_COOKIE_NAMES = ['_clck', '_clsk', 'CLID', 'ANONCHK', 'MR', 'MUID', 'SM'];

const consentListeners = new Set();
const preferencesListeners = new Set();

export function isWebRuntime() {
  if (typeof window === 'undefined') return false;
  if (isDesktop || window.location?.protocol === 'appblips:') return false;
  if (isAndroidApp() || Boolean(window.androidBridge)) return false;
  return true;
}

export function parseCookieConsent(raw) {
  if (!raw) return null;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.version !== COOKIE_CONSENT_VERSION) return null;
    if (typeof parsed.analytics !== 'boolean') return null;
    return {
      version: COOKIE_CONSENT_VERSION,
      necessary: true,
      analytics: parsed.analytics,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return null;
  }
}

export function loadCookieConsent(storage = safeStorage('local')) {
  try {
    return parseCookieConsent(storage?.getItem(COOKIE_CONSENT_KEY));
  } catch {
    return null;
  }
}

function clearCookieEverywhere(name) {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  const host = window.location?.hostname || '';
  const parts = host.split('.');
  const domains = [''];
  for (let i = 0; i < parts.length - 1; i += 1) {
    domains.push(`.${parts.slice(i).join('.')}`);
  }
  const expires = 'Thu, 01 Jan 1970 00:00:00 GMT';
  for (const domain of domains) {
    const domainPart = domain ? `; domain=${domain}` : '';
    document.cookie = `${name}=; expires=${expires}; path=/${domainPart}`;
  }
}

function injectAnalyticsScripts() {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  try {
    const head = document.head || document.getElementsByTagName('head')[0];
    if (!head) return;

    if (!document.querySelector(`script[src="${UMAMI_SCRIPT_SRC}"]`)) {
      const umami = document.createElement('script');
      umami.defer = true;
      umami.src = UMAMI_SCRIPT_SRC;
      umami.setAttribute('data-website-id', UMAMI_WEBSITE_ID);
      head.appendChild(umami);
    }

    if (!document.querySelector(`script[src="${CLARITY_SCRIPT_SRC}"]`)) {
      window.clarity = window.clarity || function clarityQueue(...args) {
        (window.clarity.q = window.clarity.q || []).push(args);
      };
      const clarity = document.createElement('script');
      clarity.async = true;
      clarity.src = CLARITY_SCRIPT_SRC;
      head.appendChild(clarity);
    }
  } catch {
    // Ignore script injection errors in restricted environments.
  }
}

export function applyCookieConsent(consent, { web = isWebRuntime(), storage = safeStorage('local') } = {}) {
  if (!web) return;
  const analyticsAllowed = Boolean(consent?.analytics);
  try {
    if (analyticsAllowed) {
      storage?.removeItem?.('umami.disabled');
      if (typeof window !== 'undefined' && typeof window.clarity === 'function') {
        window.clarity('consent', true);
      }
      injectAnalyticsScripts();
    } else {
      storage?.setItem?.('umami.disabled', '1');
      if (typeof window !== 'undefined' && typeof window.clarity === 'function') {
        window.clarity('consent', false);
      }
      for (const name of CLARITY_COOKIE_NAMES) {
        clearCookieEverywhere(name);
      }
    }
  } catch {
    // Ignore storage/cookie errors in restricted environments.
  }
}

export function saveCookieConsent({ analytics }, options = {}) {
  const storage = options.storage !== undefined ? options.storage : safeStorage('local');
  const record = {
    version: COOKIE_CONSENT_VERSION,
    necessary: true,
    analytics: Boolean(analytics),
    updatedAt: new Date().toISOString(),
  };
  try {
    storage?.setItem?.(COOKIE_CONSENT_KEY, JSON.stringify(record));
  } catch {
    // Storage unavailable; apply for the current session only.
  }
  applyCookieConsent(record, { web: options.web, storage });
  consentListeners.forEach((listener) => listener(record));
  return record;
}

export function onCookieConsentChange(listener) {
  consentListeners.add(listener);
  return () => consentListeners.delete(listener);
}

export function openCookiePreferences() {
  preferencesListeners.forEach((listener) => listener());
}

export function onOpenCookiePreferences(listener) {
  preferencesListeners.add(listener);
  return () => preferencesListeners.delete(listener);
}
