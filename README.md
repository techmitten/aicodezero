<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/logo-framed-dark.png" />
    <img src=".github/readme/logo-framed-light.png" alt="AppBlips — Text to App and Website Generator" width="440" />
  </picture>
</p>

<p align="center">
  <strong>Turn plain-English prompts into working apps, games, and websites in seconds.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green.svg"></a>
  <a href="https://github.com/techmitten/appblips/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/techmitten/appblips?style=flat&color=yellow"></a>
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white">
  <a href="https://pollinations.ai/?ref=badge"><img alt="Made with pollinations.ai" src="https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg"></a>
</p>

<p align="center">
  <a href="https://apps.microsoft.com/detail/9nk9ss4v2n1k?hl=en-US&amp;gl=US"><img alt="Download for Windows" src=".github/readme/download-windows.svg" width="165" height="40"></a>
  <a href="https://github.com/TechMitten/appblips/releases/latest"><img alt="Download for Ubuntu" src=".github/readme/download-ubuntu.svg" width="165" height="40"></a>
  <a href="https://web.appblips.com/"><img alt="Try it in your browser" src=".github/readme/browser-demo.svg" width="165" height="40"></a>
  <a href="https://snapcraft.io/appblips"><img alt="Get it from the Snap Store" src=".github/readme/snap-store.svg" width="128" height="40"></a>
  <a href="https://pinokio.co/apps/github-com-techmitten-ai-code-zero-pinokio"><img alt="Download on Pinokio" src=".github/readme/pinokio.png" width="122" height="40"></a>
</p>

<p align="center">
  <strong>English</strong> |
  <a href="README_CN.md">简体中文</a> |
  <a href="README_DE.md">Deutsch</a> |
  <a href="README_ES.md">Español</a> |
  <a href="README_IN.md">हिन्दी</a> |
  <a href="README_JP.md">日本語</a> |
  <a href="README_ML.md">Malti</a>
</p>



https://github.com/user-attachments/assets/ac21e84c-909e-4c8c-8392-f875a53c0dce


---

**AppBlips** lets anyone build functional apps, websites, and 3D games from natural-language descriptions—no coding required, with full code access when you want it.

Run it locally with your own API key (Anthropic, OpenAI, Gemini, xAI, DeepSeek, or OpenRouter). There is no vendor lock-in: the generated code is always yours to keep.

## Live Demo

Try AppBlips in your browser at **[web.appblips.com](https://web.appblips.com/)**.

For the full experience (projects saved as folders on disk, and an encrypted OS-keychain key store), download the desktop app above or run your own copy with `npm start` or Docker.

> **Analytics & privacy:** The hosted web version uses privacy-friendly, cookieless analytics (Umami). The desktop app, Android app, and self-hosted builds do not include analytics.

## Key Features

### Creation & Editing
- **Studio formats** — Smart studio picks App, Website, or Game from your prompt. By default, App studio creates React + Vite projects, Website studio can use a separate HTML file for each page, and Game studio uses separate HTML, CSS, and JavaScript files. Turn off **Multi-file projects** in **Settings → AI** before your first build to create one HTML file. [Studio guide](docs/features/building-apps.mdx)
- **Instant Live Preview** — Watch your project render in a sandboxed view with desktop/mobile toggles and zoom controls.
- **Visual Click-to-Edit** — Select elements directly in Website Studio to edit text, swap images, update links, or trigger targeted AI refinements from the context menu.
- **Built-in Code Editor** — Browse and edit React + Vite source in **Files**, or use **Code** for HTML pages and game files. Manual edits are saved as new versions.
- **Project Image Gallery ("My Images")** — For HTML projects, upload your own assets or pull free stock photos via Pixabay, then reference them in your prompts.
- **Local Voice Input** — Dictate prompts using a bundled Whisper model that runs entirely on your device—no audio ever leaves your machine.
- **Automatic Versioning** — Every generation and manual edit is saved as a snapshot that you can undo or restore at any time.

### AI & Integrations
- **Bring Your Own Key** — Connect an API key from Anthropic, OpenAI, Gemini, xAI, DeepSeek, or OpenRouter with configurable model reasoning levels.
- **Extensions** — Add contact forms, analytics, chat, payments, and more to supported HTML projects. React + Vite projects can use Tavily for web search during AI edits. [Extensions guide](docs/features/connectors.mdx)
- **Built-in SEO** — Set up metadata for HTML projects in **Settings → Tools**. With SEO configured, website ZIP exports and published sites can include `sitemap.xml` and `robots.txt`.

### Agent
- **An Assistant with Its Own Computer** — Pick **Agent** on the home page to chat with an assistant that runs code, installs packages and works with files on a private Linux computer. Download what it makes from the Files panel.
- **Runs on Your Pollen, Private Cloud Sandbox** — Sign in with Pollinations and the Agent (its replies, web searches and computer) runs on your own Pollen. No API key needed. The computer is deleted when the chat ends or after about 10 minutes idle. [Learn more](https://docs.appblips.com/features/agent).

### Import, Export & Publishing
- **Flexible Export** — Download a single-file project as HTML, a multi-page site or multi-file game as a ZIP, or a React + Vite project as a source ZIP. [Export guide](docs/features/exporting.mdx)
- **Project Import** — Import an existing single-file HTML page, a `.zip` archive of an HTML/CSS/JS site, or a React + Vite project.
- **One-Click Web Publishing** — Publish HTML apps, websites, and games from AppBlips to a free `*.surge.sh` address or your own domain. For React + Vite projects, export the source and run `npm install` and `npm run build` to prepare the files for your web host.
- **Project Backups** — In **Settings → Data**, use **Export all projects** to back up HTML projects with history, or **Download all projects as a .zip** to save the current files, including React + Vite source. [Data settings](docs/reference/settings.mdx#data)
- **Community Explore** — Browse community-built websites and games inside the app and submit your own creations.

---

## Quick Start

### 1. Desktop App (Windows, Linux, macOS)
- **Windows:** Install from the **[Microsoft Store](https://apps.microsoft.com/detail/9nk9ss4v2n1k)** (includes automatic updates). Each [GitHub release](https://github.com/TechMitten/appblips/releases/latest) also has `AppBlips-Windows-Installer.exe`, Microsoft's small Store installer, which installs the same Store version.
- **Linux:** Download the `.AppImage` or `.deb` package from **[GitHub Releases](https://github.com/TechMitten/appblips/releases/latest)**.
- **macOS:** No native installer — use **[Pinokio](https://pinokio.co)** to run the local browser edition with your own API key: install Pinokio, open the **[AppBlips Pinokio page](https://pinokio.co/apps/github-com-techmitten-ai-code-zero-pinokio)**, click **Download**, then **Install** → **Start** → **Open Web UI** (or **Open in Browser**). Projects and key stay in your browser, and **Update** pulls new versions. See the **[Pinokio guide](https://docs.appblips.com/quickstart-pinokio)**, or use Docker / source below.

> **First run:** Pick a folder for your projects, then enter an API key (encrypted via your OS keychain).

### 2. Docker (All Platforms)
With [Docker Compose v2](https://docs.docker.com/get-docker/) installed, run:

```bash
docker compose up -d

```

Open [http://localhost:3000](http://localhost:3000). Stop with `docker compose down`, or update with `git pull && docker compose up -d --build`.

### 3. Run from Source

Requires [Node.js](https://nodejs.org/) 22.12 LTS or newer.

```bash
git clone https://github.com/techmitten/appblips.git
cd appblips
npm install
npm start

```

Open [http://localhost:3000](http://localhost:3000).

* **Desktop development:** Run `npm run desktop` for development, or `npm run desktop:dist` to build installers in `dist-desktop/`.
* **Configuration:** Copy `.env.example` to `.env` to customize server or provider settings.

---

## Architecture & Developer Notes

```text
src/
  App.jsx            # Workspace state, undo/redo history, and composition root
  previewBridge.js   # Script injected into generated apps to communicate with the sandboxed iframe
  lib/               # Core logic: LLM requests, surgical code edits, prompts, and helpers
  hooks/              # React hooks for project state, preview viewport, image gallery, and themes
  components/        # UI components: Header, BuildPanel, PreviewPane, and modals
electron/            # Desktop app: main process, preload, disk storage, and in-process API routes
server.js            # Web server (npm start / Docker): serves dist/ and /api/* endpoints
testing/             # Standalone Node test scripts for backend routes and preview logic
scripts/             # Build scripts, including Whisper model fetching

```

## Support AppBlips

If AppBlips is useful to you, an upvote on Product Hunt or a star on GitHub helps other people find it, and a tip on Ko-fi helps keep development going.

## License

Licensed under the [MIT License](https://www.google.com/search?q=LICENSE). Third-party open-source licenses are available in the app under **Settings → About → Licenses**.
