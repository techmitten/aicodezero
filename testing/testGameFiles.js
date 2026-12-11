// Run: node --test testing/testGameFiles.js
// Games are index.html plus the stylesheet and scripts it loads: parsing the
// streamed first build, joining the files for the preview, the file tools and
// the syntax check.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assembleDocument, assembleDocumentWithMap, assemblePages, checkFilesLimits, fileNames, findMissingAssets,
  formatFilesForPrompt, localAssetPath, mapPages, MAX_FILES, pageNames, scriptKind,
  sniffStreamedPage, sourceLineOf, validateFileName,
} from '../src/lib/pages.js';
import { executeFilesTool, checkSyntaxFiles, checkStudioBuildFiles, buildMissingAssetsInstruction } from '../src/lib/pageTools.js';
import { getRefinementTools, buildHtmlSystemPrompt } from '../src/lib/prompts.js';

const doc = (body, head = '') => `<!DOCTYPE html>\n<html>\n<head>${head}</head>\n<body>\n${body}\n</body>\n</html>`;
const call = (name, args) => ({ function: { name, arguments: JSON.stringify(args) } });

const game = {
  'index.html': doc('<canvas id="c"></canvas>\n<script src="config.js"></script>\n<script src="main.js"></script>', '<link rel="stylesheet" href="style.css">'),
  'style.css': 'body { margin: 0; }',
  'config.js': 'window.Game = window.Game || {};\nGame.config = { speed: 2 };',
  'main.js': 'window.Game = window.Game || {};\nconsole.log("</script>");',
};

test('file names', () => {
  for (const ok of ['index.html', 'main.js', 'style.css', 'hud-2.js']) assert.ok(validateFileName(ok), ok);
  for (const bad of ['js/main.js', '../x.js', 'Main.js', 'x.ts', 'x.json', '.js', '']) assert.ok(!validateFileName(bad), bad);
  assert.deepEqual(pageNames(game), ['index.html']);
  assert.deepEqual(fileNames(game), ['index.html', 'style.css', 'config.js', 'main.js']);
  assert.equal(localAssetPath('./main.js?v=2#x'), 'main.js');
  assert.equal(localAssetPath('/style.css'), 'style.css');
  for (const ext of ['https://cdn.x/p.js', '//cdn.x/p.js', 'data:text/javascript,1']) assert.equal(localAssetPath(ext), null);
});

test('mapPages leaves scripts and stylesheets alone', () => {
  const out = mapPages(game, (html) => html.toUpperCase());
  assert.equal(out['main.js'], game['main.js']);
  assert.equal(out['style.css'], game['style.css']);
  assert.ok(out['index.html'].includes('<!DOCTYPE HTML>'));
});

test('limits count pages and files separately', () => {
  const many = { 'index.html': doc('') };
  for (let i = 0; i < MAX_FILES - 1; i++) many[`f${i}.js`] = '1';
  assert.equal(checkFilesLimits(many), null);
  many['one-more.js'] = '1';
  assert.match(checkFilesLimits(many), /at most/);
});

test('assembleDocument writes local files into the page', () => {
  const html = assembleDocument(game);
  assert.ok(html.includes('<style>body { margin: 0; }'));
  assert.ok(!/<link[^>]*style\.css/.test(html));
  assert.ok(!/src="(config|main)\.js"/.test(html));
  assert.ok(html.includes('//# sourceURL=main.js'));
  assert.ok(html.includes('console.log("<\\/script>")'), 'a closing script tag in the code is escaped');
  assert.ok(html.indexOf('Game.config') < html.indexOf('sourceURL=main.js'), 'load order kept');

  // CDN tags and missing files stay; module type is kept; defer moves to the end of body.
  const mixed = {
    'index.html': doc('<script type="module" src="a.js"></script>\n<script src="gone.js"></script>\n<script src="b.js" defer></script>\n<p>end</p>', '<script src="https://cdn.x/phaser.js"></script>'),
    'a.js': 'import * as THREE from "three";',
    'b.js': 'var b = 1;',
  };
  const out = assembleDocument(mixed);
  assert.ok(out.includes('<script src="https://cdn.x/phaser.js"></script>'));
  assert.ok(out.includes('<script src="gone.js"></script>'));
  assert.ok(/<script type="module">import \* as THREE/.test(out));
  assert.ok(out.indexOf('var b = 1;') > out.indexOf('<p>end</p>') && out.indexOf('var b = 1;') < out.indexOf('</body>'));
  assert.ok(!/\sdefer\b/.test(out));
  assert.equal(scriptKind(mixed, 'a.js'), 'module');
  assert.equal(scriptKind(mixed, 'b.js'), 'script');

  // A single-file game comes through untouched.
  const single = { 'index.html': doc('<script>var x = 1;</script>') };
  assert.equal(assembleDocument(single), single['index.html']);
  assert.deepEqual(Object.keys(assemblePages(game)), ['index.html']);
});

test('assembled lines trace back to their files', () => {
  const { html, segments } = assembleDocumentWithMap(game);
  const lines = html.split('\n');
  const at = (text) => lines.findIndex((l) => l.includes(text)) + 1;
  assert.deepEqual(sourceLineOf(segments, at('Game.config')), { file: 'config.js', line: 2 });
  assert.deepEqual(sourceLineOf(segments, at('console.log')), { file: 'main.js', line: 2 });
  const indexLines = game['index.html'].split('\n');
  assert.deepEqual(sourceLineOf(segments, at('</html>')), { file: 'index.html', line: indexLines.length });
  assert.deepEqual(sourceLineOf(segments, at('<canvas')), { file: 'index.html', line: indexLines.findIndex((l) => l.includes('<canvas')) + 1 });
});

test('findMissingAssets', () => {
  assert.deepEqual(findMissingAssets(game), []);
  const { 'config.js': _gone, ...rest } = game; // eslint-disable-line no-unused-vars
  assert.deepEqual(findMissingAssets(rest), [{ page: 'index.html', target: 'config.js' }]);
  assert.match(buildMissingAssetsInstruction(findMissingAssets(rest)), /config\.js/);
});

test('file tools', () => {
  let r = executeFilesTool(game, call('create_file', { name: 'enemies.js', content: 'var e = [];' }));
  assert.ok(r.applied && r.files['enemies.js'] && !('enemies.js' in game));
  assert.match(r.result.warning, /index\.html/, 'warns until index.html loads it');
  assert.equal(executeFilesTool(game, call('create_file', { name: 'main.js', content: '1' })).result.success, false);
  assert.equal(executeFilesTool(game, call('create_file', { name: 'js/x.js', content: '1' })).result.success, false);
  assert.equal(executeFilesTool(game, call('create_file', { name: 'x.html', content: 'nope' })).result.success, false);

  r = executeFilesTool(game, call('delete_file', { name: 'config.js' }));
  assert.ok(r.applied && !('config.js' in r.files));
  assert.match(r.result.warning, /index\.html/);
  assert.equal(executeFilesTool(game, call('delete_file', { name: 'index.html' })).result.success, false);

  r = executeFilesTool(game, call('apply_surgical_edits', { file: 'config.js', edits: [{ search: 'speed: 2', replace: 'speed: 3' }] }));
  assert.ok(r.applied && r.files['config.js'].includes('speed: 3'));

  r = executeFilesTool(game, call('list_files', {}));
  assert.deepEqual(r.result.files.map((f) => f.name), fileNames(game));
});

test('syntax check covers scripts', () => {
  assert.deepEqual(checkSyntaxFiles(game).errors, []);
  const broken = { ...game, 'main.js': 'let x = ;' };
  const errors = checkSyntaxFiles(broken).errors;
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /^\[main\.js\]/);
  assert.equal(errors[0].line, 1);
  // import is only valid in a module script.
  const mod = { 'index.html': doc('<script type="module" src="a.js"></script>'), 'a.js': 'import x from "three";' };
  assert.deepEqual(checkSyntaxFiles(mod).errors, []);
  assert.equal(checkSyntaxFiles({ ...mod, 'index.html': doc('<script src="a.js"></script>') }).errors.length, 1);
  assert.match(checkSyntaxFiles({ 'index.html': '<script>let x = 1;</script' }).errors[0].message, /Unclosed/);
  const examples = '<!-- <script>const broken = ;</script> --><textarea><script>const broken = ;</textarea><style>p::before { content: "<script>"; }</style>';
  assert.deepEqual(checkSyntaxFiles({ 'index.html': examples }).errors, []);
});

test('studio validation checks static links and assets without treating examples or app routes as missing files', () => {
  const files = {
    'index.html': doc(`
      <!-- <script src="ignored.js"></script><a href="ignored.html">Ignored</a> -->
      <script>const example = '<a href="sample.html"><link rel="stylesheet" href="sample.css">';</script>
      <a href=/dashboard>Dashboard</a><a href=help.html>Help</a>
      <script src=missing.js></script>`),
  };
  const problems = checkStudioBuildFiles(files, 'app');
  assert.deepEqual(problems.syntaxErrors, []);
  assert.deepEqual(problems.brokenLinks, [{ page: 'index.html', target: 'help.html' }]);
  assert.deepEqual(problems.missingAssets, [{ page: 'index.html', target: 'missing.js' }]);
  assert.ok(checkStudioBuildFiles(files, 'website').brokenLinks.some(({ target }) => target === 'dashboard.html'));
});

test('prompts and tools', () => {
  const names = getRefinementTools('game').map((t) => t.function.name);
  for (const n of ['apply_surgical_edits', 'create_file', 'delete_file', 'list_files']) assert.ok(names.includes(n), n);
  for (const t of getRefinementTools('game')) {
    const { properties, required } = t.function.parameters;
    assert.deepEqual(Object.keys(properties).sort(), [...required].sort(), `${t.function.name}: strict schema`);
  }
  assert.ok(!getRefinementTools('website').some((t) => t.function.name === 'create_file'));
  assert.ok(buildHtmlSystemPrompt('game').includes('GAME FILES'));
  assert.ok(!buildHtmlSystemPrompt('app').includes('GAME FILES'));
  const out = formatFilesForPrompt(game, 'game');
  assert.ok(out.includes('=== main.js ===\n```js') && out.includes('=== style.css ===\n```css'));
  assert.equal(sniffStreamedPage('create_file', '{"name":"hud.js","content":"x'), 'hud.js');
  assert.equal(sniffStreamedPage('apply_surgical_edits', '{"file":"style.css","edits":['), 'style.css');
});
