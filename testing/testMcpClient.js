import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDesktopMcp } from '../electron/mcp/desktop.js';
import { createMcpService } from '../electron/mcp/service.js';
import { createMcpStore } from '../electron/mcp/store.js';

const echo = { name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } };
const id = () => globalThis.crypto.randomUUID();
const makeRemote = (url, options = {}) => ({ id: id(), name: 'Fixture', transport: 'http', url, ...options });
const payload = (extra = {}) => ({ token: id(), ...extra });
const rpc = (message, response) => ({ jsonrpc: '2.0', id: message.id, ...response });

function memoryStore() {
  let rows = [];
  return createMcpStore({
    load: () => rows,
    save: (next) => { rows = next; },
    seal: () => null,
    unseal: () => null,
  });
}

async function serve(t, { modern = false, legacySse = false, sseReplies = false, token = '', hang = false } = {}) {
  const events = [];
  let sse;
  const server = createServer(async (request, response) => {
    if (token && request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }
    if (request.method === 'DELETE') {
      events.push('session ended');
      response.writeHead(204).end();
      return;
    }
    if (request.method === 'GET') {
      if (!legacySse) return response.writeHead(405).end();
      sse = response;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('event: endpoint\ndata: /messages?session=fixture\n\n');
      return;
    }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const message = JSON.parse(raw);
    events.push(message.method);
    if (message.id === undefined) return response.writeHead(202).end();
    let result;
    switch (message.method) {
      case 'server/discover':
        if (modern) {
          result = {
            capabilities: { tools: {} },
            supportedVersions: ['2026-07-28'],
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'Modern fixture', version: '1.0.0' } },
          };
        }
        break;
      case 'initialize':
        result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'Fixture', version: '1.0.0' } };
        break;
      case 'tools/list':
        result = message.params?.cursor
          ? { tools: [{ ...echo, name: 'second' }] }
          : { tools: [echo], nextCursor: 'more' };
        break;
      case 'tools/call':
        if (hang) {
          response.on('close', () => events.push('call closed'));
          response.writeHead(200, { 'content-type': 'text/event-stream' });
          response.flushHeaders();
          return;
        }
        result = { content: [{ type: 'text', text: message.params.arguments.text }] };
        break;
    }
    if (modern && result && message.method !== 'server/discover') result.resultType = 'complete';
    if (modern && message.method === 'tools/list') Object.assign(result, { ttlMs: 0, cacheScope: 'private' });
    const reply = JSON.stringify(rpc(message, result ? { result } : { error: { code: -32601, message: 'Unknown method' } }));
    if (legacySse) {
      sse.write(`event: message\ndata: ${reply}\n\n`);
      response.writeHead(202).end();
    } else {
      const headers = !modern && message.method === 'initialize' ? { 'mcp-session-id': 'fixture' } : {};
      if (sseReplies) {
        response.writeHead(200, { ...headers, 'content-type': 'text/event-stream' });
        response.end(`event: message\ndata: ${reply}\n\n`);
      } else {
        response.writeHead(200, { ...headers, 'content-type': 'application/json' });
        response.end(reply);
      }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}/mcp`, events };
}

for (const options of [{ modern: true }, { token: 'fixture-token', sseReplies: true }, { legacySse: true }]) {
  const label = options.modern ? '2026 Streamable HTTP' : options.legacySse ? 'legacy SSE' : 'authenticated 2025 Streamable HTTP with SSE replies';
  test(`discovers pages and calls tools over ${label}`, async (t) => {
    const fixture = await serve(t, options);
    const client = createMcpService({ store: memoryStore() });
    t.after(client.closeAll);
    const config = makeRemote(fixture.url, {
      transport: options.legacySse ? 'sse' : 'http',
      auth: options.token ? 'bearer' : 'none',
    });
    const credential = options.token ? { value: options.token } : undefined;
    const saved = await client.run('save', payload({ config, credential }));
    assert.deepEqual(saved.tools?.map((entry) => entry.name), ['echo', 'second'], saved.error);
    assert.equal(fixture.events.includes('tools/call'), false);
    assert.equal(fixture.events.includes('initialize'), !options.modern);
    if (options.modern) assert.ok(fixture.events.includes('server/discover'));
    assert.equal((await client.run('list')).servers[0].hasCredential, Boolean(options.token));
    const session = payload({ id: config.id });
    const opened = await client.run('open', session);
    assert.equal(opened.tools?.length, 2, opened.error);
    const called = await client.run('call', { ...session, name: 'echo', args: { text: 'hello MCP' } });
    assert.deepEqual(called, { success: true, content: ['hello MCP'] });
    await client.run('close', session);
    if (!options.modern && !options.legacySse) assert.ok(fixture.events.includes('session ended'));
    await client.run('enabled', { id: config.id, enabled: false });
    assert.match((await client.run('open', payload({ id: config.id }))).error, /disabled/);
    await client.run('remove', { id: config.id });
    assert.deepEqual((await client.run('list')).servers, []);
  });
}

test('preserves saved settings on failed edits and stops in-flight tool calls', async (t) => {
  const fixture = await serve(t, { hang: true, token: 'valid' });
  const service = createMcpService({ store: memoryStore() });
  t.after(service.closeAll);
  const config = makeRemote(fixture.url, { auth: 'bearer' });
  assert.ok((await service.run('save', payload({ config, credential: { value: 'valid' } }))).tools);
  const badEdit = await service.run('save', payload({ config: { ...config, name: 'Unsaved' }, credential: { value: 'wrong' } }));
  assert.equal(badEdit.code, 'auth');
  assert.equal((await service.run('list')).servers[0].name, config.name);

  const session = payload({ id: config.id });
  assert.ok((await service.run('open', session)).tools);
  const call = service.run('call', { ...session, name: 'echo', args: { text: 'wait' } });
  for (let retries = 0; !fixture.events.includes('tools/call') && retries < 100; retries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(fixture.events.includes('tools/call'));
  await service.run('cancel', session);
  assert.ok((await call).error);
  assert.equal(fixture.events.filter((event) => event === 'tools/call').length, 1);
  assert.equal(fixture.events.filter((event) => event === 'session ended').length, 2);
});

test('desktop starts a stdio server with separate arguments and encrypted environment variables', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'appblips-mcp-'));
  const file = join(root, 'mcp.json');
  const crypto = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(plain.split('').reverse().join('')),
    decryptString: (cipher) => cipher.toString().split('').reverse().join(''),
  };
  const desktop = createDesktopMcp({ file, crypto });
  t.after(async () => {
    await desktop.closeAll();
    await rm(root, { recursive: true, force: true });
  });
  const script = [
    "const readline = require('node:readline');",
    "readline.createInterface({ input: process.stdin }).on('line', (line) => {",
    '  const { id, method } = JSON.parse(line);',
    '  if (id === undefined) return;',
    '  let result;',
    '  if (method === "initialize") result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "stdio fixture", version: "1" } };',
    `  if (method === "tools/list") result = { tools: ${JSON.stringify([echo])} };`,
    '  if (method === "tools/call") result = { content: [{ type: "text", text: process.argv[1] + ":" + Boolean(process.env.MCP_TEST_KEY) }] };',
    '  console.log(JSON.stringify({ jsonrpc: "2.0", id, ...(result ? { result } : { error: { code: -32601, message: "Unknown method" } }) }));',
    '});',
  ].join('\n');
  const config = { id: id(), name: 'Local', transport: 'stdio', command: process.execPath, args: ['-e', script, 'one argument'] };
  const saved = await desktop.run('save', payload({ config, credential: { env: { MCP_TEST_KEY: 'test-secret-value' } } }));
  assert.equal(saved.server, 'stdio fixture', saved.error);
  assert.doesNotMatch(await readFile(file, 'utf8'), /test-secret-value/);
  const session = payload({ id: config.id });
  assert.ok((await desktop.run('open', session)).tools);
  const called = await desktop.run('call', { ...session, name: 'echo', args: { text: 'test' } });
  assert.deepEqual(called.content, ['one argument:true']);
  await desktop.run('clear');
  await assert.rejects(readFile(file), { code: 'ENOENT' });
});

test('OAuth discovers the issuer, validates callbacks, persists tokens, and refreshes access', async (t) => {
  const resource = 'https://mcp.example.test/mcp';
  const issuer = 'https://auth.example.test';
  const redirectUrl = 'https://app.example.test/mcp-oauth.html';
  const scope = 'echo';
  let callbackMode = 'wrong-state';
  let acceptToken = 'first-access';
  const exchanges = [];
  const json = (body) => Response.json(body);
  const service = createMcpService({
    store: memoryStore(),
    oauth: {
      redirectUrl,
      async authorize(url, state) {
        assert.equal(url.origin, issuer);
        assert.equal(url.searchParams.get('resource'), resource);
        assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
        assert.equal(url.searchParams.get('redirect_uri'), redirectUrl);
        return new URLSearchParams({
          code: 'oauth-code',
          state: callbackMode === 'wrong-state' ? 'incorrect' : state,
          iss: callbackMode === 'wrong-issuer' ? 'https://other.example.test' : issuer,
        });
      },
    },
    async fetchImpl(destination, options = {}) {
      const url = new URL(destination);
      const headers = new Headers(options.headers);
      if (url.pathname === '/.well-known/oauth-protected-resource/mcp') {
        return json({ resource, authorization_servers: [issuer], scopes_supported: [scope] });
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return json({
          issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
          response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
          authorization_response_iss_parameter_supported: true,
        });
      }
      if (url.href === issuer + '/token') {
        const fields = new URLSearchParams(options.body);
        const grant = fields.get('grant_type');
        exchanges.push(grant);
        assert.equal(fields.get('resource'), resource);
        if (grant === 'authorization_code') {
          assert.equal(fields.get('code'), 'oauth-code');
          assert.ok(fields.get('code_verifier'));
        } else assert.equal(fields.get('refresh_token'), 'refresh-token');
        return json({ token_type: 'Bearer', access_token: acceptToken, refresh_token: 'refresh-token', expires_in: 3600 });
      }
      if (url.href === resource) {
        if (options.method === 'GET') return new Response(null, { status: 405 });
        if (headers.get('authorization') !== `Bearer ${acceptToken}`) {
          return new Response(null, { status: 401, headers: {
            'WWW-Authenticate': `Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp", scope="${scope}"`,
          } });
        }
        const message = JSON.parse(options.body);
        if (message.method === 'server/discover') {
          return json(rpc(message, { result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'OAuth fixture', version: '1.0.0' } } } }));
        }
        if (message.method === 'tools/list') return json(rpc(message, { result: { resultType: 'complete', ttlMs: 0, cacheScope: 'private', tools: [echo] } }));
      }
      throw new Error(`Unexpected fixture request to ${url.pathname} (${options.method})`);
    },
  });
  t.after(service.closeAll);

  const config = makeRemote(resource, { auth: 'oauth', clientId: 'registered-client' });
  const requiresSignIn = await service.run('test', payload({ config }));
  assert.equal(requiresSignIn.code, 'auth');
  assert.match(requiresSignIn.error, /Sign in/);
  for (const mode of ['wrong-state', 'wrong-issuer']) {
    callbackMode = mode;
    const rejected = await service.run('save', payload({ config, authorize: true }));
    assert.ok(rejected.error);
    assert.deepEqual(exchanges, []);
    assert.deepEqual((await service.run('list')).servers, []);
  }

  callbackMode = 'valid';
  const saved = await service.run('save', payload({ config, authorize: true }));
  assert.equal(saved.tools?.[0].name, 'echo', saved.error);
  assert.deepEqual(exchanges, ['authorization_code']);
  acceptToken = 'refreshed-access';
  assert.ok((await service.run('test', payload({ config }))).tools);
  assert.deepEqual(exchanges, ['authorization_code', 'refresh_token']);
  const opened = await service.run('open', payload({ id: config.id }));
  assert.equal(opened.tools?.[0].name, 'echo', opened.error);
  assert.deepEqual(exchanges, ['authorization_code', 'refresh_token']);
  assert.ok((await service.run('open', payload({ id: config.id }))).tools);
  assert.deepEqual(exchanges, ['authorization_code', 'refresh_token']);
});
