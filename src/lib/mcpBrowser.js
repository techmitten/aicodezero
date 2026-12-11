import { App } from '@capacitor/app';
import { registerPlugin } from '@capacitor/core';
import { SecureStoragePlugin } from 'capacitor-secure-storage-plugin';
import { McpConnectionError, mcpUrl } from '../../electron/mcp/config.js';
import { ANDROID_CALLBACK, ANDROID_DEEP_LINK, HOSTED_ORIGIN, OAUTH_CHANNEL, WEB_CALLBACK } from '../../electron/mcp/oauth.js';
import { createMcpService } from '../../electron/mcp/service.js';
import { createMcpStore } from '../../electron/mcp/store.js';
import { isAndroid } from './desktop.js';
import { createBrowserCipher, createValueCipher } from './encryptedKeyStore.js';
import { CURRENT_VERSION } from './updates.js';
import { MCP_STORAGE_KEY, mcpSignInWindow } from './mcp.js';

const ANDROID_KEY = 'appblips-mcp-storage-key';
const AndroidMcpBrowser = registerPlugin('McpBrowser');

async function loadAndroidKey() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    let value;
    const { keys } = await SecureStoragePlugin.keys();
    if (keys.includes(ANDROID_KEY)) ({ value } = await SecureStoragePlugin.get({ key: ANDROID_KEY }));
    else {
      value = btoa(String.fromCharCode(...globalThis.crypto.getRandomValues(new Uint8Array(32))));
      await SecureStoragePlugin.set({ key: ANDROID_KEY, value });
    }
    return await subtle.importKey('raw', Uint8Array.from(atob(value), (char) => char.charCodeAt(0)),
      'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch {
    return null;
  }
}

function waitForReturn(state, signal, subscribe, open) {
  return new Promise((resolve, reject) => {
    let returned = false;
    let unsubscribe;
    const finish = (err, params) => {
      if (returned) return;
      returned = true;
      signal.removeEventListener('abort', abort);
      unsubscribe?.();
      if (err) reject(err);
      else resolve(params);
    };
    const abort = () => finish(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) return abort();
    Promise.resolve(subscribe((value) => {
      const params = new URLSearchParams(value);
      if (params.get('state') === state) finish(null, params);
    })).then((remove) => {
      if (returned) return remove();
      unsubscribe = remove;
      return open();
    }).catch((err) => finish(err));
  });
}

async function authorize(url, state, signal) {
  mcpUrl(url.href);
  if (isAndroid) {
    return waitForReturn(state, signal, async (receive) => {
      const listener = await App.addListener('appUrlOpen', ({ url: returned }) => {
        if (returned?.startsWith(`${ANDROID_DEEP_LINK}?`)) receive(new URL(returned).search);
      });
      return () => { void listener.remove(); };
    }, () => AndroidMcpBrowser.open({ url: url.href }));
  }
  const windowForLogin = mcpSignInWindow();
  if (!windowForLogin || windowForLogin.closed) throw new McpConnectionError('Open sign-in again to authorize this MCP server.', 'auth');
  return waitForReturn(state, signal, (receive) => {
    const channel = new BroadcastChannel(OAUTH_CHANNEL);
    channel.onmessage = ({ data }) => {
      if (typeof data === 'string' && data.length <= 8192) receive(data);
    };
    return () => channel.close();
  }, () => { windowForLogin.location.replace(url.href); });
}

let service;
export function browserMcp() {
  if (service) return service;
  let key;
  const cipher = isAndroid ? createValueCipher(() => (key ??= loadAndroidKey())) : createBrowserCipher('mcp-servers');
  const store = createMcpStore({
    load() {
      try {
        const rows = JSON.parse(localStorage.getItem(MCP_STORAGE_KEY) || '[]');
        return Array.isArray(rows) ? rows.filter((row) => row?.config?.id && row.revision) : [];
      } catch { return []; }
    },
    save(rows) {
      if (rows.length) localStorage.setItem(MCP_STORAGE_KEY, JSON.stringify(rows));
      else localStorage.removeItem(MCP_STORAGE_KEY);
    },
    ...cipher,
    lock: (fn) => globalThis.navigator?.locks?.request('appblips-mcp-store', fn) ?? fn(),
  });
  const redirectUrl = isAndroid ? HOSTED_ORIGIN + ANDROID_CALLBACK : location.origin + WEB_CALLBACK;
  service = createMcpService({
    store,
    browser: true,
    version: CURRENT_VERSION,
    oauth: {
      redirectUrl,
      authorize,
      native: isAndroid,
      clientMetadataUrl: isAndroid ? `${HOSTED_ORIGIN}/mcp-client-android.json`
        : location.origin === HOSTED_ORIGIN || location.origin === 'https://web.aicodezero.com'
          ? `${HOSTED_ORIGIN}/mcp-client-web.json` : undefined,
    },
  });
  return service;
}
