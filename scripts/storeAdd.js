// Adds a submitted project to the App Store as a pending entry, for the AI Code Zero
// team to review before anything is published.
//
//   npm run store:add -- --url https://my-game.surge.sh --name "My Game" \
//     --kind game --author "Sam" --category "Arcade game" \
//     --icon icon.png [--slug my-game] [--description "…"]
//
// It copies the published site into store/apps/<slug>/ (the start page, the
// other pages and files on the same site it links to; CDN links are left as
// they are), takes a 1280x800 screenshot, makes the 192 and 512 px icons
// from --icon, adds the app's domain to
// wrangler.apps.jsonc and a "pending" entry to store/catalog.json.
//
// Then: try the copy (npm run store:preview), write longDescription and
// features, set "status" to "approved", commit and push. Nothing is
// published before that.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SLUG_RE, STORE_KINDS } from '../src/lib/store/catalog.js';
import { normalizeProjectUrl } from '../src/lib/store/submit.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const MAX_FILES = 80;
const MAX_BYTES = 25 * 1024 * 1024;
const MARKER = '    // store:add inserts app domains above this line';

const fail = (message) => {
  console.error(`store:add: ${message}`);
  process.exit(1);
};

export const slugify = (name) => name.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '');

// Where a same-site URL is saved inside the app folder, or '' to skip it.
export function localPath(url, isHtml) {
  let path = decodeURIComponent(url.pathname);
  if (path.split('/').some((part) => part === '..' || part.startsWith('.'))) return '';
  if (path.endsWith('/')) path += 'index.html';
  else if (isHtml && !/\.html?$/i.test(path)) path += '.html';
  return path.replace(/^\/+/, '');
}

// Same-site links in a page or stylesheet.
export function linksIn(text, base) {
  const found = new Set();
  const patterns = [/\b(?:href|src|poster|data-src)\s*=\s*["']([^"'#]+)/gi, /url\(\s*["']?([^"')#]+)/gi, /\bsrcset\s*=\s*["']([^"']+)/gi];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const values = pattern.source.includes('srcset') ? match[1].split(',').map((part) => part.trim().split(/\s+/)[0]) : [match[1]];
      for (const value of values) {
        if (!value || /^(?:data|blob|javascript|mailto|tel):/i.test(value)) continue;
        try {
          const url = new URL(value, base);
          if (url.origin === base.origin) {
            url.hash = '';
            url.search = '';
            found.add(url.href);
          }
        } catch { /* not a URL */ }
      }
    }
  }
  return [...found];
}

async function mirror(start, dir) {
  const origin = new URL(start).origin;
  const queue = [start];
  const seen = new Set(queue);
  let files = 0;
  let bytes = 0;
  while (queue.length) {
    const href = queue.shift();
    const response = await fetch(href, { redirect: 'follow', headers: { 'user-agent': 'AICodeZero-AppStore/1' } });
    if (!response.ok) {
      if (href === start) throw new Error(`${href} answered ${response.status}`);
      console.warn(`  skipped ${href} (${response.status})`);
      continue;
    }
    const type = response.headers.get('content-type') || '';
    const isHtml = type.includes('text/html');
    const url = new URL(href);
    const path = href === start ? 'index.html' : localPath(url, isHtml);
    if (!path) continue;
    const body = Buffer.from(await response.arrayBuffer());
    files += 1;
    bytes += body.length;
    if (files > MAX_FILES || bytes > MAX_BYTES) throw new Error(`the site is larger than ${MAX_FILES} files or ${MAX_BYTES / 1024 / 1024} MB`);
    let out = body;
    if (isHtml || type.includes('text/css')) {
      // Links to the site's own address become root-relative, so the copy
      // works on its new domain.
      const text = body.toString('utf8');
      for (const link of linksIn(text, url)) {
        if (!seen.has(link)) {
          seen.add(link);
          queue.push(link);
        }
      }
      out = Buffer.from(text.split(`${origin}/`).join('/'));
    }
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, out);
    console.log(`  ${path} (${(body.length / 1024).toFixed(0)} KB)`);
  }
}

// The icon every app needs: a square PNG, SVG, WebP or JPEG of at least
// 512 px, drawn for the app (never a cropped screenshot). It fills the whole
// square; the device rounds or masks the corners itself.
const ICON_RE = /\.(?:png|svg|webp|jpe?g)$/i;
const MIN_ICON_SIZE = 512;

// The screenshot and icons, with the Playwright Chromium the tests use.
async function captureMedia(url, dir, iconPath) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(url, { waitUntil: 'load', timeout: 45_000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(dir, 'screenshot-1.png') });
    // A data URL: a blank page can't load file:// images.
    const mime = { png: 'image/png', svg: 'image/svg+xml', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' }[iconPath.split('.').pop().toLowerCase()];
    const source = `data:${mime};base64,${readFileSync(iconPath).toString('base64')}`;
    const check = await browser.newPage();
    await check.setContent(`<img src="${source}">`);
    await check.waitForFunction(() => document.images[0]?.complete);
    const { width, height } = await check.evaluate(() => ({ width: document.images[0].naturalWidth, height: document.images[0].naturalHeight }));
    await check.close();
    const isSvg = /\.svg$/i.test(iconPath);
    if (!width || !height) throw new Error(`${iconPath} couldn't be read as an image`);
    if (width !== height) throw new Error(`the icon must be square; ${iconPath} is ${width}x${height}`);
    if (!isSvg && width < MIN_ICON_SIZE) throw new Error(`the icon must be at least ${MIN_ICON_SIZE}x${MIN_ICON_SIZE}; ${iconPath} is ${width}x${height}`);
    for (const size of [192, 512]) {
      const iconPage = await browser.newPage({ viewport: { width: size, height: size } });
      await iconPage.setContent(`<style>html,body{margin:0}img{width:${size}px;height:${size}px;object-fit:cover;display:block}</style><img src="${source}">`);
      await iconPage.waitForFunction(() => document.images[0]?.complete);
      await iconPage.screenshot({ path: join(dir, `icon-${size}.png`), omitBackground: true });
      await iconPage.close();
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      url: { type: 'string' }, name: { type: 'string' }, slug: { type: 'string' }, kind: { type: 'string' },
      author: { type: 'string' }, category: { type: 'string' }, description: { type: 'string' }, icon: { type: 'string' },
    },
  });
  const url = normalizeProjectUrl(values.url || '');
  if (!url) fail('--url must be the public https address of the published project');
  if (!values.name?.trim()) fail('--name is required');
  if (!STORE_KINDS.includes(values.kind)) fail(`--kind must be one of ${STORE_KINDS.join(', ')}`);
  if (!values.author?.trim()) fail('--author is required (the name to credit)');
  if (!values.category?.trim()) fail('--category is required, e.g. "Arcade game" or "Bakery"');
  const slug = values.slug || slugify(values.name);
  if (!SLUG_RE.test(slug)) fail(`"${slug}" can't be a subdomain: use --slug with lowercase letters, digits and dashes`);
  if (!values.icon) fail(`--icon is required: a square icon of at least ${MIN_ICON_SIZE} px made for the app (PNG, SVG, WebP or JPEG)`);
  if (!ICON_RE.test(values.icon)) fail('--icon must be a PNG, SVG, WebP or JPEG file');
  if (!existsSync(values.icon)) fail(`no icon at ${values.icon}`);

  const catalogPath = join(REPO, 'store', 'catalog.json');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  if (catalog.some((entry) => entry.slug === slug)) fail(`${slug} is already in store/catalog.json`);
  const dir = join(REPO, 'store', 'apps', slug);
  if (existsSync(dir)) fail(`store/apps/${slug} already exists`);
  mkdirSync(dir, { recursive: true });

  try {
    console.log(`Copying ${url} into store/apps/${slug}/`);
    await mirror(url, dir);
    console.log('Taking the screenshot and making the icons…');
    await captureMedia(url, dir, values.icon);
  } catch (err) {
    // Nothing half-made is left behind.
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }

  const description = (values.description || '').trim();
  catalog.push({
    slug,
    status: 'pending',
    name: values.name.trim(),
    author: values.author.trim(),
    kind: values.kind,
    category: values.category.trim(),
    description: description.slice(0, 300) || 'TODO: one or two sentences for the card.',
    longDescription: description || 'TODO: the full description for the app page.',
    features: [],
    screenshots: ['screenshot-1.png'],
    background: '#0b0b0d',
    themeColor: '#0b0b0d',
    version: '1.0',
    updatedAt: new Date().toISOString().slice(0, 10),
    sourceUrl: url,
  });
  writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`);

  const wranglerPath = join(REPO, 'wrangler.apps.jsonc');
  const wrangler = readFileSync(wranglerPath, 'utf8');
  if (!wrangler.includes(MARKER)) fail('the marker line is missing from wrangler.apps.jsonc; add the domain by hand');
  writeFileSync(wranglerPath, wrangler.replace(MARKER, `    { "pattern": "${slug}.apps.aicodezero.com", "custom_domain": true },\n${MARKER}`));

  console.log(`
Added ${slug} as pending. To approve it:
  1. Try it: npm run store:preview, then open http://${slug}.localhost:8790/
  2. In store/catalog.json, write longDescription and features, set the colors,
     and set "status" to "approved".
  3. Commit and push. It goes live at https://${slug}.apps.aicodezero.com/`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => fail(err?.message || String(err)));
}
