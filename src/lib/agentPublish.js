// Prepares a Live Agent project's output files (/home/user/outputs) for
// publishing to Vercel via VercelPublishDialog. Supports full-stack Node.js,
// React/Vite/Next.js, Python (FastAPI/Flask/etc.) projects as well as static
// single-file or multi-page HTML sites (including nested dist/ or site/ folders).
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

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.vercel',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  '.mypy_cache',
]);

const SKIP_FILES = new Set([
  '.ds_store',
  'thumbs.db',
  'cname',
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
]);

const ASSET_SEGMENT_RE = /^[A-Za-z0-9._][A-Za-z0-9._@+ -]{0,99}$/;
const MAX_PUBLISH_PAGES_BYTES = MAX_FILES_BYTES * 2;
const MAX_VERCEL_FILES = 250;
const MAX_VERCEL_SINGLE_FILE_BYTES = 4 * 1024 * 1024;
const MAX_VERCEL_TOTAL_BYTES = 15 * 1024 * 1024;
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

const isIgnoredPath = (path) => {
  const segments = path.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const lower = segments[i].toLowerCase();
    if (i < segments.length - 1 && SKIP_DIRS.has(lower)) return true;
    if (i === segments.length - 1 && (SKIP_FILES.has(lower) || lower.startsWith('.env.'))) return true;
  }
  return false;
};

export const isSafePublishPath = (path) => {
  if (typeof path !== 'string' || !path || path.startsWith('/') || path.endsWith('/') || path.includes('\\')) return false;
  if (isIgnoredPath(path)) return false;
  const segments = path.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || !ASSET_SEGMENT_RE.test(segment))) return false;
  return fitsUstar(path);
};

const dirPrefixOf = (path) => {
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(0, slash + 1) : '';
};

const baseNameOf = (path) => {
  const slash = path.lastIndexOf('/');
  return (slash >= 0 ? path.slice(slash + 1) : path).toLowerCase();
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

const PROJECT_MARKERS = [
  { file: 'vercel.json', kind: 'vercel' },
  { file: 'package.json', kind: 'node' },
  { file: 'requirements.txt', kind: 'python' },
  { file: 'pyproject.toml', kind: 'python' },
];

const API_ROUTE_RE = /(?:^|\/)api\/[^/]+\.(?:js|mjs|cjs|ts|py)$/i;

function findDynamicProjectMarker(clean) {
  const candidates = [];
  for (const file of clean) {
    const base = baseNameOf(file.path);
    const marker = PROJECT_MARKERS.find((m) => m.file === base);
    if (marker) {
      candidates.push({ file, kind: marker.kind, priority: PROJECT_MARKERS.indexOf(marker) });
    }
  }
  if (candidates.length) {
    candidates.sort((a, b) => {
      const depthDiff = depthOf(a.file.path) - depthOf(b.file.path);
      if (depthDiff !== 0) return depthDiff;
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.file.path.localeCompare(b.file.path);
    });
    const best = candidates[0];
    return { entryFile: best.file, rootPrefix: dirPrefixOf(best.file.path), kind: best.kind };
  }

  // Standalone Vercel serverless functions in api/*.js|ts|py without package.json.
  const apiFiles = clean.filter((file) => API_ROUTE_RE.test(file.path));
  if (apiFiles.length) {
    apiFiles.sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));
    const best = apiFiles[0];
    const idx = best.path.toLowerCase().lastIndexOf('api/');
    const rootPrefix = idx > 0 ? best.path.slice(0, idx) : '';
    return { entryFile: best, rootPrefix, kind: 'api' };
  }

  return null;
}

/**
 * Inspects a Live Agent chat's output file list and finds the publishable
 * project root (full-stack Node/Python/Vercel project or static HTML site).
 *
 * Returns null when the outputs don't contain a publishable web project
 * (or when the entry file isn't readable).
 */
export function findAgentPublishPlan(files, isReadable = null) {
  if (!Array.isArray(files) || !files.length) return null;
  const clean = files.filter((file) => (
    typeof file?.path === 'string'
    && file.path.trim()
    && !isIgnoredPath(file.path)
    && (!isReadable || isReadable(file))
  ));
  if (!clean.length) return null;

  // 1. Dynamic / full-stack project (package.json, vercel.json, Python, api/*).
  const dynamic = findDynamicProjectMarker(clean);
  if (dynamic) {
    const { rootPrefix, entryFile, kind } = dynamic;
    const seen = new Set();
    const entries = [];
    for (const file of clean) {
      if (rootPrefix && !file.path.startsWith(rootPrefix)) continue;
      const relPath = rootPrefix ? file.path.slice(rootPrefix.length) : file.path;
      if (!isSafePublishPath(relPath) || seen.has(relPath)) continue;
      seen.add(relPath);
      entries.push({ file, publishPath: relPath });
    }
    if (!entries.length) return null;
    return { rootPrefix, entryFile, entries, kind };
  }

  // 2. Static HTML site: exact index.html at root.
  let entryFile = clean.find((file) => file.path === LANDING_PAGE)
    || clean.find((file) => file.path.toLowerCase() === LANDING_PAGE);

  // 3. Shallowest */index.html (e.g. dist/index.html, site/index.html).
  if (!entryFile) {
    const nested = clean
      .filter((file) => file.path.toLowerCase().endsWith(`/${LANDING_PAGE}`))
      .sort(compareIndexCandidates);
    entryFile = nested[0] || null;
  }

  // 4. A single .html file (e.g. game.html or app/game.html) treated as index.html.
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
  return { rootPrefix, entryFile, entries, kind: 'static' };
}

/**
 * Reads every file in a publish plan and prepares the payload for
 * POST /api/vercel/publish (base64-encoded file list + projectSettings).
 */
export async function buildAgentVercelBundle(plan, readBytes) {
  if (!plan?.entries?.length) throw new Error('Nothing to publish.');
  if (plan.entries.length > MAX_VERCEL_FILES) {
    throw new Error(`Projects up to ${MAX_VERCEL_FILES} files can be published directly to Vercel.`);
  }

  const files = [];
  let totalBytes = 0;
  for (const { file, publishPath } of plan.entries) {
    const bytes = await readBytes(file);
    if (!(bytes instanceof Uint8Array)) continue;
    if (bytes.byteLength > MAX_VERCEL_SINGLE_FILE_BYTES) {
      throw new Error(`${publishPath} is larger than the 4 MB single-file upload limit.`);
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_VERCEL_TOTAL_BYTES) {
      throw new Error('This project is larger than the 15 MB direct-upload limit.');
    }
    files.push({
      file: publishPath,
      data: bytesToBase64(bytes),
    });
  }

  if (!files.length) throw new Error('Nothing to publish.');
  const kind = plan.kind || 'static';
  const projectSettings = kind === 'static' ? { framework: null } : null;
  return {
    files,
    kind,
    projectSettings,
    totalBytes,
  };
}

/**
 * Legacy static-site bundle helper (splits flat HTML pages from static assets).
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
