// What turns an App Store app into an installable PWA: its web app manifest,
// a small service worker, and the tags and install button added to each of
// its pages. The apps themselves are left as they were approved.

export const MANIFEST_PATH = '/manifest.webmanifest';
export const SW_PATH = '/sw.js';

export function manifestFor(entry) {
  return {
    id: '/',
    name: entry.name,
    short_name: entry.name.length > 12 ? entry.name.split(/\s+/).slice(0, 2).join(' ').slice(0, 12) : entry.name,
    description: entry.description,
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: entry.background,
    theme_color: entry.themeColor,
    categories: [entry.kind === 'game' ? 'games' : 'productivity'],
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    ],
  };
}

// Network first, so an update shows up on the next open; the last copy of
// every page and file (CDN scripts included) when offline. `version` names
// the cache, so a new approval starts clean.
export const serviceWorkerFor = (version) => `// AI Code Zero App Store service worker
const CACHE = ${JSON.stringify(`app-${version}`)};
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(['/', '/icon-192.png'])).catch(() => {}));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || !/^https?:/.test(request.url)) return;
  event.respondWith(fetch(request).then((response) => {
    if (response.ok || response.type === 'opaque') {
      const copy = response.clone();
      caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
    }
    return response;
  }).catch(() => caches.match(request, { ignoreSearch: request.mode === 'navigate' })
    .then((cached) => cached || (request.mode === 'navigate' ? caches.match('/') : undefined))
    .then((cached) => cached || Response.error())));
});
`;

// JSON for an inline <script>: nothing in it can close the tag.
const scriptJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
const attr = (value) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

// The install prompt. Clicking "Install" in the App Store opens the app with
// ?install=1, which shows a dialog whose button asks the browser to install
// the app natively. The app page is loaded but kept hidden behind the dialog;
// dismissing it closes that window, or shows the app where a script isn't
// allowed to close it. On an ordinary visit, a smaller pill appears instead when the browser offers installing
// (beforeinstallprompt). Where the page can't ask (Safari, Firefox), the
// dialog says how to install. Never inside a frame (the App Store's own
// preview) or once installed.
const installScript = (name) => `(() => {
  const NAME = ${scriptJson(name)};
  try { if ('serviceWorker' in navigator) navigator.serviceWorker.register(${scriptJson(SW_PATH)}).catch(() => {}); } catch {}
  let framed = true;
  try { framed = window.top !== window; } catch {}
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (framed || standalone) return;
  const asked = new URLSearchParams(location.search).has('install');
  let dismissed = false;
  try { dismissed = sessionStorage.getItem('acz-install-dismissed') === '1'; } catch {}
  if (dismissed && !asked) return;
  // Asked from the App Store (?install=1): the app page stays loaded, since
  // that is what the browser installs, but none of it is ever shown. This
  // script runs in <head>, before the body paints, so hiding the body (and
  // keeping the dialog's host visible) leaves only a plain backdrop. Not now
  // closes the window, falling back to showing the app if it can't be closed.
  let curtain = null;
  const raiseCurtain = () => {
    if (curtain) return;
    const parent = document.head || document.documentElement;
    if (!parent) return;
    curtain = document.createElement('style');
    curtain.id = 'acz-install-curtain';
    curtain.textContent = 'html{background:#0f172a;overflow:hidden}body{visibility:hidden}body>[data-acz-install]{visibility:visible}';
    parent.appendChild(curtain);
  };
  if (asked) raiseCurtain();
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const safari = /Safari/.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg/.test(ua);
  const hint = ios
    ? 'Tap Share, then Add to Home Screen.'
    : safari
      ? 'Choose File, then Add to Dock.'
      : 'Open your browser menu and choose Install app or Add to Home screen.';
  let deferred = null;
  let host = null;
  let closed = false;
  let escapeBound = false;
  const whenReady = (fn) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', fn, { once: true }) : fn());
  const reveal = () => {
    if (curtain) { curtain.remove(); curtain = null; }
    if (host) host.remove();
    host = null;
  };
  const close = (remember) => {
    closed = true;
    if (remember) {
      try { sessionStorage.setItem('acz-install-dismissed', '1'); } catch {}
      // Dismissed from the App Store (?install=1): that window was only opened
      // for the dialog, so close it. window.close() is asynchronous, so keep
      // the curtain and backdrop up until the window closes (falling back to
      // showing the app if the browser blocked closing).
      if (asked) {
        if (host && host.shadowRoot) host.shadowRoot.innerHTML = '';
        try { window.close(); } catch {}
        setTimeout(() => { if (!window.closed) reveal(); }, 500);
        return;
      }
    }
    reveal();
  };
  const install = async () => {
    if (!deferred) return;
    const event = deferred;
    deferred = null;
    try { event.prompt(); await event.userChoice; } catch {}
    close(false);
  };
  const mount = () => {
    if (!document.body) return null;
    if (!host) {
      host = document.createElement('div');
      host.setAttribute('data-acz-install', '');
      document.body.appendChild(host);
    }
    return host.shadowRoot || host.attachShadow({ mode: 'open' });
  };
  const pill = () => {
    const root = mount();
    if (!root) return;
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:calc(100vw - 32px)';
    root.innerHTML = '<style>:host{all:initial}.acz-pill{font:500 14px/1.4 system-ui,-apple-system,sans-serif;display:flex;align-items:center;gap:8px;padding:8px 8px 8px 14px;border-radius:14px;background:#111827;color:#fff;box-shadow:0 10px 30px rgba(0,0,0,.35)}button{font:inherit;border:0;border-radius:10px;cursor:pointer}.acz-go{background:#6366f1;color:#fff;padding:8px 14px;font-weight:600}.acz-x{background:transparent;color:#cbd5e1;width:32px;height:32px;font-size:18px;line-height:1}</style><div class="acz-pill" role="region" aria-label="Install app"><button class="acz-go" type="button"></button><button class="acz-x" type="button" aria-label="Dismiss">\\u00d7</button></div>';
    const go = root.querySelector('.acz-go');
    go.textContent = 'Install ' + NAME;
    go.onclick = install;
    root.querySelector('.acz-x').onclick = () => close(true);
  };
  // While the browser decides whether it can install (beforeinstallprompt),
  // show the app's icon and name on the backdrop instead of a blank screen.
  const splash = () => {
    const root = mount();
    if (!root) return;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a';
    root.innerHTML = '<style>:host{all:initial}.acz-wait{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:600 15px/1.4 system-ui,-apple-system,sans-serif;color:#cbd5e1}.acz-wait img{width:72px;height:72px;border-radius:18px;object-fit:cover;box-shadow:0 10px 30px rgba(0,0,0,.35)}.acz-wait span{max-width:80vw;text-align:center}</style><div class="acz-wait"><img src="/icon-192.png" alt=""><span></span></div>';
    root.querySelector('span').textContent = NAME;
    const icon = root.querySelector('img');
    icon.addEventListener('error', () => icon.remove());
  };
  const modal = (message) => {
    const root = mount();
    if (!root) return;
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:#0f172a';
    root.innerHTML = '<style>:host{all:initial}.acz-modal{width:min(360px,100%);padding:24px;border-radius:20px;background:#fff;color:#0f172a;box-shadow:0 24px 64px -12px rgba(0,0,0,.5);text-align:center;font:400 14px/1.5 system-ui,-apple-system,sans-serif;box-sizing:border-box}.acz-icon{width:64px;height:64px;border-radius:15px;object-fit:cover;box-shadow:0 1px 2px rgba(0,0,0,.15)}h2{margin:14px 0 0;font-size:19px;line-height:1.25;font-weight:600}.acz-desc{margin:6px 0 0;color:#475569}.acz-hint{margin:12px 0 0;padding:10px 12px;border-radius:10px;background:#eef2ff;color:#3730a3;font-size:13px;text-align:left}.acz-actions{display:flex;flex-direction:column;gap:8px;margin-top:20px}.acz-actions button{font:inherit;font-weight:600;border:0;border-radius:12px;padding:11px 16px;cursor:pointer}.acz-go{background:#4f46e5;color:#fff}.acz-later{background:#f1f5f9;color:#334155}@media (prefers-color-scheme: dark){.acz-modal{background:#17171c;color:#f8fafc}.acz-desc{color:#94a3b8}.acz-hint{background:rgba(99,102,241,.16);color:#c7d2fe}.acz-later{background:#26262e;color:#cbd5e1}}</style><div class="acz-modal" role="dialog" aria-modal="true" aria-labelledby="acz-install-title"><img class="acz-icon" src="/icon-192.png" alt=""><h2 id="acz-install-title"></h2><p class="acz-desc">Install this app on your device for quick access and full-screen use.</p><p class="acz-hint"></p><div class="acz-actions"><button class="acz-go" type="button"></button><button class="acz-later" type="button">Not now</button></div></div>';
    root.querySelector('#acz-install-title').textContent = 'Install ' + NAME;
    const icon = root.querySelector('.acz-icon');
    icon.addEventListener('error', () => { icon.style.display = 'none'; });
    const hintEl = root.querySelector('.acz-hint');
    if (deferred) hintEl.remove(); else hintEl.textContent = message || hint;
    const go = root.querySelector('.acz-go');
    go.textContent = 'Install ' + NAME;
    if (deferred) go.onclick = install; else go.remove();
    root.querySelector('.acz-later').onclick = () => close(true);
    if (!escapeBound) {
      escapeBound = true;
      addEventListener('keydown', (event) => { if (event.key === 'Escape' && host) close(true); });
    }
  };
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    if (closed) return;
    deferred = event;
    whenReady(() => (asked ? modal('') : pill()));
  });
  addEventListener('appinstalled', () => close(false));
  if (asked) {
    whenReady(() => {
      raiseCurtain();
      if (closed) return;
      if (deferred) modal('');
      else {
        splash();
        setTimeout(() => { if (!deferred && !closed) modal(hint); }, 1500);
      }
    });
  }
})();`;

// The tags to add inside <head>.
export const headTagsFor = (entry) => [
  `<link rel="manifest" href="${MANIFEST_PATH}">`,
  `<meta name="theme-color" content="${attr(entry.themeColor)}">`,
  '<link rel="apple-touch-icon" href="/icon-192.png">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  `<meta name="apple-mobile-web-app-title" content="${attr(entry.name)}">`,
  `<script>${installScript(entry.name)}</script>`,
].join('\n');

// The page with the tags added: right after <head>, or at the very start
// when a page has none. A page's own manifest link is replaced, since the
// App Store's is the one that installs.
export function injectPwa(html, entry) {
  const cleaned = html.replace(/<link\b[^>]*\brel\s*=\s*["']?manifest["']?[^>]*>/gi, '');
  const tags = headTagsFor(entry);
  const head = cleaned.match(/<head\b[^>]*>/i);
  if (head) return cleaned.slice(0, head.index + head[0].length) + '\n' + tags + cleaned.slice(head.index + head[0].length);
  const doctype = cleaned.match(/^\s*<!doctype[^>]*>/i);
  if (doctype) return doctype[0] + '\n' + tags + cleaned.slice(doctype[0].length);
  return tags + cleaned;
}
