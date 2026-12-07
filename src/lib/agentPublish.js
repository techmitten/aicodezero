// Prepares a Live Agent project's output files (/home/user/outputs) for
// publishing to Surge via PublishDialog. Supports single-file HTML pages,
// multi-page sites, and static sites with JS/CSS/images/fonts (including
// sites nested in a subfolder like dist/ or site/).
import { LANDING_PAGE, MAX_FILES_BYTES, MAX_PAGES, validatePageName } from './pages.js';
import { bytesToBase64 } from './siteImages.js';

const PREFERRED_ROOT_DIRS = new Map([
  ['dist/', 0],
  ['build/', 1],
  ['out/', 2],
  ['public/', 3],
  ['site/', 4],
  ['web/', 5],
]);

const ASSET_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._@+ -]{0,99}$/;
const MAX_PUBLISH_PAGES_BYTES = MAX_FILES_BYTES * 2;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const fitsUstar = (relPath) => {
  const full = `site/${relPath}`;
  if (encoder.encode(full).length <= 100) return true;
  for (let i = full.indexOf('/'); i !== -1; i = full.indexOf('/', i + 1)) {
    const prefix = full.slice(0, i);
    const name = full.slice(i + 1);
    if (name && encoder.encode(prefix).length <= 155 && encoder.encode(name).length <= 100) return true;
  }
  return false;
};

export const isSafePublishPath = (path) => {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.endsWith('/') || path.includes('\\')) return false;
  if (path.toLowerCase() === 'cname') return false;
  const segments = path.split('/');
  if (segments.some((segment) => !ASSET_SEGMENT_RE.test(segment))) return false;
  return fitsUstar(path);
};

const dirPrefixOf = (path) => {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash + 1) : '';
};

const depthOf = (path) => {
  let count = 0;
  for (let i = 0; i < path.length; i += 1) if (path[i] === '/') count += 1;
  return count;
};

const compareIndexCandidates = (a, b) => {
  const depthDiff = depthOf(a.path) - depthOf(b.path);
  if (depthDiff !== 0) return depthDiff;
  const aPref = PREFERRED_ROOT_DIRS.get(dirPrefixOf(a.path).toLowerCase()) ?? 99;
  const bPref = PREFERRED_ROOT_DIRS.get(dirPrefixOf(b.path).toLowerCase()) ?? 99;
  if (aPref !== bPref) return aPref - bPref;
  return a.path.localeCompare(b.path);
};

/**
 * Inspects a Live Agent chat's output file list and finds the publishable
 * static site root, if any.
 *
 * Returns null when the outputs don't contain a publishable web entry point
 * (or when the entry HTML isn't readable).
 */
export function findAgentPublishPlan(files, isReadable = null) {
  if (!Array.isArray(files) || !files.length) return null;
  const clean = files.filter((file) => typeof file?.path === 'string' && file.path.trim() && (!isReadable || isReadable(file)));
  if (!clean.length) return null;

  // 1. Exact index.html at root.
  let entryFile = clean.find((file) => file.path === LANDING_PAGE)
    || clean.find((file) => file.path.toLowerCase() === LANDING_PAGE);

  // 2. Shallowest */index.html (e.g. dist/index.html, site/index.html).
  if (!entryFile) {
    const nested = clean
      .filter((file) => file.path.toLowerCase().endsWith(`/${LANDING_PAGE}`))
      .sort(compareIndexCandidates);
    entryFile = nested[0] || null;
  }

  // 3. A single .html file (e.g. game.html or app/game.html) treated as index.html.
  if (!entryFile) {
    const htmlFiles = clean.filter((file) => file.path.toLowerCase().endsWith('.html'));
    const rootHtml = htmlFiles.filter((file) => !file.path.includes('/'));
    if (rootHtml.length === 1) entryFile = rootHtml[0];
    else if (htmlFiles.length === 1) entryFile = htmlFiles[0];
  }

  if (!entryFile) return null;

  const rootPrefix = dirPrefixOf(entryFile.path);
  const seen = new Set();
  const entries = [];

  for (const file of clean) {
    if (rootPrefix && !file.path.startsWith(rootPrefix)) continue;
    const relPath = rootPrefix ? file.path.slice(rootPrefix.length) : file.path;
    const publishPath = file === entryFile ? LANDING_PAGE : relPath;
    if (!isSafePublishPath(publishPath) || seen.has(publishPath)) continue;
    seen.add(publishPath);
    entries.push({ file, publishPath });
  }

  if (!seen.has(LANDING_PAGE)) return null;
  return { rootPrefix, entryFile, entries };
}

/**
 * Reads every file in a publish plan and splits them into:
 *   - `pages`: flat valid .html pages (always including index.html) that go
 *     through PublishDialog's HTML transforms (Tailwind, noindex, PWA, Remix,
 *     favicon links, password gate).
 *   - `assets`: base64-encoded supporting static files (CSS, JS, images,
 *     fonts, JSON, nested HTML, etc.).
 */
export async function buildAgentPublishBundle(plan, readBytes) {
  if (!plan?.entries?.length) throw new Error('Nothing to publish.');

  // Read index.html first so it is always placed in `pages`.
  const ordered = [
    ...plan.entries.filter((entry) => entry.publishPath === LANDING_PAGE),
    ...plan.entries.filter((entry) => entry.publishPath !== LANDING_PAGE),
  ];

  const pages = {};
  const assets = {};
  let pagesCount = 0;
  let pagesBytes = 0;

  for (const { file, publishPath } of ordered) {
    const bytes = await readBytes(file);
    if (!(bytes instanceof Uint8Array)) continue;

    const isLanding = publishPath === LANDING_PAGE;
    if (isLanding || (validatePageName(publishPath) && pagesCount < MAX_PAGES)) {
      const html = decoder.decode(bytes);
      if (isLanding) {
        if (html.length > MAX_PUBLISH_PAGES_BYTES) {
          throw new Error('This project’s index.html is too big to publish.');
        }
        pages[LANDING_PAGE] = html;
        pagesCount += 1;
        pagesBytes += html.length;
        continue;
      }
      if (pagesBytes + html.length <= MAX_PUBLISH_PAGES_BYTES) {
        pages[publishPath] = html;
        pagesCount += 1;
        pagesBytes += html.length;
        continue;
      }
    }

    assets[publishPath] = bytesToBase64(bytes);
  }

  if (!pages[LANDING_PAGE]) throw new Error('Nothing to publish.');
  return {
    pages,
    assets: Object.keys(assets).length ? assets : null,
  };
}
