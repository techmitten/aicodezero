import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ExternalLinkGuard from './components/ExternalLinkGuard.jsx'
import AiImageReportHost from './components/AiImageReportModal.jsx'
import { initProjectStore, isDesktop, reportStorageError } from './lib/desktop'
import { installBrowserKeyStorage } from './lib/browserKeys'
import { beginAppSession } from './lib/config'
import { installGlobalErrorLogging, logError, reactRootErrorOptions } from './lib/errorLog'
import { handleGoogleAuthReturn } from './lib/googleDrive/authReturn'

// Google Drive's sign-in popup coming back with its answer: hand it to the
// page that opened it and close, without starting the app.
if (!handleGoogleAuthReturn()) startApp()

function startApp() {
  installGlobalErrorLogging()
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
        <AiImageReportHost />
      </StrictMode>,
    )
  }).catch((err) => logError('Could not load saved projects; the app did not start', err))
}
