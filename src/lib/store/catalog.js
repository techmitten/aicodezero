// The App Store catalog: apps built with AI Code Zero that the AI Code Zero team
// has approved. store/catalog.json in the repo is the source; an entry is only
// published once its status is "approved" (scripts/storeAdd.js adds new ones
// as "pending"). Each app is served, installable as a PWA, from its own origin
// by the apps Worker (apps-worker/index.js): https://<slug>.apps.aicodezero.com/.
// Nothing here touches the DOM or Vite, so the build script, the apps Worker
// and the tests share it with the page.

export const APPS_DOMAIN = 'apps.aicodezero.com';
// Where scripts/storePreview.js serves the apps on this computer, which is
// also what `npm run dev` uses (src/lib/store/appsHost.js).
export const PREVIEW_PORT = 8790;
export const PREVIEW_APPS_DOMAIN = `localhost:${PREVIEW_PORT}`;

export const STORE_KINDS = ['app', 'game'];
// One DNS label: the slug is the app's subdomain.
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
// The media files an app folder may publish next to its pages.
export const ICON_FILES = ['icon-192.png', 'icon-512.png'];
export const SCREENSHOT_RE = /^screenshot-\d{1,2}\.(?:webp|png|jpe?g)$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// The preview on localhost has no certificate.
const scheme = (domain) => (/^localhost(?::\d+)?$/.test(domain) ? 'http' : 'https');
export const catalogUrl = (domain = APPS_DOMAIN) => `${scheme(domain)}://${domain}/catalog.json`;
export const appUrl = (slug, domain = APPS_DOMAIN) => `${scheme(domain)}://${slug}.${domain}/`;
export const mediaUrl = (slug, file, domain = APPS_DOMAIN) => `${scheme(domain)}://${domain}/media/${slug}/${file}`;

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

// '' when the entry is publishable, otherwise what's wrong with it.
export function checkEntry(entry) {
  if (!entry || typeof entry !== 'object') return 'not an object';
  if (!SLUG_RE.test(entry.slug || '')) return 'slug must be lowercase letters, digits and dashes';
  if (!isText(entry.name, 60)) return 'name is missing or longer than 60 characters';
  if (!isText(entry.author, 60)) return 'author is missing or longer than 60 characters';
  if (!STORE_KINDS.includes(entry.kind)) return `kind must be one of ${STORE_KINDS.join(', ')}`;
  if (!isText(entry.category, 60)) return 'category is missing';
  if (!isText(entry.description, 300)) return 'description is missing or longer than 300 characters';
  if (!isText(entry.longDescription, 4000)) return 'longDescription is missing';
  if (!Array.isArray(entry.features) || entry.features.some((f) => !isText(f, 120))) return 'features must be a list of short strings';
  if (!Array.isArray(entry.screenshots) || !entry.screenshots.length
    || entry.screenshots.some((file) => !SCREENSHOT_RE.test(file))) return 'screenshots must name screenshot-N.webp/png/jpg files';
  if (!COLOR_RE.test(entry.background || '') || !COLOR_RE.test(entry.themeColor || '')) return 'background and themeColor must be #rrggbb';
  if (!isText(entry.version, 20)) return 'version is missing';
  if (!DATE_RE.test(entry.updatedAt || '')) return 'updatedAt must be YYYY-MM-DD';
  return '';
}

// The public shape of one entry: only these fields leave the repo.
const publicEntry = (entry) => ({
  slug: entry.slug,
  name: entry.name.trim(),
  author: entry.author.trim(),
  kind: entry.kind,
  category: entry.category.trim(),
  description: entry.description.trim(),
  longDescription: entry.longDescription.trim(),
  features: entry.features.map((f) => f.trim()),
  screenshots: [...entry.screenshots],
  background: entry.background,
  themeColor: entry.themeColor,
  version: entry.version.trim(),
  updatedAt: entry.updatedAt,
});

// The approved, valid entries of store/catalog.json, in its order. Pending,
// rejected or malformed entries are left out (the build script reports them).
export const publishedEntries = (entries) => (Array.isArray(entries) ? entries : [])
  .filter((entry) => entry?.status === 'approved' && !checkEntry(entry))
  .filter((entry, i, all) => all.findIndex((other) => other.slug === entry.slug) === i)
  .map(publicEntry);

// The catalog as served (apps.aicodezero.com/catalog.json), checked again on
// arrival: whatever the network sent, only well-formed entries are shown.
export const readCatalog = (body) => publishedEntries(
  (Array.isArray(body?.apps) ? body.apps : []).map((entry) => ({ ...entry, status: 'approved' })),
);

// Search and filter for the browse view.
export function filterEntries(entries, { kind = 'all', query = '' } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    if (kind !== 'all' && entry.kind !== kind) return false;
    if (!words.length) return true;
    const haystack = `${entry.name} ${entry.author} ${entry.category} ${entry.description}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}
