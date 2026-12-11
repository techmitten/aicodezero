// Run against Vite with node testing/testMcpSettingsUI.mjs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium, expect } from '@playwright/test';

const browser = await chromium.launch();
const noCors = createServer((_req, res) => res.writeHead(204).end());
noCors.listen(0, '127.0.0.1');
await once(noCors, 'listening');
const APP_URL = process.env.MCP_TEST_URL || 'http://127.0.0.1:5175';
const ENDPOINT = 'https://fixture-mcp.test/mcp';
const DEEPWIKI_ENDPOINT = 'https://mcp.deepwiki.com/mcp';
const AUTH = 'https://fixture-auth.test';
const SECRET = 'fixture-key-not-for-the-model';
const ECHO = { name: 'echo_text', description: 'Return the given phrase.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } };
const CORS = {
  'access-control-allow-origin': new URL(APP_URL).origin,
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Mcp-Method, Mcp-Name',
  'access-control-expose-headers': 'WWW-Authenticate, MCP-Session-Id',
};
const call = { id: 'mcp-call', type: 'function', function: { arguments: JSON.stringify({ text: 'hello from MCP' }) } };

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('appblips-web-provider', JSON.stringify({ enabled: false, onboardingComplete: true }));
    localStorage.setItem('appblips-tour-home-v1', 'dismissed');
    localStorage.setItem('appblips-tour-v2', 'dismissed');
    localStorage.setItem('orion-ask-clarifying-questions', 'false');
    localStorage.setItem('orion-legal-agreement', JSON.stringify({ terms: '2099-01-01', privacy: '2099-01-01', agreedAt: new Date().toISOString() }));
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let calls = 0;
  let exchanges = 0;
  let presetRequests = 0;
  let receivedModelToolResult = false;
  await context.route((url) => url.hostname === 'fixture-mcp.test' || url.href === DEEPWIKI_ENDPOINT, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = CORS;
    if (request.method() === 'OPTIONS' || request.method() === 'DELETE') return route.fulfill({ status: 204, headers });
    if (url.pathname.startsWith('/.well-known/')) {
      return route.fulfill({ headers, json: { resource: ENDPOINT + '-oauth', authorization_servers: [AUTH], scopes_supported: ['echo'] } });
    }
    if (url.pathname === '/mcp-oauth' && request.headers().authorization !== 'Bearer browser-access-token') {
      return route.fulfill({ status: 401, headers: { ...headers, 'www-authenticate': 'Bearer resource_metadata="https://fixture-mcp.test/.well-known/oauth-protected-resource/mcp-oauth"' } });
    }
    if (url.href === DEEPWIKI_ENDPOINT) {
      presetRequests++;
      assert.equal(request.headers().authorization, undefined);
    } else if (url.pathname === '/mcp') {
      assert.equal(request.headers().authorization, 'Bearer ' + SECRET);
    }
    if (request.method() === 'GET') return route.fulfill({ status: 405, headers });
    const message = request.postDataJSON();
    if (message.id === undefined) return route.fulfill({ status: 202, headers });
    const reply = { jsonrpc: '2.0', id: message.id };
    if (message.method === 'initialize') {
      reply.result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'MCP fixture', version: '1.0' } };
    } else if (message.method === 'tools/list') {
      reply.result = { tools: [ECHO] };
    } else if (message.method === 'tools/call') {
      calls++;
      reply.result = { content: [{ type: 'text', text: message.params.arguments.text }] };
    } else {
      reply.error = { code: -32601, message: 'Unknown method' };
    }
    return route.fulfill({ headers, json: reply });
  });
  await context.route(AUTH + '/**', (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      return route.fulfill({ headers: CORS, json: {
        issuer: AUTH, authorization_endpoint: AUTH + '/authorize', token_endpoint: AUTH + '/token',
        response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'], authorization_response_iss_parameter_supported: true,
      } });
    }
    if (url.pathname === '/authorize') {
      const target = new URL(url.searchParams.get('redirect_uri'));
      target.searchParams.set('code', 'browser-test-code');
      target.searchParams.set('state', url.searchParams.get('state'));
      target.searchParams.set('iss', AUTH);
      return route.fulfill({ status: 302, headers: { location: target.href } });
    }
    assert.equal(url.pathname, '/token');
    exchanges++;
    return route.fulfill({ headers: CORS, json: { token_type: 'Bearer', access_token: 'browser-access-token' } });
  });

  await page.route('**/api/moderation', (route) => route.fulfill({ json: { allowed: true } }));
  await page.route('**/api/chat', (route) => {
    const { messages, stream, tools } = route.request().postDataJSON();
    assert.ok(!JSON.stringify(messages).includes(SECRET));
    const system = messages[0].content;
    const mcp = tools?.find(({ function: fn }) => fn.description.includes('[Remote Echo]'));
    const oauthTool = tools?.find(({ function: fn }) => fn.description.includes('[OAuth fixture]'));
    if (mcp) {
      assert.ok(oauthTool, 'Both server catalogs should be available');
      assert.notEqual(mcp.function.name, oauthTool.function.name);
    }
    const outcome = messages.find(({ role, tool_call_id }) => role === 'tool' && tool_call_id === call.id);
    let delta = { content: 'Build complete.' };
    if (system.startsWith('You check requests sent to AppBlips')) delta.content = 'ALLOW';
    if (system.startsWith('You invent a short')) delta.content = 'Fixture application';
    if (system.startsWith('You choose the best studio')) delta.content = 'app';
    if (mcp && !outcome) {
      delta = { tool_calls: [{ index: 0, ...call, function: { ...call.function, name: mcp.function.name } }] };
    } else if (outcome && system.startsWith('You are working on a React + Vite web project.')
      && !messages.some(({ tool_call_id }) => tool_call_id === 'codebase-edit')) {
      const changes = [{ action: 'edit', path: 'src/App.jsx', edits: [{ search: '<h1>My App</h1>', replace: '<h1>React result from MCP</h1>' }] }];
      delta = { tool_calls: [{ index: 0, id: 'codebase-edit', type: 'function', function: { name: 'apply_file_changes', arguments: JSON.stringify({ changes }) } }] };
    } else if (outcome && (system.includes('coding assistant') || system.startsWith('You are a helpful assistant for a user working on a React + Vite app'))) {
      delta.content = JSON.parse(outcome.content).success ? 'MCP answered: hello from MCP' : 'MCP call declined.';
    } else if (outcome) {
      receivedModelToolResult = true;
    }
    if (!tools && system.includes('Generate a single self-contained HTML file')) {
      receivedModelToolResult = messages.some(({ content }) => typeof content === 'string' && content.includes('hello from MCP'));
      delta.content = '<!doctype html><html><head><title>Fixture</title></head><body><h1>Built with MCP</h1></body></html>';
    }
    return stream
      ? route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n` })
      : route.fulfill({ json: { choices: [{ message: delta }] } });
  });

  await page.goto(APP_URL);
  const welcome = page.getByRole('button', { name: 'Let’s Go', exact: true });
  await welcome.click();
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  };
  const add = async (name, url) => {
    await page.getByRole('button', { name: 'Add server', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByLabel('Endpoint URL', { exact: true }).fill(url);
  };
  const done = page.getByRole('button', { name: 'Done', exact: true });
  const approval = page.getByRole('dialog', { name: 'Allow MCP tool call?' });
  const server = page.locator('article').filter({ has: page.getByRole('heading', { name: 'Remote Echo', exact: true }) });

  await openSettings();
  const mineTab = page.getByRole('tab', { name: 'My MCP', exact: true });
  const presetsTab = page.getByRole('tab', { name: 'Presets', exact: true });
  const mine = page.getByRole('tabpanel', { name: 'My MCP', exact: true });
  const presets = page.getByRole('tabpanel', { name: 'Presets', exact: true });
  await expect(mineTab).toHaveAttribute('aria-selected', 'true');
  await expect(mine.getByText('No MCP servers added yet.')).toBeVisible();
  await expect(presets).toBeHidden();
  await mineTab.press('ArrowRight');
  await expect(presetsTab).toBeFocused();
  await expect(presets).toBeVisible();
  await expect(mine).toBeHidden();
  await expect(page.getByRole('button', { name: 'Add server', exact: true })).toBeHidden();
  await presets.getByRole('button', { name: 'Set up Notion', exact: true }).click();
  await expect(page.getByLabel('Endpoint URL', { exact: true })).toHaveValue('https://mcp.notion.com/mcp');
  await expect(page.getByRole('combobox', { name: 'Authentication', exact: true })).toHaveValue('oauth');
  await expect(page.getByRole('button', { name: 'Sign in and save', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(presetsTab).toHaveAttribute('aria-selected', 'true');
  await presets.getByRole('button', { name: 'Set up GitHub', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Authentication', exact: true })).toHaveValue('bearer');
  await expect(page.getByLabel('Bearer token', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await presets.getByRole('button', { name: 'Set up DeepWiki', exact: true }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('DeepWiki');
  await expect(page.getByRole('combobox', { name: 'Transport', exact: true })).toHaveValue('http');
  await expect(page.getByLabel('Endpoint URL', { exact: true })).toHaveValue(DEEPWIKI_ENDPOINT);
  assert.equal(presetRequests, 0);
  assert.equal(await page.evaluate(() => localStorage.getItem('appblips-mcp-servers')), null);
  await page.getByRole('button', { name: 'Save and connect', exact: true }).click();
  const deepWiki = mine.locator('article').filter({ has: page.getByRole('heading', { name: 'DeepWiki', exact: true }) });
  await expect(deepWiki).toBeVisible();
  await expect(presets).toBeHidden();
  await presetsTab.click();
  await expect(mine).toBeHidden();
  await expect(presets.getByRole('button', { name: 'DeepWiki already added', exact: true })).toBeDisabled();
  assert.ok(presetRequests > 0);
  await mineTab.click();
  await deepWiki.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('.modal-card').filter({ hasText: 'Remove MCP server?' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await presetsTab.click();
  await expect(presets.getByRole('button', { name: 'Set up DeepWiki', exact: true })).toBeEnabled();
  await mineTab.click();

  await add('No CORS fixture', 'http://127.0.0.1:' + noCors.address().port + '/mcp');
  await page.getByRole('button', { name: 'Test connection', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('CORS');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await add('Remote Echo', ENDPOINT);
  await page.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('bearer');
  await page.getByLabel('Bearer token', { exact: true }).fill(SECRET);
  await page.getByRole('button', { name: 'Test connection', exact: true }).click();
  await page.getByText('Connected to MCP fixture', { exact: true }).waitFor();
  assert.equal(calls, 0);
  await page.getByRole('button', { name: 'Save and connect', exact: true }).click();
  await server.waitFor();
  assert.ok(!(await page.evaluate(() => localStorage.getItem('appblips-mcp-servers'))).includes(SECRET));
  await server.getByRole('button', { name: 'Disable', exact: true }).click();
  await expect(server).toContainText('Disabled');
  await server.getByRole('button', { name: 'Enable', exact: true }).click();
  await expect(server).toContainText('Enabled');

  await add('OAuth fixture', ENDPOINT + '-oauth');
  await page.getByRole('combobox', { name: 'Authentication', exact: true }).selectOption('oauth');
  await page.getByLabel('OAuth client ID (optional)').fill('public-client');
  await page.getByRole('button', { name: 'Sign in and save', exact: true }).click();
  await page.getByRole('heading', { name: 'OAuth fixture', exact: true }).waitFor();
  assert.equal(exchanges, 1);
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await page.getByRole('switch', { name: 'Multi-file projects', exact: true }).click();
  await done.click();

  await page.reload();
  if (await welcome.isVisible()) await welcome.click();
  await openSettings();
  await server.getByRole('button', { name: 'Test connection', exact: true }).click();
  await server.getByText('Connected to MCP fixture', { exact: true }).waitFor();
  await done.click();

  await page.locator('#prompt').fill('Build a simple app using the Remote Echo MCP tool for its heading.');
  await page.getByRole('button', { name: 'App studio', exact: true }).click();
  await page.getByRole('button', { name: 'Build App', exact: true }).click();
  await expect(approval).toContainText('hello from MCP');
  await approval.getByRole('button', { name: 'Allow once', exact: true }).click();
  const preview = page.frameLocator('iframe[data-aicodezero-browser]');
  await preview.getByRole('heading', { name: 'Built with MCP' }).waitFor({ timeout: 60_000 });
  assert.equal(calls, 1);
  assert.equal(receivedModelToolResult, true);
  assert.equal(await preview.locator('body').evaluate(() => typeof window.aicodezeroDesktop), 'undefined');

  const ask = async (prompt) => {
    const mode = page.getByRole('radio', { name: 'Ask', exact: true });
    if (await mode.getAttribute('aria-checked') !== 'true') await mode.click();
    await page.locator('#prompt').fill(prompt);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await ask('Use the Remote Echo MCP tool to answer this question.');
  await approval.getByRole('button', { name: 'Deny', exact: true }).click();
  await page.getByText('MCP call declined.', { exact: true }).waitFor();
  assert.equal(calls, 1);
  await ask('Use the Remote Echo MCP tool to answer another question.');
  await approval.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(approval).toHaveCount(0);
  assert.equal(calls, 1);

  await openSettings();
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await page.getByRole('switch', { name: 'Multi-file projects', exact: true }).click();
  await done.click();
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await page.locator('#prompt').fill('Build a React app using the Remote Echo MCP tool.');
  await page.getByRole('button', { name: 'App studio', exact: true }).click();
  await page.getByRole('button', { name: 'Build App', exact: true }).click();
  await approval.getByRole('button', { name: 'Allow once', exact: true }).click();
  await preview.getByRole('heading', { name: 'React result from MCP' }).waitFor({ timeout: 60_000 });
  assert.equal(calls, 2);
  await ask('Use the Remote Echo MCP tool to answer this React question.');
  await approval.getByRole('button', { name: 'Allow once', exact: true }).click();
  await page.getByText('MCP answered: hello from MCP', { exact: true }).waitFor();
  assert.equal(calls, 3);
  assert.equal(exchanges, 1);

  await openSettings();
  await server.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.locator('.modal-card').filter({ hasText: 'Remove MCP server?' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(server).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log('MCP settings, browser OAuth, CORS, encrypted reload, Build, Ask, and cancellation passed.');
} finally {
  noCors.close();
  await browser.close();
}
