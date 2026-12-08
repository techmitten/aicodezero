// "Contact" (Help > Contact in the side rail) emails the AI Code Zero team
// through Web3Forms (lib/aicodezeroInbox.js) with the contact key.
import {
  AICODEZERO_CONTACT_KEY, COOLDOWN_MS, EMAIL_RE, looksLikeBot, postToAICodeZeroInbox,
} from './aicodezeroInbox.js';

export const MAX_CONTACT_NAME_LENGTH = 120;
export const MAX_CONTACT_SUBJECT_LENGTH = 160;
export const MAX_CONTACT_LENGTH = 5000;
export const OPEN_CONTACT_EVENT = 'aicodezero:open-contact';

// '' when the form can be sent, otherwise what to fix.
export const validateContact = ({ name = '', email = '', message = '' }) => {
  if (!name.trim()) return 'Enter your name before sending.';
  if (!email.trim()) return 'Enter your email address so we can reply.';
  if (!EMAIL_RE.test(email.trim())) return 'That email address doesn’t look right.';
  if (!message.trim()) return 'Write your message before sending.';
  return '';
};

const SENT_MESSAGE = 'Thanks! Your message was sent.';
let lastSentAt = -Infinity;

// Resolves to { ok, message }; never throws. `message` is shown to the user.
export const sendContactMessage = async (
  { name = '', email = '', subject = '', message = '', botcheck = false, openedAt = -Infinity },
  { fetchImpl = fetch, signal, now = Date.now } = {},
) => {
  const problem = validateContact({ name, email, message });
  if (problem) return { ok: false, message: problem };
  const time = now();
  if (looksLikeBot({ botcheck, openedAt }, time)) return { ok: true, message: SENT_MESSAGE };
  if (time - lastSentAt < COOLDOWN_MS) {
    return { ok: false, message: 'You just sent a message. Please wait a minute before sending another.' };
  }
  const cleanSubject = subject.trim().slice(0, MAX_CONTACT_SUBJECT_LENGTH);
  const fields = {
    subject: cleanSubject ? `AI Code Zero contact: ${cleanSubject}` : 'AI Code Zero contact',
    name: name.trim().slice(0, MAX_CONTACT_NAME_LENGTH),
    email: email.trim(),
    message: message.trim().slice(0, MAX_CONTACT_LENGTH),
  };
  const result = await postToAICodeZeroInbox(fields, { fetchImpl, signal, accessKey: AICODEZERO_CONTACT_KEY });
  if (!result.ok) return result;
  lastSentAt = time;
  return { ok: true, message: SENT_MESSAGE };
};
