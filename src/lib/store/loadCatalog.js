// The App Store's catalog for the page: the live list from the apps Worker
// (newly approved apps appear without an app update), or the list this build
// shipped with when that can't be reached. Icons and screenshots of the
// shipped apps come with the build, so browsing works offline.
import bundledCatalog from '../../../store/catalog.json';
import { publishedEntries, readCatalog } from './catalog.js';
import { STORE_CATALOG_URL, storeMediaUrl } from './appsHost.js';

const bundledMedia = import.meta.glob(
  ['../../../store/apps/*/icon-192.png', '../../../store/apps/*/screenshot-*.{webp,png,jpg,jpeg}'],
  { eager: true, query: '?url', import: 'default' },
);

const mediaFor = (slug, file) => bundledMedia[`../../../store/apps/${slug}/${file}`] || storeMediaUrl(slug, file);

// Adds the image addresses the page shows.
const withMedia = (entry) => ({
  ...entry,
  icon: mediaFor(entry.slug, 'icon-192.png'),
  screenshotUrls: entry.screenshots.map((file) => mediaFor(entry.slug, file)),
});

export const BUNDLED_CATALOG = publishedEntries(bundledCatalog).map(withMedia);

const TIMEOUT_MS = 6000;
let live = null;

// -> { entries, live: boolean }. Asked once per session; a failure is retried
// the next time the App Store opens.
export function loadCatalog({ fetchImpl = fetch } = {}) {
  live ||= fetchImpl(STORE_CATALOG_URL, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: 'no-cache' })
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .then((body) => {
      const entries = readCatalog(body);
      if (!entries.length) throw new Error('empty catalog');
      return { entries: entries.map(withMedia), live: true };
    })
    .catch((err) => {
      console.warn('[store] using the built-in catalog:', err?.message || err);
      live = null;
      return { entries: BUNDLED_CATALOG, live: false };
    });
  return live;
}
