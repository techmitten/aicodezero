// Run: node --test testing/testCodebaseTools.js
// The AI's codebase tools (src/lib/codebase/tools.js), version packing for
// the blob store (versions.js) and the edit loop (codebase/llm.js) against a
// scripted model, with the real esbuild build check.
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import * as esbuild from 'esbuild-wasm';
import { createServer } from 'vite';
import { CODEBASE_TOOLS, executeCodebaseTool } from '../src/lib/codebase/tools.js';
import { packVersions, referencedTextHashes, unpackVersions } from '../src/lib/codebase/versions.js';
import { checkCodebaseBuild } from '../src/lib/codebase/preview.js';
import { formatCodebaseContext, findRoutesFile } from '../src/lib/codebase/prompts.js';
import { importCodebaseZip } from '../src/lib/codebase/import.js';
import { createCodebaseStarter } from '../src/lib/codebase/starter.js';
import { zipFixture } from './helpers/codebaseFixture.js';
import { handleChatProxy } from '../electron/server/chatProxy.js';

// codebase/llm.js imports ../llm.js, whose extensionless imports only Vite
// resolves (same approach as testCodeReviewPipeline.js).
let server;
let generateCodebaseEdit;
let saveBuildStepLimit;
let prepareEnvironmentFreeSite;
const savedFetch = globalThis.fetch;
// The step limit (Settings → AI) is read from localStorage.
const stored = new Map();
globalThis.localStorage ??= {
  getItem: (key) => (stored.has(key) ? stored.get(key) : null),
  setItem: (key, value) => stored.set(key, String(value)),
  removeItem: (key) => stored.delete(key),
  get length() { return stored.size; },
};
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  ({ generateCodebaseEdit } = await server.ssrLoadModule('/src/lib/codebase/llm.js'));
  ({ saveBuildStepLimit } = await server.ssrLoadModule('/src/lib/config.js'));
  const preparation = await server.ssrLoadModule('/src/lib/codebase/prepareEnvironment.js');
  // Browser execution is exercised in the UI regression; these Node tests
  // inject its result while using real bundling and model/proxy tool loops.
  prepareEnvironmentFreeSite = (imported, options) => preparation.prepareEnvironmentFreeSite(imported, {
    runtimeCheck: async () => ({ errors: [] }), ...options,
  });
});
after(async () => {
  globalThis.fetch = savedFetch;
  await server?.close();
  await esbuild.stop?.();
});

const call = (name, args) => ({ id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const state0 = () => ({
  files: { 'src/App.tsx': 'export default function App() {\n  return <h1>Hello</h1>\n}\n', 'package.json': '{}', 'package-lock.json': '{}', 'index.html': '<div></div>' },
  assets: { 'src/assets/logo.png': 'a'.repeat(64) },
});

test('read, list and search never change anything', () => {
  const state = state0();
  const list = executeCodebaseTool(state, call('list_files', { prefix: 'src/' }));
  assert.deepEqual(list.result.files, ['src/App.tsx (58 chars)', 'src/assets/logo.png (binary)']);
  const read = executeCodebaseTool(state, call('read_file', { path: 'src/App.tsx', start_line: null, end_line: null }));
  assert.ok(read.result.success && read.result.code.includes('Hello'));
  assert.equal(executeCodebaseTool(state, call('read_file', { path: 'src/assets/logo.png', start_line: null, end_line: null })).result.success, false);
  const search = executeCodebaseTool(state, call('search_files', { query: 'hello', prefix: null }));
  assert.deepEqual(search.result.matches, ['src/App.tsx:2: return <h1>Hello</h1>']);
  for (const r of [list, read, search]) assert.equal(r.applied, false);
});

test('edits, creates and deletes return a new state and leave the old one alone', () => {
  const state = state0();
  const edit = executeCodebaseTool(state, call('apply_surgical_edits', { file: 'src/App.tsx', edits: [{ search: 'Hello', replace: 'Hi there', occurrence: null, replace_all: null }] }));
  assert.ok(edit.applied);
  assert.ok(edit.state.files['src/App.tsx'].includes('Hi there'));
  assert.ok(state.files['src/App.tsx'].includes('Hello'), 'previous version untouched');
  const create = executeCodebaseTool(edit.state, call('create_file', { path: 'src/pages/Pricing.tsx', content: 'export default 1', overwrite: null }));
  assert.ok(create.applied && create.state.files['src/pages/Pricing.tsx']);
  assert.equal(executeCodebaseTool(create.state, call('create_file', { path: 'src/pages/Pricing.tsx', content: 'x', overwrite: null })).applied, false, 'no silent overwrite');
  assert.equal(executeCodebaseTool(create.state, call('create_file', { path: 'src/app.tsx', content: 'x', overwrite: null })).applied, false, 'case clash refused');
  const del = executeCodebaseTool(create.state, call('delete_file', { path: 'src/assets/logo.png' }));
  assert.ok(del.applied && !del.state.assets['src/assets/logo.png']);
});

test('tools refuse unsafe paths, lockfiles and required files', () => {
  const state = state0();
  for (const path of ['../evil.ts', '/etc/passwd', 'src/../../x', 'C:/x', 'con.ts', '.git/config', 'node_modules/x.js', 'src/.vscode/tasks.json']) {
    assert.equal(executeCodebaseTool(state, call('create_file', { path, content: 'x', overwrite: true })).applied, false, path);
  }
  assert.equal(executeCodebaseTool(state, call('apply_surgical_edits', { file: 'package-lock.json', edits: [{ search: '{', replace: '[', occurrence: null, replace_all: null }] })).applied, false);
  assert.equal(executeCodebaseTool(state, call('delete_file', { path: 'package.json' })).applied, false);
  assert.equal(executeCodebaseTool(state, call('delete_file', { path: 'index.html' })).applied, false);
  assert.equal(executeCodebaseTool(state, { id: 'x', function: { name: 'read_file', arguments: '{nope' } }).result.success, false);
});

test('versions pack to hash trees and unpack to shared strings', async () => {
  const a = { 'src/App.tsx': 'one', 'src/b.ts': 'same' };
  const b = { ...a, 'src/App.tsx': 'two' };
  const { versions, texts } = await packVersions([
    { id: 1, files: a, assets: { 'x.png': 'h' } },
    { id: 2, files: b },
    { id: 3, code: '<html></html>' },
  ]);
  assert.equal(texts.size, 3, 'unchanged files stored once');
  assert.ok(!('files' in versions[0]) && versions[0].tree['src/b.ts'] === versions[1].tree['src/b.ts']);
  assert.deepEqual(versions[0].assets, { 'x.png': 'h' });
  assert.equal(referencedTextHashes(versions).size, 3);
  const { versions: back, missing } = unpackVersions(versions, (h) => texts.get(h));
  assert.deepEqual(missing, []);
  assert.deepEqual(back[0].files, a);
  assert.deepEqual(back[1].files, b);
  assert.equal(back[2].code, '<html></html>');
  const { versions: partial, missing: gone } = unpackVersions(versions, (h) => (h === versions[0].tree['src/b.ts'] ? 'same' : undefined));
  assert.equal(gone.length, 2);
  assert.deepEqual(partial[0].files, { 'src/b.ts': 'same' });
});

test('starting context: tree, strictness, dependencies and the routes file', async () => {
  const { files, assets, meta } = await importCodebaseZip(zipFixture('vite-ts-tw4'));
  assert.equal(findRoutesFile(files, meta.entry), null, 'routes live in the entry file here');
  const context = formatCodebaseContext(files, assets, meta);
  assert.ok(context.includes('src/assets/photo.png (binary)'));
  assert.ok(context.includes('noUnusedLocals'));
  assert.ok(context.includes('"react-router"'));
  assert.ok(context.includes('### src/main.tsx'));
  assert.ok(!context.includes('"lockfileVersion"'), 'lockfile contents are never sent');
});

// A fake /api/chat: tool-calling turns are scripted; plain replies stream text.
function mockModel(turns) {
  const requests = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    const sse = (deltas) => new Response(new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        for (const delta of deltas) controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`));
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      },
    }), { status: 200 });
    if (!body.tools) {
      if (body.stream) return sse([{ content: 'On it.' }]);
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Changed the headline.' } }] }), { status: 200 });
    }
    const turn = turns.shift();
    if (!turn) return body.stream ? sse([{ content: 'Done.' }]) : new Response(JSON.stringify({ choices: [{ message: { content: 'Done.' } }] }), { status: 200 });
    if (typeof turn === 'string') return body.stream ? sse([{ content: turn }]) : new Response(JSON.stringify({ choices: [{ message: { content: turn } }] }), { status: 200 });
    if (turn.deltas) return sse(turn.deltas);
    if (!body.stream) return new Response(JSON.stringify({ choices: [{ message: { content: '', tool_calls: turn } }] }), { status: 200 });
    return sse(turn.map((tc, index) => ({ tool_calls: [{ index, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: tc.function.arguments } }] })));
  };
  return requests;
}

test('AI environment removal repairs remaining settings and preserves the original for undo', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const requests = mockModel([
    [call('apply_surgical_edits', { file: 'src/pages/Home.tsx', edits: [{ search: 'import.meta.env.VITE_CONTACT_EMAIL', replace: '"hello@demo.test"' }] })],
    [call('apply_surgical_edits', { file: 'index.html', edits: [{ search: '%VITE_SITE_NAME%', replace: 'Demo bakery' }] })],
    'Your standalone site is ready.',
  ]);
  const prepared = await prepareEnvironmentFreeSite(imported, {
    buildCheck: (files, assets) => checkCodebaseBuild(esbuild, { files, assets, meta: imported.meta, baseline: imported.files }),
  });
  assert.equal(prepared.meta.environmentResolution, 'ai');
  assert.ok(prepared.files['src/pages/Home.tsx'].includes('hello@demo.test'));
  assert.equal(prepared.originalFiles, imported.files);
  assert.equal(prepared.originalAssets, imported.assets);
  assert.ok(imported.files['src/pages/Home.tsx'].includes('import.meta.env.VITE_CONTACT_EMAIL'));
  assert.ok(requests.some((r) => r.messages.some((m) => m.content?.includes?.('still requires custom environment settings'))), 'removal check feeds missed HTML references back for repair');
});

test('AI preparation rejects unresolved environment dependencies and cancelled work without replacing the upload', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const unchanged = JSON.stringify(imported.files);
  await assert.rejects(prepareEnvironmentFreeSite(imported, {
    generateEdit: async () => ({ files: imported.files, assets: imported.assets }),
    buildCheck: async () => ({ errors: [] }),
  }), /could not make the site run/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(prepareEnvironmentFreeSite(imported, {
    signal: controller.signal,
    generateEdit: async () => ({ files: imported.files, assets: imported.assets }),
    buildCheck: async () => ({ errors: [] }),
  }), { name: 'AbortError' });
  assert.equal(JSON.stringify(imported.files), unchanged);
});

test('environment preparation breaks a repeated reviewing loop and supplies the affected source up front', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const review = [call('read_file', { path: 'src/pages/Home.tsx', start_line: null, end_line: null })];
  const requests = mockModel([
    review, review, review,
    [call('apply_file_changes', { changes: [
      { action: 'edit', path: 'src/pages/Home.tsx', content: null, edits: [{ search: 'import.meta.env.VITE_CONTACT_EMAIL', replace: '"hello@demo.test"' }] },
      { action: 'edit', path: 'index.html', content: null, edits: [{ search: '%VITE_SITE_NAME%', replace: 'Demo bakery' }] },
    ] })],
    'Your standalone site is ready.',
  ]);
  const statuses = [];
  const prepared = await prepareEnvironmentFreeSite(imported, {
    onChunk: (text, kind) => { if (kind === 'status') statuses.push(text); },
    buildCheck: (files, assets) => checkCodebaseBuild(esbuild, { files, assets, meta: imported.meta, baseline: imported.files }),
  });
  assert.ok(prepared.files['src/pages/Home.tsx'].includes('hello@demo.test'));
  const toolRequests = requests.filter((request) => request.tools);
  assert.equal(toolRequests[3].tool_choice, 'required');
  assert.ok(toolRequests[3].tools.every((tool) => !['read_file', 'list_files', 'search_files'].includes(tool.function.name)));
  assert.ok(toolRequests[4].tools.some((tool) => tool.function.name === 'read_file'), 'normal tools return after editing');
  const firstPrompt = toolRequests[0].messages.at(-1).content;
  assert.ok(firstPrompt.includes('### src/pages/Home.tsx'));
  assert.ok(firstPrompt.includes(imported.files['src/pages/Home.tsx']));
  assert.ok(statuses.some((status) => status.startsWith('Preparing changes')));
});

test('reasoning-enabled environment import passes DeepSeek tool constraints and echoes streamed thinking across every turn', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const toolDelta = (toolCall) => ({ tool_calls: [{ index: 0, ...toolCall }] });
  const review = call('read_file', { path: 'src/pages/Home.tsx', start_line: null, end_line: null });
  const edits = call('apply_file_changes', { changes: [
    { action: 'edit', path: 'src/pages/Home.tsx', content: null, edits: [{ search: 'import.meta.env.VITE_CONTACT_EMAIL', replace: '"hello@demo.test"' }] },
    { action: 'edit', path: 'index.html', content: null, edits: [{ search: '%VITE_SITE_NAME%', replace: 'Demo bakery' }] },
  ] });
  const requests = mockModel([
    { deltas: [{ reasoning_content: 'test-' }, { reasoning_content: 'thinking' }, toolDelta(review)] },
    { deltas: [{ reasoning_content: '' }, toolDelta(review)] },
    { deltas: [{ reasoning_content: 'test-edit-plan' }, toolDelta(review)] },
    { deltas: [{ reasoning_content: 'test-apply' }, toolDelta(edits)] },
    { deltas: [{ reasoning_content: 'test-finish' }, { content: 'Your standalone site is ready.' }] },
  ]);
  const modelFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url === '/api/chat') {
      const sent = { ...JSON.parse(options.body), user_provider: { id: 'deepseek', model: 'deepseek-v4-pro', apiKey: 'test-key' } };
      return handleChatProxy(new Request('http://localhost/api/chat', { ...options, body: JSON.stringify(sent) }), {});
    }
    const body = JSON.parse(options.body);
    if (body.tools) {
      assert.deepEqual(body.thinking, { type: 'enabled' });
      assert.equal(body.reasoning_effort, 'high');
      assert.equal(body.tool_choice, 'auto', 'DeepSeek thinking rejects forced choices');
      const assistants = body.messages.filter((message) => message.role === 'assistant');
      assert.ok(assistants.every((message) => Object.hasOwn(message, 'reasoning_content')));
      if (assistants.length >= 1) assert.equal(assistants[0].reasoning_content, 'test-thinking');
      if (assistants.length >= 2) assert.equal(assistants[1].reasoning_content, '', 'empty provider reasoning is echoed too');
    }
    return modelFetch(url, options);
  };
  const chunks = [];
  const prepared = await prepareEnvironmentFreeSite(imported, {
    reasoningEffort: 'high', onChunk: (text, kind) => chunks.push(kind),
    buildCheck: (files, assets) => checkCodebaseBuild(esbuild, { files, assets, meta: imported.meta, baseline: imported.files }),
  });
  assert.equal(prepared.meta.environmentResolution, 'ai');
  const toolRequests = requests.filter((request) => request.tools);
  assert.equal(toolRequests.length, 5);
  assert.ok(toolRequests[3].tools.every((tool) => !['read_file', 'list_files', 'search_files'].includes(tool.function.name)), 'review-loop guard still works with auto choice');
  assert.ok(chunks.includes('thinking_start') && chunks.includes('thinking_end'));
  assert.ok(imported.files['index.html'].includes('%VITE_SITE_NAME%'));
});

test('a forced edit failure can reread source and retry without losing the original', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const review = [call('read_file', { path: 'index.html', start_line: null, end_line: null })];
  const requests = mockModel([
    review, review, review,
    [call('apply_surgical_edits', { file: 'index.html', edits: [{ search: 'incorrect anchor', replace: 'Demo bakery' }] })],
    review,
    [call('apply_file_changes', { changes: [
      { action: 'edit', path: 'src/pages/Home.tsx', content: null, edits: [{ search: 'import.meta.env.VITE_CONTACT_EMAIL', replace: '"hello@demo.test"' }] },
      { action: 'edit', path: 'index.html', content: null, edits: [{ search: '%VITE_SITE_NAME%', replace: 'Demo bakery' }] },
    ] })],
    'Your standalone site is ready.',
  ]);
  const prepared = await prepareEnvironmentFreeSite(imported, {
    buildCheck: (files, assets) => checkCodebaseBuild(esbuild, { files, assets, meta: imported.meta, baseline: imported.files }),
  });
  assert.ok(requests.filter((request) => request.tools)[4].tools.some((tool) => tool.function.name === 'read_file'));
  assert.ok(prepared.files['index.html'].includes('<title>Demo bakery</title>'));
  assert.ok(imported.files['index.html'].includes('%VITE_SITE_NAME%'));
});

test('a provider that ignores the edit requirement cannot keep reviewing for twenty turns', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const requests = mockModel(Array.from({ length: 20 }, () => [call('read_file', { path: 'index.html' })]));
  await assert.rejects(prepareEnvironmentFreeSite(imported, { buildCheck: async () => ({ errors: [] }) }), /kept reviewing.*uploaded files are unchanged/);
  assert.equal(requests.filter((request) => request.tools).length, 6);
  assert.ok(requests.some((request) => request.messages.some((message) => message.role === 'tool' && message.content.includes('temporarily unavailable'))));
  assert.ok(imported.files['index.html'].includes('%VITE_SITE_NAME%'));
});

test('unused environment templates/private files do not require an artificial AI edit', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw4', { extra: { '.env.example': 'VITE_UNUSED=example', '.env': 'SECRET=never-read' } }));
  let checked = false;
  const prepared = await prepareEnvironmentFreeSite(imported, {
    generateEdit: async () => { throw new Error('AI should not be called for an independent site'); },
    buildCheck: async (files, assets) => {
      checked = true;
      return checkCodebaseBuild(esbuild, { files, assets, meta: imported.meta });
    },
  });
  assert.ok(checked);
  assert.equal(prepared.files, imported.files);
  assert.equal(prepared.meta.environmentResolution, 'verified');
});

test('passing the build is insufficient: startup errors are repaired before accepting the import', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const requests = mockModel([
    [call('apply_file_changes', { changes: [
      { action: 'edit', path: 'src/pages/Home.tsx', content: null, edits: [{ search: 'import.meta.env.VITE_CONTACT_EMAIL', replace: '"hello@demo.test"' }] },
      { action: 'edit', path: 'index.html', content: null, edits: [{ search: '%VITE_SITE_NAME%', replace: 'Demo bakery' }] },
    ] })],
    [call('create_file', { path: 'src/data/blogPosts.json', content: '[]', overwrite: false })],
    'Your standalone site is ready.',
  ]);
  let checks = 0;
  const prepared = await prepareEnvironmentFreeSite(imported, {
    runtimeCheck: async ({ files }) => {
      checks++;
      return { errors: files['src/data/blogPosts.json'] ? [] : [{ message: 'Preview startup error: Blog content is unavailable. Run the build to generate the static blog data.' }] };
    },
    buildCheck: async () => ({ errors: [] }),
  });
  assert.equal(checks, 2, 'each edited tree is executed once');
  assert.equal(prepared.files['src/data/blogPosts.json'], '[]');
  assert.ok(!('src/data/blogPosts.json' in imported.files));
  assert.ok(requests.some((request) => request.messages.some((message) => message.role === 'user' && message.content?.includes('Blog content is unavailable'))));
});

test('unrepaired startup errors and a preview that cannot load never report successful preparation', async () => {
  const imported = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const edited = { ...imported.files, 'index.html': '<title>Demo bakery</title>', 'src/pages/Home.tsx': 'export default function Home() { return null; }' };
  await assert.rejects(prepareEnvironmentFreeSite(imported, {
    generateEdit: async () => ({ files: edited, assets: imported.assets }),
    buildCheck: async () => ({ errors: [] }),
    runtimeCheck: async () => ({ errors: [{ message: 'Blog content is unavailable' }] }),
  }), /could not make the site run/);
  mockModel([[call('apply_file_changes', { changes: [
    { action: 'edit', path: 'src/pages/Home.tsx', content: null, edits: [{ search: 'import.meta.env.VITE_CONTACT_EMAIL', replace: '"demo@test"' }] },
    { action: 'edit', path: 'index.html', content: null, edits: [{ search: '%VITE_SITE_NAME%', replace: 'Demo bakery' }] },
  ] })]]);
  await assert.rejects(prepareEnvironmentFreeSite(imported, {
    buildCheck: async () => ({ errors: [] }),
    runtimeCheck: async () => ({ errors: [{ code: 'preview-unavailable', message: 'Preview could not load' }] }),
  }), /Preview could not load/);
});

test('edit loop: search, edit, build error fed back, repaired, finished', async () => {
  const { files, assets, meta } = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const requests = mockModel([
    [call('search_files', { query: 'Fresh bread', prefix: null })],
    // Breaks the build: the import does not exist.
    [call('apply_surgical_edits', { file: 'src/pages/Home.tsx', edits: [
      { search: 'Fresh bread every morning', replace: 'Warm bread, baked daily', occurrence: null, replace_all: null },
      { search: 'import hero from "@/assets/hero.png"', replace: 'import hero from "@/assets/hero.png"\nimport Banner from "@/components/Banner"', occurrence: null, replace_all: null },
    ] })],
    [call('apply_surgical_edits', { file: 'src/pages/Home.tsx', edits: [
      { search: '\nimport Banner from "@/components/Banner"', replace: '', occurrence: null, replace_all: null },
    ] })],
    'I updated the headline on the home page.',
  ]);
  const statuses = [];
  const result = await generateCodebaseEdit({
    prompt: 'Change the headline to "Warm bread, baked daily"',
    files, assets, meta,
    onChunk: (chunk, kind) => { if (kind === 'status') statuses.push(chunk); },
    buildCheck: (f, a) => checkCodebaseBuild(esbuild, { files: f, assets: a, meta, baseline: files }),
  });
  assert.equal(result.editMode, 'surgical');
  assert.ok(result.files['src/pages/Home.tsx'].includes('Warm bread, baked daily'));
  assert.ok(!result.files['src/pages/Home.tsx'].includes('Banner'));
  assert.deepEqual(result.buildErrors, []);
  assert.equal(files['src/pages/Home.tsx'].includes('Fresh bread'), true, 'input files untouched');
  const repairPrompt = requests.flatMap((r) => r.messages || []).find((m) => m.role === 'user' && /no longer builds/.test(m.content));
  assert.match(repairPrompt.content, /src\/pages\/Home\.tsx:\d+: Could not find "@\/components\/Banner"/);
  assert.ok(statuses.some((s) => /Checking that the project still builds/.test(s)));
  assert.match(result.reply, /On it\.[\s\S]*I updated the headline/);
  const firstToolRequest = requests.find((r) => r.tools);
  assert.ok(firstToolRequest.messages[0].content.includes('React + Vite + TypeScript'));
  assert.ok(firstToolRequest.tools.some((t) => t.function.name === 'search_files'));
});

test('ask mode only reads', async () => {
  const { files, assets, meta } = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const requests = mockModel([
    [call('create_file', { path: 'src/x.ts', content: 'x', overwrite: null })],
    'Your contact email is hello@acme.test.',
  ]);
  const result = await generateCodebaseEdit({ prompt: 'What email is on the site?', files, assets, meta, isAsk: true });
  assert.equal(result.editMode, 'ask');
  assert.equal(result.files, files, 'nothing changed');
  assert.match(result.reply, /hello@acme\.test/);
  assert.ok(requests.find((r) => r.tools).tools.every((t) => ['list_files', 'read_file', 'search_files'].includes(t.function.name)));
});

test('import check: missing files, undeclared packages and unused imports in changed files', async () => {
  const { checkImports } = await import('../src/lib/codebase/importCheck.js');
  const files = {
    'src/a.tsx': [
      'import { useState, type ReactNode } from "react"',
      'import Missing from "./Missing"',
      'import confetti from "canvas-confetti"',
      'import * as Icons from "lucide-react"',
      'import Thing, { Other as Renamed } from "./thing"',
      '// import Ghost from "./ghost"',
      'export function A({ children }: { children: ReactNode }) {',
      '  const [n] = useState(0)',
      '  return <Icons.Star>{n}{children}<Renamed /></Icons.Star>',
      '}',
    ].join('\n'),
    'src/thing.ts': 'export default 1; export const Other = 2',
  };
  const errors = checkImports(files, {}, { paths: ['src/a.tsx'], declared: { react: '', 'lucide-react': '' }, noUnusedLocals: true });
  const texts = errors.map((e) => `${e.line}: ${e.text}`);
  assert.equal(errors.length, 4, texts.join('\n'));
  assert.ok(texts.some((t) => t.startsWith('3: "confetti" is imported but never used')));
  assert.ok(texts.some((t) => t.startsWith('2: Could not find "./Missing"')));
  assert.ok(texts.some((t) => t.startsWith('3: "canvas-confetti" is imported but not listed')));
  assert.ok(texts.some((t) => t.startsWith('5: "Thing" is imported but never used')));
  assert.deepEqual(checkImports(files, {}, { paths: ['src/thing.ts'], declared: {}, noUnusedLocals: true }), []);
});

const block = (search, replace, extra = {}) => ({ search, replace, occurrence: null, replace_all: null, ...extra });
const change = (action, path, value) => ({ action, path, edits: action === 'edit' ? value : null, content: action === 'create' ? value : null });
const batch = (changes) => call('apply_file_changes', { changes });
const editCall = (file, search, replace) => call('apply_surgical_edits', { file, edits: [block(search, replace)] });

test('multi-file batches stage edits, creates and asset deletes atomically', () => {
  const original = state0();
  const result = executeCodebaseTool(original, batch([
    change('edit', 'src/App.tsx', [block('Hello', 'Hi')]),
    change('create', 'src/Banner.tsx', 'export default () => <aside>Hi</aside>'),
    change('delete', 'src/assets/logo.png'),
  ]));
  assert.equal(result.applied, true);
  assert.equal(result.state.files['src/App.tsx'].includes('Hi'), true);
  assert.ok(result.state.files['src/Banner.tsx']);
  assert.equal(result.state.assets['src/assets/logo.png'], undefined);
  assert.deepEqual(original, state0());
  assert.deepEqual(result.result.files.sort(), ['src/App.tsx', 'src/Banner.tsx', 'src/assets/logo.png']);

  const failed = executeCodebaseTool(original, batch([
    change('edit', 'src/App.tsx', [block('Hello', 'Hi')]),
    change('create', 'src/Banner.tsx', 'export default 1'),
    change('edit', 'src/App.tsx', [block('missing', 'Bye')]),
  ]));
  assert.equal(failed.state, original);
  assert.equal(failed.applied, false);
  assert.equal(failed.result.rolledBack, true);
  assert.equal(failed.result.failedChange, 3);
  assert.equal(failed.result.failedEdit, 1);
  assert.match(failed.result.instruction, /complete batch/);
});

test('batches retain file protections and validate the final project limits', () => {
  const original = state0();
  for (const bad of [change('edit', 'package-lock.json', [block('{}', '[]')]), change('delete', 'index.html'), change('create', '../bad.ts', 'x'), change('create', 'src/app.tsx', 'x'), change('create', 'src/assets/logo.png', 'x'), change('create', 'src/App.tsx', 'x')]) {
    const result = executeCodebaseTool(original, batch([change('edit', 'src/App.tsx', [block('Hello', 'Hi')]), bad]));
    assert.equal(result.state, original);
    assert.equal(result.applied, false);
    assert.equal(result.result.failedChange, 2);
  }
  const oversized = executeCodebaseTool(original, batch([change('create', 'src/huge.ts', 'x'.repeat(1024 * 1024 + 1))]));
  assert.equal(oversized.state, original);
  assert.equal(oversized.result.rolledBack, true);
  const full = { files: Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`src/file${i}.ts`, 'x'])), assets: {} };
  const replaced = executeCodebaseTool(full, batch([change('create', 'src/new.ts', 'y'), change('delete', 'src/file0.ts')]));
  assert.equal(replaced.applied, true, 'intermediate file count may exceed the limit');
  assert.equal(Object.keys(replaced.state.files).length, 1000);
});

test('failed block diagnostics survive tool execution and the file stays untouched', () => {
  const original = state0();
  const result = executeCodebaseTool(original, call('apply_surgical_edits', { file: 'src/App.tsx', edits: [block('Hello', 'Hi'), block('App', 'Thing', { occurrence: 2 })] }));
  assert.equal(result.state, original);
  assert.equal(result.result.failedEdit, 2);
  assert.equal(result.result.matchCount, 1);
  assert.deepEqual(result.result.matchLines, [1]);
  assert.match(result.result.context, /Hello/);
  assert.match(result.result.instruction, /None.*applied/);
});

test('no-op mutations return the original state; malformed arguments do not throw', () => {
  const original = state0();
  for (const tool of [editCall('src/App.tsx', 'Hello', 'Hello'), call('create_file', { path: 'src/App.tsx', content: original.files['src/App.tsx'], overwrite: true }), batch([change('edit', 'src/App.tsx', [block('Hello', 'Hi'), block('Hi', 'Hello')])])]) {
    const result = executeCodebaseTool(original, tool);
    assert.equal(result.state, original);
    assert.equal(result.applied, false);
    assert.equal(result.result.changed, false);
  }
  for (const argumentsText of ['null', '[]', '42']) {
    assert.equal(executeCodebaseTool(original, { function: { name: 'read_file', arguments: argumentsText } }).result.success, false);
  }
  for (const changes of [[], [null], [{ action: 'bogus', path: 'src/App.tsx' }]]) {
    assert.equal(executeCodebaseTool(original, batch(changes)).result.success, false);
  }
});

test('file reads show remaining lines and enforce the advertised 400-line cap', () => {
  const state = { files: { 'src/long.ts': Array.from({ length: 450 }, (_, i) => `line${i + 1}`).join('\n') }, assets: {} };
  const read = executeCodebaseTool(state, call('read_file', { path: 'src/long.ts', start_line: 1, end_line: 450 })).result;
  assert.equal(read.totalLines, 450);
  assert.equal(read.endLine, 400);
  assert.equal(read.code.split('\n').length, 400);
  assert.equal(read.truncated, true);
  assert.equal(executeCodebaseTool(state, call('read_file', { path: 'src/long.ts', start_line: 500 })).result.success, false);
});

test('tool schemas remain strict, including nested multi-file changes', () => {
  function check(schema) {
    if (schema.properties) {
      assert.equal(schema.additionalProperties, false);
      assert.deepEqual(Object.keys(schema.properties).sort(), [...schema.required].sort());
      Object.values(schema.properties).forEach(check);
    }
    if (schema.items) check(schema.items);
  }
  CODEBASE_TOOLS.forEach((tool) => check(tool.function.parameters));
});

test('edit loop retries an atomic batch and checks the complete multi-file change once', async () => {
  const { files, assets, meta } = await importCodebaseZip(zipFixture('vite-ts-tw3'));
  const edits = [
    block('import hero from "@/assets/hero.png"', 'import hero from "@/assets/hero.png"\nimport Banner from "@/components/Banner"'),
    block('<main className="p-8">', '<main className="p-8">\n      <Banner />'),
  ];
  const changes = [change('edit', 'src/pages/Home.tsx', edits), change('create', 'src/components/Banner.tsx', 'export default function Banner() { return <aside>Welcome</aside> }')];
  const requests = mockModel([
    [batch([changes[0], change('edit', 'src/components/Banner.tsx', [block('missing', 'x')])])],
    'Done already.',
    [call('read_file', { path: 'src/pages/Home.tsx', start_line: null, end_line: null })],
    [batch(changes)],
    'Added a welcome banner.',
  ]);
  let checks = 0;
  const result = await generateCodebaseEdit({ prompt: 'Add a welcome banner', files, assets, meta, buildCheck: async (f, a) => {
    checks++;
    assert.ok(f['src/components/Banner.tsx'], 'checks see all files in the batch');
    return checkCodebaseBuild(esbuild, { files: f, assets: a, meta, baseline: files });
  } });
  assert.equal(checks, 1);
  assert.match(result.files['src/pages/Home.tsx'], /<Banner \/>/);
  assert.ok(result.files['src/components/Banner.tsx']);
  assert.ok(!files['src/pages/Home.tsx'].includes('Banner'));
  assert.ok(!result.reply.includes('Done already.'));
  const feedback = requests.flatMap((request) => request.messages || []).filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content));
  assert.ok(feedback.some((r) => r.failedChange === 2 && r.rolledBack));
  assert.ok(requests.some((request) => request.messages.some((m) => m.role === 'user' && /changes failed/.test(m.content))));
});

test('edit loop preserves the previous version when a requested edit remains failed', async () => {
  const { files, assets } = state0();
  const before = { ...files };
  mockModel([[editCall('src/App.tsx', 'Hello', 'Hi'), editCall('index.html', 'missing', 'x')], 'Done.']);
  await assert.rejects(generateCodebaseEdit({ prompt: 'Update two files', files, assets, isAutoFix: true, buildCheck: async () => ({ errors: [] }) }), /requested edits.*previous version has been kept/);
  assert.deepEqual(files, before);
});

test('edit loop rejects unrepaired build errors without emitting a success reply', async () => {
  const { files, assets } = state0();
  const before = { ...files };
  mockModel([[editCall('src/App.tsx', 'Hello', 'Hi')], 'All done.']);
  const chunks = [];
  let checks = 0;
  await assert.rejects(generateCodebaseEdit({ prompt: 'Change the greeting', files, assets, isAutoFix: true, onChunk: (chunk, kind) => chunks.push({ chunk, kind }), buildCheck: async () => {
    checks++;
    return { errors: [{ message: 'src/App.tsx:2: build is broken' }] };
  } }), /previous version has been kept[\s\S]*build is broken/);
  assert.equal(checks, 1, 'the same tree is not rebuilt for confirmation turns');
  assert.ok(!chunks.some((chunk) => chunk.kind === 'reply'));
  assert.deepEqual(files, before);
});

test('no-op and fully reverted changes do not create a successful edit result', async () => {
  const { files, assets } = state0();
  let checks = 0;
  mockModel([[editCall('src/App.tsx', 'Hello', 'Hello')], 'Done.']);
  await assert.rejects(generateCodebaseEdit({ prompt: 'Change the greeting', files, assets, isAutoFix: true, buildCheck: async () => { checks++; return { errors: [] }; } }), /did not make any change/);
  assert.equal(checks, 0);
  mockModel([[editCall('src/App.tsx', 'Hello', 'Hi')], [editCall('src/App.tsx', 'Hi', 'Hello')], 'Done.']);
  await assert.rejects(generateCodebaseEdit({ prompt: 'Change the greeting', files, assets, isAutoFix: true, buildCheck: async () => ({ errors: [] }) }), /did not make any change/);
});

test('ask mode refuses multi-file mutations as well as single-file mutations', async () => {
  const { files, assets } = state0();
  const requests = mockModel([[batch([change('delete', 'src/App.tsx')])], 'The greeting says Hello.']);
  const result = await generateCodebaseEdit({ prompt: 'What is the greeting?', files, assets, isAsk: true });
  assert.equal(result.files, files);
  assert.match(result.reply, /Hello/);
  assert.ok(requests.some((r) => r.messages.some((m) => m.role === 'tool' && /Read-only/.test(m.content))));
});


test('turn exhaustion preserves the previous version even when the partial edits build', async () => {
  const { files, assets } = state0();
  const before = { ...files };
  const read = call('read_file', { path: 'src/App.tsx', start_line: null, end_line: null });
  // Steps are unlimited by default; this runs with a limit of 20 set in Settings.
  saveBuildStepLimit(20);
  try {
    mockModel([[editCall('src/App.tsx', 'Hello', 'Hi')], ...Array.from({ length: 19 }, () => [read])]);
    await assert.rejects(generateCodebaseEdit({ prompt: 'Update the site', files, assets, isAutoFix: true, buildCheck: async () => ({ errors: [] }) }), /stopped after 20 steps.*previous version has been kept/);
    assert.deepEqual(files, before);
  } finally {
    saveBuildStepLimit(null);
  }
});

test('a no-op retry does not hide a failed edit on an already changed file', async () => {
  const { files, assets } = state0();
  mockModel([
    [editCall('src/App.tsx', 'Hello', 'Hi')],
    [editCall('src/App.tsx', 'missing', 'replacement')],
    [editCall('src/App.tsx', 'Hi', 'Hi')],
    'Done.',
  ]);
  await assert.rejects(generateCodebaseEdit({ prompt: 'Update the greeting and title', files, assets, isAutoFix: true, buildCheck: async () => ({ errors: [] }) }), /requested edits.*previous version has been kept/);
  assert.match(files['src/App.tsx'], /Hello/);
});

test('cancellation during a build check propagates without returning edited files', async () => {
  const { files, assets } = state0();
  const controller = new AbortController();
  mockModel([[editCall('src/App.tsx', 'Hello', 'Hi')]]);
  await assert.rejects(generateCodebaseEdit({ prompt: 'Update the greeting', files, assets, isAutoFix: true, signal: controller.signal, buildCheck: async () => {
    controller.abort();
    return { errors: [] };
  } }), { name: 'AbortError' });
  assert.match(files['src/App.tsx'], /Hello/);
});

test('firstBuild asks clarifying questions when enabled and skips them on later edits', async () => {
  const starter = createCodebaseStarter('Workout Tracker');
  const clarifyCall = call('ask_clarifying_questions', {
    questions: [
      { question: 'What kind of workouts?', options: ['Strength & cardio (recommended)', 'Running only'] },
    ],
  });
  const requests = mockModel([[clarifyCall]]);
  const chunks = [];
  const result = await generateCodebaseEdit({
    prompt: 'Build a workout tracker',
    files: starter.files,
    assets: {},
    meta: starter.meta,
    firstBuild: true,
    askClarifyingQuestions: true,
    onChunk: (chunk, kind) => chunks.push({ chunk, kind }),
    buildCheck: async () => { throw new Error('buildCheck should not run during clarify'); },
  });
  assert.equal(result.editMode, 'clarify');
  assert.equal(result.clarifyingQuestions?.length, 1);
  assert.equal(result.clarifyingQuestions[0].question, 'What kind of workouts?');
  assert.equal(result.files, starter.files);
  assert.equal(chunks[0]?.kind, 'status');
  assert.match(chunks[0]?.chunk, /Analyzing requirements/);
  assert.ok(requests.some((r) => r.tools?.[0]?.function?.name === 'ask_clarifying_questions'));

  // Follow-up edits (firstBuild: false) never ask clarifying questions even if the flag is true.
  const { files, assets } = state0();
  const editRequests = mockModel([[editCall('src/App.tsx', 'Hello', 'Hi')], 'Updated.']);
  const edited = await generateCodebaseEdit({
    prompt: 'Change Hello to Hi',
    files,
    assets,
    firstBuild: false,
    askClarifyingQuestions: true,
    buildCheck: async () => ({ errors: [] }),
  });
  assert.equal(edited.editMode, 'surgical');
  assert.ok(!editRequests.some((r) => r.tools?.[0]?.function?.name === 'ask_clarifying_questions'));
});

test('codebase build reports immediate status, live file paths, and streamed code chunks to the preview', async () => {
  const starter = createCodebaseStarter('Workout Tracker');
  const batchArgs = JSON.stringify({
    changes: [
      { action: 'create', path: 'src/components/Counter.jsx', content: 'export default function Counter() {\n  return <button>Count</button>;\n}\n' },
      { action: 'edit', path: 'src/App.jsx', edits: [{ search: '<h1>My App</h1>', replace: '<h1>Workout Log</h1>' }] },
    ],
  });
  // Stream the batch tool call across multiple chunks (name first, then arguments)
  // to verify status, live_page, and edit_stream arrive while the model is still streaming.
  const mid = Math.floor(batchArgs.length / 2);
  mockModel([
    {
      deltas: [
        { tool_calls: [{ index: 0, id: 'call_batch', type: 'function', function: { name: 'apply_file_changes', arguments: '' } }] },
        { tool_calls: [{ index: 0, function: { arguments: batchArgs.slice(0, mid) } }] },
        { tool_calls: [{ index: 0, function: { arguments: batchArgs.slice(mid) } }] },
      ],
    },
    'Built your workout tracker.',
  ]);
  const chunks = [];
  const result = await generateCodebaseEdit({
    prompt: 'Build a workout tracker',
    files: starter.files,
    assets: {},
    meta: starter.meta,
    firstBuild: true,
    askClarifyingQuestions: false,
    studioNote: 'Using App Studio.',
    onChunk: (chunk, kind) => chunks.push({ chunk, kind }),
    buildCheck: async () => ({ errors: [] }),
  });
  assert.equal(result.editMode, 'full-generation');
  assert.ok(result.reply.includes('Using App Studio.'));
  const statuses = chunks.filter((c) => c.kind === 'status').map((c) => c.chunk);
  assert.equal(statuses[0], 'Planning your app…', 'reports status immediately before any model turn');
  assert.ok(statuses.includes('Writing your app…'), 'reports tool_start immediately when apply_file_changes begins');
  const livePages = chunks.filter((c) => c.kind === 'live_page').map((c) => JSON.parse(c.chunk).page);
  assert.deepEqual(livePages, ['src/components/Counter.jsx', 'src/App.jsx']);
  assert.ok(chunks.some((c) => c.kind === 'edit_stream' && c.chunk.includes('Counter')), 'streams code chunks for live preview');
});
