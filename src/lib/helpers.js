import { PREVIEW_MODES } from './constants.js';
export const syntaxHighlightHtml = (code) => {
  if (!code) return "";

  const escape = (str) => {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  };

  let escaped = escape(code);

  // 1. Comments
  escaped = escaped.replace(/&lt;!--([\s\S]*?)--&gt;/g, '<span class="token-comment">&lt;!--$1--&gt;</span>');
  // 2. Doctype
  escaped = escaped.replace(/(&lt;!DOCTYPE[\s\S]*?&gt;)/gi, '<span class="token-doctype">$1</span>');
  // 3. Tags and Attributes
  escaped = escaped.replace(/(&lt;\/?)([\w-:]+)([\s\S]*?)(&gt;)/g, (match, prefix, tagName, attrs, suffix) => {
    const highlightedTag = `${prefix}<span class="token-tag-name">${tagName}</span>`;
    const highlightedAttrs = attrs.replace(/\s+([\w-:]+)(?:=(&quot;[\s\S]*?&quot;|&#039;[\s\S]*?&#039;|[\w:-]+))?/g, (m, attrName, attrValue) => {
      let res = ` <span class="token-attr-name">${attrName}</span>`;
      if (attrValue) res += `=<span class="token-string">${attrValue}</span>`;
      return res;
    });
    return highlightedTag + highlightedAttrs + suffix;
  });

  // Split into lines for numbering
  const lines = escaped.split('\n');
  const numberedLines = lines.map((line, i) => {
    return `<div class="code-line"><span class="line-number">${i + 1}</span><span class="line-content">${line || ' '}</span></div>`;
  }).join('');

  return numberedLines;
};

export const getEffectivePreviewBox = (mode, orientation) => {
  const preset = PREVIEW_MODES[mode];
  if (preset.isTouchChrome && orientation === 'landscape') {
    return {
      width: preset.height,
      height: preset.width,
      zoomPadding: { h: preset.zoomPadding.v, v: preset.zoomPadding.h }
    };
  }
  return { width: preset.width, height: preset.height, zoomPadding: preset.zoomPadding };
};

// Handles both Date objects and the plain ISO strings stored as `updated_at`.
const toDate = (value) => {
  if (!value) return null;
  const d = typeof value?.toDate === 'function' ? value.toDate() : new Date(value);
  return isNaN(d.getTime()) ? null : d;
};

// "5m ago" style, for "Edited 5m ago" lines; pair it with formatModifiedTime
// when the exact timestamp should stay available (e.g. as a tooltip).
export const formatRelativeTime = (value) => {
  const d = toDate(value);
  if (!d) return 'Just now';
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
};

export const formatModifiedTime = (value) => {
  if (!value) return 'Just now';
  if (typeof value === 'string') {
    const d = new Date(value);
    return isNaN(d.getTime()) ? 'Just now' : d.toLocaleString();
  }
  if (typeof value?.toDate === 'function') {
    const d = value.toDate();
    return isNaN(d.getTime()) ? 'Just now' : d.toLocaleString();
  }
  return 'Just now';
};

// `Daybook - Mood & Habit Journal` -> `daybook-mood-habit-journal`. Used for
// export file names.
export const slugifyName = (name) =>
  (name || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/([a-z0-9])\1{2,}/g, '$1')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

// Last `count` lines of a code stream, for the build overlay's live peek. Lines
// are never clipped here (CSS clips them) so a growing line extends in place
// instead of sliding left with every character.
export const tailLines = (code, count = 9) => {
  if (!code) return '';
  return code.split('\n').slice(-count).map((line) => line.replace(/\s+$/, '').slice(0, 240)).join('\n');
};

// Decodes a JSON string body, tolerating a cut-off escape at the end.
const unescapeJsonFragment = (fragment) =>
  fragment
    .replace(/\\u[0-9a-fA-F]{0,3}$/, '')
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\(["\\/nrt])/g, (_, c) => ({ n: '\n', r: '', t: '  ' }[c] ?? c))
    .replace(/\\$/, '');

// Pulls the code being written out of partially streamed tool arguments: the
// (possibly still unterminated) "replace" string of every apply_surgical_edits
// edit, or the "html" string of create_page ("content" of create_file), joined in order. Search strings
// are skipped -- they're the old code. A chunk often ends right after the
// backslash of an escape (`\n`, `\"`); that lone backslash must not stop the
// match, or the code being written vanishes from the peek until the next chunk.
export const extractStreamedEditCode = (argsJson) => {
  const parts = [];
  const re = /"(?:replace|html|content)"\s*:\s*"((?:[^"\\]|\\.)*(?:\\$)?)("|$)/g;
  let m;
  while ((m = re.exec(argsJson)) !== null) {
    parts.push(unescapeJsonFragment(m[1]));
    if (!m[2]) break;
  }
  return parts.join('\n');
};
