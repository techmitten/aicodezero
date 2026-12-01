// Tries the App Store's apps on this computer, exactly as the apps Worker
// serves them (apps-worker/index.js), pending ones included:
//
//   npm run store:preview
//   then open http://<slug>.localhost:8790/  (catalog: http://localhost:8790/catalog.json)
//
// `wrangler dev` can't do this: it gives every request the route's host, so
// the app's subdomain is lost. Chrome treats *.localhost as secure, so the
// service worker and Install work here too.
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStore } from './buildStore.js';
import worker, { resetCatalogCache } from '../apps-worker/index.js';
import { PREVIEW_PORT } from '../src/lib/store/catalog.js';

const PORT = Number(process.env.PORT) || PREVIEW_PORT;
const OUT = fileURLToPath(new URL('../store/dist-preview', import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
};

// Workers static assets as configured (html_handling: none): the file at
// exactly that path, or 404.
export const diskAssets = (dir) => ({
  fetch: async (request) => {
    const path = decodeURIComponent(new URL(request.url).pathname);
    const file = join(dir, path);
    if (!file.startsWith(dir) || path.endsWith('/') || !existsSync(file)) return new Response('Not found', { status: 404 });
    return new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file).toLowerCase()] || 'application/octet-stream' } });
  },
});

// Builds the preview files and serves them. Resolves to { published,
// rebuild() }, or to null when the port is taken (another preview is
// probably running). `npm run dev` calls this too (vite.config.js).
export function startStorePreview({ port = PORT, quiet = false } = {}) {
  const env = { ASSETS: diskAssets(OUT), APPS_DOMAIN: 'localhost' };
  let { published } = buildStore({ out: OUT, includePending: true });
  const rebuild = () => {
    ({ published } = buildStore({ out: OUT, includePending: true }));
    resetCatalogCache();
    return published;
  };
  const server = createServer(async (req, res) => {
    const response = await worker.fetch(new Request(`http://${req.headers.host || 'localhost'}${req.url}`, { method: req.method }), env);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  return new Promise((resolve, reject) => {
    server.once('error', (err) => (err.code === 'EADDRINUSE' ? resolve(null) : reject(err)));
    server.listen(port, '127.0.0.1', () => {
      if (!quiet) {
        console.log(`App Store preview: ${published.length} app(s)`);
        for (const entry of published) console.log(`  http://${entry.slug}.localhost:${port}/`);
      }
      resolve({
        get published() { return published; },
        rebuild,
        close: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections();
        }),
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const preview = await startStorePreview();
  if (!preview) {
    console.error(`Port ${PORT} is already in use: is \`npm run dev\` or another preview running? It serves the same apps.`);
    process.exit(1);
  }
}
