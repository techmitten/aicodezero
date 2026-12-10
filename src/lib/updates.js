// Update check for installs that don't update themselves. Asks GitHub for the
// latest published release of this repo and compares it with the version baked
// into the build (__AICODEZERO_VERSION__, from package.json via vite.config.js).
//
// The desktop app's AppImage builds update themselves instead
// (electron/updater.js), and Microsoft Store installs are left to the Store;
// this check covers every other install.
// Results are cached in localStorage so reloads don't re-ask GitHub, whose
// unauthenticated API allows 60 requests an hour per IP. No React, so
// testing/testUpdates.js can load it in node.

import { logWarn } from './errorLog.js';

export const UPDATE_REPO = 'TechMitten/appblips';
export const RELEASES_URL = `https://github.com/${UPDATE_REPO}/releases/latest`;
// Only the browser version (from source or Docker) links here; the desktop
// app updates itself or links to the installer.
export const UPDATE_GUIDE_URL = 'https://docs.appblips.com/quickstart-source#updating';
// .deb installs can't update themselves (it needs the user's password), so
// their notice spells out the steps and links here for the long version.
export const DESKTOP_UPDATE_GUIDE_URL = 'https://docs.appblips.com/quickstart-desktop#updates';
// Settings → "Check now" on a Microsoft Store install opens AppBlips's page in
// the Store app itself (not apps.microsoft.com in the browser). The desktop
// main process allows exactly this URL through its window-open handler
// (electron/main.js, STORE_APP_URL), so keep the two in step.
export const STORE_URL = 'ms-windows-store://pdp/?productid=9NK9SS4V2N1K';
// The same for a snap install: opens AppBlips in Ubuntu's App Center. Matches
// SNAP_APP_URL in electron/main.js.
export const SNAP_STORE_URL = 'snap://appblips';
// Hourly, so a new release reaches people soon after it is published. One
// request an hour per install stays far below the API limit above.
export const CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const CHECK_CACHE_KEY = 'orion-update-check';

// Substituted at build time; absent when node tests load this file.
export const CURRENT_VERSION = typeof __AICODEZERO_VERSION__ === 'string' ? __AICODEZERO_VERSION__ : '0.0.0';

// The hosted browser version (web.appblips.com) is redeployed from master by
// AppBlips itself, so its visitors have nothing to update: it never checks,
// shows no notice and has no "Check for updates" setting. A copy someone runs
// from source or Docker still checks.
export const HOSTED_WEB_HOST = 'web.appblips.com';
export const isHostedWebHost = (hostname) => String(hostname || '').toLowerCase() === HOSTED_WEB_HOST;
export const isHostedWeb = typeof window !== 'undefined' && isHostedWebHost(window.location?.hostname);

const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

// Semver-ish compare: > 0 when a is newer. A pre-release sorts before its
// release (0.2.0-beta.1 < 0.2.0). Unparseable versions compare as equal.
export function compareVersions(a, b) {
  const pa = VERSION_RE.exec(String(a || '').trim());
  const pb = VERSION_RE.exec(String(b || '').trim());
  if (!pa || !pb) return 0;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff) return diff;
  }
  if (pa[4] === pb[4]) return 0;
  if (!pa[4]) return 1;
  if (!pb[4]) return -1;
  return pa[4] < pb[4] ? -1 : 1;
}

// Whether a link points under this repo's `path`. GitHub writes the owner
// and repo in their canonical case (techmitten/appblips), whatever case the
// request used, and treats them case-insensitively, so compare them that way.
const inRepo = (link, path) => link.toLowerCase().startsWith(`https://github.com/${UPDATE_REPO}/${path}`.toLowerCase());

// GitHub's "latest release" payload -> { version, url, downloadUrl? } or null.
// Drafts and pre-releases are never offered, and links point only into this
// repo. downloadUrl is the .deb itself: .deb installs can't update themselves,
// so their notice downloads the installer instead of opening the release page.
export function parseLatestRelease(json) {
  if (!json || typeof json !== 'object' || json.draft || json.prerelease) return null;
  const version = String(json.tag_name || '').trim().replace(/^v/i, '');
  if (!VERSION_RE.test(version)) return null;
  const html = String(json.html_url || '');
  const url = inRepo(html, 'releases/') ? html : RELEASES_URL;
  const deb = Array.isArray(json.assets)
    ? json.assets.find((a) => /\.deb$/i.test(String(a?.name || '')) && inRepo(String(a?.browser_download_url || ''), 'releases/download/'))
    : null;
  return deb ? { version, url, downloadUrl: deb.browser_download_url } : { version, url };
}

// The latest release, or null when there is none yet (GitHub answers 404).
export async function fetchLatestRelease(fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.github.com/repos/${UPDATE_REPO}/releases/latest`, {
    headers: { accept: 'application/vnd.github+json' },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  return parseLatestRelease(await response.json());
}

const readCache = (storage) => {
  try {
    const cached = JSON.parse(storage?.getItem(CHECK_CACHE_KEY) || 'null');
    return cached && typeof cached.checkedAt === 'number' ? cached : null;
  } catch {
    return null;
  }
};

// A newer release than `current`, or null. Uses the cached answer while it
// is younger than CHECK_INTERVAL_MS; network errors are treated as "no update".
// `force` (Settings → "Check now") skips the cache and throws on failure, so
// the user is never told "up to date" when GitHub couldn't be reached.
export async function checkForUpdate({
  current = CURRENT_VERSION,
  storage = null,
  fetchImpl = fetch,
  now = Date.now(),
  force = false,
} = {}) {
  let release;
  const cached = force ? null : readCache(storage);
  if (cached && now - cached.checkedAt < CHECK_INTERVAL_MS) {
    release = cached.release;
  } else {
    try {
      release = await fetchLatestRelease(fetchImpl);
    } catch (err) {
      logWarn('Update check failed', err);
      if (force) throw err;
      return null;
    }
    try { storage?.setItem(CHECK_CACHE_KEY, JSON.stringify({ checkedAt: now, release })); } catch { /* storage unavailable */ }
  }
  return release && compareVersions(release.version, current) > 0 ? release : null;
}

// The terminal command a .deb install's update notice offers to copy: install
// the .deb the Download button saved. Browsers save to
// ~/Downloads by default; the file name comes from the release, and only a
// plain name is used so nothing odd ends up in a command people paste.
export function debUpdateCommand({ downloadUrl } = {}) {
  let name = '';
  try {
    name = decodeURIComponent(String(downloadUrl || '').split('/').pop() || '');
  } catch { /* malformed escape: use the pattern below */ }
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*\.deb$/.test(name)) name = 'AppBlips-*.deb';
  return `sudo apt install ~/Downloads/${name}`;
}
