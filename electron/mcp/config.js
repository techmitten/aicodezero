const ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HEADER = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const RESERVED_HEADER = /^(accept|authorization|connection|content-.*|cookie2?|host|origin|referer|proxy-.*|sec-.*|mcp-.*|transfer-encoding|upgrade|user-agent|x-forwarded-.*)$/i;

export class McpConnectionError extends Error {
  constructor(message, code = 'connection') {
    super(message);
    this.code = code;
  }
}

export function newMcpId() {
  const crypto = globalThis.crypto;
  if (crypto.randomUUID) return crypto.randomUUID();
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function mcpUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new McpConnectionError('Enter a valid MCP endpoint URL.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password || url.hash) {
    throw new McpConnectionError('Use an HTTPS endpoint, or HTTP on loopback. Keep credentials in the authentication fields.');
  }
  return url;
}

const inputString = (value, limit) => typeof value === 'string' && value.length <= limit && !value.includes('\0');

export function validateServer(input, allowStdio) {
  const { id, transport, enabled } = input || {};
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!ID.test(id || '') || !name || name.length > 100) throw new McpConnectionError('Enter a server name of up to 100 characters.');
  const base = { id, name, transport, enabled: enabled !== false };
  if (transport === 'stdio' && allowStdio) {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    const { args } = input;
    if (!command || !inputString(command, 2048)) throw new McpConnectionError('Enter the executable to run.');
    if (!Array.isArray(args) || args.length > 100 || args.some((arg) => !inputString(arg, 8192))) {
      throw new McpConnectionError('Enter up to 100 command arguments.');
    }
    return { ...base, command, args, auth: 'none' };
  }
  if (!['http', 'sse'].includes(transport)) throw new McpConnectionError('This transport is unavailable on this device.');
  const url = inputString(input.url, 2048) ? mcpUrl(input.url.trim()).href : mcpUrl('').href;
  const auth = input.auth || 'none';
  if (!['none', 'bearer', 'header', 'oauth'].includes(auth)) throw new McpConnectionError('Choose an authentication method.');
  const header = typeof input.header === 'string' ? input.header.trim() : '';
  if (auth === 'header' && (!HEADER.test(header) || RESERVED_HEADER.test(header) || header.length > 100)) {
    throw new McpConnectionError('Enter a custom API-key header, such as X-API-Key.');
  }
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';
  if (!inputString(clientId, 2048)) throw new McpConnectionError('Enter a valid OAuth client ID.');
  return { ...base, url, auth, ...(auth === 'header' ? { header } : {}), ...(auth === 'oauth' ? { clientId } : {}) };
}

export const sameConnection = (a, b) => Boolean(a && b && a.transport === b.transport && a.url === b.url
  && a.auth === b.auth && a.header === b.header && a.clientId === b.clientId
  && a.command === b.command && JSON.stringify(a.args) === JSON.stringify(b.args));

export function applyCredential(config, existing, input) {
  if (config.transport === 'stdio') {
    if (input == null) return existing;
    const entries = Object.entries(input.env || {});
    if (entries.length > 100 || entries.some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || !inputString(value, 8192))) {
      throw new McpConnectionError('Use valid environment variable names and values.');
    }
    return entries.length ? { env: Object.fromEntries(entries) } : null;
  }
  if (config.auth === 'bearer' || config.auth === 'header') {
    const value = input?.value ?? existing?.value;
    if (!value || !inputString(value, 8192) || /[^\x20-\x7e]/.test(value)) throw new McpConnectionError('Enter a valid authentication value.');
    return { value };
  }
  return config.auth === 'oauth' ? existing : null;
}

export function describeMcpError(error, { browser = false, stdio = false } = {}) {
  if (error instanceof McpConnectionError) return { error: error.message, code: error.code };
  const status = error?.status ?? error?.statusCode ?? error?.data?.status ?? error?.data?.statusCode;
  if (status === 401 || status === 403 || error?.name === 'UnauthorizedError') {
    return { error: 'The server refused authentication. Check your credentials or sign in again.', code: 'auth' };
  }
  if (error?.name === 'IssuerMismatchError' || error?.name === 'AuthorizationServerMismatchError') {
    return { error: 'The OAuth issuer did not match the authorization server for this connection.', code: 'auth' };
  }
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || ['REQUEST_TIMEOUT', -32001].includes(error?.code)) {
    return { error: 'The MCP request was stopped or timed out.', code: 'cancelled' };
  }
  if (error?.code === 'INVALID_RESULT') return { error: 'The server returned an invalid MCP response.', code: 'connection' };
  if (stdio) return { error: 'The MCP process could not respond. Check the executable, arguments, and environment.', code: 'connection' };
  return {
    error: browser
      ? 'Could not reach the MCP server. Check the URL, transport, and whether the server allows this app’s origin (CORS).'
      : 'Could not reach the MCP server. Check the URL, transport, and server availability.',
    code: 'connection',
  };
}
