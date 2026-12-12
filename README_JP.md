<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/logo-framed-dark.png" />
    <img src=".github/readme/logo-framed-light.png" alt="AppBlips — テキストからアプリ・Webサイトを生成" width="440" />
  </picture>
</p>

<p align="center">
  <strong>自然な日本語や英語のプロンプトから、実用的なアプリ・ゲーム・Webサイトを数秒で生成。</strong>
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
  <a href="https://apps.microsoft.com/detail/9nk9ss4v2n1k?hl=en-US&amp;gl=US"><img alt="Windows版をダウンロード" src=".github/readme/download-windows.svg" width="165" height="40"></a>
  <a href="https://github.com/TechMitten/appblips/releases/latest"><img alt="Ubuntu版をダウンロード" src=".github/readme/download-ubuntu.svg" width="165" height="40"></a>
  <a href="https://web.appblips.com/"><img alt="ブラウザで試す" src=".github/readme/browser-demo.svg" width="165" height="40"></a>
  <a href="https://snapcraft.io/appblips"><img alt="Snap Storeから入手" src=".github/readme/snap-store.svg" width="128" height="40"></a>
  <a href="https://pinokio.co/apps/github-com-techmitten-ai-code-zero-pinokio"><img alt="Pinokioでダウンロード" src=".github/readme/pinokio.png" width="122" height="40"></a>
</p>



https://github.com/user-attachments/assets/ac21e84c-909e-4c8c-8392-f875a53c0dce


---

**AppBlips** は、自然言語の説明だけで実用的なアプリ、Webサイト、3Dゲームを構築できるツールです。コーディング不要でありながら、必要に応じてすべてのコードにフルアクセスできます。

ご自身のAPIキー（Anthropic、OpenAI、Gemini、xAI、DeepSeek、または OpenRouter）を使ってローカル環境で実行可能。ベンダーロックインは一切なく、生成されたコードは常にあなたのものです。

## ライブデモ

**[web.appblips.com](https://web.appblips.com/)** から、ブラウザ上で直接 AppBlips をお試しいただけます。

すべての機能（ディスク上のフォルダへのプロジェクト保存や、OSキーチェーンによる暗号化キーストアなど）を利用するには、上記からデスクトップアプリをダウンロードするか、`npm start` または Docker を使用してご自身の環境で実行してください。

> **アクセス解析とプライバシー：** ホストされたWeb版ではプライバシーに配慮したCookie不使用のアクセス解析（Umami）を使用しています。デスクトップアプリ、Androidアプリ、およびセルフホスト版にはアクセス解析は含まれていません。

## 主な機能

### 作成・編集
- **スタジオとプロジェクト形式** — Smart studio はプロンプトに合わせて App、Website、Game を選びます。既定では、App Studio は React + Vite プロジェクトを作成し、Website Studio ではページごとに HTML ファイルを作成できます。Game Studio は HTML、CSS、JavaScript を別々のファイルに保存します。1 つの HTML ファイルで作成するには、最初のビルドの前に **Settings → AI** で **Multi-file projects** をオフにします。[スタジオガイド](docs/features/building-apps.mdx)
- **即時ライブプレビュー** — デスクトップ／モバイル表示の切り替えやズーム操作に対応したサンドボックスビューで、プロジェクトの描画をリアルタイムに確認できます。
- **ビジュアル・クリック編集** — Website Studio 内の要素を直接選択し、コンテキストメニューからテキストの編集、画像の差し替え、リンクの更新、あるいはピンポイントなAI修正を実行できます。
- **内蔵コードエディター** — React + Vite のソースは **Files** で、HTML ページやゲームのファイルは **Code** で閲覧・編集できます。手動での変更は新しいバージョンとして保存されます。
- **プロジェクト画像ギャラリー（My Images）** — HTML プロジェクトでは、手持ちの画像をアップロードしたり、Pixabay の無料写真を取り込んだりして、プロンプトで画像を指定できます。
- **ローカル音声入力** — 同梱の Whisper モデルを使用して音声でプロンプトを入力できます。処理はすべてデバイス内で完結するため、音声データが外部に送信されることはありません。
- **自動バージョン管理** — すべてのAI生成および手動編集はスナップショットとして保存され、いつでも元に戻したり（Undo）、過去のバージョンを復元したりできます。

### AI・外部連携
- **APIキー持ち込み（BYOK）** — Anthropic、OpenAI、Gemini、xAI、DeepSeek、または OpenRouter のAPIキーを接続でき、モデルの推論レベルも設定可能です。
- **拡張機能** — 対応する HTML プロジェクトに、お問い合わせフォーム、アクセス解析、チャット、決済などを追加できます。React + Vite プロジェクトの編集中は、AI が Tavily でウェブ検索できます。[拡張機能ガイド](docs/features/connectors.mdx)
- **内蔵 SEO** — **Settings → Tools** で HTML プロジェクトのメタデータを設定できます。SEO を設定したウェブサイトでは、ZIP でのエクスポートや公開時に `sitemap.xml` と `robots.txt` を含めることができます。

### エージェント
- **専用コンピューターを持つアシスタント** — ホーム画面で **Agent** を選ぶと、プライベートな Linux コンピューター上でコードを実行し、パッケージをインストールし、ファイルを扱うアシスタントとチャットできます。作成したファイルは「ファイル」パネルからダウンロードできます。
- **自分の Pollen で動くプライベートクラウドサンドボックス** — Pollinations でサインインすると、Agent（返信、ウェブ検索、コンピューター）はすべて自分の Pollen で動きます。API キーは不要です。コンピューターはチャット終了時、または約10分間操作がないと削除されます。[詳しくはこちら](https://docs.appblips.com/features/agent)。

### インポート・エクスポート・公開
- **柔軟なエクスポート** — 単一ファイルのプロジェクトは HTML、複数ページのサイトや複数ファイルのゲームは ZIP、React + Vite プロジェクトはソースコードの ZIP としてダウンロードできます。[エクスポートガイド](docs/features/exporting.mdx)
- **プロジェクトのインポート** — 既存の単一ファイル HTML ページ、HTML/CSS/JS サイトの `.zip` アーカイブ、または React + Vite プロジェクトをインポートできます。
- **ワンクリックでウェブ公開** — HTML アプリ、ウェブサイト、ゲームを AppBlips から無料の `*.surge.sh` アドレスまたは独自ドメインで公開できます。React + Vite プロジェクトを公開するには、ソースをエクスポートし、`npm install` と `npm run build` を実行してホスティング用のファイルを用意します。
- **プロジェクトのバックアップ** — **Settings → Data** の **Export all projects** で HTML プロジェクトを履歴ごとバックアップできます。**Download all projects as a .zip** では、React + Vite のソースを含む現在のファイルを保存できます。[データ設定](docs/reference/settings.mdx#data)
- **コミュニティ探索（Explore）** — アプリ内でコミュニティが作成したWebサイトやゲームを閲覧したり、自作の作品を投稿したりできます。

---

## クイックスタート

### 1. デスクトップアプリ（Windows、Linux、macOS）
- **Windows:** **[Microsoft Store](https://apps.microsoft.com/detail/9nk9ss4v2n1k)** からインストールできます（自動アップデート対応）。また、各 [GitHub リリース](https://github.com/TechMitten/appblips/releases/latest) ページにも、同じストア版をインストールできる軽量インストーラー `AppBlips-Windows-Installer.exe` を用意しています。
- **Linux:** **[GitHub Releases](https://github.com/TechMitten/appblips/releases/latest)** から `.AppImage` または `.deb` パッケージをダウンロードしてください。
- **macOS:** ネイティブインストーラーはありません — **[Pinokio](https://pinokio.co)** を使ってご自身のAPIキーでローカルブラウザ版を実行できます: Pinokio をインストールし、**[AppBlips の Pinokio ページ](https://pinokio.co/apps/github-com-techmitten-ai-code-zero-pinokio)** を開いて **Download** をクリックし、**Install** → **Start** → **Open Web UI**（または **Open in Browser**）の順に実行します。プロジェクトとキーはブラウザに保存され、**Update** で最新版を取得できます。詳しくは **[Pinokio ガイド](https://docs.appblips.com/quickstart-pinokio)** をご覧いただくか、以下の Docker / ソースコードからの実行をご利用ください。

> **初回起動時:** プロジェクトを保存するフォルダを選択し、APIキーを入力してください（OSのキーチェーンを通じて暗号化保存されます）。

### 2. Docker（全プラットフォーム対応）
[Docker Compose v2](https://docs.docker.com/get-docker/) をインストールした状態で、以下のコマンドを実行します。

```bash
docker compose up -d

```

ブラウザで [http://localhost:3000](http://localhost:3000) を開きます。停止するには `docker compose down`、アップデートするには `git pull && docker compose up -d --build` を実行してください。

### 3. ソースコードから実行

[Node.js](https://nodejs.org/) 22.12 LTS 以降が必要です。

```bash
git clone https://github.com/techmitten/appblips.git
cd appblips
npm install
npm start

```

ブラウザで [http://localhost:3000](http://localhost:3000) を開きます。

* **デスクトップ版の開発:** 開発モードで起動する場合は `npm run desktop`、`dist-desktop/` にインストーラーをビルドする場合は `npm run desktop:dist` を実行します。
* **設定:** `.env.example` を `.env` にコピーすることで、サーバーやプロバイダーの設定をカスタマイズできます。

---

## アーキテクチャと開発者向けノート

```text
src/
  App.jsx            # ワークスペース状態、Undo/Redo履歴、コンポジションルート
  previewBridge.js   # サンドボックス化されたiframeと通信するために生成アプリへ注入されるスクリプト
  lib/               # コアロジック：LLMリクエスト、部分的なコード編集、プロンプト、ヘルパー関数
  hooks/             # プロジェクト状態、プレビュービューポート、画像ギャラリー、テーマ用のReactフック
  components/        # UIコンポーネント：Header、BuildPanel、PreviewPane、各種モーダル
electron/            # デスクトップアプリ：メインプロセス、preload、ディスクストレージ、インプロセスAPIルート
server.js            # Webサーバー（npm start / Docker）：dist/ と /api/* エンドポイントを提供
testing/             # バックエンドルートおよびプレビューロジック用のスタンドアロンNodeテストスクリプト
scripts/             # Whisperモデルの取得などを行うビルドスクリプト

```

## AppBlips を支援する

AppBlips が役に立ったと感じたら、Product Hunt での Upvote や GitHub でのスターをいただけると、より多くの人にこのプロジェクトを知ってもらう助けになります。また、Ko-fi でのチップも開発継続の大きな励みになります。

## ライセンス

[MIT License](https://www.google.com/search?q=LICENSE) のもとで公開されています。サードパーティのオープンソースライセンスについては、アプリ内の **Settings → About → Licenses** からご確認いただけます。
