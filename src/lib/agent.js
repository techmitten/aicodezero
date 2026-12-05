// The Agent studio's loop, run in the page: ask the model (POST
// /api/pollinations/agent/chat), run the tools it calls on the user's
// computer (POST /api/pollinations/agent/computer), send the results back,
// and repeat until it answers without a tool call. Both run on the user's
// own Pollinations sign-in, which the host holds (electron/server/agentApi.js
// decides the model and tools); this file only drives the conversation,
// remembers which computer is the chat's, and reports each step to the UI.
//
// `computer` is one chat's { sandboxId } (createComputer): empty until the
// first tool call starts a computer, cleared when it ends.

import { generateRunKeyPair, unsealJsonWithPrivateKey } from './agentCrypto.js';

const CHAT = '/api/pollinations/agent/chat';
const COMPUTER = '/api/pollinations/agent/computer';
const RUNS = '/api/pollinations/agent/runs';
const RUN_TOKEN_HEADER = 'x-aicodezero-run-token';

export const createComputer = () => ({ sandboxId: '' });

// Whether the saved Pollinations sign-in can run the Agent:
// { signedIn, username, machines (true, false, or null if unknown) }.
export const agentStatus = async () => {
  try {
    const res = await fetch('/api/pollinations/agent', { headers: { accept: 'application/json' } });
    const data = await res.json();
    return res.ok ? data : { signedIn: false, machines: false, error: data?.error };
  } catch {
    return { signedIn: false, machines: false, error: 'Couldn’t reach AI Code Zero’s Pollinations service. Try again.' };
  }
};

export const AGENT_MAX_TURNS = 20;

// Truncates UI `items` and API `messages` at the `itemIndex`-th UI item (a
// `'user'` bubble), skipping synthetic `[Auto-lint]` user turns in `messages`
// so editing a past prompt restarts cleanly from that point and drops all
// subsequent turns.
export function truncateAgentHistory(items, messages, itemIndex) {
  const safeItems = Array.isArray(items) ? items : [];
  const safeMessages = Array.isArray(messages) ? messages : [];
  if (itemIndex < 0 || itemIndex >= safeItems.length || safeItems[itemIndex]?.kind !== 'user') {
    return { items: safeItems, messages: safeMessages, cutMsgIndex: safeMessages.length };
  }
  let userOrdinal = 0;
  for (let i = 0; i < itemIndex; i += 1) {
    if (safeItems[i]?.kind === 'user') userOrdinal += 1;
  }
  const realUserIndices = [];
  for (let i = 0; i < safeMessages.length; i += 1) {
    const m = safeMessages[i];
    if (m?.role === 'user' && !String(m.content || '').startsWith('[Auto-lint]')) {
      realUserIndices.push(i);
    }
  }
  const cutMsgIndex = realUserIndices[userOrdinal] ?? safeMessages.length;
  return {
    items: safeItems.slice(0, itemIndex),
    messages: safeMessages.slice(0, cutMsgIndex),
    cutMsgIndex,
  };
}

// A failure that stops the loop. `signIn` (sign in to Pollinations again,
// `machines` when the Machines permission is missing), `pollen`, `busy` and
// `ended` tell the UI what to offer.
export class AgentError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'AgentError';
    this.signIn = Boolean(info.signIn);
    this.machines = Boolean(info.machines);
    this.pollen = Boolean(info.pollen);
    this.busy = Boolean(info.busy);
    this.ended = Boolean(info.ended);
    this.cooldown = Boolean(info.cooldown);
    this.retryAfterSeconds = Number(info.retryAfterSeconds) || 0;
  }
}

const post = async (path, body, signal, extraHeaders = {}) => {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...extraHeaders },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AgentError('Could not reach the Agent. Check your internet connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new AgentError(data?.error || `The Agent request failed (${res.status}).`, data || {});
  return data;
};

const getJson = async (path, signal, extraHeaders = {}) => {
  let res;
  try {
    res = await fetch(path, { headers: { accept: 'application/json', ...extraHeaders }, signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new AgentError('Could not reach the Agent. Check your internet connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new AgentError(data?.error || `The Agent request failed (${res.status}).`, data || {});
  return data;
};

const parseArgs = (call) => {
  try {
    const args = JSON.parse(call.function?.arguments || '{}');
    return args && typeof args === 'object' ? args : {};
  } catch {
    return null;
  }
};

const callComputer = async (chatComputer, body, signal) => {
  try {
    const result = await post(COMPUTER, { sandboxId: chatComputer.sandboxId || undefined, ...body }, signal);
    if (result?.sandboxId) chatComputer.sandboxId = result.sandboxId;
    return result;
  } catch (err) {
    if (err instanceof AgentError && err.ended) chatComputer.sandboxId = '';
    throw err;
  }
};

// Runs one tool call. -> { output (for the model), result (for the UI) }.
// AgentErrors that end the run (signed out, out of Pollen, computer gone)
// are thrown.
const runTool = async (name, args, chatComputer, signal, { truncated = false } = {}) => {
  if (!args) {
    const output = truncated
      ? 'Error: tool arguments were truncated at the output token limit (invalid JSON). Split large writes into smaller pieces or write the file using a script via run_command.'
      : 'Error: the tool arguments were not valid JSON.';
    return { output, result: { error: 'Invalid arguments' } };
  }
  const computer = (body) => callComputer(chatComputer, body, signal);
  if (name === 'run_command') {
    const r = await computer({ action: 'run', command: String(args.command || ''), cwd: args.cwd, timeoutSeconds: args.timeout_seconds });
    const output = `exit code: ${r.exitCode ?? 'unknown'}\n--- stdout ---\n${r.stdout || ''}\n--- stderr ---\n${r.stderr || ''}`;
    return { output: r.error ? `Error: ${r.error}` : output, result: r };
  }
  if (name === 'read_file') {
    const r = await computer({ action: 'read', path: String(args.path || ''), start_line: args.start_line, end_line: args.end_line });
    return { output: r.error ? `Error: ${r.error}` : r.content, result: r };
  }
  if (name === 'write_file') {
    const r = await computer({ action: 'write', path: String(args.path || ''), content: String(args.content ?? '') });
    return { output: r.error ? `Error: ${r.error}` : `Wrote ${r.written} characters to ${args.path}.`, result: r };
  }
  if (name === 'edit_file') {
    const r = await computer({
      action: 'edit',
      path: String(args.path || ''),
      old_text: String(args.old_text ?? ''),
      new_text: String(args.new_text ?? ''),
    });
    return { output: r.error ? `Error: ${r.error}` : `Edited ${args.path}.`, result: r };
  }
  if (name === 'open_preview') {
    const r = await computer({ action: 'preview', port: args.port, path: args.path });
    return { output: r.error ? `Error: ${r.error}` : `Live preview opened at ${r.previewUrl}`, result: r };
  }
  if (name === 'lint') {
    const r = await computer({ action: 'lint', path: args.path });
    if (r.error) return { output: `Error: ${r.error}`, result: r };
    const text = [r.stdout, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join('\n') || '(no output)';
    return { output: `Lint ${r.ok ? 'passed' : 'failed'} (exit ${r.exitCode ?? 'unknown'}):\n${text}`, result: r };
  }
  return { output: `Error: there is no tool named ${name}.`, result: { error: 'Unknown tool' } };
};

const LINTABLE_EXT_RE = /\.(?:js|jsx|ts|tsx|mjs|cjs|json|py)$/i;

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

// Runs the agent on `messages` (the API conversation, ending with the new
// user message) until it answers. Calls onEvent with:
//   { type: 'thinking' }
//   { type: 'text', text }
//   { type: 'tool', id, name, args, status: 'running' | 'done', result? }
//   { type: 'computer', started: true }
// -> the conversation with the agent's turns added. Throws AgentError or an
// AbortError; the turns made before that are passed to onEvent already, and
// `partial` on the error holds the conversation so far.
export async function runAgent({ messages, computer, onEvent: listener = null, signal = null }) {
  const onEvent = (event) => listener?.(event);
  const convo = [...messages];
  const dirtyPaths = new Set();
  let autoLintRuns = 0;
  try {
    for (let turn = 0; turn < AGENT_MAX_TURNS; turn += 1) {
      onEvent({ type: 'thinking' });
      const { message, finishReason } = await post(CHAT, { messages: convo }, signal);
      const truncated = finishReason === 'length';
      convo.push(message);
      if (message.content?.trim()) {
        const suffix = truncated && !message.tool_calls?.length ? '\n\n*(Response hit the output limit — say “continue” for the rest.)*' : '';
        onEvent({ type: 'text', text: `${message.content}${suffix}` });
      }
      if (!message.tool_calls?.length) {
        if (!dirtyPaths.size || autoLintRuns >= 3 || turn + 1 >= AGENT_MAX_TURNS) return convo;
        const targetPath = dirtyPaths.size === 1 ? [...dirtyPaths][0] : commonParentDir(dirtyPaths);
        dirtyPaths.clear();
        autoLintRuns += 1;
        const lintId = `auto-lint-${turn}`;
        const lintArgs = { path: targetPath, auto: true };
        onEvent({ type: 'tool', id: lintId, name: 'lint', args: lintArgs, status: 'running' });
        const { output, result } = await runTool('lint', lintArgs, computer, signal);
        onEvent({ type: 'tool', id: lintId, name: 'lint', args: lintArgs, status: 'done', result });
        if (result?.ok || result?.exitCode === 0) return convo;
        convo.push({
          role: 'user',
          content: `[Auto-lint] Linting \`${targetPath}\` found issues:\n${output}\n\nFix these lint or syntax errors and verify before finishing.`,
        });
        continue;
      }
      const calls = message.tool_calls.map((call) => {
        const name = call.function?.name || '';
        const args = parseArgs(call);
        onEvent({ type: 'tool', id: call.id, name, args: args || {}, status: 'running' });
        return { call, name, args };
      });
      const execCall = async ({ call, name, args }) => {
        const { output, result } = await runTool(name, args, computer, signal, { truncated });
        if (result?.started) onEvent({ type: 'computer', started: true });
        if (name === 'open_preview' && result?.previewUrl) {
          onEvent({ type: 'preview', url: result.previewUrl, port: result.port, path: result.path || '/' });
        }
        if ((name === 'write_file' || name === 'edit_file') && !result?.error && LINTABLE_EXT_RE.test(String(args?.path || ''))) {
          dirtyPaths.add(String(args.path));
        } else if (name === 'lint' && !result?.error) {
          dirtyPaths.clear();
        } else if (name === 'run_command' && !result?.error && /\b(eslint|lint)\b/i.test(String(args?.command || ''))) {
          dirtyPaths.clear();
        }
        onEvent({ type: 'tool', id: call.id, name, args: args || {}, status: 'done', result });
        return { role: 'tool', tool_call_id: call.id, content: String(output ?? '') };
      };
      // If the sandbox isn't started yet, run the first call alone so all
      // concurrent calls share the same sandboxId.
      const results = !computer.sandboxId && calls.length > 1
        ? [await execCall(calls[0]), ...(await Promise.all(calls.slice(1).map(execCall)))]
        : await Promise.all(calls.map(execCall));
      convo.push(...results);
    }
    const note = `I stopped after ${AGENT_MAX_TURNS} steps. Say “continue” if you want me to keep going.`;
    convo.push({ role: 'assistant', content: note });
    onEvent({ type: 'text', text: note });
    return convo;
  } catch (err) {
    err.partial = convo;
    throw err;
  }
}

// Starts a server-side Agent run. When `background` is true (default), it
// continues even if the user closes the tab or powers off their computer; when
// false, the client polls while open and the run stops if the client leaves or
// disconnects. Generates a local RSA keypair so finished messages and output
// snapshots are encrypted at rest on the server using a privateKey that never
// leaves this device.
export async function startAgentRun({ messages, computer, moderationPass = '', background = true, signal = null }) {
  const { publicKey, privateKey } = await generateRunKeyPair();
  const res = await post(
    RUNS,
    {
      messages,
      publicKey,
      ...(computer?.sandboxId ? { sandboxId: computer.sandboxId } : {}),
      ...(moderationPass ? { moderationPass } : {}),
      ...(background === false ? { background: false } : {}),
    },
    signal,
  );
  return { ...res, privateKey };
}

export async function getAgentRun(runId, runToken, { since = 0, privateKey = '', signal = null } = {}) {
  const data = await getJson(
    `${RUNS}/${encodeURIComponent(runId)}${since > 0 ? `?since=${encodeURIComponent(String(since))}` : ''}`,
    signal,
    { [RUN_TOKEN_HEADER]: runToken },
  );
  if (data.encrypted && data.sealed) {
    let plain;
    try {
      plain = await unsealJsonWithPrivateKey(data.sealed, privateKey);
    } catch {
      throw new AgentError('Could not decrypt this Agent run on this device.');
    }
    const allEvents = Array.isArray(plain.events) ? plain.events : [];
    return {
      ...data,
      ...plain,
      events: since > 0 ? allEvents.filter((e) => e.seq > since) : allEvents,
    };
  }
  return data;
}

export const stopAgentRun = (runId, runToken, { keepalive = false, endComputer = false } = {}) => fetch(
  `${RUNS}/${encodeURIComponent(runId)}/stop`,
  {
    method: 'POST',
    headers: { 'content-type': 'application/json', [RUN_TOKEN_HEADER]: runToken },
    body: JSON.stringify(endComputer ? { endComputer: true } : {}),
    ...(keepalive ? { keepalive: true } : {}),
  },
).catch(() => {});

export const deleteAgentRun = (runId, runToken) => fetch(
  `${RUNS}/${encodeURIComponent(runId)}`,
  { method: 'DELETE', headers: { [RUN_TOKEN_HEADER]: runToken } },
).catch(() => {});

export const downloadRunOutputFile = async (runId, runToken, path, privateKey = '') => {
  const res = await post(
    `${RUNS}/${encodeURIComponent(runId)}/download`,
    { path },
    null,
    { [RUN_TOKEN_HEADER]: runToken },
  );
  const { name, base64 } = res.encrypted && res.envelope
    ? await unsealJsonWithPrivateKey(res.envelope, privateKey)
    : res;
  const bytes = Uint8Array.from(atob(base64 || ''), (c) => c.charCodeAt(0));
  return { name, blob: new Blob([bytes], { type: 'application/octet-stream' }) };
};

const waitPoll = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) {
    reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    return;
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  const onAbort = () => {
    clearTimeout(timer);
    reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  };
  signal?.addEventListener('abort', onAbort, { once: true });
});

// Polls a background Agent run until it finishes, emitting each new event in
// order. Tolerates brief transient network glitches while polling.
export async function followAgentRun({ runId, runToken, privateKey = '', computer, since = 0, onEvent: listener = null, signal = null }) {
  const onEvent = (event) => listener?.(event);
  let cursor = since;
  let transientFailures = 0;

  while (true) {
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    let data;
    try {
      data = await getAgentRun(runId, runToken, { since: cursor, privateKey, signal });
      transientFailures = 0;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      transientFailures += 1;
      if (transientFailures > 3 || (err instanceof AgentError && (err.signIn || err.pollen || err.machines))) throw err;
      await waitPoll(1500, signal);
      continue;
    }

    if (computer && data.sandboxId !== undefined) computer.sandboxId = data.sandboxId || '';
    for (const event of (data.events || [])) {
      if (typeof event.seq === 'number') cursor = Math.max(cursor, event.seq);
      onEvent(event);
    }

    if (data.status === 'done' || data.status === 'stopped') return data;
    if (data.status === 'error') {
      const err = new AgentError(data.error || 'Something went wrong.', data.errorInfo || {});
      err.partial = data.messages;
      err.runData = data;
      throw err;
    }

    await waitPoll(650, signal);
  }
}

// Deletes the chat's computer, with a request that outlives the page if it
// is closing.
export function endComputer(computer) {
  const sandboxId = computer?.sandboxId;
  if (!sandboxId) return Promise.resolve();
  computer.sandboxId = '';
  return fetch(COMPUTER, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'end', sandboxId }),
    keepalive: true,
  }).catch(() => {});
}

// The Files panel: what the agent saved in the computer's outputs folder.
// -> { running, files: [{ path, size, modified }], more }. Never starts a
// computer or extends its time.
export const listOutputFiles = async (computer, signal = null) => {
  if (!computer?.sandboxId) return { running: false, files: [] };
  return post(COMPUTER, { action: 'list', sandboxId: computer.sandboxId }, signal);
};

// One file from the outputs folder (`path` as listed) as { name, blob }.
export const downloadOutputFile = async (computer, path) => {
  const { name, base64 } = await post(COMPUTER, { action: 'download', sandboxId: computer?.sandboxId || undefined, path });
  const bytes = Uint8Array.from(atob(base64 || ''), (c) => c.charCodeAt(0));
  return { name, blob: new Blob([bytes], { type: 'application/octet-stream' }) };
};

const UPLOAD_WRITE_LIMIT = 400_000;
const UPLOAD_APPEND_CHARS = 240_000;

const bytesToBase64 = (bytes) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

// Uploads a user-attached text file to /home/user/uploads on the chat's
// computer, chunking larger files so each request stays within server limits.
export async function uploadInputFile(computer, name, content, signal = null) {
  const base = String(name || '').split(/[\\/]/).pop() || '';
  const safeName = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '') || 'attachment.txt';
  const path = `/home/user/uploads/${safeName}`;
  const text = String(content ?? '');
  const first = text.slice(0, UPLOAD_WRITE_LIMIT);
  const res = await callComputer(computer, { action: 'write', path, content: first }, signal);
  if (res?.error) throw new AgentError(res.error);
  const started = Boolean(res?.started);

  if (text.length > UPLOAD_WRITE_LIMIT) {
    const encoder = new TextEncoder();
    const quotedPath = `'${path.replace(/'/g, `'\\''`)}'`;
    for (let offset = UPLOAD_WRITE_LIMIT; offset < text.length; offset += UPLOAD_APPEND_CHARS) {
      const b64 = bytesToBase64(encoder.encode(text.slice(offset, offset + UPLOAD_APPEND_CHARS)));
      const appendRes = await callComputer(computer, {
        action: 'run',
        command: `printf '%s' '${b64}' | base64 -d >> ${quotedPath}`,
      }, signal);
      if (appendRes?.error || (appendRes?.exitCode != null && appendRes.exitCode !== 0)) {
        throw new AgentError(appendRes?.error || `Could not upload ${safeName}.`);
      }
    }
  }
  return { path, started };
}
