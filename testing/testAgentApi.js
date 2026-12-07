// electron/server/agentApi.js: the Live Agent's server side, running the LLM
// on the user's Settings → AI provider and the Linux computer on self-hosted
// E2B with HMAC sandbox ownership binding and concurrency limits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanOutputPath,
  COMPUTERS_BUSY,
  createMemoryAgentAbuseLimiter,
  handleAgentApi,
  MAX_DOWNLOAD_BYTES,
  NO_PROVIDER,
  NO_SANDBOX,
  OUTPUTS_DIR,
  resetAgentLeases,
  syntaxCheckCommand,
} from '../electron/server/agentApi.js';
import { SandboxUnreachableError, TimeoutError as E2bTimeoutError } from 'e2b';
import { createMemorySandboxLimiter, isE2bTimeoutError, readE2bConfig, signSandboxId, verifySandboxId } from '../electron/server/e2bSandbox.js';
import { truncateAgentHistory } from '../src/lib/agent.js';

const ORIGIN = 'https://web.aicodezero.com';
const BASE_ENV = {
  AICODEZERO_CHAT_ALLOWED_ORIGINS: ORIGIN,
  E2B_API_KEY: 'e2b_test_secret_key',
  E2B_API_URL: 'https://e2b-api.techmitten.com',
  E2B_SANDBOX_DOMAIN: 'sandbox.techmitten.com',
  E2B_TOKEN_SECRET: 'hmac-test-secret',
};
const USER_PROVIDER = { id: 'openai', apiKey: 'sk-user-test', model: 'gpt-4o-mini' };

const fakeE2b = (overrides = {}) => {
  const cfg = readE2bConfig(BASE_ENV);
  const calls = [];
  const files = new Map();
  let seq = 0;
  return {
    config: cfg,
    calls,
    files,
    async create(opts) {
      calls.push({ op: 'create', opts });
      if (overrides.create) return overrides.create(opts);
      seq += 1;
      return { sandboxId: `sb${seq}` };
    },
    async renew(rawId, opts) {
      calls.push({ op: 'renew', rawId, opts });
      if (overrides.renew) return overrides.renew(rawId, opts);
      return {};
    },
    async runCommand(rawId, opts) {
      calls.push({ op: 'runCommand', rawId, opts });
      if (overrides.runCommand) return overrides.runCommand(rawId, opts);
      return { exitCode: 0, stdout: `ran in ${rawId}: ${opts.command}`, stderr: '' };
    },
    async readFile(rawId, path) {
      calls.push({ op: 'readFile', rawId, path });
      if (overrides.readFile) return overrides.readFile(rawId, path);
      if (files.has(path)) return files.get(path);
      return 'hello world';
    },
    async writeFile(rawId, path, content) {
      calls.push({ op: 'writeFile', rawId, path, content });
      if (overrides.writeFile) return overrides.writeFile(rawId, path, content);
      files.set(path, content);
    },
    async kill(rawId) {
      calls.push({ op: 'kill', rawId });
      if (overrides.kill) return overrides.kill(rawId);
    },
    previewUrl(rawId, port, path = '/') {
      return cfg.domain ? `https://${port}-${rawId}.${cfg.domain}${path}` : '';
    },
  };
};

const fakeFetch = (chatHandler) => async (url, init = {}) => {
  const body = init.body ? JSON.parse(init.body) : null;
  if (chatHandler) return chatHandler(url, body, init);
  return Response.json({
    choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  });
};

const setup = ({ env = BASE_ENV, userProvider = USER_PROVIDER, e2b = fakeE2b(), fetchImpl = fakeFetch(), allowAgent = null, sandboxLimiter = null, visitor = 'visitor-a', verifyAgentPass = null, authenticate = null } = {}) => {
  resetAgentLeases();
  const send = (path, init = {}, overrides = {}) => {
    const activeVisitor = overrides.visitor ?? visitor;
    const authImpl = overrides.authenticate !== undefined
      ? overrides.authenticate
      : (authenticate || (async () => ({ userId: activeVisitor })));
    return handleAgentApi(
      new Request(`${ORIGIN}${path}`, {
        method: init.method || 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json', ...init.headers },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
      overrides.env ?? env,
      {
        userProvider: overrides.userProvider !== undefined ? overrides.userProvider : userProvider,
        e2b: overrides.e2b ?? e2b,
        fetchImpl: overrides.fetchImpl ?? fetchImpl,
        allowAgent: overrides.allowAgent !== undefined ? overrides.allowAgent : allowAgent,
        sandboxLimiter: overrides.sandboxLimiter !== undefined ? overrides.sandboxLimiter : sandboxLimiter,
        visitor: activeVisitor,
        verifyAgentPass: overrides.verifyAgentPass !== undefined ? overrides.verifyAgentPass : verifyAgentPass,
        authenticate: authImpl,
      },
    );
  };
  return { send, e2b };
};

test('GET /api/agent reports provider and E2B readiness', async () => {
  const { send } = setup();
  const ok = await send('/api/agent', { method: 'GET' });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ready, true);
  assert.equal(body.hasProvider, true);
  assert.equal(body.hasSandbox, true);
  assert.equal(body.providerLabel, 'OpenAI');

  const noProv = await send('/api/agent', { method: 'GET' }, { userProvider: null });
  const noProvBody = await noProv.json();
  assert.equal(noProvBody.ready, false);
  assert.equal(noProvBody.hasProvider, false);

  const noSbx = await send('/api/agent', { method: 'GET' }, { env: { AICODEZERO_CHAT_ALLOWED_ORIGINS: ORIGIN } });
  const noSbxBody = await noSbx.json();
  assert.equal(noSbxBody.ready, false);
  assert.equal(noSbxBody.hasSandbox, false);

  const signedOut = await send('/api/agent', { method: 'GET' }, { authenticate: async () => null });
  const signedOutBody = await signedOut.json();
  assert.equal(signedOutBody.ready, false);
  assert.equal(signedOutBody.signedIn, false);
  assert.equal(signedOutBody.authConfigured, true);

  const unconfigured = await send('/api/agent', { method: 'GET' }, { authenticate: async () => ({ unconfigured: true }) });
  const unconfiguredBody = await unconfigured.json();
  assert.equal(unconfiguredBody.ready, false);
  assert.equal(unconfiguredBody.signedIn, false);
  assert.equal(unconfiguredBody.authConfigured, false);
});

test('POST /api/agent/chat and /api/agent/computer require Clerk authentication', async () => {
  const { send } = setup({ authenticate: async () => null });

  const chatRes = await send('/api/agent/chat', { body: { messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(chatRes.status, 401);
  const chatBody = await chatRes.json();
  assert.equal(chatBody.signIn, true);

  const compRes = await send('/api/agent/computer', { body: { action: 'run', command: 'echo hi' } });
  assert.equal(compRes.status, 401);
  const compBody = await compRes.json();
  assert.equal(compBody.signIn, true);

  const uncfgRes = await send(
    '/api/agent/chat',
    { body: { messages: [{ role: 'user', content: 'hi' }] } },
    { authenticate: async () => ({ unconfigured: true }) },
  );
  assert.equal(uncfgRes.status, 503);
});

test('POST /api/agent/chat uses Settings > AI provider and rejects missing/invalid keys', async () => {
  let seenAuth = '';
  let seenModel = '';
  const { send } = setup({
    fetchImpl: fakeFetch((_url, body, init) => {
      seenAuth = init.headers.authorization;
      seenModel = body.model;
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'Hi!' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
      });
    }),
  });
  const res = await send('/api/agent/chat', { body: { messages: [{ role: 'user', content: 'hi' }] } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.message.content, 'Hi!');
  assert.equal(seenAuth, 'Bearer sk-user-test');
  assert.equal(seenModel, 'gpt-4o-mini');

  const missing = await send('/api/agent/chat', { body: { messages: [{ role: 'user', content: 'hi' }] } }, { userProvider: null });
  assert.equal(missing.status, 400);
  const missingBody = await missing.json();
  assert.equal(missingBody.error, NO_PROVIDER);
  assert.equal(missingBody.needsProvider, true);

  const rejected = await send('/api/agent/chat', { body: { messages: [{ role: 'user', content: 'hi' }] } }, {
    fetchImpl: fakeFetch(() => new Response('invalid key', { status: 401 })),
  });
  assert.equal(rejected.status, 400);
  const rejectedBody = await rejected.json();
  assert.equal(rejectedBody.needsProvider, true);
});

test('HMAC sandbox ownership blocks cross-user IDOR on run, read, list, and end', async () => {
  const { send } = setup({ visitor: 'alice' });
  const created = await send('/api/agent/computer', { body: { action: 'run', command: 'echo hi' } });
  assert.equal(created.status, 200);
  const { sandboxId } = await created.json();
  assert.ok(sandboxId.includes('.'));

  // Alice can reuse her own sandbox.
  const aliceRun = await send('/api/agent/computer', { body: { action: 'run', sandboxId, command: 'pwd' } });
  assert.equal(aliceRun.status, 200);

  // Bob cannot use, list, or kill Alice's sandbox.
  for (const body of [
    { action: 'run', sandboxId, command: 'id' },
    { action: 'read', sandboxId, path: '/etc/passwd' },
    { action: 'list', sandboxId },
    { action: 'end', sandboxId },
  ]) {
    const bobRes = await send('/api/agent/computer', { body }, { visitor: 'bob' });
    assert.equal(bobRes.status, 403);
  }

  // Forged unsigned sandbox ID is rejected.
  const forged = await send('/api/agent/computer', { body: { action: 'run', sandboxId: 'sb1', command: 'id' } });
  assert.equal(forged.status, 403);
});

test('signSandboxId and verifySandboxId bind IDs to owner', async () => {
  const signed = await signSandboxId('sb-123', 'user-1', 'secret');
  assert.equal(await verifySandboxId(signed, 'user-1', 'secret'), 'sb-123');
  assert.equal(await verifySandboxId(signed, 'user-2', 'secret'), null);
  assert.equal(await verifySandboxId(signed, 'user-1', 'wrong-secret'), null);
});

test('sandbox concurrency limiter enforces per-visitor and global caps and releases on end', async () => {
  const limiter = createMemorySandboxLimiter({ maxPerVisitor: 1, maxGlobal: 2 });
  const { send } = setup({ sandboxLimiter: limiter });

  const first = await send('/api/agent/computer', { body: { action: 'run', command: 'echo 1' } }, { visitor: 'v1' });
  assert.equal(first.status, 200);
  const { sandboxId: sb1 } = await first.json();

  // Same visitor cannot spawn a second concurrent sandbox.
  const dup = await send('/api/agent/computer', { body: { action: 'run', command: 'echo 2' } }, { visitor: 'v1' });
  assert.equal(dup.status, 503);
  assert.equal((await dup.json()).error, COMPUTERS_BUSY);

  // Second visitor gets the 2nd global slot.
  const second = await send('/api/agent/computer', { body: { action: 'run', command: 'echo 3' } }, { visitor: 'v2' });
  assert.equal(second.status, 200);

  // Third visitor hits global cap.
  const third = await send('/api/agent/computer', { body: { action: 'run', command: 'echo 4' } }, { visitor: 'v3' });
  assert.equal(third.status, 503);

  // Ending v1's sandbox frees the slot.
  const ended = await send('/api/agent/computer', { body: { action: 'end', sandboxId: sb1 } }, { visitor: 'v1' });
  assert.equal(ended.status, 200);

  const retry = await send('/api/agent/computer', { body: { action: 'run', command: 'echo 5' } }, { visitor: 'v3' });
  assert.equal(retry.status, 200);
});

test('write, edit, read, preview, and unconfigured E2B errors work as expected', async () => {
  const { send } = setup();
  const w = await send('/api/agent/computer', { body: { action: 'write', path: '/home/user/a.js', content: 'const x = 1;\n' } });
  assert.equal(w.status, 200);
  const { sandboxId } = await w.json();

  const e = await send('/api/agent/computer', { body: { action: 'edit', sandboxId, path: '/home/user/a.js', old_text: 'const x = 1;', new_text: 'const x = 2;' } });
  assert.equal(e.status, 200);
  assert.equal((await e.json()).edited, true);

  const r = await send('/api/agent/computer', { body: { action: 'read', sandboxId, path: '/home/user/a.js' } });
  assert.equal((await r.json()).content, 'const x = 2;\n');

  const p = await send('/api/agent/computer', { body: { action: 'preview', sandboxId, port: 5173, path: '/app' } });
  assert.equal((await p.json()).previewUrl, 'https://5173-sb1.sandbox.techmitten.com/app');

  const unconfigured = await send('/api/agent/computer', { body: { action: 'run', command: 'echo hi' } }, {
    env: { AICODEZERO_CHAT_ALLOWED_ORIGINS: ORIGIN },
    e2b: { config: { configured: false } },
  });
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).error, NO_SANDBOX);
});

test('foreign origins, moderation pass, abuse cooldown, and cleanOutputPath work', async () => {
  const limiter = createMemoryAgentAbuseLimiter({ perHour: 10, minIntervalMs: 10_000, now: () => 1_000_000 });
  const { send } = setup({ allowAgent: limiter });

  const foreign = await send('/api/agent/chat', {
    headers: { origin: 'https://evil.example' },
    body: { messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(foreign.status, 403);

  const first = await send('/api/agent/chat', { body: { messages: [{ role: 'user', content: 'first' }] } });
  assert.equal(first.status, 200);
  // Starting the chat's computer right after the user's message must not hit
  // the chat message cooldown.
  const firstTool = await send('/api/agent/computer', { body: { action: 'run', command: 'echo ok' } });
  assert.equal(firstTool.status, 200);
  // Direct /computer spam (a second brand-new sandbox within the cooldown) is
  // still rate-limited in its own bucket.
  const secondSandbox = await send('/api/agent/computer', { body: { action: 'run', command: 'echo spam' } });
  assert.equal(secondSandbox.status, 429);
  assert.match((await secondSandbox.json()).error, /starting a new computer/);

  const second = await send('/api/agent/chat', { body: { messages: [{ role: 'user', content: 'second' }] } });
  assert.equal(second.status, 429);
  assert.match((await second.json()).error, /sending another message/);

  // Reversing the order (creating a sandbox first, e.g. for an attachment
  // upload, then sending the user's chat message) must also succeed.
  const uploadFirst = setup({
    allowAgent: createMemoryAgentAbuseLimiter({ perHour: 10, minIntervalMs: 10_000, now: () => 2_000_000 }),
  });
  assert.equal((await uploadFirst.send('/api/agent/computer', {
    body: { action: 'write', path: '/home/user/uploads/note.txt', content: 'hi', check: false },
  })).status, 200);
  assert.equal((await uploadFirst.send('/api/agent/chat', {
    body: { messages: [{ role: 'user', content: 'read the uploaded file' }] },
  })).status, 200);

  assert.equal(cleanOutputPath('report.md'), 'report.md');
  assert.equal(cleanOutputPath('../secret'), '');
  assert.equal(cleanOutputPath('/etc/passwd'), '');
  assert.ok(syntaxCheckCommand('/home/user/test.py').includes('python3'));
  assert.equal(OUTPUTS_DIR, '/home/user/outputs');
  assert.equal(MAX_DOWNLOAD_BYTES, 1_000_000);
  assert.equal(truncateAgentHistory([], [], 0).items.length, 0);
  assert.equal(isE2bTimeoutError(new E2bTimeoutError('command timed out')), true);
  assert.equal(isE2bTimeoutError(new SandboxUnreachableError('error code: 502: The sandbox could not be reached')), false);
});
