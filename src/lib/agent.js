// The Agent studio's loop, run in the page: ask the model (POST
// /api/agent/chat), run the tools it calls on the user's computer (POST
// /api/agent/computer), send the results back, and repeat until it answers
// without a tool call. The server (electron/server/agentApi.js) holds the
// Pollinations key and decides the model, tools, sandbox and limits; this
// file only drives the conversation and reports each step to the UI.
import { agentAuthHeaders } from './agentSignIn.js';

export const AGENT_MAX_TURNS = 20;

// A failure that stops the loop. `signIn`, `limit`, `busy` and `ended` tell
// the UI what to offer.
export class AgentError extends Error {
  constructor(message, info = {}) {
    super(message);
    this.name = 'AgentError';
    this.signIn = Boolean(info.signIn);
    this.limit = info.limit || null;
    this.busy = Boolean(info.busy);
    this.ended = Boolean(info.ended);
  }
}

// The last Authorization header, so the computer can still be ended while
// the page is closing (no time to ask Clerk for a fresh token then).
let lastAuth = {};

const post = async (path, body, signal) => {
  const auth = await agentAuthHeaders();
  if (auth.authorization) lastAuth = auth;
  let res;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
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

const parseArgs = (call) => {
  try {
    const args = JSON.parse(call.function?.arguments || '{}');
    return args && typeof args === 'object' ? args : {};
  } catch {
    return null;
  }
};

// Runs one tool call. -> { output (for the model), result (for the UI) }.
// AgentErrors that end the run (signed out, limit, computer gone) are thrown.
const runTool = async (name, args, conversationId, signal) => {
  if (!args) return { output: 'Error: the tool arguments were not valid JSON.', result: { error: 'Invalid arguments' } };
  const computer = (body) => post('/api/agent/computer', { conversationId, ...body }, signal);
  if (name === 'run_command') {
    const r = await computer({ action: 'run', command: String(args.command || ''), cwd: args.cwd, timeoutSeconds: args.timeout_seconds });
    const output = `exit code: ${r.exitCode ?? 'unknown'}\n--- stdout ---\n${r.stdout || ''}\n--- stderr ---\n${r.stderr || ''}`;
    return { output: r.error ? `Error: ${r.error}` : output, result: r };
  }
  if (name === 'read_file') {
    const r = await computer({ action: 'read', path: String(args.path || '') });
    return { output: r.error ? `Error: ${r.error}` : r.content, result: r };
  }
  if (name === 'write_file') {
    const r = await computer({ action: 'write', path: String(args.path || ''), content: String(args.content ?? '') });
    return { output: r.error ? `Error: ${r.error}` : `Wrote ${r.written} characters to ${args.path}.`, result: r };
  }
  return { output: `Error: there is no tool named ${name}.`, result: { error: 'Unknown tool' } };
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
export async function runAgent({ messages, conversationId, onEvent: listener = null, signal = null }) {
  const onEvent = (event) => listener?.(event);
  const convo = [...messages];
  try {
    for (let turn = 0; turn < AGENT_MAX_TURNS; turn += 1) {
      onEvent({ type: 'thinking' });
      const { message } = await post('/api/agent/chat', { messages: convo }, signal);
      convo.push(message);
      if (message.content?.trim()) onEvent({ type: 'text', text: message.content });
      if (!message.tool_calls?.length) return convo;
      for (const call of message.tool_calls) {
        const name = call.function?.name || '';
        const args = parseArgs(call);
        onEvent({ type: 'tool', id: call.id, name, args: args || {}, status: 'running' });
        const { output, result } = await runTool(name, args, conversationId, signal);
        if (result?.started) onEvent({ type: 'computer', started: true });
        onEvent({ type: 'tool', id: call.id, name, args: args || {}, status: 'done', result });
        convo.push({ role: 'tool', tool_call_id: call.id, content: String(output ?? '') });
      }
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

// Deletes this conversation's computer. `closing`: the page is going away,
// so use the last token and a request that outlives the page.
export function endComputer(conversationId, { closing = false } = {}) {
  if (!conversationId) return Promise.resolve();
  const send = (auth) => fetch('/api/agent/computer', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...auth },
    body: JSON.stringify({ action: 'end', conversationId }),
    keepalive: true,
  }).catch(() => {});
  if (closing) return send(lastAuth);
  return agentAuthHeaders().then(send);
}

// The Files panel: what the agent saved in the computer's outputs folder.
// -> { running, files: [{ path, size, modified }], more }. Never starts a
// computer or extends its time.
export const listOutputFiles = (conversationId, signal = null) => post('/api/agent/computer', { action: 'list', conversationId }, signal);

// One file from the outputs folder (`path` as listed) as { name, blob }.
export const downloadOutputFile = async (conversationId, path) => {
  const { name, base64 } = await post('/api/agent/computer', { action: 'download', conversationId, path });
  const bytes = Uint8Array.from(atob(base64 || ''), (c) => c.charCodeAt(0));
  return { name, blob: new Blob([bytes], { type: 'application/octet-stream' }) };
};
