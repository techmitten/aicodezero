// Android (Capacitor) host. The Android app is the normal dist/ build in a
// WebView, served from https://localhost by Capacitor; there is no server
// process and no Electron main, so nothing would answer /api/*. This module
// answers it inside the page instead, with the same Fetch-only handlers
// server.js and electron/main.js use (one implementation, no drift): it wraps
// window.fetch and routes same-origin /api/* requests to them.
//
// Only loaded when main.jsx sees Capacitor's Android bridge, through a dynamic
// import, so the desktop and browser bundles never fetch this chunk.
//
// Security notes, since this differs from the other hosts:
// - Saved keys live in the Android Keystore (capacitor-secure-storage-plugin),
//   not in localStorage, and are only read into this page's memory. The page
//   is the privileged context here, as Electron's main process is on desktop.
// - Generated apps run in sandboxed iframes with their own window.fetch, which
//   this wrapper never touches: their /api/* requests go to Capacitor's static
//   file server and never reach a handler or a key.
// - AI requests go straight from the WebView to the provider (every cloud
//   preset answers CORS for https://localhost) so replies still stream. Surge
//   and Pollinations don't allow CORS, or hide the headers Pollinations needs,
//   so they go through Capacitor's native HTTP, which doesn't stream but
//   doesn't need to there. Pixabay does too, since its image CDN isn't
//   promised to allow CORS, and so does Tavily, whose docs don't promise it.

import { CapacitorHttp } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { handleChatProxy } from '../../electron/server/chatProxy.js';
import { handleProviderApi } from '../../electron/server/providerApi.js';
import { handleSurgeApi } from '../../electron/server/surgeApi.js';
import { handleVercelApi } from '../../electron/server/vercelApi.js';
import { handlePollinationsApi } from '../../electron/server/pollinationsApi.js';
import { handlePixabayApi } from '../../electron/server/pixabayApi.js';
import { handleTavilyApi } from '../../electron/server/tavilyApi.js';
import { handleImageGenApi } from '../../electron/server/imageGenApi.js';
import { handleWebToolsApi } from '../../electron/server/webToolsApi.js';
import { createAppUnsplashApi } from '../../electron/server/unsplashApi.js';
import { createAppModerationApi } from '../../electron/server/moderationApi.js';
import { createAppStoreApi } from '../../electron/server/storeApi.js';
import { handleSeoScanApi } from '../../electron/server/seoScanApi.js';
import { createRemixApi } from '../../electron/server/remixApi.js';
import { withSavedProvider } from '../../electron/server/savedProvider.js';
import { logError } from './errorLog.js';
import { bytesToBase64 as toBase64 } from './siteImages.js';

const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

// browserKeys.js's store interface (keyFor/describe sync, save/clear async), backed by
// the Keystore. Read once at startup so keyFor can stay synchronous.
async function createSecureKeyStore(name) {
  let state = { id: '', key: '' };
  try {
    const saved = JSON.parse((await SecureStoragePlugin.get({ key: name })).value);
    if (typeof saved?.id === 'string' && typeof saved.key === 'string') state = { id: saved.id, key: saved.key };
  } catch {
    // get() rejects when nothing is saved yet; an unreadable entry is treated
    // the same (not logged: the message could quote the key).
  }
  const persist = async () => {
    if (state.key) await SecureStoragePlugin.set({ key: name, value: JSON.stringify(state) });
    else await SecureStoragePlugin.remove({ key: name }).catch(() => {});
  };
  return {
    keyFor: (id) => (id && id === state.id ? state.key : ''),
    describe: () => ({ id: state.id, hasKey: Boolean(state.key) }),
    async save(id, key) {
      state = { id, key };
      await persist();
    },
    async clear() {
      state = { id: '', key: '' };
      await persist();
    },
  };
}

// The AI Images keys (one per image provider, plus the default provider) as
// one Keystore entry, in imageGenApi.js's async store interface.
const IMAGE_PROVIDERS = ['gemini', 'openai', 'openrouter'];
async function createSecureImageKeyStore(name) {
  let state = { defaultProvider: '', keys: {} };
  try {
    const saved = JSON.parse((await SecureStoragePlugin.get({ key: name })).value);
    if (saved && typeof saved === 'object') {
      const keys = {};
      for (const id of IMAGE_PROVIDERS) if (typeof saved.keys?.[id] === 'string' && saved.keys[id]) keys[id] = saved.keys[id];
      state = { defaultProvider: IMAGE_PROVIDERS.includes(saved.defaultProvider) ? saved.defaultProvider : '', keys };
    }
  } catch { /* nothing saved yet, or unreadable (not logged: it holds keys) */ }
  const persist = async () => {
    if (Object.keys(state.keys).length) await SecureStoragePlugin.set({ key: name, value: JSON.stringify(state) });
    else await SecureStoragePlugin.remove({ key: name }).catch(() => {});
  };
  return {
    describe: async () => ({
      keys: Object.fromEntries(IMAGE_PROVIDERS.map((id) => [id, state.keys[id] ? state.keys[id].slice(-4) : ''])),
      defaultProvider: state.defaultProvider,
      protection: 'keystore',
    }),
    keyFor: async (id) => state.keys[id] || '',
    async save(id, key) {
      if (!IMAGE_PROVIDERS.includes(id)) return;
      state = { ...state, keys: { ...state.keys, [id]: key } };
      await persist();
    },
    async clear(id) {
      const keys = { ...state.keys };
      delete keys[id];
      state = { defaultProvider: state.defaultProvider === id ? '' : state.defaultProvider, keys };
      await persist();
    },
    async setDefault(id) {
      if (!IMAGE_PROVIDERS.includes(id)) return;
      state = { ...state, defaultProvider: id };
      await persist();
    },
  };
}

// Statuses whose Response must have a null body.
const NULL_BODY = new Set([101, 204, 205, 304]);

// A fetch() over CapacitorHttp, covering what surgeApi.js, pollinationsApi.js
// and pixabayApi.js send: string or byte bodies, plain-object headers. The
// response body is text (JSON arrives parsed and is re-serialized), except
// when the request accepts only images (Pixabay's photo downloads): those
// cross the bridge as base64 and become bytes again.
// AbortSignal.timeout isn't honoured natively, so the same two minutes are
// set as the native read timeout.
async function nativeFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  const body = init.body;
  const bytes = body instanceof Uint8Array ? body : body instanceof ArrayBuffer ? new Uint8Array(body) : null;
  const headers = new Headers(init.headers || {});
  const wantsImage = /^image\//i.test(headers.get('accept') || '');
  const response = await CapacitorHttp.request({
    url,
    method: init.method || 'GET',
    headers: Object.fromEntries(headers),
    // Binary bodies (Surge's gzipped tarball) cross the bridge as base64.
    ...(bytes ? { data: toBase64(bytes), dataType: 'file' } : body != null ? { data: String(body) } : {}),
    responseType: wantsImage ? 'blob' : 'text',
    connectTimeout: 30_000,
    readTimeout: 120_000,
  });
  const text = typeof response.data === 'string' ? response.data : JSON.stringify(response.data ?? null);
  let responseBody = text;
  if (wantsImage && response.status >= 200 && response.status < 300) {
    try {
      responseBody = fromBase64(text);
    } catch { /* not base64 (an error page): pass the text on */ }
  }
  return new Response(NULL_BODY.has(response.status) ? null : responseBody, {
    status: response.status,
    headers: response.headers,
  });
}

// No environment on a phone: the provider always comes from Settings → AI.
const ENV = {};

export async function installAndroidApi() {
  const [keys, surgeTokens, vercelTokens, pollinationsKeys, pixabayKeys, tavilyKeys, imageKeys] = await Promise.all([
    createSecureKeyStore('provider-key'),
    createSecureKeyStore('surge-token'),
    createSecureKeyStore('vercel-token'),
    createSecureKeyStore('pollinations-key'),
    createSecureKeyStore('pixabay-key'),
    createSecureKeyStore('tavily-key'),
    createSecureImageKeyStore('image-keys'),
  ]);
  const webFetch = window.fetch.bind(window);

  const unsplashApi = createAppUnsplashApi({ fetch: nativeFetch });
  const moderationApi = createAppModerationApi({ fetch: nativeFetch });
  const storeApi = createAppStoreApi({ fetch: nativeFetch });

  // The same routes, in the same order, as server.js.
  const routes = [
    ['/api/chat', (request) => withSavedProvider(request, keys).then((r) => handleChatProxy(r, ENV))],
    ['/api/provider', (request) => handleProviderApi(request, ENV, keys)],
    ['/api/surge', (request) => handleSurgeApi(request, ENV, surgeTokens, { fetch: nativeFetch })],
    ['/api/vercel', (request) => handleVercelApi(request, ENV, vercelTokens, { fetch: nativeFetch })],
    ['/api/pollinations', (request) => handlePollinationsApi(request, ENV, pollinationsKeys, { fetch: nativeFetch })],
    ['/api/pixabay', (request) => handlePixabayApi(request, ENV, pixabayKeys, { fetch: nativeFetch })],
    ['/api/tavily', (request) => handleTavilyApi(request, ENV, tavilyKeys, { fetch: nativeFetch })],
    // Gemini, OpenAI and OpenRouter answer CORS, so images come straight to
    // the WebView (large base64 replies don't cross the native bridge).
    ['/api/images/ai', (request) => handleImageGenApi(request, ENV, imageKeys, { fetch: webFetch })],
    ['/api/web', (request) => withSavedProvider(request, keys).then((r) => handleWebToolsApi(r, ENV, { fetch: nativeFetch }))],
    // The photo library, through AI Code Zero's hosted server (unsplashApi.js).
    ['/api/unsplash', (request) => unsplashApi(request, ENV)],
    // Content checks, through AI Code Zero's hosted server (moderationApi.js),
    // which holds the moderation key.
    ['/api/moderation', (request) => moderationApi(request, ENV)],
    // App Store reviews, kept by AI Code Zero's hosted server (storeApi.js).
    ['/api/store', (request) => storeApi(request, ENV)],
    ['/api/seo/scan', (request) => handleSeoScanApi(request, ENV, { fetch: nativeFetch })],
    ['/api/remix', (request) => createRemixApi({ fetchImpl: nativeFetch })(request)],
  ];
  const routeFor = (url) => (url.origin === window.location.origin
    ? routes.find(([path]) => url.pathname === path || url.pathname.startsWith(`${path}/`))?.[1]
    : undefined);

  window.fetch = (input, init) => {
    let url;
    try {
      url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    } catch {
      return webFetch(input, init);
    }
    const handle = routeFor(url);
    if (!handle) return webFetch(input, init);
    const request = new Request(input instanceof Request ? input : url, init);
    if (request.signal.aborted) return Promise.reject(request.signal.reason);
    return Promise.resolve()
      .then(() => handle(request))
      .then((response) => {
        if (!response.body) return response;
        // Stop must behave like a real fetch: a pending read rejects with the
        // abort, and cancelling the upstream body stops the provider
        // generating (and billing) the rest of the reply.
        const { readable, writable } = new TransformStream();
        response.body.pipeTo(writable, { signal: request.signal }).catch(() => {});
        return new Response(readable, { status: response.status, statusText: response.statusText, headers: response.headers });
      })
      .catch((err) => {
        logError(`[android] ${url.pathname} failed`, err);
        return new Response(JSON.stringify({ error: 'Internal error.' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      });
  };
}

// Overlays the back button should close before it leaves the app. Lists that
// are always on screen (role="listbox") are left out.
const OVERLAYS = '.modal-scrim, [aria-modal="true"], [role="dialog"], [role="menu"], details[open]';
const visibleOverlays = () => [...document.querySelectorAll(OVERLAYS)].filter((el) => el.getClientRects().length > 0);
const isStillOpen = (el) => el.isConnected && el.getClientRects().length > 0 && (el.tagName !== 'DETAILS' || el.open);
const nextFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

// Android's back button. Without a listener Capacitor finishes the activity,
// so one press would close AI Code Zero even with a menu open. Instead: close the
// top overlay the way a keyboard user would (Escape), or with its Close
// button for the modals that don't listen for Escape; with nothing open,
// send the app to the background (projects are already saved).
export async function installAndroidBackButton() {
  const { App } = await import('@capacitor/app');
  // Forward `aicodezero://remix?url=...` deep links to the React app.
  await App.addListener('appUrlOpen', ({ url }) => {
    if (url) window.dispatchEvent(new CustomEvent('aicodezero:remix', { detail: url }));
  });
  App.getLaunchUrl().then((res) => {
    if (res?.url) window.dispatchEvent(new CustomEvent('aicodezero:remix', { detail: res.url }));
  }).catch(() => {});
  let busy = false;
  await App.addListener('backButton', async () => {
    if (busy) return;
    busy = true;
    try {
      const open = visibleOverlays();
      if (open.length) {
        const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document;
        target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        await nextFrames();
        if (open.some((el) => !isStillOpen(el))) return;
        const top = open[open.length - 1].closest('.modal-scrim') || open[open.length - 1];
        const close = top.querySelector('button[aria-label="Close"], button[aria-label^="Close "]');
        if (close && !close.disabled) {
          close.click();
          return;
        }
      }
      await App.minimizeApp();
    } catch (err) {
      logError('[android] back button failed', err);
    } finally {
      busy = false;
    }
  });
}
