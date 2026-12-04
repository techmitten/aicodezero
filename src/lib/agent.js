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

const CHAT = '/api/pollinations/agent/chat';
const COMPUTER = '/api/pollinations/agent/computer';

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
  }
}

const post = async (path, body, signal) => {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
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
// AgentErrors that end the run (signed out, out of Pollen, computer gone)
// are thrown.
const runTool = async (name, args, chatComputer, signal, { truncated = false } = {}) => {
  if (!args) {
    const output = truncated
      ? 'Error: tool arguments were truncated at the output token limit (invalid JSON). Split large writes into smaller pieces or write the file using a script via run_command.'
      : 'Error: the tool arguments were not valid JSON.';
    return { output, result: { error: 'Invalid arguments' } };
  }
  const computer = async (body) => {
    try {
      const result = await post(COMPUTER, { sandboxId: chatComputer.sandboxId || undefined, ...body }, signal);
      if (result?.sandboxId) chatComputer.sandboxId = result.sandboxId;
      return result;
    } catch (err) {
      if (err instanceof AgentError && err.ended) chatComputer.sandboxId = '';
      throw err;
    }
  };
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
export async function runAgent({ messages, computer, onEvent: listener = null, signal = null }) {
  const onEvent = (event) => listener?.(event);
  const convo = [...messages];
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
      if (!message.tool_calls?.length) return convo;
      for (const call of message.tool_calls) {
        const name = call.function?.name || '';
        const args = parseArgs(call);
        onEvent({ type: 'tool', id: call.id, name, args: args || {}, status: 'running' });
        const { output, result } = await runTool(name, args, computer, signal, { truncated });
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
