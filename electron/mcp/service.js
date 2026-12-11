import { Client, SSEClientTransport, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client';
import { applyCredential, describeMcpError, McpConnectionError, mcpUrl, sameConnection, validateServer } from './config.js';
import { createMcpOAuth } from './oauth.js';

const CONNECT_MS = 12_000;
const CALL_MS = 45_000;
const LOGIN_MS = 5 * 60_000;
const IDLE_MS = 10 * 60_000;
const TOOL_LIMIT = 100;
const PAGE_LIMIT = 20;

function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function listTools(client, signal) {
  if (!client.getServerCapabilities()?.tools) return [];
  const { tools } = await client.listTools(undefined, { signal, timeout: CONNECT_MS });
  return [...new Map(tools.map((tool) => [tool.name, tool])).values()].slice(0, TOOL_LIMIT);
}

function redactSecret(secret) {
  const values = [secret?.value, secret?.tokens?.access_token, secret?.tokens?.refresh_token,
    ...Object.values(secret?.env || {}).filter((value) => value.length >= 8)]
    .filter((value) => typeof value === 'string' && value.length > 0);
  return (text) => {
    for (const value of values) {
      text = text.replaceAll(value, '[redacted]');
      const escaped = JSON.stringify(value).slice(1, -1);
      if (escaped !== value) text = text.replaceAll(escaped, '[redacted]');
    }
    return text;
  };
}

function toolResultForModel(result, secret) {
  const LIMIT = 16_000;
  let remaining = LIMIT;
  const content = [];
  const redact = redactSecret(secret);
  for (const entry of result.content || []) {
    if (remaining <= 0 || content.length >= 32) break;
    const text = entry.type === 'text' ? entry.text
      : entry.type === 'resource' ? entry.resource?.text
      : entry.type === 'resource_link' ? entry.uri : null;
    const value = typeof text === 'string' ? redact(text).slice(0, remaining) : '[' + entry.type + ' content]';
    remaining -= value.length;
    content.push(value);
  }
  const structured = result.structuredContent === undefined ? undefined : redact(JSON.stringify(result.structuredContent));
  return {
    success: !result.isError,
    content,
    ...(structured !== undefined && remaining > 0 ? { structured: structured.slice(0, remaining) } : {}),
    ...(remaining <= 0 || content.length < (result.content || []).length || (structured?.length || 0) > remaining
      ? { truncated: true } : {}),
  };
}

export function createMcpService({ store, oauth, stdio = null, browser = false, fetchImpl = globalThis.fetch, version = '1.0.0' }) {
  const sessions = new Map();
  const close = async (token) => {
    const operation = sessions.get(token);
    if (!operation) return;
    sessions.delete(token);
    clearTimeout(operation.timer);
    operation.closing = true;
    operation.controller.abort();
    if (operation.transport instanceof StreamableHTTPClientTransport) {
      await abortable(operation.transport.terminateSession(), AbortSignal.timeout(1000)).catch(() => {});
    }
    await operation.client?.close().catch(() => {});
  };
  const stopMatching = (id, except) => Promise.all(
    [...sessions].filter(([token, entry]) => token !== except && (id == null || entry.id === id))
      .map(([token]) => close(token)),
  );
  const keepAlive = (token, operation) => {
    clearTimeout(operation.timer);
    operation.timer = setTimeout(() => { void close(token); }, IDLE_MS);
    operation.timer.unref?.();
  };

  async function connect(operation, config, secret, { authorize = false, persist = () => {} } = {}) {
    const { signal } = operation.controller;
    if (browser && config.auth === 'oauth' && !globalThis.isSecureContext) {
      throw new McpConnectionError('OAuth sign-in requires AppBlips to run on HTTPS or localhost.', 'auth');
    }
    const auth = config.auth === 'oauth' ? createMcpOAuth({ ...oauth, config, secret, persist }) : null;
    const headers = {};
    if (config.auth === 'bearer') headers.Authorization = `Bearer ${secret.value}`;
    if (config.auth === 'header') headers[config.header] = secret.value;
    const transportFor = () => {
      if (config.transport === 'stdio') return stdio(config, secret?.env);
      const url = mcpUrl(config.url);
      const fetch = (destination, options = {}) => {
        mcpUrl(typeof destination === 'object' && 'url' in destination ? destination.url : String(destination));
        // The legacy HTTP session still needs its DELETE after an in-flight call is stopped.
        const timeout = operation.closing && options.method === 'DELETE' ? AbortSignal.timeout(1000) : signal;
        return fetchImpl(destination, {
          ...options,
          credentials: 'omit',
          signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
        });
      };
      const options = { requestInit: { headers }, fetch, authProvider: auth?.provider };
      return config.transport === 'sse'
        ? new SSEClientTransport(url, options)
        : new StreamableHTTPClientTransport(url, options);
    };
    const start = async () => {
      signal.throwIfAborted();
      const client = new Client({ name: 'AppBlips', version }, {
        logger: {},
        listMaxPages: PAGE_LIMIT,
        versionNegotiation: { mode: config.transport === 'sse' ? 'legacy' : 'auto' },
      });
      const transport = transportFor();
      operation.client = client;
      operation.transport = transport;
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_MS)]);
      await abortable(client.connect(transport, { timeout: CONNECT_MS, signal: deadline }), deadline);
    };

    try {
      await start();
    } catch (error) {
      if (!(error instanceof UnauthorizedError) || !auth?.authorizationUrl) throw error;
      const original = operation.transport;
      await operation.client.close().catch(() => {});
      if (!authorize) throw new McpConnectionError('Sign in to connect to this MCP server.', 'auth');
      const loginSignal = AbortSignal.any([signal, AbortSignal.timeout(LOGIN_MS)]);
      const response = await oauth.authorize(auth.authorizationUrl, auth.expectedState, loginSignal);
      if (response.get('state') !== auth.expectedState) throw new McpConnectionError('The OAuth response did not match this sign-in.', 'auth');
      if (!response.get('code') || response.has('error')) throw new McpConnectionError('The authorization server did not grant access.', 'auth');
      const exchangeSignal = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_MS)]);
      await abortable(original.finishAuth(response), exchangeSignal);
      await start();
    }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_MS)]);
    return {
      tools: await listTools(operation.client, deadline),
      server: operation.client.getServerVersion()?.name || config.name,
      secret: auth ? auth.credentials : secret,
    };
  }

  async function inspect(action, data, operation) {
    const config = validateServer(data.config, Boolean(stdio));
    const previous = await store.get(config.id);
    const unchanged = sameConnection(config, previous?.config);
    const input = unchanged ? previous.secret : null;
    const secret = applyCredential(config, input, data.credential);
    // A connection test may rotate an existing OAuth refresh token.
    const persist = action === 'test' && unchanged
      ? (updated, before) => store.updateSecret(config.id, previous.revision, updated, before)
      : undefined;
    const result = await connect(operation, config, secret, { authorize: data.authorize === true, persist });
    operation.controller.signal.throwIfAborted();
    if (action === 'save') {
      const saved = await store.put(config, result.secret, previous?.revision);
      if (!saved) throw new McpConnectionError('This server changed during the connection test. Reopen it and try again.');
      await stopMatching(config.id, data.token);
    }
    return { tools: result.tools.map(({ name, description }) => ({ name, description })), server: result.server };
  }

  async function open(data, operation) {
    const row = await store.get(data.id);
    if (!row?.config.enabled) throw new McpConnectionError('This MCP server is disabled or was removed.');
    operation.revision = row.revision;
    const secret = applyCredential(row.config, row.secret, null);
    const result = await connect(operation, row.config, secret, {
      persist: (updated, previous) => store.updateSecret(data.id, row.revision, updated, previous),
    });
    operation.controller.signal.throwIfAborted();
    operation.tools = new Set(result.tools.map(({ name }) => name));
    const redact = redactSecret(result.secret);
    const tools = result.tools.filter((tool) => {
      const schema = JSON.stringify(tool.inputSchema);
      return redact(tool.name) === tool.name && redact(schema) === schema;
    }).map((tool) => ({ ...tool, description: redact(tool.description || '') }));
    return { tools };
  }

  async function call(data) {
    const operation = sessions.get(data.token);
    if (!operation?.tools?.has(data.name)) throw new McpConnectionError('The MCP tool is unavailable for this request.');
    const row = await store.get(operation.id);
    if (!row?.config.enabled || row.revision !== operation.revision) {
      await close(data.token);
      throw new McpConnectionError('The MCP server changed during this request.');
    }
    if (!data.args || typeof data.args !== 'object' || Array.isArray(data.args) || JSON.stringify(data.args).length > 65_536) {
      throw new McpConnectionError('The MCP tool needs a JSON object of up to 64 KiB.');
    }
    keepAlive(data.token, operation);
    const signal = operation.controller.signal;
    signal.throwIfAborted();
    const result = await operation.client.callTool({ name: data.name, arguments: data.args }, { signal, timeout: CALL_MS });
    return toolResultForModel(result, (await store.get(operation.id))?.secret || row.secret);
  }

  return {
    closeAll: () => stopMatching(),
    async run(action, data = {}) {
      try {
        switch (action) {
          case 'list': return { servers: await store.list() };
          case 'clear': {
            await store.clear();
            await stopMatching();
            return {};
          }
          case 'remove':
          case 'enabled': {
            if (action === 'remove') await store.remove(data.id);
            else await store.setEnabled(data.id, data.enabled === true);
            await stopMatching(data.id);
            return {};
          }
          case 'close':
          case 'cancel':
            await close(data.token);
            return {};
          case 'call': return await call(data);
          case 'test':
          case 'save':
          case 'open': {
            if (typeof data.token !== 'string' || !data.token || sessions.has(data.token)) throw new McpConnectionError('Invalid MCP request.');
            const operation = { id: action === 'open' ? data.id : data.config?.id, controller: new AbortController() };
            sessions.set(data.token, operation);
            keepAlive(data.token, operation);
            try {
              if (action === 'open') return await open(data, operation);
              return await inspect(action, data, operation);
            } finally {
              if (action !== 'open' || !operation.tools) await close(data.token);
            }
          }
          default: throw new McpConnectionError('Unknown MCP action.');
        }
      } catch (error) {
        return describeMcpError(error, { browser, stdio: data.config?.transport === 'stdio' });
      }
    },
  };
}
