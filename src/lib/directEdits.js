// Deterministic click-to-edit support for the Website Studio.
//
// The preview bridge reports a clicked element as a plain description (tag,
// role, visible text, attributes, serialized markup -- see the editing
// section of src/previewBridge.js). This module turns a desired change
// ("new text", "new image src", "new background color", ...) into a new
// source document by string-matching the reported element back into the
// generated HTML, reusing edits.js' exact-then-fuzzy matching semantics.
//
// Every operation is deliberately conservative: if the anchor cannot be
// located UNAMBIGUOUSLY in the source, the operation fails with a reason and
// the caller falls back to an AI-assisted edit through the chat. Direct DOM
// mutation is never an option here -- the frame is reloaded from pristine
// `generatedCode` on every version switch, so only source-level edits
// persist.
//
// This works only when the rendered DOM mirrors the markup, which is exactly
// what the website system prompt mandates (static HTML content). JS-rendered
// content will not match and correctly falls back to the AI path.

// Note: the import below carries an explicit .js extension (as in
// previewStorage.js) so this pure-logic module can also run under plain
// node in the standalone testing/ scripts.

import { countExactOccurrences, findFuzzyMatches } from './edits.js';
import { findFontByStack, insertFontLinks } from './fonts.js';
import { maskNonMarkup, OPEN_TAG_RE, sourceElementStarts, sourceFingerprint } from './sourcePositions.js';
import { parseYouTubeUrl, replaceYouTubeVideo, VIDEO_SIZES, videoSizeStyle, youTubeEmbedUrl } from './youtube.js';

const escapeHtmlText = (str) => String(str)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

// Text typed in place may hold line breaks (Enter in click-to-edit); they
// go back into the source as <br>, the only markup new text may carry.
const escapeTextWithBreaks = (str) => escapeHtmlText(str).replace(/\r\n?|\n/g, '<br>');

// Full attribute-value escaping (adds quotes), for src/href/alt injection.
const escapeAttrValue = (str) => escapeHtmlText(str).replace(/"/g, '&quot;');

const truncate = (str, n) => {
  const s = String(str ?? '');
  return s.length > n ? s.slice(0, n) + '…' : s;
};

// Replace `search` with `replace` ONLY when it matches exactly one location
// (exact substring first, whitespace-normalized line window second). Mirrors
// applySurgicalEdits' semantics but always refuses ambiguity -- a click-to-
// edit has no way to ask the user "which of the 3 matches did you mean?".
// An empty `replace` is a removal and is allowed.
const replaceUnique = (code, search, replace) => {
  if (!search || search === replace) return { ok: false, reason: 'no-op' };

  const exactCount = countExactOccurrences(code, search);
  if (exactCount === 1) {
    // A function replacer: the typed text may hold "$$" or "$'", which a
    // string replacement would expand.
    return { ok: true, code: code.replace(search, () => replace) };
  }
  if (exactCount > 1) {
    return { ok: false, reason: 'ambiguous' };
  }

  const codeLines = code.split(/\r?\n/);
  const searchLines = search.split(/\r?\n/);
  const matches = findFuzzyMatches(codeLines, searchLines);
  if (matches.length === 1) {
    const at = matches[0];
    return {
      ok: true,
      code: [...codeLines.slice(0, at), replace, ...codeLines.slice(at + searchLines.length)].join('\n'),
    };
  }
  return { ok: false, reason: matches.length > 1 ? 'ambiguous' : 'not-found' };
};

// Serialized markup reported by the bridge re-encodes entities (& -> &amp;),
// while innerText decodes them, so text anchors must try the escaped form
// first and fall back to the raw form.
const textCandidates = (text) => {
  const escaped = escapeHtmlText(text);
  return escaped === text ? [text] : [escaped, text];
};

// Swap `prevText` -> `nextText` inside a serialized fragment, only when the
// fragment contains exactly one occurrence of the text.
const swapTextInFragment = (fragment, prevText, nextText) => {
  for (const candidate of textCandidates(prevText)) {
    const at = fragment.indexOf(candidate);
    if (at !== -1 && fragment.indexOf(candidate, at + candidate.length) === -1) {
      return fragment.slice(0, at) + nextText + fragment.slice(at + candidate.length);
    }
  }
  return null;
};


const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  ndash: '–', mdash: '—', hellip: '…', copy: '©',
  middot: '·', bull: '•', reg: '®', trade: '™',
};

const decodeEntities = (str) => str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
  if (body[0] === '#') {
    const code = body[1].toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }
  const named = NAMED_ENTITIES[body.toLowerCase()];
  return named === undefined ? match : named;
});

// Comparable form of an element's visible text: what the bridge's innerText
// reports (entities decoded, whitespace collapsed). Case-insensitive because
// innerText applies CSS text-transform (uppercase eyebrows etc.).
// Inline tags add no space (`<span>dark</span>, played` reads "dark, played"),
// while <br> and block-level tags break the line like innerText does.
const SPACING_TAG_RE = /^<\/?(?:br|p|div|li|ul|ol|h[1-6]|section|article|header|footer|nav|main|aside|blockquote|tr|td|th|table|hr|pre|figure|figcaption)\b/i;
const comparableText = (html) => decodeEntities(html.replace(/<[^>]*>/g, (tag) => (SPACING_TAG_RE.test(tag) ? ' ' : '')))
  .replace(/[\s\u00a0]+/g, ' ')
  .trim()
  .toLowerCase();

const TAG_NAME_RE = /^[a-z][a-z0-9-]*$/i;

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

// Opening tags of `tag`, tolerant of `>` inside quoted attribute values.
const openTagRe = (tag) => new RegExp(
  `<${tag}(?=[\\s>/])(?:\\s+[^\\s"'>/=]+(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?)*\\s*\\/?>`,
  'gi',
);

// End of the element whose opening tag ends at `innerStart` (depth-tracked
// over same-name tags). Scans the masked source.
const findCloseTag = (masked, tag, innerStart) => {
  const tagRe = new RegExp(`<(/?)${tag}(?=[\\s>/])[^>]*>`, 'gi');
  tagRe.lastIndex = innerStart;
  let depth = 1;
  let t;
  while ((t = tagRe.exec(masked))) {
    if (t[1]) {
      depth -= 1;
      if (depth === 0) return { closeStart: t.index, closeEnd: t.index + t[0].length };
    } else if (!t[0].endsWith('/>')) {
      depth += 1;
    }
  }
  return null;
};

// Every `<tag ...>...</tag>` element in the source whose visible text equals
// `wantedText`, in document order. Unlike outerHTML matching this does not
// depend on the opening tag's attributes, which the live DOM may have
// diverged from (JS-added inline styles/classes from scroll animations,
// etc.) or on how entities were written in the source.
const findElementsByText = (code, tag, wantedText, masked = maskNonMarkup(code)) => {
  if (!TAG_NAME_RE.test(tag)) return [];
  const wanted = comparableText(wantedText);
  if (!wanted) return [];
  const openRe = openTagRe(tag);
  const results = [];
  let open;
  while ((open = openRe.exec(masked))) {
    if (open[0].endsWith('/>')) continue;
    const innerStart = open.index + open[0].length;
    const close = findCloseTag(masked, tag, innerStart);
    if (!close) continue;
    if (comparableText(masked.slice(innerStart, close.closeStart)) === wanted) {
      results.push({
        open: code.slice(open.index, innerStart),
        openStart: open.index,
        innerStart,
        innerEnd: close.closeStart,
        closeEnd: close.closeEnd,
        inner: code.slice(innerStart, close.closeStart),
      });
    }
  }
  return results;
};

// Tokenize an opening tag's attributes (name, raw value, offsets within the
// tag) so reads and writes never match text inside another attribute's
// quoted value. `tailStart` is where the closing `>` / `/>` begins.
const ATTR_TOKEN_RE = /\s+([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/y;
const parseOpenTag = (open) => {
  const nameMatch = /^<[a-zA-Z][a-zA-Z0-9-]*/.exec(open);
  if (!nameMatch) return null;
  const attrs = [];
  let pos = nameMatch[0].length;
  for (;;) {
    ATTR_TOKEN_RE.lastIndex = pos;
    const m = ATTR_TOKEN_RE.exec(open);
    if (!m) break;
    attrs.push({ name: m[1].toLowerCase(), start: pos, end: pos + m[0].length, value: m[2] ?? m[3] ?? m[4] ?? '' });
    pos += m[0].length;
  }
  return { attrs, tailStart: pos };
};

// Attribute value (entities decoded) on an opening tag, or null.
const readAttr = (openTag, name) => {
  const attr = parseOpenTag(openTag)?.attrs.find((a) => a.name === name);
  return attr ? decodeEntities(attr.value) : null;
};

const classTokens = (openTag) => {
  const value = readAttr(openTag, 'class');
  return value === null ? null : value.split(/\s+/).filter(Boolean);
};

// Pick the one source element the clicked element corresponds to. The
// bridge reports the element's rank among same-tag/same-text elements in the
// rendered DOM (`textOrdinal` of `textCount`); for static markup that equals
// the source order, so it disambiguates repeated text such as a brand name in
// both the header and the footer. Falls back to class matching.
const pickTextCandidate = (candidates, element) => {
  if (candidates.length === 0) return null;
  const { textOrdinal, textCount } = element;
  if (candidates.length === 1) {
    if (Number.isInteger(textCount) && textCount > 1) return null;
    return candidates[0];
  }
  if (Number.isInteger(textOrdinal) && textCount === candidates.length) {
    return candidates[textOrdinal] || null;
  }
  const liveClasses = new Set((element.attributes?.class || '').split(/\s+/).filter(Boolean));
  const byClass = candidates.filter((c) => {
    const tokens = classTokens(c.open);
    return tokens && tokens.every((tok) => liveClasses.has(tok));
  });
  return byClass.length === 1 ? byClass[0] : null;
};

// Visible text of an inner-HTML fragment as innerText-style characters
// (entities decoded, whitespace collapsed, tags dropped, <br> as a space),
// each mapped to its [start, end) span in the fragment. Lets a text edit be
// applied to text that runs across inline tags, e.g.
// `Jenny <span class="italic">&amp;</span> Adam`.
const TEXT_TOKEN_RE = /<!--[\s\S]*?-->|<[^>]*>|&(?:#x[0-9a-f]+|#\d+|[a-z]+);|\s+|[^<&\s]+|[<&]/giy;
const mapVisibleText = (fragment) => {
  const chars = [];
  const pushSpace = (start, end) => {
    if (chars.length && chars[chars.length - 1].ch !== ' ') chars.push({ ch: ' ', start, end });
  };
  TEXT_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = TEXT_TOKEN_RE.exec(fragment))) {
    const token = m[0];
    const at = m.index;
    if (token[0] === '<' && token.length > 1) {
      if (/^<br\b/i.test(token)) pushSpace(at, at);
    } else if (token[0] === '&' && token.length > 1) {
      for (const ch of decodeEntities(token)) {
        if (/\s/.test(ch)) pushSpace(at, at + token.length);
        else chars.push({ ch, start: at, end: at + token.length });
      }
    } else if (/^\s/.test(token)) {
      pushSpace(at, at + token.length);
    } else {
      for (let i = 0; i < token.length; i += 1) chars.push({ ch: token[i], start: at + i, end: at + i + 1 });
    }
  }
  while (chars.length && chars[chars.length - 1].ch === ' ') chars.pop();
  return chars;
};

// Apply `prevText` -> `nextText` to a fragment whose visible text equals
// `prevText` but is split by inline markup. Only the changed middle (common
// prefix/suffix trimmed) is rewritten, and tags are never touched: the new
// text lands in the first text run the change covers and later runs lose
// their changed characters. Returns null when the texts don't line up.
const spliceVisibleText = (fragment, prevText, nextText) => {
  const chars = mapVisibleText(fragment);
  const visible = chars.map((c) => c.ch).join('');
  if (visible.toLowerCase() !== prevText.toLowerCase() || visible.length !== prevText.length) return null;

  let prefix = 0;
  while (prefix < prevText.length && prefix < nextText.length && prevText[prefix] === nextText[prefix]) prefix += 1;
  let suffix = 0;
  while (
    suffix < prevText.length - prefix && suffix < nextText.length - prefix
    && prevText[prevText.length - 1 - suffix] === nextText[nextText.length - 1 - suffix]
  ) suffix += 1;
  const removed = chars.slice(prefix, chars.length - suffix);
  const inserted = escapeTextWithBreaks(nextText.slice(prefix, nextText.length - suffix));

  if (!removed.length) {
    // Pure insertion: stay in the text run before the caret when there is one.
    const at = prefix > 0 ? chars[prefix - 1].end : chars[0].start;
    return fragment.slice(0, at) + inserted + fragment.slice(at);
  }
  // Group the removed characters into contiguous source runs (a run breaks
  // wherever markup sits between two characters).
  const runs = [];
  removed.forEach((c) => {
    const last = runs[runs.length - 1];
    if (last && last.end === c.start) last.end = c.end;
    else if (!last || c.start >= last.end) runs.push({ start: c.start, end: c.end });
  });
  let out = fragment;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    out = out.slice(0, runs[i].start) + (i === 0 ? inserted : '') + out.slice(runs[i].end);
  }
  return out;
};

// Rewrite one located element: `candidate` is { open, innerStart, innerEnd,
// inner } as findElementsByText returns it.
const applyTextToCandidate = (code, candidate, prevText, nextText, styles) => {
  let nextOpen = candidate.open;
  if (styles) {
    nextOpen = mergeStylesIntoOpenTag(candidate.open, styles);
    if (!nextOpen) return null;
  }
  let nextInner = candidate.inner;
  if (nextText !== prevText) {
    const escapedNext = escapeTextWithBreaks(nextText);
    if (!candidate.inner.includes('<')) {
      // Plain-text element: replace the text, keep the source's padding.
      const lead = /^\s*/.exec(candidate.inner)[0];
      const trail = /\s*$/.exec(candidate.inner)[0];
      nextInner = lead + escapedNext + trail;
    } else {
      // Nested markup: swap the old text when it is verbatim inside,
      // otherwise edit across the inline tags without touching them.
      nextInner = swapTextInFragment(candidate.inner, prevText, escapedNext)
        ?? spliceVisibleText(candidate.inner, prevText, nextText);
    }
    if (nextInner === null) return null;
  }
  const openStart = candidate.innerStart - candidate.open.length;
  return {
    ok: true,
    code: code.slice(0, openStart) + nextOpen + nextInner + code.slice(candidate.innerEnd),
  };
};

const applyTextByScan = (code, element, prevText, nextText, styles) => {
  const candidate = pickTextCandidate(findElementsByText(code, element.tag, prevText), element);
  return candidate ? applyTextToCandidate(code, candidate, prevText, nextText, styles) : null;
};

// The element at its reported source position, when its source text still
// reads `prevText` (a script may have rewritten the live text).
const applyTextBySourceId = (code, element, prevText, nextText, styles, fallbackInnerHtml = null) => {
  const masked = maskNonMarkup(code);
  const range = locateBySourceId(code, masked, String(element.tag || '').toLowerCase(), element);
  if (!range || range.end === range.openEnd) return null;
  if (comparableText(masked.slice(range.openEnd, range.closeStart)) !== comparableText(prevText)) return null;
  const candidate = {
    open: range.open,
    innerStart: range.openEnd,
    innerEnd: range.closeStart,
    inner: code.slice(range.openEnd, range.closeStart),
  };
  const hasValidFallback = typeof fallbackInnerHtml === 'string'
    && fallbackInnerHtml.length <= 200_000
    && !/<\/?script\b/i.test(fallbackInnerHtml);
  const direct = applyTextToCandidate(code, candidate, prevText, nextText, styles);
  if (direct && (!hasValidFallback || !/<([a-z][a-z0-9-]*)\b[^>]*><\/\1>/i.test(direct.code) || /<([a-z][a-z0-9-]*)\b[^>]*><\/\1>/i.test(fallbackInnerHtml))) {
    return direct;
  }
  if (hasValidFallback) {
    const nextOpen = styles ? mergeStylesIntoOpenTag(candidate.open, styles) : candidate.open;
    if (!nextOpen) return null;
    const openStart = candidate.innerStart - candidate.open.length;
    return {
      ok: true,
      code: code.slice(0, openStart) + nextOpen + fallbackInnerHtml + code.slice(candidate.innerEnd),
    };
  }
  return direct;
};


// --- Inline style merging -------------------------------------------------
//
// Text formatting (font, size, weight, ...) is written as inline style on the
// element's opening tag: it needs no knowledge of the page's Tailwind setup
// and beats class-based rules. Existing declarations are kept.

const STYLE_PROPS = {
  fontFamily: 'font-family',
  fontSize: 'font-size',
  fontWeight: 'font-weight',
  fontStyle: 'font-style',
  textDecorationLine: 'text-decoration-line',
  textAlign: 'text-align',
  textTransform: 'text-transform',
  color: 'color',
  backgroundColor: 'background-color',
  backgroundImage: 'background-image',
  backgroundSize: 'background-size',
  backgroundPosition: 'background-position',
  width: 'width',
  minWidth: 'min-width',
  maxWidth: 'max-width',
  height: 'height',
  minHeight: 'min-height',
  maxHeight: 'max-height',
  aspectRatio: 'aspect-ratio',
  paddingTop: 'padding-top',
  paddingBottom: 'padding-bottom',
  flexGrow: 'flex-grow',
  flexShrink: 'flex-shrink',
  display: 'display',
  borderRadius: 'border-radius',
  borderTopLeftRadius: 'border-top-left-radius',
  borderTopRightRadius: 'border-top-right-radius',
  borderBottomRightRadius: 'border-bottom-right-radius',
  borderBottomLeftRadius: 'border-bottom-left-radius',
};

const STYLE_LABELS = {
  fontFamily: 'font',
  fontSize: 'size',
  fontWeight: 'weight',
  fontStyle: 'italic',
  textDecorationLine: 'underline',
  textAlign: 'alignment',
  textTransform: 'letter case',
  color: 'color',
};

// Split a style attribute into declarations without cutting inside url(...)
// or quotes (data: URIs contain ';').
const splitDeclarations = (css) => {
  const out = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < css.length; i += 1) {
    const ch = css[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (ch === ';' && depth === 0) {
      out.push(css.slice(start, i));
      start = i + 1;
    }
  }
  out.push(css.slice(start));
  return out.map((d) => d.trim()).filter(Boolean);
};

const cleanStyleValue = (value) => String(value ?? '').replace(/[;{}<>\\]/g, '').trim().slice(0, 200);

// A single-quoted CSS url() for a background image. data: URIs contain ';'
// and run far past cleanStyleValue's cap, so image URLs get their own
// validation instead of being cleaned: anything that could close the url(),
// the quote, or the style attribute is refused outright.
const cssUrl = (url) => {
  const value = String(url ?? '').trim();
  if (!value || value.length > 2_000_000 || /['"()\\<>\r\n]/.test(value)) return null;
  return `url('${value}')`;
};
const isCssUrl = (value) => /^url\('[^'"()\\<>\r\n]*'\)$/.test(String(value ?? ''));
const cleanStyleFor = (prop, value) => (prop === 'backgroundImage' && isCssUrl(value) ? value : cleanStyleValue(value));

// Merge `styles` ({ fontSize: '32px', ... }) into the first tag of `html`.
// Returns the new html, or null when `html` does not start with a tag.
const mergeStylesIntoOpenTag = (html, styles) => {
  const match = OPEN_TAG_RE.exec(html);
  if (!match) return null;
  const open = match[0];
  const wanted = {};
  const removed = {};
  Object.entries(styles).forEach(([prop, value]) => {
    const css = STYLE_PROPS[prop];
    if (!css) return;
    if (value === null) { removed[css] = true; return; }
    const clean = cleanStyleFor(prop, value);
    if (clean) wanted[css] = clean;
  });
  if (!Object.keys(wanted).length) return null;

  const styleAttr = /(\sstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/i.exec(open);
  let nextOpen;
  if (styleAttr) {
    const quote = styleAttr[2] !== undefined ? '"' : "'";
    const existing = splitDeclarations(styleAttr[2] !== undefined ? styleAttr[2] : styleAttr[3])
      .filter((decl) => {
        const name = decl.slice(0, decl.indexOf(':')).trim().toLowerCase();
        return !(name in wanted) && !(name in removed);
      });
    const escapeForQuote = (v) => (quote === '"' ? v.replace(/"/g, '&quot;') : v.replace(/'/g, '&#39;'));
    const merged = [...existing, ...Object.entries(wanted).map(([k, v]) => `${k}: ${escapeForQuote(v)}`)].join('; ');
    nextOpen = open.replace(styleAttr[0], () => `${styleAttr[1]}${quote}${merged};${quote}`);
  } else {
    const decls = Object.entries(wanted).map(([k, v]) => `${k}: ${v.replace(/"/g, '&quot;')}`).join('; ');
    nextOpen = open.replace(/\s*(\/?>)$/, (_, close) => ` style="${decls};"${close}`);
  }
  return nextOpen + html.slice(open.length);
};

const WEIGHT_NAMES = { 100: 'thin', 200: 'extra light', 300: 'light', 400: 'normal', 500: 'medium', 600: 'semi-bold', 700: 'bold', 800: 'extra bold', 900: 'black' };

// One readable phrase per changed style, with its new value: "font size to
// 24px", "text color to #ff0000", "made it bold".
const describeStyle = (key, raw) => {
  const value = cleanStyleValue(raw);
  switch (key) {
    case 'fontFamily': return `font to ${value.split(',')[0].replace(/["']/g, '').trim()}`;
    case 'fontSize': return `font size to ${value}`;
    case 'fontWeight': return `weight to ${WEIGHT_NAMES[value] || value}`;
    case 'fontStyle': return /italic|oblique/i.test(value) ? 'made it italic' : 'removed italic';
    case 'textDecorationLine': return /underline/i.test(value) ? 'underlined it' : 'removed the underline';
    case 'textAlign': return `alignment to ${value}`;
    case 'textTransform': return value === 'none' ? 'letter case to normal' : `letter case to ${value}`;
    case 'color': return `text color to ${value}`;
    default: return null;
  }
};

const summarizeStyles = (styles) => {
  const parts = Object.keys(styles || {})
    .filter((k) => STYLE_LABELS[k] && cleanStyleValue(styles[k]))
    .map((k) => describeStyle(k, styles[k]))
    .filter(Boolean);
  return parts.length ? `changed ${parts.join(', ')}` : null;
};

// Replace the element's whole inner markup. Used when part of the text was
// formatted on its own (a selection wrapped in a styled <span>), which a
// plain text swap cannot express. The element is located by its source
// position, else by its original visible text.
const applyInnerHtmlChange = (code, element, prevText, innerHtml, styles) => {
  if (typeof innerHtml !== 'string' || innerHtml.length > 200_000 || /<\/?script\b/i.test(innerHtml)) {
    return { ok: false, reason: 'invalid' };
  }
  const masked = maskNonMarkup(code);
  const tag = String(element.tag || '').toLowerCase();
  let candidate = null;
  const range = locateBySourceId(code, masked, tag, element);
  if (range && range.end !== range.openEnd
    && comparableText(masked.slice(range.openEnd, range.closeStart)) === comparableText(prevText)) {
    candidate = { open: range.open, innerStart: range.openEnd, innerEnd: range.closeStart };
  } else {
    candidate = pickTextCandidate(findElementsByText(code, tag, prevText, masked), element);
  }
  if (!candidate) return { ok: false, reason: 'text-not-found' };
  const nextOpen = styles ? mergeStylesIntoOpenTag(candidate.open, styles) : candidate.open;
  if (!nextOpen) return { ok: false, reason: 'text-not-found' };
  const openStart = candidate.innerStart - candidate.open.length;
  return {
    ok: true,
    code: code.slice(0, openStart) + nextOpen + innerHtml + code.slice(candidate.innerEnd),
  };
};

const describeTextChange = (prev, next) => (prev
  ? `changed text from "${truncate(prev, 50)}" to "${truncate(next, 50)}"`
  : `changed text to "${truncate(next, 50)}"`);

const applyTextChange = (code, element, nextTextRaw, styleChanges = null, innerHtml = null, fallbackInnerHtml = null) => {
  const prevText = (element.text || '').trim();
  const nextText = nextTextRaw === undefined ? prevText : String(nextTextRaw ?? '').trim();
  const styles = styleChanges && summarizeStyles(styleChanges) ? styleChanges : null;
  const textChanged = prevText !== nextText;
  if (innerHtml !== null && innerHtml !== undefined) {
    if (!prevText) return { ok: false, reason: 'element-has-no-text' };
    const result = applyInnerHtmlChange(code, element, prevText, innerHtml, styles);
    if (!result.ok) return result;
    const parts = [textChanged ? describeTextChange(prevText, nextText) : null, 'formatted part of the text', styles ? summarizeStyles(styles) : null];
    return { ...result, summary: parts.filter(Boolean).join('; ') };
  }
  if (!textChanged && !styles) return { ok: false, reason: 'no-op' };
  if (!prevText) return { ok: false, reason: 'element-has-no-text' };
  if (element.textTruncated) return { ok: false, reason: 'text-too-long' };
  const escapedNext = escapeTextWithBreaks(nextText);
  const summary = [
    textChanged ? describeTextChange(prevText, nextText) : null,
    styles ? summarizeStyles(styles) : null,
  ].filter(Boolean).join('; ');

  // Preferred path: the element's own source position, reported by the
  // preview (see sourcePositions.js).
  const bySourceId = applyTextBySourceId(code, element, prevText, nextText, styles, fallbackInnerHtml);
  if (bySourceId) return { ...bySourceId, summary };

  // When the preview saw multiple same-tag elements with this exact text
  // (`textCount > 1`), never guess with a blind single-occurrence string
  // replace (e.g. if a script cloned one static template card in the DOM):
  // only the structural scan that verifies `textCount === candidates.length`
  // or a unique class is safe.
  const hasDuplicatesInDom = Number.isInteger(element.textCount) && element.textCount > 1;
  if (hasDuplicatesInDom) {
    const scanned = applyTextByScan(code, element, prevText, nextText, styles);
    if (scanned) return { ...scanned, summary };
    return { ok: false, reason: 'ambiguous' };
  }

  // Next: locate the element's own serialized markup and rewrite it (style
  // on the opening tag, text inside). Matching the whole element (not just
  // the string) proves we're editing the right occurrence.
  const outer = element.outerHTML;
  if (outer && !element.outerHTMLTruncated) {
    let nextOuter = styles ? mergeStylesIntoOpenTag(outer, styles) : outer;
    if (nextOuter && textChanged) nextOuter = swapTextInFragment(nextOuter, prevText, escapedNext);
    if (nextOuter && nextOuter !== outer) {
      const result = replaceUnique(code, outer, nextOuter);
      if (result.ok) return { ...result, summary };
      // An ambiguous/not-found outer fragment still allows the paths below,
      // which can be more precise for short strings.
    }
  }

  // Fallback: the text string itself is unique in the document. (Text only:
  // there is no tag here to carry a style.)
  if (!styles) {
    for (const candidate of textCandidates(prevText)) {
      if (countExactOccurrences(code, candidate) === 1) {
        return { ok: true, code: code.replace(candidate, () => escapedNext), summary };
      }
    }
  }

  // Last resort: structural scan by tag + visible text, tolerant of
  // attribute drift and entity spelling (see findElementsByText).
  const scanned = applyTextByScan(code, element, prevText, nextText, styles);
  if (scanned) return { ...scanned, summary };
  return { ok: false, reason: 'text-not-found' };
};

// --- Locating an element in the source -------------------------------------
//
// The value swaps below anchor on a string that already exists in the
// source. Adding something that is not there yet (a wallpaper on a plain
// section, alt text on an image without one) and the structural edits
// (remove / duplicate / move) need the element's full source RANGE instead.
// Strategies run from most to least specific, and each is accepted only
// when it yields exactly one candidate, so a miss falls back to the AI path
// rather than editing the wrong element.

const OPEN_TAG_AT = new RegExp(OPEN_TAG_RE.source.slice(1), 'y');
const ANY_OPEN_TAG_RE = new RegExp(OPEN_TAG_RE.source.slice(1), 'g');

const lineStarts = (code) => {
  const starts = [0];
  for (let i = 0; i < code.length; i += 1) if (code.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
};

// Range of the `tag` element whose opening tag starts at `start`, or null.
const rangeAt = (code, masked, tag, start) => {
  if (masked[start] !== '<') return null;
  OPEN_TAG_AT.lastIndex = start;
  const m = OPEN_TAG_AT.exec(code);
  if (!m) return null;
  if (/^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(m[0])[1].toLowerCase() !== tag) return null;
  const openEnd = start + m[0].length;
  if (VOID_TAGS.has(tag) || m[0].endsWith('/>')) return { start, openEnd, closeStart: openEnd, end: openEnd, open: m[0], tag };
  const close = findCloseTag(masked, tag, openEnd);
  return close ? { start, openEnd, closeStart: close.closeStart, end: close.closeEnd, open: m[0], tag } : null;
};

const squashText = (str) => String(str ?? '').replace(/\s+/g, '').toLowerCase();

// The rank-only strategy has no content anchor of its own, so its pick must
// at least look like the clicked element: same leading text (textContent,
// which unlike innerText includes hidden descendants such as a collapsed
// mobile menu) or, for text-less elements, the same source classes.
const ordinalPlausible = (masked, range, element) => {
  const sample = squashText(element.rawText ?? element.text).slice(0, 120);
  if (sample) return squashText(comparableText(masked.slice(range.openEnd, range.end))).startsWith(sample);
  const tokens = classTokens(range.open);
  if (!tokens || !tokens.length) return true;
  const live = new Set((element.attributes?.class || '').split(/\s+/).filter(Boolean));
  return tokens.every((tok) => live.has(tok));
};

// The range at the element's reported source position (sourcePositions.js).
// Only trusted when the preview was built from exactly this source, the
// number was unique in the live page (a script may clone numbered markup),
// and the tag there matches and plausibly holds the same content.
const locateBySourceId = (code, masked, tag, element) => {
  const id = element?.srcId;
  if (!Number.isInteger(id) || id < 0 || element.srcFingerprint !== sourceFingerprint(code)) return null;
  const start = sourceElementStarts(code, masked)[id];
  if (start == null) return null;
  const range = rangeAt(code, masked, tag, start);
  return range && ordinalPlausible(masked, range, element) ? range : null;
};

/**
 * Find the clicked element's full range in the source.
 *
 * @returns {{ ok: true, start: number, openEnd: number, end: number, open: string, tag: string, strategy: string }
 *   | { ok: false, reason: 'invalid' | 'ambiguous' | 'element-not-found' }}
 */
export const locateElement = (code, element) => {
  const tag = String(element?.tag || '').toLowerCase();
  if (!code || !TAG_NAME_RE.test(tag)) return { ok: false, reason: 'invalid' };
  const masked = maskNonMarkup(code);
  const found = (range, strategy) => ({ ok: true, ...range, strategy });
  let ambiguous = false;

  // 0. The source position the preview reported.
  const bySourceId = locateBySourceId(code, masked, tag, element);
  if (bySourceId) return found(bySourceId, 'source');

  const hasDuplicatesInDom = Number.isInteger(element.textCount) && element.textCount > 1;

  // 1. The element's serialized markup: exact, then whitespace-tolerant.
  // Skipped when the live DOM had duplicate same-tag/same-text elements so a
  // single template in source is never mistaken for a cloned duplicate.
  const outer = element.outerHTML;
  if (outer && !element.outerHTMLTruncated && !hasDuplicatesInDom) {
    const count = countExactOccurrences(code, outer);
    if (count === 1) {
      const range = rangeAt(code, masked, tag, code.indexOf(outer));
      if (range) return found(range, 'markup');
    } else if (count > 1) {
      ambiguous = true;
    } else {
      const codeLines = code.split(/\r?\n/);
      const matches = findFuzzyMatches(codeLines, outer.split(/\r?\n/));
      if (matches.length === 1) {
        const at = matches[0];
        const start = lineStarts(code)[at] + /^\s*/.exec(codeLines[at])[0].length;
        const range = rangeAt(code, masked, tag, start);
        if (range) return found(range, 'markup');
      } else if (matches.length > 1) {
        ambiguous = true;
      }
    }
  }

  // 2. Tag + visible text (tolerates attribute drift and entity spelling).
  const text = String(element.text || '').trim();
  if (text && !element.textTruncated && !VOID_TAGS.has(tag)) {
    const candidates = findElementsByText(code, tag, text, masked);
    const pick = pickTextCandidate(candidates, element);
    const range = pick && rangeAt(code, masked, tag, pick.openStart);
    if (range) return found(range, 'text');
    if (candidates.length > 1 || hasDuplicatesInDom) ambiguous = true;
  }

  // 3. A distinguishing attribute on an opening tag of the same name.
  const opens = [];
  const re = openTagRe(tag);
  let m;
  while ((m = re.exec(masked))) opens.push({ start: m.index, open: code.slice(m.index, m.index + m[0].length) });
  for (const attr of ['id', 'src']) {
    const live = element.attributes?.[attr];
    if (!live) continue;
    const hits = opens.filter((o) => readAttr(o.open, attr) === live);
    const range = hits.length === 1 && rangeAt(code, masked, tag, hits[0].start);
    if (range) return found(range, 'attribute');
    if (hits.length > 1) ambiguous = true;
  }

  // 4. Rank among same-name elements: for static markup the rendered order
  // is the source order, so accept it only when the counts agree.
  const { tagOrdinal, tagCount } = element;
  if (Number.isInteger(tagOrdinal) && tagOrdinal >= 0 && tagCount === opens.length && opens[tagOrdinal]) {
    const range = rangeAt(code, masked, tag, opens[tagOrdinal].start);
    if (range && ordinalPlausible(masked, range, element)) return found(range, 'ordinal');
  }

  return { ok: false, reason: ambiguous ? 'ambiguous' : 'element-not-found' };
};

// Set (string) or remove (null) attributes on an opening tag. New
// attributes go at the end; existing ones are rewritten in place.
const setOpenTagAttributes = (open, changes) => {
  const parsed = parseOpenTag(open);
  if (!parsed) return null;
  const edits = [];
  const appended = [];
  Object.entries(changes).forEach(([name, value]) => {
    const pair = value === null || value === undefined ? '' : ` ${name}="${escapeAttrValue(value)}"`;
    const existing = parsed.attrs.find((a) => a.name === name.toLowerCase());
    if (existing) edits.push({ start: existing.start, end: existing.end, text: pair });
    else if (pair) appended.push(pair);
  });
  let next = open.slice(0, parsed.tailStart) + appended.join('') + open.slice(parsed.tailStart);
  edits.sort((a, b) => b.start - a.start).forEach((e) => {
    next = next.slice(0, e.start) + e.text + next.slice(e.end);
  });
  return next;
};

const spliceOpenTag = (code, range, nextOpen) => code.slice(0, range.start) + nextOpen + code.slice(range.openEnd);

// Rewrite the located element's opening tag with `rewrite(open)`.
const rewriteLocatedOpenTag = (code, element, rewrite, notFoundReason) => {
  const range = locateElement(code, element);
  if (!range.ok) return { ok: false, reason: range.reason === 'element-not-found' ? notFoundReason : range.reason };
  const nextOpen = rewrite(range.open);
  if (!nextOpen || nextOpen === range.open) return { ok: false, reason: 'no-op' };
  return { ok: true, code: spliceOpenTag(code, range, nextOpen) };
};

// Add link (click-to-edit's right-click menu on highlighted text): wraps one
// stretch of plain text inside an element in <a href>. The preview reports
// the words and which occurrence they are, counted text node by text node,
// so the same count over the source's text runs (the text between tags,
// entities decoded) finds them again. The words must sit inside one run:
// a highlight across other markup isn't offered.
const TEXT_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntityAt = (code, i) => {
  const m = /^&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/i.exec(code.slice(i, i + 12));
  if (!m) return null;
  const name = m[1];
  let ch = null;
  if (name[0] === '#') {
    const n = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    try { ch = String.fromCodePoint(n); } catch { ch = null; }
  } else {
    ch = TEXT_ENTITIES[name.toLowerCase()] ?? null;
  }
  return ch === null ? null : { ch, length: m[0].length };
};

// The text runs between tags in code[from, to): each decoded, with the source
// index of every character (plus one past the end).
const textRunsIn = (code, from, to) => {
  const runs = [];
  let i = from;
  while (i < to) {
    if (code[i] === '<') {
      const end = code.startsWith('<!--', i) ? code.indexOf('-->', i) + 3 : code.indexOf('>', i) + 1;
      i = end > i ? end : to;
      continue;
    }
    let text = '';
    const map = [];
    while (i < to && code[i] !== '<') {
      const entity = code[i] === '&' ? decodeEntityAt(code, i) : null;
      map.push(i);
      if (entity) {
        text += entity.ch;
        i += entity.length;
      } else {
        text += code[i];
        i += 1;
      }
    }
    map.push(i);
    runs.push({ text, map });
  }
  return runs;
};

// How the new link looks. Generated sites load Tailwind, whose base styles
// make a bare <a> look like the text around it, so the link borrows the
// classes of a link the page already has inside running text (not a button),
// or else gets an underline in the text's own colour.
const BUTTON_LIKE_CLASS = /(^|\s)(btn|button|cta|inline-flex|flex|block|inline-block)(\s|$)|(^|\s)(bg-|px-|py-|p-\d|rounded|shadow|border)/;
const TEXT_LINK_STYLE = 'text-decoration: underline; text-underline-offset: 2px;';
const textLinkLook = (code) => {
  const blocks = /<(p|li|td|dd|figcaption|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (const block of String(code).matchAll(blocks)) {
    for (const [open] of block[2].matchAll(/<a\b[^>]*>/gi)) {
      const cls = String(readAttr(open, 'class') || '').trim();
      if (cls && !/["<>]/.test(cls) && !BUTTON_LIKE_CLASS.test(cls)) return ` class="${cls}"`;
    }
  }
  return ` style="${TEXT_LINK_STYLE}"`;
};

const applyWrapLink = (code, element, wrap) => {
  const words = String(wrap?.text ?? '');
  const occurrence = Number.isInteger(wrap?.occurrence) && wrap.occurrence >= 0 ? wrap.occurrence : -1;
  const href = String(wrap?.href ?? '').trim();
  if (!words.trim() || occurrence < 0 || !href || /^javascript:/i.test(href)) return { ok: false, reason: 'invalid' };
  const range = locateElement(code, element);
  if (!range.ok) return { ok: false, reason: range.reason === 'element-not-found' ? 'link-text-not-found' : range.reason };
  let seen = 0;
  for (const run of textRunsIn(code, range.openEnd, range.closeStart)) {
    let at = run.text.indexOf(words);
    while (at !== -1) {
      if (seen === occurrence) {
        const start = run.map[at];
        const end = run.map[at + words.length];
        const open = `<a href="${escapeAttrValue(href)}"${textLinkLook(code)}${wrap.newTab ? ` target="_blank" rel="${NEW_TAB_REL.join(' ')}"` : ''}>`;
        return {
          ok: true,
          code: `${code.slice(0, start)}${open}${code.slice(start, end)}</a>${code.slice(end)}`,
          summary: `linked "${truncate(words, 40)}" to "${truncate(href, 60)}"`,
        };
      }
      seen += 1;
      at = run.text.indexOf(words, at + words.length);
    }
  }
  return { ok: false, reason: 'link-text-not-found' };
};

// Attribute edits (src / href / alt / title). An existing value is swapped
// by searching the exact serialized `attr="value"` pair, so the match is
// anchored to the attribute, not the bare URL (which could appear in link
// text or elsewhere). A missing attribute -- or one spelled differently in
// the source (entities) -- is written onto the located opening tag.
const ATTR_SUMMARIES = {
  href: (v) => `changed link address to "${truncate(v, 60)}"`,
  alt: (v) => (v ? `changed image description (alt text) to "${truncate(v, 60)}"` : 'cleared the image description (alt text)'),
  title: (v) => (v ? `changed hover tooltip to "${truncate(v, 60)}"` : 'removed the hover tooltip'),
};

const applyAttributeChange = (code, element, attrName, nextValueRaw) => {
  const prevValue = element.attributes?.[attrName] ?? '';
  const nextValue = String(nextValueRaw ?? '').trim();
  if (prevValue === nextValue) return { ok: false, reason: 'no-op' };
  const summary = (ATTR_SUMMARIES[attrName] || (() => `updated ${attrName}`))(nextValue);
  const hasDuplicatesInDom = (Number.isInteger(element.textCount) && element.textCount > 1)
    || (Number.isInteger(element.tagCount) && element.tagCount > 1);

  if (prevValue && !hasDuplicatesInDom && element.srcId == null) {
    for (const quote of ['"', "'"]) {
      const search = `${attrName}=${quote}${prevValue}${quote}`;
      const replace = `${attrName}=${quote}${escapeAttrValue(nextValue)}${quote}`;
      const result = replaceUnique(code, search, replace);
      if (result.ok) return { ...result, summary };
    }
  }
  const result = rewriteLocatedOpenTag(
    code, element, (open) => setOpenTagAttributes(open, { [attrName]: nextValue }), `${attrName}-not-found`,
  );
  if (result.ok) return { ...result, summary };
  if (prevValue && !hasDuplicatesInDom) {
    for (const quote of ['"', "'"]) {
      const search = `${attrName}=${quote}${prevValue}${quote}`;
      const replace = `${attrName}=${quote}${escapeAttrValue(nextValue)}${quote}`;
      const fallback = replaceUnique(code, search, replace);
      if (fallback.ok) return { ...fallback, summary };
    }
  }
  return result;
};

// Lazy-loading scripts copy these into src (and srcset) once the image
// scrolls into view, which would put the old picture back; a replaced image
// drops them.
const LAZY_SOURCES_CLEARED = { 'data-src': null, 'data-srcset': null, 'data-lazy-src': null, 'data-original': null };

// Swapping an <img> src is defeated by a surviving srcset (browsers prefer
// it), so when one is present it must be removed in the same operation.
const applyImageSrcChange = (code, element, nextSrc) => {
  const srcset = element.attributes?.srcset;
  if (element.srcId != null) {
    const byLocated = rewriteLocatedOpenTag(
      code,
      element,
      (open) => setOpenTagAttributes(open, { src: String(nextSrc ?? '').trim(), ...(srcset ? { srcset: null } : {}), ...LAZY_SOURCES_CLEARED }),
      'src-not-found',
    );
    if (byLocated.ok) return { ...byLocated, summary: 'replaced image' };
  }
  let working = code;
  if (srcset) {
    for (const quote of ['"', "'"]) {
      const result = replaceUnique(working, ` srcset=${quote}${srcset}${quote}`, '');
      if (result.ok) {
        working = result.code;
        break;
      }
    }
    if (working === code) return { ok: false, reason: 'srcset-not-found' };
  }
  const result = applyAttributeChange(working, element, 'src', nextSrc);
  if (!result.ok) return result;
  return { ...result, summary: 'replaced image' };
};

// An image inside a <picture> is selected as the <picture> (the bridge moves
// and selects it whole), but the <picture> tag has no src or alt: the picture
// shown is its <img>, and its <source>s win over that <img>'s src. So
// replacing the image rewrites the <img> (src, alt, no srcset) and drops the
// <source>s, which would otherwise keep showing the old picture.
const applyPictureImageChange = (code, element, { src, alt }) => {
  const range = locateElement(code, element);
  if (!range.ok) return { ok: false, reason: range.reason === 'element-not-found' ? 'src-not-found' : range.reason };
  let block = code.slice(range.start, range.end);
  const img = /<img\b[^>]*>/i.exec(maskNonMarkup(block));
  if (!img) return { ok: false, reason: 'src-not-found' };
  const open = block.slice(img.index, img.index + img[0].length);
  const attrs = {};
  if (src !== undefined) Object.assign(attrs, { src: String(src ?? '').trim(), srcset: null, ...LAZY_SOURCES_CLEARED });
  if (alt !== undefined) attrs.alt = alt;
  const nextOpen = setOpenTagAttributes(open, attrs);
  if (!nextOpen) return { ok: false, reason: 'src-not-found' };
  block = block.slice(0, img.index) + nextOpen + block.slice(img.index + open.length);
  if (src !== undefined) {
    const sources = [...maskNonMarkup(block).matchAll(/<source\b[^>]*>/gi)];
    for (const source of sources.reverse()) block = block.slice(0, source.index) + block.slice(source.index + source[0].length);
  }
  const summaries = [];
  if (src !== undefined) summaries.push('replaced image');
  if (alt !== undefined) summaries.push('changed its description (alt text)');
  return { ok: true, code: code.slice(0, range.start) + block + code.slice(range.end), summary: summaries.join(' and ') };
};

// Click-to-edit also treats an inline <svg>, a <video> and a <canvas> as an
// image, but none of them shows a src. Replacing one swaps the whole element
// for an <img>, keeping its id, classes, title, inline style and numeric size
// so it takes the same place in the layout.
const NON_IMG_IMAGE_TAGS = new Set(['svg', 'video', 'canvas']);
const applyElementToImg = (code, element, { src, alt }) => {
  const range = locateElement(code, element);
  if (!range.ok) return { ok: false, reason: range.reason === 'element-not-found' ? 'src-not-found' : range.reason };
  const nextSrc = String(src ?? '').trim();
  if (!nextSrc || /[\s"'<>]/.test(nextSrc)) return { ok: false, reason: 'invalid' };
  const keep = ['id', 'class', 'title'].map((name) => [name, readAttr(range.open, name)]).filter(([, value]) => value);
  const size = ['width', 'height'].map((name) => [name, readAttr(range.open, name)]).filter(([, value]) => /^\d+$/.test(value || ''));
  const style = readAttr(range.open, 'style') || 'max-width: 100%; height: auto;';
  const label = alt !== undefined ? alt : (readAttr(range.open, 'aria-label') || '');
  const attrs = [['src', nextSrc], ['alt', label], ...keep, ...size, ['style', style]]
    .map(([name, value]) => ` ${name}="${escapeAttrValue(value)}"`)
    .join('');
  return {
    ok: true,
    code: `${code.slice(0, range.start)}<img${attrs}>${code.slice(range.end)}`,
    summary: alt !== undefined ? 'replaced image and changed its description (alt text)' : 'replaced image',
  };
};

// "Fit to new image": keep the width the page gives the <img> and let the
// height follow the new picture's proportions. Inline styles beat classes like
// h-64, and aspect-ratio (not fixed pixels) keeps it responsive.
const applyFitImage = (code, element, natural) => {
  const w = Number(natural?.width);
  const h = Number(natural?.height);
  if (!(w > 0) || !(h > 0)) return { ok: false, reason: 'no-op' };
  const styles = { height: 'auto', aspectRatio: `${Math.round(w)} / ${Math.round(h)}` };
  const result = rewriteLocatedOpenTag(code, element, (open) => mergeStylesIntoOpenTag(open, styles), 'src-not-found');
  return result.ok ? { ...result, summary: 'resized image to fit its container' } : result;
};

// Right-click a YouTube embed > Size: one of VIDEO_SIZES as inline style on
// the embed's own box (the bridge reports the box when the <iframe> sits
// alone in one, as Add Video writes it), or on a bare <iframe>; never wider
// than its column, keeping 16:9. `{ size, clearPadding }` also clears the
// vertical padding of a box made 16:9 by the padding trick.
const applyVideoSize = (code, element, request) => {
  const sizeId = typeof request === 'object' && request ? request.size : request;
  const clearPadding = Boolean(typeof request === 'object' && request?.clearPadding);
  const tag = String(element?.tag || '').toLowerCase();
  const isBox = ['div', 'figure', 'span'].includes(tag) && /<iframe[\s>]/i.test(String(element?.outerHTML || ''));
  if (tag !== 'iframe' && !isBox) return { ok: false, reason: 'invalid' };
  const size = videoSizeStyle(sizeId);
  if (!size) return { ok: false, reason: 'invalid' };
  const styles = clearPadding && tag !== 'iframe' ? { ...size, paddingTop: '0', paddingBottom: '0' } : size;
  const result = rewriteLocatedOpenTag(code, element, (open) => mergeStylesIntoOpenTag(open, styles), 'element-not-found');
  const label = VIDEO_SIZES.find((size) => size.id === sizeId).label.toLowerCase();
  return result.ok ? { ...result, summary: `resized the video to ${label}` } : result;
};

// Right-click a YouTube embed > Change video: the <iframe>'s src pointed at
// another video or playlist (`target`, from parseYouTubeUrl), keeping its
// player settings (replaceYouTubeVideo).
const applyVideoSrc = (code, element, target) => {
  if (String(element?.tag || '').toLowerCase() !== 'iframe') return { ok: false, reason: 'invalid' };
  const oldSrc = element.attributes?.src ?? '';
  if (!parseYouTubeUrl(oldSrc)) return { ok: false, reason: 'invalid' };
  const next = replaceYouTubeVideo(oldSrc, target);
  if (!next) return { ok: false, reason: 'invalid' };
  const result = applyAttributeChange(code, element, 'src', next);
  return result.ok ? { ...result, summary: target.kind === 'list' ? 'changed the video to a playlist' : 'changed the video' } : result;
};

const CONTAINER_SIZE_PROPS = new Set([
  'minWidth', 'maxWidth', 'minHeight', 'height', 'maxHeight', 'aspectRatio', 'width',
  'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
]);

const pickContainerStyles = (raw) => {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  Object.entries(raw).forEach(([k, v]) => {
    if (CONTAINER_SIZE_PROPS.has(k) && v !== undefined) out[k] = v;
  });
  return Object.keys(out).length ? out : null;
};

// Explicit image dimensions (px), written as inline style so they override
// utility classes (w-full, h-64, ...) and HTML width/height attributes.
// Optionally expands enclosing containers in the same pass so growing an
// image never clips or overflows a fixed-size card/wrapper.
const applyImageSizeChange = (code, element, imageSize, containers = null) => {
  if (!imageSize || typeof imageSize !== 'object') return { ok: false, reason: 'invalid' };
  const styles = {};
  if (imageSize.width !== undefined && imageSize.width !== null) {
    const w = Math.round(Number(imageSize.width));
    if (!Number.isFinite(w) || w < 1 || w > 10000) return { ok: false, reason: 'invalid' };
    styles.width = `${w}px`;
  }
  if (imageSize.height !== undefined && imageSize.height !== null) {
    const h = Math.round(Number(imageSize.height));
    if (!Number.isFinite(h) || h < 1 || h > 10000) return { ok: false, reason: 'invalid' };
    styles.height = `${h}px`;
  }
  const containerList = Array.isArray(containers) ? containers : [];
  // No image size but container styles: "Auto" under Container lock, which
  // only resizes the image's container to fit what is in it.
  if (!Object.keys(styles).length && !containerList.length) return { ok: false, reason: 'no-op' };
  if (styles.width && styles.height) styles.aspectRatio = null;
  if (imageSize.maxWidth === 'none') styles.maxWidth = 'none';
  if (imageSize.maxHeight === 'none') styles.maxHeight = 'none';
  if (imageSize.flexShrink === '0') styles.flexShrink = '0';

  const dims = styles.width && styles.height
    ? `${styles.width} × ${styles.height}`
    : (styles.width || styles.height);
  const summary = dims ? `resized image to ${dims}` : 'sized the image container to fit';

  if (!containerList.length) {
    const result = rewriteLocatedOpenTag(
      code, element, (open) => mergeStylesIntoOpenTag(open, styles), 'src-not-found',
    );
    return result.ok ? { ...result, summary } : result;
  }

  const imgRange = locateElement(code, element);
  if (!imgRange.ok) return { ok: false, reason: imgRange.reason === 'element-not-found' ? 'src-not-found' : imgRange.reason };
  const imgOpen = Object.keys(styles).length ? mergeStylesIntoOpenTag(imgRange.open, styles) : imgRange.open;
  if (!imgOpen) return { ok: false, reason: 'invalid' };
  const edits = [];
  if (imgOpen !== imgRange.open) edits.push({ start: imgRange.start, openEnd: imgRange.openEnd, nextOpen: imgOpen });

  const seenStarts = new Set([imgRange.start]);
  for (const item of containerList) {
    const cStyles = pickContainerStyles(item?.styles);
    if (!item?.element || !cStyles) continue;
    const cRange = locateElement(code, item.element);
    if (!cRange.ok || seenStarts.has(cRange.start)) continue;
    const nextOpen = mergeStylesIntoOpenTag(cRange.open, cStyles);
    if (!nextOpen || nextOpen === cRange.open) continue;
    seenStarts.add(cRange.start);
    edits.push({ start: cRange.start, openEnd: cRange.openEnd, nextOpen });
  }
  if (!edits.length) return { ok: false, reason: 'no-op' };
  edits.sort((a, b) => b.start - a.start);
  let working = code;
  edits.forEach((e) => {
    working = working.slice(0, e.start) + e.nextOpen + working.slice(e.openEnd);
  });
  return { ok: true, code: working, summary };
};

// Open-in-new-tab toggle for links. `rel` is merged rather than replaced
// (a page may carry rel="nofollow"), and on the way back only the tokens
// this toggle adds are removed.
const NEW_TAB_REL = ['noopener', 'noreferrer'];
const applyTargetChange = (code, element, nextTarget) => {
  const wantBlank = nextTarget === '_blank';
  if (wantBlank === ((element.attributes?.target || '') === '_blank')) return { ok: false, reason: 'no-op' };
  const result = rewriteLocatedOpenTag(code, element, (open) => {
    const rel = (readAttr(open, 'rel') || '').split(/\s+/).filter(Boolean);
    if (wantBlank) {
      return setOpenTagAttributes(open, { target: '_blank', rel: Array.from(new Set([...rel, ...NEW_TAB_REL])).join(' ') });
    }
    const keptRel = rel.filter((tok) => !NEW_TAB_REL.includes(tok.toLowerCase()));
    return setOpenTagAttributes(open, { target: null, rel: keptRel.length ? keptRel.join(' ') : null });
  }, 'link-not-found');
  return result.ok ? { ...result, summary: wantBlank ? 'set link to open in a new tab' : 'set link to open in the same tab' } : result;
};

// Tailwind bg-* utilities that style a background IMAGE/position/repeat
// rather than a color -- these must not be treated as the element's
// background color token.
const NON_COLOR_BG_TOKEN = /^bg-(?:cover|contain|center|top|bottom|left|right|top-left|top-right|bottom-left|bottom-right|no-repeat|repeat|repeat-x|repeat-y|round|space|fixed|local|scroll|clip-(?:text|border|padding|content)|origin-(?:border|padding|content)|none|gradient(?:-[a-z]+)?)(?:\/[a-z0-9.]+)?$/;

const hasGradientOnly = (element) => {
  const bg = element.backgroundImage || '';
  return /gradient\(/i.test(bg) && !/url\(/i.test(bg);
};

const applyBackgroundColorChange = (code, element, nextColorRaw) => {
  const nextColor = String(nextColorRaw ?? '').trim();
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(nextColor)) {
    return { ok: false, reason: 'invalid-color' };
  }
  const summary = `changed background color to ${nextColor}`;
  // A gradient paints over any color, so a solid fill must also clear it --
  // swapping the color token alone would visibly change nothing.
  const gradient = hasGradientOnly(element);

  if (!gradient) {
    // Tailwind class token: `bg-slate-900`, `bg-[#0f172a]`, ... Swap the
    // token inside the exact serialized class attribute.
    const cls = element.attributes?.class;
    if (cls) {
      const tokens = cls.split(/\s+/).filter(Boolean);
      const colorTokens = tokens.filter((t) => t.startsWith('bg-') && !t.startsWith('bg-gradient') && !NON_COLOR_BG_TOKEN.test(t));
      if (colorTokens.length === 1) {
        const nextCls = tokens.map((t) => (t === colorTokens[0] ? `bg-[${nextColor}]` : t)).join(' ');
        for (const quote of ['"', "'"]) {
          const result = replaceUnique(code, `class=${quote}${cls}${quote}`, `class=${quote}${nextCls}${quote}`);
          if (result.ok) return { ...result, summary };
        }
      }
    }

    // Inline style: `style="background-color: X"` or `style="background: X"`.
    const style = element.attributes?.style;
    if (style && /background(?:-color)?\s*:/i.test(style)) {
      const nextStyle = style.replace(/(background(?:-color)?)\s*:\s*[^;]+;?/i, (_m, prop) => `${prop}: ${nextColor}; `);
      if (nextStyle !== style) {
        for (const quote of ['"', "'"]) {
          const result = replaceUnique(code, `style=${quote}${style}${quote}`, `style=${quote}${nextStyle}${quote}`);
          if (result.ok) return { ...result, summary };
        }
      }
    }
  }

  // No single token to swap (none, several, or a gradient): write the color
  // as inline style on the located element, which beats class-based rules.
  const styles = gradient ? { backgroundColor: nextColor, backgroundImage: 'none' } : { backgroundColor: nextColor };
  const result = rewriteLocatedOpenTag(code, element, (open) => mergeStylesIntoOpenTag(open, styles), 'background-not-found');
  return result.ok ? { ...result, summary } : result;
};

// Background image: an inline url() is swapped in place (keeping any
// gradient overlay and sizing around it); otherwise the image is written as
// inline style on the located element, sized to cover when the element had
// no image before.
const applyBackgroundImageChange = (code, element, nextImageRaw) => {
  if (!String(nextImageRaw ?? '').trim()) return { ok: false, reason: 'no-op' };
  const url = cssUrl(nextImageRaw);
  if (!url) return { ok: false, reason: 'invalid-image-url' };
  const hadImage = /url\(/i.test(element.backgroundImage || '');
  const summary = hadImage ? 'replaced the background image' : 'added a background image';

  const style = element.attributes?.style;
  if (style && /url\(/i.test(style)) {
    const nextStyle = style.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/i, () => url);
    if (nextStyle !== style) {
      for (const quote of ['"', "'"]) {
        const inAttr = quote === '"' ? nextStyle : nextStyle.replace(/'/g, '&#39;');
        const result = replaceUnique(code, `style=${quote}${style}${quote}`, `style=${quote}${inAttr}${quote}`);
        if (result.ok) return { ...result, summary };
      }
    }
  }

  const styles = { backgroundImage: url };
  if (!hadImage) {
    styles.backgroundSize = 'cover';
    styles.backgroundPosition = 'center';
  }
  const result = rewriteLocatedOpenTag(code, element, (open) => mergeStylesIntoOpenTag(open, styles), 'background-image-not-found');
  return result.ok ? { ...result, summary } : result;
};


// --- Structure: remove / duplicate / move ----------------------------------

const PROTECTED_TAGS = new Set(['html', 'head', 'body']);
const LANDMARK_BEFORE_RE = /^<!--\s*@section:(?:(?!-->)[\s\S])*-->\s*$/;
const ONLY_GAP_RE = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*$/;

// Start of an element's "block": its range, extended back over a directly
// preceding `<!-- @section: ... -->` landmark, so a landmark always travels
// (or disappears) with the element it labels.
const blockStart = (code, start) => {
  const at = code.lastIndexOf('<!--', start - 1);
  return at !== -1 && LANDMARK_BEFORE_RE.test(code.slice(at, start)) ? at : start;
};

// Widen [start, end) to whole lines when nothing else shares them, so a
// removal takes its indentation and line break with it.
const lineSpan = (code, start, end) => {
  const lineStart = code.lastIndexOf('\n', start - 1) + 1;
  const newline = code.indexOf('\n', end);
  const lineEnd = newline === -1 ? code.length : newline;
  const before = code.slice(lineStart, start);
  if (/^[ \t]*$/.test(before) && /^[ \t\r]*$/.test(code.slice(end, lineEnd))) {
    return { start: lineStart, end: newline === -1 ? code.length : newline + 1, indent: before, ownLine: true };
  }
  return { start, end, indent: '', ownLine: false };
};

// A duplicate must not repeat ids (anchors and scripts would silently bind
// to whichever comes first); the original keeps them.
const stripIds = (html) => {
  const masked = maskNonMarkup(html);
  let out = '';
  let last = 0;
  let m;
  ANY_OPEN_TAG_RE.lastIndex = 0;
  while ((m = ANY_OPEN_TAG_RE.exec(masked))) {
    const open = html.slice(m.index, m.index + m[0].length);
    if (readAttr(open, 'id') === null) continue;
    out += html.slice(last, m.index) + setOpenTagAttributes(open, { id: null });
    last = m.index + m[0].length;
  }
  return out + html.slice(last);
};

export const describeTarget = (element) => {
  const label = ROLE_LABELS[element.role] || 'element';
  const text = String(element.text || '').trim();
  // A section's text is all of its content; its first words name it enough.
  return text ? `${label} "${truncate(text, element.role === 'container' ? 24 : 40)}"` : label;
};

const applyStructureChange = (code, element, op, dir) => {
  const tag = String(element.tag || '').toLowerCase();
  if (PROTECTED_TAGS.has(tag)) return { ok: false, reason: 'protected-element' };
  const range = locateElement(code, element);
  if (!range.ok) return range;
  const what = describeTarget(element);

  if (op === 'remove') {
    const span = lineSpan(code, blockStart(code, range.start), range.end);
    // A deleted photo takes its credit with it (the credit follows the photo
    // or the frame it leaves empty).
    const credit = isPhotoElement(code, element, range) ? creditForPhoto(code, maskNonMarkup(code), range) : null;
    if (credit && credit.start >= span.end) {
      const creditSpan = lineSpan(code, credit.start, credit.end);
      const next = applySplices(code, [{ from: span.start, to: span.end, text: '' }, { from: creditSpan.start, to: creditSpan.end, text: '' }]);
      if (next !== null) return { ok: true, code: next, summary: `removed the ${what} and its photo credit`, creditChanged: true };
    }
    return { ok: true, code: code.slice(0, span.start) + code.slice(span.end), summary: `removed the ${what}` };
  }

  if (op === 'duplicate') {
    const copy = stripIds(code.slice(range.start, range.end));
    const span = lineSpan(code, range.start, range.end);
    const gap = span.ownLine ? `\n${span.indent}` : (/\s/.test(code[range.start - 1] || '') ? ' ' : '');
    return {
      ok: true,
      code: code.slice(0, range.end) + gap + copy + code.slice(range.end),
      summary: `duplicated the ${what}`,
    };
  }

  // move: swap blocks with the adjacent element sibling. Only whitespace and
  // comments may sit between them -- anything else means the rendered
  // sibling is not the source neighbour (JS-inserted, text node, ...).
  const sibling = dir < 0 ? element.prevSibling : element.nextSibling;
  if (!sibling) return { ok: false, reason: 'no-sibling' };
  const other = locateElement(code, sibling);
  if (!other.ok) return { ok: false, reason: other.reason === 'ambiguous' ? 'ambiguous' : 'sibling-not-found' };
  const [first, second] = dir < 0 ? [other, range] : [range, other];
  const firstStart = blockStart(code, first.start);
  const secondStart = blockStart(code, second.start);
  if (first.end > secondStart) return { ok: false, reason: 'not-adjacent' };
  const between = code.slice(first.end, secondStart);
  if (!ONLY_GAP_RE.test(between)) return { ok: false, reason: 'not-adjacent' };
  return {
    ok: true,
    code: code.slice(0, firstStart)
      + code.slice(secondStart, second.end)
      + between
      + code.slice(firstStart, first.end)
      + code.slice(second.end),
    summary: `moved the ${what} ${dir < 0 ? 'up' : 'down'}`,
  };
};

// Re-indent the continuation lines of a moved block from its old nesting
// depth to its new one. Lines that do not carry the old indent are left as
// they are rather than guessed at.
const reindent = (text, from, to) => {
  if (from === to) return text;
  return text.split('\n').map((line, i) => (i > 0 && line.startsWith(from) ? to + line.slice(from.length) : line)).join('\n');
};

const MOVE_SIZE_PROPS = new Set([
  'width', 'maxWidth', 'height', 'aspectRatio', 'minWidth', 'minHeight', 'flexGrow', 'display',
]);
const WRAPPER_CLEANUP_TAGS = new Set(['figure', 'picture', 'a', 'div']);

// When a sole image is moved out of a single-image frame (<figure>, <a>,
// <picture>, or an overflow-hidden box), find that empty wrapper's span so
// moving the image out does not leave a blank fixed-height box behind.
const emptyWrapperSpan = (code, dragStart, rangeEnd, targetStart, targetEnd) => {
  const masked = maskNonMarkup(code);
  ANY_OPEN_TAG_RE.lastIndex = 0;
  let lastOpen = null;
  let m;
  while ((m = ANY_OPEN_TAG_RE.exec(masked))) {
    if (m.index >= dragStart) break;
    lastOpen = { start: m.index, openEnd: m.index + m[0].length, raw: m[0] };
  }
  if (!lastOpen || lastOpen.raw.endsWith('/>')) return null;
  if (!ONLY_GAP_RE.test(code.slice(lastOpen.openEnd, dragStart))) return null;
  const tagMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(lastOpen.raw);
  const tag = tagMatch && tagMatch[1].toLowerCase();
  if (!tag || !WRAPPER_CLEANUP_TAGS.has(tag)) return null;
  const close = findCloseTag(masked, tag, lastOpen.openEnd);
  if (!close || !ONLY_GAP_RE.test(code.slice(rangeEnd, close.closeStart))) return null;
  const wrapStart = blockStart(code, lastOpen.start);
  if (!(close.closeEnd <= targetStart || targetEnd <= wrapStart)) return null;
  return lineSpan(code, wrapStart, close.closeEnd);
};

// --- Unsplash photo credits -------------------------------------------------
// Library photos carry a "Photo by NAME on Unsplash" caption right after the
// photo or its frame (prompts.js asks the AI for exactly that). Direct edits
// keep those captions true: replacing a photo rewrites or removes its credit,
// deleting or moving it takes the credit along, and adding a library photo
// writes one. A credit is recognised by its text and an unsplash.com link,
// and belongs to the photo it directly follows.
const CREDIT_TAGS = new Set(['p', 'figcaption', 'div', 'span', 'small']);
const CREDIT_TEXT_RE = /^photo by .+ on unsplash\.?$/;
const isCreditHtml = (html) => /unsplash\.com/i.test(html) && CREDIT_TEXT_RE.test(comparableText(html));
const IMAGE_TAGS = new Set(['img', 'picture', 'svg', 'video', 'canvas']);

// The frame-like element (figure, picture, link or div) that holds nothing but
// [start, end), or null.
const soleWrapperOf = (code, masked, start, end) => {
  ANY_OPEN_TAG_RE.lastIndex = 0;
  let lastOpen = null;
  let m;
  while ((m = ANY_OPEN_TAG_RE.exec(masked))) {
    if (m.index >= start) break;
    lastOpen = { start: m.index, openEnd: m.index + m[0].length, raw: m[0] };
  }
  if (!lastOpen || lastOpen.raw.endsWith('/>')) return null;
  if (!ONLY_GAP_RE.test(code.slice(lastOpen.openEnd, start))) return null;
  const tagMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(lastOpen.raw);
  const tag = tagMatch && tagMatch[1].toLowerCase();
  if (!tag || !WRAPPER_CLEANUP_TAGS.has(tag)) return null;
  const close = findCloseTag(masked, tag, lastOpen.openEnd);
  if (!close || !ONLY_GAP_RE.test(code.slice(end, close.closeStart))) return null;
  return { start: lastOpen.start, end: close.closeEnd };
};

// The photo plus any frames around it that hold nothing else: the credit
// follows this block.
const photoBlock = (code, masked, range) => {
  let block = { start: range.start, end: range.end };
  for (let i = 0; i < 3; i += 1) {
    const wrapper = soleWrapperOf(code, masked, block.start, block.end);
    if (!wrapper) break;
    block = wrapper;
  }
  return block;
};

const creditAt = (code, masked, at) => {
  if (masked[at] !== '<') return null;
  const tagMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(code.slice(at, at + 20));
  const tag = tagMatch && tagMatch[1].toLowerCase();
  if (!tag || !CREDIT_TAGS.has(tag)) return null;
  const range = rangeAt(code, masked, tag, at);
  if (!range) return null;
  const html = code.slice(range.start, range.end);
  return isCreditHtml(html) ? { ...range, html } : null;
};

// The credit directly after `end` (only whitespace and comments between).
const creditAfter = (code, masked, end) => {
  const gap = /^(?:\s|<!--(?:(?!-->)[\s\S])*-->)*/.exec(code.slice(end))[0];
  return creditAt(code, masked, end + gap.length);
};

const creditForPhoto = (code, masked, range) => creditAfter(code, masked, photoBlock(code, masked, range).end);

// Whether an element is a photo, or a frame holding photos and no text.
const isPhotoElement = (code, element, range) => {
  if (IMAGE_TAGS.has(String(element.tag || '').toLowerCase())) return true;
  const inner = code.slice(range.openEnd, range.closeStart);
  return /<(?:img|picture)\b/i.test(inner) && comparableText(inner) === '';
};

const firstCreditIn = (code, masked) => {
  ANY_OPEN_TAG_RE.lastIndex = 0;
  let m;
  while ((m = ANY_OPEN_TAG_RE.exec(masked))) {
    if (!/^\s*photo by\b/i.test(code.slice(m.index + m[0].length, m.index + m[0].length + 40))) continue;
    const credit = creditAt(code, masked, m.index);
    if (credit) return credit;
  }
  return null;
};

const creditUrl = (url, fallback) => (/^https:\/\/[^\s"'<>]+$/.test(String(url || '')) ? String(url) : fallback);

// A credit for `credit` ({ photographer, photographerUrl, unsplashUrl }),
// styled like `sample` (an existing credit), or like the page's other
// credits, or with inline styles that work on any page.
const creditMarkup = (code, masked, credit, sample = null) => {
  const like = sample || firstCreditIn(code, masked);
  const name = escapeHtmlText(String(credit.photographer || '').trim() || 'an Unsplash photographer');
  const who = escapeAttrValue(creditUrl(credit.photographerUrl, 'https://unsplash.com/'));
  const site = escapeAttrValue(creditUrl(credit.unsplashUrl, 'https://unsplash.com/'));
  let open = '<p style="margin-top: 0.5rem; font-size: 0.75rem; opacity: 0.8;">';
  let tag = 'p';
  let linkAttrs = ' style="color: inherit; text-decoration: underline;"';
  if (like) {
    open = like.open;
    tag = like.tag;
    const link = /<a\b[^>]*>/i.exec(like.html);
    const cls = link && readAttr(link[0], 'class');
    const style = link && readAttr(link[0], 'style');
    linkAttrs = `${cls ? ` class="${escapeAttrValue(cls)}"` : ''}${style ? ` style="${escapeAttrValue(style)}"` : ''}`;
  }
  return `${open}Photo by <a${linkAttrs} href="${who}">${name}</a> on <a${linkAttrs} href="${site}">Unsplash</a></${tag}>`;
};

// Where a credit goes after a block: its own line at the block's indent, or
// beside it when the block shares its line.
const creditInsertAfter = (code, blockStartAt, blockEnd, markup) => {
  const slot = lineSpan(code, blockStartAt, blockEnd);
  if (slot.ownLine) {
    return code[slot.end - 1] === '\n'
      ? { at: slot.end, text: `${slot.indent}${markup}\n` }
      : { at: slot.end, text: `\n${slot.indent}${markup}` };
  }
  return { at: blockEnd, text: ` ${markup}` };
};

// Non-overlapping splices, applied from the end; null when two overlap.
const applySplices = (code, splices) => {
  const sorted = [...splices].sort((a, b) => b.from - a.from || b.to - a.to);
  let floor = Infinity;
  let out = code;
  for (const e of sorted) {
    if (e.to > floor) return null;
    out = out.slice(0, e.from) + e.text + out.slice(e.to);
    floor = e.from;
  }
  return out;
};

// After an image's src changed: give the image the credit for its new photo
// (`credit`), or drop the old photo's credit when the new one needs none.
// The image is found by its new src; when that is not unique, credits are
// left alone. Returns the new code, or null when nothing changed.
const syncPhotoCredit = (code, src, credit) => {
  const masked = maskNonMarkup(code);
  const want = String(src ?? '').trim();
  const hits = [];
  const re = openTagRe('img');
  let m;
  while ((m = re.exec(masked))) {
    const value = readAttr(code.slice(m.index, m.index + m[0].length), 'src');
    if (value != null && decodeEntities(value).trim() === want) hits.push(m.index);
  }
  if (hits.length !== 1) return null;
  const range = rangeAt(code, masked, 'img', hits[0]);
  if (!range) return null;
  const block = photoBlock(code, masked, range);
  const existing = creditAfter(code, masked, block.end);
  if (credit) {
    const markup = creditMarkup(code, masked, credit, existing);
    if (existing) return existing.html === markup ? null : code.slice(0, existing.start) + markup + code.slice(existing.end);
    const { at, text } = creditInsertAfter(code, block.start, block.end, markup);
    return code.slice(0, at) + text + code.slice(at);
  }
  if (!existing) return null;
  const span = lineSpan(code, existing.start, existing.end);
  return code.slice(0, span.start) + code.slice(span.end);
};

// Drag-and-drop: cut the element's block (landmark included) and insert it
// directly before or after another element's block, anywhere in the page.
// Both ends must be located uniquely, or the drop fails over to the AI path.
const applyMoveTo = (code, element, target, position, preserveSize = null, cleanupWrapper = false) => {
  const what = describeTarget(element);
  const range = locateElement(code, element);
  if (!range.ok) return range;
  if (PROTECTED_TAGS.has(String(target.tag || '').toLowerCase())) return { ok: false, reason: 'protected-element' };
  const other = locateElement(code, target);
  if (!other.ok) return { ok: false, reason: other.reason === 'ambiguous' ? 'ambiguous' : 'drop-target-not-found' };

  const dragStart = blockStart(code, range.start);
  const targetStart = blockStart(code, other.start);
  // Overlapping blocks mean one contains the other: nothing to move past.
  if (!(range.end <= targetStart || other.end <= dragStart)) return { ok: false, reason: 'invalid-drop' };
  // Already there: only whitespace/comments between the two on that side.
  const inside = position === 'inside';
  if (!inside) {
    const gap = position === 'after' ? [other.end, dragStart] : [range.end, targetStart];
    if (gap[0] <= gap[1] && ONLY_GAP_RE.test(code.slice(gap[0], gap[1]))) return { ok: false, reason: 'no-op' };
  }

  const elemRemoval = lineSpan(code, dragStart, range.end);
  const removal = (cleanupWrapper && emptyWrapperSpan(code, dragStart, range.end, targetStart, other.end)) || elemRemoval;
  let block = code.slice(dragStart, range.end);
  if (preserveSize && typeof preserveSize === 'object') {
    const safeSize = {};
    Object.entries(preserveSize).forEach(([k, v]) => {
      if (MOVE_SIZE_PROPS.has(k) && v !== undefined && v !== null) safeSize[k] = v;
    });
    if (Object.keys(safeSize).length) {
      const styled = mergeStylesIntoOpenTag(code.slice(range.start, range.end), safeSize);
      if (styled) block = code.slice(dragStart, range.start) + styled;
    }
  }
  const slot = lineSpan(code, targetStart, other.end);
  // A photo's credit travels with it (unless the drop is onto the credit).
  const masked = maskNonMarkup(code);
  let carried = isPhotoElement(code, element, range) ? creditForPhoto(code, masked, range) : null;
  if (carried && !(carried.end <= targetStart || other.end <= carried.start)) carried = null;
  const creditTail = (ownLine) => {
    if (!carried) return '';
    return ownLine ? `\n${slot.indent}${carried.html}` : ` ${carried.html}`;
  };
  let at;
  let to;
  let insert;
  if (inside) {
    // Last child of the target: after any text it holds, before its closing tag.
    const closeAt = other.closeStart;
    if (!Number.isInteger(closeAt) || closeAt < other.openEnd) return { ok: false, reason: 'drop-target-not-found' };
    const innerBlank = code.slice(other.openEnd, closeAt).trim() === '';
    const childIndent = `${slot.indent}  `;
    const text = elemRemoval.ownLine ? reindent(block, elemRemoval.indent, childIndent) : block;
    if (slot.ownLine) {
      at = innerBlank ? other.openEnd : closeAt;
      to = closeAt;
      insert = `\n${childIndent}${text}\n${slot.indent}`;
    } else {
      at = innerBlank ? other.openEnd : closeAt;
      to = closeAt;
      insert = innerBlank ? block : ` ${block}`;
    }
  } else if (slot.ownLine) {
    const text = (elemRemoval.ownLine ? reindent(block, elemRemoval.indent, slot.indent) : block) + creditTail(true);
    if (position === 'before') {
      at = slot.start;
      insert = `${slot.indent}${text}\n`;
    } else {
      at = slot.end;
      insert = code[at - 1] === '\n' ? `${slot.indent}${text}\n` : `\n${slot.indent}${text}`;
    }
  } else if (position === 'before') {
    at = targetStart;
    insert = `${block}${creditTail(false)} `;
  } else {
    at = other.end;
    insert = ` ${block}${creditTail(false)}`;
  }
  const upTo = to ?? at;
  const summary = `moved the ${what} ${inside ? 'into' : position} the ${describeTarget(target)}`;

  // Credits: the carried one leaves its old spot; dropped into a box, it goes
  // after the box, in place of any credit the box was left with (a box empty
  // enough to drop into has no photo of its own to credit).
  const stale = inside ? creditAfter(code, masked, other.end) : null;
  if (carried || stale) {
    const splices = [
      { from: removal.start, to: removal.end, text: '' },
      { from: at, to: upTo, text: insert },
    ];
    if (carried) {
      const carriedSpan = lineSpan(code, carried.start, carried.end);
      splices.push({ from: carriedSpan.start, to: carriedSpan.end, text: '' });
    }
    if (inside && stale && carried) {
      splices.push({ from: stale.start, to: stale.end, text: carried.html });
    } else if (inside && stale) {
      const staleSpan = lineSpan(code, stale.start, stale.end);
      splices.push({ from: staleSpan.start, to: staleSpan.end, text: '' });
    } else if (inside && carried) {
      const { at: creditAt2, text } = creditInsertAfter(code, targetStart, other.end, carried.html);
      splices.push({ from: creditAt2, to: creditAt2, text });
    }
    const credited = applySplices(code, splices);
    if (credited !== null && credited !== code) {
      const note = carried ? ' with its photo credit' : ' and removed the old photo credit';
      return { ok: true, code: credited, summary: `${summary}${note}`, creditChanged: true };
    }
    // Overlapping spans: move the element and leave credits as they are.
    if (carried && !inside) {
      insert = insert.replace(creditTail(slot.ownLine), '');
    }
  }

  // The slot never falls inside the removed span (the blocks do not
  // overlap and whole-line spans hold nothing else), so splice around it.
  const next = at <= removal.start
    ? code.slice(0, at) + insert + code.slice(upTo, removal.start) + code.slice(removal.end)
    : code.slice(0, removal.start) + code.slice(removal.end, at) + insert + code.slice(upTo);
  if (next === code) return { ok: false, reason: 'no-op' };
  return { ok: true, code: next, summary };
};

// Right-click "Add text container" / "Add image" / "Add Video" / "Paste": the new
// element's markup. Text is escaped (line breaks become <br>); the image
// keeps its natural size as width/height so the page reserves its space, but
// never overflows its column. A paste is the copied element's own source
// (copyElementSource), without ids like a duplicate.
// One indent step inside a multi-line inserted block (the video's box),
// re-indented to where the block lands.
const INSERT_INDENT = '  ';

const insertHtml = (insert) => {
  if (insert.kind === 'html') {
    const html = String(insert.html ?? '').trim();
    return html.startsWith('<') ? stripIds(html) : null;
  }
  if (insert.kind === 'text') {
    const text = String(insert.text ?? '').trim();
    return text ? `<p>${escapeTextWithBreaks(text)}</p>` : null;
  }
  if (insert.kind === 'image') {
    const src = String(insert.src ?? '').trim();
    if (!src || /[\s"'<>]/.test(src)) return null;
    const size = [['width', insert.width], ['height', insert.height]]
      .filter(([, v]) => Number.isInteger(v) && v > 0)
      .map(([k, v]) => ` ${k}="${v}"`)
      .join('');
    return `<img src="${escapeAttrValue(src)}" alt="${escapeAttrValue(insert.alt ?? '')}"${size} style="max-width: 100%; height: auto;">`;
  }
  if (insert.kind === 'video') {
    // A YouTube embed in its own 16:9 box, full column width. The box is
    // what Size resizes; the player just fills it. Only ids that pass
    // youTubeEmbedUrl's checks are written, so nothing else reaches the page.
    const src = youTubeEmbedUrl(insert.video);
    if (!src) return null;
    const title = String(insert.title ?? '').trim() || 'YouTube video player';
    return `<div style="width: 100%; max-width: 100%; aspect-ratio: 16 / 9;">\n`
      + `${INSERT_INDENT}<iframe src="${escapeAttrValue(src)}" title="${escapeAttrValue(title)}" width="560" height="315" style="display: block; width: 100%; height: 100%; border: 0;" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" loading="lazy" allowfullscreen></iframe>\n`
      + '</div>';
  }
  return null;
};

// Beside a neighbour sharing its line, the video's box goes in on one line.
const oneLine = (insert, html) => (insert.kind === 'video' ? html.replace(/\n\s*/g, '') : html);

// Writes the new element directly before or after another element's block,
// on its own line at that element's indentation when it has one.
const applyInsert = (code, element, insert) => {
  const html = insertHtml(insert);
  if (!html) return { ok: false, reason: 'invalid' };
  const range = locateElement(code, element);
  if (!range.ok) return { ok: false, reason: range.reason === 'ambiguous' ? 'ambiguous' : 'insert-target-not-found' };
  const slot = lineSpan(code, blockStart(code, range.start), range.end);
  // A library photo comes with its credit, right after it.
  const credit = insert.kind === 'image' && insert.credit && typeof insert.credit === 'object'
    ? creditMarkup(code, maskNonMarkup(code), insert.credit)
    : null;
  let at;
  let text;
  if (slot.ownLine) {
    // A pasted block's inner lines move from its old depth to this one.
    const pasted = insert.kind === 'html' ? reindent(html, String(insert.indent ?? ''), slot.indent)
      : insert.kind === 'video' ? reindent(html, '', slot.indent)
        : html;
    const block = credit ? `${pasted}\n${slot.indent}${credit}` : pasted;
    at = insert.position === 'before' ? slot.start : slot.end;
    text = insert.position === 'after' && code[at - 1] !== '\n' ? `\n${slot.indent}${block}` : `${slot.indent}${block}\n`;
  } else if (insert.position === 'before') {
    at = blockStart(code, range.start);
    text = `${oneLine(insert, html)}${credit ? ` ${credit}` : ''} `;
  } else {
    at = range.end;
    text = ` ${oneLine(insert, html)}${credit ? ` ${credit}` : ''}`;
  }
  const what = { image: 'added an image', text: 'added a text container', html: 'pasted an element', video: 'added a YouTube video' }[insert.kind];
  return {
    ok: true,
    code: code.slice(0, at) + text + code.slice(at),
    summary: `${what}${credit ? ' with its photo credit' : ''} ${insert.position} the ${describeTarget(element)}`,
    ...(credit ? { creditChanged: true } : {}),
  };
};

/**
 * The exact source of an element, for the right-click menu's Copy and Cut
 * (pasted back with `insert: { kind: 'html' }`). `indent` is the line indent
 * it sat at, so a paste can re-indent its inner lines.
 *
 * @returns {{ ok: true, html: string, indent: string, label: string } | { ok: false, reason: string }}
 */
export const copyElementSource = (code, element) => {
  if (!code || !element) return { ok: false, reason: 'invalid' };
  if (PROTECTED_TAGS.has(String(element.tag || '').toLowerCase())) return { ok: false, reason: 'protected-element' };
  const range = locateElement(code, element);
  if (!range.ok) return range;
  return {
    ok: true,
    html: code.slice(range.start, range.end),
    indent: lineSpan(code, range.start, range.end).indent,
    label: describeTarget(element),
  };
};

const STRUCTURE_KEYS = ['remove', 'duplicate', 'move', 'moveTo', 'insert'];

/**
 * Apply click-to-edit changes to the source document.
 *
 * Structural changes (`remove`, `duplicate`, `move`, `moveTo`, `insert`) stand
 * alone; every other key may be combined and is applied in one version. For
 * `insert`, `element` is the element the new one goes beside.
 *
 * @param {string} code current generated HTML (never carries the preview bridge)
 * @param {object} element the bridge's element-selected payload
 * @param {{ text?: string, style?: Record<string, string>, src?: string, fitImage?: { width: number, height: number }, imageSize?: { width?: number, height?: number },
 *   videoSize?: 'small' | 'medium' | 'large' | 'full' | { size: string, clearPadding?: boolean },
 *   videoSrc?: { kind: 'video' | 'list', id: string, start?: number }, alt?: string, href?: string,
 *   target?: '_blank' | null, backgroundColor?: string, backgroundImage?: string,
 *   remove?: true, duplicate?: true, move?: -1 | 1,
 *   moveTo?: { target: object, position: 'before' | 'after' },
 *   insert?: { kind: 'text' | 'image' | 'html' | 'video', position: 'before' | 'after', text?: string,
 *     src?: string, alt?: string, width?: number, height?: number, html?: string, indent?: string,
 *     video?: { kind: 'video' | 'list', id: string, start?: number }, title?: string } }} changes
 *   (`moveTo.target` is a lite snapshot of the element dropped against)
 * @returns {{ ok: true, code: string, summary: string } | { ok: false, reason: string }}
 */
export const applyDirectEdit = (code, element, changes) => {
  if (!code || !element || !changes || typeof changes !== 'object') {
    return { ok: false, reason: 'invalid' };
  }

  const structural = STRUCTURE_KEYS.filter((k) => changes[k]);
  if (structural.length) {
    if (structural.length > 1 || Object.keys(changes).some((k) => !STRUCTURE_KEYS.includes(k) && changes[k] !== undefined)) {
      return { ok: false, reason: 'invalid' };
    }
    const op = structural[0];
    if (op === 'move' && changes.move !== -1 && changes.move !== 1) return { ok: false, reason: 'invalid' };
    let result;
    if (op === 'moveTo') {
      const { target, position, preserveSize, cleanupWrapper } = changes.moveTo;
      if (!target || typeof target !== 'object' || (position !== 'before' && position !== 'after' && position !== 'inside')) {
        return { ok: false, reason: 'invalid' };
      }
      if (PROTECTED_TAGS.has(String(element.tag || '').toLowerCase())) return { ok: false, reason: 'protected-element' };
      result = applyMoveTo(code, element, target, position, preserveSize, !!cleanupWrapper);
    } else if (op === 'insert') {
      const { insert } = changes;
      if (typeof insert !== 'object' || (insert.position !== 'before' && insert.position !== 'after')) {
        return { ok: false, reason: 'invalid' };
      }
      if (PROTECTED_TAGS.has(String(element.tag || '').toLowerCase())) return { ok: false, reason: 'protected-element' };
      result = applyInsert(code, element, insert);
    } else {
      result = applyStructureChange(code, element, op, changes.move);
    }
    return result.ok
      ? { ok: true, code: result.code, summary: `Manual edit: ${result.summary}.`, ...(result.creditChanged ? { creditChanged: true } : {}) }
      : result;
  }

  let working = code;
  let workingElement = element;
  const syncWorkingElement = (nextProps = {}) => {
    if (workingElement.srcId != null) {
      workingElement = {
        ...workingElement,
        ...nextProps,
        srcFingerprint: sourceFingerprint(working),
      };
    } else if (Object.keys(nextProps).length) {
      workingElement = { ...workingElement, ...nextProps };
    }
  };
  const summaries = [];
  const run = (result, nextProps = {}) => {
    if (!result.ok) return result;
    working = result.code;
    if (result.summary) summaries.push(result.summary);
    syncWorkingElement(nextProps);
    return null;
  };

  // Text first: it anchors on the element's original serialized markup, which
  // attribute swaps would otherwise invalidate.
  const styleChanges = changes.style && typeof changes.style === 'object' ? changes.style : null;
  if (changes.text !== undefined || styleChanges || changes.innerHtml !== undefined) {
    const nextTextVal = changes.text !== undefined ? String(changes.text ?? '').trim() : workingElement.text;
    const failure = run(
      applyTextChange(working, workingElement, changes.text, styleChanges, changes.innerHtml, changes.fallbackInnerHtml),
      changes.text !== undefined
        ? { text: nextTextVal, rawText: nextTextVal, outerHTML: '' }
        : { outerHTML: '' },
    );
    if (failure) return failure;
  }
  // Kept for the photo credit pass below (the picture/svg paths clear it).
  const newSrc = changes.src;
  // A <picture> takes src and alt on its <img>, not on its own tag; an
  // <svg>, <video> or <canvas> given a new src becomes an <img>.
  const imageTag = String(workingElement.tag || '').toLowerCase();
  if (imageTag === 'picture' && (changes.src !== undefined || changes.alt !== undefined)) {
    const failure = run(applyPictureImageChange(working, workingElement, changes));
    if (failure) return failure;
    changes = { ...changes, src: undefined, alt: undefined };
  } else if (NON_IMG_IMAGE_TAGS.has(imageTag) && changes.src !== undefined) {
    const failure = run(applyElementToImg(working, workingElement, changes));
    if (failure) return failure;
    changes = { ...changes, src: undefined, alt: undefined };
  }
  // Before src: it locates the element by its original markup.
  const steps = [
    ['fitImage', () => applyFitImage(working, workingElement, changes.fitImage)],
    ['imageSize', () => applyImageSizeChange(working, workingElement, changes.imageSize, changes.containers)],
    ['videoSize', () => applyVideoSize(working, workingElement, changes.videoSize)],
    ['videoSrc', () => applyVideoSrc(working, workingElement, changes.videoSrc)],
    ['src', () => applyImageSrcChange(working, workingElement, changes.src)],
    ['alt', () => applyAttributeChange(working, workingElement, 'alt', changes.alt)],
    ['title', () => applyAttributeChange(working, workingElement, 'title', changes.title)],
    ['href', () => applyAttributeChange(working, workingElement, 'href', changes.href)],
    ['target', () => applyTargetChange(working, workingElement, changes.target)],
    ['wrapLink', () => applyWrapLink(working, workingElement, changes.wrapLink)],
    ['backgroundColor', () => applyBackgroundColorChange(working, workingElement, changes.backgroundColor)],
    ['backgroundImage', () => applyBackgroundImageChange(working, workingElement, changes.backgroundImage)],
  ];
  for (const [key, apply] of steps) {
    if (changes[key] === undefined) continue;
    const failure = run(apply());
    if (failure) return failure;
  }

  // A new photo: its credit (`changes.credit`, for a library photo) replaces
  // the old photo's, which is otherwise removed.
  let creditChanged = false;
  if (newSrc !== undefined) {
    const credit = changes.credit && typeof changes.credit === 'object' ? changes.credit : null;
    const credited = syncPhotoCredit(working, newSrc, credit);
    if (credited !== null) {
      working = credited;
      creditChanged = true;
      summaries.push(credit ? 'updated the photo credit' : 'removed the old photo credit');
    }
  }

  // A newly chosen catalog font needs its stylesheet in <head>; inserted last
  // so source positions in <body> stay aligned across all element steps above.
  if (styleChanges?.fontFamily) {
    const font = findFontByStack(styleChanges.fontFamily);
    if (font) working = insertFontLinks(working, font);
  }

  if (!summaries.length) return { ok: false, reason: 'no-changes' };
  return {
    ok: true,
    code: working,
    summary: `Manual edit to the ${describeTarget(element)}: ${summaries.join('; ')}.`,
    ...(creditChanged ? { creditChanged: true } : {}),
  };
};

/**
 * Remove several elements (a box or Shift+click selection) in one version.
 * Every element is located in the untouched source first, then the blocks
 * are cut from the end backwards so earlier offsets stay valid. All or
 * nothing: one element that can't be located fails the whole delete.
 *
 * @param {string} code current generated HTML
 * @param {object[]} elements the bridge's element-selected payloads
 * @returns {{ ok: true, code: string, summary: string } | { ok: false, reason: string }}
 */
export const removeElements = (code, elements) => {
  if (!code || !Array.isArray(elements) || !elements.length) return { ok: false, reason: 'invalid' };
  const spans = [];
  const masked = maskNonMarkup(code);
  const creditStarts = new Set();
  for (const element of elements) {
    if (PROTECTED_TAGS.has(String(element?.tag || '').toLowerCase())) return { ok: false, reason: 'protected-element' };
    const range = locateElement(code, element);
    if (!range.ok) return range;
    spans.push(lineSpan(code, blockStart(code, range.start), range.end));
    // Deleted photos take their credits with them.
    const credit = isPhotoElement(code, element, range) ? creditForPhoto(code, masked, range) : null;
    if (credit && credit.start >= range.end && !creditStarts.has(credit.start)) {
      creditStarts.add(credit.start);
      spans.push({ ...lineSpan(code, credit.start, credit.end), credit: true });
    }
  }
  spans.sort((a, b) => b.start - a.start);
  let working = code;
  let removed = 0;
  let floor = Infinity;
  for (const span of spans) {
    // The frame never selects an element together with its ancestor, but two
    // snapshots can still resolve to overlapping source; cut each byte once.
    if (span.end > floor) continue;
    working = working.slice(0, span.start) + working.slice(span.end);
    floor = span.start;
    if (!span.credit) removed += 1;
  }
  return {
    ok: true,
    code: working,
    summary: `Manual edit: removed ${removed} element${removed === 1 ? '' : 's'}${creditStarts.size ? ' and the photo credits that went with them' : ''}.`,
    ...(creditStarts.size ? { creditChanged: true } : {}),
  };
};

const FAILURE_MESSAGES = {
  ambiguous: 'This element appears more than once in the page source, so it could not be edited directly.',
  'text-too-long': 'This text is too long to edit directly.',
  'protected-element': 'The page itself (html, head, body) cannot be removed or moved.',
  'no-sibling': 'There is nothing on that side to move it past.',
  'not-adjacent': 'Its neighbour is not next to it in the page source (it may be added by a script), so it could not be moved directly.',
  'sibling-not-found': 'Its neighbour could not be found in the page source, so it could not be moved directly.',
  'drop-target-not-found': 'The spot where it was dropped could not be found in the page source (it may be added by a script), so it could not be moved directly.',
  'invalid-drop': 'An element cannot be moved inside itself.',
  'insert-target-not-found': 'That spot could not be found in the page source (it may be added by a script), so nothing could be added there directly.',
  'invalid-color': 'That is not a valid color. Use a hex value like #1e293b.',
  'invalid-image-url': 'That image URL cannot be used as a background (it contains quotes, brackets or line breaks).',
  'no-op': 'Nothing changed.',
  'no-changes': 'Nothing changed.',
  'link-text-not-found': 'Those words couldn’t be found in the page’s code. Try highlighting fewer words.',
};

/** User-facing explanation for an `applyDirectEdit` failure reason. */
export const describeDirectEditFailure = (reason) => FAILURE_MESSAGES[reason]
  || 'This element could not be found in the page source (it may be generated by a script), so it could not be edited directly.';

const ROLE_LABELS = {
  text: 'text',
  heading: 'heading',
  button: 'button',
  link: 'link',
  image: 'image',
  container: 'section',
};

const SNIPPET_MAX = 800;

// The located element's source, for the AI prompt: exact text the surgical
// edit can search for, dedented, with inline data: URIs elided. An element
// too large to quote is represented by its opening tag.
const sourceSnippet = (code, range) => {
  const lineStart = code.lastIndexOf('\n', range.start - 1) + 1;
  const lead = code.slice(lineStart, range.start);
  const indent = /^[ \t]*$/.test(lead) ? lead : '';
  const elide = (s) => s.replace(/data:[^"'()\s]{40,}/g, 'data:…');
  let text = elide(code.slice(range.start, range.end));
  if (text.length > SNIPPET_MAX) {
    text = elide(range.open) + (range.end > range.openEnd ? '\n  …' : '');
  }
  if (indent) text = text.split('\n').map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');
  return truncate(text, SNIPPET_MAX);
};

const sectionNameBefore = (code, start) => {
  const re = /<!--\s*@section:\s*((?:(?!-->)[^\n])*?)\s*-->/g;
  const head = code.slice(0, start);
  let name = null;
  let m;
  while ((m = re.exec(head))) name = m[1];
  return name ? truncate(name, 60) : null;
};

/**
 * Build the chat prompt for an AI-assisted element edit: carries the
 * clicked element's context into the normal refinement flow. With
 * `context.code` (the active page's source) the element is located and its
 * exact source, `@section` landmark and page are included, which is what the
 * surgical-edit tool anchors on.
 *
 * @param {object} element the bridge's element-selected payload
 * @param {string} instruction what the user wants changed (may be empty)
 * @param {{ code?: string, page?: string, multiPage?: boolean }} context
 */
// "the heading (<h2> class="…") that currently reads "…"", for the AI prompt.
const elementPhrase = (element) => {
  const roleLabel = ROLE_LABELS[element.role] || 'element';
  const tag = element.tag || 'element';
  const parts = [`the ${roleLabel} (<${tag}>`];
  if (element.attributes?.class) parts.push(` class="${truncate(element.attributes.class.split(/\s+/).slice(0, 4).join(' '), 80)}"`);
  parts.push(')');
  if (element.text) parts.push(`that currently reads "${truncate(element.text, 120)}"`);
  if (element.attributes?.src && !element.attributes.src.startsWith('data:')) {
    parts.push(`with the image "${truncate(element.attributes.src, 100)}"`);
  }
  return parts.join(' ');
};

export const buildElementEditPrompt = (element, instruction = '', context = {}) => {
  if (!element) return instruction;
  const where = element.parentTag && element.parentTag !== 'body' ? ` (inside the <${element.parentTag}> section)` : '';

  const page = context.multiPage && context.page ? context.page : null;
  const lead = [];
  const range = context.code ? locateElement(context.code, element) : null;
  if (range?.ok) {
    const section = sectionNameBefore(context.code, range.start);
    const place = [section ? `the "${section}" section` : null, page].filter(Boolean).join(' of ');
    lead.push(`Target element${place ? ` (in ${place})` : ''}, as it appears in the source:`, '```html', sourceSnippet(context.code, range), '```', '');
  } else if (page) {
    lead.push(`Target page: ${page}`, '');
  }

  const trimmed = String(instruction ?? '').trim();
  const ask = trimmed
    ? `Directly edit ${elementPhrase(element)}${where}: ${trimmed}`
    : `Directly edit ${elementPhrase(element)}${where}:`;
  return [...lead, ask].join('\n');
};

/**
 * The AI prompt for a group selection (box select or Shift+click): every
 * element's exact source, numbered, then one instruction for all of them.
 * An element that can't be located is still listed by its description.
 *
 * @param {object[]} elements the bridge's element-selected payloads
 * @param {string} instruction what the user wants changed (may be empty)
 * @param {{ code?: string, page?: string, multiPage?: boolean }} context
 */
export const buildElementsEditPrompt = (elements, instruction = '', context = {}) => {
  if (!Array.isArray(elements) || !elements.length) return instruction;
  if (elements.length === 1) return buildElementEditPrompt(elements[0], instruction, context);
  const page = context.multiPage && context.page ? context.page : null;
  const lines = [`Target elements (${elements.length})${page ? ` on ${page}` : ''}, as they appear in the source:`, ''];
  elements.forEach((element, i) => {
    const range = context.code ? locateElement(context.code, element) : null;
    if (range?.ok) {
      const section = sectionNameBefore(context.code, range.start);
      lines.push(`${i + 1}.${section ? ` In the "${section}" section:` : ''}`, '```html', sourceSnippet(context.code, range), '```');
    } else {
      lines.push(`${i + 1}. ${elementPhrase(element)}`);
    }
  });
  const trimmed = String(instruction ?? '').trim();
  lines.push('', trimmed ? `Directly edit all ${elements.length} of these elements: ${trimmed}` : `Directly edit all ${elements.length} of these elements:`);
  return lines.join('\n');
};

// --- Right-click "Ask AI": a change at a spot on the page --------------------

// Opening tag of an element's source, enough to name a container without
// quoting everything inside it.
const openTagSnippet = (code, range) => truncate(code.slice(range.start, range.openEnd), 300);

/**
 * The AI prompt for the right-click menu's Ask AI. The place is given the
 * way the AI edits: by source, not by screen position (pixels and screen
 * grids shift with the window size and the AI can't map them to code).
 * On text or an image it is that element's exact source, like the
 * toolbar's prompt; elsewhere it is the opening tag of the block that was
 * right-clicked and the element the insertion line sat next to, each with
 * its section, so "add a button here" and "make this card blue" both land.
 *
 * @param {{ element?: object|null, container?: object|null,
 *   spot?: { target: object, position: 'before'|'after' }|null }} menu the bridge's insert-menu payload
 * @param {string} instruction what the user wants changed (may be empty)
 * @param {{ code?: string, page?: string, multiPage?: boolean }} context
 */
export const buildSpotEditPrompt = (menu, instruction = '', context = {}) => {
  if (menu?.element) return buildElementEditPrompt(menu.element, instruction, context);
  const code = context.code || '';
  const page = context.multiPage && context.page ? context.page : null;
  const trimmed = String(instruction ?? '').trim();
  const lines = page ? [`Target page: ${page}`, ''] : [];
  const sectionOf = (range) => sectionNameBefore(code, range.start);

  const area = menu?.container && code ? locateElement(code, menu.container) : null;
  if (area?.ok) {
    const section = sectionOf(area);
    lines.push(`Target area${section ? ` (in the "${section}" section)` : ''}: the element that opens like this in the source:`,
      '```html', openTagSnippet(code, area), '```', '');
  }
  const target = menu?.spot?.target;
  const spot = target && code ? locateElement(code, target) : null;
  if (spot?.ok) {
    const section = sectionOf(spot);
    lines.push(`Exact spot: directly ${menu.spot.position} this element${section ? ` (in the "${section}" section)` : ''}:`,
      '```html', sourceSnippet(code, spot), '```', '');
  }
  const where = area?.ok || spot?.ok ? 'there' : 'on this page';
  lines.push(trimmed ? `Make this change ${where}: ${trimmed}` : `Make this change ${where}:`);
  return lines.join('\n');
};
