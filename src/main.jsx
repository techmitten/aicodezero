import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ExternalLinkGuard from './components/ExternalLinkGuard.jsx'
import McpApproval from './components/McpApproval.jsx'
import AiImageReportHost from './components/AiImageReportModal.jsx'
import { initProjectStore, isDesktop, reportStorageError } from './lib/desktop'
import { installBrowserKeyStorage } from './lib/browserKeys'
import { beginAppSession, safeStorage } from './lib/config'
import { installGlobalErrorLogging, logError, reactRootErrorOptions } from './lib/errorLog'

// Google Drive sync was removed: drop the sign-in and sync state it left in
// browsers that had connected it.
for (const key of ['aicodezero-drive-token', 'aicodezero-drive-refresh', 'aicodezero-drive-sync']) {
  try { safeStorage('local')?.removeItem(key) } catch { /* storage blocked */ }
}

startApp()

function startApp() {
  installGlobalErrorLogging()
  installStaleBuildReload()
  const coldStart = beginAppSession()

  const isAndroid = window.Capacitor?.getPlatform?.() === 'android'

  // The Android app has no server, so it answers /api/* in the page
  // (lib/android.js); loaded only there, before anything can call /api.
  const startAndroidApi = () => (isAndroid
    ? import('./lib/android.js').then((m) => Promise.all([m.installAndroidApi(), m.installAndroidBackButton().catch((err) => logError('Could not set up the back button', err))]))
    : Promise.resolve())

  // The browser version keeps saved keys in this browser, not on the server
  // (lib/browserKeys.js). The desktop and Android apps keep their own.
  if (!isDesktop && !isAndroid) installBrowserKeyStorage()

  // Saved projects (and, on Android, device storage prefs/blobs/projects in
  // Directory.Data) are loaded before the first render, so the synchronous
  // storage helpers see them.
  const startStorage = async () => {
    if (isAndroid) {
      const { installAndroidStorage } = await import('./lib/androidStore.js');
      await installAndroidStorage({
        onError: (what, err) => {
          logError(`${what} failed`, err);
          reportStorageError(`${what} failed: device storage could not be written.`);
        },
      });
    }
    await initProjectStore();
  };

  Promise.all([startStorage(), startAndroidApi()]).then(() => {
    createRoot(document.getElementById('root'), reactRootErrorOptions).render(
      <StrictMode>
        <App coldStart={coldStart} />
        <ExternalLinkGuard />
        <McpApproval />
        <AiImageReportHost />
      </StrictMode>,
    )
  }).catch((err) => logError('Could not load saved projects; the app did not start', err))
}

// A tab opened before a deploy still points at the previous build's hashed
// chunks, which the deploy removed, so the next lazy import fails. Reload once
// to pick up the new build (the page warns first if a build is running); if it
// fails again right after a reload, the error is real and goes through.
function installStaleBuildReload() {
  const KEY = 'appblips-stale-build-reload'
  const storage = safeStorage('session')
  window.addEventListener('vite:preloadError', (event) => {
    const last = Number(storage?.getItem(KEY)) || 0
    if (!storage || Date.now() - last < 60_000) return
    storage.setItem(KEY, String(Date.now()))
    event.preventDefault()
    window.location.reload()
  })
}
