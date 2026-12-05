import { OPEN_CONTACT_EVENT } from '../lib/contact';
import { TERMS_URL } from '../lib/legal';

const LINK_CLASS = 'underline font-semibold hover:opacity-80 cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-current rounded-xs';
const TOKEN_RE = /(Terms of Use|contact us)/gi;

/** Renders an error string, turning "Terms of Use" and "contact us" into interactive links. */
export default function ErrorText({ text }) {
  const str = String(text || '');
  const parts = str.split(TOKEN_RE);
  if (parts.length === 1) return str;

  return parts.map((part, i) => {
    const lower = part.toLowerCase();
    if (lower === 'terms of use') {
      return (
        <a
          key={i}
          href={TERMS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={LINK_CLASS}
        >
          {part}
        </a>
      );
    }
    if (lower === 'contact us') {
      return (
        <button
          key={i}
          type="button"
          onClick={() => window.dispatchEvent(new CustomEvent(OPEN_CONTACT_EVENT))}
          className={LINK_CLASS}
        >
          {part}
        </button>
      );
    }
    return part;
  });
}
