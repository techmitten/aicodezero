import { chromium } from 'playwright';
const b = await chromium.launch();
for (const [w,h,t] of [[1440,900,'dark'],[2560,1440,'dark'],[1280,720,'dark'],[1440,900,'light'],[700,900,'dark'],[390,844,'dark']]) {
try {
const p = await b.newPage({ viewport: { width: w, height: h } });
await p.goto('http://127.0.0.1:5175/');
await p.waitForSelector('.welcome-headline', { state: 'attached', timeout: 20000 });
await p.evaluate((t) => document.documentElement.classList.toggle('dark', t === 'dark'), t);
await p.waitForTimeout(1800);
await p.screenshot({ path: `/tmp/claude-1000/s/025772909818/scratchpad/hl-${w}-${t}.png` });
await p.close();
} catch (e) { console.log(w, t, e.message.split('\n')[0]); }
}
await b.close();
