// "Submit to the App Store": people send in their own published projects
// through Web3Forms (lib/aicodezeroInbox.js). Nothing is listed until the AI Code Zero
// team approves it: scripts/storeAdd.js copies the site into store/apps and
// adds a pending entry to store/catalog.json, which goes live once it's
// marked approved and pushed.
import { AICODEZERO_SHOWCASE_KEY, COOLDOWN_MS, EMAIL_RE, looksLikeBot, postToAICodeZeroInbox } from '../aicodezeroInbox.js';

// --- Submissions -----------------------------------------------------------

export const SUBMISSION_KINDS = [
  { key: 'app', label: 'App' },
  { key: 'game', label: 'Game' },
];
export const MAX_NAME_LENGTH = 100;
export const MAX_PROJECT_NAME_LENGTH = 100;
export const MAX_URL_LENGTH = 500;
export const MAX_DESCRIPTION_LENGTH = 1000;

// The normalized address, or '' when it isn't a public http(s) page.
export const normalizeProjectUrl = (value = '') => {
  let text = value.trim();
  if (!text || text.length > MAX_URL_LENGTH) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
  if (url.username || url.password) return '';
  const host = url.hostname.toLowerCase();
  // Localhost and bare IPs only work on the sender's own machine/network.
  if (!host.includes('.') || host.endsWith('.local') || host.endsWith('.localhost')
    || /^[\d.]+$/.test(host) || host.startsWith('[')) return '';
  return url.href;
};

// '' when the form can be sent, otherwise what to fix.
export const validateStoreSubmission = ({
  name = '', email = '', projectName = '', projectUrl = '', kind = '', consent = false,
}) => {
  if (!name.trim()) return 'Enter your name.';
  if (!EMAIL_RE.test(email.trim())) return 'Enter a valid email address so we can tell you when it’s approved.';
  if (!projectName.trim()) return 'Enter your project’s name.';
  if (!projectUrl.trim()) return 'Enter the address where your project is published.';
  if (!normalizeProjectUrl(projectUrl)) return 'That address doesn’t look right. Use the public link to your published project, starting with https://';
  if (!SUBMISSION_KINDS.some((option) => option.key === kind)) return 'Choose whether it’s an app or a game.';
  if (!consent) return 'Tick the box to let us list your project in the App Store.';
  return '';
};

const SENT_MESSAGE = 'Thanks! Your project was submitted.';
let lastSentAt = -Infinity;

// Resolves to { ok, message }; never throws. `message` is shown to the user.
// `botcheck` is the hidden honeypot's value, `openedAt` when the form opened.
export const sendStoreSubmission = async (
  {
    name = '', email = '', projectName = '', projectUrl = '', kind = '', description = '', consent = false,
    botcheck = false, openedAt = -Infinity,
  },
  { fetchImpl = fetch, signal, now = Date.now } = {},
) => {
  const problem = validateStoreSubmission({ name, email, projectName, projectUrl, kind, consent });
  if (problem) return { ok: false, message: problem };
  const time = now();
  if (looksLikeBot({ botcheck, openedAt }, time)) return { ok: true, message: SENT_MESSAGE };
  if (time - lastSentAt < COOLDOWN_MS) {
    return { ok: false, message: 'You just submitted a project. Please wait a minute before sending another.' };
  }
  const title = projectName.trim().slice(0, MAX_PROJECT_NAME_LENGTH);
  const result = await postToAICodeZeroInbox({
    subject: `App Store submission: ${title}`,
    name: name.trim().slice(0, MAX_NAME_LENGTH),
    // Web3Forms uses `email` as the reply-to, so approving is one reply away.
    email: email.trim(),
    project_name: title,
    project_url: normalizeProjectUrl(projectUrl),
    project_type: SUBMISSION_KINDS.find((option) => option.key === kind).label,
    description: description.trim().slice(0, MAX_DESCRIPTION_LENGTH) || '(none)',
    permission_to_feature: 'Yes',
  }, { fetchImpl, signal, accessKey: AICODEZERO_SHOWCASE_KEY });
  if (!result.ok) return result;
  lastSentAt = time;
  return { ok: true, message: SENT_MESSAGE };
};
