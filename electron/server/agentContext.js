// The Agent's conversation, kept sendable. Pure functions shared by the
// server (agentApi.js, which decides what reaches the model) and the page
// (src/lib/agent.js, which holds the conversation and saves it):
//
//   sanitizeMessages    only plain chat turns pass (server)
//   compactConversation keeps a long conversation inside a size budget
//   repairConversation  makes a conversation that was cut short (Stop, an
//                       error, a reload mid-run) valid to continue
//
// A conversation is a list of { role: 'user' | 'assistant' | 'tool', content }
// with assistant `tool_calls` and tool `tool_call_id`. A "task" is a user
// message and everything up to the next one. The page's user messages also
// carry a `uid` (matched to the chat bubble for edit-and-resend); it never
// reaches the model. A user message can carry `images`: data URLs of images
// the user attached, which the model sees with that message while it is the
// one being answered (withoutOldImages). They are not counted in the size
// budget, which MAX_MESSAGE_IMAGES and MAX_IMAGE_CHARS bound instead.

// Model calls the agent may make for one user message. The server tells the
// model its budget; the page counts them and marks the last one `final`.
export const AGENT_MAX_STEPS = 25;

// Chats saved before the agent checked syntax as it wrote hold follow-ups the
// page sent as the user after a failed lint. They are not the user's words.
export const AUTO_LINT_PREFIX = '[Auto-lint]';
export const isAutoLintMessage = (m) => m?.role === 'user' && String(m.content ?? '').startsWith(AUTO_LINT_PREFIX);
const isRealUser = (m) => m?.role === 'user' && !isAutoLintMessage(m);

export const MAX_MESSAGE_IMAGES = 4;
export const MAX_IMAGE_CHARS = 300_000;
const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const cleanImages = (value) => (Array.isArray(value)
  ? value.filter((url) => typeof url === 'string' && url.length <= MAX_IMAGE_CHARS && IMAGE_DATA_URL_RE.test(url)).slice(0, MAX_MESSAGE_IMAGES)
  : []);

// The conversation with images only on the last user message: older ones
// were seen when they were asked about, and resending them every turn would
// cost tokens and bytes. -> the same list when nothing changed.
export const withoutOldImages = (messages, { keepLast = true } = {}) => {
  if (!Array.isArray(messages)) return messages;
  const last = keepLast ? messages.findLastIndex(isRealUser) : -1;
  let changed = false;
  const out = messages.map((m, i) => {
    if (i === last || m?.role !== 'user' || !('images' in m)) return m;
    changed = true;
    const rest = { ...m };
    delete rest.images;
    return rest;
  });
  return changed ? out : messages;
};

// Compaction starts above MAX and goes down to TARGET, so the turns after it
// send an unchanged beginning (which the provider bills at its cached rate)
// instead of being trimmed a little differently every turn.
export const MAX_CONTEXT_BYTES = 240_000;
export const TARGET_CONTEXT_BYTES = 170_000;
// The newest tool results and calls, up to this much, are left whole.
const PROTECTED_BYTES = 60_000;
const BIG_OUTPUT = 400;
const BIG_ARGUMENTS = 1000;
const BIG_STRING = 200;
const SHORT_TEXT = 600;

const encoder = new TextEncoder();
const bytes = (text) => encoder.encode(String(text ?? '')).length;
const callsBytes = (m) => (Array.isArray(m?.tool_calls) && m.tool_calls.length ? bytes(JSON.stringify(m.tool_calls)) : 0);
export const messageBytes = (m) => bytes(m?.content) + callsBytes(m);
export const conversationBytes = (messages) => messages.reduce((n, m) => n + messageBytes(m), 0);

// Only plain chat turns pass: roles user/assistant/tool with string content,
// assistant tool calls and tool results, from the first user message on, and
// valid images on the last user message.
// -> the clean list, or null if it can't be read. The system prompt is
// always the server's.
export const sanitizeMessages = (input) => {
  if (!Array.isArray(input)) return null;
  const out = [];
  for (const m of input) {
    if (!m || typeof m !== 'object') return null;
    const content = typeof m.content === 'string' ? m.content : (m.content == null ? '' : null);
    if (content === null) return null;
    if (m.role === 'user') {
      const images = cleanImages(m.images);
      out.push(images.length ? { role: 'user', content, images } : { role: 'user', content });
    }
    else if (m.role === 'assistant') {
      const turn = { role: 'assistant', content };
      if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
        turn.tool_calls = m.tool_calls.map((call) => ({
          id: String(call?.id || ''),
          type: 'function',
          function: { name: String(call?.function?.name || ''), arguments: String(call?.function?.arguments || '') },
        }));
      }
      out.push(turn);
    } else if (m.role === 'tool') out.push({ role: 'tool', tool_call_id: String(m.tool_call_id || ''), content });
    else return null;
  }
  const firstUser = out.findIndex((m) => m.role === 'user');
  return firstUser === -1 ? null : withoutOldImages(out.slice(firstUser));
};

const callArgs = (call) => {
  try {
    const parsed = JSON.parse(call?.function?.arguments || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

// Tool-call arguments with their long strings (a written file's content, an
// edit's text) replaced by a note of their size. Always valid JSON, also for
// arguments that were cut off at the output limit.
const elideArguments = (raw) => {
  const text = String(raw ?? '');
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* cut off mid-JSON */ }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return JSON.stringify({ note: `[arguments elided: ${text.length} chars]` });
  }
  const out = {};
  for (const [key, value] of Object.entries(parsed)) {
    out[key] = typeof value === 'string' && value.length > BIG_STRING ? `[elided ${value.length} chars]` : value;
  }
  return JSON.stringify(out);
};

const elidedOutput = (content) => `[output elided to save context: ${String(content).length} chars. Run the command or read the file again if you need it.]`;

const withElidedCalls = (m) => ({
  ...m,
  tool_calls: m.tool_calls.map((call) => (String(call?.function?.arguments || '').length > BIG_ARGUMENTS
    ? { ...call, function: { ...call.function, arguments: elideArguments(call.function.arguments) } }
    : call)),
});

const shorten = (text) => {
  const value = String(text ?? '');
  return value.length > SHORT_TEXT ? `${value.slice(0, SHORT_TEXT)}… [shortened]` : value;
};

// An earlier task as the model needs to remember it: what was asked, what
// was answered, and which files it made. -> its messages, or the same list
// when there is nothing to drop.
const collapseTask = (task) => {
  if (!task.some((m) => m.role === 'tool' || m.tool_calls?.length || isAutoLintMessage(m))) return task;
  const [asked, ...rest] = task;
  const written = new Set();
  for (const m of rest) {
    for (const call of m.tool_calls || []) {
      const name = call?.function?.name;
      const filePath = (name === 'write_file' || name === 'edit_file') && callArgs(call)?.path;
      if (filePath) written.add(String(filePath));
    }
  }
  const answer = rest.findLast((m) => m.role === 'assistant' && !m.tool_calls?.length && m.content?.trim());
  const files = [...written].slice(0, 20);
  const digest = `[The steps of this earlier task are omitted to save context.${files.length ? ` Files written: ${files.join(', ')}${written.size > files.length ? ', …' : ''}.` : ''}]`;
  return [asked, { role: 'assistant', content: answer ? `${digest}\n\n${answer.content}` : digest }];
};

// Keeps `messages` within the budget. Under `maxBytes` the same list comes
// back, untouched. Over it, the conversation is reduced to `targetBytes`,
// least valuable first:
//   1. earlier tasks lose their tool calls and results (collapseTask);
//   2. the current task's older steps lose large file contents and outputs;
//   3. as a last resort, old texts are shortened.
// The last user message is never changed (the moderation pass is checked
// against it), no user message is removed, every tool call keeps its result,
// and the newest results stay whole.
export function compactConversation(messages, { maxBytes = MAX_CONTEXT_BYTES, targetBytes = TARGET_CONTEXT_BYTES } = {}) {
  if (!Array.isArray(messages) || conversationBytes(messages) <= maxBytes) return messages;
  let lastUser = messages.findLastIndex(isRealUser);
  if (lastUser === -1) lastUser = messages.findLastIndex((m) => m?.role === 'user');
  if (lastUser === -1) return messages;

  // 1. Earlier tasks, oldest first.
  const tasks = [];
  for (const m of messages.slice(0, lastUser)) {
    if (isRealUser(m) || !tasks.length) tasks.push([m]);
    else tasks.at(-1).push(m);
  }
  const current = messages.slice(lastUser);
  let size = conversationBytes(messages);
  for (let i = 0; i < tasks.length && size > targetBytes; i += 1) {
    const collapsed = collapseTask(tasks[i]);
    if (collapsed === tasks[i]) continue;
    size -= conversationBytes(tasks[i]) - conversationBytes(collapsed);
    tasks[i] = collapsed;
  }

  // 2. The current task: its newest results and calls are kept whole, up to
  // PROTECTED_BYTES (the very last of each always is).
  let protectedFrom = current.length;
  let kept = 0;
  for (let i = current.length - 1; i > 0; i -= 1) {
    kept += messageBytes(current[i]);
    if (kept > PROTECTED_BYTES && protectedFrom < current.length) break;
    protectedFrom = i;
  }
  const elide = (i) => {
    const m = current[i];
    let next = m;
    if (m.role === 'tool' && String(m.content ?? '').length > BIG_OUTPUT) next = { ...m, content: elidedOutput(m.content) };
    else if (m.role === 'assistant' && m.tool_calls?.length) next = withElidedCalls(m);
    if (next === m) return;
    size -= messageBytes(m) - messageBytes(next);
    current[i] = next;
  };
  for (let i = 1; i < protectedFrom && size > targetBytes; i += 1) elide(i);
  // Still too large: the protected steps too, except the newest result.
  const newestResult = current.findLastIndex((m) => m.role === 'tool');
  for (let i = protectedFrom; i < current.length && size > targetBytes; i += 1) {
    if (i !== newestResult) elide(i);
  }

  // 3. Old texts, oldest first. Ends whether or not the target was reached.
  const earlier = tasks.flat();
  for (let i = 0; i < earlier.length && size > targetBytes; i += 1) {
    const m = earlier[i];
    const content = shorten(m.content);
    if (content === m.content) continue;
    size -= bytes(m.content) - bytes(content);
    earlier[i] = { ...m, content };
  }
  return [...earlier, ...current];
}

const INTERRUPTED = '[Interrupted: the run stopped while this was in progress. It may or may not have run; check before relying on it.]';
const NOT_RUN = '[Not run: the run stopped before this step.]';

// Makes a conversation that was cut short valid to continue from, keeping
// the work already done:
//   - a tool call without its result gets one saying it was interrupted (the
//     first) or never ran (the rest); a result without its call is dropped;
//   - a last user message that never got any reply is removed, so a failed
//     send isn't sent twice. It comes back as `dropped`.
// -> { messages, dropped }. `messages` is the same list when nothing changed.
export function repairConversation(messages) {
  if (!Array.isArray(messages)) return { messages: [], dropped: null };
  const out = [];
  let changed = false;
  for (let i = 0; i < messages.length; i += 1) {
    const m = messages[i];
    if (m?.role === 'tool') {
      // A result with no call before it.
      changed = true;
      continue;
    }
    out.push(m);
    const calls = m?.role === 'assistant' && Array.isArray(m.tool_calls) ? m.tool_calls : [];
    if (!calls.length) continue;
    let answered = 0;
    while (answered < calls.length && messages[i + 1 + answered]?.role === 'tool') {
      out.push(messages[i + 1 + answered]);
      answered += 1;
    }
    i += answered;
    for (let missing = answered; missing < calls.length; missing += 1) {
      out.push({ role: 'tool', tool_call_id: String(calls[missing]?.id || ''), content: missing === answered ? INTERRUPTED : NOT_RUN });
      changed = true;
    }
  }
  let dropped = null;
  const lastUser = out.findLastIndex(isRealUser);
  if (lastUser !== -1 && !out.slice(lastUser + 1).some((m) => m.role === 'assistant')) {
    dropped = out[lastUser];
    out.length = lastUser;
    changed = true;
  }
  return { messages: changed ? out : messages, dropped };
}
