// The forms that email the AI Code Zero team ("Request a connector", "Submit to
// the App Store", feedback, AI image reports) post through Web3Forms. These are the only places the app
// itself contacts Web3Forms, and only when the user presses Send. The access
// key is public by design: it can only deliver mail to the AI Code Zero inbox, so
// it is fine in the bundle.
import { CURRENT_VERSION } from './updates.js';

export const WEB3FORMS_URL = 'https://api.web3forms.com/submit';
export const AICODEZERO_FORMS_KEY = '5a07b322-1b3a-45aa-8b86-f15abfe946eb';
// Feedback has its own Web3Forms key (and so its own inbox settings).
export const AICODEZERO_FEEDBACK_KEY = '266c8e83-a873-48b7-9069-04ecd62e291b';
// So do App Store submissions (the key keeps its old name: same inbox).
export const AICODEZERO_SHOWCASE_KEY = '5c60bd75-0740-4d36-b7c4-6df294a1cda9';
// General Contact page has its own Web3Forms key.
export const AICODEZERO_CONTACT_KEY = 'ee637fbd-da48-4136-9119-806d3757712b';
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Basic bot protection. It only stops scripts that drive the forms; the key is
// public, so anything posting to Web3Forms directly is Web3Forms' own spam
// filtering to catch. A filled honeypot or a send faster than a person could
// type looks like success to the sender, so a bot learns nothing.
export const MIN_FILL_MS = 3000;
export const COOLDOWN_MS = 60_000;

// True when the send should be dropped silently (honeypot or too fast).
export const looksLikeBot = ({ botcheck = false, openedAt = -Infinity }, time) => (
  Boolean(botcheck) || time - openedAt < MIN_FILL_MS
);

// Posts `fields` (plus the key, version and Web3Forms' own honeypot) and
// resolves to { ok, message }; never throws. On failure `message` is shown to
// the user, and is '' when the send was aborted by closing the dialog.
export const postToAICodeZeroInbox = async (fields, { fetchImpl = fetch, signal, accessKey = AICODEZERO_FORMS_KEY } = {}) => {
  const body = {
    access_key: accessKey,
    from_name: 'AI Code Zero',
    ...fields,
    app_version: CURRENT_VERSION,
    // Web3Forms' own honeypot field: it rejects submissions where it is set.
    botcheck: false,
  };
  try {
    const response = await fetchImpl(WEB3FORMS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const reply = await response.json().catch(() => ({}));
    if (response.ok && reply.success) return { ok: true, message: '' };
    return { ok: false, message: reply.message ? `It wasn’t sent: ${reply.message}` : 'It wasn’t sent. Please try again in a moment.' };
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, message: '' };
    return { ok: false, message: 'It couldn’t be sent. Check your internet connection and try again.' };
  }
};
