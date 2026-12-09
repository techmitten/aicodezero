// Drafts made through the AI Code Zero connector for Claude (mcpApi.js):
// a page Claude wrote, kept for DRAFT_TTL_DAYS so its owner can see it
// (the preview, served by apps-worker/index.js on its own host) and open a
// copy in the editor (`?draft=<id>` on web.aicodezero.com, which reads
// /api/mcp/drafts/<id>). There are no accounts: the draft id is an
// unguessable link, and changing a draft takes the edit key returned when
// it was made (only its SHA-256 is stored). Stored in the D1 table of
// worker/migrations/0005_mcp_drafts.sql.
import { MAX_FILES_BYTES } from '../../src/lib/pages.js';

export const DRAFT_TTL_DAYS = 30;
export const DRAFT_TTL_MS = DRAFT_TTL_DAYS * 24 * 60 * 60 * 1000;
// The editor's own project limit (src/lib/pages.js), so every draft opens.
export const MAX_DRAFT_BYTES = MAX_FILES_BYTES;
export const MAX_TITLE_LENGTH = 80;
export const DRAFT_STUDIOS = ['app', 'website', 'game'];
export const DRAFT_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const DEFAULT_PREVIEW_ORIGIN = 'https://preview.aicodezero.com';

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomToken = () => base64url(crypto.getRandomValues(new Uint8Array(16)));
export const newDraftId = randomToken;
export const newEditKey = randomToken;

export const hashEditKey = async (key) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(key))))]
  .map((byte) => byte.toString(16).padStart(2, '0'))
  .join('');

export const previewUrl = (origin, id) => `${origin.replace(/\/$/, '')}/p/${id}`;
export const editorUrl = (origin, id) => `${origin.replace(/\/$/, '')}/?draft=${id}`;

// The visible words of a page (and its title), for the moderation check.
// Styles go; scripts stay, since games put most of their text there.
export function draftText(title, html) {
  const body = String(html)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${title}\n${body}`;
}

// The D1 store. Rows past expires_at are never served and are deleted the
// next time a draft is made (there's no cron).
export function createD1DraftStore(db) {
  return {
    async insert(draft) {
      await db.prepare(
        'INSERT INTO mcp_drafts (id, edit_key_hash, title, studio, html, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(draft.id, draft.editKeyHash, draft.title, draft.studio, draft.html, draft.createdAt, draft.updatedAt, draft.expiresAt).run();
    },
    async get(id, now) {
      const row = await db.prepare(
        'SELECT id, edit_key_hash, title, studio, html, created_at, updated_at, expires_at FROM mcp_drafts WHERE id = ? AND expires_at > ?',
      ).bind(id, now).first();
      return row ? {
        id: row.id,
        editKeyHash: row.edit_key_hash,
        title: row.title,
        studio: row.studio,
        html: row.html,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        expiresAt: row.expires_at,
      } : null;
    },
    async update(id, { title, html, updatedAt, expiresAt }) {
      await db.prepare('UPDATE mcp_drafts SET title = ?, html = ?, updated_at = ?, expires_at = ? WHERE id = ?')
        .bind(title, html, updatedAt, expiresAt, id).run();
    },
    async writesSince(since) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM mcp_drafts WHERE updated_at > ?').bind(since).first();
      return Number(row?.n) || 0;
    },
    async deleteExpired(now) {
      await db.prepare('DELETE FROM mcp_drafts WHERE expires_at <= ?').bind(now).run();
    },
  };
}

// The preview runs in an opaque origin (CSP sandbox, no allow-same-origin),
// so no draft can read another's storage or anything else on this host.
// Storage then throws, so it's replaced with an in-memory copy first.
export const PREVIEW_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-pointer-lock allow-downloads';

const STORAGE_SHIM = `<script>(function(){function m(){var d=Object.create(null);return{getItem:function(k){k=String(k);return k in d?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d=Object.create(null)},key:function(i){var k=Object.keys(d);return i<k.length?k[i]:null},get length(){return Object.keys(d).length}}}['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}});try{document.cookie}catch(e){try{var c='';Object.defineProperty(document,'cookie',{get:function(){return c},set:function(v){c=String(v).split(';')[0]},configurable:true})}catch(_){}}})();</script>`;

const escapeAttr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const badge = (editor) => `<a href="${escapeAttr(editor)}" target="_blank" rel="noopener" style="position:fixed;z-index:2147483647;right:12px;bottom:12px;padding:6px 10px;border-radius:999px;background:rgba(17,17,17,.85);color:#fff;font:600 12px/1.2 system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 8px rgba(0,0,0,.3)">Edit in AI Code Zero</a>`;

// The draft's page with the storage shim first and the editor badge last.
export function renderDraftPreview(html, { editor }) {
  let page = String(html);
  const head = page.match(/<head\b[^>]*>/i);
  const doctype = page.match(/^\s*<!doctype[^>]*>/i);
  if (head) page = page.replace(head[0], `${head[0]}${STORAGE_SHIM}`);
  else if (doctype) page = doctype[0] + STORAGE_SHIM + page.slice(doctype[0].length);
  else page = STORAGE_SHIM + page;
  if (/<\/body>/i.test(page)) page = page.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${badge(editor)}</body>`);
  else page += badge(editor);
  return page;
}
