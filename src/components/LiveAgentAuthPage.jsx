import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Clock,
  Eye,
  FolderDown,
  KeyRound,
  Loader2,
  LockKeyhole,
  Paperclip,
  ShieldCheck,
  Terminal,
  UserPlus,
} from 'lucide-react';
import '../styles/app/live-agent-auth.css';
import { DOCS_URL, GITHUB_URL } from '../lib/constants';
import { PRIVACY_URL, TERMS_URL } from '../lib/legal';
import { ConfirmedLink } from './ExternalLinkConfirm';

const CAPABILITIES = [
  {
    Icon: Terminal,
    title: 'Private Linux sandbox',
    description: 'Runs real shell commands, installs npm and Python packages, and executes code inside an isolated Debian environment.',
  },
  {
    Icon: FolderDown,
    title: 'Creates & downloads real files',
    description: 'Generates reports, data analyses, scripts, and multi-file projects you can download individually or all at once as a .zip.',
  },
  {
    Icon: Eye,
    title: 'Live web preview & linting',
    description: 'Starts local dev servers inside the sandbox, previews web apps live, and automatically checks syntax as it builds.',
  },
  {
    Icon: Paperclip,
    title: 'Multi-file uploads & web tools',
    description: 'Attach up to 10 files or images at once — PDFs, spreadsheets, docs, or code — and let the agent inspect or transform them.',
  },
];

const SAFEGUARDS = [
  {
    Icon: ShieldCheck,
    title: 'Bound to your account',
    detail: 'Each computer is cryptographically tied to your signed-in account so no one else can reach your files or session.',
  },
  {
    Icon: Clock,
    title: 'Auto-cleans when idle',
    detail: 'Sandboxes spin up on your first tool call and automatically delete when your chat ends or after about 5 minutes idle.',
  },
  {
    Icon: KeyRound,
    title: 'Uses your own AI key',
    detail: 'The conversation runs on the AI provider you choose in Settings → AI, while the cloud computer runs on our sandbox cluster.',
  },
];

// Shown inside the studio stage when an unauthenticated user clicks Live Agent
// mode (or opens /live-agent). Explains what Live Agent does and why sign-in is
// required without abruptly popping open an auth modal, while offering a fast
// sign-in route at the top for users who already know how Live Agent works.
export default function LiveAgentAuthPage({
  authEnabled = true,
  authLoaded = true,
  onSignIn,
  onSignUp,
  onBack,
}) {
  const canAuth = authEnabled && authLoaded;

  const handleQuickSignIn = (event) => {
    event.preventDefault();
    if (canAuth) onSignIn?.();
  };

  return (
    <main
      id="live-agent-auth-page"
      className="live-agent-auth mx-auto w-full max-w-4xl flex-1 px-4 sm:px-6 md:px-10"
      aria-labelledby="live-agent-auth-title"
    >
      <div className="live-agent-auth-topbar">
        <button
          type="button"
          onClick={onBack}
          className="studio-nav-link studio-focus live-agent-auth-back cursor-pointer"
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>Back to studios</span>
        </button>

        {authEnabled && (
          <a
            href="/live-agent/signin"
            onClick={handleQuickSignIn}
            aria-disabled={!canAuth}
            className={`live-agent-auth-quick studio-focus${!canAuth ? ' pointer-events-none opacity-60' : ''}`}
          >
            <span className="studio-text-muted font-medium">Already know Live Agent?</span>
            <span className="live-agent-auth-quick-cta">
              Sign in <ArrowRight size={14} aria-hidden="true" />
            </span>
          </a>
        )}
      </div>

      <header className="live-agent-auth-hero">
        <div>
          <span className="live-agent-auth-eyebrow">
            <span className="live-agent-auth-dot" aria-hidden="true" />
            Live Agent · Sign-in required
          </span>

          <h1 id="live-agent-auth-title" className="studio-text-strong">
            Give your AI its own <span>Linux computer.</span>
          </h1>

          <p className="live-agent-auth-subtitle studio-text-muted">
            Live Agent goes beyond chat by spinning up a private cloud computer where your AI can write
            and run code, install packages, inspect your files, and preview results. Because each session
            provisions real compute, signing in is required before you start.
          </p>

          <div className="live-agent-auth-actions">
            {!authLoaded ? (
              <div className="live-agent-auth-notice studio-text-muted" role="status">
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                <span>Checking your sign-in status…</span>
              </div>
            ) : authEnabled ? (
              <>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="live-agent-auth-primary studio-focus"
                >
                  <LockKeyhole size={16} aria-hidden="true" />
                  <span>Sign in to use Live Agent</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </button>
                {onSignUp && (
                  <button
                    type="button"
                    onClick={onSignUp}
                    className="studio-ghost-btn studio-focus live-agent-auth-secondary"
                  >
                    <UserPlus size={15} aria-hidden="true" />
                    <span>Create a free account</span>
                  </button>
                )}
              </>
            ) : (
              <div className="live-agent-auth-notice studio-text-muted" role="status">
                <LockKeyhole size={15} aria-hidden="true" />
                <span>Sign-in is not configured on this server yet. Add Clerk keys to enable Live Agent.</span>
              </div>
            )}
          </div>
        </div>

        <div className="live-agent-auth-hero-visual">
          <div className="live-agent-auth-hero-glow" aria-hidden="true" />
          <img
            src="/live-agent-hero.jpg"
            alt="AI Code Zero Live Agent mascot beside a Linux terminal window"
            className="live-agent-auth-hero-img"
            decoding="async"
          />
        </div>
      </header>

      <section aria-labelledby="live-agent-capabilities-heading">
        <h2 id="live-agent-capabilities-heading" className="live-agent-auth-section-title studio-text-soft">
          What Live Agent will do
        </h2>
        <div className="live-agent-auth-showcase">
          <figure className="live-agent-auth-visual-card">
            <img
              src="/live-agent-sandbox.jpg"
              alt="Isolated cloud Linux sandbox connected to a terminal and output folder"
              loading="lazy"
              decoding="async"
            />
            <figcaption className="live-agent-auth-visual-caption">
              <strong>Isolated cloud workspace</strong>
              <span>Every session runs in its own Linux container with terminal access, file storage, and live previews.</span>
            </figcaption>
          </figure>

          <div className="live-agent-auth-grid">
            {CAPABILITIES.map(({ Icon, title, description }) => (
              <article key={title} className="live-agent-auth-card">
                <span className="live-agent-auth-icon" aria-hidden="true">
                  <Icon size={18} />
                </span>
                <h3 className="mt-3 text-[15px] font-semibold studio-text-strong">{title}</h3>
                <p className="mt-1.5 text-[13.5px] leading-relaxed studio-text-muted">{description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="live-agent-auth-why" aria-labelledby="live-agent-why-heading">
        <div className="live-agent-auth-why-layout">
          <div className="live-agent-auth-security-frame">
            <img
              src="/live-agent-security.jpg"
              alt="Shield and keycard representing account-bound sandbox security"
              loading="lazy"
              decoding="async"
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <LockKeyhole size={16} className="shrink-0 studio-text-strong" aria-hidden="true" />
              <h2 id="live-agent-why-heading" className="text-sm font-semibold studio-text-strong">
                Why sign-in is required
              </h2>
            </div>
            <p className="mt-1.5 text-[13.5px] leading-relaxed studio-text-muted">
              Signing in protects your private sandbox from other visitors and prevents automated abuse on
              shared cloud compute. Once you sign in, you’ll be taken straight into Live Agent.
            </p>

            <div className="live-agent-auth-pillars">
              {SAFEGUARDS.map(({ Icon, title, detail }) => (
                <div key={title} className="flex items-start gap-2.5">
                  <Icon size={16} className="mt-0.5 shrink-0 studio-text-soft" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[13px] font-semibold studio-text-strong">{title}</p>
                    <p className="mt-0.5 text-xs leading-relaxed studio-text-muted">{detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <footer className="live-agent-auth-footer studio-text-soft">
        <span>
          Direct sign-in link for returning users:{' '}
          <code className="rounded bg-black/10 px-1.5 py-0.5 text-xs studio-text-strong dark:bg-white/10">
            /live-agent/signin
          </code>
        </span>
        <nav className="live-agent-auth-footer-links" aria-label="Legal and project links">
          <ConfirmedLink
            href={PRIVACY_URL}
            className="studio-nav-link studio-focus rounded font-medium"
          >
            Privacy Policy
          </ConfirmedLink>
          <ConfirmedLink
            href={TERMS_URL}
            className="studio-nav-link studio-focus rounded font-medium"
          >
            Terms of Service
          </ConfirmedLink>
          <ConfirmedLink
            href={GITHUB_URL}
            className="studio-nav-link studio-focus inline-flex items-center gap-1 rounded font-medium"
          >
            <span>GitHub</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </ConfirmedLink>
          <ConfirmedLink
            href={`${DOCS_URL}features/agent`}
            className="studio-nav-link studio-focus inline-flex items-center gap-1 rounded font-medium"
          >
            <span>Docs</span>
            <ArrowUpRight size={14} aria-hidden="true" />
          </ConfirmedLink>
        </nav>
      </footer>
    </main>
  );
}
