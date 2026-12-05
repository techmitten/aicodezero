// Durable server-side Agent runner (electron/server/agentRunner.js):
// tests multi-turn alarm execution, client disconnect/reconnect across turns,
// stop handling, secret clearing, output snapshotting after sandbox expiry,
// auto-lint, TTL cleanup, and app-host forwarding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { handlePollinationsApi } from '../electron/server/pollinationsApi.js';
import { createMemoryAgentAbuseLimiter } from '../electron/server/agentApi.js';
import { signModerationPass } from '../electron/server/moderationPass.js';
import { toFetchRequest } from '../electron/server/nodeHttp.js';
import { truncateAgentHistory } from '../src/lib/agent.js';
import { generateRunKeyPair, unsealJsonWithPrivateKey } from '../src/lib/agentCrypto.js';
import {
  CLIENT_DISCONNECT_TIMEOUT_MS, RUN_TOKEN_HEADER, createAgentRunStore, createAppAgentRunner,
} from '../electron/server/agentRunner.js';

const ORIGIN = 'https://web.aicodezero.com';
const ENV = { AICODEZERO_ALLOWED_ORIGINS: ORIGIN };

const memoryTokens = (id = 'octo', key = 'sk_user') => {
  const state = { id, key };
  return {
    describe: () => ({ id: state.id, hasKey: Boolean(state.key) }),
    keyFor: (wanted) => (wanted && wanted === state.id ? state.key : ''),
    save: async (newId, newKey) => { state.id = newId; state.key = newKey; },
    clear: async () => { state.id = ''; state.key = ''; },
  };
};

const sse = (result) => new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`, {
  headers: { 'content-type': 'text/event-stream' },
});
const toolText = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });

const createDurableHarness = ({ fetchImpl, clockStart = Date.UTC(2026, 11, 5, 9, 0, 0) } = {}) => {
  let nowMs = clockStart;
  const objects = new Map();

  const getObj = (runId) => {
    let obj = objects.get(runId);
    if (!obj) {
      const data = new Map();
      let scheduledAlarm = null;
      const storage = {
        data,
        async get(k) {
          const val = data.get(k);
          return val === undefined ? undefined : structuredClone(val);
        },
        async put(k, v) { data.set(k, structuredClone(v)); },
        async delete(k) { data.delete(k); },
        async deleteAll() { data.clear(); },
      };
      const store = createAgentRunStore(storage, {
        fetchImpl,
        now: () => nowMs,
        setAlarm: async (ts) => { scheduledAlarm = ts; },
        deleteAlarm: async () => { scheduledAlarm = null; },
      });
      obj = {
        store,
        storage,
        get alarmAt() { return scheduledAlarm; },
        async fireAlarm() {
          if (scheduledAlarm === null) return false;
          if (scheduledAlarm > nowMs) nowMs = scheduledAlarm;
          scheduledAlarm = null;
          await store.alarm();
          return true;
        },
      };
      objects.set(runId, obj);
    }
    return obj;
  };

  const runner = {
    async start({ key, messages, sandboxId, publicKey, background }) {
      const runId = crypto.randomUUID();
      return getObj(runId).store.start({ runId, key, messages, sandboxId, publicKey, background });
    },
    getStatus(runId, token, opts) { return getObj(runId).store.getStatus(token, opts); },
    stop(runId, token, opts) { return getObj(runId).store.stop(token, opts); },
    downloadFile(runId, token, path, liveKey) { return getObj(runId).store.downloadFile(token, path, liveKey); },
    remove(runId, token) { return getObj(runId).store.remove(token); },
  };

  return {
    runner,
    objects,
    getObj,
    advanceMs: (ms) => { nowMs += ms; },
  };
};

test('Agent run continues via alarms after client disconnects and snapshots outputs before sandbox expires', async () => {
  let chatTurn = 0;
  let sandboxAlive = true;
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/v1/chat/completions')) {
      chatTurn += 1;
      if (chatTurn === 1) {
        return Response.json({
          choices: [{
            message: {
              role: 'assistant',
              content: 'Running script now.',
              tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo hello > /home/user/outputs/result.txt' }) } }],
            },
            finish_reason: 'tool_calls',
          }],
        });
      }
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'Saved result.txt.' }, finish_reason: 'stop' }],
      });
    }
    if (url.endsWith('/alpha/e2b/sandboxes')) {
      return Response.json({ sandboxID: 'sb-cloud-1' }, { status: 201 });
    }
    if (url.endsWith('/mcp/machines')) {
      if (!sandboxAlive) return new Response('not found', { status: 404 });
      const { name, arguments: args } = body.params;
      if (name === 'run_command') {
        if (args.command.includes('find . -type f')) {
          return sse(toolText({ exitCode: 0, stdout: 'result.txt\t6\t1700000000\n', stderr: '' }));
        }
        if (args.command.includes('stat -c %s')) {
          return sse(toolText({ exitCode: 0, stdout: '6\n', stderr: '' }));
        }
        if (args.command.includes('base64 -w0')) {
          return sse(toolText({ exitCode: 0, stdout: Buffer.from('hello\n').toString('base64'), stderr: '' }));
        }
        return sse(toolText({ exitCode: 0, stdout: 'ok', stderr: '' }));
      }
      return sse(toolText({ ok: true }));
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const harness = createDurableHarness({ fetchImpl });
  const tokens = memoryTokens();
  const callApi = (path, init = {}) => handlePollinationsApi(new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { origin: ORIGIN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  }), ENV, tokens, { fetch: fetchImpl, runner: harness.runner });

  // 1. Client starts the run and immediately powers off (no further client requests).
  const startRes = await callApi('/api/pollinations/agent/runs', {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Write result.txt' }] }),
  });
  assert.equal(startRes.status, 202);
  const { runId, runToken, status } = await startRes.json();
  assert.equal(status, 'running');
  assert.ok(runId && runToken);

  const obj = harness.getObj(runId);
  assert.ok(obj.storage.data.has('secret'), 'key is held only while running');

  // 2. Durable Object alarms advance both turns offline without the client connected.
  assert.equal(await obj.fireAlarm(), true, 'turn 1 executes chat + run_command');
  assert.equal(await obj.fireAlarm(), true, 'turn 2 executes final assistant response');
  assert.equal(obj.storage.data.has('secret'), false, 'Pollinations key is cleared immediately when finished');

  // 3. Sandbox expires hours later before the user powers their computer back on.
  sandboxAlive = false;

  // 4. User boots back up and reconnects with runId + runToken.
  const statusRes = await callApi(`/api/pollinations/agent/runs/${runId}`, {
    headers: { [RUN_TOKEN_HEADER]: runToken },
  });
  assert.equal(statusRes.status, 200);
  const runData = await statusRes.json();
  assert.equal(runData.status, 'done');
  assert.equal(runData.sandboxId, 'sb-cloud-1');
  assert.equal(runData.messages.at(-1).content, 'Saved result.txt.');
  assert.deepEqual(runData.files.map((f) => ({ path: f.path, cached: f.cached })), [{ path: 'result.txt', cached: true }]);
  assert.equal(JSON.stringify(runData).includes('sk_user'), false, 'status response never leaks Pollinations key');

  // 5. Incremental polling with since=seq returns only later events.
  const firstSeq = runData.events[0].seq;
  const deltaRes = await callApi(`/api/pollinations/agent/runs/${runId}?since=${firstSeq}`, {
    headers: { [RUN_TOKEN_HEADER]: runToken },
  });
  const delta = await deltaRes.json();
  assert.ok(delta.events.every((e) => e.seq > firstSeq));

  // 6. Snapshotted output file still downloads even though the sandbox expired.
  const dlRes = await callApi(`/api/pollinations/agent/runs/${runId}/download`, {
    method: 'POST',
    headers: { [RUN_TOKEN_HEADER]: runToken },
    body: JSON.stringify({ path: 'result.txt' }),
  });
  assert.equal(dlRes.status, 200);
  const dl = await dlRes.json();
  assert.equal(dl.name, 'result.txt');
  assert.equal(Buffer.from(dl.base64, 'base64').toString('utf8'), 'hello\n');

  // 7. Seven-day cleanup alarm purges all stored run data.
  assert.ok(obj.alarmAt > 0);
  await obj.fireAlarm();
  assert.equal(obj.storage.data.size, 0);
});

test('Agent run authorization, stop, auto-lint, and signed-out checks', async () => {
  let chatCount = 0;
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/v1/chat/completions')) {
      chatCount += 1;
      if (chatCount === 1) {
        return Response.json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'w1', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: '/home/user/app.js', content: 'const x =' }) } }],
            },
            finish_reason: 'tool_calls',
          }],
        });
      }
      if (chatCount === 2) {
        return Response.json({ choices: [{ message: { role: 'assistant', content: 'Almost done.' }, finish_reason: 'stop' }] });
      }
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'Fixed syntax.' }, finish_reason: 'stop' }] });
    }
    if (url.endsWith('/alpha/e2b/sandboxes')) return Response.json({ sandboxID: 'sb-lint' }, { status: 201 });
    if (url.endsWith('/mcp/machines')) {
      const { name, arguments: args } = body.params;
      if (name === 'run_command' && args.command.includes('node --check')) {
        return sse(toolText({ exitCode: 1, stdout: '', stderr: 'SyntaxError: Unexpected end of input' }));
      }
      if (name === 'run_command' && args.command.includes('find . -type f')) {
        return sse(toolText({ exitCode: 0, stdout: '', stderr: '' }));
      }
      return sse(toolText({ exitCode: 0, stdout: '', stderr: '' }));
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const harness = createDurableHarness({ fetchImpl });

  // Signed-out request is refused.
  const signedOut = await handlePollinationsApi(new Request(`${ORIGIN}/api/pollinations/agent/runs`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  }), ENV, memoryTokens('', ''), { fetch: fetchImpl, runner: harness.runner });
  assert.equal(signedOut.status, 401);

  const tokens = memoryTokens();
  const callApi = (path, init = {}) => handlePollinationsApi(new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { origin: ORIGIN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  }), ENV, tokens, { fetch: fetchImpl, runner: harness.runner });

  const { runId, runToken } = await (await callApi('/api/pollinations/agent/runs', {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content: 'write app.js' }] }),
  })).json();

  // Wrong / missing token rejected.
  assert.equal((await callApi(`/api/pollinations/agent/runs/${runId}`)).status, 401);
  assert.equal((await callApi(`/api/pollinations/agent/runs/${runId}`, { headers: { [RUN_TOKEN_HEADER]: 'bad' } })).status, 403);

  const obj = harness.getObj(runId);
  await obj.fireAlarm(); // turn 1: write_file /home/user/app.js
  await obj.fireAlarm(); // turn 2: assistant replies -> triggers auto-lint -> fails -> queues turn 3

  const mid = await (await callApi(`/api/pollinations/agent/runs/${runId}`, { headers: { [RUN_TOKEN_HEADER]: runToken } })).json();
  assert.equal(mid.status, 'running');
  assert.match(mid.messages.at(-1).content, /\[Auto-lint\] Linting `\/home\/user\/app\.js` found issues/);

  // User clicks Stop before turn 3 fires.
  const stopRes = await callApi(`/api/pollinations/agent/runs/${runId}/stop`, {
    method: 'POST',
    headers: { [RUN_TOKEN_HEADER]: runToken },
    body: '{}',
  });
  assert.equal((await stopRes.json()).status, 'stopped');
  assert.equal(obj.storage.data.has('secret'), false, 'secret cleared on stop');
  await obj.fireAlarm(); // stopped run does not execute turn 3
  assert.equal(chatCount, 2);
});

test('createAppAgentRunner forwards Pollinations key on start and runToken on follow-up calls', async () => {
  const seen = [];
  const runner = createAppAgentRunner({
    base: 'https://web.aicodezero.com',
    fetchImpl: async (url, init = {}) => {
      seen.push({ url, method: init.method, headers: init.headers, body: init.body });
      if (url.endsWith('/runs')) return Response.json({ runId: 'r1', runToken: 'tok1', status: 'running' }, { status: 202 });
      if (url.includes('/download')) return Response.json({ name: 'a.txt', size: 2, base64: 'aGk=' });
      if (url.endsWith('/stop')) return Response.json({ runId: 'r1', status: 'stopped' });
      return Response.json({ runId: 'r1', status: 'done', messages: [], events: [], files: [], nextSeq: 1 });
    },
  });

  const started = await runner.start({ key: 'sk_app', username: 'alice', messages: [{ role: 'user', content: 'hi' }], sandboxId: 'sb9' });
  assert.equal(started.ok, true);
  assert.equal(seen[0].url, 'https://web.aicodezero.com/api/pollinations/agent/runs');
  assert.deepEqual(
    JSON.parse(Buffer.from(seen[0].headers['x-aicodezero-key'], 'base64').toString('utf8')),
    { id: 'alice', key: 'sk_app' },
  );

  await runner.getStatus('r1', 'tok1', { since: 4 });
  assert.equal(seen[1].url, 'https://web.aicodezero.com/api/pollinations/agent/runs/r1?since=4');
  assert.equal(seen[1].headers[RUN_TOKEN_HEADER], 'tok1');

  const dl = await runner.downloadFile('r1', 'tok1', 'a.txt');
  assert.equal(dl.data.name, 'a.txt');

  await runner.stop('r1', 'tok1');
  assert.equal(seen[3].url, 'https://web.aicodezero.com/api/pollinations/agent/runs/r1/stop');
});

test('toFetchRequest preserves x-aicodezero-run-token for Node/Vite dev and server.js', async () => {
  const req = Readable.from([]);
  req.method = 'GET';
  req.url = '/runs/run-123';
  req.originalUrl = '/api/pollinations/agent/runs/run-123';
  req.headers = {
    host: '127.0.0.1:5175',
    [RUN_TOKEN_HEADER]: 'secret-run-token',
  };
  const fetchReq = await toFetchRequest(req);
  assert.equal(fetchReq.headers.get(RUN_TOKEN_HEADER), 'secret-run-token');
  assert.equal(new URL(fetchReq.url).pathname, '/api/pollinations/agent/runs/run-123');
});

test('truncateAgentHistory rewinds items and API messages cleanly, skipping [Auto-lint] user turns', () => {
  const items = [
    { kind: 'user', text: 'first prompt' },
    { kind: 'tool', id: 't1', name: 'write_file', status: 'done' },
    { kind: 'tool', id: 'auto-lint-1', name: 'lint', status: 'done' },
    { kind: 'assistant', text: 'first reply' },
    { kind: 'user', text: 'second prompt' },
    { kind: 'assistant', text: 'second reply' },
    { kind: 'user', text: 'failed third prompt' },
    { kind: 'error', text: 'Something went wrong.' },
  ];
  const messages = [
    { role: 'user', content: 'first prompt' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1' }] },
    { role: 'tool', tool_call_id: 't1', content: 'ok' },
    { role: 'user', content: '[Auto-lint] Linting app.js found issues' },
    { role: 'assistant', content: 'first reply' },
    { role: 'user', content: 'second prompt' },
    { role: 'assistant', content: 'second reply' },
    // Note: third prompt already rolled back from API messages on error.
  ];

  const atSecond = truncateAgentHistory(items, messages, 4);
  assert.deepEqual(atSecond.items.map((x) => x.kind), ['user', 'tool', 'tool', 'assistant']);
  assert.equal(atSecond.cutMsgIndex, 5);
  assert.deepEqual(atSecond.messages.map((m) => m.content), [
    'first prompt', '', 'ok', '[Auto-lint] Linting app.js found issues', 'first reply',
  ]);

  const atFirst = truncateAgentHistory(items, messages, 0);
  assert.deepEqual(atFirst.items, []);
  assert.deepEqual(atFirst.messages, []);
  assert.equal(atFirst.cutMsgIndex, 0);

  const atFailedLast = truncateAgentHistory(items, messages, 6);
  assert.equal(atFailedLast.items.length, 6);
  assert.equal(atFailedLast.messages.length, messages.length);
});

test('Agent run with publicKey encrypts stored chat, filenames, and outputs at rest and deletes on pickup', async () => {
  let turn = 0;
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/v1/chat/completions')) {
      turn += 1;
      if (turn === 1) {
        return Response.json({
          choices: [{
            message: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 't1', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo confidential-data > /home/user/outputs/secret-report.csv' }) } }],
            },
            finish_reason: 'tool_calls',
          }],
        });
      }
      return Response.json({
        choices: [{ message: { role: 'assistant', content: 'Confidential analysis complete.' }, finish_reason: 'stop' }],
      });
    }
    if (url.endsWith('/alpha/e2b/sandboxes')) return Response.json({ sandboxID: 'sb-enc' }, { status: 201 });
    if (url.endsWith('/mcp/machines')) {
      const cmd = body.params?.arguments?.command || '';
      if (cmd.includes('find . -type f')) {
        return sse(toolText({ exitCode: 0, stdout: 'secret-report.csv\t18\t1700000000\n', stderr: '' }));
      }
      if (cmd.includes('stat -c %s')) return sse(toolText({ exitCode: 0, stdout: '18\n', stderr: '' }));
      if (cmd.includes('base64 -w0')) {
        return sse(toolText({ exitCode: 0, stdout: Buffer.from('confidential-data\n').toString('base64'), stderr: '' }));
      }
      return sse(toolText({ exitCode: 0, stdout: 'ok', stderr: '' }));
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const harness = createDurableHarness({ fetchImpl });
  const tokens = memoryTokens();
  const callApi = (path, init = {}) => handlePollinationsApi(new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { origin: ORIGIN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  }), ENV, tokens, { fetch: fetchImpl, runner: harness.runner });

  const badKey = await callApi('/api/pollinations/agent/runs', {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], publicKey: 'not-a-key' }),
  });
  assert.equal(badKey.status, 400);

  const { publicKey, privateKey } = await generateRunKeyPair();
  const otherPair = await generateRunKeyPair();

  const startRes = await callApi('/api/pollinations/agent/runs', {
    method: 'POST',
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'SECRET_USER_PROMPT_XYZ' }],
      publicKey,
    }),
  });
  assert.equal(startRes.status, 202);
  const { runId, runToken } = await startRes.json();
  const obj = harness.getObj(runId);

  // Cannot delete while run is active.
  const delRunning = await callApi(`/api/pollinations/agent/runs/${runId}`, {
    method: 'DELETE',
    headers: { [RUN_TOKEN_HEADER]: runToken },
  });
  assert.equal(delRunning.status, 409);

  await obj.fireAlarm();
  await obj.fireAlarm();

  // Plaintext keys are wiped; storage holds no prompt, reply, filename, or key.
  for (const k of ['secret', 'messages', 'events', 'files', 'dirtyPaths']) {
    assert.equal(obj.storage.data.has(k), false, `${k} must be deleted after sealing`);
  }
  const rawKeysAndValues = JSON.stringify([...obj.storage.data.entries()]);
  for (const sensitive of ['SECRET_USER_PROMPT_XYZ', 'Confidential analysis complete.', 'secret-report.csv', 'confidential-data', 'sk_user']) {
    assert.equal(rawKeysAndValues.includes(sensitive), false, `storage must not expose ${sensitive}`);
  }

  // Client unseals GET /runs/:id using privateKey; wrong key fails.
  const statusRes = await (await callApi(`/api/pollinations/agent/runs/${runId}`, {
    headers: { [RUN_TOKEN_HEADER]: runToken },
  })).json();
  assert.equal(statusRes.encrypted, true);
  assert.equal(statusRes.messages, undefined);
  await assert.rejects(() => unsealJsonWithPrivateKey(statusRes.sealed, otherPair.privateKey));

  const plain = await unsealJsonWithPrivateKey(statusRes.sealed, privateKey);
  assert.equal(plain.messages.at(-1).content, 'Confidential analysis complete.');
  assert.deepEqual(plain.files.map((f) => f.path), ['secret-report.csv']);

  // Client unseals snapshotted output file.
  const dlRes = await (await callApi(`/api/pollinations/agent/runs/${runId}/download`, {
    method: 'POST',
    headers: { [RUN_TOKEN_HEADER]: runToken },
    body: JSON.stringify({ path: 'secret-report.csv' }),
  })).json();
  assert.equal(dlRes.encrypted, true);
  const dlPlain = await unsealJsonWithPrivateKey(dlRes.envelope, privateKey);
  assert.equal(dlPlain.name, 'secret-report.csv');
  assert.equal(Buffer.from(dlPlain.base64, 'base64').toString('utf8'), 'confidential-data\n');

  // Client deletes run immediately on pickup.
  const delDone = await callApi(`/api/pollinations/agent/runs/${runId}`, {
    method: 'DELETE',
    headers: { [RUN_TOKEN_HEADER]: runToken },
  });
  assert.equal(delDone.status, 200);
  assert.equal(obj.storage.data.size, 0);
});

test('Agent run endpoint enforces per-visitor cooldown and hourly abuse limits when allowAgent is supplied', async () => {
  let clock = 1_700_000_000_000;
  const limiter = createMemoryAgentAbuseLimiter({ perHour: 2, minIntervalMs: 10_000, now: () => clock });
  const fetchImpl = async () => Response.json({
    choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  });
  const harness = createDurableHarness({ fetchImpl });
  const tokens = memoryTokens();
  const postRun = (visitor = '1.2.3.4') => handlePollinationsApi(new Request(`${ORIGIN}/api/pollinations/agent/runs`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
  }), ENV, tokens, { fetch: fetchImpl, runner: harness.runner, allowAgent: limiter, visitor });

  assert.equal((await postRun()).status, 202);
  clock += 2_000;
  const tooFast = await postRun();
  assert.equal(tooFast.status, 429);
  assert.equal(tooFast.headers.get('retry-after'), '8');
  const fastBody = await tooFast.json();
  assert.equal(fastBody.cooldown, true);
  assert.equal(fastBody.retryAfterSeconds, 8);

  // Wait past cooldown, second run succeeds; third hits hourly cap.
  clock += 8_000;
  assert.equal((await postRun()).status, 202);
  clock += 10_000;
  const capped = await postRun();
  assert.equal(capped.status, 429);
  const cappedBody = await capped.json();
  assert.equal(cappedBody.cooldown, false);
  assert.ok(cappedBody.retryAfterSeconds > 0);
});

test('Agent run endpoint enforces signed moderation pass (including attachment splitAt) when configured', async () => {
  const modEnv = { ...ENV, MODERATION_PASS_SECRET: 'agent-pass-secret' };
  const fetchImpl = async () => Response.json({
    choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
  });
  const harness = createDurableHarness({ fetchImpl });
  const tokens = memoryTokens();
  const postRun = (body) => handlePollinationsApi(new Request(`${ORIGIN}/api/pollinations/agent/runs`, {
    method: 'POST',
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), modEnv, tokens, { fetch: fetchImpl, runner: harness.runner });

  // Missing or wrong-prompt pass is rejected with 403 before starting a run.
  const noPass = await postRun({ messages: [{ role: 'user', content: 'build a chart' }] });
  assert.equal(noPass.status, 403);
  assert.equal((await noPass.json()).moderationRequired, true);

  const prompt = 'analyze this file';
  const passForPrompt = await signModerationPass({
    secret: modEnv.MODERATION_PASS_SECRET,
    text: `${prompt}\n\ndata.csv\na,b,c`,
    splitAt: prompt.length,
  });

  const tamperedPrompt = await postRun({
    messages: [{ role: 'user', content: 'something completely unchecked' }],
    moderationPass: passForPrompt,
  });
  assert.equal(tamperedPrompt.status, 403);

  const validWithWrapper = await postRun({
    messages: [{
      role: 'user',
      content: `${prompt}\n\nAttached file saved on your computer at \`/home/user/uploads/data.csv\` (data.csv, 1 KB). Use \`read_file\` or \`run_command\` to inspect it.`,
    }],
    moderationPass: passForPrompt,
  });
  assert.equal(validWithWrapper.status, 202);
});

test('Agent run with background: false stays alive while client polls and stops with sandbox cleanup on disconnect or stop(endComputer)', async () => {
  let chatTurn = 0;
  const killedSandboxes = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/v1/chat/completions')) {
      chatTurn += 1;
      return Response.json({
        choices: [{
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{ id: `tc-${chatTurn}`, type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'echo ok' }) } }],
          },
          finish_reason: 'tool_calls',
        }],
      });
    }
    if (url.endsWith('/alpha/e2b/sandboxes')) return Response.json({ sandboxID: 'sb-fg-1' }, { status: 201 });
    if (url.endsWith('/mcp/machines')) {
      const { name, arguments: args } = body.params;
      if (name === 'kill_sandbox') {
        killedSandboxes.push(args.sandboxId);
        return sse(toolText({ ok: true }));
      }
      if (name === 'run_command' && args.command.includes('find . -type f')) {
        return sse(toolText({ exitCode: 0, stdout: '', stderr: '' }));
      }
      return sse(toolText({ exitCode: 0, stdout: 'ok', stderr: '' }));
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const harness = createDurableHarness({ fetchImpl });
  const tokens = memoryTokens();
  const callApi = (path, init = {}) => handlePollinationsApi(new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: { origin: ORIGIN, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  }), ENV, tokens, { fetch: fetchImpl, runner: harness.runner });

  const startRes = await callApi('/api/pollinations/agent/runs', {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Keep working' }], background: false }),
  });
  assert.equal(startRes.status, 202);
  const { runId, runToken } = await startRes.json();
  const obj = harness.getObj(runId);

  // Turn 1 advances while the client is polling within timeout.
  harness.advanceMs(CLIENT_DISCONNECT_TIMEOUT_MS - 5_000);
  const pollRes = await callApi(`/api/pollinations/agent/runs/${runId}`, {
    headers: { [RUN_TOKEN_HEADER]: runToken },
  });
  assert.equal((await pollRes.json()).status, 'running');
  await obj.fireAlarm();
  assert.equal(chatTurn, 1);

  // Client continues polling -> Turn 2 advances even well past initial creation time.
  harness.advanceMs(CLIENT_DISCONNECT_TIMEOUT_MS - 5_000);
  await callApi(`/api/pollinations/agent/runs/${runId}`, { headers: { [RUN_TOKEN_HEADER]: runToken } });
  await obj.fireAlarm();
  assert.equal(chatTurn, 2);

  // Now the client turns off their computer (stops polling past timeout).
  harness.advanceMs(CLIENT_DISCONNECT_TIMEOUT_MS + 1_000);
  await obj.fireAlarm();
  assert.equal(chatTurn, 2, 'no new LLM turn runs after client disconnect');
  assert.deepEqual(killedSandboxes, ['sb-fg-1']);
  assert.equal(obj.storage.data.has('secret'), false);
  assert.equal(obj.storage.data.has('clientSeenAt'), false);

  const after = await (await callApi(`/api/pollinations/agent/runs/${runId}`, {
    headers: { [RUN_TOKEN_HEADER]: runToken },
  })).json();
  assert.equal(after.status, 'stopped');
  assert.equal(after.sandboxId, '');
  assert.ok(after.events.some((e) => e.type === 'note' && /disconnected/i.test(e.text)));

  // Explicit stop with { endComputer: true } also stops and kills the sandbox immediately.
  const second = await (await callApi('/api/pollinations/agent/runs', {
    method: 'POST',
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Second' }], sandboxId: 'sb-fg-2', background: false }),
  })).json();
  const stopRes = await callApi(`/api/pollinations/agent/runs/${second.runId}/stop`, {
    method: 'POST',
    headers: { [RUN_TOKEN_HEADER]: second.runToken },
    body: JSON.stringify({ endComputer: true }),
  });
  assert.equal((await stopRes.json()).status, 'stopped');
  assert.deepEqual(killedSandboxes, ['sb-fg-1', 'sb-fg-2']);
});
