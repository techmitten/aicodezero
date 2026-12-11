// AppBlips desktop (Electron main process).
//
// The renderer is the desktop build in dist/, served from the privileged
// custom scheme appblips://app. That gives it a stable origin (so UI
// preferences in localStorage persist) and lets the in-process request
// handlers answer /api/* directly: they take a Fetch Request and return a
// Response, which is exactly what protocol.handle expects, so streaming works
// unchanged and nothing listens on a network port.
//
// Projects live on disk (projectStore.js) and the AI provider key in the OS
// keychain (providerStore.js); the renderer reaches both only through the
// narrow IPC surface in preload.cjs.
import { app, BrowserWindow, Menu, dialog, ipcMain, protocol, safeStorage, session, shell } from 'electron';
import { readFile, rm, stat } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleChatProxy } from './server/chatProxy.js';
import { SECURITY_HEADERS, MIME_TYPES } from './server/staticFiles.js';
import { createProjectStore, isValidProjectId, writeFileAtomic, PROJECT_FILE } from './projectStore.js';
import { HASH_RE, mimeTypeFor } from '../src/lib/codebase/paths.js';
import { createProviderStore } from './providerStore.js';
import { createSurgeStore } from './surgeStore.js';
import { handleSurgeApi } from './server/surgeApi.js';
import { handleVercelApi } from './server/vercelApi.js';
import { handlePollinationsApi } from './server/pollinationsApi.js';
import { handlePixabayApi } from './server/pixabayApi.js';
import { handleTavilyApi } from './server/tavilyApi.js';
import { handleImageGenApi } from './server/imageGenApi.js';
import { createImageKeyStore } from './imageKeyStore.js';
import { createDesktopMcp } from './mcp/desktop.js';
import { handleWebToolsApi } from './server/webToolsApi.js';
import { createAppUnsplashApi } from './server/unsplashApi.js';
import { createAppModerationApi } from './server/moderationApi.js';
import { createAppStoreApi } from './server/storeApi.js';

// The built-in photo library: searches go to AppBlips's hosted server, which
// has the Unsplash key (or use UNSPLASH_ACCESS_KEY when the app is started
// with one).
const handleUnsplashApi = createAppUnsplashApi();
// Content checks (moderationApi.js) go to the same hosted server, which holds
// AppBlips's OpenAI moderation key; the app never has it.
const handleModerationApi = createAppModerationApi();
// App Store reviews are kept by the hosted server too (storeApi.js).
const handleStoreApi = createAppStoreApi();
import { handleSeoScanApi } from './server/seoScanApi.js';
import { createRemixApi } from './server/remixApi.js';
const handleRemixApi = createRemixApi();
import { resolveAddresses } from './server/dnsLookup.js';
import { withSavedProvider } from './server/savedProvider.js';
import { createUpdater } from './updater.js';
import { resolveProjectsPath } from './projectPaths.js';

// fixed AppBlips id: kept so the page origin and its localStorage survive any rename.
const SCHEME = 'appblips';
const APP_ORIGIN = `${SCHEME}://app`;
const APP_DIR = fileURLToPath(new URL('..', import.meta.url));
const DIST_DIR = join(APP_DIR, 'dist');
const DOCS_URL = 'https://docs.appblips.com';

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}]);

// fixed AppBlips id: the data folder every release up to 0.1.44 used. The
// packaged package.json has no productName (it's only in electron-builder.yml),
// so Electron named the app and the folder after package.json's "name":
// lowercase "appblips" (~/.config/appblips on Linux). That folder holds
// projects, settings, the encrypted keys and the page's localStorage, so stay
// on it. Lowercase matters on Linux; Windows paths ignore case.
// Must run before anything reads userData (including the instance lock).
app.setPath('userData', join(app.getPath('appData'), 'appblips'));

// One instance at a time: two processes writing the same project files would race.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let projectStore;
let providerStore;
let surgeStore;
let vercelStore;
let pollinationsStore;
let pixabayStore;
let tavilyStore;
let imageKeyStore;
let mcpService;
let updater;
// Set once queued project writes are on disk, so the next quit goes ahead.
let flushed = false;

// ---- Settings (projects folder location) -----------------------------------
const settingsFile = () => join(app.getPath('userData'), 'settings.json');
// New installs keep projects in the app's own data folder, where nobody tidying
// Documents deletes them by accident. Updates keep it, but uninstalling or
// resetting the Microsoft Store version deletes it (Windows removes a packaged
// app's AppData), so Settings → Data still offers Export and another folder.
// Where versions before 0.1.9 put them. An install with projects there keeps it.
const legacyProjectsRoot = () => join(app.getPath('documents'), 'AppBlips', 'Projects');

function hasProjects(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .some((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, PROJECT_FILE)));
  } catch {
    return false; // no such folder
  }
}

// Saved once chosen, so the folder never changes under the user later (e.g.
// after they delete every project in the old one).
function resolveProjectsRoot() {
  const saved = readSettings().projectsRoot;
  const root = resolveProjectsPath({ saved, userData: app.getPath('userData'), legacy: legacyProjectsRoot(), hasProjects });
  if (root !== saved) {
    writeSettings({ projectsRoot: root }).catch((err) => console.warn('[main] could not save the projects folder', err));
  }
  return root;
}

function readSettings() {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8')) || {};
  } catch (err) {
    if (err.code !== 'ENOENT') console.warn('[main] ignoring unreadable settings file', settingsFile(), err);
    return {};
  }
}

async function writeSettings(patch) {
  await writeFileAtomic(settingsFile(), JSON.stringify({ ...readSettings(), ...patch }, null, 2));
}

// ---- Server handlers --------------------------------------------------------
// The one /api/chat handler answers in-process. The desktop app is single-user,
// so the provider saved in Settings → AI travels with each request (see
// withSavedProvider).
// /api/surge/* (Publish) uses the Surge token from surgeStore.js the same way,
// /api/pollinations/* the Pollinations key, /api/pixabay/* the Pixabay key and
// /api/tavily/* the Tavily key. /api/web/* (web search) uses the
// same provider as /api/chat.

const withSecurityHeaders = (response) => {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

async function serveStatic(pathname) {
  const requested = decodeURIComponent(pathname);
  const safePath = normalize(join(DIST_DIR, requested));
  if (!safePath.startsWith(DIST_DIR + sep) && safePath !== DIST_DIR) {
    return new Response('Bad request', { status: 400, headers: SECURITY_HEADERS });
  }
  const indexFile = join(DIST_DIR, 'index.html');
  let filePath = requested === '/' ? indexFile : safePath;
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = join(filePath, 'index.html');
    await stat(filePath);
  } catch {
    filePath = indexFile; // SPA fallback
  }
  try {
    const body = await readFile(filePath);
    return new Response(body, {
      status: 200,
      headers: {
        ...SECURITY_HEADERS,
        'Content-Type': MIME_TYPES[extname(filePath)] || 'application/octet-stream',
        'Cache-Control': filePath === indexFile ? 'no-cache' : 'public, max-age=3600',
      },
    });
  } catch (err) {
    console.error('[main] could not read app file', filePath, err);
    return new Response('Not found — run `npm run build` first.', { status: 404, headers: SECURITY_HEADERS });
  }
}

// Images, fonts and other files of imported codebases, for the sandboxed
// preview: appblips://assets/<projectId>/<sha256>.<ext>. A separate host, so
// a different origin from appblips://app: even an SVG opened on its own could
// not reach the app's storage, and `CSP: sandbox` gives such a document an
// opaque origin anyway. The preview frame is opaque-origin, so fonts and
// fetch() need ACAO: *. Only content-addressed blobs of a known project id
// can be named; folder names never come from the URL.
const ASSET_PATH_RE = /^\/([A-Za-z0-9_-]{1,128})\/([a-f0-9]{64})(\.[a-z0-9]{1,8})?$/;

async function serveAsset(request, url) {
  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': 'sandbox',
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers });
  const match = url.pathname.match(ASSET_PATH_RE);
  if (!match || !isValidProjectId(match[1]) || !HASH_RE.test(match[2])) return new Response('Not found', { status: 404, headers });
  const bytes = await projectStore.readBlob(match[1], match[2]);
  if (!bytes) return new Response('Not found', { status: 404, headers });
  return new Response(request.method === 'HEAD' ? null : bytes, {
    status: 200,
    headers: {
      ...headers,
      'Content-Type': mimeTypeFor(`x${match[3] || ''}`),
      'Content-Length': String(bytes.length),
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}

async function handleAppRequest(request) {
  const url = new URL(request.url);
  if (url.host === 'assets') {
    try {
      return await serveAsset(request, url);
    } catch (err) {
      console.error('[desktop] asset request failed:', err);
      return new Response('Not found', { status: 404 });
    }
  }
  if (url.host !== 'app') return new Response('Not found', { status: 404 });
  try {
    switch (url.pathname) {
      case '/api/chat':
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
        return withSecurityHeaders(await handleChatProxy(await withSavedProvider(request, providerStore), process.env));
      case '/api/surge':
      case '/api/surge/login':
      case '/api/surge/publish':
      case '/api/surge/unpublish':
      case '/api/surge/domain':
      case '/api/surge/encrypt':
      case '/api/surge/verify':
        return withSecurityHeaders(await handleSurgeApi(request, process.env, surgeStore));
      case '/api/vercel':
      case '/api/vercel/token':
      case '/api/vercel/publish':
      case '/api/vercel/status':
      case '/api/vercel/unpublish':
        return withSecurityHeaders(await handleVercelApi(request, process.env, vercelStore));
      case '/api/pollinations':
      case '/api/pollinations/login':
      case '/api/pollinations/login/check':
      case '/api/pollinations/image':
      case '/api/pollinations/agent':
      case '/api/pollinations/agent/chat':
      case '/api/pollinations/agent/computer':
        return withSecurityHeaders(await handlePollinationsApi(request, process.env, pollinationsStore));
      case '/api/pixabay':
      case '/api/pixabay/key':
      case '/api/pixabay/search':
      case '/api/pixabay/download':
        return withSecurityHeaders(await handlePixabayApi(request, process.env, pixabayStore));
      case '/api/tavily':
      case '/api/tavily/key':
      case '/api/tavily/search':
        return withSecurityHeaders(await handleTavilyApi(request, process.env, tavilyStore));
      // AI Images (Settings → Extensions), with the image keys from imageKeyStore.js.
      case '/api/images/ai':
      case '/api/images/ai/key':
      case '/api/images/ai/default':
      case '/api/images/ai/generate':
        return withSecurityHeaders(await handleImageGenApi(request, process.env, imageKeyStore));
      // DeepSeek web search for the AI, with the same saved key as /api/chat.
      case '/api/web/status':
      case '/api/web/search':
      case '/api/web/fetch':
        return withSecurityHeaders(await handleWebToolsApi(await withSavedProvider(request, providerStore), process.env));
      case '/api/unsplash/status':
      case '/api/unsplash/search':
      case '/api/unsplash/track':
        return withSecurityHeaders(await handleUnsplashApi(request, process.env));
      case '/api/moderation':
        return withSecurityHeaders(await handleModerationApi(request, process.env));
      case '/api/store/ratings':
      case '/api/store/votes':
        return withSecurityHeaders(await handleStoreApi(request, process.env));
      case '/api/seo/scan':
        return withSecurityHeaders(await handleSeoScanApi(request, process.env, { lookup: resolveAddresses }));
      case '/api/remix':
        return withSecurityHeaders(await handleRemixApi(request));
      default:
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          return new Response('Method not allowed', { status: 405, headers: SECURITY_HEADERS });
        }
        return await serveStatic(url.pathname);
    }
  } catch (err) {
    console.error('[desktop] request failed:', url.pathname, err);
    return new Response(JSON.stringify({ error: 'Internal error.' }), {
      status: 500,
      headers: { ...SECURITY_HEADERS, 'Content-Type': 'application/json' },
    });
  }
}

// ---- IPC ---------------------------------------------------------------------
// Only the app's own top-level page may call these: not a blob: window opened
// with generated code, and not the sandboxed preview iframe.
const fromApp = (event) => {
  const frame = event.senderFrame;
  return Boolean(frame && frame.parent === null && frame.url.startsWith(`${APP_ORIGIN}/`));
};

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!fromApp(event)) throw new Error('Not allowed.');
    return fn(...args);
  });
}

// Whether any provider is usable without Settings → AI (env vars set by a
// power user launching from a terminal).

function registerIpc() {
  handle('desktop:projects:list', async () => ({
    projects: await projectStore.list(),
    orphanAppData: await projectStore.orphanAppData(),
  }));
  handle('desktop:projects:save', (row) => projectStore.save(row));
  handle('desktop:projects:delete', (id) => projectStore.remove(id));
  handle('desktop:appData:save', (id, map) => projectStore.saveAppData(id, map));
  handle('desktop:blobs:put', (id, entries) => projectStore.putBlobs(id, entries));
  handle('desktop:blobs:get', (id, hashes) => projectStore.getBlobs(id, hashes));
  handle('desktop:blobs:missing', (id, hashes) => projectStore.missingBlobs(id, hashes));

  handle('desktop:mcp:run', (action, data) => mcpService.run(action, data));

  handle('desktop:provider:get', () => providerStore.describe());
  handle('desktop:provider:set', (patch) => providerStore.set(patch));
  handle('desktop:provider:clear', (options) => providerStore.clear({ resetOnboarding: options?.resetOnboarding === true }));
  handle('desktop:provider:models', (input) => providerStore.listModels(input));

  handle('desktop:update:check', (options) => updater.check({ force: options?.force === true }));
  // A failed install leaves the app running: take back what beforeInstall gave up.
  handle('desktop:update:install', () => updater.install().catch((err) => {
    flushed = false;
    app.requestSingleInstanceLock();
    throw err;
  }));

  handle('desktop:folder:get', () => projectStore.root);
  handle('desktop:folder:open', async (id) => {
    const target = id && isValidProjectId(id) ? projectStore.folderOf(id) : null;
    const error = await shell.openPath(target || projectStore.root);
    if (error) throw new Error(error);
  });
  handle('desktop:remix:pending', () => {
    const url = pendingRemixUrl;
    pendingRemixUrl = '';
    return url;
  });

  // Returns { changed, root, moved }. The renderer reloads after a change, so
  // its in-memory copy is rebuilt from the new folder.
  handle('desktop:folder:choose', async () => {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose a folder for your AppBlips projects',
      defaultPath: projectStore.root,
      properties: ['openDirectory', 'createDirectory'],
    });
    const target = picked.filePaths?.[0];
    if (picked.canceled || !target || normalize(target) === projectStore.root) {
      return { changed: false, root: projectStore.root, moved: 0 };
    }
    // Moving projects into a folder inside the current one could move a
    // project folder into itself.
    if (normalize(target).startsWith(projectStore.root + sep)) {
      throw new Error('Choose a folder outside the current projects folder');
    }
    let move = false;
    const count = await projectStore.count();
    if (count > 0) {
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['Move projects', 'Leave them where they are', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
        message: `Move your ${count} ${count === 1 ? 'project' : 'projects'} to the new folder?`,
        detail: 'Projects left in the old folder will no longer appear in AppBlips until you switch back.',
      });
      if (response === 2) return { changed: false, root: projectStore.root, moved: 0 };
      move = response === 0;
    }
    const moved = await projectStore.changeRoot(target, { move });
    await writeSettings({ projectsRoot: projectStore.root });
    return { changed: true, root: projectStore.root, moved };
  });

  handle('desktop:app:quit', () => app.quit());
}

// ---- Windows & navigation -------------------------------------------------------
const isAppUrl = (url) => url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`);

// Applied to every web contents: the main window and the blob: window of an
// Open in new tab shell. A sandboxed app can only create blob:null URLs, so it
// cannot open a window of its own this way.
// window.open from the preview frame (it has allow-popups) ends up here
// too, and the handler can't tell the frame from the app's own page. A
// person clicks a link now and then; generated code could open hundreds of
// browser tabs or mail drafts in a loop, so external opens are spaced out.
const EXTERNAL_OPEN_GAP_MS = 1000;
// Settings → "Check now" on a Store install opens AppBlips in the Microsoft
// Store app. Only this exact URL is let through, never the scheme in general.
// Matches STORE_URL in src/lib/updates.js.
const STORE_APP_URL = 'ms-windows-store://pdp/?productid=9NK9SS4V2N1K';
// The same for a snap install, opening AppBlips in Ubuntu's App Center.
// Matches SNAP_STORE_URL in src/lib/updates.js.
const SNAP_APP_URL = 'snap://appblips';
// Puter's sign-in (src/lib/puterHost.js) is a pop-up that reports back to
// AppBlips through window.opener, so it opens as a child window here rather
// than in the system browser. Sandboxed, without Node, and it may move on to
// other https pages (a "Sign in with Google" step) but never to the app.
const isPuterSignIn = (url) => /^https:\/\/puter\.com\//i.test(url);
let lastExternalOpen = 0;
const openExternalPaced = (url) => {
  const now = Date.now();
  if (now - lastExternalOpen < EXTERNAL_OPEN_GAP_MS) {
    console.warn('[desktop] ignored a window.open that followed another too quickly:', url.slice(0, 120));
    return;
  }
  lastExternalOpen = now;
  shell.openExternal(url);
};

function lockDown(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`blob:${APP_ORIGIN}/`)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    if (isPuterSignIn(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    // mailto: for Publish's "Share by email": it only opens a draft in the
    // user's mail app, which they still have to send.
    if (/^(https?:\/\/|mailto:)/i.test(url) || url === STORE_APP_URL || url === SNAP_APP_URL) openExternalPaced(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url) && isAppUrl(contents.getURL())) return;
    // Within the Puter sign-in window (the only https window AppBlips opens).
    if (/^https:\/\//i.test(url) && /^https:\/\//i.test(contents.getURL())) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

// Generated apps can't ask for camera/mic/location/etc. without a prompt in a
// browser; Electron grants everything by default, so only allow harmless ones.
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock']);

// The one exception is the microphone for voice input (Whisper runs locally in
// the renderer): granted only to the app's own top-level page and only for
// audio, so generated code in the preview frame still can't listen, and
// nothing gets the camera.
const isAppPage = (details) => Boolean(
  details?.isMainFrame && details.requestingUrl?.startsWith(`${APP_ORIGIN}/`),
);
const allowMicRequest = (permission, details) => (
  permission === 'media'
  && isAppPage(details)
  && details.mediaTypes?.length > 0
  && details.mediaTypes.every((type) => type === 'audio')
);
const allowMicCheck = (permission, details) => (
  permission === 'media' && isAppPage(details) && details.mediaType === 'audio'
);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#f1f3f5',
    title: 'AppBlips',
    icon: join(APP_DIR, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(APP_DIR, 'electron', 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // Secret shortcut for the native dev console (Ctrl+Alt+Shift+I). It is kept
  // out of the menu so users don't stumble into DevTools. Matched on `code`, not
  // `key`, because Alt/Shift change the reported key on some keyboard layouts.
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.code !== 'KeyI') return;
    if (!input.control || !input.alt || !input.shift) return;
    event.preventDefault();
    mainWindow.webContents.toggleDevTools();
  });
  // Renderer warnings and errors also go to the terminal, so a problem in the
  // desktop app can be reported without opening the hidden DevTools.
  mainWindow.webContents.on('console-message', (event) => {
    if (event.level !== 'warning' && event.level !== 'error') return;
    const where = event.sourceId ? ` (${event.sourceId.replace(APP_ORIGIN, '')}:${event.lineNumber})` : '';
    // Messages from generated code in the preview frame are labelled apart.
    const source = event.frame && event.frame !== mainWindow?.webContents.mainFrame ? 'preview' : 'renderer';
    console[event.level === 'error' ? 'error' : 'warn'](`[${source}] ${event.message}${where}`);
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[main] The window's renderer process stopped: ${details.reason} (exit code ${details.exitCode})`);
  });
  mainWindow.webContents.on('preload-error', (_event, preloadPath, err) => {
    console.error(`[main] Preload script failed (${preloadPath}):`, err);
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) console.error(`[main] The app page failed to load: ${description} (${code}) ${url}`);
  });
  // The page objects to unloading while a build runs (beforeunload in
  // App.jsx). A browser would ask; Electron silently cancels the close, so
  // Quit and the close button did nothing until the build finished.
  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'question',
      buttons: ['Leave anyway', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      message: 'A build is still running.',
      detail: 'Leaving now stops it. Your project keeps its last saved version.',
    });
    if (choice === 0) event.preventDefault();
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(`${APP_ORIGIN}/`);
}

function buildMenu() {
  const template = [
    {
      label: 'File',
      submenu: [
        { label: 'Open Projects Folder', click: () => shell.openPath(projectStore.root) },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Documentation', click: () => shell.openExternal(DOCS_URL) },
        { label: `Version ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- Lifecycle -------------------------------------------------------------------
// The monitor variant only observes: Electron's own crash handling still runs.
process.on('uncaughtExceptionMonitor', (err, origin) => console.error(`[main] ${origin}:`, err));
process.on('unhandledRejection', (reason) => console.error('[main] Unhandled promise rejection:', reason));

// Pending deep-link URL (`aicodezero://remix?url=...`) received before the
// renderer finished loading.
let pendingRemixUrl = process.argv.find((arg) => typeof arg === 'string' && arg.startsWith('aicodezero://')) || '';

function deliverRemixUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.startsWith('aicodezero://')) return;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send('desktop:remix', rawUrl);
  } else {
    pendingRemixUrl = rawUrl;
  }
}

app.on('open-url', (event, rawUrl) => {
  event.preventDefault();
  deliverRemixUrl(rawUrl);
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('second-instance', (_event, argv) => {
  const link = Array.isArray(argv) ? argv.find((arg) => typeof arg === 'string' && arg.startsWith('aicodezero://')) : '';
  if (link) deliverRemixUrl(link);
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

// UI sounds on the studio picker should play without a first click.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.on('web-contents-created', (_event, contents) => lockDown(contents));

app.whenReady().then(() => {
  projectStore = createProjectStore({
    root: resolveProjectsRoot(),
    orphanDir: join(app.getPath('userData'), 'app-data'),
    trash: (dir) => shell.trashItem(dir),
  });
  providerStore = createProviderStore({
    file: join(app.getPath('userData'), 'provider.json'),
    crypto: safeStorage,
  });
  surgeStore = createSurgeStore({
    file: join(app.getPath('userData'), 'surge.json'),
    crypto: safeStorage,
  });
  vercelStore = createSurgeStore({
    file: join(app.getPath('userData'), 'vercel.json'),
    crypto: safeStorage,
    label: 'Vercel',
  });
  pollinationsStore = createSurgeStore({
    file: join(app.getPath('userData'), 'pollinations.json'),
    crypto: safeStorage,
    label: 'Pollinations',
  });
  pixabayStore = createSurgeStore({
    file: join(app.getPath('userData'), 'pixabay.json'),
    crypto: safeStorage,
    label: 'Pixabay',
  });
  tavilyStore = createSurgeStore({
    file: join(app.getPath('userData'), 'tavily.json'),
    crypto: safeStorage,
    label: 'Tavily',
  });
  mcpService = createDesktopMcp({
    file: join(app.getPath('userData'), 'mcp-servers.json'),
    crypto: safeStorage,
    openExternal: (url) => shell.openExternal(url),
    version: app.getVersion(),
  });
  imageKeyStore = createImageKeyStore({
    file: join(app.getPath('userData'), 'image-keys.json'),
    crypto: safeStorage,
  });
  // AppBlips AI Credits and the agent computer were removed; delete the
  // sign-in token and install ID older versions saved, so nothing is left
  // behind that no code uses.
  rm(join(app.getPath('userData'), 'credits.json'), { force: true }).catch(() => {});
  rm(join(app.getPath('userData'), 'computer.json'), { force: true }).catch(() => {});

  updater = createUpdater({
    app,
    send: (state) => mainWindow?.webContents.send('desktop:update', state),
    beforeInstall: async () => {
      await Promise.all([projectStore.flush(), mcpService.closeAll()]);
      flushed = true;
      // The updated app is started while this one is still quitting; holding
      // the lock would make it see a "second instance" and exit at once.
      app.releaseSingleInstanceLock();
    },
  });

  protocol.handle(SCHEME, handleAppRequest);
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient('aicodezero');
  }
  registerIpc();
  buildMenu();

  const allowed = (permission) => ALLOWED_PERMISSIONS.has(permission);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => (
    callback(allowed(permission) || allowMicRequest(permission, details))
  ));
  session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) => (
    allowed(permission) || allowMicCheck(permission, details)
  ));

  console.log(`AppBlips desktop ${app.getVersion()} — projects in ${projectStore.root}`);
  createWindow();
});

app.on('window-all-closed', () => app.quit());

// Let queued project writes finish before the process exits.
app.on('before-quit', (event) => {
  if (flushed || !projectStore) return;
  event.preventDefault();
  Promise.allSettled([projectStore.flush(), mcpService?.closeAll()]).finally(() => {
    flushed = true;
    app.quit();
  });
});
