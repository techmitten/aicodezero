// Headless-browser test for click-to-edit's right-click insert menu: a real
// right-click in the sandboxed preview bridge reports where the menu opens,
// the spot a new element goes beside (marked with an insertion line) and the
// text or image under the pointer (outlined, for cut / copy / delete),
// that spot is fed to the deterministic engine (applyDirectEdit's `insert`),
// and using the page again dismisses the menu.
//
//   npx playwright install chromium   # once
//   node testing/testInsertMenu.mjs
//
// Same sandboxed-iframe shape as the app (sandbox without
// allow-same-origin); the parent page only uses postMessage.

import { chromium } from '@playwright/test';
import { injectPreviewBridge } from '../src/previewBridge.js';
import { applyDirectEdit, buildSpotEditPrompt, copyElementSource } from '../src/lib/directEdits.js';
import { parseYouTubeUrl } from '../src/lib/youtube.js';

const FIXTURE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Insert probe</title>
  <style>
    body { margin: 0; font-family: sans-serif; }
    section { padding: 2rem; }
    .cards { display: flex; gap: 2rem; }
    .card { padding: 1rem; border: 1px solid #ccc; width: 10rem; }
    ul { margin: 1rem 0; }
    .hero { position: relative; padding: 1rem 2rem; height: 120px; }
    .backdrop { position: absolute; inset: 0; background: linear-gradient(#0001, #0003); }
    .hero-inner { position: relative; width: 20rem; }
    .tall { height: 1600px; }
  </style>
</head>
<body>
  <!-- @section: features -->
  <section id="features">
    <h2>Features</h2>
    <p class="lede">We are <strong>really</strong> fast.</p>
    <div class="cards">
      <div class="card"><h3>Fast</h3><p>Loads in a blink.</p></div>
      <div class="card"><h3>Safe</h3><p>Nothing leaves your device.</p></div>
    </div>
    <ul class="steps">
      <li>Sign up</li>
      <li>Build</li>
    </ul>
  </section>
  <section class="hero">
    <div class="backdrop"><div class="blob"></div></div>
    <div class="hero-inner"><h2>Welcome</h2><p class="hero-copy">Hello there. <a class="btn" href="about.html">About us</a> <a class="ext" href="https://example.com/x">Docs</a></p></div>
  </section>
  <div class="tall"></div>
</body>
</html>`;

const browser = await chromium.launch();
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));

  await page.setContent(`<!DOCTYPE html><html><body style="margin:0">
<iframe id="f" sandbox="allow-scripts allow-forms allow-popups" style="width:1000px;height:700px;border:0;display:block"></iframe>
<script>
  window.__token = null;
  window.__menus = [];
  window.__dismissed = 0;
  window.__selections = [];
  window.__navs = [];
  window.addEventListener('message', (e) => {
    if (!e.data) return;
    if (e.data.type === 'navigate-page' || e.data.type === 'open-link') window.__navs.push({ type: e.data.type, ...e.data.payload });
    if (e.data.type === 'insert-menu') window.__menus.push(e.data.payload);
    if (e.data.type === 'insert-menu-dismissed') window.__dismissed++;
    if (e.data.type === 'element-selected') window.__selections.push(e.data.payload);
  });
  window.__send = (type, payload) => document.getElementById('f').contentWindow.postMessage(
    { __orion: 'orion-preview-bridge', v: 1, token: window.__token, type, payload }, '*');
  window.__setSrc = (html) => { document.getElementById('f').srcdoc = html; };
</script>
</body></html>`);

  let frame;
  const setEditing = async (enabled) => {
    await page.evaluate((p) => window.__send('set-editing', p), { enabled, drag: false });
    await page.waitForTimeout(50);
  };
  const fresh = async ({ editing = true } = {}) => {
    const injected = injectPreviewBridge(FIXTURE, { touchEnabled: false });
    await page.evaluate((t) => { window.__token = t; window.__menus = []; window.__dismissed = 0; window.__selections = []; }, injected.token);
    await page.evaluate((h) => window.__setSrc(h), injected.srcDoc);
    await page.waitForTimeout(50);
    frame = page.frames().find((x) => x !== page.mainFrame());
    await frame.waitForSelector('#features', { timeout: 10000 });
    await setEditing(editing);
  };
  // The iframe sits at the page origin, so frame coordinates are page ones.
  const rectOf = (selector) => frame.evaluate((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, selector);
  const lines = () => frame.evaluate(() => [...document.querySelectorAll('div[data-orion-drag="line"]')]
    .map((d) => ({ width: parseFloat(d.style.width), height: parseFloat(d.style.height), top: parseFloat(d.style.top) })));
  const rightClick = async (x, y) => {
    await page.evaluate(() => { window.__menus = []; });
    await page.mouse.click(x, y, { button: 'right' });
    await page.waitForTimeout(80);
    return page.evaluate(() => window.__menus.slice());
  };

  // --- right-click on the lower half of the heading: after it --------------
  await fresh();
  {
    const h2 = await rectOf('#features h2');
    const menus = await rightClick(h2.left + 30, h2.bottom - 3);
    check('one insert-menu is reported', menus.length === 1, `${menus.length}`);
    const menu = menus[0];
    check('menu carries the pointer and viewport width',
      Math.round(menu?.x) === Math.round(h2.left + 30) && menu?.viewportWidth === 1000, JSON.stringify(menu && { x: menu.x, w: menu.viewportWidth }));
    check('spot is after the heading', menu?.spot?.target?.tag === 'h2' && menu?.spot?.position === 'after',
      `${menu?.spot?.target?.tag} ${menu?.spot?.position}`);
    const marks = await lines();
    check('an insertion line marks the spot', marks.length === 1 && marks[0].width > marks[0].height, JSON.stringify(marks));
    check('no area is reported alongside an element', menu?.container === null);
    check('the right-clicked heading is reported for cut / copy / delete',
      menu?.element?.tag === 'h2' && menu?.element?.role === 'heading' && menu?.element?.text === 'Features', `${menu?.element?.tag} ${menu?.element?.role}`);
    check('and outlined while the menu is open',
      await frame.evaluate(() => /dashed/.test(document.querySelector('#features h2').style.outline)));
    check('no outline paint leaks into the reported element', menu?.element && !/outline/.test(menu.element.outerHTML));
    const copied = menu?.element && copyElementSource(FIXTURE, menu.element);
    check('the reported heading is copyable', copied?.ok && copied.html === '<h2>Features</h2>', copied?.reason || copied?.html);
    check('the right-click does not select anything', (await page.evaluate(() => window.__selections.length)) === 0);
    const result = menu?.spot && applyDirectEdit(FIXTURE, menu.spot.target, { insert: { kind: 'text', text: 'Brand new', position: menu.spot.position } });
    check('insert applies', result?.ok, result?.reason || result?.summary);
    check('text lands right after the heading',
      result?.ok && /<h2>Features<\/h2>\n {4}<p>Brand new<\/p>\n {4}<p class="lede">/.test(result.code));

    // Add Video at the same spot: the embed lands there and, rendered, fills
    // the column at 16:9 and shows as the bridge's YouTube poster.
    const video = parseYouTubeUrl('https://youtu.be/dQw4w9WgXcQ?t=30');
    const withVideo = menu?.spot && applyDirectEdit(FIXTURE, menu.spot.target, { insert: { kind: 'video', video, position: menu.spot.position } });
    check('video insert applies, the embed in its own box',
      withVideo?.ok && /<h2>Features<\/h2>\n {4}<div style="width: 100%; max-width: 100%; aspect-ratio: 16 \/ 9;">\n {6}<iframe src="https:\/\/www\.youtube\.com\/embed\/dQw4w9WgXcQ\?start=30"[^>]*><\/iframe>\n {4}<\/div>\n {4}<p class="lede">/.test(withVideo.code),
      withVideo?.reason);
    if (withVideo?.ok) {
      const injectedVideo = injectPreviewBridge(withVideo.code, { touchEnabled: false });
      await page.evaluate((t) => { window.__token = t; }, injectedVideo.token);
      await page.evaluate((h) => window.__setSrc(h), injectedVideo.srcDoc);
      await page.waitForTimeout(50);
      frame = page.frames().find((x) => x !== page.mainFrame());
      await frame.waitForSelector('#features iframe', { timeout: 10000 });
      const shape = await frame.evaluate(() => {
        const f = document.querySelector('#features iframe');
        const r = f.getBoundingClientRect();
        return { width: r.width, height: r.height, column: f.parentElement.parentElement.clientWidth, poster: f.hasAttribute('data-ab-yt') };
      });
      check('the embed fills its column at 16:9', Math.abs(shape.width - shape.column + 64) < 2 && Math.abs(shape.width / shape.height - 16 / 9) < 0.02, JSON.stringify(shape));
      check('and shows as the YouTube poster in the preview', shape.poster);

      // Right-click on the poster (a nested frame) while editing: the bridge
      // opens the menu on the embed, offered with its sizes.
      await setEditing(true);
      const box = await rectOf('#features iframe');
      const videoMenus = await rightClick(box.left + 40, box.top + 30);
      const vm = videoMenus[0];
      check('right-clicking the video poster opens the menu on the embed\'s box',
        videoMenus.length === 1 && vm?.element?.tag === 'div' && /<iframe/.test(vm.element.outerHTML) && vm?.video && vm.video.width === '100%', JSON.stringify(vm && { tag: vm.element?.tag, video: vm.video }));
      check('and outlines the box', await frame.evaluate(() => /dashed/.test(document.querySelector('#features iframe').parentElement.style.outline)));
      check('the menu opens where the pointer is', Math.round(vm?.x) === Math.round(box.left + 40) && Math.round(vm?.y) === Math.round(box.top + 30), JSON.stringify(vm && { x: vm.x, y: vm.y }));
      check('the reported embed has no poster markup', vm?.element && !/srcdoc|data-ab-yt/.test(vm.element.outerHTML));
      const resized = vm?.element && applyDirectEdit(withVideo.code, vm.element, { videoSize: 'small' });
      check('Size > Small rewrites the embed width in the source',
        resized?.ok && /<div style="width: 320px; max-width: 100%; height: auto; aspect-ratio: 16 \/ 9;">\n {6}<iframe [^>]*style="display: block; width: 100%; height: 100%; border: 0;"/.test(resized.code),
        resized?.reason || resized?.code?.match(/<div style[^>]*>\s*<iframe[^>]*>/)?.[0]);
      if (resized?.ok) {
        const injectedSmall = injectPreviewBridge(resized.code, { touchEnabled: false });
        await page.evaluate((t) => { window.__token = t; }, injectedSmall.token);
        await page.evaluate((h) => window.__setSrc(h), injectedSmall.srcDoc);
        await page.waitForTimeout(50);
        frame = page.frames().find((x) => x !== page.mainFrame());
        await frame.waitForSelector('#features iframe', { timeout: 10000 });
        const small = await rectOf('#features iframe');
        check('and the small video renders 320 wide at 16:9', Math.round(small.width) === 320 && Math.abs(small.width / small.height - 16 / 9) < 0.02, JSON.stringify(small));
      }
      await setEditing(false);
      const offMenus = await rightClick(box.left + 40, box.top + 30);
      check('no menu from the poster while editing is off', offMenus.length === 0, `${offMenus.length}`);
      await fresh();
    }

    // A second right-click moves the spot; still one line.
    const card = await rectOf('.card:nth-child(2)');
    const again = await rightClick(card.left + 6, card.top + 6);
    check('the first outline is cleared when the menu moves',
      await frame.evaluate(() => !document.querySelector('#features h2').style.outline));
    check('right-click on a card reports a spot inside it', again[0]?.spot?.target?.tag === 'h3' && again[0]?.spot?.position === 'before',
      `${again[0]?.spot?.target?.tag} ${again[0]?.spot?.position}`);
    check('only one insertion line at a time', (await lines()).length === 1);

    // Using the page closes the menu and removes the line.
    await page.mouse.click(5, 650);
    await page.waitForTimeout(50);
    check('a click in the page dismisses the menu', (await page.evaluate(() => window.__dismissed)) === 1);
    check('the line is gone after dismissing', (await lines()).length === 0);
    check('and so is the outline', await frame.evaluate(() => !document.querySelector('.card:nth-child(2) h3').style.outline));
  }

  // --- list items: the spot stays outside the list ---------------------------
  await fresh();
  {
    const li = await rectOf('.steps li:first-child');
    const [menu] = await rightClick(li.left + 20, li.top + 4);
    check('a list item spot climbs to the list', menu?.spot?.target?.tag === 'ul', `${menu?.spot?.target?.tag}`);
    check('a list item itself is the element (text)', menu?.element?.tag === 'li', `${menu?.element?.tag}`);
    // The gap between the two cards belongs to their row.
    const first = await rectOf('.card:nth-child(1)');
    const [gap] = await rightClick(first.right + 8, first.top + 10);
    check('a container is not offered for cut / copy', gap?.element === null, `${gap?.element?.tag}`);
    check('but is reported as the area for Ask AI', gap?.container?.tag === 'div' && gap?.container?.attributes?.class === 'cards',
      `${gap?.container?.tag} ${gap?.container?.attributes?.class}`);
    const ask = gap && buildSpotEditPrompt(gap, 'add a third card', { code: FIXTURE });
    check('the Ask AI prompt quotes the area and the spot', /<div class="cards">/.test(ask || '') && /Exact spot: directly/.test(ask || ''), ask);
  }

  // --- a backdrop layer over a section is looked through ----------------------
  await fresh();
  {
    const hero = await rectOf('.hero');
    const copy = await rectOf('.hero-copy');
    const [menu] = await rightClick(hero.right - 40, copy.top + 2);
    check('a right-click on a section backdrop targets the content under it, not the backdrop',
      menu?.spot?.target?.tag === 'p' && menu?.spot?.target?.attributes?.class === 'hero-copy',
      `${menu?.spot?.target?.tag}.${menu?.spot?.target?.attributes?.class} ${menu?.spot?.position}`);
  }

  // --- Navigate follows the right-clicked link while editing stays on --------
  await fresh();
  {
    const btn = await rectOf('.hero a.btn');
    const [menu] = await rightClick(btn.left + 4, btn.top + 4);
    check('a right-clicked link is reported for Navigate', menu?.link?.href === 'about.html' && menu?.link?.text === 'About us', JSON.stringify(menu?.link));
    await page.evaluate(() => { window.__navs = []; window.__selections = []; });
    await page.evaluate(() => window.__send('insert-navigate', {}));
    await page.waitForTimeout(80);
    const navs = await page.evaluate(() => window.__navs.slice());
    check('Navigate asks the parent for that page', navs.length === 1 && navs[0].type === 'navigate-page' && navs[0].href === 'about.html', JSON.stringify(navs));
    check('and selects nothing', (await page.evaluate(() => window.__selections.length)) === 0);
    await page.evaluate(() => { window.__navs = []; });
    await page.evaluate(() => window.__send('insert-navigate', {}));
    await page.waitForTimeout(50);
    check('Navigate is used up once followed', (await page.evaluate(() => window.__navs.length)) === 0);

    const ext = await rectOf('.hero a.ext');
    await rightClick(ext.left + 4, ext.top + 4);
    await page.evaluate(() => window.__send('insert-navigate', {}));
    await page.waitForTimeout(80);
    const opened = await page.evaluate(() => window.__navs.slice());
    check('an external link opens through the parent', opened.length === 1 && opened[0].type === 'open-link' && opened[0].url === 'https://example.com/x', JSON.stringify(opened));

    await page.mouse.click(btn.left + 4, btn.top + 4);
    await page.waitForTimeout(80);
    check('a plain click while editing still selects instead of navigating',
      (await page.evaluate(() => window.__navs.length)) === 1 && (await page.evaluate(() => window.__selections.length)) === 1);
    const plain = await rectOf('.hero h2');
    const [noLink] = await rightClick(plain.left + 4, plain.top + 4);
    check('no link is reported off links', noLink?.link === null, JSON.stringify(noLink?.link));
  }

  // --- highlighted words in a text session: Add link --------------------------
  await fresh();
  {
    const wordBox = (selector, word) => frame.evaluate(([sel, w]) => {
      const el = document.querySelector(sel);
      const walker = document.createTreeWalker(el, 4);
      for (let t = walker.nextNode(); t; t = walker.nextNode()) {
        const i = t.data.indexOf(w);
        if (i === -1) continue;
        const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + w.length);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
      return null;
    }, [selector, word]);
    const fast = await wordBox('.card:nth-child(1) p', 'blink');
    await page.mouse.dblclick(fast.x, fast.y);
    await page.waitForTimeout(150);
    const [menu] = await rightClick(fast.x, fast.y);
    check('highlighted words are reported for Add link',
      menu?.textSelection?.text === 'blink' && menu?.textSelection?.occurrence === 0 && menu?.textSelection?.element?.tag === 'p',
      JSON.stringify(menu?.textSelection && { t: menu.textSelection.text, o: menu.textSelection.occurrence, tag: menu.textSelection.element?.tag }));
    check('the untouched text session ends so the menu can open', await frame.evaluate(() => !document.querySelector('[contenteditable]')));
    const wrapped = menu?.textSelection && applyDirectEdit(FIXTURE, menu.textSelection.element,
      { wrapLink: { text: menu.textSelection.text, occurrence: menu.textSelection.occurrence, href: 'speed.html' } });
    check('and linked in the source', wrapped?.ok && /Loads in a <a href="speed\.html"[^>]*>blink<\/a>\./.test(wrapped.code), wrapped?.reason);

    // A second highlight in a paragraph that has links, recorded the way a
    // drag up to a link records it: ending on the <p>, not in the text.
    await fresh();
    const hello = await wordBox('.hero-copy', 'Hello');
    await page.mouse.dblclick(hello.x, hello.y);
    await page.waitForTimeout(150);
    await frame.evaluate(() => {
      const p = document.querySelector('.hero-copy');
      const r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p, 1);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    });
    const [nextToLink] = await rightClick(hello.x, hello.y);
    check('a highlight ending on its paragraph, beside a link, is still offered',
      nextToLink?.textSelection?.text === 'Hello there.' && nextToLink?.textSelection?.occurrence === 0, JSON.stringify(nextToLink?.textSelection && { t: nextToLink.textSelection.text, u: nextToLink.textSelection.unsupported }));

    // In a text session, a highlight that can't be linked still opens the menu (with the reason).
    await page.mouse.click(5, 650);
    await page.waitForTimeout(80);
    const lede0 = await wordBox('p.lede', 'We');
    await page.mouse.dblclick(lede0.x, lede0.y);
    await page.waitForTimeout(150);
    await frame.evaluate(() => {
      const p = document.querySelector('p.lede');
      const r = document.createRange(); r.setStart(p.firstChild, 0); r.setEnd(p.lastChild, 3);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    });
    const [inSession] = await rightClick(lede0.x, lede0.y);
    check('in a text session, a highlight across bold text opens the menu with the reason', inSession?.textSelection?.unsupported === true, JSON.stringify(inSession?.textSelection));
    await frame.evaluate(() => getSelection().removeAllRanges());

    // Across markup ("really" sits in <strong>): offered, but explained, not applied.
    const lede = await frame.evaluate(() => {
      const p = document.querySelector('p.lede');
      const r = document.createRange(); r.setStart(p.firstChild, 3); r.setEnd(p.lastChild, 3);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
      const b = r.getClientRects()[0];
      return { x: b.left + 4, y: b.top + b.height / 2 };
    });
    const [across] = await rightClick(lede.x, lede.y);
    check('a highlight across bold text is reported as unsupported', across?.textSelection?.unsupported === true, JSON.stringify(across?.textSelection));
    await frame.evaluate(() => getSelection().removeAllRanges());
    const h2 = await rectOf('#features h2');
    const [none] = await rightClick(h2.left + 10, h2.top + 6);
    check('no highlight, no Add link', none?.textSelection === null, JSON.stringify(none?.textSelection));
  }

  // --- parent clears the spot; scrolling dismisses -----------------------------
  await fresh();
  {
    const p = await rectOf('p.lede');
    await rightClick(p.left + 10, p.top + 4);
    await page.evaluate(() => window.__send('insert-clear', {}));
    await page.waitForTimeout(50);
    check('insert-clear removes the line', (await lines()).length === 0);
    await page.mouse.click(p.left + 10, p.top + 4, { button: 'right' });
    await page.waitForTimeout(50);
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(150);
    check('scrolling the page dismisses the menu', (await page.evaluate(() => window.__dismissed)) === 1);
    check('and removes the line', (await lines()).length === 0);
  }

  // --- turning editing off: the browser's own menu is back ---------------------
  await fresh({ editing: false });
  {
    const h2 = await rectOf('#features h2');
    await frame.evaluate(() => {
      window.__prevented = null;
      document.addEventListener('contextmenu', (e) => setTimeout(() => { window.__prevented = e.defaultPrevented; }, 0), { once: true });
    });
    const menus = await rightClick(h2.left + 30, h2.top + 4);
    check('no insert menu while editing is off', menus.length === 0, `${menus.length}`);
    check('the browser menu is not blocked', (await frame.evaluate(() => window.__prevented)) === false);
  }

  // --- generated embeds: the aspect box around the player is what's sized ----
  const WRAPPED = {
    'an absolute-fill box': '<div style="position: relative; width: 100%; aspect-ratio: 16 / 9;">\n    <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" style="position: absolute; inset: 0; width: 100%; height: 100%; border: 0;"></iframe>\n  </div>',
    'a padding-trick box': '<div style="position: relative; height: 0; padding-bottom: 56.25%;">\n    <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; border: 0;"></iframe>\n  </div>',
  };
  const renderEditing = async (code) => {
    const injected = injectPreviewBridge(code, { touchEnabled: false });
    await page.evaluate((t) => { window.__token = t; window.__menus = []; }, injected.token);
    await page.evaluate((h) => window.__setSrc(h), injected.srcDoc);
    await page.waitForTimeout(50);
    frame = page.frames().find((x) => x !== page.mainFrame());
    await frame.waitForSelector('#v iframe[data-ab-yt]', { timeout: 10000 });
    await setEditing(true);
    return rectOf('#v iframe');
  };
  for (const [name, box] of Object.entries(WRAPPED)) {
    const code = `<!DOCTYPE html><html><body style="margin:0">\n<section id="v" style="padding: 32px;">\n  <h2>Watch</h2>\n  ${box}\n  <p>After</p>\n</section>\n</body></html>`;
    const before = await renderEditing(code);
    const [vm] = await rightClick(before.left + 40, before.top + 30);
    check(`${name}: the menu's subject is the box`, vm?.element?.tag === 'div' && Boolean(vm?.video), JSON.stringify(vm && { tag: vm.element?.tag, video: vm.video }));
    const resized = vm?.element && applyDirectEdit(code, vm.element, { videoSize: { size: 'small', clearPadding: vm.video?.paddingTrick } });
    check(`${name}: Small applies`, resized?.ok, resized?.reason);
    if (resized?.ok) {
      const after = await renderEditing(resized.code);
      check(`${name}: the player renders 320 x 180`, Math.round(after.width) === 320 && Math.round(after.height) === 180, JSON.stringify(after));
    }
  }
} finally {
  await browser.close();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall insert-menu checks passed');
process.exitCode = failures ? 1 : 0;
