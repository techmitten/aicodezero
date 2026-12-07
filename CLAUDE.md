# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

AI Code Zero turns a text prompt into a working app, multi-page website, or browser game with a live sandboxed preview, and also imports and edits multi-file React + Vite codebases. It is a React 19 + Vite 8 + Tailwind 4 client written in plain JavaScript (JSX, no TypeScript sources). The same client ships as an Electron desktop app, a browser version (`server.js`, Docker, Cloudflare Worker), and an Android app (Capacitor).

## Commands

Node 22.12+.

- `npm run dev`: Vite dev server on `127.0.0.1:5175` (`strictPort`; a different port is a different origin with no saved provider). Vite middleware answers `/api/*` with the same handlers as the server.
- `npm run check`: type check (`scripts/typecheck.js`) then ESLint. The type check runs `tsc` over the JS (`tsconfig.check.json`) but only fails on error codes that are always real bugs (missing names/modules/exports, wrong argument counts, syntax).
- `npm run lint`, `npm run typecheck`
- `npm run build`: client build into `dist/` (always `--mode desktop`; every target uses this build).
- `npm start`: build, then serve `dist/` and `/api/*` with `server.js` on `127.0.0.1:3000`.
- `npm run build:server`: bundle `server.js` into one file for the Docker image (no `node_modules`).
- `npm run desktop`: build and launch Electron. `npm run desktop:dist` builds the AppImage, `.deb`, and snap into `dist-desktop/`. `npm run desktop:store` builds the Windows appx.
- `npm run android:sync`, `npm run android:release`, `npm run android:apk`: sync `dist/` into `android/` and build Android release bundle/APK via Gradle.
- `npm run store:add`, `npm run store:build`, `npm run store:preview`: manage the App Store catalog (`store/`), build `store/dist/`, and preview apps locally on `<slug>.localhost`.
- `npm run licenses`: regenerate `src/lib/thirdPartyLicenses.json`.
- `npm run release [minor]`: see `notes/RELEASING.md`.

### Tests

Tests are standalone Node scripts in `testing/`, run with the built-in `node:test` runner. There is no Jest or Vitest.

- `npm test` runs every `testing/test*.js` except five Playwright UI tests. CI (`.github/workflows/ci.yml`) runs lint, build, `build:server`, `npm test`, a Docker build, and an Android release bundle + lint build.
- One test: `node --test testing/testSurgicalEdits.js`
- `testing/testServer.js` spawns `server.js`, so run `npm run build` first.
- `testing/agentEval.mjs` is not a test: it runs the Agent on scripted tasks against live Pollinations and spends Pollen (`POLLINATIONS_AGENT_KEY`; its header comment has the options). Use it to compare a change to the Agent's prompt, tools or model with a baseline (`--root` loads another checkout). Note: it still targets the old `pollinationsApi.js` agent routes, which were removed when the Agent moved to self-hosted E2B, so it needs updating before it will run.
- `testing/*.mjs` and the five excluded UI tests (`testGuidedTour`, `testImportEnvironmentUI`, `testOutputTokenSettingsUI`, `testProviderModelsUI`, `testResponsiveLayout`) use Playwright Chromium and are run directly, e.g. `node testing/testReactPreview.mjs`. The UI tests need a running dev server; the header comment of each file gives its exact command and URL variable.

## Architecture

### One client, several hosts

The renderer in `src/` is identical everywhere. What differs is who answers `/api/*` and where projects and keys are stored.

- **Shared request handlers** live in `electron/server/`. They take a Fetch `Request` and return a `Response`, and use only Node built-ins / Fetch primitives. Five hosts mount them:
  - `electron/main.js`: serves `dist/` from the privileged `appblips://app` scheme through `protocol.handle`, so the handlers run in-process with no network port. Projects are stored on disk (`projectStore.js`) and keys in the OS keychain (`providerStore.js`, `imageKeyStore.js`, `surgeStore.js`). The renderer reaches them only through `preload.cjs` IPC. Desktop updates and packaging helpers live in `updater.js`, `snapUpdates.js`, and `debInstall.js`.
  - `server.js`: the `npm start` and Docker server. Single-user, loopback by default, with a Host allow-list (`hosts.js`).
  - `vite.config.js`: dev middleware.
  - `worker/index.js`: the hosted browser version at `web.aicodezero.com` on Cloudflare Workers (`wrangler.jsonc`). It deploys automatically on push to `master`. Per-visitor Unsplash search counts and moderation check counts live in Durable Objects (`worker/unsplashLimitsObject.js`, `worker/moderationLimitsObject.js`), and App Store ratings/reviews live in D1 (`worker/migrations/`, `storeApi.js`). Desktop, Android, and self-hosted servers forward `/api/moderation` and `/api/store/*` here.
  - `src/lib/android.js`: the Capacitor Android WebView host (`https://localhost`), dynamically imported by `src/main.jsx`. Intercepts same-origin `/api/*` via `window.fetch`, stores keys in the Android Keystore (`capacitor-secure-storage-plugin`), and routes non-CORS APIs (Surge, Pollinations, Pixabay, Tavily) through `CapacitorHttp`.

  A new `/api/*` route has to be wired into each host that needs it.
- **Browser hosts** keep projects in IndexedDB (`src/lib/idbProjectStore.js`, falling back to `localStorage` via `projectsStorage.js`). Visitors' keys stay in their browser (`src/lib/browserKeys.js`; AI Images keys are AES-GCM encrypted in `src/lib/encryptedKeyStore.js`). Own-key AI (`/api/chat`, `/api/provider`, `/api/web/*`), Tavily (`/api/tavily/*`), Pixabay (`/api/pixabay/*`), and AI Images (`/api/images/ai/*`) are answered inside the page by the same handlers (`src/lib/browserDirect.js`) and go straight to the provider, so those keys never reach the server. Surge and Pollinations (no browser CORS), plus server-backed endpoints (`/api/unsplash/*`, `/api/moderation`, `/api/seo/scan`, `/api/store/*`), go through the server. `src/lib/desktop.js` hides the storage difference (`isDesktop`, the project store, `ipcErrorMessage`).
- **Every AI request runs on the user's own key** (bring your own key). There is no server-side AI provider. The exception is the Agent's sandbox, which runs on the server's E2B cluster. Server settings are `UNSPLASH_ACCESS_KEY`, `OPENAI_MODERATION_API_KEY`, the Agent's `E2B_*` variables, and the `PORT` / `AICODEZERO_*` variables in `.env.example` (`legacyEnv.js` also accepts `APPBLIPS_*`).
- `chatProxy.js` forwards chat to the provider and `relay.js` streams the response back. `providers.js` holds the provider list (Anthropic via `anthropic.js`, OpenAI, Gemini, xAI, DeepSeek, OpenRouter).

### Generation pipelines and studios

- `src/App.jsx` is the composition root: workspace state, undo/redo version history, and studios (`STUDIO_MODES` in `src/lib/constants.js`: `app`, `website`, `game`, `agent`, `codebase`).
- **HTML studios (App, Website, Game)**: `src/lib/llm.js` drives generation. Routers classify the request first (`isQuestionOnly`, `routeGameEngine`, `routeWebsiteAddons`). A first build streams a full HTML document. Later requests run a bounded tool-call **refinement loop** (`MAX_REFINEMENT_TURNS`) against an in-memory copy, using surgical edits (`src/lib/edits.js`), multi-page file tools (`pages.js`, `pageTools.js`), and syntax and broken-link repair passes. Prompts are in `src/lib/prompts.js`.
- **Imported codebases (React + Vite)**: `src/lib/codebase/` is a separate pipeline. `import.js` reads the zip. `bundler.js`, `esbuildBrowser.js`, and `importMap.js` bundle the project in the browser with `esbuild-wasm` (npm imports come from a CDN import map). `previewHtml.js` builds the preview page. `codebase/llm.js` runs its own edit loop with codebase tools (`tools.js`) and runs a real build check after every turn that changes files, then feeds the errors back for repair. `export.js` writes the project back out.
- **Agent studio**: `src/lib/agent.js`, `src/components/AgentWorkspace.jsx`, and `electron/server/agentApi.js` run a general-purpose assistant with its own Linux computer. The LLM (`/api/agent/chat`) runs on the provider from Settings → AI, attached server-side by `withSavedProvider`. The computer (`/api/agent/computer`) is a sandbox on the server's self-hosted E2B cluster (`electron/server/e2bSandbox.js`, `E2B_*` settings). Each sandboxId sent to the page is HMAC-signed and bound to the visitor. Sandbox counts are capped per visitor and globally (`worker/agentAbuseLimitsObject.js` on Workers). The loop runs in the page and each step goes to the server, which decides the prompt and tools. `electron/server/agentContext.js` (shared by both) keeps the conversation inside its size budget and repairs one that was cut short. A failed tool call is a result the model reads, not an error shown to the user; only what the model can't work around (no sign-in, no AI provider, no sandbox) ends a run.
- **Connectors and skills**: Integrations ("connectors": Pollinations, Pixabay, Unsplash, AI Images, Tavily, Puter, Sheets, SEO, Web3Forms, analytics, provider web search…) are in `src/lib/connectors.js` with settings UIs in `*Connector.jsx` and `ConnectorsSettings.jsx`. Built-in slash-command skills (e.g. `/clarify`) live in `src/lib/skills.js` and `SkillsSettings.jsx`.

### Preview

- Generated code runs in an origin-isolated iframe (`sandbox` without `allow-same-origin`). `src/previewBridge.js` injects one inline script into the document: JSX compile, loop protection, Pollinations/Sheets helpers, source-position stamps for click-to-edit, gallery image rewriting. That script's source is split by topic into `src/previewBridge/*.js` (plain-text parts of one IIFE sharing one scope, joined in order by `src/previewBridge/index.js`). The parent talks to the frame only over `postMessage` (`hooks/usePreviewBridge.js`).
- Visual click-to-edit maps preview elements back to source through `sourcePositions.js`/`sourceMap.js`. The edits themselves are made by `directEdits.js`.

### App Store

- `store/catalog.json` and `store/apps/` hold published apps, built into `store/dist/` by `scripts/buildStore.js`.
- `apps-worker/index.js` (`wrangler.apps.jsonc`) serves each approved app on its own `<slug>.apps.aicodezero.com` origin (isolated from `web.aicodezero.com`) and injects PWA manifest/service worker (`apps-worker/pwa.js`).

### Other

- `src/lib/whisperWorker.js`: local voice input (`@huggingface/transformers`). `onnxruntime-node` and `minimatch` are replaced with local stubs in `vendor/` through `package.json` `overrides`. Keep them that way.
- `scripts/licenses.js`: a Vite plugin that collects third-party licenses for Settings → About.

## Docs

`docs/` is the Mintlify user documentation site. It is published when it changes on `master`, and nothing keeps it in sync with the app. Any change a user would notice needs a matching docs update.

## README translations

`README.md` is the English source. Translations sit beside it in the repo root: `README_CN.md` (简体中文), `README_DE.md` (Deutsch), `README_ES.md` (Español), `README_IN.md` (हिन्दी), `README_JP.md` (日本語) and `README_ML.md` (Malti). Each file carries the same language switcher at the top. When `README.md` changes in a way a reader would notice (features, install steps, links, badges), make the matching change in every translation, and keep the switcher in sync when a language is added or removed.
