// Multi-file project helpers. A project version stores `files`, a map of
// filename -> text. HTML entries are pages (each a full document) and
// `index.html` is always the landing page; single-page apps are simply
// `{ 'index.html': html }`. Games may also carry the .css and .js files their
// pages load (assembleDocument joins them back together for the preview).

export const LANDING_PAGE = 'index.html';
export const MAX_PAGES = 12;
// Pages plus the stylesheets and scripts they load.
export const MAX_FILES = 24;
// Every version snapshots all pages, so keep any single version comfortably
// small.
export const MAX_FILES_BYTES = 400 * 1024;

const PAGE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}\.html$/;

export function validatePageName(name) {
  return typeof name === 'string' && PAGE_NAME_RE.test(name);
}

const FILE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}\.(?:html|css|js)$/;

/** A page, stylesheet or script name a project may hold: flat, lowercase. */
export function validateFileName(name) {
  return typeof name === 'string' && FILE_NAME_RE.test(name);
}

export const isPageFile = (name) => typeof name === 'string' && name.endsWith('.html');

// The language a file's code is written in, for code fences and highlighting.
export const fileLanguage = (name) => (name?.endsWith('.js') ? 'js' : name?.endsWith('.css') ? 'css' : 'html');

/**
 * Normalize a link target to a page filename, or null if it isn't an internal
 * page link. Accepts `about.html`, `./about.html`, `/about.html`, `/about`,
 * `about`, `about.html#team`, `?x=1`, and `/` / `index.html` for the landing
 * page. Absolute URLs (any scheme or `//host`) and bare `#hash` return null.
 */
export function resolvePageLink(href) {
  if (typeof href !== 'string') return null;
  const raw = href.trim();
  if (!raw || raw[0] === '#' || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return null;
  let path = raw.split('#')[0].split('?')[0];
  if (path === '') return null; // "?x=1": same page
  path = path.replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  if (path === '') return LANDING_PAGE;
  if (path.includes('/')) return null;
  if (!path.endsWith('.html')) path += '.html';
  return validatePageName(path) ? path : null;
}

export function getHash(href) {
  const i = typeof href === 'string' ? href.indexOf('#') : -1;
  return i >= 0 ? href.slice(i + 1) : '';
}

export function makeFiles(landingHtml) {
  return landingHtml ? { [LANDING_PAGE]: landingHtml } : {};
}

export function getLanding(files) {
  return (files && files[LANDING_PAGE]) || '';
}

// Old/foreign version objects may only carry `code`.
export function versionFiles(version) {
  if (!version) return {};
  if (version.files && typeof version.files === 'object') return version.files;
  return makeFiles(version.code);
}

/** The HTML pages, landing page first. Stylesheets and scripts are left out. */
export function pageNames(files) {
  const names = Object.keys(files || {}).filter(isPageFile);
  return [LANDING_PAGE, ...names.filter((n) => n !== LANDING_PAGE).sort()].filter((n) => names.includes(n));
}

/** Every file: the pages (landing page first), then stylesheets, then scripts. */
export function fileNames(files) {
  const names = Object.keys(files || {});
  const byExt = (ext) => names.filter((n) => n.endsWith(ext)).sort();
  const pages = pageNames(files);
  const known = new Set([...pages, ...byExt('.css'), ...byExt('.js')]);
  return [...pages, ...byExt('.css'), ...byExt('.js'), ...names.filter((n) => !known.has(n)).sort()];
}

/** Applies `fn` to every page; stylesheets and scripts pass through unchanged. */
export function mapPages(files, fn) {
  return Object.fromEntries(Object.entries(files || {}).map(([name, text]) => [name, isPageFile(name) ? fn(text, name) : text]));
}

export function filesSize(files) {
  return Object.values(files || {}).reduce((sum, html) => sum + (html ? html.length : 0), 0);
}

/** Returns an error string if `files` violates page-count/size limits, else null. */
export function checkFilesLimits(files) {
  if (pageNames(files).length > MAX_PAGES) return `A site can have at most ${MAX_PAGES} pages.`;
  if (Object.keys(files || {}).length > MAX_FILES) return `A project can have at most ${MAX_FILES} files.`;
  if (filesSize(files) > MAX_FILES_BYTES) return 'This site is too large to save. Remove or shorten a page.';
  return null;
}

// Skip comments and raw text when looking for markup. Match the whole script
// so examples in its source cannot be mistaken for links or stylesheets.
const NON_MARKUP_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

/** Internal page links in `html` that point at pages missing from `files`. */
export function findBrokenLinks(files, { explicitFilesOnly = false } = {}) {
  const broken = [];
  const anchorRe = /<a\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  for (const name of pageNames(files)) {
    const markup = files[name].replace(NON_MARKUP_RE, '');
    for (const [, attrs] of markup.matchAll(anchorRe)) {
      const href = attrValue(attrs, 'href');
      const localPath = localAssetPath(href);
      const fileLink = /\.html$/i.test(localPath || '');
      // Apps and games can use extensionless routes handled by their own code.
      const target = fileLink ? localPath : explicitFilesOnly ? null : resolvePageLink(href);
      if (target && (typeof files[target] !== 'string' || !files[target].trim())) broken.push({ page: name, target });
    }
  }
  return broken;
}

const MAX_LINK_TARGETS = 80;

// Element ids in a page's markup (scripts, styles and comments excluded),
// in document order.
function anchorIds(html) {
  let markup = String(html || '');
  for (let prev; prev !== markup;) {
    prev = markup;
    markup = markup.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  }
  const ids = [];
  const re = /<[a-zA-Z][a-zA-Z0-9-]*\b[^>]*?\sid\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
  let m;
  while ((m = re.exec(markup))) {
    const id = (m[1] ?? m[2]).trim();
    if (id && !/\s/.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Suggestions for a link's href in the click-to-edit bar: sections on the
 * current page (`#id`), the site's other pages, then their sections
 * (`about.html#team`). Each is `{ value, label }`.
 */
export function collectLinkTargets(files, activePage = LANDING_PAGE) {
  const targets = [];
  const names = pageNames(files);
  anchorIds(files?.[activePage]).forEach((id) => targets.push({ value: `#${id}`, label: 'Section on this page' }));
  names.filter((n) => n !== activePage).forEach((n) => {
    const title = pageTitle(files[n]);
    targets.push({ value: n, label: title ? `${pageLabel(n)} page · ${title}` : `${pageLabel(n)} page` });
  });
  names.filter((n) => n !== activePage).forEach((n) => {
    anchorIds(files[n]).forEach((id) => targets.push({ value: `${n}#${id}`, label: `Section on the ${pageLabel(n)} page` }));
  });
  return targets.slice(0, MAX_LINK_TARGETS);
}

export function pageTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html || '');
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

/**
 * Renders the project's code for an LLM prompt. A single page keeps the
 * classic "Current <noun> Code" block. With several files each is fenced under
 * its filename, until `budget` characters are used; the rest are listed by
 * name so the model can pull them in with view_code.
 */
export function formatFilesForPrompt(files, noun = 'app', budget = 60000) {
  const names = fileNames(files);
  if (names.length <= 1) {
    return `Current ${noun} Code:\n\`\`\`html\n${getLanding(files)}\n\`\`\``;
  }
  let used = 0;
  const shown = [];
  const omitted = [];
  for (const name of names) {
    const text = files[name];
    if (shown.length === 0 || used + text.length <= budget) {
      shown.push(`=== ${name} ===\n\`\`\`${fileLanguage(name)}\n${text}\n\`\`\``);
      used += text.length;
    } else {
      omitted.push(`${name} (${text.length} chars)`);
    }
  }
  const onlyPages = names.every(isPageFile);
  return `Current ${noun} files (${names.length} ${onlyPages ? 'pages' : 'files'}; index.html is the ${onlyPages ? 'landing page' : 'page that loads the others'}):\n\n${shown.join('\n\n')}` +
    (omitted.length ? `\n\nNot shown (use view_code with the file parameter to read): ${omitted.join(', ')}` : '');
}

// Short human label for a page: "Home", "About", "Our menu".
export function pageLabel(name) {
  if (name === LANDING_PAGE) return 'Home';
  const words = name.replace(/[.]html$/, '').replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const STREAMED_PATH_RE = /^[\w./-]{1,160}\.[a-z0-9]{1,12}$/i;
const cleanStreamedPath = (raw) => {
  const cleaned = String(raw || '').trim().replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  return STREAMED_PATH_RE.test(cleaned) && !cleaned.includes('..') ? cleaned : null;
};

// Which file a partially streamed tool call is writing, or null while that is
// not known yet. `file` (edits) is null/absent for the landing page, but an
// absent key is indistinguishable from "not streamed yet", so only an explicit
// value counts; `name` is create_page's / create_file's target, and `path` is
// used by codebase tools (including multi-file apply_file_changes batches).
export const sniffStreamedPage = (toolName, argsJson) => {
  if (toolName === 'create_page') {
    const m = /"name"\s*:\s*"([a-z0-9-]{1,40}\.html)"/.exec(argsJson);
    return m ? m[1] : null;
  }
  if (toolName === 'create_file') {
    const m = /"(?:name|path)"\s*:\s*"([^"]+)"/.exec(argsJson);
    return m ? cleanStreamedPath(m[1]) : null;
  }
  if (toolName === 'apply_surgical_edits') {
    const m = /"(?:file|path)"\s*:\s*(?:"([^"]+)"|null)/.exec(argsJson);
    if (m) return m[1] ? cleanStreamedPath(m[1]) : 'index.html';
  }
  if (toolName === 'apply_file_changes') {
    let latest = null;
    const re = /"path"\s*:\s*"([^"]+)"/g;
    let m;
    while ((m = re.exec(argsJson)) !== null) {
      const cleaned = cleanStreamedPath(m[1]);
      if (cleaned) latest = cleaned;
    }
    return latest;
  }
  return null;
};

// --- Stylesheets and scripts (games) ----------------------------------------

// The project file a <script src> / <link href> points at: "./main.js",
// "/main.js" and "main.js?v=2" all mean main.js. Null for anything that is not
// a relative reference (a CDN URL, //host, data:, blob:, a bare #hash).
export function localAssetPath(ref) {
  if (typeof ref !== 'string') return null;
  const raw = ref.trim();
  if (!raw || raw[0] === '#' || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) return null;
  const path = raw.split('#')[0].split('?')[0].replace(/^(\.\/)+/, '').replace(/^\/+/, '');
  return path || null;
}

const attrValue = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3]) : null;
};
const hasAttr = (attrs, name) => new RegExp(`(?:^|\\s)${name}(?:\\s*=|\\s|$)`, 'i').test(attrs);
const withoutAttrs = (attrs, names) => {
  const kept = names.reduce(
    (out, name) => out.replace(new RegExp(`\\s${name}(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?(?=\\s|$)`, 'gi'), ''),
    ` ${attrs}`,
  ).trim();
  return kept ? ` ${kept}` : '';
};

// <script src="..."></script> and <link rel="stylesheet" href="..."> tags
// with a relative reference, in document order: { kind, tag, attrs, path, index }.
const ASSET_TAG_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b([^>]*)>[\s\S]*?(?:<\/\1\s*>|$)|<link\b([^>]*?)\/?>/gi;
function localAssetTags(html) {
  const tags = [];
  for (const match of html.matchAll(ASSET_TAG_RE)) {
    const [tag, rawTag, rawAttrs, linkAttrs] = match;
    if (rawTag?.toLowerCase() === 'script' && /<\/script\s*>$/i.test(tag)) {
      const path = localAssetPath(attrValue(rawAttrs, 'src'));
      if (path) tags.push({ kind: 'script', tag, attrs: rawAttrs, path, index: match.index });
    } else if (linkAttrs && /(?:^|\s)stylesheet(?:\s|$)/i.test(attrValue(linkAttrs, 'rel') || '')) {
      const path = localAssetPath(attrValue(linkAttrs, 'href'));
      if (path) tags.push({ kind: 'style', tag, attrs: linkAttrs, path, index: match.index });
    }
  }
  return tags;
}

/** Scripts and stylesheets the pages load that are missing from `files`. */
export function findMissingAssets(files) {
  const missing = [];
  for (const page of pageNames(files)) {
    for (const { path } of localAssetTags(files[page])) {
      if (!Object.hasOwn(files, path) || typeof files[path] !== 'string') missing.push({ page, target: path });
    }
  }
  return missing;
}

// How a local script's tag reads in index.html: 'module' or 'script'.
export function scriptKind(files, name) {
  for (const page of pageNames(files)) {
    for (const t of localAssetTags(files[page])) {
      if (t.kind === 'script' && t.path === name) {
        return (attrValue(t.attrs, 'type') || '').trim().toLowerCase() === 'module' ? 'module' : 'script';
      }
    }
  }
  return 'script';
}

const countLines = (text) => {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};

/**
 * One page as a single document: each project script and stylesheet it loads
 * is written into the page in place of its tag (with a sourceURL, so errors
 * name the file). The sandboxed preview has no server to fetch them from.
 * Classic scripts marked defer or async move to the end of <body>, where an
 * inline script sees the parsed page as a deferred one would. References to
 * files the project lacks are left as they are.
 *
 * Returns { html, segments }: where each inlined file sits, so a line of the
 * document can be traced back to its file (sourceLineOf).
 */
export function assembleDocumentWithMap(files, page = LANDING_PAGE) {
  const html = files?.[page];
  if (typeof html !== 'string') return { html: '', segments: [] };
  const tags = localAssetTags(html).filter((t) => typeof files[t.path] === 'string');
  if (!tags.length) return { html, segments: [] };
  let out = '';
  let last = 0;
  const deferred = [];
  const segments = [];
  // Adds an inlined file at the end of `out`. Its code starts right after
  // the opening tag, so a browser that counts lines from the script's start
  // (with the sourceURL) gives the line in the file itself.
  const place = (file, open, code, close, tagText) => {
    const docStart = countLines(out) + countLines(open) + 1;
    out += `${open}${code}\n${close}`;
    segments.push({ file, docStart, docEnd: docStart + countLines(code), added: countLines(`${open}${code}\n${close}`) - countLines(tagText) });
  };
  for (const t of tags) {
    out += html.slice(last, t.index);
    last = t.index + t.tag.length;
    if (t.kind === 'style') {
      const media = attrValue(t.attrs, 'media');
      const css = files[t.path].replace(/<\/style/gi, '<\\/style');
      place(t.path, `<style${media ? ` media="${media}"` : ''}>`, css, `/*# sourceURL=${t.path} */\n</style>`, t.tag);
      continue;
    }
    const isModule = (attrValue(t.attrs, 'type') || '').trim().toLowerCase() === 'module';
    const js = files[t.path].replace(/<\/script/gi, '<\\/script');
    const open = `<script${withoutAttrs(t.attrs, ['src', 'defer', 'async', 'integrity', 'crossorigin'])}>`;
    if (!isModule && (hasAttr(t.attrs, 'defer') || hasAttr(t.attrs, 'async'))) {
      deferred.push({ file: t.path, open, js });
      // The tag itself is gone from here.
      if (countLines(t.tag)) segments.push({ file: null, docStart: countLines(out) + 1, docEnd: countLines(out) + 1, added: -countLines(t.tag) });
    } else {
      place(t.path, open, js, `//# sourceURL=${t.path}\n</script>`, t.tag);
    }
  }
  if (deferred.length) {
    const rest = html.slice(last);
    const end = rest.search(/<\/body\s*>(?![\s\S]*<\/body\s*>)/i);
    out += end >= 0 ? rest.slice(0, end) : rest;
    for (const d of deferred) {
      if (!out.endsWith('\n')) out += '\n';
      place(d.file, d.open, d.js, `//# sourceURL=${d.file}\n</script>`, '');
    }
    out += `\n${end >= 0 ? rest.slice(end) : ''}`;
  } else {
    out += html.slice(last);
  }
  return { html: out, segments };
}

export const assembleDocument = (files, page = LANDING_PAGE) => assembleDocumentWithMap(files, page).html;

/** Just the pages, each with the stylesheets and scripts it loads written in. */
export const assemblePages = (files) => Object.fromEntries(pageNames(files).map((name) => [name, assembleDocument(files, name)]));

/**
 * Which file and line a line of an assembled document comes from: the
 * inlined file it falls in, or otherwise the page itself (lines the inlined
 * files added above it taken off). `page` is the assembled page's name.
 */
export function sourceLineOf(segments, docLine, page = LANDING_PAGE) {
  if (!(docLine > 0)) return { file: page, line: 0 };
  let added = 0;
  for (const seg of segments || []) {
    if (seg.file && docLine >= seg.docStart && docLine <= seg.docEnd) return { file: seg.file, line: docLine - seg.docStart + 1 };
    if (seg.docEnd < docLine) added += seg.added;
  }
  return { file: page, line: docLine - added };
}
