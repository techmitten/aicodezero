import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { writeFileAtomic } from '../projectStore.js';
import { McpConnectionError, mcpUrl } from './config.js';
import { DESKTOP_REDIRECT, HOSTED_ORIGIN } from './oauth.js';
import { createMcpService } from './service.js';
import { createMcpStore } from './store.js';

function authorizeInBrowser(openExternal, url, expectedState, signal) {
  mcpUrl(url.href);
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const callback = new URL(DESKTOP_REDIRECT);
    const server = createServer((req, res) => {
      let returned;
      try { returned = new URL(req.url || '/', callback.origin); } catch { return res.writeHead(400).end(); }
      if (req.method !== 'GET' || req.headers.host !== callback.host
        || returned.pathname !== callback.pathname || returned.searchParams.get('state') !== expectedState) {
        res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Return to AppBlips to finish connecting your MCP server.');
      finish(null, returned.searchParams);
    });
    const abort = () => finish(signal.reason);
    const finish = (err, params) => {
      signal.removeEventListener('abort', abort);
      server.close();
      if (err) reject(err);
      else resolve(params);
    };
    signal.addEventListener('abort', abort, { once: true });
    server.once('error', () => finish(new McpConnectionError('The MCP sign-in callback could not start on port 8765. Try again when the port is available.', 'auth')));
    server.listen(Number(callback.port), callback.hostname, () => {
      if (signal.aborted) return;
      openExternal(url.href).catch(() => finish(new McpConnectionError('Could not open your browser for MCP sign-in.', 'auth')));
    });
  });
}

export function createDesktopMcp({ file, crypto, openExternal, version }) {
  let rows = [];
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (Array.isArray(data)) rows = data.filter((row) => row?.config?.id && row.revision);
  } catch { /* Missing or unreadable settings. */ }
  const strongEncryption = () => crypto.isEncryptionAvailable() && crypto.getSelectedStorageBackend?.() !== 'basic_text';
  const store = createMcpStore({
    load: () => rows,
    async save(next) {
      if (next.length) await writeFileAtomic(file, JSON.stringify(next, null, 2));
      else await rm(file, { force: true });
      rows = next;
    },
    seal: (secret) => strongEncryption() ? crypto.encryptString(JSON.stringify(secret)).toString('base64') : null,
    unseal: (sealed) => strongEncryption() ? JSON.parse(crypto.decryptString(Buffer.from(sealed, 'base64'))) : null,
  });

  return createMcpService({
    store,
    version,
    oauth: {
      redirectUrl: DESKTOP_REDIRECT,
      clientMetadataUrl: `${HOSTED_ORIGIN}/mcp-client-desktop.json`,
      native: true,
      authorize: (url, state, signal) => authorizeInBrowser(openExternal, url, state, signal),
    },
    stdio: (config, env) => new StdioClientTransport({
      command: config.command, args: config.args, env, stderr: 'ignore', maxBufferSize: 2 * 1024 * 1024,
    }),
  });
}
