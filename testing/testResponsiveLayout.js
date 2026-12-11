// Run against Vite: RESPONSIVE_TEST_URL=http://127.0.0.1:5176 node testing/testResponsiveLayout.js
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

const browser = await chromium.launch({ headless: true });
const viewports = [[320, 568], [360, 640], [390, 844], [430, 932], [667, 375], [844, 390], [768, 1024], [820, 1180], [1024, 768], [1280, 800], [1440, 900]];
const url = process.env.RESPONSIVE_TEST_URL || 'http://127.0.0.1:5175';

async function assertFits(locator, viewport, label) {
  await locator.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {}))); });
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, label + ' is visible');
  assert.ok(box.x >= -1 && box.y >= -1 && box.x + box.width <= viewport.width + 1 && box.y + box.height <= viewport.height + 1, label + ' fits: ' + JSON.stringify(box));
}

async function assertNoOverflow(page, label) {
  const overflow = await page.evaluate(() => [...document.querySelectorAll('button, summary, input:not([type=checkbox]):not([type=radio]), textarea')].filter(el => {
    if (!el.checkVisibility() || el.closest('[inert], [aria-hidden="true"], .starter-row, .starter-carousel')) return false;
    const rect = el.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > innerHeight) return false;
    // Help section tabs intentionally scroll horizontally within their rail.
    if (el.closest('[role="tablist"]')) return false;
    return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1);
  }).map(el => el.getAttribute('aria-label') || el.textContent.trim()));
  assert.deepEqual(overflow, [], label + ' has no overflowing controls');
}

// Below lg every control is a thumb target. 44px is the WCAG 2.2 / iOS
// minimum; the app's own mobile CSS is written to hit it.
async function assertTapTargets(page, width, label) {
  if (width >= 1024) return;
  const small = await page.evaluate(() => {
    // The hit area, counting the invisible ::after tap apron that icon keys
    // use instead of a bigger visible key (buttons.css, responsive.css).
    const hitArea = el => {
      const box = el.getBoundingClientRect();
      const apron = getComputedStyle(el, '::after');
      if (apron.content === 'none' || apron.position !== 'absolute') return box;
      const px = side => Math.min(0, parseFloat(apron[side]) || 0);
      return { width: box.width - px('left') - px('right'), height: box.height - px('top') - px('bottom') };
    };
    return [...document.querySelectorAll('button, a[href], input:not([type=checkbox]):not([type=radio]), select, summary, [role="button"]')].filter(el => {
      if (!el.checkVisibility() || el.closest('[inert], [aria-hidden="true"]')) return false;
      // Deliberately smaller keys in the phone top bar, which has to stay one
      // slim band (see assertChromeBudget): the Chat/Preview segments are 34px
      // in a 3px track, about 42px overall and wide (responsive.css), and
      // Build/Ask is a header-sized 32px key (prompt-input.css).
      if (el.closest('.hero-rail .header-view-switch, .hero-rail-mode')) return false;
      const rect = hitArea(el);
      return rect.width > 0 && rect.height > 0 && (rect.width < 44 || rect.height < 44);
    }).map(el => (el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 40) + ' ' + Math.round(hitArea(el).width) + 'x' + Math.round(hitArea(el).height));
  });
  assert.deepEqual(small, [], label + ' has no sub-44px tap targets');
}

// The phone layout budget: below lg the Chat/Preview switch and the new-chat
// key live in the rail's top bar, so that bar is the ONLY chrome band above
// the content. Regressing to a second band costs ~20% of the screen.
async function assertChromeBudget(page, width) {
  if (width >= 1024) return;
  const used = await page.evaluate(() => ['.hero-rail', '.mobile-view-switch', '.build-panel-header']
    .reduce((total, sel) => {
      const el = document.querySelector(sel);
      return total + (el && el.checkVisibility() ? el.getBoundingClientRect().height : 0);
    }, 0));
  assert.ok(used <= 72, 'chrome above the chat stage is ' + Math.round(used) + 'px at ' + width + ' (budget 72)');
}

// On a phone the default preset renders bare, so the sandboxed frame should
// span the pane instead of being letterboxed inside a simulated handset.
async function assertPreviewFills(page, width) {
  if (width >= 1024) return;
  // The device shell animates its width/height over 500ms when it switches
  // into fill mode, so poll until the measurement stops moving.
  const gap = await page.evaluate(async () => {
    const pane = document.querySelector('.preview-canvas');
    if (!pane) return null;
    const read = () => {
      const frame = document.querySelector('.preview-canvas iframe');
      return frame ? Math.round(pane.getBoundingClientRect().width - frame.getBoundingClientRect().width) : null;
    };
    let last = read();
    for (let i = 0; i < 40; i += 1) {
      await new Promise(r => setTimeout(r, 50));
      const next = read();
      if (next !== null && next === last) return next;
      last = next;
    }
    return last;
  });
  if (gap === null) return;
  assert.ok(gap <= 16, 'bare preview fills the pane at ' + width + ' (gap ' + gap + 'px)');
}

// Help points at the docs in a new tab. Clicking it would navigate away, so
// this only checks that it is on screen and has an href.
async function assertHelpLink(page, width, viewport) {
  if (width < 1024) {
    await page.getByRole('button', { name: 'Open menu', exact: true }).click();
    const dialog = page.locator('#hero-mobile-menu');
    // The drawer slides in via a transform on the panel itself, so waiting on
    // the link's own animations would measure it mid-slide.
    await dialog.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))); });
    const link = dialog.getByRole('link', { name: 'Documentation', exact: true });
    // The menu list scrolls on short screens; Help sits near its end.
    await link.scrollIntoViewIfNeeded();
    await assertFits(link, viewport, 'Help link');
    assert.ok(await link.getAttribute('href'), 'Help link has an href');
    await dialog.getByRole('button', { name: 'Close menu', exact: true }).click();
    await page.waitForTimeout(350);
  } else {
    // Help is a menu key on the rail; the docs link is its first item.
    await page.locator('.hero-rail').getByRole('button', { name: 'Help', exact: true }).click();
    const link = page.getByRole('menu', { name: 'Help' }).getByRole('menuitem', { name: /^Documentation/ });
    await assertFits(link, viewport, 'Help link');
    assert.ok(await link.getAttribute('href'), 'Help link has an href');
    await page.keyboard.press('Escape');
  }
}

async function openNavigation(page, width, name) {
  if (width < 1024) {
    await page.getByRole('button', { name: 'Open menu', exact: true }).click();
    const menu = page.locator('#hero-mobile-menu');
    // Let the drawer finish sliding in: clicking a key while it is still
    // partly off screen scrolls the clipped workspace sideways.
    await menu.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))); });
    // All projects carries a count after the label.
    const labels = { Settings: /^Settings$/, Apps: /^All projects/ };
    await menu.getByRole('button', { name: labels[name] }).click();
  } else {
    const anchors = { Settings: 'settings', Apps: 'apps' };
    await page.locator(`.hero-rail [data-tour="${anchors[name]}"]`).click();
  }
}

async function assertOnboardingFits() {
  for (const viewport of [{ width: 844, height: 390 }, { width: 1024, height: 768 }]) {
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem('orion-splash-screen', 'false'));
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      const footer = page.locator('.onboarding-footer');
      // The welcome slide's start key ends its centred stack; every later
      // step keeps its action in the footer.
      for (const label of ['Get started', 'I agree', 'Continue', 'Continue', 'I understand']) {
        const action = (label === 'Get started' ? page.locator('.welcome-hero') : footer).getByRole('button', { name: label, exact: true });
        await action.waitFor();
        await assertFits(action, viewport, label);
        await action.tap();
      }
      const key = page.locator('.onboarding-stage [data-field="key"]');
      await key.focus();
      // Simulate the viewport left by a landscape keyboard, including its offset.
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--app-viewport-height', '174px');
        document.documentElement.style.setProperty('--app-viewport-top', '10px');
      });
      await page.waitForFunction(() => {
        const stage = document.querySelector('.onboarding-stage').getBoundingClientRect();
        const input = document.activeElement.getBoundingClientRect();
        return input.top >= stage.top && input.bottom <= stage.bottom;
      });
      await assertFits(footer.getByRole('button', { name: 'Start building' }), { width: viewport.width, height: 184 }, 'Start building with the keyboard open');
    } finally {
      await context.close();
    }
  }
}

try {
  await assertOnboardingFits();
  for (const [width, height] of viewports) {
    if (process.env.RESPONSIVE_MIN_WIDTH && width < Number(process.env.RESPONSIVE_MIN_WIDTH)) continue;
    const viewport = { width, height };
    const context = await browser.newContext({ viewport, hasTouch: width < 1024 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem('appblips-tour-v2', 'dismissed');
      localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
      localStorage.setItem('appblips-tour-home-v1', 'dismissed');
      localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
      localStorage.setItem('orion-show-code-view', 'true');
      const code = '<!doctype html><html><body style="margin:0;background:#e0f2fe"><h1>Responsive fixture</h1><button onclick="this.textContent=123">Try it</button></body></html>';
      localStorage.setItem('orion-projects', JSON.stringify([{ id: 'responsive-fixture', name: 'A very long project name for mobile layout verification', updatedAt: new Date().toISOString(), data: { versions: [0, 1].map(id => ({ id: String(id), code, prompt: 'A long unbroken string: ' + 'example'.repeat(40), reply: 'Ready to preview.', timestamp: '12:00', chatSessionId: 'fixture' })), currentVersionIndex: 1 } }]));
      localStorage.setItem('orion-current-project-id', 'responsive-fixture');
      // A cold launch lands on the home page; mark the session as already
      // started so the page load resumes the fixture project's workspace.
      sessionStorage.setItem('orion-app-session-started', 'true');
      localStorage.removeItem('orion-start-fresh');
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.locator('#prompt').waitFor();
    await page.locator('#prompt').fill('Keep this draft');
    await assertFits(page.locator('.prompt-input-footer'), viewport, 'Composer');
    await assertNoOverflow(page, 'Chat ' + width);
    await assertTapTargets(page, width, 'Chat ' + width);
    await assertChromeBudget(page, width);
    if (width < 1024) {
      await page.locator('#prompt').press('Enter');
      assert.equal(await page.locator('#prompt').inputValue(), 'Keep this draft\n');
    }
    await openNavigation(page, width, 'Settings');
    await assertFits(page.locator('.modal-card'), viewport, 'Settings');
    await assertNoOverflow(page, 'Settings ' + width);
    // Below sm the tabs are one row that scrolls sideways inside the card:
    // the strip itself must fit the card, and the last tab must scroll into it.
    const strip = await page.evaluate(() => {
      const card = document.querySelector('.modal-card').getBoundingClientRect();
      const list = document.querySelector('.modal-card [role="tablist"]');
      const box = list.getBoundingClientRect();
      list.scrollLeft = list.scrollWidth;
      const tabs = list.querySelectorAll('[role="tab"]');
      const last = tabs[tabs.length - 1].getBoundingClientRect();
      list.scrollLeft = 0;
      return { fits: box.left >= card.left - 1 && box.right <= card.right + 1, lastReachable: last.right <= box.right + 1 };
    });
    assert.deepEqual(strip, { fits: true, lastReachable: true }, 'Settings tabs fit and scroll within the card at ' + width);
    await assertTapTargets(page, width, 'Settings ' + width);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await openNavigation(page, width, 'Apps');
    await assertFits(page.locator('.modal-card'), viewport, 'Saved projects');
    await assertNoOverflow(page, 'Saved projects ' + width);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    // Help is no longer a modal -- it is an external docs link that opens in a
    // new tab, so assert it is present and reachable rather than clicking it.
    await assertHelpLink(page, width, viewport);
    // History is a menu beside its rail key (desktop) or a list in the menu (below lg).
    if (width < 1024) {
      await page.getByRole('button', { name: 'Open menu', exact: true }).click();
      const menu = page.locator('#hero-mobile-menu');
      await menu.evaluate(async el => { await Promise.all(el.getAnimations().map(a => a.finished.catch(() => {}))); });
      await menu.getByRole('button', { name: /^Restore version 1:/ }).click();
    } else {
      await page.locator('.hero-rail').getByRole('button', { name: /^History/ }).click();
      await page.getByRole('menu', { name: 'Version history' }).getByRole('menuitem', { name: /^Restore version 1:/ }).click();
    }
    if (width < 1024) await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Preview', exact: true }).click();
    await assertNoOverflow(page, 'Preview ' + width);
    await assertTapTargets(page, width, 'Preview ' + width);
    await assertPreviewFills(page, width);
    const tools = page.getByRole('button', { name: 'Preview tools', exact: true });
    if (await tools.isVisible()) {
      await tools.click();
      await assertFits(page.locator('.preview-tools-menu'), viewport, 'Preview tools');
      await page.locator('.preview-tools-menu').getByRole('button', { name: 'Next version', exact: true }).click();
      // Touch-only devices always get the bare phone view, so the device
      // presets are not offered there.
      const devices = page.locator('.preview-tools-menu').getByRole('group', { name: 'Preview device' });
      if (await devices.count()) for (const mode of ['Desktop', 'Tablet', 'Smartphone']) {
        await devices.getByRole('button', { name: mode, exact: true }).click();
        await page.waitForTimeout(600);
        // Measure the device itself: its decorative ::before glow reaches
        // past it on purpose and the auto-zoomed canvas clips it.
        const fits = await page.locator('.preview-canvas').evaluate(el => {
          const pane = el.getBoundingClientRect();
          return [...el.querySelectorAll('.device-stage, .device-embedded-browser')].every(device => {
            const box = device.getBoundingClientRect();
            return box.left >= pane.left - 1 && box.right <= pane.right + 1 && box.top >= pane.top - 1 && box.bottom <= pane.bottom + 1;
          });
        });
        assert.ok(fits, mode + ' auto-fits at ' + width);
      }
      await page.keyboard.press('Escape');
    }
    await page.screenshot({ path: '/tmp/aicodezero-responsive-' + width + '.png' });
    await page.locator('.preview-tabs').getByRole('button', { name: 'Code', exact: true }).click();
    await assertFits(page.locator('.code-view'), viewport, 'Code view');
    assert.deepEqual(errors, [], 'No runtime errors');
    console.log('Responsive workflows passed at ' + width + 'x' + height);
    await context.close();
  }
} finally {
  await browser.close();
}
