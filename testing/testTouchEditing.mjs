// Touchscreen click-to-edit: a long press opens the edit menu (Safari sends
// no contextmenu for one, so the bridge times it), the selected element's
// move handle drags it with a finger, and select mode makes taps add or
// remove elements as Shift+click does.
//   node testing/testTouchEditing.mjs
import { chromium } from '@playwright/test';
import { injectPreviewBridge } from '../src/previewBridge.js';

const FIXTURE = `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font:18px sans-serif}section{padding:20px}img{display:block;width:200px;height:120px;background:#ccc;margin:90px 20px 20px}p{margin:20px}</style></head><body>
<section id="s"><img id="a" alt="A" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><p id="p1">First paragraph of text.</p><img id="b" alt="B" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><p id="p2">Second paragraph.</p></section></body></html>`;

const { srcDoc, token } = injectPreviewBridge(FIXTURE, { touchEnabled: false, aiEnabled: false });
const browser = await chromium.launch();
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` ${detail}` : ''}`); };
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0">
<iframe id="f" sandbox="allow-scripts allow-forms allow-popups" style="width:390px;height:760px;border:0"></iframe>
<script>window.__token=null;window.__msgs=[];
window.addEventListener('message',e=>{if(e.data&&e.data.type)window.__msgs.push({type:e.data.type,payload:e.data.payload});});
window.__send=(type,payload)=>document.getElementById('f').contentWindow.postMessage({__orion:'orion-preview-bridge',v:1,token:window.__token,type,payload},'*');
window.__setSrc=h=>{document.getElementById('f').srcdoc=h};</script></body></html>`);
  await page.evaluate((t) => { window.__token = t; }, token);
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const longPress = async (x, y, ms = 800) => { await touch('touchStart', x, y); await page.waitForTimeout(ms); await touch('touchEnd', x, y); };
  const msgs = (type) => page.evaluate((t) => window.__msgs.filter((m) => m.type === t), type);
  const clear = () => page.evaluate(() => { window.__msgs = []; });
  let frame;
  const load = async (editing = true) => {
    await page.evaluate((h) => window.__setSrc(h), srcDoc);
    await page.waitForTimeout(300);
    frame = page.frames().find((x) => x !== page.mainFrame());
    await frame.waitForSelector('#p2');
    if (editing) await page.evaluate(() => window.__send('set-editing', { enabled: true, drag: true }));
    await page.waitForTimeout(100);
    await clear();
  };
  const center = async (sel) => { const b = await frame.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };

  // 1. Long press opens the edit menu, once, flagged as touch, and the tap it
  // ends in selects nothing.
  await load();
  const [ax, ay] = await center('#a');
  await longPress(ax, ay);
  await page.waitForTimeout(300);
  const menus = await msgs('insert-menu');
  check('long press opens one menu', menus.length === 1, `(${menus.length})`);
  check('menu is flagged as touch', menus[0]?.payload?.touch === true);
  check('menu subject is the image', menus[0]?.payload?.element?.tag === 'img');
  check('no selection from the release', (await msgs('element-selected')).length === 0);

  // 2. A swipe never opens the menu.
  await load();
  await touch('touchStart', ax, ay);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', ax, ay - i * 10); await page.waitForTimeout(80); }
  await touch('touchEnd', ax, ay - 80);
  await page.waitForTimeout(300);
  check('swipe opens no menu', (await msgs('insert-menu')).length === 0);

  // 3. Editing off: a long press on a plain image does nothing of ours.
  await load(false);
  await longPress(ax, ay);
  await page.waitForTimeout(200);
  check('editing off: no menu', (await msgs('insert-menu')).length === 0 && (await msgs('report-ai-image')).length === 0);

  // 4. Tap an image: the move handle shows; dragging it moves the image.
  await load();
  const [bx, by] = await center('#b');
  await page.touchscreen.tap(bx, by);
  await page.waitForTimeout(300);
  check('tap selects', (await msgs('element-selected')).some((m) => m.payload?.tag === 'img'));
  const handle = await frame.evaluate(() => {
    const h = document.querySelector('[data-orion-move-handle]');
    if (!h) return null;
    const r = h.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  check('move handle shows after a tap', !!handle);
  if (handle) {
    const [px, py] = await center('#p1');
    await touch('touchStart', handle.x, handle.y);
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', handle.x + ((px - handle.x) * i) / steps, handle.y + ((py - 40 - handle.y) * i) / steps);
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(150);
    await touch('touchEnd', px, py - 40);
    await page.waitForTimeout(300);
    const drops = await msgs('element-drop');
    check('handle drag drops the image', drops.length === 1 && drops[0].payload?.element?.tag === 'img', JSON.stringify(drops[0]?.payload?.target?.tag || null));
    check('handle drag opens no menu', (await msgs('insert-menu')).length === 0);
  }

  // 5. A mouse never sees the handle.
  await load();
  await page.mouse.click(bx, by);
  await page.waitForTimeout(200);
  check('no handle after a mouse click', !(await frame.evaluate(() => !!document.querySelector('[data-orion-move-handle]'))));

  // 6. Select mode: taps add and remove elements.
  await load();
  await page.touchscreen.tap(ax, ay);
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__send('set-multi-select', { on: true }));
  await page.waitForTimeout(100);
  check('select mode reported on', (await msgs('multi-select-changed')).at(-1)?.payload?.on === true);
  await page.touchscreen.tap(bx, by);
  await page.waitForTimeout(200);
  let groups = await msgs('elements-selected');
  check('second tap makes a group of two', groups.at(-1)?.payload?.elements?.length === 2);
  const [p2x, p2y] = await center('#p2');
  await page.touchscreen.tap(p2x, p2y);
  await page.waitForTimeout(200);
  groups = await msgs('elements-selected');
  check('text tap adds instead of typing', groups.at(-1)?.payload?.elements?.length === 3 && !(await frame.evaluate(() => !!document.querySelector('[contenteditable]'))));
  await page.touchscreen.tap(bx, by);
  await page.waitForTimeout(200);
  groups = await msgs('elements-selected');
  check('tapping a picked one takes it out', groups.at(-1)?.payload?.elements?.length === 2);
  await page.evaluate(() => window.__send('deselect', {}));
  await page.waitForTimeout(150);
  check('clearing the selection ends select mode', (await msgs('multi-select-changed')).at(-1)?.payload?.on === false);

  // 7. The menu's Select starts select mode with what was pressed.
  await load();
  await longPress(ax, ay);
  await page.waitForTimeout(200);
  await page.evaluate(() => window.__send('insert-select', {}));
  await page.waitForTimeout(150);
  check('menu Select turns select mode on', (await msgs('multi-select-changed')).at(-1)?.payload?.on === true);
  check('menu Select picks the pressed image', (await msgs('element-selected')).at(-1)?.payload?.tag === 'img');
  await page.touchscreen.tap(bx, by);
  await page.waitForTimeout(200);
  check('then a tap adds to it', (await msgs('elements-selected')).at(-1)?.payload?.elements?.length === 2);

  // 8. A long press inside text being typed keeps the browser's own behaviour.
  await load();
  const [p1x, p1y] = await center('#p1');
  await page.touchscreen.tap(p1x, p1y);
  await page.waitForTimeout(300);
  check('tap on text starts typing', await frame.evaluate(() => document.querySelector('#p1').hasAttribute('contenteditable')));
  await clear();
  await longPress(p1x, p1y);
  await page.waitForTimeout(200);
  check('long press in typed text: at most the browser\'s own menu', (await msgs('insert-menu')).length <= 1);
  check('still typing after it', await frame.evaluate(() => document.querySelector('#p1').hasAttribute('contenteditable')));

  // 9. Safari: the browser sends no contextmenu for a long press at all.
  const blocker = '<script>window.addEventListener("contextmenu",function(e){if(e.isTrusted){e.stopImmediatePropagation();e.preventDefault();}},true);<' + '/script>';
  await page.evaluate((h) => window.__setSrc(h), srcDoc.replace('<script', blocker + '<script'));
  await page.waitForTimeout(300);
  frame = page.frames().find((x) => x !== page.mainFrame());
  await frame.waitForSelector('#p2');
  await page.evaluate(() => window.__send('set-editing', { enabled: true, drag: true }));
  await page.waitForTimeout(100);
  await clear();
  await longPress(ax, ay);
  await page.waitForTimeout(300);
  check('no native contextmenu: the bridge opens the menu', (await msgs('insert-menu')).length === 1);
} finally {
  await browser.close();
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
