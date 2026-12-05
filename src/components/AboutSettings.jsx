import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Bug, Coffee, Cookie, ExternalLink, MessageSquare } from 'lucide-react';
import FeedbackModal from './FeedbackModal';
import { ConfirmedLink } from './ExternalLinkConfirm';
import { SECONDARY_BUTTON, SettingRow } from './SettingControls';
import LicensesSettings from './LicensesSettings';
import { isDesktop } from '../lib/desktop';
import { isAndroidApp } from '../lib/saveFile';
import { isWebRuntime, openCookiePreferences } from '../lib/cookieConsent';
import { CURRENT_VERSION } from '../lib/updates';

// Settings → About: logo, version and copyright, then the legal links and the
// open source licenses (once tabs of their own). The copyright line mirrors
// LICENSE; keep the two in sync.
// The buttons under the version: a brand-coloured edge, a shadow and a
// small icon move on hover (movement only when motion is allowed).
const ABOUT_BUTTON = `${SECONDARY_BUTTON} group transition-all duration-200 hover:border-brand hover:text-brand hover:shadow-md active:shadow-sm`;
const ICON_MOTION = 'transition-transform duration-200';
const CURRENT_YEAR = Math.max(2026, new Date().getFullYear());
const COPYRIGHT = `© ${CURRENT_YEAR} TechMitten LLC`;
const WEBSITE_URL = 'https://www.aicodezero.com';
const REPO_URL = 'https://github.com/TechMitten/aicodezero';
const BUG_REPORT_URL = `${REPO_URL}/issues/new`;
const KOFI_URL = 'https://ko-fi.com/techray';
const LEGAL_LINKS = [
  { id: 'legal-privacy', title: 'Privacy Policy', description: 'How AI Code Zero collects, uses and protects your data.', why: 'The Privacy Policy is published on the AI Code Zero website, not inside the app.', href: 'https://www.aicodezero.com/privacy' },
  { id: 'legal-terms', title: 'Terms of Service', description: 'The terms that apply when you use AI Code Zero.', why: 'The Terms of Service are published on the AI Code Zero website, not inside the app.', href: 'https://www.aicodezero.com/terms' },
  // A service, not shipped code (Publish talks to Surge's API with AI Code Zero'
  // own client, electron/server/surgeApi.js), so its terms go here, not under
  // Licenses.
  { id: 'legal-surge', title: 'Surge Terms of Service', description: 'Publish puts your sites online with Surge, a hosting service. Surge\u2019s own terms apply to what you publish. No Surge code is included in AI Code Zero.', why: 'Surge\u2019s own terms apply to what you publish, and they are hosted by Surge.', href: 'https://surge.sh/terms' },
];
// h3: the dialog's own title is the h2. scroll-mt keeps a heading clear of the panel's top edge after a jump.
const SECTION_CLASS = 'mt-8 mb-1 scroll-mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500 focus:outline-none';
const SECTIONS = [
  { id: 'about-legal', label: 'Legal' },
  { id: 'about-licenses', label: 'Licenses' },
];

// The links scroll the Settings panel itself rather than following the
// #hash, which would change the app's own URL. Focus moves to the heading so
// keyboard and screen reader users land there too.
function jumpTo(event, id) {
  event.preventDefault();
  const heading = document.getElementById(id);
  if (!heading) return;
  let reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* no matchMedia */ }
  heading.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  heading.focus({ preventScroll: true });
}

export default function AboutSettings() {
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  return (
    <>
    <div className="flex flex-col items-center py-6 text-center">
      {/* Two logos, one visible per theme (as in the side rail). */}
      <img src="/aicodezero-logo-dark.svg" alt="AI Code Zero" width={1756} height={271} className="hidden h-auto w-64 dark:block" />
      <img src="/aicodezero-logo-light.svg" alt="AI Code Zero" width={1756} height={271} className="block h-auto w-64 dark:hidden" />
      <p className="mt-3 text-sm font-semibold text-slate-700">
        Version {CURRENT_VERSION}
        <span className="font-normal text-slate-500"> · {isDesktop ? 'Desktop app' : isAndroidApp() ? 'Android app' : 'Browser version'}</span>
      </p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <ConfirmedLink href={WEBSITE_URL} why="To visit the AI Code Zero website for news, pricing and help." className={ABOUT_BUTTON}>
          <ExternalLink size={14} aria-hidden="true" className={`${ICON_MOTION} motion-safe:group-hover:translate-x-px motion-safe:group-hover:-translate-y-px`} />
          Website
        </ConfirmedLink>
        <ConfirmedLink href={REPO_URL} why="To show you AI Code Zero&rsquo;s source code, which is public on GitHub." className={ABOUT_BUTTON}>
          <ExternalLink size={14} aria-hidden="true" className={`${ICON_MOTION} motion-safe:group-hover:translate-x-px motion-safe:group-hover:-translate-y-px`} />
          Source code
        </ConfirmedLink>
        <ConfirmedLink href={BUG_REPORT_URL} why="Bug reports are filed on GitHub, so you need to describe the problem on that page." className={ABOUT_BUTTON}>
          <Bug size={14} aria-hidden="true" className={`${ICON_MOTION} motion-safe:group-hover:rotate-12`} />
          Report a bug
        </ConfirmedLink>
        <button type="button" onClick={() => setFeedbackOpen(true)} className={ABOUT_BUTTON}>
          <MessageSquare size={14} aria-hidden="true" className={`${ICON_MOTION} motion-safe:group-hover:scale-125`} />
          Send feedback
        </button>
        <ConfirmedLink href={KOFI_URL} why="To open Ko-fi in your browser so you can support development." className={ABOUT_BUTTON}>
          <Coffee size={14} aria-hidden="true" className={`${ICON_MOTION} motion-safe:group-hover:-rotate-12`} />
          Donate
        </ConfirmedLink>
      </div>
      <nav aria-label="About sections" className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm">
        {SECTIONS.map(({ id, label }) => (
          <a key={id} href={`#${id}`} onClick={(e) => jumpTo(e, id)} className="font-semibold text-indigo-600 hover:underline">
            {label}
          </a>
        ))}
      </nav>
      <p className="mt-6 text-xs text-slate-500">
        {COPYRIGHT}
        <br />
        Open source under the MIT License.
      </p>
    </div>

    <h3 id="about-legal" tabIndex={-1} className={SECTION_CLASS}>Legal</h3>
    {isWebRuntime() && (
      <SettingRow
        id="legal-cookies"
        title="Cookie Preferences"
        description="Manage optional analytics cookies and browser storage preferences for the web version."
        headingLevel={4}
      >
        <button type="button" onClick={openCookiePreferences} className={SECONDARY_BUTTON}>
          <Cookie size={14} aria-hidden="true" />
          Manage
        </button>
      </SettingRow>
    )}
    {LEGAL_LINKS.map(({ id, title, description, href, why }) => (
      <SettingRow key={id} id={id} title={title} description={description} headingLevel={4}>
        <ConfirmedLink href={href} why={why} className={SECONDARY_BUTTON}>
          <ExternalLink size={14} aria-hidden="true" />
          View
        </ConfirmedLink>
      </SettingRow>
    ))}

    <h3 id="about-licenses" tabIndex={-1} className={SECTION_CLASS}>Licenses</h3>
    <LicensesSettings />
    {feedbackOpen && createPortal(
      <FeedbackModal onClose={() => setFeedbackOpen(false)} />,
      document.body,
    )}
    </>
  );
}
