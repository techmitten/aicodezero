// Headless-browser test for the chat input's preview screenshot
// (previewBridge/screenshot.js + rasterizeDomSnapshot in lib/attachments.js):
// a page scrolled down whose html/body set overflow-x:hidden (common in
// generated websites) used to capture as a blank white image, because in the
// snapshot's SVG html/body become one-viewport-tall clip boxes and the scroll
// offset moved the whole page out of them.
//
//   npx playwright install chromium   # once
//   node testing/testScreenshotScrolled.mjs
//
// Same sandboxed-iframe shape as the app (sandbox without allow-same-origin).

import { readFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { injectPreviewBridge, BRIDGE_CHANNEL, BRIDGE_PROTOCOL_VERSION } from '../src/previewBridge.js';

// attachments.js has no imports, so its source runs as a classic script once
// its exports are turned into globals.
const attachmentsSource = readFileSync(new URL('../src/lib/attachments.js', import.meta.url), 'utf8')
  .replace(/^export const (\w+)/gm, 'window.$1');

const sections = Array.from({ length: 15 }, (_, i) =>
  `<section style="height:600px;background:hsl(${i * 30},60%,50%)"><h1>Section ${i}</h1></section>`).join('');

const CASES = [
  { name: 'plain page, scrolled', style: 'body{margin:0}', body: sections, scrollY: 3000 },
  { name: 'html,body overflow-x:hidden, scrolled', style: 'html,body{overflow-x:hidden;margin:0}', body: sections, scrollY: 3000 },
  { name: 'body overflow-x:hidden only, scrolled', style: 'body{overflow-x:hidden;margin:0}', body: sections, scrollY: 3000 },
  { name: 'html,body overflow-x:hidden, at top', style: 'html,body{overflow-x:hidden;margin:0}', body: sections, scrollY: 0 },
  { name: 'inner scrolling panel', style: 'html,body{height:100%;margin:0;overflow:hidden}main{height:100%;overflow:auto}', body: `<main>${sections}</main>`, scrollY: 0 },
];

const browser = await chromium.launch();
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await page.setContent('<!DOCTYPE html><html><body style="margin:0"></body></html>');
  await page.addScriptTag({ content: attachmentsSource });

  for (const c of CASES) {
    const { srcDoc, token } = injectPreviewBridge(
      `<!DOCTYPE html><html><head><style>${c.style}</style></head><body>${c.body}</body></html>`, {});
    const result = await page.evaluate(async ({ srcDoc, token, scrollY, channel, version }) => {
      const f = document.createElement('iframe');
      f.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
      f.style.cssText = 'width:800px;height:600px;border:0;display:block';
      document.body.appendChild(f);
      const loaded = new Promise((res) => f.addEventListener('load', res, { once: true }));
      f.srcdoc = srcDoc;
      await loaded;
      const send = (type, payload) => f.contentWindow.postMessage({ __orion: channel, v: version, token, type, payload }, '*');
      send('restore-scroll', { x: 0, y: scrollY });
      await new Promise((res) => setTimeout(res, 150));
      const snapshot = await new Promise((resolve, reject) => {
        const onMessage = (e) => {
          if (!e.data || e.data.token !== token) return;
          if (e.data.type === 'dom-snapshot') { window.removeEventListener('message', onMessage); resolve(e.data.payload); }
          if (e.data.type === 'screenshot-error') { window.removeEventListener('message', onMessage); reject(new Error(e.data.payload.message)); }
        };
        window.addEventListener('message', onMessage);
        send('capture-screenshot', { requestId: 'shot' });
      });
      const dataUrl = await window.rasterizeDomSnapshot(snapshot);
      f.remove();
      const img = new Image();
      img.src = dataUrl;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let painted = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 250 || d[i + 1] < 250 || d[i + 2] < 250) painted++;
      return { scrollY: snapshot.scrollY, painted: painted / (d.length / 4) };
    }, { srcDoc, token, scrollY: c.scrollY, channel: BRIDGE_CHANNEL, version: BRIDGE_PROTOCOL_VERSION });

    check(`${c.name}: frame scrolled as asked`, result.scrollY === c.scrollY, `scrollY=${result.scrollY}`);
    // Sections fill the viewport apart from the heading margins between them.
    check(`${c.name}: capture is not blank`, result.painted > 0.8, `${(result.painted * 100).toFixed(1)}% painted`);
  }
} finally {
  await browser.close();
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
