// Live Agent publishing helper (src/lib/agentPublish.js).
// Run: node --test testing/testAgentPublish.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAgentPublishBundle, findAgentPublishPlan } from '../src/lib/agentPublish.js';
import { MAX_PAGES } from '../src/lib/pages.js';

const enc = (text) => new TextEncoder().encode(text);

test('findAgentPublishPlan picks root index.html and includes supporting files', () => {
  const files = [
    { path: 'index.html', size: 100 },
    { path: 'about.html', size: 80 },
    { path: 'styles.css', size: 50 },
    { path: 'assets/app.js', size: 200 },
    { path: '.DS_Store', size: 10 },
    { path: 'CNAME', size: 20 },
  ];
  const plan = findAgentPublishPlan(files);
  assert.ok(plan);
  assert.equal(plan.rootPrefix, '');
  assert.equal(plan.entryFile.path, 'index.html');
  assert.deepEqual(
    plan.entries.map((e) => e.publishPath).sort(),
    ['about.html', 'assets/app.js', 'index.html', 'styles.css'],
  );
});

test('findAgentPublishPlan picks shallowest nested index.html (preferring dist/) and strips its prefix', () => {
  const files = [
    { path: 'README.md', size: 20 },
    { path: 'src/index.html', size: 100 },
    { path: 'dist/index.html', size: 120 },
    { path: 'dist/assets/index.js', size: 300 },
    { path: 'dist/sub/deep/index.html', size: 90 },
  ];
  const plan = findAgentPublishPlan(files);
  assert.ok(plan);
  assert.equal(plan.rootPrefix, 'dist/');
  assert.equal(plan.entryFile.path, 'dist/index.html');
  assert.deepEqual(
    plan.entries.map((e) => e.publishPath).sort(),
    ['assets/index.js', 'index.html', 'sub/deep/index.html'],
  );
});

test('findAgentPublishPlan promotes a single standalone .html file to index.html', () => {
  const plan = findAgentPublishPlan([
    { path: 'snake.html', size: 400 },
    { path: 'sounds/beep.wav', size: 200 },
  ]);
  assert.ok(plan);
  assert.equal(plan.entryFile.path, 'snake.html');
  assert.deepEqual(
    plan.entries.map((e) => ({ from: e.file.path, to: e.publishPath })),
    [
      { from: 'snake.html', to: 'index.html' },
      { from: 'sounds/beep.wav', to: 'sounds/beep.wav' },
    ],
  );
});

test('findAgentPublishPlan returns null for non-web outputs, ambiguous html files, or unreadable entry', () => {
  assert.equal(findAgentPublishPlan([{ path: 'report.pdf', size: 100 }, { path: 'data.csv', size: 50 }]), null);
  assert.equal(findAgentPublishPlan([{ path: 'one.html', size: 10 }, { path: 'two.html', size: 10 }]), null);
  assert.equal(findAgentPublishPlan([{ path: 'index.html', size: 2_000_000 }], (f) => f.size <= 1_000_000), null);
});

test('buildAgentPublishBundle splits flat valid html pages from static assets and handles overflow', async () => {
  const files = [
    { path: 'index.html', size: 50 },
    { path: 'styles.css', size: 20 },
    { path: 'nested/page.html', size: 30 },
  ];
  for (let i = 1; i <= MAX_PAGES + 2; i += 1) {
    files.push({ path: `page-${i}.html`, size: 25 });
  }
  const plan = findAgentPublishPlan(files);
  const bundle = await buildAgentPublishBundle(plan, async (file) => enc(`content:${file.path}`));
  assert.equal(bundle.pages['index.html'], 'content:index.html');
  assert.equal(Object.keys(bundle.pages).length, MAX_PAGES);
  assert.equal(atob(bundle.assets['styles.css']), 'content:styles.css');
  assert.equal(atob(bundle.assets['nested/page.html']), 'content:nested/page.html');
  // Overflow pages go to assets rather than failing MAX_PAGES.
  const overflowCount = Object.keys(bundle.assets).filter((p) => p.startsWith('page-')).length;
  assert.equal(overflowCount, 3);
});
