// Run against Vite: CODEBASE_TEST_URL=http://127.0.0.1:5189 node testing/testNewCodebase.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

const browser = await chromium.launch();
const directory = await mkdtemp(join(tmpdir(), 'appblips-new-codebase-'));
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const invalidPreviewSizes = [];
  page.on('console', (message) => {
    if (/NaN.*invalid value.*css style property/i.test(message.text())) invalidPreviewSizes.push(message.text());
  });
  await page.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
    localStorage.setItem('appblips-tour-home-v1', 'dismissed');
    localStorage.setItem('appblips-tour-v2', 'dismissed');
    localStorage.setItem('orion-ask-clarifying-questions', 'false');
    localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
  });
  await page.route('**/api/moderation', (route) => route.fulfill({ json: { allowed: true } }));
  let firstBuilds = 0;
  let singleFileBuilds = 0;
  let editSeen = false;
  await page.route('**/api/chat', (route) => {
    const { messages, stream, tools } = route.request().postDataJSON();
    const system = messages[0].content;
    let delta = { content: 'The counter is ready.' };
    if (system.startsWith('You check requests sent to AppBlips')) delta = { content: 'ALLOW' };
    if (system.startsWith('You invent a short')) delta = { content: 'Pocket Counter' };
    if (system.startsWith('You choose the best studio')) delta = { content: 'app' };
    if (system.includes('Generate a single self-contained HTML file')) {
      singleFileBuilds++;
      delta = { content: '<!doctype html><html><head><title>Single-file counter</title></head><body><h1>Single-file counter</h1></body></html>' };
    }
    if (system.includes('SINGLE FILE:')) {
      assert.ok(!tools?.some(({ function: fn }) => fn.name === 'create_file' || fn.name === 'create_page'));
      if (system.startsWith('You are an expert game developer')) {
        if (tools && !messages.some(({ role }) => role === 'tool')) {
          delta = { tool_calls: [{ index: 0, id: 'change_color', type: 'function', function: { name: 'apply_surgical_edits', arguments: JSON.stringify({ file: 'index.html', edits: [{ search: 'color: purple', replace: 'color: navy' }] }) } }] };
        } else if (!tools) {
          delta = { content: '<!doctype html><html><head><title>Tap game</title><style>body { min-height: 100vh; display: grid; place-content: center } button { color: purple }</style></head><body><h1>Tap game</h1><button id="score">Score 0</button><script>let score = 0; document.getElementById("score").onclick = (event) => { event.currentTarget.textContent = `Score ${++score}`; };</script></body></html>' };
        }
      } else {
        delta = { content: '<!doctype html><html><head><title>Single-page bakery</title></head><body><h1>Single-page bakery</h1><nav><a href="#menu">Menu</a></nav><section id="menu"><h2>Fresh bread</h2></section></body></html>' };
      }
    }
    if (system.startsWith('You are working on a React + Vite web project.')
        && tools && !messages.some(({ role }) => role === 'tool')) {
      const firstBuild = system.includes('This is the first build');
      const request = messages.at(-1).content;
      assert.ok(request.includes('src/App.jsx') && request.includes('src/main.jsx'));
      const path = 'src/components/Counter.jsx';
      let changes;
      if (firstBuild) {
        firstBuilds++;
        changes = [
          { action: 'create', path, content: `import { useState } from 'react';
export default function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>Count {count}</button>;
}
` },
          { action: 'edit', path: 'src/App.jsx', edits: [{ search: 'export default function App() {', replace: "import Counter from './components/Counter.jsx';\n\nexport default function App() {" }, { search: '<h1>My App</h1>', replace: '<h1>Pocket Counter</h1><Counter />' }] },
        ];
      } else {
        editSeen = true;
        assert.ok(request.includes(path));
        changes = [{ action: 'edit', path, edits: [{ search: 'Count {count}', replace: 'Total {count}' }] }];
      }
      delta = { tool_calls: [{ index: 0, id: 'change_files', type: 'function', function: { name: 'apply_file_changes', arguments: JSON.stringify({ changes }) } }] };
    }
    return stream
      ? route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n` })
      : route.fulfill({ json: { choices: [{ message: delta }] } });
  });

  await page.goto(process.env.CODEBASE_TEST_URL || 'http://127.0.0.1:5189');
  await page.getByRole('button', { name: 'Let’s Go', exact: true }).click();
  const openAppSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'AI', exact: true }).click();
  };
  const multiFileSetting = page.getByRole('switch', { name: 'Multi-file projects', exact: true });
  const settingsDone = page.getByRole('button', { name: 'Done', exact: true });
  const appStudio = page.getByRole('button', { name: 'App studio', exact: true });
  await appStudio.waitFor();
  assert.equal(await appStudio.count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Multi-file app studio', exact: true }).count(), 0);
  await page.locator('#prompt').fill('Build a counter that increments when I press a button');
  await appStudio.click();
  assert.equal(await page.locator('#prompt').inputValue(), 'Build a counter that increments when I press a button');
  await page.getByRole('button', { name: 'Build App', exact: true }).click();

  const preview = page.frameLocator('iframe[data-aicodezero-browser]');
  await preview.getByRole('heading', { name: 'Pocket Counter' }).waitFor({ timeout: 60000 });
  assert.equal(firstBuilds, 1);
  await preview.getByRole('button', { name: 'Count 0' }).click();
  await preview.getByRole('button', { name: 'Count 1' }).waitFor();
  await page.waitForFunction(() => localStorage.getItem('orion-current-project-id'));
  await openAppSettings();
  assert.equal(await multiFileSetting.getAttribute('aria-checked'), 'true');
  await multiFileSetting.click();
  await settingsDone.click();
  await page.reload();
  const welcome = page.getByRole('button', { name: 'Let’s Go', exact: true });
  if (await welcome.isVisible()) await welcome.click();
  await preview.getByRole('heading', { name: 'Pocket Counter' }).waitFor({ timeout: 60000 });

  await page.locator('#prompt').fill('Change the button label from Count to Total');
  await page.getByRole('button', { name: 'Update App', exact: true }).click();
  await preview.getByRole('button', { name: 'Total 0' }).waitFor({ timeout: 60000 });
  assert.ok(editSeen);
  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByLabel('Search files', { exact: true }).fill('Counter.jsx');
  await page.getByText('Counter.jsx', { exact: true }).first().waitFor();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export app', exact: true }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), 'pocket-counter.zip');
  const files = unzipSync(new Uint8Array(await readFile(await download.path())));
  assert.match(strFromU8(files['pocket-counter/src/components/Counter.jsx']), /Total \{count\}/);
  for (const [path, bytes] of Object.entries(files)) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const cwd = join(directory, 'pocket-counter');
  execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd, timeout: 120000 });
  execFileSync('npm', ['run', 'build'], { cwd, timeout: 120000 });

  const startSmartApp = async () => {
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await page.locator('#prompt').fill('Build a new counter');
    await page.getByRole('button', { name: 'Build Project', exact: true }).click();
  };
  await openAppSettings();
  assert.equal(await multiFileSetting.getAttribute('aria-checked'), 'false');
  await settingsDone.click();
  await startSmartApp();
  await preview.getByRole('heading', { name: 'Single-file counter' }).waitFor({ timeout: 60000 });
  assert.equal(singleFileBuilds, 1);

  const startProject = async (studio, prompt, button) => {
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await page.getByRole('button', { name: studio, exact: true }).click();
    await page.locator('#prompt').fill(prompt);
    await page.getByRole('button', { name: button, exact: true }).click();
  };
  const downloadHtml = async () => {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export app', exact: true }).click();
    const html = await pending;
    assert.match(html.suggestedFilename(), /\.html$/);
    return readFile(await html.path(), 'utf8');
  };

  await startProject('Website studio', 'Build a bakery website with a menu page', 'Build Website');
  await preview.getByRole('heading', { name: 'Single-page bakery' }).waitFor({ timeout: 60000 });
  assert.equal(await preview.getByRole('link', { name: 'Menu' }).getAttribute('href'), '#menu');
  await preview.getByRole('heading', { name: 'Fresh bread' }).waitFor();
  assert.match(await downloadHtml(), /<section id="menu">/);

  await startProject('Game studio', 'Build a tap game with a score', 'Build Game');
  await preview.getByRole('button', { name: 'Score 0' }).press('Enter', { timeout: 60000 });
  await preview.getByRole('button', { name: 'Score 1' }).waitFor();
  assert.match(await downloadHtml(), /<script>let score = 0;/);

  await openAppSettings();
  await multiFileSetting.click();
  await settingsDone.click();
  await page.waitForFunction(() => localStorage.getItem('orion-current-project-id'));
  await page.reload();
  if (await welcome.isVisible()) await welcome.click();
  await preview.getByRole('heading', { name: 'Tap game' }).waitFor({ timeout: 60000 });
  await page.locator('#prompt').fill('Change the score button color to navy');
  await page.getByRole('button', { name: 'Update Game', exact: true }).click();
  await expect(preview.locator('#score')).toHaveCSS('color', 'rgb(0, 0, 128)', { timeout: 60000 });
  assert.match(await downloadHtml(), /color: navy/);
  await startSmartApp();
  await preview.getByRole('heading', { name: 'Pocket Counter' }).waitFor({ timeout: 60000 });
  assert.equal(firstBuilds, 2);
  assert.deepEqual(invalidPreviewSizes, []);
  console.log('testNewCodebase: App and Smart defaults, single-file apps, websites and games, existing app edits and ZIP build passed');
} finally {
  await browser.close();
  await rm(directory, { recursive: true, force: true });
}
