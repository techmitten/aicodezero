// "Remix on AppBlips" widget and manifest helpers for published sites.
// When enabled in PublishDialog (on by default), published sites include:
//   1. `aicodezero-remix.json` — clean project metadata and HTML pages.
//   2. A floating "Remix on AppBlips" widget that opens a copy of the
//      project in the web version (`https://web.appblips.com/?remix=...`).

export const REMIX_MANIFEST_PATH = 'aicodezero-remix.json';
export const REMIX_SCHEME = 'aicodezero';
export const REMIX_WEB_URL = 'https://web.appblips.com';
export const REMIX_WIDGET_ID = 'aicodezero-remix-widget';

const VALID_STUDIO_MODES = new Set(['app', 'website', 'game']);

/**
 * Builds the JSON manifest uploaded alongside a published site so AppBlips
 * can fetch a clean copy of the project for remixing.
 */
export function buildRemixManifest({ projectName, studioMode, files, singleFile = false }) {
  const name = (projectName || 'Remixed Project').trim() || 'Remixed Project';
  const mode = VALID_STUDIO_MODES.has(studioMode) ? studioMode : 'app';
  const cleanFiles = {};
  if (files && typeof files === 'object') {
    for (const [pageName, content] of Object.entries(files)) {
      if (typeof content === 'string') cleanFiles[pageName] = content;
    }
  }
  return JSON.stringify({
    version: 1,
    name,
    studioMode: mode,
    ...(singleFile && Object.keys(cleanFiles).length === 1 && cleanFiles['index.html'] ? { singleFile: true } : {}),
    files: cleanFiles,
  });
}

/**
 * Parses a remix source URL from either a custom-protocol deep link
 * (`aicodezero://remix?url=...`) or a web query string (`?remix=...`).
 * Returns a normalized http(s) URL string, or '' if missing/invalid.
 */
export function parseRemixUrl(input) {
  if (!input || typeof input !== 'string') return '';
  const trimmed = input.trim();
  let raw = '';
  try {
    if (trimmed.toLowerCase().startsWith(`${REMIX_SCHEME}://`)) {
      const parsed = new URL(trimmed);
      if (parsed.hostname.toLowerCase() !== 'remix') return '';
      raw = parsed.searchParams.get('url') || '';
    } else if (trimmed.startsWith('?') || trimmed.includes('remix=')) {
      const search = trimmed.startsWith('?') ? trimmed : new URL(trimmed).search;
      raw = new URLSearchParams(search).get('remix') || '';
    } else {
      return '';
    }
  } catch {
    return '';
  }
  if (!raw) return '';
  try {
    const target = new URL(raw);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return '';
    return target.origin;
  } catch {
    return '';
  }
}

/**
 * Builds the self-contained HTML/CSS/JS snippet for the floating
 * "Remix on AppBlips" widget.
 */
export function buildRemixWidgetHtml({ fallbackOrigin = '' } = {}) {
  const safeOrigin = JSON.stringify(fallbackOrigin || '');
  const safeWebUrl = JSON.stringify(REMIX_WEB_URL);
  return `<!-- AppBlips Remix Widget -->
<style>
#${REMIX_WIDGET_ID} {
  position: fixed;
  bottom: max(16px, env(safe-area-inset-bottom, 16px));
  right: 16px;
  z-index: 2147483646;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  border-radius: 9999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(15, 23, 42, 0.92);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  color: #f8fafc;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.01em;
  box-shadow: 0 8px 24px -4px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.06);
  cursor: pointer;
  text-decoration: none;
  transition: transform 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  box-sizing: border-box;
}
#${REMIX_WIDGET_ID}:hover {
  background: rgba(30, 41, 59, 0.96);
  transform: translateY(-1px);
  box-shadow: 0 12px 28px -4px rgba(239, 68, 68, 0.4), 0 0 0 1px rgba(248, 113, 113, 0.45);
}
#${REMIX_WIDGET_ID}:active {
  transform: translateY(0);
}
#${REMIX_WIDGET_ID}:focus-visible {
  outline: 2px solid #f87171;
  outline-offset: 2px;
}
#${REMIX_WIDGET_ID} svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: #f87171;
}
</style>
<button id="${REMIX_WIDGET_ID}" type="button" aria-label="Remix on AppBlips">
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/>
  </svg>
  <span>Remix on AppBlips</span>
</button>
<script>
(function () {
  var btn = document.getElementById('${REMIX_WIDGET_ID}');
  if (!btn) return;
  btn.addEventListener('click', function () {
    var origin = (window.location.origin && window.location.origin !== 'null' && !window.location.origin.startsWith('file:'))
      ? window.location.origin
      : ${safeOrigin};
    if (!origin) return;
    var webUrl = ${safeWebUrl} + '/?remix=' + encodeURIComponent(origin);
    var opened = window.open(webUrl, '_blank', 'noopener,noreferrer');
    if (!opened) window.location.href = webUrl;
  });
})();
</script>
<!-- End AppBlips Remix Widget -->`;
}

/**
 * Injects the "Remix on AppBlips" widget into an HTML document.
 */
export function injectRemixWidget(html, options = {}) {
  if (!html || typeof html !== 'string') return html;
  if (html.includes(`id="${REMIX_WIDGET_ID}"`)) return html;
  const snippet = buildRemixWidgetHtml(options);
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${snippet}\n</body>`);
  }
  return `${html}\n${snippet}`;
}

/**
 * Fetches a published project's remix manifest via `/api/remix`.
 */
export async function fetchRemixProject(siteOrigin) {
  const response = await fetch(`/api/remix?url=${encodeURIComponent(siteOrigin)}`);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Could not load project to remix (error ${response.status}).`);
  }
  if (!response.ok || data?.error) {
    throw new Error(data?.error || 'Could not load project to remix.');
  }
  return data;
}

// A draft made through the AppBlips connector for Claude
// (electron/server/mcpApi.js) opens from its editor link,
// `https://web.appblips.com/?draft=<id>`. Returns the id, or ''.
export const DRAFT_PARAM = 'draft';
export function parseDraftId(search) {
  try {
    const id = new URLSearchParams(search || '').get(DRAFT_PARAM) || '';
    return /^[A-Za-z0-9_-]{22}$/.test(id) ? id : '';
  } catch {
    return '';
  }
}

// -> { name, studioMode, files }, as fetchRemixProject.
export async function fetchDraftProject(id) {
  const response = await fetch(`/api/mcp/drafts/${encodeURIComponent(id)}`);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`Could not load the draft (error ${response.status}).`);
  }
  if (!response.ok || data?.error) throw new Error(data?.error || 'Could not load the draft.');
  return data;
}
