// Run: node testing/testPreviewGoogleAnalytics.js
// The preview copy doesn't load Google's gtag.js (the Google Analytics
// extension's tag), so previews aren't counted; the stored page keeps it.
import assert from 'node:assert/strict';
import { injectPreviewBridge } from '../src/previewBridge.js';
import { embedSnippet } from '../src/lib/connectors.js';

const tag = embedSnippet('googleAnalytics', 'G-AB12CD34EF');
const page = `<!DOCTYPE html><html><head>${tag}</head><body><script>
var s = document.createElement('script'); s.src = 'https://www.googletagmanager.com/gtag/js?id=GT-P8QXYZ1'; document.head.appendChild(s);
</script></body></html>`;
const { srcDoc } = injectPreviewBridge(page);
assert.ok(!srcDoc.includes('googletagmanager.com'), 'gtag.js is not loaded in the preview');
assert.ok(srcDoc.includes('src="data:text/javascript,//gtag.js%20is%20not%20loaded%20in%20the%20preview%20G-AB12CD34EF"'));
assert.ok(srcDoc.includes("gtag('config', 'G-AB12CD34EF');"), 'gtag() still queues in dataLayer');
assert.ok(page.includes('https://www.googletagmanager.com/gtag/js?id=G-AB12CD34EF'), 'the stored page is unchanged');
console.log('ok');
