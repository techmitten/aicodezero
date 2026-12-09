// /mcp: the AI Code Zero connector for Claude, a remote MCP server
// (Streamable HTTP, stateless: every POST is one JSON-RPC message answered
// with JSON, no sessions and no server-sent events). Claude writes the page;
// these tools keep it as a draft (mcpDrafts.js) and hand back a live preview
// link and an "open in the editor" link. No AI runs here, and there is no
// sign-in: a draft is changed only with the edit key it was made with.
// Mounted only by worker/index.js (it needs the D1 database).
import {
  DRAFT_ID_RE, DRAFT_STUDIOS, DRAFT_TTL_DAYS, DRAFT_TTL_MS, MAX_DRAFT_BYTES, MAX_TITLE_LENGTH,
  draftText, editorUrl, hashEditKey, newDraftId, newEditKey, previewUrl,
} from './mcpDrafts.js';
import { filterEntries } from '../../src/lib/store/catalog.js';

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
// All drafts made or changed in the last hour, across everyone: requests
// come from Claude's servers, so a visitor's address means nothing here.
export const DEFAULT_WRITES_PER_HOUR = 300;
export const MAX_MCP_BODY_BYTES = MAX_DRAFT_BYTES + 64 * 1024;
const MAX_SEARCH_RESULTS = 20;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, authorization, mcp-protocol-version, mcp-session-id',
  'Access-Control-Max-Age': '86400',
};

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS },
});

const rpcError = (id, code, message) => json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcResult = (id, result) => json({ jsonrpc: '2.0', id, result });

const INSTRUCTIONS = `AI Code Zero hosts web apps, websites and browser games that you write as one self-contained HTML document (inline CSS and JavaScript; libraries from a CDN are fine). create_project saves the page and returns a live preview link and a link that opens an editable copy in AI Code Zero. Drafts last ${DRAFT_TTL_DAYS} days. Keep the project_id and edit_key from create_project to change the page later with update_project. Show the user the preview_url and editor_url.`;

const HTML_FIELD = {
  type: 'string',
  description: `The complete page: one HTML document starting with <!DOCTYPE html>, with its CSS and JavaScript inline. At most ${Math.floor(MAX_DRAFT_BYTES / 1024)} KB.`,
};

export const TOOLS = [
  {
    name: 'create_project',
    title: 'Create project',
    description: `Saves a new app, website or game page as an AI Code Zero draft. Returns project_id, edit_key, preview_url (the page running live) and editor_url (opens an editable copy in AI Code Zero). The draft is public to anyone with its links and expires after ${DRAFT_TTL_DAYS} days.`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: `A short name for the project, at most ${MAX_TITLE_LENGTH} characters.` },
        studio: { type: 'string', enum: DRAFT_STUDIOS, description: 'What it is: app, website or game.' },
        html: HTML_FIELD,
      },
      required: ['title', 'studio', 'html'],
      additionalProperties: false,
    },
    annotations: { title: 'Create project', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'update_project',
    title: 'Update project',
    description: 'Replaces the page of a draft made with create_project, keeping its links. Needs the project_id and edit_key create_project returned. The old page is not kept.',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string', description: 'The project_id from create_project.' },
        edit_key: { type: 'string', description: 'The edit_key from create_project.' },
        html: HTML_FIELD,
        title: { type: 'string', description: 'A new name, if it should change.' },
      },
      required: ['project_id', 'edit_key', 'html'],
      additionalProperties: false,
    },
    annotations: { title: 'Update project', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_project',
    title: 'Get project',
    description: 'Returns the title, kind, current HTML and links of a draft made with create_project.',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string', description: 'The project_id from create_project.' } },
      required: ['project_id'],
      additionalProperties: false,
    },
    annotations: { title: 'Get project', readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'search_store',
    title: 'Search App Store',
    description: 'Searches the published apps and games in the AI Code Zero App Store by words in their name, author, category or description. Returns each one\'s name, kind, description and link.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to look for; empty lists everything.' },
        kind: { type: 'string', enum: ['all', 'app', 'game'], description: 'Only apps or only games. Default all.' },
      },
      additionalProperties: false,
    },
    annotations: { title: 'Search App Store', readOnlyHint: true, openWorldHint: false },
  },
];

class ToolError extends Error {}

const toolResult = (structured, text) => ({
  content: [{ type: 'text', text: text ?? JSON.stringify(structured, null, 2) }],
  structuredContent: structured,
});
const toolFailure = (message) => ({ content: [{ type: 'text', text: message }], isError: true });

const readString = (args, name, { required = true, max } = {}) => {
  const value = args?.[name];
  if (value === undefined || value === null || value === '') {
    if (required) throw new ToolError(`${name} is required.`);
    return '';
  }
  if (typeof value !== 'string') throw new ToolError(`${name} must be a string.`);
  if (max && value.length > max) throw new ToolError(`${name} must be at most ${max} characters.`);
  return value;
};

const readTitle = (args, required) => readString(args, 'title', { required, max: 1000 }).trim().slice(0, MAX_TITLE_LENGTH);

const readHtml = (args) => {
  const html = readString(args, 'html');
  if (new TextEncoder().encode(html).length > MAX_DRAFT_BYTES) {
    throw new ToolError(`html is too large: at most ${Math.floor(MAX_DRAFT_BYTES / 1024)} KB. Shorten the page (smaller inline images or data) and try again.`);
  }
  if (!/<html[\s>]/i.test(html) && !/^\s*<!doctype html/i.test(html)) {
    throw new ToolError('html must be a complete HTML document starting with <!DOCTYPE html>.');
  }
  return html;
};

const readDraftId = (args) => {
  const id = readString(args, 'project_id').trim();
  if (!DRAFT_ID_RE.test(id)) throw new ToolError('project_id is not valid. Use the project_id create_project returned.');
  return id;
};

/**
 * @param {object} options
 * @param {ReturnType<typeof import('./mcpDrafts.js').createD1DraftStore>} options.store
 * @param {(text: string) => Promise<{ allowed: boolean }>} options.moderate  throws when the check can't run
 * @param {object[]} [options.storeEntries]  the published App Store entries
 * @param {(slug: string) => string} [options.appUrl]
 * @param {string} options.previewOrigin
 * @param {string} options.editorOrigin
 * @param {string} [options.version]
 * @param {number} [options.writesPerHour]
 * @param {() => number} [options.now]
 */
export function createMcpApi({
  store, moderate, storeEntries = [], appUrl = (slug) => slug, previewOrigin, editorOrigin,
  version = '1.0.0', writesPerHour = DEFAULT_WRITES_PER_HOUR, now = Date.now,
}) {
  const links = (id) => ({ preview_url: previewUrl(previewOrigin, id), editor_url: editorUrl(editorOrigin, id) });

  const checkWrites = async () => {
    if (await store.writesSince(now() - 60 * 60 * 1000) >= writesPerHour) {
      throw new ToolError('AI Code Zero is saving too many drafts right now. Try again in a few minutes.');
    }
  };

  const checkContent = async (title, html) => {
    let verdict;
    try {
      verdict = await moderate(draftText(title, html));
    } catch (err) {
      console.error('[mcp] the content check failed:', err?.message || err);
      throw new ToolError('AI Code Zero couldn’t check this page right now, so it wasn’t saved. Try again in a minute.');
    }
    if (!verdict?.allowed) throw new ToolError('This page breaks AI Code Zero’s content policy, so it wasn’t saved.');
  };

  const tools = {
    async create_project(args) {
      const title = readTitle(args, true);
      if (!title) throw new ToolError('title is required.');
      const studio = readString(args, 'studio');
      if (!DRAFT_STUDIOS.includes(studio)) throw new ToolError(`studio must be one of: ${DRAFT_STUDIOS.join(', ')}.`);
      const html = readHtml(args);
      await checkWrites();
      await checkContent(title, html);
      const at = now();
      const id = newDraftId();
      const editKey = newEditKey();
      await store.deleteExpired(at);
      await store.insert({
        id, editKeyHash: await hashEditKey(editKey), title, studio, html, createdAt: at, updatedAt: at, expiresAt: at + DRAFT_TTL_MS,
      });
      const result = { project_id: id, edit_key: editKey, ...links(id), expires_at: new Date(at + DRAFT_TTL_MS).toISOString() };
      return toolResult(result, `Saved “${title}”.\nPreview: ${result.preview_url}\nOpen in AI Code Zero: ${result.editor_url}\nproject_id: ${id}\nedit_key: ${editKey}\nExpires: ${result.expires_at}`);
    },

    async update_project(args) {
      const id = readDraftId(args);
      const editKey = readString(args, 'edit_key');
      const html = readHtml(args);
      const draft = await store.get(id, now());
      if (!draft) throw new ToolError('No draft has that project_id (it may have expired). Make a new one with create_project.');
      if (await hashEditKey(editKey) !== draft.editKeyHash) throw new ToolError('edit_key doesn’t match this draft.');
      const title = readTitle(args, false) || draft.title;
      await checkWrites();
      await checkContent(title, html);
      const at = now();
      await store.update(id, { title, html, updatedAt: at, expiresAt: at + DRAFT_TTL_MS });
      const result = { project_id: id, ...links(id), expires_at: new Date(at + DRAFT_TTL_MS).toISOString() };
      return toolResult(result, `Updated “${title}”.\nPreview: ${result.preview_url}\nOpen in AI Code Zero: ${result.editor_url}`);
    },

    async get_project(args) {
      const id = readDraftId(args);
      const draft = await store.get(id, now());
      if (!draft) throw new ToolError('No draft has that project_id (it may have expired).');
      return toolResult({
        project_id: id, title: draft.title, studio: draft.studio, html: draft.html, ...links(id),
        expires_at: new Date(draft.expiresAt).toISOString(),
      });
    },

    async search_store(args) {
      const query = readString(args, 'query', { required: false, max: 200 });
      const kind = readString(args, 'kind', { required: false }) || 'all';
      if (!['all', 'app', 'game'].includes(kind)) throw new ToolError('kind must be all, app or game.');
      const apps = filterEntries(storeEntries, { kind, query }).slice(0, MAX_SEARCH_RESULTS).map((entry) => ({
        name: entry.name, kind: entry.kind, category: entry.category, author: entry.author, description: entry.description, url: appUrl(entry.slug),
      }));
      return toolResult({ apps }, apps.length ? undefined : 'No apps in the AI Code Zero App Store match that search.');
    },
  };

  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return rpcError(message?.id, -32600, 'Invalid request: send one JSON-RPC 2.0 message.');
    }
    const { id, method, params } = message;
    // Notifications (no id) and responses get no answer.
    if (id === undefined || id === null) return new Response(null, { status: 202, headers: CORS });

    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion;
        return rpcResult(id, {
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : MCP_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'aicodezero', title: 'AI Code Zero', version },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return rpcResult(id, {});
      case 'tools/list':
        return rpcResult(id, { tools: TOOLS });
      case 'tools/call': {
        const name = params?.name;
        if (typeof name !== 'string' || !Object.hasOwn(tools, name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
        try {
          return rpcResult(id, await tools[name](params.arguments ?? {}));
        } catch (err) {
          if (err instanceof ToolError) return rpcResult(id, toolFailure(err.message));
          console.error('[mcp] tool failed:', params.name, err);
          return rpcResult(id, toolFailure('AI Code Zero couldn’t finish that just now. Try again in a minute.'));
        }
      }
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  return async function handleMcp(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') {
      return new Response('This MCP server answers POST only (no server-sent event stream).', {
        status: 405, headers: { allow: 'POST, OPTIONS', 'content-type': 'text/plain; charset=utf-8', ...CORS },
      });
    }
    if (Number(request.headers.get('content-length')) > MAX_MCP_BODY_BYTES) return rpcError(null, -32600, 'The request is too large.');
    let message;
    try {
      message = JSON.parse(await request.text());
    } catch {
      return rpcError(null, -32700, 'Parse error: the body isn’t JSON.');
    }
    return handleMessage(message);
  };
}

// GET /api/mcp/drafts/<id> on web.aicodezero.com: a draft as the editor
// opens it (the same shape as /api/remix).
export function createDraftLoadApi({ store, now = Date.now }) {
  return async function handleDraftLoad(request, id) {
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    if (request.method !== 'GET') return reply({ error: 'Method not allowed.' }, 405);
    if (!DRAFT_ID_RE.test(id)) return reply({ error: 'That draft link isn’t valid.' }, 400);
    const draft = await store.get(id, now());
    if (!draft) return reply({ error: 'That draft has expired or doesn’t exist.' }, 404);
    return reply({ name: draft.title, studioMode: draft.studio, files: { 'index.html': draft.html } });
  };
}
