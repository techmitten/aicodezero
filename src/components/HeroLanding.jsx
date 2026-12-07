import '../styles/app/hero-landing.css';
import '../styles/app/studio-choice.css';
import '../styles/app/starter-ideas.css';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { TriangleAlert, RotateCcw, X, Sparkles, Smartphone, AppWindow, Gamepad2, Bot, Github } from 'lucide-react';
import { GITHUB_URL, DISCORD_URL } from '../lib/constants';
import { WIDE_LAYOUT_QUERY } from '../lib/config';
import { PRIVACY_URL, TERMS_URL } from '../lib/legal';
import DiscordIcon from './DiscordIcon';
import HeroSidebar from './HeroSidebar';
import PromptInput from './PromptInput';
import WhatsNew from './WhatsNew';
import ContactPage from './ContactPage';
import AccountPage from './AccountPage';
import ErrorText from './ErrorText';
import { OPEN_CONTACT_EVENT } from '../lib/contact';
import Aurora from './reactbits/Aurora';

// Each studio has its own light, so the page says which one you are in:
// App warm coral (the app icon's), Website clear sky blue, Game violet to
// pink with a mint edge.
const AURORA_COLORS = {
  auto: ['#ff8a6b', '#5ea8ff', '#a78bfa'],
  app: ['#ff8a6b', '#ffb36b', '#f2667a'],
  website: ['#5ea8ff', '#7dd3fc', '#8b8cff'],
  game: ['#a78bfa', '#f472b6', '#5eead4'],
  agent: ['#34d399', '#22d3ee', '#a3e635'],
};

// The selected studio key's tint: [icon and edge, second wash stop], taken
// from the studio's aurora but chosen so the three keys read apart. Game leads
// with the aurora's pink (its violet sat too close to Website's blue), and
// Website keeps to sky blue.
const SWITCH_TINT = {
  auto: [AURORA_COLORS.app[0], AURORA_COLORS.website[0]],
  app: [AURORA_COLORS.app[0], AURORA_COLORS.app[2]],
  website: [AURORA_COLORS.website[0], AURORA_COLORS.website[1]],
  game: [AURORA_COLORS.game[1], AURORA_COLORS.game[0]],
  agent: [AURORA_COLORS.agent[0], AURORA_COLORS.agent[1]],
};

// The light theme's moving backdrop: React Bits' Aurora drawn as soft pastel
// light (lightMode) hanging from the top of the stage, in the studio's
// colours (AURORA_COLORS). Rendered at 1x pixel density: the light
// is all soft gradients, so a sharper canvas would only cost GPU time. It
// leans gently toward the pointer, pauses itself when hidden or offscreen,
// and holds still for reduced motion.
const AURORA_PROPS = {
  lightMode: true,
  direction: 'top',
  height: 0.34,
  amplitude: 0.9,
  blend: 0.8,
  glow: 0.7,
  scale: 0.8,
  speed: 0.45,
  layers: 2,
  opacity: 0.55,
  dpr: 1,
};

// The studio switch inside the composer's footer: five quiet icon keys, one
// click to move between the studios on the home page without opening the
// side rail. Same action as the rail's New app / New website / New game keys.
// Named by the plain `title`: a styled tooltip would be clipped by the dock.
const STUDIO_SWITCH = [
  { key: 'auto', Icon: Sparkles, label: 'Smart studio (auto-pick)' },
  { key: 'app', Icon: Smartphone, label: 'App studio' },
  { key: 'website', Icon: AppWindow, label: 'Website studio' },
  { key: 'game', Icon: Gamepad2, label: 'Game studio' },
  // Runs on the user's own Pollinations sign-in (AgentWorkspace.jsx).
  { key: 'agent', Icon: Bot, label: 'Agent (its own computer)' },
];

// Switching studio fades the aurora from one studio's colours to the next
// instead of snapping. Only this wrapper re-renders while it fades; Aurora
// picks the new stops up on its next frame. Reduced motion switches at once.
const AURORA_FADE_MS = 900;
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgbToHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
const mixStops = (from, to, t) => to.map((stop, i) => {
  const a = hexToRgb(from[i] || stop);
  const b = hexToRgb(stop);
  return rgbToHex(a.map((c, k) => c + (b[k] - c) * t));
});

function StudioAurora({ colors }) {
  const [stops, setStops] = useState(colors);
  // The stops on screen right now, so a switch made mid-fade starts from
  // wherever the last fade had got to.
  const shownRef = useRef(colors);
  useEffect(() => {
    const from = shownRef.current;
    if (from.join() === colors.join()) return undefined;
    const duration = prefersReducedMotion() ? 0 : AURORA_FADE_MS;
    let raf = 0;
    const start = performance.now();
    const step = (now) => {
      const t = duration ? Math.min(1, Math.max(0, (now - start) / duration)) : 1;
      const next = t < 1 ? mixStops(from, colors, t * t * (3 - 2 * t)) : colors;
      shownRef.current = next;
      setStops(next);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [colors]);
  return <Aurora {...AURORA_PROPS} colorStops={stops} />;
}

const prefersReducedMotion = () => (
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
);

const wideLayoutMql = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(WIDE_LAYOUT_QUERY) : null;
const subscribeWideLayout = (onChange) => {
  if (!wideLayoutMql) return () => {};
  wideLayoutMql.addEventListener('change', onChange);
  return () => wideLayoutMql.removeEventListener('change', onChange);
};
const getWideLayoutSnapshot = () => (wideLayoutMql ? wideLayoutMql.matches : true);
const getWideLayoutServerSnapshot = () => true;

// The heading ("Let's build …") names the current studio; all three share
// one subtitle.
const SUBTITLE = 'Describe it, then publish in one click.';

const COPY = {
  auto: {
    eyebrow: 'Smart Studio',
    titleNoun: 'the future',
    subtitle: SUBTITLE,
  },
  website: {
    eyebrow: 'Website Studio',
    titleNoun: 'a website',
    subtitle: SUBTITLE,
  },
  game: {
    eyebrow: 'Game Studio',
    titleNoun: 'a game',
    subtitle: SUBTITLE,
  },
  app: {
    eyebrow: 'App Studio',
    titleNoun: 'an app',
    subtitle: SUBTITLE,
  },
  agent: {
    eyebrow: 'Agent',
    titleLead: 'Live ',
    titleNoun: 'Agent',
    subtitle: 'Runs code, installs packages, edits files.',
  },
};

// The studio shell and the app's home page: a side rail plus a rounded,
// brand-colored stage. Before the first prompt the stage holds one centered
// composer for the current studio (the rail switches studios); once a build
// exists App passes the workspace (chat and preview) as
// `workspace` and the stage shows that instead. What's New (from the rail)
// covers the stage without unmounting what is under it.
// The shell itself stays mounted across the hand-off, so the rail keeps its
// state and the screen never changes underneath the user. It owns no
// generation state -- prompt, attachment and mode all live in App and are
// shared with the workspace composer, so nothing typed here is lost.
// `theme` is the app's resolved theme (see hero-landing.css).
export default function HeroLanding({
  studioMode = 'auto',
  theme = 'dark',
  chatMode,
  onChatModeChange,
  prompt,
  onPromptChange,
  onSubmit,
  onCancelGeneration,
  isGenerating,
  attachment,
  attachmentError,
  isCapturingScreenshot,
  onAttachScreenshot,
  onAttachFile,
  onRemoveAttachment,
  // The Agent's files (PromptInput's fileAttachments), while it is selected.
  agentAttachments = null,
  webSearchAvailable = false,
  webSearchProvider = '',
  webSearch = false,
  onWebSearchChange,
  error,
  interruptedJob,
  onRetryInterruptedJob,
  onDismissInterruptedJob,
  workspace = null,
  isResuming = false,
  onAgentCheck,
  ...sidebarProps
}) {
  const isWideLayout = useSyncExternalStore(subscribeWideLayout, getWideLayoutSnapshot, getWideLayoutServerSnapshot);

  // The home page always builds (App resets Ask on the way here); Build/Ask
  // is in the workspace, so there is no Ask copy.
  const studioKey = COPY[studioMode] ? studioMode : 'auto';
  const copy = COPY[studioKey];
  // Only a studio switch animates the heading's noun, not the first paint
  // (the whole heading already fades in then).
  const [titleStudio, setTitleStudio] = useState(studioKey);
  const [titleSwitched, setTitleSwitched] = useState(false);
  if (titleStudio !== studioKey) {
    setTitleStudio(studioKey);
    setTitleSwitched(true);
  }
  const workspaceActive = Boolean(workspace);

  // What's New, Contact & Account: Escape or Back closes the active overlay and puts focus back where it was.
  const [activeOverlay, setActiveOverlay] = useState(null); // null | 'whatsNew' | 'contact' | 'account'
  const [accountDeleteRequest, setAccountDeleteRequest] = useState(0);
  useEffect(() => {
    const onOpenContact = () => setActiveOverlay('contact');
    window.addEventListener(OPEN_CONTACT_EVENT, onOpenContact);
    return () => window.removeEventListener(OPEN_CONTACT_EVENT, onOpenContact);
  }, []);
  const showWhatsNew = activeOverlay === 'whatsNew';
  const showContact = activeOverlay === 'contact';
  const showAccount = activeOverlay === 'account';
  const overlayRef = useRef(null);
  useEffect(() => {
    if (!activeOverlay) return undefined;
    const returnFocus = document.activeElement;
    const backSelector = activeOverlay === 'whatsNew'
      ? '.whats-new-back'
      : activeOverlay === 'account'
        ? '.account-page-back'
        : '.contact-page-back';
    overlayRef.current?.querySelector(backSelector)?.focus({ preventScroll: true });
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.target.closest?.('[role="dialog"]')) return;
      setAccountDeleteRequest(0);
      setActiveOverlay(null);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      returnFocus?.focus?.({ preventScroll: true });
    };
  }, [activeOverlay]);

  const toggleOverlay = (name) => {
    setAccountDeleteRequest(0);
    setActiveOverlay((cur) => (cur === name ? null : name));
  };
  const closeOverlay = () => {
    setAccountDeleteRequest(0);
    setActiveOverlay(null);
  };
  const openAccountDelete = () => {
    setActiveOverlay('account');
    setAccountDeleteRequest((n) => n + 1);
  };
  const closeOverlayThen = (fn) => (fn ? (...args) => {
    closeOverlay();
    return fn(...args);
  } : fn);

  return (
    <div className={`hero-landing${theme === 'light' ? '' : ' dark force-dark'}${workspaceActive ? ' hero-landing-workspace' : ''} flex-1 min-h-0 min-w-0 flex flex-col lg:flex-row`}>
      <HeroSidebar
        workspaceActive={workspaceActive}
        resolvedTheme={theme}
        studioMode={studioMode}
        {...sidebarProps}
        onNewProject={closeOverlayThen(sidebarProps.onNewProject)}
        onLoadProject={closeOverlayThen(sidebarProps.onLoadProject)}
        chatMode={chatMode}
        onChatModeChange={onChatModeChange}
        isGenerating={isGenerating}
        whatsNewOpen={showWhatsNew}
        onToggleWhatsNew={() => toggleOverlay('whatsNew')}
        contactOpen={showContact}
        onToggleContact={() => toggleOverlay('contact')}
        accountOpen={showAccount}
        onToggleAccount={() => toggleOverlay('account')}
        onOpenDeleteAccount={openAccountDelete}
      />

      <div className="relative flex-1 min-h-0 min-w-0 flex px-1.5 pb-1.5 lg:pl-0 lg:pt-1.5">
        {activeOverlay && (
          <div
            ref={overlayRef}
            className="hero-stage studio-choice hero-whats-new top-0 right-1.5 bottom-1.5 left-1.5 lg:left-0 lg:top-1.5 animate-fade-in"
          >
            <div className="h-full overflow-y-auto overflow-x-hidden chat-scrollbar">
              {showWhatsNew ? (
                <WhatsNew onBack={closeOverlay} />
              ) : showAccount ? (
                <AccountPage onBack={closeOverlay} theme={theme} deleteRequestId={accountDeleteRequest} />
              ) : (
                <ContactPage onBack={closeOverlay} />
              )}
            </div>
          </div>
        )}
        {workspaceActive ? (
          <div className="hero-stage hero-stage-workspace flex-1 min-w-0 min-h-0 flex">
            {workspace}
          </div>
        ) : (
        <main className="hero-stage hero-stage-first flex-1 min-w-0 overflow-y-auto chat-scrollbar animate-fade-in">
          {/* Aurora light behind the composer (light theme, wide desktop layout only; hero-landing.css). */}
          {theme === 'light' && isWideLayout && (
            <div className="hero-aurora" aria-hidden="true">
              <StudioAurora colors={AURORA_COLORS[studioMode] || AURORA_COLORS.auto} />
            </div>
          )}
          {!isResuming && (
            <p className="hero-crumbs">
              <span className="hero-crumbs-current">{copy.eyebrow}</span>
            </p>
          )}
          {!isResuming && (
            <div className="hero-column mx-auto flex min-h-full w-full max-w-2xl flex-col items-stretch justify-center gap-4 px-4 sm:px-6">
              <div className="hero-heading animate-stagger-1">
                <h1 className="hero-title">
                  {copy.titleLead || "Let's build "}
                  <span key={studioKey} className={titleSwitched ? 'hero-title-noun is-switching' : 'hero-title-noun'}>
                    {copy.titleNoun}
                  </span>
                </h1>
                <p className="hero-subtitle">{copy.subtitle}</p>
              </div>

              <div className="hero-composer w-full animate-stagger-2">
                <PromptInput
                  prompt={prompt}
                  onPromptChange={onPromptChange}
                  onSubmit={onSubmit}
                  onCancelGeneration={onCancelGeneration}
                  isGenerating={isGenerating}
                  isChatActive={false}
                  hasCode={false}
                  chatMode="build"
                  isClarifying={false}
                  studioMode={studioMode}
                  attachment={attachment}
                  attachmentError={attachmentError}
                  isCapturingScreenshot={isCapturingScreenshot}
                  onAttachScreenshot={onAttachScreenshot}
                  onAttachFile={onAttachFile}
                  onRemoveAttachment={onRemoveAttachment}
                  fileAttachments={studioMode === 'agent' ? agentAttachments : null}
                  webSearchAvailable={webSearchAvailable}
                  webSearchProvider={webSearchProvider}
                  webSearch={webSearch}
                  onWebSearchChange={onWebSearchChange}
                  voiceInput
                  footerExtra={sidebarProps.onNewProject ? (
                    <div className="hero-studio-switch" role="group" aria-label="Studio" data-tour="studios">
                      {/* The selected key's tint, one pill that slides between
                          the keys (wide screens; phones use the cycle key). */}
                      <span
                        className="hero-studio-indicator"
                        aria-hidden="true"
                        style={{
                          '--studio-index': Math.max(0, STUDIO_SWITCH.findIndex((s) => s.key === studioMode)),
                          '--studio-a': (SWITCH_TINT[studioMode] || SWITCH_TINT.auto)[0],
                          '--studio-b': (SWITCH_TINT[studioMode] || SWITCH_TINT.auto)[1],
                        }}
                      />
                      {STUDIO_SWITCH.map(({ key, Icon, label }) => (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={studioMode === key}
                          aria-label={label}
                          title={label}
                          onClick={() => {
                            if (studioMode !== key) sidebarProps.onNewProject(key);
                            else if (key === 'agent') onAgentCheck?.();
                          }}
                          className="hero-studio-switch-btn hero-studio-key"
                          style={{ '--studio-a': SWITCH_TINT[key][0], '--studio-b': SWITCH_TINT[key][1] }}
                        >
                          <Icon size={18} aria-hidden="true" />
                        </button>
                      ))}
                      {(() => {
                        // Phones: one key showing the current studio; each tap
                        // moves to the next (Smart, App, Website, Game, Agent).
                        const index = Math.max(0, STUDIO_SWITCH.findIndex((s) => s.key === studioMode));
                        const { key, Icon, label } = STUDIO_SWITCH[index];
                        const next = STUDIO_SWITCH[(index + 1) % STUDIO_SWITCH.length];
                        return (
                          <button
                            type="button"
                            aria-label={`${label}. Tap to switch to ${next.label}`}
                            title={label}
                            onClick={() => sidebarProps.onNewProject(next.key)}
                            className="hero-studio-switch-btn hero-studio-cycle"
                            style={{ '--studio-a': SWITCH_TINT[key][0], '--studio-b': SWITCH_TINT[key][1] }}
                          >
                            <Icon size={18} aria-hidden="true" />
                          </button>
                        );
                      })()}
                    </div>
                  ) : null}
                />
              </div>

              {interruptedJob && (
                <div role="alert" className="w-full rounded-2xl border border-amber-300 bg-amber-50/90 dark:border-amber-300/30 dark:bg-amber-500/15 p-3.5 backdrop-blur-sm animate-fade-in">
                  <div className="flex items-start gap-2.5">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0 text-amber-700 dark:text-amber-200" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-semibold text-amber-900 dark:text-amber-100">The last build was interrupted</p>
                      <p className="truncate text-xs font-medium text-amber-950/80 dark:text-white/75" title={interruptedJob.prompt}>
                        &ldquo;{interruptedJob.prompt}&rdquo;
                      </p>
                      <button
                        type="button"
                        onClick={onRetryInterruptedJob}
                        className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-100 dark:border-amber-300/40 dark:bg-amber-400/20 px-3 py-1.5 text-xs font-bold text-amber-900 dark:text-amber-50 transition-colors hover:bg-amber-200 dark:hover:bg-amber-400/30"
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        Retry
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={onDismissInterruptedJob}
                      className="shrink-0 cursor-pointer rounded-lg p-1 text-amber-700 dark:text-amber-200 transition-colors hover:bg-black/5 dark:hover:bg-white/10"
                      aria-label="Dismiss"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <div role="alert" className="w-full rounded-2xl border border-rose-200 bg-rose-50/90 dark:border-rose-300/30 dark:bg-rose-500/20 p-3.5 backdrop-blur-sm animate-fade-in">
                  <div className="flex items-start gap-2.5">
                    <TriangleAlert size={16} className="mt-0.5 shrink-0 text-rose-700 dark:text-rose-200" aria-hidden="true" />
                    <div>
                      <p className="text-[13px] font-semibold text-rose-900 dark:text-rose-100">Something went wrong</p>
                      <p className="text-xs font-medium leading-snug text-rose-950/80 dark:text-white/75"><ErrorText text={error} /></p>
                    </div>
                  </div>
                </div>
              )}

              <p className="hero-kbd-hint animate-stagger-3" aria-hidden="true">
                <span>Press <kbd>Enter</kbd> to {chatMode === 'ask' ? 'send' : 'build'}</span>
                <span className="hero-kbd-sep" />
                <span><kbd>Shift</kbd> + <kbd>Enter</kbd> for new line</span>
              </p>
            </div>
          )}
          {/* Community and legal links along the foot of the home page. */}
          {!isResuming && (
            <footer className="hero-footer animate-stagger-3">
              <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" aria-label="AI Code Zero on GitHub" title="AI Code Zero on GitHub">
                <Github size={14} aria-hidden="true" />
              </a>
              <a href={DISCORD_URL} target="_blank" rel="noopener noreferrer" aria-label="Join the AI Code Zero Discord" title="Join the AI Code Zero Discord">
                <DiscordIcon size={14} />
              </a>
              <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">Privacy</a>
              <a href={TERMS_URL} target="_blank" rel="noopener noreferrer">Terms</a>
            </footer>
          )}
        </main>
        )}
      </div>
    </div>
  );
}
