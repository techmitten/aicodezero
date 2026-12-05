// Server-side durable runner for the Agent studio (/api/pollinations/agent/runs/*).
//
// Runs the chat -> tool_calls -> computer turn loop outside the browser so an
// Agent task keeps progressing even if the user closes the tab or powers their
// computer off. Uses only Fetch + Web Crypto primitives and a generic async
// key/value storage + alarm interface so the same state machine runs inside:
//   - Cloudflare Durable Objects (worker/agentRunnerObject.js) with SQLite storage + alarms
//   - server.js / vite.config.js (createMemoryAgentRunner)
//   - Electron / Android forwarding to the hosted server (createAppAgentRunner)

import {
  AGENT_MAX_TURNS, MAX_AGENT_BODY_BYTES, MAX_DOWNLOAD_BYTES, SANDBOX_ID_RE, SIGNED_OUT,
  cleanMessages, cleanOutputPath, enforceAgentAbuse, executeComputerAction, requestAgentChat,
} from './agentApi.js';
import { importRunPublicKey, sealJsonWithPublicKey } from '../../src/lib/agentCrypto.js';

export const RUN_TOKEN_HEADER = 'x-aicodezero-run-token';
export const DEFAULT_AGENT_RUNNER_URL = 'https://web.aicodezero.com';
export const CLIENT_DISCONNECT_TIMEOUT_MS = 25_000;

const RUN_ID_RE = /^[A-Za-z0-9-]{16,100}$/;
const LINTABLE_EXT_RE = /\.(?:js|jsx|ts|tsx|mjs|cjs|json|py)$/i;
const SAVED_EVENT_OUTPUT = 4000;
const MAX_SNAPSHOT_TOTAL_BYTES = 5 * 1024 * 1024;
const RUN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const FORWARD_TIMEOUT_MS = 30_000;

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const fail = (status, error, extra = {}) => json({ error, ...extra }, status);

const randomHex = (bytes) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');

const sha256Hex = async (value) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value || '')));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

const timingSafeEqualHex = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !a.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

const encodeBrowserKeyHeader = (id, key) => {
  const bytes = new TextEncoder().encode(JSON.stringify({ id: String(id || ''), key: String(key || '') }));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

const commonParentDir = (paths) => {
  const dirs = [...paths].map((p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) || '/' : '/'));
  if (!dirs.length) return '/home/user';
  let prefix = dirs[0].split('/');
  for (const d of dirs.slice(1)) {
    const parts = d.split('/');
    let i = 0;
    while (i < prefix.length && i < parts.length && prefix[i] === parts[i]) i += 1;
    prefix = prefix.slice(0, i);
  }
  const joined = prefix.join('/') || '/';
  return joined === '/' || joined === '/home' ? dirs[0] : joined;
};

const parseToolArgs = (call) => {
  try {
    const args = JSON.parse(call.function?.arguments || '{}');
    return args && typeof args === 'object' ? args : {};
  } catch {
    return null;
  }
};

const trimForEvent = (result, args) => {
  const r = result && typeof result === 'object' ? { ...result } : {};
  for (const field of ['stdout', 'stderr', 'content']) {
    if (typeof r[field] === 'string' && r[field].length > SAVED_EVENT_OUTPUT) {
      r[field] = `${r[field].slice(0, SAVED_EVENT_OUTPUT)}\n… (cut)`;
    }
  }
  const a = args && typeof args === 'object' ? { ...args } : {};
  if (typeof a.content === 'string' && a.content.length > SAVED_EVENT_OUTPUT) {
    a.content = `${a.content.slice(0, SAVED_EVENT_OUTPUT)}\n… (cut)`;
  }
  return { args: a, result: r };
};

const formatToolResult = async (name, args, sandboxId, ctx, { truncated = false } = {}) => {
  if (!args) {
    const output = truncated
      ? 'Error: tool arguments were truncated at the output token limit (invalid JSON). Split large writes into smaller pieces or write the file using a script via run_command.'
      : 'Error: the tool arguments were not valid JSON.';
    return { ok: true, output, result: { error: 'Invalid arguments' } };
  }
  const actionMap = {
    run_command: { action: 'run', command: String(args.command || ''), cwd: args.cwd, timeoutSeconds: args.timeout_seconds },
    read_file: { action: 'read', path: String(args.path || ''), start_line: args.start_line, end_line: args.end_line },
    write_file: { action: 'write', path: String(args.path || ''), content: String(args.content ?? '') },
    edit_file: { action: 'edit', path: String(args.path || ''), old_text: String(args.old_text ?? ''), new_text: String(args.new_text ?? '') },
    open_preview: { action: 'preview', port: args.port, path: args.path },
    lint: { action: 'lint', path: args.path },
  };
  const payload = actionMap[name];
  if (!payload) return { ok: true, output: `Error: there is no tool named ${name}.`, result: { error: 'Unknown tool' } };
  const res = await executeComputerAction({ sandboxId: sandboxId || undefined, ...payload }, ctx);
  if (!res.ok) return { ok: false, status: res.status, error: res.error, info: res.info || {} };
  const r = res.data;
  if (name === 'run_command') {
    const output = `exit code: ${r.exitCode ?? 'unknown'}\n--- stdout ---\n${r.stdout || ''}\n--- stderr ---\n${r.stderr || ''}`;
    return { ok: true, output: r.error ? `Error: ${r.error}` : output, result: r };
  }
  if (name === 'read_file') return { ok: true, output: r.error ? `Error: ${r.error}` : r.content, result: r };
  if (name === 'write_file') return { ok: true, output: r.error ? `Error: ${r.error}` : `Wrote ${r.written} characters to ${args.path}.`, result: r };
  if (name === 'edit_file') return { ok: true, output: r.error ? `Error: ${r.error}` : `Edited ${args.path}.`, result: r };
  if (name === 'open_preview') return { ok: true, output: r.error ? `Error: ${r.error}` : `Live preview opened at ${r.previewUrl}`, result: r };
  const text = [r.stdout, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join('\n') || '(no output)';
  return { ok: true, output: r.error ? `Error: ${r.error}` : `Lint ${r.ok ? 'passed' : 'failed'} (exit ${r.exitCode ?? 'unknown'}):\n${text}`, result: r };
};

// One run's state machine backed by async KV storage + a single-alarm scheduler.
export function createAgentRunStore(storage, {
  setAlarm,
  deleteAlarm = async () => {},
  fetchImpl = globalThis.fetch,
  log = console,
  now = () => Date.now(),
  clientDisconnectTimeoutMs = CLIENT_DISCONNECT_TIMEOUT_MS,
} = {}) {
  // Opaque hashed key so even output filenames stay hidden in storage keys.
  const snapshotKeyFor = async (path) => `snap:${await sha256Hex(path)}`;

  const pushEvent = (meta, events, event) => {
    const entry = { seq: meta.nextSeq, ...event };
    meta.nextSeq += 1;
    events.push(entry);
    return entry;
  };

  // Lists /home/user/outputs and caches downloadable files into storage so they
  // stay available even after Pollinations deletes the 10-minute sandbox.
  const refreshSnapshots = async (meta, events, key) => {
    if (!meta.sandboxId || !key) return (await storage.get('files')) || [];
    const listRes = await executeComputerAction({ action: 'list', sandboxId: meta.sandboxId }, { key, fetchImpl, log });
    if (!listRes.ok) return (await storage.get('files')) || [];
    if (listRes.data.running === false) {
      meta.computerRunning = false;
      return (await storage.get('files')) || [];
    }
    meta.computerRunning = true;
    const prevFiles = (await storage.get('files')) || [];
    const prevByPath = new Map(prevFiles.map((f) => [f.path, f]));
    const nextFiles = [];
    let totalBytes = 0;

    for (const f of (listRes.data.files || [])) {
      const snapKey = await snapshotKeyFor(f.path);
      const prev = prevByPath.get(f.path);
      if (prev?.cached && prev.size === f.size && prev.modified === f.modified) {
        const existing = await storage.get(snapKey);
        if (existing) {
          totalBytes += f.size || 0;
          nextFiles.push({ ...f, cached: true });
          continue;
        }
      }
      if (f.size <= MAX_DOWNLOAD_BYTES && totalBytes + f.size <= MAX_SNAPSHOT_TOTAL_BYTES) {
        const dl = await executeComputerAction({ action: 'download', sandboxId: meta.sandboxId, path: f.path }, { key, fetchImpl, log });
        if (dl.ok && dl.data?.base64 != null) {
          const payload = {
            name: dl.data.name,
            size: dl.data.size ?? f.size,
            base64: dl.data.base64,
          };
          const stored = meta.publicKey
            ? await sealJsonWithPublicKey(payload, meta.publicKey)
            : payload;
          await storage.put(snapKey, stored);
          totalBytes += dl.data.size ?? f.size;
          nextFiles.push({ ...f, cached: true });
          continue;
        }
      }
      nextFiles.push({ ...f, cached: false });
    }

    const nextPaths = new Set(nextFiles.map((f) => f.path));
    for (const prev of prevFiles) {
      if (!nextPaths.has(prev.path)) await storage.delete(await snapshotKeyFor(prev.path));
    }
    await storage.put('files', nextFiles);
    pushEvent(meta, events, { type: 'files', files: nextFiles });
    return nextFiles;
  };

  const finishRun = async (meta, events, messages, dirtyPaths, { status, error = '', errorInfo = null, key = '', endSandbox = false }) => {
    let files = (await storage.get('files')) || [];
    if (key && meta.sandboxId && !errorInfo?.ended && !errorInfo?.signIn && !errorInfo?.pollen) {
      try {
        files = await refreshSnapshots(meta, events, key);
      } catch (err) {
        log.warn?.('[agent-runner] snapshot failed:', err?.message || err);
      }
    }
    if (endSandbox && meta.sandboxId && key) {
      try {
        await executeComputerAction({ action: 'end', sandboxId: meta.sandboxId }, { key, fetchImpl, log });
      } catch (err) {
        log.warn?.('[agent-runner] sandbox cleanup failed:', err?.message || err);
      }
      meta.sandboxId = '';
      meta.computerRunning = false;
    }
    meta.status = status;
    meta.updatedAt = now();
    meta.cleanupAt = now() + RUN_RETENTION_MS;
    if (errorInfo?.ended) {
      meta.sandboxId = '';
      meta.computerRunning = false;
    }
    await Promise.all([storage.delete('secret'), storage.delete('clientSeenAt')]);

    if (meta.publicKey) {
      const sealed = await sealJsonWithPublicKey({
        messages,
        events,
        files,
        preview: meta.preview || null,
        error,
        errorInfo,
      }, meta.publicKey);
      meta.encrypted = true;
      meta.publicKey = '';
      meta.preview = null;
      meta.error = '';
      meta.errorInfo = null;
      await storage.put('sealed', sealed);
      await Promise.all([
        storage.delete('messages'),
        storage.delete('events'),
        storage.delete('files'),
        storage.delete('dirtyPaths'),
      ]);
      await storage.put('meta', meta);
    } else {
      meta.error = error;
      meta.errorInfo = errorInfo;
      await storage.put('meta', meta);
      await storage.put('events', events);
      await storage.put('messages', messages);
      await storage.put('dirtyPaths', [...dirtyPaths]);
    }
    await setAlarm(meta.cleanupAt);
  };

  const authorize = async (token) => {
    const meta = await storage.get('meta');
    if (!meta) return { ok: false, status: 404, error: 'Agent run not found.' };
    if (!token) return { ok: false, status: 401, error: 'Missing run token.' };
    const hash = await sha256Hex(token);
    if (!timingSafeEqualHex(hash, meta.tokenHash)) return { ok: false, status: 403, error: 'Invalid run token.' };
    return { ok: true, meta };
  };

  const isClientDisconnected = async (meta) => {
    if (meta.background !== false) return false;
    const lastSeen = await storage.get('clientSeenAt');
    const baseline = typeof lastSeen === 'number' ? lastSeen : meta.createdAt;
    return now() - baseline > clientDisconnectTimeoutMs;
  };

  async function start({ runId, key, messages, sandboxId = '', publicKey = '', background = true }) {
    if (!key) return { ok: false, status: 401, error: SIGNED_OUT, info: { signIn: true } };
    const cleaned = cleanMessages(messages);
    if (!cleaned) return { ok: false, status: 400, error: 'The conversation could not be read.' };
    if (sandboxId && !SANDBOX_ID_RE.test(sandboxId)) return { ok: false, status: 400, error: 'Invalid sandboxId.' };
    if (publicKey && !(await importRunPublicKey(publicKey))) {
      return { ok: false, status: 400, error: 'Invalid run encryption key.' };
    }

    const existing = await storage.get('meta');
    if (existing) return { ok: false, status: 409, error: 'Run already exists.' };

    const runToken = randomHex(32);
    const tokenHash = await sha256Hex(runToken);
    const ts = now();
    const isBackground = background !== false;
    const meta = {
      runId,
      tokenHash,
      publicKey: publicKey || '',
      encrypted: false,
      background: isBackground,
      status: 'running',
      turn: 0,
      autoLintRuns: 0,
      sandboxId: sandboxId || '',
      computerRunning: Boolean(sandboxId),
      preview: null,
      error: '',
      errorInfo: null,
      createdAt: ts,
      updatedAt: ts,
      cleanupAt: 0,
      nextSeq: 1,
    };
    const events = [];
    pushEvent(meta, events, { type: 'thinking' });

    await storage.put('secret', { key });
    if (!isBackground) await storage.put('clientSeenAt', ts);
    await storage.put('messages', cleaned);
    await storage.put('dirtyPaths', []);
    await storage.put('files', []);
    await storage.put('events', events);
    await storage.put('meta', meta);
    await setAlarm(ts);

    return { ok: true, status: 202, data: { runId, runToken, status: 'running' } };
  }

  async function getStatus(token, { since = 0 } = {}) {
    const auth = await authorize(token);
    if (!auth.ok) return auth;
    const { meta } = auth;
    if (meta.status === 'running' && meta.background === false) {
      await storage.put('clientSeenAt', now());
    }
    if (meta.encrypted) {
      const sealed = await storage.get('sealed');
      return {
        ok: true,
        status: 200,
        data: {
          runId: meta.runId,
          status: meta.status,
          turn: meta.turn,
          sandboxId: meta.sandboxId,
          computerRunning: meta.computerRunning,
          encrypted: true,
          sealed,
          nextSeq: meta.nextSeq,
        },
      };
    }
    const [events = [], messages = [], files = []] = await Promise.all([
      storage.get('events'),
      storage.get('messages'),
      storage.get('files'),
    ]);
    const cursor = Number.isFinite(since) && since > 0 ? since : 0;
    return {
      ok: true,
      status: 200,
      data: {
        runId: meta.runId,
        status: meta.status,
        turn: meta.turn,
        sandboxId: meta.sandboxId,
        computerRunning: meta.computerRunning,
        encrypted: false,
        preview: meta.preview,
        error: meta.error || '',
        errorInfo: meta.errorInfo || null,
        messages,
        events: cursor ? events.filter((e) => e.seq > cursor) : events,
        files,
        nextSeq: meta.nextSeq,
      },
    };
  }

  async function stop(token, { endComputer = false } = {}) {
    const auth = await authorize(token);
    if (!auth.ok) return auth;
    const { meta } = auth;
    if (meta.status !== 'running') {
      return { ok: true, status: 200, data: { runId: meta.runId, status: meta.status } };
    }
    const [events = [], messages = [], dirtyPaths = [], secret] = await Promise.all([
      storage.get('events'),
      storage.get('messages'),
      storage.get('dirtyPaths'),
      storage.get('secret'),
    ]);
    pushEvent(meta, events, { type: 'note', text: 'Stopped.' });
    await finishRun(meta, events, messages, new Set(dirtyPaths), {
      status: 'stopped',
      key: secret?.key || '',
      endSandbox: Boolean(endComputer),
    });
    return { ok: true, status: 200, data: { runId: meta.runId, status: 'stopped' } };
  }

  async function downloadFile(token, path, liveKey = '') {
    const auth = await authorize(token);
    if (!auth.ok) return auth;
    const rel = cleanOutputPath(path);
    if (!rel) return { ok: false, status: 400, error: 'That file is not in the outputs folder.' };
    const snap = await storage.get(await snapshotKeyFor(rel));
    if (snap) {
      if (snap.v === 1 && snap.ciphertext) return { ok: true, status: 200, data: { encrypted: true, envelope: snap } };
      return { ok: true, status: 200, data: snap };
    }
    const { meta } = auth;
    const secret = await storage.get('secret');
    const key = liveKey || secret?.key || '';
    if (!meta.sandboxId || !key) {
      return { ok: false, status: 410, error: 'This chat’s computer is no longer running, so its files are gone.', info: { ended: true } };
    }
    return executeComputerAction({ action: 'download', sandboxId: meta.sandboxId, path: rel }, { key, fetchImpl, log });
  }

  async function remove(token) {
    const auth = await authorize(token);
    if (!auth.ok) return auth;
    if (auth.meta.status === 'running') {
      return { ok: false, status: 409, error: 'Stop the run before deleting it.' };
    }
    await storage.deleteAll();
    await deleteAlarm();
    return { ok: true, status: 200, data: { deleted: true } };
  }

  // Advances one turn of the Agent loop; invoked by Durable Object alarm() or
  // the Node timer scheduler.
  async function alarm() {
    const meta = await storage.get('meta');
    if (!meta) return;
    if (meta.status !== 'running') {
      if (meta.cleanupAt && now() >= meta.cleanupAt) {
        await storage.deleteAll();
        await deleteAlarm();
      }
      return;
    }

    const [secret, messages = [], dirtyList = [], events = []] = await Promise.all([
      storage.get('secret'),
      storage.get('messages'),
      storage.get('dirtyPaths'),
      storage.get('events'),
    ]);
    const dirtyPaths = new Set(dirtyList);
    const key = secret?.key || '';
    if (!key) {
      await finishRun(meta, events, messages, dirtyPaths, {
        status: 'error',
        error: SIGNED_OUT,
        errorInfo: { signIn: true },
      });
      return;
    }

    if (await isClientDisconnected(meta)) {
      pushEvent(meta, events, { type: 'note', text: 'Stopped because the device disconnected.' });
      await finishRun(meta, events, messages, dirtyPaths, { status: 'stopped', key, endSandbox: true });
      return;
    }

    if (meta.turn >= AGENT_MAX_TURNS) {
      const note = `I stopped after ${AGENT_MAX_TURNS} steps. Say “continue” if you want me to keep going.`;
      messages.push({ role: 'assistant', content: note });
      pushEvent(meta, events, { type: 'text', text: note });
      await finishRun(meta, events, messages, dirtyPaths, { status: 'done', key });
      return;
    }

    if (events.at(-1)?.type !== 'thinking') {
      pushEvent(meta, events, { type: 'thinking' });
      meta.updatedAt = now();
      await storage.put('events', events);
      await storage.put('meta', meta);
    }

    const chatRes = await requestAgentChat(messages, { key, fetchImpl, log });
    const latestAfterChat = await storage.get('meta');
    if (!latestAfterChat || latestAfterChat.status !== 'running') {
      await storage.delete('secret');
      return;
    }

    if (!chatRes.ok) {
      await finishRun(meta, events, messages, dirtyPaths, {
        status: 'error',
        error: chatRes.error,
        errorInfo: chatRes.info || null,
        key,
      });
      return;
    }

    if (await isClientDisconnected(meta)) {
      pushEvent(meta, events, { type: 'note', text: 'Stopped because the device disconnected.' });
      await finishRun(meta, events, messages, dirtyPaths, { status: 'stopped', key, endSandbox: true });
      return;
    }

    const { message, finishReason } = chatRes.data;
    const truncated = finishReason === 'length';
    messages.push(message);
    if (message.content?.trim()) {
      const suffix = truncated && !message.tool_calls?.length
        ? '\n\n*(Response hit the output limit — say “continue” for the rest.)*'
        : '';
      pushEvent(meta, events, { type: 'text', text: `${message.content}${suffix}` });
    }

    if (!message.tool_calls?.length) {
      if (!dirtyPaths.size || meta.autoLintRuns >= 3 || meta.turn + 1 >= AGENT_MAX_TURNS) {
        meta.turn += 1;
        await finishRun(meta, events, messages, dirtyPaths, { status: 'done', key });
        return;
      }
      const targetPath = dirtyPaths.size === 1 ? [...dirtyPaths][0] : commonParentDir(dirtyPaths);
      dirtyPaths.clear();
      meta.autoLintRuns += 1;
      const lintId = `auto-lint-${meta.turn}`;
      const lintArgs = { path: targetPath, auto: true };
      pushEvent(meta, events, { type: 'tool', id: lintId, name: 'lint', args: lintArgs, status: 'running' });
      await storage.put('events', events);

      const lintOutcome = await formatToolResult('lint', lintArgs, meta.sandboxId, { key, fetchImpl, log });
      const latestAfterLint = await storage.get('meta');
      if (!latestAfterLint || latestAfterLint.status !== 'running') {
        await storage.delete('secret');
        return;
      }
      if (!lintOutcome.ok) {
        await finishRun(meta, events, messages, dirtyPaths, {
          status: 'error',
          error: lintOutcome.error,
          errorInfo: lintOutcome.info || null,
          key,
        });
        return;
      }
      if (lintOutcome.result?.sandboxId) {
        meta.sandboxId = lintOutcome.result.sandboxId;
        meta.computerRunning = true;
      }
      pushEvent(meta, events, {
        type: 'tool',
        id: lintId,
        name: 'lint',
        ...trimForEvent(lintOutcome.result, lintArgs),
        status: 'done',
      });
      if (lintOutcome.result?.ok || lintOutcome.result?.exitCode === 0) {
        meta.turn += 1;
        await finishRun(meta, events, messages, dirtyPaths, { status: 'done', key });
        return;
      }
      messages.push({
        role: 'user',
        content: `[Auto-lint] Linting \`${targetPath}\` found issues:\n${lintOutcome.output}\n\nFix these lint or syntax errors and verify before finishing.`,
      });
      meta.turn += 1;
      meta.updatedAt = now();
      await storage.put('messages', messages);
      await storage.put('dirtyPaths', [...dirtyPaths]);
      await storage.put('events', events);
      await storage.put('meta', meta);
      await setAlarm(now() + 20);
      return;
    }

    const calls = message.tool_calls.map((call) => {
      const name = call.function?.name || '';
      const args = parseToolArgs(call);
      pushEvent(meta, events, { type: 'tool', id: call.id, name, args: args || {}, status: 'running' });
      return { call, name, args };
    });
    meta.updatedAt = now();
    await storage.put('events', events);
    await storage.put('messages', messages);
    await storage.put('meta', meta);

    let fatalError = null;
    const execCall = async ({ call, name, args }) => {
      const outcome = await formatToolResult(name, args, meta.sandboxId, { key, fetchImpl, log }, { truncated });
      if (!outcome.ok) {
        fatalError ??= outcome;
        return null;
      }
      const result = outcome.result || {};
      if (result.sandboxId) meta.sandboxId = result.sandboxId;
      if (result.started) {
        meta.computerRunning = true;
        pushEvent(meta, events, { type: 'computer', started: true, sandboxId: meta.sandboxId });
      }
      if (name === 'open_preview' && result.previewUrl) {
        meta.preview = { url: result.previewUrl, port: result.port, path: result.path || '/' };
        pushEvent(meta, events, { type: 'preview', ...meta.preview });
      }
      if ((name === 'write_file' || name === 'edit_file') && !result.error && LINTABLE_EXT_RE.test(String(args?.path || ''))) {
        dirtyPaths.add(String(args.path));
      } else if (name === 'lint' && !result.error) {
        dirtyPaths.clear();
      } else if (name === 'run_command' && !result.error && /\b(eslint|lint)\b/i.test(String(args?.command || ''))) {
        dirtyPaths.clear();
      }
      pushEvent(meta, events, {
        type: 'tool',
        id: call.id,
        name,
        ...trimForEvent(result, args || {}),
        status: 'done',
      });
      return { role: 'tool', tool_call_id: call.id, content: String(outcome.output ?? '') };
    };

    const toolMessages = [];
    if (!meta.sandboxId && calls.length > 1) {
      const first = await execCall(calls[0]);
      if (first) toolMessages.push(first);
      if (!fatalError) {
        const rest = await Promise.all(calls.slice(1).map(execCall));
        for (const msg of rest) if (msg) toolMessages.push(msg);
      }
    } else {
      const all = await Promise.all(calls.map(execCall));
      for (const msg of all) if (msg) toolMessages.push(msg);
    }

    const latestAfterTools = await storage.get('meta');
    if (!latestAfterTools || latestAfterTools.status !== 'running') {
      await storage.delete('secret');
      return;
    }

    if (fatalError) {
      await finishRun(meta, events, messages, dirtyPaths, {
        status: 'error',
        error: fatalError.error,
        errorInfo: fatalError.info || null,
        key,
      });
      return;
    }

    messages.push(...toolMessages);
    meta.turn += 1;
    meta.updatedAt = now();
    if (await isClientDisconnected(meta)) {
      pushEvent(meta, events, { type: 'note', text: 'Stopped because the device disconnected.' });
      await finishRun(meta, events, messages, dirtyPaths, { status: 'stopped', key, endSandbox: true });
      return;
    }
    await refreshSnapshots(meta, events, key);
    await storage.put('messages', messages);
    await storage.put('dirtyPaths', [...dirtyPaths]);
    await storage.put('events', events);
    await storage.put('meta', meta);
    await setAlarm(now() + 20);
  }

  return { start, getStatus, stop, downloadFile, remove, alarm };
}

// In-memory runner for server.js and vite.config.js (runs in the Node process
// independently of browser tabs).
export function createMemoryAgentRunner({ fetchImpl = globalThis.fetch, log = console, now = () => Date.now() } = {}) {
  const runs = new Map();

  const getStore = (runId) => {
    let entry = runs.get(runId);
    if (!entry) {
      const data = new Map();
      let timer = null;
      const storage = {
        async get(k) {
          const val = data.get(k);
          return val === undefined ? undefined : structuredClone(val);
        },
        async put(k, v) { data.set(k, structuredClone(v)); },
        async delete(k) { data.delete(k); },
        async deleteAll() {
          data.clear();
          runs.delete(runId);
        },
      };
      const store = createAgentRunStore(storage, {
        fetchImpl,
        log,
        now,
        setAlarm: async (ts) => {
          if (timer) clearTimeout(timer);
          const delay = Math.max(0, ts - now());
          // Do not schedule 7-day cleanup timers that hold Node processes open in tests.
          if (delay > 60_000) return;
          timer = setTimeout(() => {
            timer = null;
            store.alarm().catch((err) => log.error?.('[agent-runner] alarm failed:', err));
          }, delay);
          timer.unref?.();
        },
        deleteAlarm: async () => {
          if (timer) clearTimeout(timer);
          timer = null;
        },
      });
      entry = { store };
      runs.set(runId, entry);
    }
    return entry.store;
  };

  return {
    async start({ key, messages, sandboxId, publicKey, background }) {
      const runId = crypto.randomUUID();
      return getStore(runId).start({ runId, key, messages, sandboxId, publicKey, background });
    },
    async getStatus(runId, token, opts) {
      if (!runs.has(runId)) return { ok: false, status: 404, error: 'Agent run not found.' };
      return getStore(runId).getStatus(token, opts);
    },
    async stop(runId, token, opts) {
      if (!runs.has(runId)) return { ok: false, status: 404, error: 'Agent run not found.' };
      return getStore(runId).stop(token, opts);
    },
    async downloadFile(runId, token, path, liveKey) {
      if (!runs.has(runId)) return { ok: false, status: 404, error: 'Agent run not found.' };
      return getStore(runId).downloadFile(token, path, liveKey);
    },
    async remove(runId, token) {
      if (!runs.has(runId)) return { ok: false, status: 404, error: 'Agent run not found.' };
      return getStore(runId).remove(token);
    },
  };
}

// Forwarding runner for Electron and Android apps: delegates background runs to
// AI Code Zero's hosted Cloudflare Worker so tasks continue when the user's
// computer or phone is powered off.
export function createAppAgentRunner({ fetchImpl = globalThis.fetch, base = DEFAULT_AGENT_RUNNER_URL } = {}) {
  const forward = async (targetPath, { method = 'GET', headers = {}, body } = {}) => {
    let res;
    try {
      res = await fetchImpl(`${base}${targetPath}`, {
        method,
        headers: { accept: 'application/json', ...headers },
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(FORWARD_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, status: 502, error: 'Could not reach AI Code Zero’s cloud Agent runner. Check your internet connection and try again.' };
    }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const { error = `The Agent request failed (${res.status}).`, ...info } = data || {};
      return { ok: false, status: res.status, error, info };
    }
    return { ok: true, status: res.status, data };
  };

  return {
    async start({ key, username, messages, sandboxId, publicKey, moderationPass, background }) {
      if (!key) return { ok: false, status: 401, error: SIGNED_OUT, info: { signIn: true } };
      return forward('/api/pollinations/agent/runs', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-aicodezero-key': encodeBrowserKeyHeader(username || 'Pollinations account', key),
        },
        body: JSON.stringify({
          messages,
          ...(sandboxId ? { sandboxId } : {}),
          ...(publicKey ? { publicKey } : {}),
          ...(moderationPass ? { moderationPass } : {}),
          ...(background === false ? { background: false } : {}),
        }),
      });
    },
    getStatus(runId, token, { since = 0 } = {}) {
      const qs = since > 0 ? `?since=${encodeURIComponent(String(since))}` : '';
      return forward(`/api/pollinations/agent/runs/${encodeURIComponent(runId)}${qs}`, {
        headers: { [RUN_TOKEN_HEADER]: token },
      });
    },
    stop(runId, token, { endComputer = false } = {}) {
      return forward(`/api/pollinations/agent/runs/${encodeURIComponent(runId)}/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [RUN_TOKEN_HEADER]: token },
        body: JSON.stringify(endComputer ? { endComputer: true } : {}),
      });
    },
    downloadFile(runId, token, path, liveKey = '', username = '') {
      return forward(`/api/pollinations/agent/runs/${encodeURIComponent(runId)}/download`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [RUN_TOKEN_HEADER]: token,
          ...(liveKey ? { 'x-aicodezero-key': encodeBrowserKeyHeader(username || 'Pollinations account', liveKey) } : {}),
        },
        body: JSON.stringify({ path }),
      });
    },
    remove(runId, token) {
      return forward(`/api/pollinations/agent/runs/${encodeURIComponent(runId)}`, {
        method: 'DELETE',
        headers: { [RUN_TOKEN_HEADER]: token },
      });
    },
  };
}

// HTTP router for /api/pollinations/agent/runs*.
export async function handleAgentRunHttp(request, path, {
  key, username = '', runner, allowAgent = null, visitor = '', verifyAgentPass = null,
}) {
  const resultToHttp = (res) => (res.ok
    ? json(res.data, res.status || 200)
    : fail(res.status || 502, res.error, res.info));

  const readJsonBody = async () => {
    if (Number(request.headers.get('content-length')) > MAX_AGENT_BODY_BYTES) return { error: fail(413, 'The request is too large.') };
    if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) return { error: fail(400, 'Invalid request.') };
    try {
      const body = await request.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: fail(400, 'Invalid request.') };
      return { body };
    } catch {
      return { error: fail(400, 'The request is not valid JSON.') };
    }
  };

  if (path === '/api/pollinations/agent/runs') {
    if (request.method !== 'POST') return fail(405, 'Method not allowed.');
    if (!key) return fail(401, SIGNED_OUT, { signIn: true });
    const parsed = await readJsonBody();
    if (parsed.error) return parsed.error;
    if (verifyAgentPass) {
      const verified = await verifyAgentPass(parsed.body.moderationPass, parsed.body.messages);
      if (!verified?.ok) {
        return fail(403, verified?.error || 'Your message must pass content moderation first.', { moderationRequired: true });
      }
    }
    const blocked = await enforceAgentAbuse(allowAgent, visitor);
    if (blocked) return blocked;
    return resultToHttp(await runner.start({
      key,
      username,
      messages: parsed.body.messages,
      sandboxId: typeof parsed.body.sandboxId === 'string' ? parsed.body.sandboxId : '',
      publicKey: typeof parsed.body.publicKey === 'string' ? parsed.body.publicKey : '',
      moderationPass: typeof parsed.body.moderationPass === 'string' ? parsed.body.moderationPass : '',
      background: parsed.body.background !== false,
    }));
  }

  const rest = path.slice('/api/pollinations/agent/runs/'.length);
  const parts = rest.split('/');
  const runId = parts[0] || '';
  if (!RUN_ID_RE.test(runId) || parts.length > 2) return fail(404, 'Not found.');
  const token = request.headers.get(RUN_TOKEN_HEADER) || '';

  if (parts.length === 1) {
    if (request.method === 'DELETE') {
      return resultToHttp(await runner.remove(runId, token));
    }
    if (request.method !== 'GET') return fail(405, 'Method not allowed.');
    const sinceParam = new URL(request.url).searchParams.get('since');
    const since = sinceParam ? Number(sinceParam) : 0;
    return resultToHttp(await runner.getStatus(runId, token, { since }));
  }

  if (parts[1] === 'stop') {
    if (request.method !== 'POST') return fail(405, 'Method not allowed.');
    let stopOpts = {};
    try {
      const raw = await request.text();
      if (raw) {
        const body = JSON.parse(raw);
        if (body && typeof body === 'object' && body.endComputer) stopOpts = { endComputer: true };
      }
    } catch { /* ignore empty or non-JSON stop body */ }
    return resultToHttp(await runner.stop(runId, token, stopOpts));
  }

  if (parts[1] === 'download') {
    if (request.method !== 'POST') return fail(405, 'Method not allowed.');
    const parsed = await readJsonBody();
    if (parsed.error) return parsed.error;
    return resultToHttp(await runner.downloadFile(runId, token, parsed.body.path, key, username));
  }

  return fail(404, 'Not found.');
}
