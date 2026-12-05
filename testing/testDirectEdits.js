// Standalone test for the Website Studio's click-to-edit engine
// (src/lib/directEdits.js). Run directly with node -- no LLM, no DOM:
//
//   node testing/testDirectEdits.js
//
// The element payloads mirror what the preview bridge posts for an
// `element-selected` event (see the editing section of src/previewBridge.js).

import assert from 'node:assert';
import {
  applyDirectEdit, buildElementEditPrompt, buildElementsEditPrompt, buildSpotEditPrompt, copyElementSource, describeDirectEditFailure,
  locateElement, removeElements,
} from '../src/lib/directEdits.js';
import { sourceElementStarts, sourceFingerprint } from '../src/lib/sourcePositions.js';

const FIXTURE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Sunrise Bakery</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-stone-50 text-stone-900">
  <!-- @section: nav -->
  <nav class="fixed top-0 inset-x-0 bg-stone-900 text-white">
    <a href="/home" class="font-bold">Sunrise Bakery</a>
    <a href="/menu" class="hover:text-amber-300">Menu</a>
    <a href="#contact" class="rounded-full bg-amber-500 px-4 py-2 font-bold">Order Now</a>
  </nav>

  <!-- @section: hero -->
  <header class="min-h-screen flex items-center justify-center bg-[#1c1917]">
    <h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>
    <img src="https://images.unsplash.com/photo-bread" alt="Fresh sourdough loaves" class="rounded-2xl">
    <img src="https://images.unsplash.com/photo-shared" srcset="https://images.unsplash.com/photo-shared-2x 2x" alt="Shared kitchen">
  </header>

  <!-- @section: about -->
  <section class="py-24 bg-slate-900 text-white" style="background-image: url('https://images.unsplash.com/photo-flour')">
    <p>Baked in Bend since 2012 &amp; loved daily.</p>
  </section>

  <footer class="bg-stone-900 text-stone-300">
    <p>Duplicate text in footer</p>
    <p>Duplicate text in footer</p>
  </footer>
</body>
</html>`;

const el = (overrides = {}) => ({
  tag: 'div',
  role: 'container',
  text: '',
  textTruncated: false,
  attributes: {},
  backgroundColor: 'rgb(255, 255, 255)',
  backgroundImage: null,
  outerHTML: '',
  outerHTMLTruncated: false,
  parentTag: 'body',
  parentSelectable: true,
  childIndex: 0,
  ...overrides,
});

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok - ${name}`);
  } catch (err) {
    console.error(`  FAIL - ${name}`);
    console.error(`    ${err.message}`);
    process.exitCode = 1;
  }
};

console.log('applyDirectEdit:');

check('text change anchors on the element markup', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    outerHTML: '<h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Warm rolls, every evening' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<h1 class="text-5xl font-black text-white">Warm rolls, every evening<\/h1>/);
  assert.match(result.summary, /changed text/);
});

check('text change escapes HTML in the new value', () => {
  const unique = el({
    tag: 'a',
    role: 'link',
    text: 'Menu',
    attributes: { href: '/menu', class: 'hover:text-amber-300' },
    outerHTML: '<a href="/menu" class="hover:text-amber-300">Menu</a>',
  });
  const result = applyDirectEdit(FIXTURE, unique, { text: 'Cakes & <b>pastries</b>' });
  assert.ok(result.ok);
  assert.match(result.code, /Cakes &amp; &lt;b&gt;pastries&lt;\/b&gt;/);
});

check('text change falls back to a unique string when markup is unavailable', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    outerHTML: '', // bridge could not serialize (or caller stripped it)
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Fresh bread, every afternoon' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /Fresh bread, every afternoon/);
  assert.doesNotMatch(result.code, /every morning/);
});

check('text change refuses ambiguous strings', () => {
  const element = el({
    tag: 'p',
    role: 'text',
    text: 'Duplicate text in footer',
    outerHTML: '',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Unique now' });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'text-not-found'); // two matches -> not unique
});

const BRAND_FIXTURE = `<header>
  <a href="/"><span class="brand" style="opacity:1">Ray&rsquo;s Dental Clinic</span></a>
</header>
<footer>
  <a href="/"><span class="brand">
    Ray&rsquo;s Dental Clinic
  </span></a>
</footer>`;

check('text change survives attribute drift + entity spelling (live DOM != source)', () => {
  // Live DOM has JS-added inline style and a curly apostrophe from &rsquo;,
  // so outerHTML never matches; text repeats in header and footer.
  const element = el({
    tag: 'span',
    role: 'text',
    text: 'Ray\u2019s Dental Clinic',
    attributes: { class: 'brand' },
    outerHTML: '<span class="brand" style="opacity: 1; transform: none;">Ray\u2019s Dental Clinic</span>',
    textOrdinal: 1,
    textCount: 2,
  });
  const result = applyDirectEdit(BRAND_FIXTURE, element, { text: 'Ray\'s Dental' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<span class="brand" style="opacity:1">Ray&rsquo;s Dental Clinic<\/span>/);
  assert.match(result.code, /<span class="brand">\n {4}Ray's Dental\n {2}<\/span>/);
});

check('text scan refuses repeated text without an ordinal or distinguishing class', () => {
  const element = el({
    tag: 'span',
    role: 'text',
    text: 'Ray\u2019s Dental Clinic',
    attributes: { class: 'brand' },
    outerHTML: '',
  });
  const result = applyDirectEdit(BRAND_FIXTURE, element, { text: 'X' });
  assert.strictEqual(result.ok, false);
});

check('style change adds an inline style to an element without one', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    attributes: { class: 'text-5xl font-black text-white' },
    outerHTML: '<h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>',
  });
  const result = applyDirectEdit(FIXTURE, element, { style: { fontSize: '64px', fontWeight: '700' } });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<h1 class="text-5xl font-black text-white" style="font-size: 64px; font-weight: 700;">Fresh bread/);
  assert.match(result.summary, /changed font size to .*, weight to/);
});

check('style change merges into an existing style attribute and keeps url(;) values', () => {
  const html = '<p style="background:url(data:image/png;base64,AAA); color: red">Hi there</p>';
  const element = el({ tag: 'p', role: 'text', text: 'Hi there', attributes: { style: 'background:url(data:image/png;base64,AAA); color: red' }, outerHTML: html });
  const result = applyDirectEdit(`<body>${html}</body>`, element, { style: { color: '#112233', textAlign: 'center' } });
  assert.ok(result.ok, result.reason);
  assert.match(result.code, /style="background:url\(data:image\/png;base64,AAA\); color: #112233; text-align: center;"/);
  assert.doesNotMatch(result.code, /color: red/);
});

check('text + style apply together in one edit', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    outerHTML: '<h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Warm rolls', style: { fontStyle: 'italic' } });
  assert.ok(result.ok, result.reason);
  assert.match(result.code, /style="font-style: italic;">Warm rolls<\/h1>/);
});

check('choosing a catalog font also links its stylesheet once', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    outerHTML: '<h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>',
  });
  const style = { fontFamily: "'Playfair Display', Georgia, serif" };
  const result = applyDirectEdit(FIXTURE, element, { style });
  assert.ok(result.ok, result.reason);
  assert.match(result.code, /<link href="https:\/\/fonts\.googleapis\.com\/css2\?family=Playfair\+Display[^"]*" rel="stylesheet">\s*<\/head>/);
  assert.strictEqual((result.code.match(/family=Playfair\+Display/g) || []).length, 1);
  // Already linked -> no second link.
  const again = applyDirectEdit(result.code, { ...element, outerHTML: '<h1 class="text-5xl font-black text-white" style="font-family: \'Playfair Display\', Georgia, serif;">Fresh bread, every morning</h1>' }, { style: { fontFamily: "'Playfair Display', Georgia, serif", fontSize: '40px' } });
  assert.ok(again.ok, again.reason);
  assert.strictEqual((again.code.match(/family=Playfair\+Display/g) || []).length, 1);
});

check('style change on repeated markup uses the ordinal (attribute drift)', () => {
  const element = el({
    tag: 'span',
    role: 'text',
    text: 'Ray\u2019s Dental Clinic',
    attributes: { class: 'brand' },
    outerHTML: '<span class="brand" style="opacity: 1; transform: none;">Ray\u2019s Dental Clinic</span>',
    textOrdinal: 0,
    textCount: 2,
  });
  const result = applyDirectEdit(BRAND_FIXTURE, element, { style: { fontSize: '30px' } });
  assert.ok(result.ok, result.reason);
  assert.match(result.code, /<span class="brand" style="opacity:1; font-size: 30px;">Ray&rsquo;s/);
  assert.match(result.code, /<span class="brand">\n {4}Ray&rsquo;s/);
});

// In-place editing commits the element snapshot captured BEFORE the typing
// (original text = anchor) plus the new text as `changes.text` -- exactly
// the shape App.jsx's handleElementTextCommitted forwards.
check('in-place commit: multiline text (Enter) applies to the anchor as <br>', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    outerHTML: '<h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Fresh bread,\nbaked every night' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /Fresh bread,<br>baked every night/);
});

check('text change handles entity-encoded source text', () => {
  const element = el({
    tag: 'p',
    role: 'text',
    text: 'Baked in Bend since 2012 & loved daily.',
    outerHTML: '<p>Baked in Bend since 2012 &amp; loved daily.</p>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Baked in Bend since 1999.' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<p>Baked in Bend since 1999\.<\/p>/);
  assert.doesNotMatch(result.code, /since 2012/);
});

check('text change refuses ambiguous serialized markup', () => {
  const element = el({
    tag: 'p',
    role: 'text',
    text: 'Duplicate text in footer',
    outerHTML: '<p>Duplicate text in footer</p>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Unique now' });
  assert.strictEqual(result.ok, false);
  // Both the markup anchor and the raw string match twice -> refuse.
  assert.strictEqual(result.reason, 'text-not-found');
});

check('image src swap rewrites the attribute pair', () => {
  const element = el({
    tag: 'img',
    role: 'image',
    attributes: {
      src: 'https://images.unsplash.com/photo-bread',
      alt: 'Fresh sourdough loaves',
      class: 'rounded-2xl',
    },
  });
  const result = applyDirectEdit(FIXTURE, element, { src: 'https://images.unsplash.com/photo-rolls' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /src="https:\/\/images\.unsplash\.com\/photo-rolls"/);
  assert.doesNotMatch(result.code, /photo-bread"/);
});

check('image src swap removes a surviving srcset first', () => {
  const element = el({
    tag: 'img',
    role: 'image',
    attributes: {
      src: 'https://images.unsplash.com/photo-shared',
      srcset: 'https://images.unsplash.com/photo-shared-2x 2x',
    },
  });
  const result = applyDirectEdit(FIXTURE, element, { src: 'https://images.unsplash.com/photo-new' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.doesNotMatch(result.code, /srcset=/);
  assert.match(result.code, /src="https:\/\/images\.unsplash\.com\/photo-new"/);
});

check('imageSize writes width and height styles and clears stale aspect-ratio', () => {
  const html = '<body><img src="https://example.com/a.jpg" style="aspect-ratio: 16 / 9; border-radius: 8px;"></body>';
  const element = el({
    tag: 'img',
    role: 'image',
    attributes: { src: 'https://example.com/a.jpg', style: 'aspect-ratio: 16 / 9; border-radius: 8px;' },
    outerHTML: '<img src="https://example.com/a.jpg" style="aspect-ratio: 16 / 9; border-radius: 8px;">',
  });
  const result = applyDirectEdit(html, element, { imageSize: { width: 320, height: 180 } });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /border-radius: 8px; width: 320px; height: 180px;/);
  assert.doesNotMatch(result.code, /aspect-ratio/);
  assert.match(result.summary, /resized image to 320px × 180px/);
});

check('imageSize refuses non-positive or non-numeric sizes', () => {
  const element = el({
    tag: 'img',
    role: 'image',
    attributes: { src: 'https://images.unsplash.com/photo-bread' },
  });
  assert.strictEqual(applyDirectEdit(FIXTURE, element, { imageSize: { width: 0, height: 100 } }).ok, false);
  assert.strictEqual(applyDirectEdit(FIXTURE, element, { imageSize: { width: -50 } }).ok, false);
  assert.strictEqual(applyDirectEdit(FIXTURE, element, { imageSize: {} }).ok, false);
});

check('imageSize with containers expands both image and targeted duplicate container via source positions', () => {
  const html = `<!DOCTYPE html>
<html>
<body>
  <div class="card" style="width: 240px; height: 140px; overflow: hidden;">
    <img src="https://example.com/a.jpg" width="200" height="100">
  </div>
  <div class="card" style="width: 240px; height: 140px; overflow: hidden;">
    <img src="https://example.com/a.jpg" width="200" height="100">
  </div>
</body>
</html>`;
  const starts = sourceElementStarts(html);
  const fp = sourceFingerprint(html);
  const firstCardAt = html.indexOf('<div class="card"');
  const secondCardAt = html.indexOf('<div class="card"', firstCardAt + 1);
  const firstImgAt = html.indexOf('<img ');
  const secondImgAt = html.indexOf('<img ', firstImgAt + 1);
  assert.ok(secondCardAt > firstCardAt && secondImgAt > firstImgAt);

  const element = el({
    tag: 'img',
    role: 'image',
    srcId: starts.indexOf(secondImgAt),
    srcFingerprint: fp,
    attributes: { src: 'https://example.com/a.jpg', width: '200', height: '100' },
  });
  const container = el({
    tag: 'div',
    role: 'container',
    srcId: starts.indexOf(secondCardAt),
    srcFingerprint: fp,
    attributes: { class: 'card', style: 'width: 240px; height: 140px; overflow: hidden;' },
  });

  const result = applyDirectEdit(html, element, {
    imageSize: { width: 320, height: 180, maxWidth: 'none' },
    containers: [{ element: container, styles: { width: '320px', height: '180px' } }],
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);

  // First card & image must stay untouched; only the second card & image expand.
  const firstCardEnd = result.code.indexOf('</div>') + 6;
  const firstChunk = result.code.slice(0, firstCardEnd);
  const secondChunk = result.code.slice(firstCardEnd);
  assert.match(firstChunk, /width: 240px; height: 140px; overflow: hidden;/);
  assert.doesNotMatch(firstChunk, /320px/);
  assert.match(secondChunk, /overflow: hidden; width: 320px; height: 180px;/);
  assert.match(secondChunk, /<img[^>]*style="width: 320px; height: 180px; max-width: none;"/);
});

check('imageSize with containers preserves container border-radius styles', () => {
  const html = `<!DOCTYPE html>
<html>
<body>
  <div class="avatar" style="width: 160px; height: 160px; border-radius: 50%; overflow: hidden;">
    <img src="https://example.com/avatar.jpg" style="width: 100%; height: 100%;">
  </div>
</body>
</html>`;
  const starts = sourceElementStarts(html);
  const fp = sourceFingerprint(html);
  const avatarAt = html.indexOf('<div class="avatar"');
  const imgAt = html.indexOf('<img ');
  const element = el({
    tag: 'img',
    role: 'image',
    srcId: starts.indexOf(imgAt),
    srcFingerprint: fp,
    attributes: { src: 'https://example.com/avatar.jpg', style: 'width: 100%; height: 100%;' },
  });
  const container = el({
    tag: 'div',
    role: 'container',
    srcId: starts.indexOf(avatarAt),
    srcFingerprint: fp,
    attributes: { class: 'avatar', style: 'width: 160px; height: 160px; border-radius: 50%; overflow: hidden;' },
  });

  const result = applyDirectEdit(html, element, {
    imageSize: { width: 260 },
    containers: [{ element: container, styles: { minWidth: '260px', borderRadius: '9999px' } }],
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /min-width: 260px;/);
  assert.match(result.code, /border-radius: 9999px;/);
});

check('href swap rewrites the link target', () => {
  const element = el({
    tag: 'a',
    role: 'link',
    text: 'Order Now',
    attributes: {
      href: '#contact',
      class: 'rounded-full bg-amber-500 px-4 py-2 font-bold',
    },
    outerHTML: '<a href="#contact" class="rounded-full bg-amber-500 px-4 py-2 font-bold">Order Now</a>',
  });
  const result = applyDirectEdit(FIXTURE, element, { href: '#order' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<a href="#order" class="rounded-full/);
});

check('background color swaps the single bg-* color token', () => {
  const element = el({
    tag: 'section',
    role: 'container',
    attributes: { class: 'py-24 bg-slate-900 text-white' },
  });
  const result = applyDirectEdit(FIXTURE, element, { backgroundColor: '#0f172a' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /class="py-24 bg-\[#0f172a\] text-white"/);
});

check('background color ignores bg-position/repeat utilities', () => {
  const element = el({
    tag: 'div',
    role: 'container',
    attributes: { class: 'bg-cover bg-center bg-no-repeat' },
  });
  const result = applyDirectEdit(FIXTURE, element, { backgroundColor: '#112233' });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'background-not-found');
});

check('background image swaps an inline style url()', () => {
  const element = el({
    tag: 'section',
    role: 'container',
    attributes: {
      class: 'py-24 bg-slate-900 text-white',
      style: "background-image: url('https://images.unsplash.com/photo-flour')",
    },
  });
  const result = applyDirectEdit(FIXTURE, element, { backgroundImage: 'https://images.unsplash.com/photo-wheat' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  // The url is quoted so it cannot end the double-quoted style attribute.
  assert.match(result.code, /style="background-image: url\('https:\/\/images\.unsplash\.com\/photo-wheat'\)"/);
});

check('combined text + href edit applies atomically', () => {
  const element = el({
    tag: 'a',
    role: 'link',
    text: 'Menu',
    attributes: { href: '/menu', class: 'hover:text-amber-300' },
    outerHTML: '<a href="/menu" class="hover:text-amber-300">Menu</a>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Cakes', href: '/cakes' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<a href="\/cakes" class="hover:text-amber-300">Cakes<\/a>/);
});

check('no-op change reports no-changes', () => {
  const element = el({
    tag: 'a',
    role: 'link',
    text: 'Menu',
    attributes: { href: '/menu' },
    outerHTML: '<a href="/menu">Menu</a>',
  });
  const result = applyDirectEdit(FIXTURE, element, { text: 'Menu' });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'no-op');
});


console.log('locator-backed edits:');

// Value of `attr` on the first opening tag matching `tagPrefix`, parsed the
// way a browser would (so a prematurely closed attribute shows up).
const attrOf = (code, tagPrefix, attr) => {
  const at = code.indexOf(tagPrefix);
  assert.ok(at !== -1, `missing ${tagPrefix}`);
  const open = /^<[^>]*>/.exec(code.slice(at))[0];
  const m = new RegExp(`\\s${attr}="([^"]*)"`).exec(open);
  return m ? m[1] : null;
};

const FOOTER_EL = {
  tag: 'footer',
  role: 'container',
  text: 'Duplicate text in footer Duplicate text in footer',
  attributes: { class: 'bg-stone-900 text-stone-300' },
};

check('wallpaper is added to a section with no inline background', () => {
  const result = applyDirectEdit(FIXTURE, el(FOOTER_EL), { backgroundImage: 'https://images.unsplash.com/photo-floor' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.strictEqual(
    attrOf(result.code, '<footer', 'style'),
    "background-image: url('https://images.unsplash.com/photo-floor'); background-size: cover; background-position: center;",
  );
});

check('uploaded data: URI wallpapers keep their ";base64," intact', () => {
  const dataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  const result = applyDirectEdit(FIXTURE, el(FOOTER_EL), { backgroundImage: dataUrl });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.ok(attrOf(result.code, '<footer', 'style').includes(`url('${dataUrl}')`));
});

check('wallpaper URLs that could break out of the style are refused', () => {
  const result = applyDirectEdit(FIXTURE, el(FOOTER_EL), { backgroundImage: "https://x.test/a.jpg') ; color: red" });
  assert.strictEqual(result.reason, 'invalid-image-url');
});

check('fill color falls back to inline style when several bg tokens exist', () => {
  const code = '<body>\n  <div class="bg-white bg-opacity-50 p-4">Card</div>\n</body>';
  const element = el({ tag: 'div', text: 'Card', attributes: { class: 'bg-white bg-opacity-50 p-4' } });
  const result = applyDirectEdit(code, element, { backgroundColor: '#ff0000' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<div class="bg-white bg-opacity-50 p-4" style="background-color: #ff0000;">Card<\/div>/);
});

check('fill color over a gradient also clears the gradient', () => {
  const code = '<body>\n  <a href="#go" class="bg-gradient-to-r from-amber-500 to-rose-500 bg-slate-900">Go</a>\n</body>';
  const element = el({
    tag: 'a',
    role: 'link',
    text: 'Go',
    attributes: { href: '#go', class: 'bg-gradient-to-r from-amber-500 to-rose-500 bg-slate-900' },
    backgroundImage: 'linear-gradient(to right, rgb(245, 158, 11), rgb(244, 63, 94))',
  });
  const result = applyDirectEdit(code, element, { backgroundColor: '#123456' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.strictEqual(attrOf(result.code, '<a', 'style'), 'background-color: #123456; background-image: none;');
  assert.match(result.code, /bg-slate-900/); // token left alone; inline style wins
});

check('alt text is added to an image that has none', () => {
  const code = '<body>\n  <img src="https://x.test/a.jpg" class="w-full">\n</body>';
  const element = el({ tag: 'img', role: 'image', attributes: { src: 'https://x.test/a.jpg', class: 'w-full' }, outerHTML: '<img src="https://x.test/a.jpg" class="w-full">' });
  const result = applyDirectEdit(code, element, { alt: 'A "quoted" view' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<img src="https:\/\/x\.test\/a\.jpg" class="w-full" alt="A &quot;quoted&quot; view">/);
});

check('href is added to a link that has none', () => {
  const code = '<body>\n  <a class="cta">Book now</a>\n</body>';
  const element = el({ tag: 'a', role: 'link', text: 'Book now', attributes: { class: 'cta' }, outerHTML: '<a class="cta">Book now</a>' });
  const result = applyDirectEdit(code, element, { href: 'contact.html' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<a class="cta" href="contact\.html">Book now<\/a>/);
});

check('open-in-new-tab adds target/rel and merges an existing rel', () => {
  const code = '<body>\n  <a href="https://x.test" rel="nofollow">Partner</a>\n</body>';
  const element = el({ tag: 'a', role: 'link', text: 'Partner', attributes: { href: 'https://x.test', rel: 'nofollow' } });
  const on = applyDirectEdit(code, element, { target: '_blank' });
  assert.ok(on.ok, `expected ok, got: ${on.reason}`);
  assert.match(on.code, /<a href="https:\/\/x\.test" rel="nofollow noopener noreferrer" target="_blank">Partner<\/a>/);

  const blankEl = el({ ...element, attributes: { href: 'https://x.test', rel: 'nofollow noopener noreferrer', target: '_blank' } });
  const off = applyDirectEdit(on.code, blankEl, { target: null });
  assert.ok(off.ok, `expected ok, got: ${off.reason}`);
  assert.match(off.code, /<a href="https:\/\/x\.test" rel="nofollow">Partner<\/a>/);
});

check('attribute lookups ignore look-alikes inside other attribute values', () => {
  const code = '<body>\n  <a data-note="set alt=here" class="x">Hi</a>\n</body>';
  const element = el({ tag: 'a', role: 'link', text: 'Hi', attributes: { class: 'x', 'data-note': 'set alt=here' } });
  const result = applyDirectEdit(code, element, { href: '#hi' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<a data-note="set alt=here" class="x" href="#hi">Hi<\/a>/);
});

check('markup inside scripts and comments is never matched', () => {
  const code = "<body>\n  <!-- <p>Hello</p> -->\n  <script>const t = '<p>Hello</p>';</script>\n  <p>Hello</p>\n</body>";
  const found = locateElement(code, el({ tag: 'p', role: 'text', text: 'Hello' }));
  assert.ok(found.ok, `expected ok, got: ${found.reason}`);
  assert.strictEqual(code.slice(found.start, found.end), '<p>Hello</p>');
  assert.ok(found.start > code.indexOf('</script>'));
});

check('tag rank locates a text-less element when counts agree', () => {
  const code = '<body>\n  <div class="spacer h-8"></div>\n  <p>x</p>\n  <div class="spacer h-8"></div>\n</body>';
  const found = locateElement(code, el({ tag: 'div', attributes: { class: 'spacer h-8' }, tagOrdinal: 1, tagCount: 2 }));
  assert.ok(found.ok, `expected ok, got: ${found.reason}`);
  assert.strictEqual(found.strategy, 'ordinal');
  assert.ok(found.start > code.indexOf('<p>'));
  // A count mismatch (JS-inserted elements) refuses rather than guessing.
  const refused = locateElement(code, el({ tag: 'div', attributes: { class: 'spacer h-8' }, tagOrdinal: 1, tagCount: 3 }));
  assert.strictEqual(refused.ok, false);
});

console.log('structure edits:');

const ABOUT_EL = {
  tag: 'section',
  role: 'container',
  text: 'Baked in Bend since 2012 & loved daily.',
  attributes: { class: 'py-24 bg-slate-900 text-white' },
};
const HEADER_EL = {
  tag: 'header',
  role: 'container',
  text: 'Fresh bread, every morning',
  attributes: { class: 'min-h-screen flex items-center justify-center bg-[#1c1917]' },
};

check('remove takes the section, its landmark and its line', () => {
  const result = applyDirectEdit(FIXTURE, el(ABOUT_EL), { remove: true });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.ok(!result.code.includes('@section: about'));
  assert.ok(!result.code.includes('Baked in Bend'));
  assert.match(result.code, /<\/header>\n\n\n {2}<footer/);
  assert.match(result.summary, /removed the section "Baked in Bend/);
});

check('remove drops an inline element with its indentation', () => {
  const element = el({ tag: 'a', role: 'link', text: 'Menu', attributes: { href: '/menu', class: 'hover:text-amber-300' } });
  const result = applyDirectEdit(FIXTURE, element, { remove: true });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /Sunrise Bakery<\/a>\n {4}<a href="#contact"/);
});

check('duplicate inserts a copy on its own line without ids', () => {
  const code = '<body>\n  <div id="card-1" class="card">\n    <h3 id="t1">Plan</h3>\n  </div>\n</body>';
  const element = el({ tag: 'div', text: 'Plan', attributes: { id: 'card-1', class: 'card' } });
  const result = applyDirectEdit(code, element, { duplicate: true });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.strictEqual(
    result.code,
    '<body>\n  <div id="card-1" class="card">\n    <h3 id="t1">Plan</h3>\n  </div>\n  <div class="card">\n    <h3>Plan</h3>\n  </div>\n</body>',
  );
});

check('move up swaps with the previous sibling', () => {
  const element = el({
    tag: 'a',
    role: 'link',
    text: 'Order Now',
    attributes: { href: '#contact', class: 'rounded-full bg-amber-500 px-4 py-2 font-bold' },
    prevSibling: { tag: 'a', text: 'Menu', attributes: { href: '/menu', class: 'hover:text-amber-300' } },
  });
  const result = applyDirectEdit(FIXTURE, element, { move: -1 });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /font-bold">Order Now<\/a>\n {4}<a href="\/menu" class="hover:text-amber-300">Menu<\/a>\n {2}<\/nav>/);
  assert.match(result.summary, /moved the link "Order Now" up/);
});

check('move down carries @section landmarks with their sections', () => {
  const result = applyDirectEdit(FIXTURE, el({ ...HEADER_EL, nextSibling: ABOUT_EL }), { move: 1 });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  const about = result.code.indexOf('<!-- @section: about -->');
  const hero = result.code.indexOf('<!-- @section: hero -->');
  assert.ok(about !== -1 && hero !== -1 && about < hero);
  assert.ok(result.code.indexOf('<section') < result.code.indexOf('<header'));
  assert.match(result.code, /<!-- @section: about -->\n {2}<section/);
  assert.match(result.code, /<!-- @section: hero -->\n {2}<header/);
});

check('move refuses when the neighbour is not adjacent in the source', () => {
  const code = '<body>\n  <p>One</p>\n  stray words\n  <p>Two</p>\n</body>';
  const element = el({ tag: 'p', role: 'text', text: 'Two', prevSibling: { tag: 'p', text: 'One', attributes: {} } });
  const result = applyDirectEdit(code, element, { move: -1 });
  assert.strictEqual(result.reason, 'not-adjacent');
});

check('move without a sibling reports no-sibling', () => {
  const element = el({ tag: 'a', role: 'link', text: 'Menu', attributes: { href: '/menu' } });
  assert.strictEqual(applyDirectEdit(FIXTURE, element, { move: 1 }).reason, 'no-sibling');
});

check('moveTo reorders across the page, carrying the landmark and re-indenting', () => {
  const heading = { tag: 'h1', role: 'heading', text: 'Fresh bread, every morning', attributes: { class: 'text-5xl font-black text-white' } };
  const intoAbout = applyDirectEdit(FIXTURE, el(heading), {
    moveTo: { target: { tag: 'p', role: 'text', text: 'Baked in Bend since 2012 & loved daily.', attributes: {} }, position: 'before' },
  });
  assert.ok(intoAbout.ok, `expected ok, got: ${intoAbout.reason}`);
  assert.match(intoAbout.code, /bg-\[#1c1917\]">\n {4}<img src="https:\/\/images\.unsplash\.com\/photo-bread"/);
  assert.match(intoAbout.code, /\)">\n {4}<h1 class="text-5xl font-black text-white">Fresh bread, every morning<\/h1>\n {4}<p>Baked in Bend/);
  assert.match(intoAbout.summary, /moved the heading "Fresh bread, every morning" before the text "Baked in Bend/);

  // A section moves with its @section landmark, and nested lines re-indent.
  const code = '<body>\n  <!-- @section: a -->\n  <section>\n    <p>A</p>\n  </section>\n  <main>\n    <p>B</p>\n  </main>\n</body>';
  const moved = applyDirectEdit(code, el({ tag: 'section', text: 'A' }), {
    moveTo: { target: { tag: 'p', text: 'B', attributes: {} }, position: 'after' },
  });
  assert.ok(moved.ok, `expected ok, got: ${moved.reason}`);
  assert.strictEqual(
    moved.code,
    '<body>\n  <main>\n    <p>B</p>\n    <!-- @section: a -->\n    <section>\n      <p>A</p>\n    </section>\n  </main>\n</body>',
  );
});

check('moveTo handles inline neighbours sharing a line', () => {
  const code = '<div><img src="a.png"> <img src="b.png"> <img src="c.png"></div>';
  const result = applyDirectEdit(code, el({ tag: 'img', role: 'image', attributes: { src: 'a.png' } }), {
    moveTo: { target: { tag: 'img', attributes: { src: 'c.png' } }, position: 'after' },
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.strictEqual(result.code, '<div> <img src="b.png"> <img src="c.png"> <img src="a.png"></div>');
});

check('moveTo inside puts an image into an empty container, before or after its text', () => {
  const img = el({ tag: 'img', role: 'image', attributes: { src: 'a.png' } });
  const empty = '<body>\n  <img src="a.png">\n  <div class="frame">\n  </div>\n</body>';
  const frame = (outerHTML) => ({ tag: 'div', outerHTML, attributes: { class: 'frame' } });
  const one = applyDirectEdit(empty, img, { moveTo: { target: frame('<div class="frame">\n  </div>'), position: 'inside' } });
  assert.ok(one.ok, `expected ok, got: ${one.reason}`);
  assert.strictEqual(one.code, '<body>\n  <div class="frame">\n    <img src="a.png">\n  </div>\n</body>');
  assert.match(one.summary, /into the/);

  const inline = '<div><img src="a.png"><div class="frame"></div></div>';
  const two = applyDirectEdit(inline, img, { moveTo: { target: frame('<div class="frame"></div>'), position: 'inside' } });
  assert.ok(two.ok, `expected ok, got: ${two.reason}`);
  assert.strictEqual(two.code, '<div><div class="frame"><img src="a.png"></div></div>');

  const text = '<div><div class="frame">No image</div><img src="a.png"></div>';
  const three = applyDirectEdit(text, img, { moveTo: { target: frame('<div class="frame">No image</div>'), position: 'inside' } });
  assert.ok(three.ok, `expected ok, got: ${three.reason}`);
  assert.strictEqual(three.code, '<div><div class="frame">No image <img src="a.png"></div></div>');
});

check('moveTo preserves image size when preserveSize is provided and ignores disallowed styles', () => {
  const code = '<section>\n  <h2>Hero</h2>\n  <div class="w-48"><img src="a.png" class="w-full h-32"></div>\n</section>';
  const result = applyDirectEdit(code, el({ tag: 'img', role: 'image', attributes: { src: 'a.png', class: 'w-full h-32' } }), {
    moveTo: {
      target: { tag: 'h2', role: 'heading', text: 'Hero', attributes: {} },
      position: 'before',
      preserveSize: { width: '192px', maxWidth: '100%', height: 'auto', aspectRatio: '192 / 128', color: 'red' },
    },
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<section>\n {2}<img src="a\.png" class="w-full h-32" style="width: 192px; max-width: 100%; height: auto; aspect-ratio: 192 \/ 128;">\n {2}<h2>Hero<\/h2>/);
  assert.doesNotMatch(result.code, /color:\s*red/);
});

check('moveTo removes empty single-image wrapper when cleanupWrapper is set', () => {
  const code = '<section>\n  <h2>Hero</h2>\n  <div class="card">\n    <figure class="h-32 overflow-hidden"><img src="a.png" class="w-full h-full"></figure>\n    <p>Caption</p>\n  </div>\n</section>';
  const result = applyDirectEdit(code, el({ tag: 'img', role: 'image', attributes: { src: 'a.png', class: 'w-full h-full' } }), {
    moveTo: {
      target: { tag: 'h2', role: 'heading', text: 'Hero', attributes: {} },
      position: 'before',
      cleanupWrapper: true,
    },
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.doesNotMatch(result.code, /<figure/);
  assert.match(result.code, /<div class="card">\n {4}<p>Caption<\/p>\n {2}<\/div>/);
});

check('insert adds a text container on its own line beside the spot', () => {
  const code = '<body>\n  <!-- @section: a -->\n  <section>\n    <h2>Title</h2>\n  </section>\n</body>';
  const after = applyDirectEdit(code, el({ tag: 'h2', role: 'heading', text: 'Title' }), {
    insert: { kind: 'text', text: 'Hello <world> & you\nline two', position: 'after' },
  });
  assert.ok(after.ok, `expected ok, got: ${after.reason}`);
  assert.strictEqual(
    after.code,
    '<body>\n  <!-- @section: a -->\n  <section>\n    <h2>Title</h2>\n    <p>Hello &lt;world&gt; &amp; you<br>line two</p>\n  </section>\n</body>',
  );
  assert.match(after.summary, /added a text container after the heading "Title"/);

  // Before a section: above its landmark, so the landmark keeps labelling it.
  const before = applyDirectEdit(code, el({ tag: 'section', role: 'container', text: 'Title' }), {
    insert: { kind: 'text', text: 'Intro', position: 'before' },
  });
  assert.ok(before.ok, `expected ok, got: ${before.reason}`);
  assert.strictEqual(
    before.code,
    '<body>\n  <p>Intro</p>\n  <!-- @section: a -->\n  <section>\n    <h2>Title</h2>\n  </section>\n</body>',
  );
});

check('insert adds an image, inline beside a neighbour sharing its line', () => {
  const code = '<div><img src="a.png"> <img src="b.png"></div>';
  const result = applyDirectEdit(code, el({ tag: 'img', role: 'image', attributes: { src: 'a.png' } }), {
    insert: { kind: 'image', src: 'images/team photo.jpg', alt: 'team "photo"', width: 800, height: 600, position: 'after' },
  });
  assert.strictEqual(result.reason, 'invalid', 'a src with spaces or quotes is refused');
  const ok = applyDirectEdit(code, el({ tag: 'img', role: 'image', attributes: { src: 'a.png' } }), {
    insert: { kind: 'image', src: 'images/team.jpg', alt: 'team "photo"', width: 800, height: 600, position: 'after' },
  });
  assert.ok(ok.ok, `expected ok, got: ${ok.reason}`);
  assert.strictEqual(
    ok.code,
    '<div><img src="a.png"> <img src="images/team.jpg" alt="team &quot;photo&quot;" width="800" height="600" style="max-width: 100%; height: auto;"> <img src="b.png"></div>',
  );
});

check('insert adds a YouTube embed in its own box, and refuses a bad id', () => {
  const heading = el({ tag: 'h1', role: 'heading', text: 'Fresh bread, every morning' });
  const result = applyDirectEdit(FIXTURE, heading, {
    insert: { kind: 'video', video: { kind: 'video', id: 'dQw4w9WgXcQ', start: 42 }, position: 'after' },
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<\/h1>\n( *)<div style="width: 100%; max-width: 100%; aspect-ratio: 16 \/ 9;">\n\1 {2}<iframe src="https:\/\/www\.youtube\.com\/embed\/dQw4w9WgXcQ\?start=42" title="YouTube video player"[^>]* style="display: block; width: 100%; height: 100%; border: 0;"[^>]* allowfullscreen><\/iframe>\n\1<\/div>\n/);
  assert.match(result.summary, /added a YouTube video after/);
  const list = applyDirectEdit(FIXTURE, heading, { insert: { kind: 'video', video: { kind: 'list', id: 'PLabc_123' }, position: 'before' } });
  assert.match(list.code, /src="https:\/\/www\.youtube\.com\/embed\/videoseries\?list=PLabc_123"/);
  const bad = applyDirectEdit(FIXTURE, heading, { insert: { kind: 'video', video: { kind: 'video', id: '"><script>x' }, position: 'after' } });
  assert.strictEqual(bad.reason, 'invalid');
  // Beside a neighbour on the same line, the box goes in on one line.
  const inline = applyDirectEdit('<div><img src="a.png"> <img src="b.png"></div>', el({ tag: 'img', role: 'image', attributes: { src: 'a.png' } }), {
    insert: { kind: 'video', video: { kind: 'video', id: 'dQw4w9WgXcQ' }, position: 'after' },
  });
  assert.match(inline.code, /^<div><img src="a\.png"> <div style="[^"]*"><iframe [^\n]*<\/iframe><\/div> <img src="b\.png"><\/div>$/);
});

check('videoSize resizes a YouTube embed\'s box or a bare embed, and nothing else', () => {
  const heading = el({ tag: 'h1', role: 'heading', text: 'Fresh bread, every morning' });
  const added = applyDirectEdit(FIXTURE, heading, { insert: { kind: 'video', video: { kind: 'video', id: 'dQw4w9WgXcQ' }, position: 'after' } });
  const boxHtml = added.code.match(/<div style="width: 100%[^>]*>\s*<iframe[^>]*><\/iframe>\s*<\/div>/)[0];
  const box = el({ tag: 'div', role: 'container', outerHTML: boxHtml });
  const large = applyDirectEdit(added.code, box, { videoSize: 'large' });
  assert.ok(large.ok, `expected ok, got: ${large.reason}`);
  assert.match(large.code, /<div style="width: 854px; max-width: 100%; height: auto; aspect-ratio: 16 \/ 9;">\n\s*<iframe [^>]*style="display: block; width: 100%; height: 100%; border: 0;"/);
  assert.match(large.summary, /resized the video to large/);
  // A bare <iframe> (no box of its own) is sized itself.
  const bare = '<section>\n  <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" width="560" height="315"></iframe>\n  <p>x</p>\n</section>';
  const frame = el({ tag: 'iframe', outerHTML: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" width="560" height="315"></iframe>' });
  const small = applyDirectEdit(bare, frame, { videoSize: 'small' });
  assert.match(small.code, /<iframe [^>]* style="width: 320px; max-width: 100%; height: auto; aspect-ratio: 16 \/ 9;">/);
  assert.strictEqual(applyDirectEdit(added.code, box, { videoSize: 'huge' }).reason, 'invalid');
  assert.strictEqual(applyDirectEdit(FIXTURE, heading, { videoSize: 'small' }).reason, 'invalid');
  assert.strictEqual(applyDirectEdit(FIXTURE, el({ tag: 'div', outerHTML: '<div class="card">x</div>' }), { videoSize: 'small' }).reason, 'invalid');
});

check('videoSrc points an embed at another video, keeping its settings, and only a YouTube embed', () => {
  const code = '<section>\n  <div style="aspect-ratio: 16 / 9;">\n    <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&amp;mute=1" style="width: 100%; height: 100%;"></iframe>\n  </div>\n</section>';
  const frame = el({
    tag: 'iframe',
    outerHTML: '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&amp;mute=1" style="width: 100%; height: 100%;"></iframe>',
    attributes: { src: 'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1', style: 'width: 100%; height: 100%;' },
  });
  const changed = applyDirectEdit(code, frame, { videoSrc: { kind: 'video', id: 'aaaaaaaaaaa', start: 0 } });
  assert.ok(changed.ok, `expected ok, got: ${changed.reason}`);
  assert.match(changed.code, /<iframe src="https:\/\/www\.youtube\.com\/embed\/aaaaaaaaaaa\?autoplay=1&amp;mute=1" style="width: 100%; height: 100%;"><\/iframe>/);
  assert.match(changed.summary, /changed the video/);
  const other = el({ tag: 'iframe', outerHTML: '<iframe src="https://maps.example.com/x"></iframe>', attributes: { src: 'https://maps.example.com/x' } });
  assert.strictEqual(applyDirectEdit('<p>x</p>\n<iframe src="https://maps.example.com/x"></iframe>', other, { videoSrc: { kind: 'video', id: 'aaaaaaaaaaa' } }).reason, 'invalid');
  assert.strictEqual(applyDirectEdit(code, frame, { videoSrc: { kind: 'video', id: 'bad' } }).reason, 'invalid');
});

check('insert refuses empty text, unknown kinds, missing spots and bad positions', () => {
  const heading = el({ tag: 'h1', role: 'heading', text: 'Fresh bread, every morning' });
  assert.strictEqual(applyDirectEdit(FIXTURE, heading, { insert: { kind: 'text', text: '  ', position: 'after' } }).reason, 'invalid');
  assert.strictEqual(applyDirectEdit(FIXTURE, heading, { insert: { kind: 'video', position: 'after' } }).reason, 'invalid');
  assert.strictEqual(applyDirectEdit(FIXTURE, heading, { insert: { kind: 'text', text: 'x', position: 'inside' } }).reason, 'invalid');
  const missing = applyDirectEdit(FIXTURE, el({ tag: 'p', text: 'Not on the page' }), { insert: { kind: 'text', text: 'x', position: 'after' } });
  assert.strictEqual(missing.reason, 'insert-target-not-found');
  assert.match(describeDirectEditFailure('insert-target-not-found'), /could not be found/);
});

check('copy + paste: the exact source goes in at the new spot, re-indented and without ids', () => {
  const code = '<body>\n  <div class="card">\n    <p id="note">One\n      two</p>\n  </div>\n  <h2>Next</h2>\n</body>';
  const copied = copyElementSource(code, el({ tag: 'p', role: 'text', text: 'One two', attributes: { id: 'note' } }));
  assert.ok(copied.ok, `expected ok, got: ${copied.reason}`);
  assert.strictEqual(copied.html, '<p id="note">One\n      two</p>');
  assert.strictEqual(copied.indent, '    ');
  assert.match(copied.label, /^text "One two"/);
  const pasted = applyDirectEdit(code, el({ tag: 'h2', role: 'heading', text: 'Next' }), {
    insert: { kind: 'html', html: copied.html, indent: copied.indent, position: 'after' },
  });
  assert.ok(pasted.ok, `expected ok, got: ${pasted.reason}`);
  assert.strictEqual(
    pasted.code,
    '<body>\n  <div class="card">\n    <p id="note">One\n      two</p>\n  </div>\n  <h2>Next</h2>\n  <p>One\n    two</p>\n</body>',
  );
  assert.match(pasted.summary, /pasted an element after the heading "Next"/);
});

check('Ask AI on an element quotes its source like the toolbar prompt', () => {
  const heading = el({ tag: 'h1', role: 'heading', text: 'Fresh bread, every morning', attributes: { class: 'text-5xl font-black text-white' } });
  const context = { code: FIXTURE, page: 'index.html', multiPage: false };
  assert.strictEqual(
    buildSpotEditPrompt({ element: heading, spot: null }, 'make it gold', context),
    buildElementEditPrompt(heading, 'make it gold', context),
  );
});

check('Ask AI off an element names the area by its opening tag and the exact spot', () => {
  const prompt = buildSpotEditPrompt({
    element: null,
    container: { tag: 'section', text: 'Baked in Bend since 2012 & loved daily.', attributes: { class: 'py-24 bg-slate-900 text-white' } },
    spot: { target: { tag: 'p', role: 'text', text: 'Baked in Bend since 2012 & loved daily.', attributes: {} }, position: 'after' },
  }, 'add a "Visit us" button', { code: FIXTURE, page: 'about.html', multiPage: true });
  assert.match(prompt, /^Target page: about\.html\n/);
  assert.match(prompt, /Target area \(in the "about" section\): the element that opens like this in the source:\n```html\n<section class="py-24 bg-slate-900 text-white" style="[^"]*">\n```/);
  assert.match(prompt, /Exact spot: directly after this element \(in the "about" section\):\n```html\n<p>Baked in Bend since 2012 &amp; loved daily\.<\/p>\n```/);
  assert.match(prompt, /Make this change there: add a "Visit us" button$/);
  assert.doesNotMatch(prompt, /grid|px/);
});

check('Ask AI with nothing locatable still asks, on the page', () => {
  const prompt = buildSpotEditPrompt({ element: null, container: null, spot: null }, 'add a footer', { code: FIXTURE });
  assert.strictEqual(prompt, 'Make this change on this page: add a footer');
});

check('copy refuses the page root and elements it cannot find; paste refuses non-markup', () => {
  assert.strictEqual(copyElementSource(FIXTURE, el({ tag: 'body', text: '' })).reason, 'protected-element');
  assert.strictEqual(copyElementSource(FIXTURE, el({ tag: 'p', text: 'Not on the page' })).ok, false);
  const heading = el({ tag: 'h1', role: 'heading', text: 'Fresh bread, every morning' });
  assert.strictEqual(applyDirectEdit(FIXTURE, heading, { insert: { kind: 'html', html: 'plain words', position: 'after' } }).reason, 'invalid');
});

check('moveTo refuses nesting, missing targets, no-ops and bad payloads', () => {
  const inside = applyDirectEdit(FIXTURE, el(HEADER_EL), {
    moveTo: { target: { tag: 'h1', text: 'Fresh bread, every morning', attributes: {} }, position: 'after' },
  });
  assert.strictEqual(inside.reason, 'invalid-drop');
  const missing = applyDirectEdit(FIXTURE, el(ABOUT_EL), {
    moveTo: { target: { tag: 'div', text: 'Rendered by a script', attributes: {} }, position: 'after' },
  });
  assert.strictEqual(missing.reason, 'drop-target-not-found');
  const noop = applyDirectEdit(FIXTURE, el(ABOUT_EL), { moveTo: { target: HEADER_EL, position: 'after' } });
  assert.strictEqual(noop.reason, 'no-op');
  assert.strictEqual(applyDirectEdit(FIXTURE, el(ABOUT_EL), { moveTo: { target: HEADER_EL, position: 'beside' } }).reason, 'invalid');
  assert.strictEqual(applyDirectEdit(FIXTURE, el(ABOUT_EL), { moveTo: { target: { tag: 'body' }, position: 'after' } }).reason, 'protected-element');
  assert.strictEqual(applyDirectEdit(FIXTURE, el({ tag: 'body' }), { moveTo: { target: HEADER_EL, position: 'after' } }).reason, 'protected-element');
});

check('structure edits refuse ambiguous elements and the page itself', () => {
  const dup = el({ tag: 'p', role: 'text', text: 'Duplicate text in footer' });
  assert.strictEqual(applyDirectEdit(FIXTURE, dup, { remove: true }).reason, 'ambiguous');
  const ranked = el({ tag: 'p', role: 'text', text: 'Duplicate text in footer', textOrdinal: 1, textCount: 2 });
  const removed = applyDirectEdit(FIXTURE, ranked, { remove: true });
  assert.ok(removed.ok, `expected ok, got: ${removed.reason}`);
  assert.strictEqual(removed.code.split('Duplicate text in footer').length - 1, 1);
  assert.strictEqual(applyDirectEdit(FIXTURE, el({ tag: 'body' }), { remove: true }).reason, 'protected-element');
  assert.strictEqual(applyDirectEdit(FIXTURE, el(ABOUT_EL), { remove: true, href: '/x' }).reason, 'invalid');
});

check('failure reasons have specific messages', () => {
  assert.match(describeDirectEditFailure('ambiguous'), /more than once/);
  assert.match(describeDirectEditFailure('not-adjacent'), /could not be moved/);
  assert.match(describeDirectEditFailure('whatever'), /could not be found/);
});

console.log('buildElementEditPrompt:');

check('prompt carries element context and instruction', () => {
  const prompt = buildElementEditPrompt(
    el({
      tag: 'h1',
      role: 'heading',
      text: 'Fresh bread, every morning',
      parentTag: 'header',
      attributes: { class: 'text-5xl font-black text-white' },
    }),
    'make it shorter'
  );
  assert.match(prompt, /heading \(<h1>/);
  assert.match(prompt, /Fresh bread, every morning/);
  assert.match(prompt, /make it shorter/);
});

check('prompt works without an instruction (user appends)', () => {
  const prompt = buildElementEditPrompt(el({ tag: 'section', role: 'container', parentTag: 'main' }));
  assert.match(prompt, /section \(<section>/);
  assert.match(prompt, /:\s*$/);
});

check('prompt with source context quotes the element, its section and page', () => {
  const prompt = buildElementEditPrompt(el(ABOUT_EL), 'make it warmer', { code: FIXTURE, page: 'about.html', multiPage: true });
  assert.match(prompt, /^Target element \(in the "about" section of about\.html\), as it appears in the source:/);
  assert.match(prompt, /```html\n<section class="py-24 bg-slate-900 text-white" style=/);
  assert.match(prompt, /\n {2}<p>Baked in Bend since 2012 &amp; loved daily\.<\/p>\n<\/section>\n```/);
  assert.match(prompt, /: make it warmer$/);
  // Unlocatable elements fall back to the plain description.
  const plain = buildElementEditPrompt(el({ tag: 'div', text: 'Not in source' }), 'x', { code: FIXTURE, page: 'index.html', multiPage: false });
  assert.match(plain, /^Directly edit the section \(<div>/);
});

check('text edit across inline markup keeps the tags', () => {
  const page = `<body>
  <div class="hero">
      <h1 class="mt-6 font-display text-6xl">
        Jenny <span class="italic text-gold">&amp;</span> Adam
      </h1>
  </div>
</body>`;
  // The live DOM serializes the same markup; the visible text spans the span.
  const heading = el({
    tag: 'h1',
    role: 'heading',
    text: 'Jenny & Adam',
    outerHTML: '<h1 class="mt-6 font-display text-6xl">\n        Jenny <span class="italic text-gold">&amp;</span> Adam\n      </h1>',
  });
  const rename = applyDirectEdit(page, heading, { text: 'Jenny & Bob' });
  assert.ok(rename.ok, rename.reason);
  assert.match(rename.code, /\n {8}Jenny <span class="italic text-gold">&amp;<\/span> Bob\n {6}<\/h1>/);

  const amp = applyDirectEdit(page, heading, { text: 'Jenny + Adam' });
  assert.ok(amp.ok, amp.reason);
  assert.match(amp.code, /Jenny <span class="italic text-gold">\+<\/span> Adam/);

  // A change spanning the tag puts the new text in the first run.
  const both = applyDirectEdit(page, heading, { text: 'Jen and Adam' });
  assert.ok(both.ok, both.reason);
  assert.match(both.code, /Jen and<span class="italic text-gold"><\/span> Adam/);

  const styled = applyDirectEdit(page, heading, { text: 'Jenny & Al', style: { fontSize: '40px' } });
  assert.ok(styled.ok, styled.reason);
  assert.match(styled.code, /<h1 class="mt-6 font-display text-6xl" style="font-size: 40px;">\n {8}Jenny <span class="italic text-gold">&amp;<\/span> Al\n/);
});

console.log('\nremoveElements / buildElementsEditPrompt (group selection):');

const navLink = (href, text) => el({
  tag: 'a', role: 'link', text, parentTag: 'nav',
  attributes: { href },
  outerHTML: FIXTURE.match(new RegExp(`<a href="${href}"[^>]*>${text}</a>`))[0],
});

check('removes every element in one go, each with its own line', () => {
  const result = removeElements(FIXTURE, [navLink('/home', 'Sunrise Bakery'), navLink('#contact', 'Order Now')]);
  assert.ok(result.ok, result.reason);
  assert.match(result.code, /<nav class="[^"]+">\n {4}<a href="\/menu" class="hover:text-amber-300">Menu<\/a>\n {2}<\/nav>/);
  assert.strictEqual(result.summary, 'Manual edit: removed 2 elements.');
});

check('a section is removed with its landmark comment', () => {
  const header = el({
    tag: 'header', text: 'Fresh bread, every morning',
    outerHTML: FIXTURE.slice(FIXTURE.indexOf('<header'), FIXTURE.indexOf('</header>') + 9),
  });
  const result = removeElements(FIXTURE, [header, navLink('/menu', 'Menu')]);
  assert.ok(result.ok, result.reason);
  assert.ok(!result.code.includes('@section: hero') && !result.code.includes('<header') && !result.code.includes('/menu'));
  assert.ok(result.code.includes('@section: about'));
});

check('all or nothing: one element that cannot be found fails the delete', () => {
  const ghost = el({ tag: 'p', role: 'text', text: 'Not in the page', outerHTML: '<p>Not in the page</p>' });
  const result = removeElements(FIXTURE, [navLink('/menu', 'Menu'), ghost]);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'element-not-found');
});

check('the page root cannot be group-deleted', () => {
  const result = removeElements(FIXTURE, [navLink('/menu', 'Menu'), el({ tag: 'body' })]);
  assert.strictEqual(result.reason, 'protected-element');
});

check('the same element twice is removed once', () => {
  const result = removeElements(FIXTURE, [navLink('/menu', 'Menu'), navLink('/menu', 'Menu')]);
  assert.ok(result.ok, result.reason);
  assert.strictEqual(result.summary, 'Manual edit: removed 1 element.');
  assert.ok(result.code.includes('Order Now'));
});

check('group prompt quotes each element and names the page', () => {
  const prompt = buildElementsEditPrompt(
    [navLink('/home', 'Sunrise Bakery'), navLink('/menu', 'Menu')],
    'make them bold',
    { code: FIXTURE, page: 'index.html', multiPage: true },
  );
  assert.match(prompt, /^Target elements \(2\) on index\.html/);
  assert.strictEqual((prompt.match(/```html/g) || []).length, 2);
  assert.match(prompt, /1\. In the "nav" section:\n```html\n<a href="\/home"/);
  assert.match(prompt, /Directly edit all 2 of these elements: make them bold$/);
});

check('group prompt lists an unlocatable element by description', () => {
  const ghost = el({ tag: 'p', role: 'text', text: 'Script-made', outerHTML: '<p>Script-made</p>' });
  const prompt = buildElementsEditPrompt([navLink('/menu', 'Menu'), ghost], '', { code: FIXTURE });
  assert.match(prompt, /2\. the text \(<p> \) that currently reads "Script-made"/);
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (with failures above)' : ''}`);

console.log('replacement strings:');

check('typed text with dollar patterns is written as typed', () => {
  const element = el({
    tag: 'h1',
    role: 'heading',
    text: 'Fresh bread, every morning',
    outerHTML: '<h1 class="text-5xl font-black text-white">Fresh bread, every morning</h1>',
  });
  // ("$&" is HTML-escaped on the way in, like any ampersand.)
  for (const [text, written] of [['$$ · Italian'], ["Costs $' extra"], ['Use $& wisely', 'Use $&amp; wisely'], ['Back $` please']]) {
    const result = applyDirectEdit(FIXTURE, element, { text });
    assert.ok(result.ok, `expected ok for ${text}, got: ${result.reason}`);
    assert.ok(result.code.includes(`>${written || text}<`), `${text} was changed to: ${result.code.match(/<h1[^>]*>([^<]*)</)?.[1]}`);
  }
  const fallback = applyDirectEdit(FIXTURE, el({ tag: 'h1', role: 'heading', text: 'Fresh bread, every morning', outerHTML: '' }), { text: 'Only $$ today' });
  assert.ok(fallback.ok);
  assert.ok(fallback.code.includes('Only $$ today'));
  const styled = applyDirectEdit(FIXTURE, element, { style: { color: 'rgb(1, 2, 3)' }, text: 'Pay $$ here' });
  assert.ok(styled.ok, `expected ok, got: ${styled.reason}`);
  assert.ok(styled.code.includes('Pay $$ here'));
});

check('combined text + href + target + backgroundColor with sourceId applies atomically', () => {
  const code = '<body>\n  <a href="#old" class="btn">Old Label</a>\n  <button class="cta">Act Now</button>\n</body>';
  const linkEl = {
    tag: 'a',
    role: 'link',
    srcId: 1,
    srcFingerprint: sourceFingerprint(code),
    text: 'Old Label',
    attributes: { href: '#old', class: 'btn' },
    outerHTML: '<a href="#old" class="btn">Old Label</a>',
  };
  const r1 = applyDirectEdit(code, linkEl, {
    text: 'New Label',
    href: 'https://example.com',
    target: '_blank',
    backgroundColor: '#0ea5e9',
  });
  assert.ok(r1.ok, `expected ok for link, got: ${r1.reason}`);
  assert.match(r1.code, /<a href="https:\/\/example\.com" class="btn" target="_blank" rel="noopener noreferrer" style="background-color: #0ea5e9;">New Label<\/a>/);

  const btnEl = {
    tag: 'button',
    role: 'button',
    srcId: 2,
    srcFingerprint: sourceFingerprint(code),
    text: 'Act Now',
    attributes: { class: 'cta' },
    outerHTML: '<button class="cta">Act Now</button>',
  };
  const r2 = applyDirectEdit(code, btnEl, {
    text: 'Go to Pricing',
    href: '#pricing',
    backgroundColor: '#10b981',
  });
  assert.ok(r2.ok, `expected ok for button, got: ${r2.reason}`);
  assert.match(r2.code, /<button class="cta" href="#pricing" style="background-color: #10b981;">Go to Pricing<\/button>/);
});

check('refuses to overwrite a single template occurrence when DOM reports multiple clones without srcId', () => {
  const code = '<body>\n  <div class="card"><h3>Template Heading</h3></div>\n</body>';
  const clonedHeading = {
    tag: 'h3',
    role: 'heading',
    srcId: null,
    srcFingerprint: sourceFingerprint(code),
    text: 'Template Heading',
    textOrdinal: 1,
    textCount: 2,
    attributes: {},
    outerHTML: '<h3>Template Heading</h3>',
  };
  const result = applyDirectEdit(code, clonedHeading, { text: 'Second Card Heading' });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.reason, 'ambiguous');
});

check('fallbackInnerHtml updates multi-span formatted text when flat splice cannot anchor', () => {
  const code = '<body>\n  <p id="p">Hello <span style="font-weight:700;">bold</span> world</p>\n</body>';
  const para = {
    tag: 'p',
    role: 'text',
    srcId: 0,
    srcFingerprint: sourceFingerprint(code),
    text: 'Hello bold world',
    attributes: { id: 'p' },
    outerHTML: '<p id="p">Hello <span style="font-weight:700;">bold</span> world</p>',
  };
  const result = applyDirectEdit(code, para, {
    text: 'Totally rewritten phrase',
    fallbackInnerHtml: 'Totally <span style="font-weight:700;">rewritten</span> phrase',
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<p id="p">Totally <span style="font-weight:700;">rewritten<\/span> phrase<\/p>/);
});

check('wrapLink links exactly the highlighted occurrence, past tags and entities', () => {
  const code = '<body>\n  <p id="p">Bread &amp; cakes. <strong>Bread</strong> rolls and Bread loaves.</p>\n</body>';
  const para = {
    tag: 'p', role: 'text', srcId: 0, srcFingerprint: sourceFingerprint(code), text: 'Bread & cakes. Bread rolls and Bread loaves.',
    attributes: { id: 'p' }, outerHTML: '<p id="p">Bread &amp; cakes. <strong>Bread</strong> rolls and Bread loaves.</p>',
  };
  // Third "Bread", counted text node by text node: "Bread & cakes." (1), <strong> (2), then this one.
  const result = applyDirectEdit(code, para, { wrapLink: { text: 'Bread', occurrence: 2, href: 'menu.html', newTab: false } });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /rolls and <a href="menu\.html" style="text-decoration: underline; text-underline-offset: 2px;">Bread<\/a> loaves\./);
  assert.match(result.code, /^<body>\n {2}<p id="p">Bread &amp; cakes\. <strong>Bread<\/strong>/);

  const amp = applyDirectEdit(code, para, { wrapLink: { text: 'Bread & cakes', occurrence: 0, href: 'https://example.com/?a=1&b=2', newTab: true } });
  assert.ok(amp.ok, `expected ok, got: ${amp.reason}`);
  assert.match(amp.code, /<a href="https:\/\/example\.com\/\?a=1&amp;b=2" style="[^"]*underline[^"]*" target="_blank" rel="noopener noreferrer">Bread &amp; cakes<\/a>\./);

  const missing = applyDirectEdit(code, para, { wrapLink: { text: 'Bread', occurrence: 5, href: 'menu.html' } });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'link-text-not-found');
  assert.equal(applyDirectEdit(code, para, { wrapLink: { text: 'Bread', occurrence: 0, href: 'javascript:alert(1)' } }).ok, false);
});

check('wrapLink borrows the classes of a link inside running text, never a button\'s', () => {
  const code = '<body>\n  <nav><a href="/" class="font-bold text-amber-700">Home</a></nav>\n  <a href="#order" class="rounded-full bg-amber-500 px-4 py-2">Order</a>\n  <p id="q">Ask <a href="faq.html" class="text-amber-700 underline hover:no-underline">our FAQ</a>.</p>\n  <p id="p">Visit the shop today.</p>\n</body>';
  const para = {
    tag: 'p', role: 'text', srcId: 0, srcFingerprint: sourceFingerprint(code), text: 'Visit the shop today.',
    attributes: { id: 'p' }, outerHTML: '<p id="p">Visit the shop today.</p>',
  };
  const result = applyDirectEdit(code, para, { wrapLink: { text: 'the shop', occurrence: 0, href: 'shop.html' } });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /Visit <a href="shop\.html" class="text-amber-700 underline hover:no-underline">the shop<\/a> today\./);
});

check('replacing an image inside a <picture> rewrites its <img> and drops the <source>s', () => {
  const code = '<body>\n  <picture class="hero"><source srcset="a.avif" type="image/avif"><source srcset="a.webp" type="image/webp"><img src="a.jpg" srcset="a-2x.jpg 2x" alt="Bakery" width="400"></picture>\n  <p>Fresh bread.</p>\n</body>';
  const starts = sourceElementStarts(code);
  const picture = {
    tag: 'picture', role: 'image', srcId: starts.indexOf(code.indexOf('<picture')), srcFingerprint: sourceFingerprint(code),
    attributes: { class: 'hero' }, outerHTML: '', text: '', rawText: '',
  };
  const result = applyDirectEdit(code, picture, { src: 'images/ai-fox.webp', alt: 'a red fox' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.equal(result.code, '<body>\n  <picture class="hero"><img src="images/ai-fox.webp" alt="a red fox" width="400"></picture>\n  <p>Fresh bread.</p>\n</body>');
  assert.match(result.summary, /replaced image and changed its description \(alt text\)/);
  // Never on the <picture> tag itself.
  assert.doesNotMatch(result.code, /<picture[^>]*\b(src|alt)=/);
  // Alt alone keeps the <source>s.
  const altOnly = applyDirectEdit(code, picture, { alt: 'Fresh loaf' });
  assert.ok(altOnly.ok);
  assert.match(altOnly.code, /<source srcset="a\.avif"/);
  assert.match(altOnly.code, /<img src="a\.jpg" srcset="a-2x\.jpg 2x" alt="Fresh loaf"/);
  // Without a stamped position, located by its markup like any element.
  const unstamped = applyDirectEdit(code, { ...picture, srcId: null, srcFingerprint: undefined, outerHTML: code.slice(code.indexOf('<picture'), code.indexOf('</picture>') + 10) }, { src: 'images/ai-fox.webp' });
  assert.ok(unstamped.ok, `expected ok, got: ${unstamped.reason}`);
  assert.match(unstamped.code, /<picture class="hero"><img src="images\/ai-fox\.webp" alt="Bakery" width="400"><\/picture>/);
});

check('replacing an inline <svg> or a <video> swaps it for an <img> in the same place', () => {
  const code = '<body>\n  <div class="hero"><svg id="art" class="w-64 h-48 mx-auto" viewBox="0 0 10 10" width="256" height="192" aria-label="Bakery drawing"><circle cx="5" cy="5" r="4"/></svg></div>\n  <video class="clip" style="width: 300px" src="a.mp4" autoplay></video>\n</body>';
  const starts = sourceElementStarts(code);
  const fp = sourceFingerprint(code);
  const svg = { tag: 'svg', role: 'image', srcId: starts.indexOf(code.indexOf('<svg')), srcFingerprint: fp, attributes: { id: 'art', class: 'w-64 h-48 mx-auto' }, outerHTML: '', text: '', rawText: '' };
  const swapped = applyDirectEdit(code, svg, { src: 'images/ai-fox.webp', alt: 'a red fox' });
  assert.ok(swapped.ok, `expected ok, got: ${swapped.reason}`);
  assert.match(swapped.code, /<div class="hero"><img src="images\/ai-fox\.webp" alt="a red fox" id="art" class="w-64 h-48 mx-auto" width="256" height="192" style="max-width: 100%; height: auto;"><\/div>/);
  assert.doesNotMatch(swapped.code, /<svg|<circle/);
  const video = { tag: 'video', role: 'image', srcId: starts.indexOf(code.indexOf('<video')), srcFingerprint: fp, attributes: { class: 'clip' }, outerHTML: '', text: '', rawText: '' };
  const fromVideo = applyDirectEdit(code, video, { src: 'images/still.webp' });
  assert.ok(fromVideo.ok, `expected ok, got: ${fromVideo.reason}`);
  assert.match(fromVideo.code, /<img src="images\/still\.webp" alt="" class="clip" style="width: 300px">\n<\/body>/);
});

check('replacing a lazy-loaded <img> drops data-src so the old picture can’t come back', () => {
  const code = '<body>\n  <img class="lazyload" src="blank.gif" data-src="old.jpg" data-srcset="old-2x.jpg 2x" alt="Old">\n</body>';
  const img = { tag: 'img', role: 'image', srcId: sourceElementStarts(code).indexOf(code.indexOf('<img')), srcFingerprint: sourceFingerprint(code), attributes: { src: 'blank.gif', 'data-src': 'old.jpg' }, outerHTML: '', text: '', rawText: '' };
  const result = applyDirectEdit(code, img, { src: 'images/ai-fox.webp' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<img class="lazyload" src="images\/ai-fox\.webp" alt="Old">/);
});

// --- Unsplash photo credits ------------------------------------------------
const CREDIT_PAGE = [
  '<body>',
  '  <div class="hero">',
  '    <div class="frame aspect-[4/3] overflow-hidden">',
  '      <img src="https://images.unsplash.com/photo-old?w=1600&amp;q=80" alt="Old" class="w-full h-full object-cover">',
  '    </div>',
  '    <p class="mt-2 text-xs text-slate-500">Photo by <a class="underline" href="https://unsplash.com/@old?utm_source=aicodezero&amp;utm_medium=referral">Old Name</a> on <a class="underline" href="https://unsplash.com/?utm_source=aicodezero&amp;utm_medium=referral">Unsplash</a></p>',
  '  </div>',
  '  <p>Some text</p>',
  '  <div class="empty-box"></div>',
  '</body>',
].join('\n');
const OLD_IMG = '<img src="https://images.unsplash.com/photo-old?w=1600&amp;q=80" alt="Old" class="w-full h-full object-cover">';
const oldImg = () => el({ tag: 'img', role: 'image', outerHTML: OLD_IMG, attributes: { alt: 'Old' } });
const NEW_CREDIT = {
  photographer: 'Jane <Doe>',
  photographerUrl: 'https://unsplash.com/@jane?utm_source=aicodezero&utm_medium=referral',
  unsplashUrl: 'https://unsplash.com/?utm_source=aicodezero&utm_medium=referral',
};

check('credits: deleting a photo removes its credit, even with the empty frame left behind', () => {
  const result = applyDirectEdit(CREDIT_PAGE, oldImg(), { remove: true });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.doesNotMatch(result.code, /Photo by/);
  assert.match(result.code, /<div class="frame aspect-\[4\/3\] overflow-hidden">\n {4}<\/div>\n {2}<\/div>/);
  assert.ok(result.creditChanged);
  assert.match(result.summary, /photo credit/);
  // Deleting text never touches credits.
  const text = applyDirectEdit(CREDIT_PAGE, el({ tag: 'p', role: 'text', text: 'Some text', outerHTML: '<p>Some text</p>' }), { remove: true });
  assert.match(text.code, /Photo by/);
  assert.ok(!text.creditChanged);
});

check('credits: a group delete takes the photos’ credits along', () => {
  const result = removeElements(CREDIT_PAGE, [oldImg(), el({ tag: 'p', role: 'text', text: 'Some text', outerHTML: '<p>Some text</p>' })]);
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.doesNotMatch(result.code, /Photo by|Some text/);
  assert.match(result.summary, /removed 2 elements and the photo credits/);
});

check('credits: replacing with a library photo rewrites the credit in the page’s style', () => {
  const result = applyDirectEdit(CREDIT_PAGE, oldImg(), { src: 'https://images.unsplash.com/photo-new?w=1600&q=80', credit: NEW_CREDIT });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.ok(result.creditChanged);
  assert.match(result.code, /<p class="mt-2 text-xs text-slate-500">Photo by <a class="underline" href="https:\/\/unsplash\.com\/@jane\?utm_source=aicodezero&amp;utm_medium=referral">Jane &lt;Doe&gt;<\/a> on <a class="underline" href="https:\/\/unsplash\.com\/\?utm_source=aicodezero&amp;utm_medium=referral">Unsplash<\/a><\/p>/);
  assert.doesNotMatch(result.code, /Old Name/);
  assert.strictEqual(result.code.match(/Photo by/g).length, 1);
});

check('credits: replacing with a non-library picture removes the old credit', () => {
  const result = applyDirectEdit(CREDIT_PAGE, oldImg(), { src: 'images/upload.webp' });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.doesNotMatch(result.code, /Photo by/);
  assert.match(result.summary, /removed the old photo credit/);
});

check('credits: adding a library photo writes its credit after it', () => {
  const target = el({ tag: 'p', role: 'text', text: 'Some text', outerHTML: '<p>Some text</p>' });
  const result = applyDirectEdit(CREDIT_PAGE, target, {
    insert: { kind: 'image', src: 'https://images.unsplash.com/photo-new', alt: 'New', width: 1600, position: 'after', credit: NEW_CREDIT },
  });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<p>Some text<\/p>\n {2}<img src="https:\/\/images\.unsplash\.com\/photo-new"[^>]*>\n {2}<p class="mt-2 text-xs text-slate-500">Photo by <a class="underline"[^>]*>Jane &lt;Doe&gt;<\/a>/);
  // A page with no credits of its own gets one with inline styles.
  const plain = '<body>\n  <p>Hi</p>\n</body>';
  const added = applyDirectEdit(plain, el({ tag: 'p', role: 'text', text: 'Hi', outerHTML: '<p>Hi</p>' }), {
    insert: { kind: 'image', src: 'https://images.unsplash.com/photo-new', alt: '', position: 'before', credit: NEW_CREDIT },
  });
  assert.match(added.code, /^<body>\n {2}<img [^>]*>\n {2}<p style="margin-top: 0\.5rem; font-size: 0\.75rem; opacity: 0\.8;">Photo by <a style="color: inherit; text-decoration: underline;" href="https:\/\/unsplash\.com\/@jane/);
  // Without a credit nothing extra is written.
  const bare = applyDirectEdit(plain, el({ tag: 'p', role: 'text', text: 'Hi', outerHTML: '<p>Hi</p>' }), {
    insert: { kind: 'image', src: 'images/a.webp', alt: '', position: 'before' },
  });
  assert.doesNotMatch(bare.code, /Photo by/);
  assert.ok(!bare.creditChanged);
});

check('credits: a moved photo takes its credit along', () => {
  const target = el({ tag: 'p', role: 'text', text: 'Some text', outerHTML: '<p>Some text</p>' });
  const result = applyDirectEdit(CREDIT_PAGE, oldImg(), { moveTo: { target, position: 'after' } });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.match(result.code, /<div class="frame aspect-\[4\/3\] overflow-hidden">\n {4}<\/div>\n {2}<\/div>\n {2}<p>Some text<\/p>\n {2}<img [^>]*>\n {2}<p class="mt-2 text-xs text-slate-500">Photo by <a[^>]*>Old Name<\/a>/);
  assert.strictEqual(result.code.match(/Photo by/g).length, 1);
  assert.ok(result.creditChanged);
});

check('credits: dropping a photo into an empty box replaces the credit the box was left with', () => {
  // A photo beside a box whose own photo was deleted earlier, with that
  // photo's credit still under the box.
  const code = [
    '<div data-aos="fade-up">',
    '  <img src="https://images.unsplash.com/photo-dog" alt="dog" width="1600" height="1067" style="max-width: 100%; height: auto;">',
    '  <div class="aspect-[4/3] rounded-2xl overflow-hidden">',
    '  </div>',
    '  <p class="mt-2 text-xs">Photo by <a class="underline" href="https://unsplash.com/@proxyclick">Proxyclick</a> on <a class="underline" href="https://unsplash.com/">Unsplash</a></p>',
    '</div>',
  ].join('\n');
  const dog = el({ tag: 'img', role: 'image', outerHTML: '<img src="https://images.unsplash.com/photo-dog" alt="dog" width="1600" height="1067" style="max-width: 100%; height: auto;">', attributes: { alt: 'dog' } });
  const box = el({ tag: 'div', outerHTML: '<div class="aspect-[4/3] rounded-2xl overflow-hidden">\n  </div>', attributes: { class: 'aspect-[4/3] rounded-2xl overflow-hidden' } });
  const result = applyDirectEdit(code, dog, { moveTo: { target: box, position: 'inside' } });
  assert.ok(result.ok, `expected ok, got: ${result.reason}`);
  assert.strictEqual(result.code, [
    '<div data-aos="fade-up">',
    '  <div class="aspect-[4/3] rounded-2xl overflow-hidden">',
    '    <img src="https://images.unsplash.com/photo-dog" alt="dog" width="1600" height="1067" style="max-width: 100%; height: auto;">',
    '  </div>',
    '</div>',
  ].join('\n'));
  assert.match(result.summary, /removed the old photo credit/);

  // A credited photo dropped into that box brings its own credit instead.
  const credited = [
    '<section>',
    '  <img src="https://images.unsplash.com/photo-cat" alt="cat">',
    '  <p class="credit">Photo by <a href="https://unsplash.com/@cat">Cat Person</a> on <a href="https://unsplash.com/">Unsplash</a></p>',
    '  <p>Between</p>',
    '  <div class="box"></div>',
    '  <p class="credit">Photo by <a href="https://unsplash.com/@gone">Gone</a> on <a href="https://unsplash.com/">Unsplash</a></p>',
    '</section>',
  ].join('\n');
  const cat = el({ tag: 'img', role: 'image', outerHTML: '<img src="https://images.unsplash.com/photo-cat" alt="cat">', attributes: { alt: 'cat' } });
  const moved = applyDirectEdit(credited, cat, { moveTo: { target: el({ tag: 'div', outerHTML: '<div class="box"></div>', attributes: { class: 'box' } }), position: 'inside' } });
  assert.ok(moved.ok, `expected ok, got: ${moved.reason}`);
  assert.strictEqual(moved.code, [
    '<section>',
    '  <p>Between</p>',
    '  <div class="box">',
    '    <img src="https://images.unsplash.com/photo-cat" alt="cat">',
    '  </div>',
    '  <p class="credit">Photo by <a href="https://unsplash.com/@cat">Cat Person</a> on <a href="https://unsplash.com/">Unsplash</a></p>',
    '</section>',
  ].join('\n'));
});
