import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ExternalLinkGuard from './components/ExternalLinkGuard.jsx'
import AiImageReportHost from './components/AiImageReportModal.jsx'
import { StoreAuthProvider } from './lib/store/auth.jsx'
import { initProjectStore, isDesktop } from './lib/desktop'
import { installBrowserKeyStorage } from './lib/browserKeys'
import { beginAppSession } from './lib/config'
import { installGlobalErrorLogging, logError, reactRootErrorOptions } from './lib/errorLog'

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

// Saved projects are loaded (from disk in the desktop app, IndexedDB in the
// browser) before the first render, so the synchronous storage helpers see them.
Promise.all([initProjectStore(), startAndroidApi()]).then(() => {
  createRoot(document.getElementById('root'), reactRootErrorOptions).render(
    <StrictMode>
      <StoreAuthProvider>
        <App coldStart={coldStart} />
        <ExternalLinkGuard />
        <AiImageReportHost />
      </StoreAuthProvider>
    </StrictMode>,
  )
}).catch((err) => logError('Could not load saved projects; the app did not start', err))
