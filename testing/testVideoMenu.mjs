// End-to-end Playwright test for the right-click menu's YouTube videos, run
// against the real app (a Vite dev server it starts itself):
//   1. Add Video: right-click next to a heading, paste a YouTube link, Add,
//      and the embed (in its own 16:9 box) appears in the preview as a poster.
//   2. Size: right-click the video's poster, open Size, pick Small, and the
//      video renders 320 px wide at 16:9; the menu then ticks Small.
//   3. Change video: the form opens on the current link, and a new link
//      swaps the video in place, keeping its size.
//
//   node testing/testVideoMenu.mjs

import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Video page</title>
  <style>body { margin: 0; font-family: sans-serif; } section { padding: 32px; }</style>
</head>
<body>
  <section id="watch">
    <h2 id="watch-title">Watch our story</h2>
    <p id="after">Filmed in our kitchen.</p>
  </section>
</body>
</html>`;

const PROJECT_ROW = {
  id: 'proj-video-menu',
  name: 'Video Menu Test',
  updatedAt: new Date().toISOString(),
  data: {
    studioMode: 'website',
    currentVersionIndex: 0,
    chatContextStartIndex: 0,
    currentChatSessionId: 'session-1',
    versions: [{
      id: 1,
      prompt: 'Build a page',
      files: { 'index.html': PAGE },
      timestamp: '12:00:00 PM',
      editMode: 'full-generation',
      chatMode: 'build',
      sessionId: 'session-1',
    }],
    images: [],
  },
};

const viteServer = await createServer({ server: { port: 0, strictPort: false, host: '127.0.0.1' }, logLevel: 'silent' });
await viteServer.listen();
const baseUrl = `http://127.0.0.1:${viteServer.httpServer.address().port}`;
const browser = await chromium.launch({ headless: true });

try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  await page.addInitScript((row) => {
    if (window === window.top && !sessionStorage.getItem('__test_seeded')) {
      sessionStorage.setItem('__test_seeded', 'true');
      sessionStorage.setItem('orion-app-session-started', 'true');
      localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
      localStorage.setItem('appblips-tour-home-v1', 'dismissed');
      localStorage.setItem('orion-edit-mode', 'true');
      localStorage.setItem('orion-splash-screen', 'false');
      localStorage.setItem('appblips-tour-v2', 'dismissed');
      localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
      localStorage.setItem('orion-projects', JSON.stringify([row]));
      localStorage.setItem('orion-current-project-id', row.id);
    }
  }, PROJECT_ROW);
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

  const frameSel = 'iframe[data-aicodezero-browser="true"]';
  const live = () => page.frameLocator(frameSel);
  await live().locator('#watch-title').waitFor({ timeout: 15000 });
  const menu = page.locator('.insert-menu');

  // 1. Add Video below the heading.
  {
    const h = await live().locator('#watch-title').boundingBox();
    await live().locator('#watch-title').click({ button: 'right', position: { x: 20, y: Math.max(1, h.height - 4) } });
  }
  await menu.getByRole('menuitem', { name: 'Add Video' }).click();
  await menu.getByLabel('Add YouTube video').fill('https://youtu.be/dQw4w9WgXcQ?t=30');
  await menu.locator('.insert-menu-video-thumb').waitFor();
  await menu.getByRole('button', { name: 'Add', exact: true }).click();
  await menu.waitFor({ state: 'detached' });
  const poster = live().locator('#watch iframe[data-ab-yt]');
  await poster.waitFor({ timeout: 10000 });
  const added = await poster.evaluate((f) => ({
    src: f.getAttribute('src'),
    box: f.parentElement.tagName,
    order: [...f.closest('section').children].map((c) => c.id || c.tagName),
  }));
  assert.equal(added.src, 'https://www.youtube.com/embed/dQw4w9WgXcQ?start=30');
  assert.equal(added.box, 'DIV', 'the embed sits in its own box');
  assert.deepEqual(added.order, ['watch-title', 'DIV', 'after'], 'the video lands right after the heading');
  console.log('ok - Add Video embeds the video after the heading, in its own box');

  // 2. Right-click the poster: the video's menu, with Size.
  const openVideoMenu = async () => {
    const box = await page.locator(frameSel).boundingBox();
    const r = await poster.evaluate((f) => { const b = f.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width }; });
    await page.mouse.click(box.x + r.x + 40, box.y + r.y + 30, { button: 'right' });
    await menu.waitFor();
  };
  await openVideoMenu();
  await menu.locator('.insert-menu-heading', { hasText: 'Video' }).waitFor();
  await menu.getByRole('menuitem', { name: 'Size' }).click();
  assert.equal(await menu.getByRole('menuitemradio', { name: /Full width/ }).getAttribute('aria-checked'), 'true', 'Full width is ticked at first');
  await menu.getByRole('menuitemradio', { name: /Small/ }).click();
  await menu.waitFor({ state: 'detached' });
  await poster.waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  const small = await poster.evaluate((f) => { const b = f.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; });
  assert.deepEqual(small, { w: 320, h: 180 }, `small video renders 320x180, got ${JSON.stringify(small)}`);
  console.log('ok - Size > Small renders the video 320 x 180');

  await openVideoMenu();
  await menu.getByRole('menuitem', { name: 'Size' }).click();
  assert.equal(await menu.getByRole('menuitemradio', { name: /Small/ }).getAttribute('aria-checked'), 'true', 'Small is ticked afterwards');
  console.log('ok - the menu ticks the current size');

  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });

  // 3. Change video: the form opens on the current link; a new one replaces
  // the video in place and keeps its size.
  await openVideoMenu();
  await menu.getByRole('menuitem', { name: 'Change video' }).click();
  const field = menu.getByLabel('Change YouTube video');
  assert.equal(await field.inputValue(), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30', 'the form opens on the current link');
  await field.fill('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  await menu.getByRole('button', { name: 'Save', exact: true }).click();
  await menu.waitFor({ state: 'detached' });
  await live().locator('#watch iframe[data-ab-yt][src="https://www.youtube.com/embed/aaaaaaaaaaa"]').waitFor({ timeout: 10000 });
  const changed = await live().locator('#watch iframe[data-ab-yt]').evaluate((f) => ({ count: document.querySelectorAll('iframe').length, w: Math.round(f.getBoundingClientRect().width) }));
  assert.deepEqual(changed, { count: 1, w: 320 }, `one video, still small: ${JSON.stringify(changed)}`);
  console.log('ok - Change video swaps the video and keeps its size');

  assert.deepEqual(pageErrors, [], `no page errors: ${pageErrors.join('; ')}`);
  console.log('\nall video menu checks passed');
} finally {
  await browser.close();
  await viteServer.close();
}
