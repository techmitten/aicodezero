// Headless-browser test for Report image in the preview
// (previewBridge/aiImageReport.js): a right-click (a long press on a phone)
// on an AI-made image posts 'report-ai-image' with the image as a 512×512
// JPEG; other images keep the browser's menu; in edit mode the image menu
// carries the same data as `aiImage`.
//
//   npx playwright install chromium   # once
//   node testing/testAiImageReportPreview.mjs
//
// Same sandboxed-iframe shape as the app (sandbox without allow-same-origin).

import { chromium } from '@playwright/test';
import { injectPreviewBridge } from '../src/previewBridge.js';
import { previewReportRequest } from '../src/lib/aiImageReport.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const FIXTURE = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>Report probe</title>
<style>body{margin:0} img{display:block;width:200px;height:100px;margin:10px}</style></head>
<body>
  <img id="ai" src="images/ai-fox.png" alt="A red fox">
  <img id="own" src="images/team.png" alt="Our team">
  <img id="made" alt="Made at run time">
  <img id="pub" src="https://media.pollinations.ai/abc123" alt="A stored Pollinations image">
  <script>
    // Stands in for Pollinations.image(), which registers its object URLs.
    var c = document.createElement('canvas'); c.width = 300; c.height = 150;
    var x = c.getContext('2d'); x.fillStyle = '#c00'; x.fillRect(0, 0, 300, 150);
    c.toBlob(function (b) {
      var u = URL.createObjectURL(b);
      (window.__aicodezeroAiImages = window.__aicodezeroAiImages || {})[u] = 1;
      document.getElementById('made').src = u;
    });
  </script>
</body></html>`;

const gallery = {
  images: [
    { name: 'ai-fox.png', hash: 'a'.repeat(64), type: 'image/png', ai: true },
    { name: 'team.png', hash: 'b'.repeat(64), type: 'image/png' },
  ],
  toUrl: () => PNG,
};

const browser = await chromium.launch();
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.setContent(`<!DOCTYPE html><html><body style="margin:0">
<iframe id="f" sandbox="allow-scripts allow-forms allow-popups" style="width:800px;height:600px;border:0;display:block"></iframe>
<script>
  window.__token = null;
  window.__msgs = [];
  window.addEventListener('message', (e) => {
    if (e.data && (e.data.type === 'report-ai-image' || e.data.type === 'insert-menu')) window.__msgs.push({ type: e.data.type, payload: e.data.payload });
  });
  window.__send = (type, payload) => document.getElementById('f').contentWindow.postMessage(
    { __orion: 'orion-preview-bridge', v: 1, token: window.__token, type, payload }, '*');
  window.__setSrc = (html) => { document.getElementById('f').srcdoc = html; };
  window.__size = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve([i.naturalWidth, i.naturalHeight]); i.onerror = () => resolve(null); i.src = src; });
</script></body></html>`);

  const injected = injectPreviewBridge(FIXTURE, { gallery });
  check('AI My images URL is tagged', injected.srcDoc.includes(`${PNG}#aicodezero-ai`));
  check('other My images URL is not', injected.srcDoc.includes(`src="${PNG}" alt="Our team"`));
  await page.evaluate((t) => { window.__token = t; }, injected.token);
  await page.evaluate((h) => window.__setSrc(h), injected.srcDoc);
  await page.waitForTimeout(100);
  const frame = page.frames().find((x) => x !== page.mainFrame());
  await frame.waitForFunction(() => document.getElementById('made').complete && document.getElementById('made').naturalWidth > 0, null, { timeout: 10000 });

  const centre = (id) => frame.evaluate((s) => {
    const r = document.getElementById(s).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, id);
  const rightClick = async (id) => {
    await page.evaluate(() => { window.__msgs = []; });
    // Records whether the bridge took the event (the native menu would be suppressed).
    await frame.evaluate(() => {
      window.__prevented = null;
      window.addEventListener('contextmenu', (e) => { window.__prevented = e.defaultPrevented; }, { once: true });
    });
    const p = await centre(id);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.waitForTimeout(150);
    return { msgs: await page.evaluate(() => window.__msgs.splice(0)), prevented: await frame.evaluate(() => window.__prevented) };
  };

  for (const id of ['ai', 'made']) {
    const { msgs, prevented } = await rightClick(id);
    const report = msgs.find((m) => m.type === 'report-ai-image');
    check(`#${id}: right-click posts report-ai-image`, Boolean(report));
    check(`#${id}: browser menu suppressed`, prevented === true);
    const size = report ? await page.evaluate((s) => window.__size(s), report.payload.image) : null;
    check(`#${id}: image is a 512×512 JPEG`, Boolean(report && /^data:image\/jpeg;base64,/.test(report.payload.image) && size && size[0] === 512 && size[1] === 512), JSON.stringify(size));
    check(`#${id}: passes the parent's filter`, Boolean(report && previewReportRequest(report.payload)?.image));
  }
  const ai = await rightClick('ai');
  check('alt text comes along as the prompt', previewReportRequest(ai.msgs[0]?.payload)?.prompt === 'A red fox');

  const pub = await rightClick('pub');
  const pubReport = pub.msgs.find((m) => m.type === 'report-ai-image')?.payload;
  check('Pollinations image: posts its public URL', pubReport?.url === 'https://media.pollinations.ai/abc123');
  check('Pollinations image: no base64 copy', pubReport?.image === '');
  check('Pollinations image: parent keeps URL only', JSON.stringify(previewReportRequest(pubReport)) === JSON.stringify({ source: 'preview', url: 'https://media.pollinations.ai/abc123', provider: 'Pollinations', prompt: 'A stored Pollinations image' }));

  const own = await rightClick('own');
  check('user photo: no report', own.msgs.length === 0);
  check('user photo: browser menu kept', own.prevented === false);

  // Edit mode with the website image menu: the menu carries aiImage instead.
  await page.evaluate(() => window.__send('set-editing', { enabled: true, imageContextMenu: true }));
  await page.waitForTimeout(100);
  const edit = await rightClick('ai');
  const menu = edit.msgs.find((m) => m.type === 'insert-menu');
  check('edit mode: no separate report message', !edit.msgs.some((m) => m.type === 'report-ai-image'));
  check('edit mode: image menu carries aiImage', Boolean(menu && previewReportRequest(menu.payload.aiImage)?.image));
  const editOwn = await rightClick('own');
  const ownMenu = editOwn.msgs.find((m) => m.type === 'insert-menu');
  check('edit mode: user photo has no aiImage', Boolean(ownMenu) && ownMenu.payload.aiImage === null);
} finally {
  await browser.close();
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
