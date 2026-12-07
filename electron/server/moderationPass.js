// Signed moderation passes: proves a request cleared AI Code Zero's moderation
// gate before the client or backend may spend the user's Pollen key on image
// generation or Live Agent turns. Fetch + Web Crypto primitives only.

export const MODERATION_PASS_TTL_MS = 10 * 60 * 1000;
// The Agent loop runs in the page and resends the user's message, with its
// pass, on every turn of one task, so a pass must outlast a long task.
export const AGENT_PASS_TTL_MS = 60 * 60 * 1000;
// Prefixed by AgentWorkspace.jsx to the first message after the chat's
// computer was deleted. Shared so the pass check strips exactly what the page
// added (a mismatch here rejects every such message's moderation pass).
export const AGENT_REOPENED_NOTE = '(This chat was reopened later. Your earlier computer and every file on it were deleted when the chat ended, so a new, empty computer is used from now on.)';
const REOPENED_NOTE = AGENT_REOPENED_NOTE;
// The note AgentWorkspace.jsx adds to a message for each file attached to it,
// after what the user typed. Shared so the pass check strips exactly what the
// page added. `name` is shown as the user's file was called.
export const agentAttachedNote = (path, name, size) => `Attached file saved on your computer at \`${path}\` (${String(name || '').replace(/[\n\r]+/g, ' ').slice(0, 200)}, ${size}). Use \`read_file\` or \`run_command\` to inspect it.`;
const ATTACHED_NOTE = 'Attached file saved on your computer at `/home/user/uploads/[^`\\n]{1,200}` \\([^\\n]{1,250}\\)\\. Use `read_file` or `run_command` to inspect it\\.';
const ONLY_NOTES_RE = new RegExp(`^${ATTACHED_NOTE}(?:\\n\\n${ATTACHED_NOTE})*$`);
const TRAILING_NOTES_RE = new RegExp(`(?:\\n\\n${ATTACHED_NOTE})+$`);

const b64urlEncode = (bytes) => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
};

const b64urlDecode = (text) => {
  const padded = String(text || '').replace(/-/g, '+').replace(/_/g, '/');
  const mod = padded.length % 4;
  const normalized = mod ? `${padded}${'='.repeat(4 - mod)}` : padded;
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const sha256Hex = async (value) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value || '')));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

const importHmacKey = (secret) => crypto.subtle.importKey(
  'raw',
  new TextEncoder().encode(secret),
  { name: 'HMAC', hash: 'SHA-256' },
  false,
  ['sign', 'verify'],
);

export function passSecretFor(env = {}) {
  const explicit = String(env?.MODERATION_PASS_SECRET ?? '').trim();
  if (explicit) return explicit;
  const modKey = String(env?.OPENAI_MODERATION_API_KEY ?? '').trim();
  return modKey ? `aicodezero-modpass:${modKey}` : '';
}

export const moderationSubjectHash = ({ text = '', images = [] }) => {
  const normalizedText = String(text || '').trim();
  const normalizedImages = Array.isArray(images) ? images : [];
  return sha256Hex(`${normalizedText}\n${normalizedImages.join('\n')}`);
};

export async function signModerationPass({
  secret,
  text = '',
  images = [],
  splitAt = null,
  now = Date.now,
}) {
  if (!secret) return '';
  const trimmed = String(text || '').trim();
  const h = await moderationSubjectHash({ text: trimmed, images });
  const hasSplit = Number.isInteger(splitAt) && splitAt >= 0 && splitAt <= trimmed.length;
  const ph = hasSplit ? await moderationSubjectHash({ text: trimmed.slice(0, splitAt), images }) : '';
  const payload = {
    v: 1,
    exp: now() + MODERATION_PASS_TTL_MS,
    h,
    ...(ph && ph !== h ? { ph } : {}),
  };
  const body = b64urlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  return `${body}.${b64urlEncode(sig)}`;
}

export async function verifyModerationPass(token, {
  secret,
  expectedText = null,
  expectedImages = [],
  allowPrefixMatch = false,
  now = Date.now,
}) {
  if (!secret) return { ok: true, skipped: true };
  if (typeof token !== 'string' || !token.includes('.')) return { ok: false, error: 'Missing or invalid moderation pass.' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, error: 'Invalid moderation pass.' };
  const [body, sigPart] = parts;
  let payload;
  let sigBytes;
  try {
    sigBytes = b64urlDecode(sigPart);
    const key = await importHmacKey(secret);
    const valid = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(body));
    if (!valid) return { ok: false, error: 'Invalid moderation pass.' };
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body)));
  } catch {
    return { ok: false, error: 'Invalid moderation pass.' };
  }
  if (!payload || payload.v !== 1 || typeof payload.exp !== 'number' || typeof payload.h !== 'string') {
    return { ok: false, error: 'Invalid moderation pass.' };
  }
  if (payload.exp <= now()) return { ok: false, error: 'Moderation pass expired. Try again.' };
  if (expectedText !== null) {
    const expectedHash = await moderationSubjectHash({ text: expectedText, images: expectedImages });
    const matchesFull = expectedHash === payload.h;
    const matchesPrefix = allowPrefixMatch && typeof payload.ph === 'string' && expectedHash === payload.ph;
    if (!matchesFull && !matchesPrefix) {
      return { ok: false, error: 'Moderation pass does not match this request.' };
    }
  }
  return { ok: true, payload };
}

// Extracts the user prompt text checked by AgentWorkspace.jsx from the last
// user message in `messages` (stripping only the exact REOPENED_NOTE prefix and
// the attached-file notes after the text, agentAttachedNote).
export function extractAgentUserPrompt(messages) {
  if (!Array.isArray(messages) || !messages.length) return null;
  const lastUser = messages.findLast((m) => m?.role === 'user');
  if (!lastUser || typeof lastUser.content !== 'string') return null;
  let text = lastUser.content;
  if (text === REOPENED_NOTE) text = '';
  else if (text.startsWith(`${REOPENED_NOTE}\n\n`)) text = text.slice(`${REOPENED_NOTE}\n\n`.length);
  text = ONLY_NOTES_RE.test(text) ? '' : text.replace(TRAILING_NOTES_RE, '');
  return text.trim();
}

// Checks an Agent turn's pass against the user's message it answers (see
// extractAgentUserPrompt), allowing AGENT_PASS_TTL_MS from when it was issued.
export async function verifyAgentModerationPass(token, messages, { secret, now = Date.now }) {
  const prompt = extractAgentUserPrompt(messages);
  if (prompt === null) return { ok: false, error: 'Invalid conversation message.' };
  const extra = AGENT_PASS_TTL_MS - MODERATION_PASS_TTL_MS;
  return verifyModerationPass(token, { secret, expectedText: prompt, allowPrefixMatch: true, now: () => now() - extra });
}

// Whether a /chat call starts a new task (the user's message is last) rather
// than continuing one with tool results. Abuse limits count tasks, not steps.
// Every user message counts: the page sends nothing as the user but what the
// user typed.
export const isNewAgentTask = (messages) => (Array.isArray(messages) ? messages.at(-1) : null)?.role === 'user';
