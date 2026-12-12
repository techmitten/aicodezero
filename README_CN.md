<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/logo-framed-dark.png" />
    <img src=".github/readme/logo-framed-light.png" alt="AppBlips — 文本生成应用与网站工具" width="440" />
  </picture>
</p>

<p align="center">
  <strong>用自然语言提示词，在几秒钟内生成可运行的应用、游戏和网站。</strong>
</p>

<p align="center">
  <a href="LICENSE"><img alt="许可证: MIT" src="https://img.shields.io/badge/license-MIT-green.svg"></a>
  <a href="https://github.com/techmitten/appblips/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/techmitten/appblips?style=flat&color=yellow"></a>
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white">
  <img alt="Vite" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white">
  <a href="https://pollinations.ai/?ref=badge"><img alt="Made with pollinations.ai" src="https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg"></a>
</p>

<p align="center">
  <a href="https://apps.microsoft.com/detail/9nk9ss4v2n1k?hl=en-US&amp;gl=US"><img alt="下载 Windows 版" src=".github/readme/download-windows.svg" width="165" height="40"></a>
  <a href="https://github.com/TechMitten/appblips/releases/latest"><img alt="下载 Ubuntu 版" src=".github/readme/download-ubuntu.svg" width="165" height="40"></a>
  <a href="https://web.appblips.com/"><img alt="在浏览器中体验" src=".github/readme/browser-demo.svg" width="165" height="40"></a>
  <a href="https://snapcraft.io/appblips"><img alt="从 Snap Store 获取" src=".github/readme/snap-store.svg" width="128" height="40"></a>
  <a href="https://pinokio.co/apps/github-com-techmitten-ai-code-zero-pinokio"><img alt="在 Pinokio 下载" src=".github/readme/pinokio.png" width="122" height="40"></a>
</p>



https://github.com/user-attachments/assets/ac21e84c-909e-4c8c-8392-f875a53c0dce


---

**AppBlips** 让任何人都能通过自然语言描述构建功能完善的应用、网站和 3D 游戏——无需编写代码，同时在需要时随时拥有完整的源代码访问权限。

使用你自己的 API 密钥（Anthropic、OpenAI、Gemini、xAI、DeepSeek 或 OpenRouter）在本地运行。无任何供应商锁定：生成的代码永远归你所有。

## 在线演示

访问 **[web.appblips.com](https://web.appblips.com/)**，直接在浏览器中体验 AppBlips。

如需体验完整功能（将项目作为文件夹保存到本地磁盘，以及通过系统钥匙串加密存储 API 密钥），请下载上方的桌面端应用，或使用 `npm start` 或 Docker 运行你自己的实例。

> **统计与隐私：** 托管的网页版使用注重隐私的无 Cookie 访问统计（Umami）。桌面端应用、Android 应用以及自托管版本均不包含任何统计追踪。

## 核心功能

### 创建与编辑
- **工作室与项目格式** — Smart studio 会根据提示词选择 App、Website 或 Game。默认情况下，App Studio 创建 React + Vite 项目，Website Studio 可为每个页面生成独立的 HTML 文件，Game Studio 使用独立的 HTML、CSS 和 JavaScript 文件。要创建单个 HTML 文件，请在首次构建前到 **Settings → AI** 关闭 **Multi-file projects**。[工作室指南](docs/features/building-apps.mdx)
- **即时实时预览** — 在沙盒视图中实时查看项目渲染效果，支持桌面端/移动端切换与缩放控制。
- **可视化点击编辑** — 在 Website Studio 中直接选中页面元素，通过右键菜单编辑文本、替换图片、更新链接或触发针对性的 AI 微调。
- **内置代码编辑器** — 在 **Files** 中浏览和编辑 React + Vite 源码，或在 **Code** 中编辑 HTML 页面和游戏文件。手动修改会保存为新版本。
- **项目图片库（My Images）** — 在 HTML 项目中上传自己的素材，或从 Pixabay 获取免费图库照片，然后在提示词中引用。
- **本地语音输入** — 使用内置的 Whisper 模型进行语音听写，完全在本地设备上运行，任何音频数据都不会离开你的电脑。
- **自动版本控制** — 每一次 AI 生成和手动编辑都会保存为快照，随时可以撤销或恢复到任意历史版本。

### AI 与扩展集成
- **自带 API 密钥（BYOK）** — 支持接入 Anthropic、OpenAI、Gemini、xAI、DeepSeek 或 OpenRouter 的 API 密钥，并可自定义模型推理深度。
- **扩展** — 为支持的 HTML 项目添加联系表单、访问分析、聊天、支付等功能。编辑 React + Vite 项目时，AI 可以通过 Tavily 搜索网页。[扩展指南](docs/features/connectors.mdx)
- **内置 SEO** — 在 **Settings → Tools** 为 HTML 项目设置元数据。符合条件的网站 ZIP 导出和已发布网站可包含 `sitemap.xml` 和 `robots.txt`。

### Agent（智能体）
- **自带电脑的助手** — 在首页选择 **Agent**，即可与一位在私有 Linux 电脑上运行代码、安装软件包并处理文件的助手对话。它生成的文件可在“文件”面板中下载。
- **使用你的 Pollen，私有云沙盒** — 登录 Pollinations 后，Agent（回复、网页搜索和电脑）都使用你自己的 Pollen 运行，无需 API 密钥。电脑会在对话结束或闲置约 10 分钟后自动删除。[了解更多](https://docs.appblips.com/features/agent)。

### 导入、导出与发布
- **灵活导出** — 单文件项目可下载为 HTML，多页网站或多文件游戏可下载为 ZIP，React + Vite 项目可下载为源码 ZIP。[导出指南](docs/features/exporting.mdx)
- **项目导入** — 支持导入现有的单文件 HTML 页面、HTML/CSS/JS 网站的 `.zip` 压缩包，或 React + Vite 项目。
- **一键发布上线** — 在 AppBlips 中将 HTML 应用、网站和游戏发布到免费的 `*.surge.sh` 地址或自定义域名。React + Vite 项目可先导出源码，再运行 `npm install` 和 `npm run build`，生成可部署到托管服务的文件。
- **项目备份** — 在 **Settings → Data** 中，使用 **Export all projects** 备份 HTML 项目及其版本历史，或使用 **Download all projects as a .zip** 保存当前文件，包括 React + Vite 源码。[数据设置](docs/reference/settings.mdx#data)
- **社区探索（Explore）** — 在应用内浏览社区用户创作的网站和游戏，也可以提交分享你自己的作品。

---

## 快速开始

### 1. 桌面端应用（Windows、Linux、macOS）
- **Windows：** 从 **[Microsoft Store](https://apps.microsoft.com/detail/9nk9ss4v2n1k)** 安装（支持自动更新）。每个 [GitHub Release](https://github.com/TechMitten/appblips/releases/latest) 页面也提供轻量级的微软商店引导安装程序 `AppBlips-Windows-Installer.exe`，用于安装同一商店版本。
- **Linux：** 从 **[GitHub Releases](https://github.com/TechMitten/appblips/releases/latest)** 下载 `.AppImage` 或 `.deb` 安装包。
- **macOS：** 无原生安装包 — 可通过 **[Pinokio](https://pinokio.co)** 使用你自己的 API 密钥运行本地浏览器版本：安装 Pinokio，打开 **[AppBlips Pinokio 页面](https://pinokio.co/apps/github-com-techmitten-ai-code-zero-pinokio)**，点击 **Download**，然后依次点击 **Install** → **Start** → **Open Web UI**（或 **Open in Browser**）。项目和密钥保存在浏览器中，点击 **Update** 即可更新。详见 **[Pinokio 指南](https://docs.appblips.com/quickstart-pinokio)**，或使用下方的 Docker / 源码方式运行。

> **首次运行：** 选择一个用于存放项目的本地文件夹，然后输入你的 API 密钥（将通过操作系统钥匙串进行加密保存）。

### 2. Docker（全平台通用）
确保已安装 [Docker Compose v2](https://docs.docker.com/get-docker/)，然后运行：

```bash
docker compose up -d

```

打开浏览器访问 [http://localhost:3000](http://localhost:3000)。使用 `docker compose down` 停止服务，或使用 `git pull && docker compose up -d --build` 进行更新。

### 3. 从源码运行

需要 [Node.js](https://nodejs.org/) 22.12 LTS 或更高版本。

```bash
git clone https://github.com/techmitten/appblips.git
cd appblips
npm install
npm start

```

打开浏览器访问 [http://localhost:3000](http://localhost:3000)。

* **桌面端开发：** 运行 `npm run desktop` 启动开发模式，或运行 `npm run desktop:dist` 在 `dist-desktop/` 目录中构建安装包。
* **环境配置：** 将 `.env.example` 复制为 `.env`，即可自定义服务器或模型服务商配置。

---

## 架构与开发者说明

```text
src/
  App.jsx            # 工作区状态管理、撤销/重做历史记录以及应用组合根组件
  previewBridge.js   # 注入到生成应用中的脚本，用于与沙盒 iframe 进行通信
  lib/               # 核心逻辑：LLM 请求处理、代码局部精准编辑、提示词与辅助函数
  hooks/             # 用于项目管理、预览视口、图片库和主题切换的 React Hooks
  components/        # UI 组件：Header、BuildPanel、PreviewPane 及各类模态框
electron/            # 桌面端应用：主进程、预加载脚本、磁盘存储以及进程内 API 路由
server.js            # Web 服务器（npm start / Docker）：托管 dist/ 目录及 /api/* 接口
testing/             # 用于后端路由与预览逻辑的独立 Node 测试脚本
scripts/             # 构建脚本，包含 Whisper 语音模型的自动下载脚本

```

## 支持 AppBlips

如果 AppBlips 对你有所帮助，欢迎在 Product Hunt 上为我们点赞或在 GitHub 上点亮 Star，让更多人发现这个项目；也欢迎在 Ko-fi 上打赏支持，助力项目持续迭代开发。

## 开源协议

本项目基于 [MIT 许可证](https://www.google.com/search?q=LICENSE) 开源。第三方开源软件许可证可在应用内的 **Settings → About → Licenses** 中查看。
