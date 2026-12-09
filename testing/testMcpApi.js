// The AI Code Zero connector for Claude: the MCP endpoint (mcpApi.js), the
// draft store on the real migration (mcpDrafts.js, worker/migrations/
// 0005_mcp_drafts.sql, in node:sqlite behind a D1-shaped wrapper), the
// editor's draft loader and the preview on the apps Worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { TOOLS, createDraftLoadApi, createMcpApi } from '../electron/server/mcpApi.js';
import { DRAFT_TTL_MS, MAX_DRAFT_BYTES, PREVIEW_CSP, createD1DraftStore, renderDraftPreview } from '../electron/server/mcpDrafts.js';
import appsWorker from '../apps-worker/index.js';
import { parseDraftId } from '../src/lib/remix.js';

// D1's prepare/bind/run/first/all over node:sqlite.
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../worker/migrations/0005_mcp_drafts.sql', import.meta.url), 'utf8'));
  return {
    prepare: (sql) => ({
      bind: (...values) => ({
        run: async () => db.prepare(sql).run(...values),
        first: async () => db.prepare(sql).get(...values) ?? null,
        all: async () => ({ results: db.prepare(sql).all(...values) }),
      }),
    }),
  };
}

const PAGE = '<!DOCTYPE html><html><head><title>t</title></head><body><h1>Hello</h1><script>localStorage.setItem("a","1")</script></body></html>';

function setup({ allowed = true, writesPerHour, moderateThrows = false } = {}) {
  const db = fakeD1();
  const store = createD1DraftStore(db);
  let clock = 1_800_000_000_000;
  const checked = [];
  const handle = createMcpApi({
    store,
    moderate: async (text) => {
      checked.push(text);
      if (moderateThrows) throw new Error('down');
      return { allowed };
    },
    storeEntries: [
      { slug: 'pinball-hero', name: 'Pinball Hero', author: 'AI Code Zero', kind: 'game', category: 'Arcade game', description: 'Neon pinball' },
      { slug: 'notes', name: 'Notes', author: 'Someone', kind: 'app', category: 'Productivity', description: 'Take notes' },
    ],
    appUrl: (slug) => `https://${slug}.apps.aicodezero.com/`,
    previewOrigin: 'https://preview.aicodezero.com',
    editorOrigin: 'https://web.aicodezero.com',
    writesPerHour,
    now: () => clock,
  });
  let nextId = 1;
  const rpc = async (method, params) => {
    const response = await handle(new Request('https://web.aicodezero.com/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    }));
    return response.json();
  };
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  return { db, store, handle, rpc, call, checked, tick: (ms) => { clock += ms; }, now: () => clock };
}

test('initialize negotiates the protocol version and lists tools with annotations', async () => {
  const { rpc } = setup();
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'aicodezero');
  assert.ok(init.result.capabilities.tools);
  const unknown = await rpc('initialize', { protocolVersion: '1999-01-01' });
  assert.equal(unknown.result.protocolVersion, '2025-11-25');

  const { result } = await rpc('tools/list');
  assert.deepEqual(result.tools.map((tool) => tool.name), ['create_project', 'update_project', 'get_project', 'search_store']);
  // Directory rules: every tool has a title and readOnlyHint or destructiveHint.
  for (const tool of TOOLS) {
    assert.ok(tool.title && tool.annotations.title, tool.name);
    assert.ok(tool.annotations.readOnlyHint === true || typeof tool.annotations.destructiveHint === 'boolean', tool.name);
    assert.ok(tool.name.length <= 64);
  }
});

test('transport: notifications, bad JSON, unknown methods and GET', async () => {
  const { handle, rpc } = setup();
  const note = await handle(new Request('https://x/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) }));
  assert.equal(note.status, 202);
  const bad = await (await handle(new Request('https://x/mcp', { method: 'POST', body: '{' }))).json();
  assert.equal(bad.error.code, -32700);
  assert.equal((await rpc('nope')).error.code, -32601);
  assert.equal((await rpc('tools/call', { name: 'toString' })).error.code, -32602);
  assert.equal((await handle(new Request('https://x/mcp'))).status, 405);
  const options = await handle(new Request('https://x/mcp', { method: 'OPTIONS' }));
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('access-control-allow-origin'), '*');
});

test('create, get and update a draft', async () => {
  const { call, checked, tick, store, now } = setup();
  const created = await call('create_project', { title: '  My Game  ', studio: 'game', html: PAGE });
  assert.equal(created.isError, undefined);
  const { project_id: id, edit_key: key, preview_url: preview, editor_url: editor } = created.structuredContent;
  assert.match(id, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(preview, `https://preview.aicodezero.com/p/${id}`);
  assert.equal(editor, `https://web.aicodezero.com/?draft=${id}`);
  assert.match(checked[0], /^My Game\n.*Hello/);
  const stored = await store.get(id, now());
  assert.equal(stored.title, 'My Game');
  assert.notEqual(stored.editKeyHash, key);

  const got = await call('get_project', { project_id: id });
  assert.equal(got.structuredContent.html, PAGE);
  assert.equal(got.structuredContent.studio, 'game');

  const wrongKey = await call('update_project', { project_id: id, edit_key: 'x', html: PAGE });
  assert.equal(wrongKey.isError, true);
  assert.match(wrongKey.content[0].text, /edit_key/);

  tick(1000);
  const newPage = PAGE.replace('Hello', 'Changed');
  const updated = await call('update_project', { project_id: id, edit_key: key, html: newPage });
  assert.equal(updated.isError, undefined);
  assert.equal((await store.get(id, now())).html, newPage);
  assert.equal((await store.get(id, now())).title, 'My Game');
});

test('drafts expire', async () => {
  const { call, tick } = setup();
  const { project_id: id } = (await call('create_project', { title: 'A', studio: 'app', html: PAGE })).structuredContent;
  tick(DRAFT_TTL_MS + 1);
  const got = await call('get_project', { project_id: id });
  assert.equal(got.isError, true);
  assert.match(got.content[0].text, /expired/);
});

test('input checks give actionable errors', async () => {
  const { call } = setup();
  const cases = [
    [{ studio: 'app', html: PAGE }, /title is required/],
    [{ title: 'A', studio: 'blog', html: PAGE }, /studio must be one of/],
    [{ title: 'A', studio: 'app', html: 'just text' }, /complete HTML document/],
    [{ title: 'A', studio: 'app', html: `<!DOCTYPE html><html>${'x'.repeat(MAX_DRAFT_BYTES)}</html>` }, /too large/],
  ];
  for (const [args, message] of cases) {
    const result = await call('create_project', args);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, message);
  }
  assert.match((await call('get_project', { project_id: '../etc' })).content[0].text, /not valid/);
});

test('content policy, failed checks and the hourly cap refuse to save', async () => {
  let ctx = setup({ allowed: false });
  let result = await ctx.call('create_project', { title: 'A', studio: 'app', html: PAGE });
  assert.match(result.content[0].text, /content policy/);
  ctx = setup({ moderateThrows: true });
  result = await ctx.call('create_project', { title: 'A', studio: 'app', html: PAGE });
  assert.match(result.content[0].text, /couldn’t check/);
  ctx = setup({ writesPerHour: 2 });
  await ctx.call('create_project', { title: 'A', studio: 'app', html: PAGE });
  await ctx.call('create_project', { title: 'B', studio: 'app', html: PAGE });
  result = await ctx.call('create_project', { title: 'C', studio: 'app', html: PAGE });
  assert.match(result.content[0].text, /too many drafts/);
  ctx.tick(60 * 60 * 1000 + 1);
  result = await ctx.call('create_project', { title: 'C', studio: 'app', html: PAGE });
  assert.equal(result.isError, undefined);
});

test('search_store', async () => {
  const { call } = setup();
  let result = await call('search_store', { query: 'pinball' });
  assert.deepEqual(result.structuredContent.apps.map((app) => app.url), ['https://pinball-hero.apps.aicodezero.com/']);
  result = await call('search_store', { kind: 'app' });
  assert.deepEqual(result.structuredContent.apps.map((app) => app.name), ['Notes']);
  result = await call('search_store', {});
  assert.equal(result.structuredContent.apps.length, 2);
});

test('the editor loads a draft as a project', async () => {
  const { call, store } = setup();
  const { project_id: id } = (await call('create_project', { title: 'Site', studio: 'website', html: PAGE })).structuredContent;
  const load = createDraftLoadApi({ store, now: () => 1_800_000_000_000 });
  const body = await (await load(new Request('https://web.aicodezero.com/api/mcp/drafts/x'), id)).json();
  assert.deepEqual(body, { name: 'Site', studioMode: 'website', files: { 'index.html': PAGE } });
  assert.equal((await load(new Request('https://x'), 'bad')).status, 400);
  assert.equal((await load(new Request('https://x'), 'A'.repeat(22))).status, 404);
  assert.equal(parseDraftId(`?draft=${id}`), id);
  assert.equal(parseDraftId('?draft=../x'), '');
});

test('the apps Worker serves a draft sandboxed on the preview host only', async () => {
  const { call, db } = setup();
  const { project_id: id } = (await call('create_project', { title: 'A', studio: 'app', html: PAGE })).structuredContent;
  const env = { DB: db, ASSETS: { fetch: async () => new Response('nf', { status: 404 }) } };
  const response = await appsWorker.fetch(new Request(`https://preview.aicodezero.com/p/${id}`), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-security-policy'), PREVIEW_CSP);
  assert.ok(!PREVIEW_CSP.includes('allow-same-origin'));
  const html = await response.text();
  assert.ok(html.indexOf('defineProperty(window') < html.indexOf('<title>'));
  assert.ok(html.includes(`https://web.aicodezero.com/?draft=${id}`));
  assert.equal((await appsWorker.fetch(new Request('https://preview.aicodezero.com/'), env)).status, 404);
  assert.equal((await appsWorker.fetch(new Request(`https://preview.aicodezero.com/p/${'A'.repeat(22)}`), env)).status, 404);
  // Not on an app's own host.
  assert.equal((await appsWorker.fetch(new Request(`https://pinball-hero.apps.aicodezero.com/p/${id}`), env)).status, 404);
});

test('renderDraftPreview handles pages without head or body', () => {
  const page = renderDraftPreview('<!DOCTYPE html><p>hi</p>', { editor: 'https://e/?draft=x"y' });
  assert.ok(page.startsWith('<!DOCTYPE html><script>'));
  assert.ok(page.includes('href="https://e/?draft=x&quot;y"'));
});
