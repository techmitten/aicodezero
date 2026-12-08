import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { handleChatProxy } from './electron/server/chatProxy.js'
import { toChatRequest, toFetchRequest, sendWebResponse } from './electron/server/nodeHttp.js'
import { createBrowserKeys } from './electron/server/browserKeys.js'
import { handleProviderApi } from './electron/server/providerApi.js'
import { handleSurgeApi } from './electron/server/surgeApi.js'
import { handleVercelApi } from './electron/server/vercelApi.js'
import { handlePollinationsApi } from './electron/server/pollinationsApi.js'
import { createMemoryAgentAbuseLimiter, handleAgentApi } from './electron/server/agentApi.js'
import { createMemorySandboxLimiter } from './electron/server/e2bSandbox.js'
import { handlePixabayApi } from './electron/server/pixabayApi.js'
import { handleTavilyApi } from './electron/server/tavilyApi.js'
import { handleWebToolsApi } from './electron/server/webToolsApi.js'
import { createUnsplashApi } from './electron/server/unsplashApi.js'
import { createSelfHostedModerationApi } from './electron/server/moderationApi.js'
import { handleSeoScanApi } from './electron/server/seoScanApi.js'
import { createRemixApi } from './electron/server/remixApi.js'
const handleRemixApi = createRemixApi()
import { createAppStoreApi } from './electron/server/storeApi.js'
import { createDriveTokenApi } from './electron/server/driveTokenApi.js'
import { resolveAddresses } from './electron/server/dnsLookup.js'
import { withSavedProvider } from './electron/server/savedProvider.js'
import { hostAllowed } from './electron/server/hosts.js'
import { licensePlugin } from './scripts/licenses.js'
import { startStorePreview } from './scripts/storePreview.js'
import { createDevStoreReviews } from './scripts/devStoreReviews.js'
import { PREVIEW_PORT } from './src/lib/store/catalog.js'
import { withLegacyEnv } from './electron/server/legacyEnv.js'

const loadAppEnv = (mode) => withLegacyEnv(loadEnv(mode, process.cwd(), ''))

// Vite's connect server does not catch rejections from async middleware; on
// modern Node that kills the whole dev server, so the proxy goes through this
// and an upstream failure costs one request, not the server. (Stream errors
// are handled in sendWebResponse.)
function guarded(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res, next)
    } catch (err) {
      if (err?.status === 413 && !res.headersSent) {
        res.statusCode = 413
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ error: err.message }))
        return
      }
      console.error('[dev-proxy] handler error:', err)
      if (!res.headersSent) {
        res.statusCode = 502
        res.end('Proxy error')
      } else {
        res.destroy()
      }
    }
  }
}

// Runs the desktop app's LLM proxy handler (electron/server/chatProxy.js) as
// dev-server middleware, so the renderer can be developed in a browser with
// hot-reload. This is for working on AI Code Zero itself; to run a copy in a
// browser, use server.js (npm start, or Docker). Reads a local .env with no
// prefix filter (UNSPLASH_ACCESS_KEY, …): these never reach the client bundle
// since they aren't VITE_-prefixed and are only read here, in Node config
// code.
function llmProxyDevMiddleware(mode) {
  return {
    name: 'aicodezero-llm-proxy-dev-middleware',
    configureServer(server) {
      const env = loadAppEnv(mode)
      // Saved keys come from the browser with each request, as in server.js
      // (browserKeys.js). These routes run before Vite's own host check, so
      // even when the server is put on the network (`npm run dev -- --host`)
      // saved keys are used only from this computer (or a host in
      // AICODEZERO_ALLOWED_HOSTS), never by another device or a DNS-rebinding page.
      const withKeys = createBrowserKeys()
      server.middlewares.use('/api/chat', guarded(async (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          res.end('Method not allowed')
          return
        }
        // A DNS-rebinding page sends a matching Host and Origin, so the Host
        // allow-list decides, as in server.js: the saved key is never spent
        // for another name.
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('AI requests are only answered for this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const incoming = await toChatRequest(req, res)
        const response = await withKeys('provider', incoming, async (keys) => handleChatProxy(await withSavedProvider(incoming, keys), env))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      server.middlewares.use('/api/provider', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Settings → AI is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('provider', request, (keys) => handleProviderApi(request, env, keys))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // Publish to Surge, with the Surge token from the browser.
      server.middlewares.use('/api/surge', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Publishing is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('surge', request, (keys) => handleSurgeApi(request, env, keys))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // Publish Live Agent projects to Vercel, with the Vercel token from the browser.
      server.middlewares.use('/api/vercel', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Publishing is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('vercel', request, (keys) => handleVercelApi(request, env, keys))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // The Pollinations connector's sign-in and the Agent studio, with the
      // user's key from the browser.
      const allowAgent = createMemoryAgentAbuseLimiter()
      const sandboxLimiter = createMemorySandboxLimiter()
      server.middlewares.use('/api/agent', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('The Live Agent is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('provider', request, async (keys) => handleAgentApi(await withSavedProvider(request, keys), env, {
          userProvider: keys.active?.() ?? (keys.describe?.().hasKey ? { id: keys.describe().id, hasKey: true } : null),
          allowAgent,
          sandboxLimiter,
          visitor: 'local',
        }))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      server.middlewares.use('/api/pollinations', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Pollinations sign-in is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('pollinations', request, (keys) => handlePollinationsApi(request, env, keys, { allowAgent, visitor: 'local' }))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // The Pixabay connector's photo search, with the user's key from the browser.
      server.middlewares.use('/api/pixabay', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Pixabay search is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('pixabay', request, (keys) => handlePixabayApi(request, env, keys))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // The Tavily connector's web search for the AI, with the user's key from the browser.
      server.middlewares.use('/api/tavily', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Tavily web search is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('tavily', request, (keys) => handleTavilyApi(request, env, keys))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // Web search for the AI, paid by the same key as /api/chat.
      server.middlewares.use('/api/web', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Web search is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const request = await toFetchRequest(req, res)
        const response = await withKeys('provider', request, async (keys) => handleWebToolsApi(await withSavedProvider(request, keys), env))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // The built-in photo library, with the .env's Unsplash key.
      const handleUnsplashApi = createUnsplashApi()
      server.middlewares.use('/api/unsplash', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('The photo library is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const response = await handleUnsplashApi(await toFetchRequest(req, res), env)
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // Content checks with the .env's own OPENAI_MODERATION_API_KEY, never
      // AI Code Zero's hosted check. The key is optional: without one nothing is
      // checked (moderationApi.js).
      const handleModerationApi = createSelfHostedModerationApi()
      server.middlewares.use('/api/moderation', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Content checks are only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const response = await handleModerationApi(await toFetchRequest(req, res), env)
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // The App Store's apps, served on this computer like the apps Worker
      // serves them (scripts/storePreview.js), at http://<slug>.localhost:8790/.
      // The page uses them in dev (src/lib/store/appsHost.js). If the port is
      // taken, a running `npm run store:preview` serves the same apps.
      // Vite restarts itself when this file or what it imports changes; the
      // previous preview is closed first so the new one gets the port.
      const storePreview = Promise.resolve(globalThis.__aczStorePreview?.close()).then(() => startStorePreview({ quiet: true })).then((preview) => {
        globalThis.__aczStorePreview = preview
        if (preview) console.log(`  App Store apps: http://localhost:${PREVIEW_PORT}/ (${preview.published.length} apps)`)
        else console.warn(`[store] port ${PREVIEW_PORT} is in use; using the App Store preview already running there`)
        return preview
      }, (err) => {
        console.error('[store] the App Store preview could not start:', err?.message || err)
        return null
      })
      // App Store reviews: a local database of their own, or, with
      // AICODEZERO_STORE_URL, passed on to that server (a `npx wrangler dev`
      // or the hosted one) like the desktop app does (storeApi.js).
      const forwardStoreApi = createAppStoreApi({ base: env.AICODEZERO_STORE_URL || undefined })
      const localReviews = env.AICODEZERO_STORE_URL ? Promise.resolve(null) : storePreview.then(async () => {
        // Every app in the catalog, pending ones too, like the preview.
        const slugs = () => JSON.parse(readFileSync(new URL('./store/catalog.json', import.meta.url), 'utf8')).map((entry) => entry?.slug).filter(Boolean)
        const reviews = await createDevStoreReviews({ slugs })
        if (!reviews) console.warn('[store] this Node has no node:sqlite, so reviews go to the hosted server')
        return reviews
      })
      // store:add and catalog edits show up without restarting.
      server.watcher.on('all', async (_event, file) => {
        const path = file.replace(/\\/g, '/')
        if (!/\/store\/(?:catalog\.json$|apps\/)/.test(path)) return
        const preview = await storePreview
        if (!preview) return
        try {
          preview.rebuild()
          ;(await localReviews)?.reset()
        } catch (err) {
          console.error('[store] the App Store preview could not be rebuilt:', err?.message || err)
        }
      })
      server.middlewares.use('/api/store', guarded(async (req, res) => {
        const request = await toFetchRequest(req, res)
        const reviews = await localReviews
        const response = reviews ? await reviews.handle(request, env, req.socket.remoteAddress || '') : await forwardStoreApi(request, env)
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // Drive sync's Google token for visitors signed in with Google.
      const handleDriveTokenApi = createDriveTokenApi()
      server.middlewares.use('/api/drive/token', guarded(async (req, res) => {
        const response = await handleDriveTokenApi(await toFetchRequest(req, res), env)
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // The SEO connector's one-time read of the user's own website.
      server.middlewares.use('/api/seo/scan', guarded(async (req, res) => {
        if (!hostAllowed(req.headers.host || '', env)) {
          res.statusCode = 403
          res.end('Scanning a site is only available on this computer. To allow this address, add it to AICODEZERO_ALLOWED_HOSTS.')
          return
        }
        const response = await handleSeoScanApi(await toFetchRequest(req, res), env, { lookup: resolveAddresses })
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
      // Fetches a published site's remix manifest (aicodezero-remix.json).
      server.middlewares.use('/api/remix', guarded(async (req, res) => {
        const response = await handleRemixApi(await toFetchRequest(req, res))
        sendWebResponse(res, response, {}, '[dev-proxy]')
      }))
    },
  }
}

// The package a module belongs to: the last node_modules/<name> in its path.
const packageOf = (id) => {
  const match = id.replace(/\\/g, '/').match(/.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/)
  return match ? match[1] : ''
}

// Packages bundled into the app and its voice-input worker, for Settings →
// Licenses. The worker is a separate build that finishes before the app's, so
// both feed one collection and the app's plugin checks it (scripts/licenses.js).
const appLicenseModules = new Set()

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const appEnv = loadAppEnv(mode)
  const clerkPublishableKey = appEnv.VITE_CLERK_PUBLISHABLE_KEY || appEnv.CLERK_PUBLISHABLE_KEY || appEnv.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || ''
  // OAuth client for Google Drive project sync in the browser version
  // (src/lib/googleDrive). Public, like the Clerk key; empty turns it off.
  const googleClientId = appEnv.VITE_GOOGLE_CLIENT_ID || appEnv.GOOGLE_CLIENT_ID || ''
  return {
  // The app's version, for the update check (src/lib/updates.js).
  define: {
    __AICODEZERO_VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version),
    __CLERK_PUBLISHABLE_KEY__: JSON.stringify(clerkPublishableKey),
    __GOOGLE_CLIENT_ID__: JSON.stringify(googleClientId),
  },
  plugins: [
    react(), llmProxyDevMiddleware(mode),
    licensePlugin('app', { collected: appLicenseModules }),
  ],
  // The voice-input worker imports transformers.js, which splits into chunks;
  // only module workers can load those.
  worker: {
    format: 'es',
    plugins: () => [licensePlugin('app', { collected: appLicenseModules, finish: false })],
  },
  // Pre-bundle dynamically imported dependencies upfront so Vite does not
  // re-optimize mid-session and invalidate browserHash for already-loaded
  // split chunks (which otherwise 504 with "Outdated Optimize Dep").
  // Pre-bundling onnxruntime-web moves it into .vite/deps, away from the .wasm
  // file it loads relative to itself, so keep @huggingface/transformers excluded.
  optimizeDeps: {
    include: [
      'motion/react',
      'acorn',
      'acorn-jsx',
      'sucrase',
      'fflate',
      'esbuild-wasm',
    ],
    exclude: ['@huggingface/transformers'],
  },
  server: {
    // Loopback only, like server.js: `true` (0.0.0.0) also answered on every
    // other interface, including a Tailscale or LAN address. SSH/VS Code port
    // forwarding still works, since it connects to localhost on this machine.
    // `npm run dev -- --host` opts back in for a one-off phone test.
    host: '127.0.0.1',
    port: 5175,
    // Browser mode keeps the AI provider choice in this origin's localStorage;
    // a silent hop to 5176 when 5175 is busy is a new origin with none saved.
    strictPort: true,
    // Vite serves any file under the project to whoever reaches it (with
    // --host, the network). Its defaults (the first four) cover .env and
    // certificates; the rest are local files that aren't in the public repo:
    // old databases and Claude Code settings.
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '*.db', '*.db-*', '**/.claude/**', '**/pinokio/**'],
    },
    watch: {
      usePolling: true
    },
    headers: {
      // frame-ancestors is ignored in a <meta> tag, so it has to be a real
      // header. The desktop app sends these too (electron/main.js).
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin-allow-popups'
    }
  },
  build: {
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Vite's dynamic-import helper otherwise lands in whichever chunk
          // first needs it (vendor_android), which every page then preloads.
          if (id.includes('vite/preload-helper')) return 'vendor';
          if (id.includes('node_modules')) {
            // Only StudioChoice (lazy-loaded) uses motion/framer-motion, and
            // only preview/export/generation use acorn/sucrase; keep them out
            // of the eager vendor chunk so initial page load skips them.
            const pkg = packageOf(id);
            if (pkg === 'motion' || pkg === 'framer-motion' || pkg.startsWith('motion-')) return undefined;
            if (pkg === 'acorn' || pkg === 'acorn-jsx' || pkg === 'sucrase') return undefined;
            // Only imported codebases use these, through dynamic import(), so
            // keep them out of the eager vendor chunk.
            if (id.includes('esbuild-wasm') || id.includes('fflate')) return 'vendor_codebase';
            // Only the Android app loads these (src/lib/android.js).
            if (id.includes('@capacitor') || id.includes('capacitor-secure-storage-plugin') || id.includes('@anthropic-ai')) return 'vendor_android';
            if (id.includes('lucide-react')) return 'vendor_icons';
            if (id.includes('react')) return 'vendor_react';
            return 'vendor';
          }
        }
      }
    }
  }
}})
