import { useEffect, useId, useMemo, useRef, useState } from 'react';
import '../styles/app/desktop-onboarding.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert, CircleCheck, Cpu, Download, Eye, EyeOff,
  FileText, FolderOpen, HardDrive, Info, KeyRound, Loader2, Monitor, Moon, Plug, ShieldCheck, Sun, UserRound, X,
} from 'lucide-react';
import { desktopBridge, ipcErrorMessage, providerApi, isDesktop, isSelfHostedWeb } from '../lib/desktop';
import { logError, logWarn } from '../lib/errorLog';
import { AVATAR_IDS, AVATAR_LABELS, MAX_NAME_LENGTH, loadProfile, saveProfile } from '../lib/profile';
import { userProviderOptions } from '../../electron/server/providers.js';
import Modal from './Modal';
import ProfileAvatar from './ProfileAvatar';
import ModelCombobox from './ModelCombobox';
import useProviderModels from '../hooks/useProviderModels';
import useAnchoredList from '../hooks/useAnchoredList';
import useTestCooldown from '../hooks/useTestCooldown';
import { ONBOARDING_PROVIDER_LOGOS } from './providerLogos';
import { PRIVACY_URL, TERMS_URL } from '../lib/legal';
import Galaxy from './reactbits/Galaxy';
import FoldText from './reactbits/FoldText';
import StarBorder from './reactbits/StarBorder';

// Match the compact layout in desktop-onboarding.css, including landscape tablets.
const COMPACT_ONBOARDING_QUERY = '(max-width: 560px), (max-width: 1440px) and (pointer: coarse) and (hover: none)';

// One labelled field. `error` appears only after the user has tried to
// continue, so an untouched form doesn't open covered in red.
function SetupField({ title, optional, error, children }) {
  return (
    <div className={`onboarding-field ${error ? 'is-invalid' : ''}`}>
      <span className="onboarding-field-label">{title}{optional && <em>Optional</em>}</span>
      {children}
      {error && <p className="onboarding-field-error" role="alert"><CircleAlert size={15} /> {error}</p>}
    </div>
  );
}

// The provider's logo (the same ones as Settings → Tools), or a generic chip
// for a provider without one.
function ProviderGlyph({ id }) {
  const Logo = ONBOARDING_PROVIDER_LOGOS[id];
  return Logo ? <span className="onboarding-provider-logo"><Logo size={20} /></span> : <Cpu size={18} />;
}

// A native <select> here let some phone browsers open their picker at the top
// of the screen, nowhere near the field (the page scrolls inside a fixed
// layer), so this is a small listbox placed the same way as the model list.
// Nothing is chosen until the user picks (a replay starts on the saved one),
// so the button shows a placeholder rather than quietly defaulting.
function ProviderSelect({ options, value, onChange, invalid }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef(null);
  const buttonRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();
  const [position, place] = useAnchoredList(wrapRef, listRef, open);
  const selected = options.find((option) => option.id === value) || null;

  const openList = () => {
    place();
    setActive(Math.max(0, options.findIndex((option) => option.id === value)));
    setOpen(true);
  };
  const choose = (option) => {
    if (option.id !== value) onChange(option.id);
    setOpen(false);
    buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (wrapRef.current?.contains(event.target) || listRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open && position) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, listId, open, position]);

  const onKeyDown = (event) => {
    const last = options.length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return openList();
      setActive((index) => (event.key === 'ArrowDown' ? Math.min(last, index + 1) : Math.max(0, index - 1)));
    } else if (open && (event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      setActive(event.key === 'Home' ? 0 : last);
    } else if (open && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      choose(options[active]);
    } else if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <span ref={wrapRef} className="onboarding-select-wrap">
      <ProviderGlyph id={selected?.id} />
      <button
        ref={buttonRef}
        type="button"
        className="onboarding-select"
        role="combobox"
        aria-label="AI provider"
        aria-invalid={invalid || undefined}
        data-field="provider"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
      >
        {selected ? selected.label : <span className="onboarding-select-placeholder">Select a provider</span>}
      </button>
      <ChevronDown size={18} />
      {open && position && createPortal(
        <ul ref={listRef} id={listId} role="listbox" aria-label="AI provider" className="model-combobox-list" style={{ position: 'fixed', ...position }} onMouseDown={(event) => event.preventDefault() /* keep focus on the button */}>
          {options.map((option, index) => (
            <li
              key={option.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={option.id === value}
              className={`model-combobox-option onboarding-provider-option${index === active ? ' is-active' : ''}${option.id === value ? ' is-selected' : ''}`}
              onMouseMove={() => { if (index !== active) setActive(index); }}
              onClick={() => choose(option)}
            >
              <ProviderGlyph id={option.id} />
              <span className="model-combobox-text"><span className="model-combobox-label">{option.label}{option.id === 'anthropic' && <span className="onboarding-provider-recommended"> (recommended)</span>}</span></span>
              {option.id === value && <Check size={14} className="model-combobox-check" />}
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </span>
  );
}

// Shown when the model list is opened before a provider and key are chosen:
// the list comes from the provider, so it can't load without them. Portaled to
// <body> so the slide's transform and clipping don't trap the fixed overlay.
function NeedKeyModal({ providerLabel, onClose }) {
  // No label = no provider chosen yet.
  const copy = providerLabel
    ? { title: 'Add your API key first', text: `AppBlips gets the list of models from ${providerLabel}, so it needs your ${providerLabel} API key before you can choose one. Paste your key in the API key box, then pick a model.`, action: 'Add my key' }
    : { title: 'Choose a provider first', text: 'AppBlips gets the list of models from your AI provider, so choose a provider and paste its API key before you pick a model.', action: 'Choose a provider' };
  return createPortal(
    <Modal
      zIndex={1200}
      scrimClass="fixed inset-0 bg-scrim backdrop-blur-sm flex items-center justify-center p-4"
      cardClass="onboarding-info-modal animate-scale-in"
      cardProps={{
        role: 'alertdialog',
        'aria-modal': true,
        'aria-labelledby': 'onboarding-need-key-title',
        'aria-describedby': 'onboarding-need-key-text',
        onKeyDown: (event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } },
      }}
    >
      <span className="onboarding-info-icon"><Info size={22} /></span>
      <h2 id="onboarding-need-key-title">{copy.title}</h2>
      <p id="onboarding-need-key-text">{copy.text}</p>
      <button type="button" className="onboarding-next" onClick={onClose} autoFocus>{copy.action}</button>
    </Modal>,
    document.body,
  );
}

function SetupForm({ formRef, onSubmit, providerOptions, provider, setProviderId, baseUrl, setBaseUrl, model, setModel, apiKey, setApiKey, showKey, setShowKey, weakEncryption, errors, compact }) {
  // `provider` is null until one is picked; the empty id and key keep the
  // model list from loading for no provider.
  const modelList = useProviderModels({ id: provider ? provider.id : '', apiKey: provider ? apiKey : '', baseUrl: provider?.local ? baseUrl : '' });
  const [needKey, setNeedKey] = useState(false);
  // The result belongs to the provider, URL, key and model it was run with, so
  // editing any of them hides it rather than leaving a stale "Connected".
  const testFor = `${provider?.id || ''}\n${provider?.local ? baseUrl.trim() : ''}\n${model.trim()}\n${apiKey.trim()}`;
  const [test, setTest] = useState(null); // { for, kind: 'busy' | 'ok' | 'error', text }
  const testShown = test?.for === testFor ? test : null;
  const testCooldown = useTestCooldown('ai');
  const canTest = Boolean(provider && (provider.local || apiKey.trim()) && model.trim()) && testShown?.kind !== 'busy' && !testCooldown.secondsLeft;

  // The same one-word request as Settings → AI's "Test connection", sent with
  // the typed (unsaved) key, so a wrong key or model shows up here instead of
  // on the first build.
  const runTest = async () => {
    if (!canTest) return;
    const runFor = testFor;
    setTest({ for: runFor, kind: 'busy', text: `Testing ${provider.label}…` });
    try {
      const { requestModelText, CHAT_REASONING_EFFORT } = await import('../lib/llm');
      await requestModelText({
        messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
        askMode: true,
        // As in Settings: 'none' would make always-thinking models reject a
        // working setup.
        reasoningEffort: CHAT_REASONING_EFFORT,
        userProvider: {
          id: provider.id,
          model: model.trim(),
          ...(provider.local && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
          apiKey: apiKey.trim(),
        },
        retry: false,
        standalone: true,
      });
      setTest((t) => (t?.for === runFor ? { for: runFor, kind: 'ok', text: 'Connected' } : t));
    } catch (err) {
      logError(`AI provider test request failed during setup (${provider.id}, ${model.trim()})`, err);
      setTest((t) => (t?.for === runFor ? { for: runFor, kind: 'error', text: 'Connection failed' } : t));
    } finally {
      testCooldown.start();
    }
  };

  const canOpenModels = () => {
    if (provider && (provider.local || apiKey.trim())) return true;
    setNeedKey(true);
    return false;
  };
  const closeNeedKey = () => {
    setNeedKey(false);
    formRef.current?.querySelector(provider ? '[data-field="key"]' : '[data-field="provider"]')?.focus();
  };
  const keyUrl = !provider || provider.local ? null : provider.id === 'gemini' ? 'https://aistudio.google.com/apikey' : provider.id === 'deepseek' ? 'https://platform.deepseek.com/api_keys' : provider.id === 'openai' ? 'https://platform.openai.com/api-keys' : provider.id === 'anthropic' ? 'https://platform.claude.com/settings/keys' : provider.id === 'xai' ? 'https://console.x.ai/team/default/api-keys' : 'https://openrouter.ai/settings/keys';

  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-ai-panel" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <SetupField title="Provider" error={errors.provider}>
        <ProviderSelect options={providerOptions} value={provider?.id || ''} onChange={setProviderId} invalid={Boolean(errors.provider)} />
        {provider?.local && (
          <>
            <input
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={provider.baseUrl}
              className="onboarding-select onboarding-url"
              aria-label="Local server URL"
              autoComplete="off"
              spellCheck={false}
            />
            <p className="onboarding-key-help">Start your local server and load a model that supports tool calling. Enter the URL including /v1.</p>
          </>
        )}
      </SetupField>

      <SetupField title="API key" optional={provider?.local} error={errors.key}>
        <span className="onboarding-key-input">
          <KeyRound size={19} />
          <input
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={provider?.local ? 'Optional API key' : provider ? `Your ${provider.label} API key` : 'Your API key'}
            aria-label={provider ? `${provider.label} API key` : 'API key'}
            aria-invalid={Boolean(errors.key)}
            data-field="key"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <button type="button" onClick={() => setShowKey((value) => !value)} aria-label={showKey ? 'Hide API key' : 'Show API key'}>
            {showKey ? <EyeOff size={19} /> : <Eye size={19} />}
          </button>
        </span>
        {!provider?.local && (
          <p className="onboarding-key-help">
            {isDesktop ? 'Stays on this computer.' : 'Saved in this browser only, never on the server.'}
            {keyUrl && <a href={keyUrl} target="_blank" rel="noopener noreferrer">Get a key <ArrowUpRight size={15} /></a>}
          </p>
        )}
        {!provider?.local && isDesktop && weakEncryption && (
          <p className="onboarding-key-help">For extra protection, set up a system keyring such as GNOME Keyring or KWallet.</p>
        )}
      </SetupField>

      <SetupField title="Model" error={errors.model}>
        <div data-field="model">
          <ModelCombobox
            value={model}
            onChange={setModel}
            models={modelList.models}
            loading={modelList.loading}
            allowCustom
            placeholder="Select a model or enter its ID…"
            canOpen={canOpenModels}
            browseWithoutKeyboard={compact}
            inputLabel="Model"
            invalid={Boolean(errors.model)}
          />
        </div>
        {modelList.error && <p className="onboarding-key-help" role="status">{modelList.error} Type a model ID to continue.</p>}
      </SetupField>

      <div className="onboarding-test">
        <button type="button" className="onboarding-test-button" onClick={runTest} disabled={!canTest}>
          {testShown?.kind === 'busy' ? <Loader2 size={17} className="animate-spin" /> : <Plug size={17} />}
          {testCooldown.secondsLeft ? `Test again in ${testCooldown.secondsLeft}s` : 'Test connection'}
        </button>
        <p
          className={`onboarding-test-status${testShown ? ` is-${testShown.kind}` : ''}`}
          role={testShown?.kind === 'error' ? 'alert' : 'status'}
        >
          {testShown?.kind === 'ok' && <CircleCheck size={15} />}
          {testShown?.kind === 'error' && <CircleAlert size={15} />}
          {testShown ? testShown.text : canTest || testCooldown.secondsLeft ? 'Optional: check that your key and model work.' : 'Fill in all three to test your connection.'}
        </p>
      </div>
      {needKey && <NeedKeyModal providerLabel={provider?.label} onClose={closeNeedKey} />}
    </form>
  );
}

// Browser version only: projects live in this browser's storage, not as
// files on the computer, so clearing site data deletes them. Published sites
// are hosted online and aren't affected.
function StoragePanel({ formRef, onSubmit }) {
  const points = [
    { icon: HardDrive, title: 'Projects stay in this browser', text: 'Clearing its data, using a private window, or switching browsers or devices removes them. Sites you publish stay online.' },
    { icon: Download, title: 'Keep a backup', text: 'Use Settings → Data → Export all projects to save a backup file you can import later.' },
  ];
  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-storage-panel" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <ul className="onboarding-free-list">
        {points.map(({ icon: Icon, title, text }) => (
          <li key={title}>
            <span className="onboarding-free-icon"><Icon size={18} /></span>
            <span><strong>{title}</strong><span>{text}</span></span>
          </li>
        ))}
      </ul>
      <p className="onboarding-key-help">
        AppBlips is not responsible for any lost data, including projects removed from your browser’s storage. Please export backups regularly.
      </p>
    </form>
  );
}

// External site link: sits on the right side of the welcome topbar, balancing
// the brand mark on the left.
function WelcomeSiteLink({ className = '' }) {
  return (
    <a className={`welcome-more-link ${className}`.trim()} href="https://appblips.com" target="_blank" rel="noopener noreferrer">
      appblips.com <ArrowUpRight size={13} aria-hidden="true" />
    </a>
  );
}

// First slide: the front door. Unlike the setup slides that follow (copy
// panel beside a form), it is one centred composition over the curved horizon
// and Galaxy sky: a headline whose second line (React Bits FoldText) folds
// open as it cycles through what AppBlips builds, a concise value proposition,
// studio tabs whose bar fills while each noun holds, and the start key.
const WELCOME_PILLARS = [
  { id: 'app', label: 'Apps', noun: 'interactive apps.', accent: '#34d399' },
  { id: 'website', label: 'Websites', noun: 'custom websites.', accent: '#ec6452' },
  { id: 'game', label: 'Games', noun: 'browser games.', accent: '#a78bfa' },
  { id: 'agent', label: 'Workflows', noun: 'cloud workflows.', accent: '#38bdf8' },
];

// Long enough for a noun to gather (about 2 s) and then rest, readable.
const PILLAR_HOLD_MS = 4800;
const PILLAR_HOLD_REDUCED_MS = 5000;

const prefersReducedMotion = () => typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// `introHeld` is true while the launch splash still covers the slide: the
// logo's entrance waits (paused in CSS) so it plays where it can be seen.
function WelcomeHero({ formRef, titleRef, onSubmit, activePillar, onSelectPillar, introHeld, startLabel, theme, compact }) {
  const [reducedMotion] = useState(prefersReducedMotion);
  const logoGradId = useId().replace(/:/g, '');
  const shown = WELCOME_PILLARS[activePillar] || WELCOME_PILLARS[0];

  // The headline (and the horizon's colour, via onSelectPillar) steps to the
  // next pillar on a timer. It waits for the launch splash to clear, so the
  // tabs' progress bar (which runs for the same hold) starts in step with it.
  const holdMs = reducedMotion ? PILLAR_HOLD_REDUCED_MS : PILLAR_HOLD_MS;
  useEffect(() => {
    if (introHeld) return undefined;
    const timer = setTimeout(() => {
      onSelectPillar((activePillar + 1) % WELCOME_PILLARS.length);
    }, holdMs);
    return () => clearTimeout(timer);
  }, [activePillar, introHeld, onSelectPillar, holdMs]);

  return (
    <form
      ref={formRef}
      className={`welcome-hero${introHeld ? ' is-intro-held' : ''}`}
      data-pillar={shown.id}
      style={{ '--pillar-accent': shown.accent }}
      noValidate
      onSubmit={(event) => { event.preventDefault(); onSubmit(); }}
    >
      {/* The app icon, drawn inline so its parts can animate in: the tile
          lands, the wave draws itself, then the dot pops. Decorative: the
          top bar's wordmark already names the app. */}
      <div className="welcome-logo-wrap" aria-hidden="true">
        <svg className="welcome-logo" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
          <defs>
            <linearGradient id={`tile-${logoGradId}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#1b1c22" />
              <stop offset="55%" stopColor="#0f1014" />
              <stop offset="100%" stopColor="#08080a" />
            </linearGradient>
          </defs>
          <path className="welcome-logo-tile" fill={`url(#tile-${logoGradId})`} d="M118 0H394C477.4 0 512 34.6 512 118V394C512 477.4 477.4 512 394 512H118C34.6 512 0 477.4 0 394V118C0 34.6 34.6 0 118 0Z" />
          <path className="welcome-logo-wave" pathLength="1" d="M106 296C146 166 206 166 246 252S348 346 382 214" />
          <circle className="welcome-logo-dot" cx="388" cy="196" r="46" />
        </svg>
      </div>
      {/* "Let's build" is plain text; the noun under it is React Bits
          FoldText, which folds each letter open again every time it rotates.
          Its text is also in a visually hidden span, so the heading reads
          "Let's build interactive apps." While the launch splash covers the
          slide it holds no text, so the unfold plays once the slide can be
          seen. The letters take the line's CSS colour (the pillar accent). */}
      <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1} className="welcome-headline">
        <span className="welcome-headline-lead">Let’s build</span>{' '}
        {/* Phones and tablets swap the noun with a plain fade: the folding
            letters are a desktop flourish, and a hover refold means nothing
            to a finger. */}
        {compact ? <span key={shown.id} className="welcome-headline-rotor is-plain">{introHeld ? '' : shown.noun}</span> : <FoldText
          key={shown.id}
          className="welcome-headline-rotor"
          text={introHeld ? '' : shown.noun}
          fontSize="1em"
          fontWeight={800}
          foldStyle="paper"
          splitBy="char"
          hinge="top"
          trigger="mount"
          foldAngle={92}
          duration={0.65}
          stagger={0.045}
          staggerFrom="start"
          ease="power3.out"
          hoverRefold
          refoldRadius={140}
          refoldAngle={45}
          perspective={700}
          creaseShading={0.55}
        />}
      </h1>

      <p className="welcome-lede">
        Turn prompts into working software with a live preview, powered by your own AI key.
      </p>

      <div className="welcome-pillars" role="group" aria-label="What you can build" style={{ '--pillar-hold': `${holdMs}ms` }}>
        {WELCOME_PILLARS.map((pillar, index) => (
          <button
            key={pillar.id}
            type="button"
            className={`welcome-pillar-pill${index === activePillar ? ' is-active' : ''}`}
            style={{ '--pill-color': pillar.accent }}
            aria-pressed={index === activePillar}
            onClick={() => onSelectPillar(index)}
          >
            {pillar.label}
          </button>
        ))}
      </div>

      {/* The last thing in the stack: a star runs round its border (React Bits
          StarBorder). Phones and tablets have it here too, not in the footer. */}
      <StarBorder
        type="submit"
        className="welcome-cta"
        theme={theme === 'light' ? 'light' : 'dark'}
        // A muted coral from the logo's dot: it leads without shouting, and
        // white text on it passes WCAG AA (4.6:1). The star stays white.
        backgroundColor="#b85a4a"
        textColor="#ffffff"
        borderColor="rgba(255, 255, 255, 0.24)"
        color="#ffffff"
        radius={999}
        duration={4.2}
        trailLength={0.28}
        glow={0.55}
        hover="lap"
        clickPulse
      >
        {startLabel} <ArrowRight size={18} aria-hidden="true" />
      </StarBorder>
    </form>
  );
}

// Second slide (or sole slide when `termsOnly`): the Terms of Service and
// Privacy Policy, agreed to with the "I agree" button before continuing.
function TermsPanel({ formRef, onSubmit }) {
  const documents = [
    { icon: FileText, title: 'Terms of Service', href: TERMS_URL, text: 'The rules for using AppBlips and the projects you build with it.' },
    { icon: ShieldCheck, title: 'Privacy Policy', href: PRIVACY_URL, text: 'What information is collected, how it is used, and the choices you have.' },
  ];
  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-terms-panel" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <ul className="onboarding-free-list">
        {documents.map(({ icon: Icon, title, href, text }) => (
          <li key={title}>
            <span className="onboarding-free-icon"><Icon size={18} /></span>
            <span>
              <strong>
                <a className="onboarding-terms-link" href={href} target="_blank" rel="noopener noreferrer">
                  {title} <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              </strong>
              <span>{text}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="onboarding-key-help">By selecting I agree, you confirm that you have read and accept the Terms of Service and Privacy Policy.</p>
    </form>
  );
}

// The theme slide: one card per choice, each a small illustration of day,
// night, or both (System follows the device). Picking one switches the whole
// app (and this setup) at once.
const THEME_CHOICES = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
];

// A flat landscape: sun and clouds by day, moon and stars by night.
function ThemeScene({ light, skyId, moonMaskId }) {
  return (
    <>
      <rect width="160" height="120" fill={`url(#${skyId})`} />
      {light ? (
        <>
          <circle cx="116" cy="38" r="22" fill="#ffd36e" opacity="0.35" />
          <circle cx="116" cy="38" r="14" fill="#ffc53d" />
          <g fill="#ffffff">
            <ellipse cx="44" cy="34" rx="18" ry="7" />
            <ellipse cx="54" cy="29" rx="10" ry="7" />
            <ellipse cx="88" cy="58" rx="13" ry="5" opacity="0.85" />
          </g>
        </>
      ) : (
        <>
          <circle cx="116" cy="36" r="13" fill="#f4efd8" mask={`url(#${moonMaskId})`} />
          <g fill="#ffffff">
            <circle cx="28" cy="22" r="1.4" />
            <circle cx="52" cy="40" r="1" />
            <circle cx="74" cy="18" r="1.6" />
            <circle cx="92" cy="50" r="1" />
            <circle cx="140" cy="64" r="1.2" />
            <circle cx="20" cy="56" r="1" />
            <circle cx="142" cy="14" r="1" />
          </g>
        </>
      )}
      <path d="M0 86 Q40 62 82 82 T160 74 V120 H0 Z" fill={light ? '#9fd8a8' : '#2c2a5a'} />
      <path d="M0 100 Q50 82 100 98 T160 94 V120 H0 Z" fill={light ? '#5fbf7a' : '#1b1940'} />
    </>
  );
}

function ThemeIllustration({ theme }) {
  const uid = useId().replace(/:/g, '');
  const ids = { day: `ob-day-${uid}`, night: `ob-night-${uid}`, moon: `ob-moon-${uid}`, half: `ob-half-${uid}` };
  return (
    <svg viewBox="0 0 160 120" preserveAspectRatio="xMidYMid slice" focusable="false">
      <defs>
        <linearGradient id={ids.day} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#bfe3ff" />
          <stop offset="1" stopColor="#fff1dc" />
        </linearGradient>
        <linearGradient id={ids.night} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#0b1026" />
          <stop offset="1" stopColor="#26214a" />
        </linearGradient>
        <mask id={ids.moon}>
          <rect width="160" height="120" fill="#ffffff" />
          <circle cx="123" cy="31" r="12" fill="#000000" />
        </mask>
        {/* System: night fills the right of a diagonal through the middle. */}
        <clipPath id={ids.half}>
          <polygon points="96,0 160,0 160,120 64,120" />
        </clipPath>
      </defs>
      {theme === 'dark' ? (
        <ThemeScene skyId={ids.night} moonMaskId={ids.moon} />
      ) : (
        <ThemeScene light skyId={ids.day} />
      )}
      {theme === 'system' && (
        <g clipPath={`url(#${ids.half})`}>
          <ThemeScene skyId={ids.night} moonMaskId={ids.moon} />
        </g>
      )}
    </svg>
  );
}

function ThemeForm({ formRef, onSubmit, theme, onPick }) {
  const pickByKey = (event, index) => {
    // Arrow keys move between the two like a radio group.
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = THEME_CHOICES[(index + step + THEME_CHOICES.length) % THEME_CHOICES.length].id;
    onPick(next);
    formRef.current?.querySelector(`[data-theme-choice="${next}"]`)?.focus();
  };
  return (
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <div className="onboarding-theme-grid" role="radiogroup" aria-label="Theme">
        {THEME_CHOICES.map(({ id, label, icon: Icon }, index) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={theme === id}
            tabIndex={theme === id ? 0 : -1}
            data-theme-choice={id}
            title={id === 'system' ? 'Follow your device’s light or dark setting' : undefined}
            className={`onboarding-theme-choice ${theme === id ? 'is-selected' : ''}`}
            onClick={() => onPick(id)}
            onKeyDown={(event) => pickByKey(event, index)}
          >
            <span className={`onboarding-theme-preview is-${id}`} aria-hidden="true">
              <ThemeIllustration theme={id} />
            </span>
            <span className="onboarding-theme-label">
              <Icon size={16} aria-hidden="true" /> {label}
              {theme === id && <Check size={16} className="onboarding-theme-check" aria-hidden="true" />}
            </span>
          </button>
        ))}
      </div>
    </form>
  );
}

// The profile slide: the user's name, their chat avatar and (desktop only)
// where projects are saved. The folder picker is the same one as Settings →
// Data, so the main process still decides whether existing projects move.
function ProfileForm({ formRef, onSubmit, name, setName, avatar, setAvatar, folder, onChooseFolder, folderStatus }) {
  const pickAvatar = (event, index) => {
    // Arrow keys move through the grid like a radio group.
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = AVATAR_IDS[(index + step + AVATAR_IDS.length) % AVATAR_IDS.length];
    setAvatar(next);
    formRef.current?.querySelector(`[data-avatar="${next}"]`)?.focus();
  };

  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-profile-panel" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <SetupField title="Your name (optional)">
        <span className="onboarding-key-input">
          <UserRound size={19} />
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="What should we call you?"
            aria-label="Your name"
            data-field="name"
            maxLength={MAX_NAME_LENGTH}
            autoComplete="given-name"
            className="onboarding-name-input"
          />
        </span>
      </SetupField>

      <SetupField title="Your avatar">
        <div className="onboarding-avatar-grid" role="radiogroup" aria-label="Your avatar">
          {AVATAR_IDS.map((id, index) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={avatar === id}
              aria-label={AVATAR_LABELS[id]}
              title={AVATAR_LABELS[id]}
              tabIndex={avatar === id ? 0 : -1}
              data-avatar={id}
              className={`onboarding-avatar ${avatar === id ? 'is-selected' : ''}`}
              onClick={() => setAvatar(id)}
              onKeyDown={(event) => pickAvatar(event, index)}
            >
              <ProfileAvatar avatar={id} size={22} />
            </button>
          ))}
        </div>
        <p className="onboarding-key-help">Shown next to your messages in the chat.</p>
      </SetupField>

      {isDesktop && (
        <SetupField title="Save projects in">
          <span className="onboarding-folder">
            <FolderOpen size={19} />
            <span className="onboarding-folder-path" title={folder || ''}>{folder || '…'}</span>
            <button type="button" onClick={onChooseFolder}>Change</button>
          </span>
          <p className={`onboarding-key-help ${folderStatus?.kind === 'error' ? 'is-error' : ''}`} role={folderStatus ? 'status' : undefined}>
            {folderStatus?.text || 'Each project gets its own folder here.'}
          </p>
        </SetupField>
      )}
    </form>
  );
}

// `onExit` is only passed when onboarding is replayed from Settings: the user
// already has a setup, so they may leave without re-entering a key.
// `termsOnly` shows just the terms slide, to a returning user after the terms
// or privacy policy change (App.jsx); `onAgree` saves the agreement.
// `welcomeOnly` shows just the welcome slide, the launch screen a returning
// user sees each time the app starts; its start button reads "Let’s Go"
// (instead of "Get started") and goes to the home page.
const STEP_RANK = { welcome: 0, terms: 1, theme: 2, profile: 3, storage: 4, ai: 5 };

// Each setup slide's heading and the line under it.
const SLIDE_COPY = {
  terms: {
    title: 'Read the terms and privacy policy.',
    text: 'They explain the rules for using AppBlips and how your data is handled.',
  },
  termsUpdated: {
    title: 'We’ve updated our terms.',
    text: 'Please review the latest Terms of Service and Privacy Policy before you continue using AppBlips.',
  },
  theme: {
    title: 'Light or dark?',
    text: 'What do you prefer? You can always change this later.',
  },
  profile: {
    title: 'What should we call you?',
    text: isDesktop
      ? 'Your name and avatar appear next to your messages in the chat. Then choose where your projects are saved. You can change these later by replaying onboarding in Settings.'
      : 'Your name and avatar appear next to your messages in the chat.',
  },
  storage: {
    title: 'Your projects live in this browser.',
    text: 'Before you start, here is how saving works in the web version of AppBlips.',
  },
  ai: {
    title: 'Choose the AI that builds with you.',
    text: isSelfHostedWeb()
      ? 'Connect through Anthropic, OpenAI, Gemini, xAI, DeepSeek, or OpenRouter, or use LM Studio or Ollama on your local server. You can change this later in Settings.'
      : 'Connect through Anthropic, OpenAI, Gemini, xAI, DeepSeek, or OpenRouter. You can change this later in Settings.',
  },
};

export default function DesktopOnboarding({ providerInfo, onComplete: finishSetup, onExit: exitSetup, termsOnly = false, welcomeOnly = false, introHeld = false, onAgree, resolvedTheme, themePreference, onToggleTheme, onSetTheme }) {
  const [compact, setCompact] = useState(() => window.matchMedia(COMPACT_ONBOARDING_QUERY).matches);
  useEffect(() => {
    const media = window.matchMedia(COMPACT_ONBOARDING_QUERY);
    const update = () => setCompact(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);

  // The welcome slide is hidden on phones and touch tablets for now: setup
  // starts at the terms, and a returning user's launch welcome is skipped.
  const [step, setCurrentStep] = useState(() => (termsOnly || compact ? 'terms' : 'welcome'));
  // Slide direction follows the step order; only updated when the step
  // changes so unrelated re-renders don't restart the animation.
  const [slide, setSlide] = useState({ step, rank: STEP_RANK[step], dir: 'forward', from: null });
  if (slide.step !== step) {
    const rank = STEP_RANK[step];
    setSlide({ step, rank, dir: rank < slide.rank ? 'back' : 'forward', from: slide.step });
  }
  // The handoff between the welcome slide and the first setup slide is the
  // journey's biggest move, so it gets its own slower, gentler timing.
  const handoff = slide.from !== null && (slide.from === 'welcome' || slide.step === 'welcome') ? ' is-handoff' : '';
  // The push: a frozen copy of the outgoing slide slides off while the new
  // one slides in after it. A DOM clone, so the old slide's form state isn't
  // kept alive; it's removed when its animation ends.
  const stageRef = useRef(null);
  const [skyReady, setSkyReady] = useState(true);
  const setStep = (next) => {
    const old = stageRef.current;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (old && next !== step && !reduced && !compact) {
      const viewport = old.parentNode;
      viewport.querySelectorAll('.is-leaving').forEach((el) => el.remove());
      const ghost = old.cloneNode(true);
      ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      // A cloned canvas comes out blank, so copy each one's last frame (the
      // welcome headline's particles and the start key's star).
      const canvases = old.querySelectorAll('canvas');
      ghost.querySelectorAll('canvas').forEach((copy, index) => {
        const source = canvases[index];
        copy.width = source.width;
        copy.height = source.height;
        if (source.width && source.height) copy.getContext('2d')?.drawImage(source, 0, 0);
      });
      ghost.classList.add('is-leaving');
      // The welcome hero is one centred composition, so leaving it fades it
      // out where it stands instead of pushing it off to the left; the
      // first setup slide still pushes in from the right.
      ghost.dataset.dir = step === 'welcome' ? 'fade' : STEP_RANK[next] < STEP_RANK[step] ? 'back' : 'forward';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      // Keep the clone at the outgoing slide's size. The welcome slide hides
      // the footer, so the viewport gets shorter as setup begins; a clone that
      // followed it would re-lay its cqh-sized hero and jump on the first
      // frame. The viewport clips whatever now sits behind the footer.
      ghost.style.bottom = 'auto';
      ghost.style.height = `${old.offsetHeight}px`;
      // Animation events bubble from children, so wait for the ghost itself.
      const removeGhost = (event) => {
        if (event.target === ghost) ghost.remove();
      };
      ghost.addEventListener('animationend', removeGhost);
      ghost.addEventListener('animationcancel', removeGhost);
      viewport.appendChild(ghost);
      ghost.scrollTop = old.scrollTop;
    }
    if (next === 'welcome' && next !== step) setSkyReady(Boolean(reduced));
    setCurrentStep(next);
  };
  useEffect(() => {
    if (step !== 'welcome' || skyReady) return undefined;
    // Initializing the starfield's shaders can stall the slide on the way back.
    const entrance = stageRef.current?.getAnimations?.()[0];
    let cancelled = false;
    const showSky = () => { if (!cancelled) setSkyReady(true); };
    Promise.resolve(entrance?.finished).then(showSky, showSky);
    return () => { cancelled = true; };
  }, [step, skyReady]);
  const [profile] = useState(loadProfile);
  const [name, setName] = useState(profile.name);
  const [avatar, setAvatar] = useState(profile.avatar || AVATAR_IDS[0]);
  const [folder, setFolder] = useState(null);
  const [folderStatus, setFolderStatus] = useState(null);
  // The renderer's copy of the projects was read from the old folder, so a
  // change reloads the app once setup is over (it won't show again then: the
  // AI setup is saved first).
  const [folderChanged, setFolderChanged] = useState(false);
  const leave = (done) => (...args) => {
    if (folderChanged) window.location.reload();
    else done?.(...args);
  };
  const onComplete = leave(finishSetup);
  const onExit = exitSetup ? leave(exitSetup) : null;
  const providerOptions = useMemo(() => userProviderOptions({ allowLocal: isSelfHostedWeb() }), []);
  const [providerId, setProviderId] = useState(providerInfo?.id || '');
  const provider = providerOptions.find((option) => option.id === providerId) || null;
  const [baseUrl, setBaseUrl] = useState(providerInfo?.baseUrl || '');
  const changeProvider = (id) => { setProviderId(id); setModel(''); setApiKey(''); setBaseUrl(''); };
  const [model, setModel] = useState(
    (provider && providerInfo?.id === provider.id && providerInfo?.model) || provider?.models[0]?.id || '',
  );
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState(null);
  // Set when "Start building" is pressed with fields missing; from then on the
  // missing fields stay marked until they are filled in.
  const [attempted, setAttempted] = useState(false);
  const titleRef = useRef(null);
  const formRef = useRef(null);

  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => {
    if (!compact || !stageRef.current) return undefined;
    const stage = stageRef.current;
    // Keep the edited field visible when the keyboard changes the scrollport.
    const observer = new ResizeObserver(() => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && stage.contains(field)) {
        field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [compact, step]);
  useEffect(() => {
    if (isDesktop) desktopBridge.folder.get().then(setFolder).catch((err) => logWarn('Could not read the projects folder location', err));
  }, []);

  const chooseFolder = async () => {
    try {
      const result = await desktopBridge.folder.choose();
      if (!result.changed) return;
      setFolder(result.root);
      setFolderChanged(true);
      setFolderStatus({ kind: 'ok', text: result.moved ? `Folder changed. Moved ${result.moved} ${result.moved === 1 ? 'project' : 'projects'}.` : 'Folder changed.' });
    } catch (err) {
      logError('Could not change the projects folder during setup', err);
      setFolderStatus({ kind: 'error', text: ipcErrorMessage(err) || 'Could not change the folder.' });
    }
  };

  // The name is optional: chat shows only the avatar without one.
  const continueAfterProfile = () => {
    try {
      saveProfile({ name, avatar });
    } catch (err) {
      // Only the chat name and avatar are lost; setup itself can go on.
      logWarn('Could not save the name and avatar', err);
    }
    setStep(hasStorage ? 'storage' : 'ai');
  };

  // The browser version adds a slide about where its projects are kept.
  const hasStorage = !isDesktop;

  const needsProvider = !provider;
  const needsKey = !provider?.local && !apiKey.trim();
  const needsModel = !model.trim();
  const errors = attempted ? {
    provider: needsProvider ? 'Choose your AI provider.' : '',
    key: needsKey ? (provider ? `Paste your ${provider.label} API key here.` : 'Paste your API key here.') : '',
    model: needsModel ? 'Choose a model, or type its ID.' : '',
  } : {};
  const busy = status?.kind === 'busy' || status?.kind === 'ok';

  const save = async () => {
    if (busy) return;
    if (needsProvider || needsKey || needsModel) {
      setAttempted(true);
      const first = formRef.current?.querySelector(needsProvider ? '[data-field="provider"]' : needsKey ? '[data-field="key"]' : '[data-field="model"] input');
      first?.focus();
      return;
    }
    setStatus({ kind: 'busy', text: 'Saving your AI setup…' });
    try {
      await providerApi.set({
        enabled: true,
        id: provider.id,
        model: model.trim(),
        ...(provider.local ? { baseUrl: baseUrl.trim() } : {}),
        apiKey: apiKey.trim(),
      });
      setStatus({ kind: 'ok', text: 'You’re ready.' });
      window.setTimeout(onComplete, 350);
    } catch (error) {
      logError(`Could not save the AI setup (${provider.id})`, error);
      setStatus({ kind: 'error', text: ipcErrorMessage(error) || 'Could not save your AI setup.' });
    }
  };

  // Leave without a provider; setup is marked done so it doesn't reopen, and
  // Settings → AI can add one later.
  const skipAi = async () => {
    if (busy) return;
    setStatus({ kind: 'busy', text: 'Skipping…' });
    try {
      await providerApi.set({ onboardingComplete: true });
      onComplete();
    } catch (error) {
      logError('Could not skip the AI setup', error);
      setStatus({ kind: 'error', text: ipcErrorMessage(error) || 'Could not skip the AI setup.' });
    }
  };

  const isWelcome = step === 'welcome';
  // Rings hang round the planet from the storage step on (rank 4), so on
  // desktop, which has no storage step, they arrive with the AI step.
  const cosmos = !isWelcome && STEP_RANK[step] >= 4 ? ' has-rings' : '';
  // A returning user (onboarding already done) goes straight home from the
  // welcome slide; a new one starts setup.
  const welcomeStartLabel = welcomeOnly ? 'Let’s Go' : 'Get started';
  const [welcomePillar, setWelcomePillar] = useState(0);
  const isTerms = step === 'terms';
  const isTheme = step === 'theme';
  const isProfile = step === 'profile';
  const isStorage = step === 'storage';
  const isLast = step === 'ai';
  const themeChoice = themePreference || resolvedTheme;
  const pickTheme = (id) => {
    if (onSetTheme) onSetTheme(id);
    else if (id !== resolvedTheme) onToggleTheme?.();
  };
  // The slides in order; storage only appears where it applies.
  const steps = termsOnly
    ? ['terms']
    : welcomeOnly
      ? ['welcome']
      : [...(compact ? [] : ['welcome']), 'terms', 'theme', 'profile', ...(hasStorage ? ['storage'] : []), 'ai'];
  if (!steps.includes(step) && !(welcomeOnly && compact)) setCurrentStep(steps[0]);
  const stepIndex = steps.indexOf(step);
  const back = stepIndex > 0 ? steps[stepIndex - 1] : null;
  const stepCount = steps.length;
  const stepNumber = stepIndex + 1;
  const goBack = () => {
    setStatus(null);
    setStep(back);
  };
  const agree = () => {
    onAgree?.();
    if (termsOnly) onComplete();
    else setStep('theme');
  };
  const leaveWelcome = welcomeOnly ? onComplete : () => setStep('terms');
  const next = isWelcome
    ? leaveWelcome
    : isTerms
      ? agree
      : isTheme
        ? () => setStep('profile')
        : isProfile
          ? continueAfterProfile
          : () => setStep('ai');
  const copy = SLIDE_COPY[
    isTerms && termsOnly ? 'termsUpdated'
      : step
  ];

  const activeWelcomeAccent = (WELCOME_PILLARS[welcomePillar] || WELCOME_PILLARS[0]).accent;

  const skipLaunchWelcome = welcomeOnly && compact;
  useEffect(() => {
    if (skipLaunchWelcome) finishSetup?.();
  }, [skipLaunchWelcome, finishSetup]);
  if (skipLaunchWelcome) return null;

  return (
    <div className="desktop-onboarding" role="dialog" aria-modal="true" aria-labelledby="desktop-onboarding-title">
      <div className="onboarding-backdrop" aria-hidden="true"><i /><i /><i /></div>
      <main
        data-step={step}
        style={isWelcome ? { '--intro-dawn': activeWelcomeAccent } : undefined}
        className={`desktop-onboarding-card is-setup${isWelcome || (termsOnly && isTerms) ? ' is-welcome' : ''}${isWelcome ? ' is-intro' : ''}${cosmos}${handoff}`}
      >
        {isWelcome && skyReady && !compact && (
          <div className="onboarding-sky" aria-hidden="true">
            <Galaxy
              className="onboarding-galaxy"
              focal={[0.5, 0.72]}
              density={0.35}
              glowIntensity={0.32}
              flareIntensity={1}
              twinkleIntensity={0.42}
              starSpeed={0.5}
              speed={0.6}
              rotationSpeed={0.03}
              starColors={resolvedTheme === 'light'
                ? ['#d9472f', '#2563eb', '#7c3aed', '#1e293b']
                : ['#ffffff', '#ffd7cf', '#c4b5fd', '#bae6fd']}
              mouseRepulsion
              clickWarp
              layers={2}
              dpr={0.6}
              lightMode={resolvedTheme === 'light'}
              opacity={resolvedTheme === 'light' ? 0.28 : 0.88}
            />
          </div>
        )}
        {/* Each setup step frames the planet differently, so every advance
            is a camera move (see "The journey" in desktop-onboarding.css).
            The orbit layer moves with the planet and carries what hangs
            round it: rings and the AI step's signal pulses. */}
        {!isWelcome && !compact && (
          <div className="onboarding-cosmos" aria-hidden="true">
            <span className="cosmos-sun" />
            <div className="cosmos-orbit">
              <svg className="cosmos-ring" viewBox="0 0 1800 600" focusable="false">
                <defs>
                  {/* The far half of the ring passes behind the planet. */}
                  <mask id="onboarding-ring-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="1800" height="600">
                    <rect width="1800" height="600" fill="#fff" />
                    <path d="M310 300A590 590 0 0 1 1490 300Z" fill="#000" />
                  </mask>
                </defs>
                <g transform="rotate(-22 900 300)" mask="url(#onboarding-ring-mask)">
                  <ellipse className="cosmos-ring-band" cx="900" cy="300" rx="880" ry="156" />
                  <ellipse className="cosmos-ring-line" cx="900" cy="300" rx="810" ry="140" />
                  <ellipse className="cosmos-ring-line is-inner" cx="900" cy="300" rx="740" ry="126" />
                </g>
              </svg>
              {step === 'ai' && slide.dir === 'forward' && <span className="cosmos-ping"><i /><i /><i /></span>}
            </div>
            <span className="cosmos-satellite"><i /></span>
          </div>
        )}
        <header className="onboarding-topbar">
          <div className="onboarding-brand">
            <img src="/appblips-wordmark-dark.svg" alt="AppBlips" width={1203} height={276} className="onboarding-wordmark-dark" />
            <img src="/appblips-wordmark-light.svg" alt="AppBlips" width={1203} height={276} className="onboarding-wordmark-light" />
          </div>
          {(isWelcome || onExit) && (
            <div className="onboarding-topbar-actions">
              {isWelcome && <WelcomeSiteLink className="is-header-link" />}
              {onExit && (
                <button type="button" className="onboarding-exit" onClick={onExit} disabled={status?.kind === 'busy'}>
                  Exit setup <X size={15} />
                </button>
              )}
            </div>
          )}
        </header>

        <div className="onboarding-viewport">
        <div className={`onboarding-stage${isWelcome ? ' is-intro' : ''}`} key={step} ref={stageRef} data-dir={slide.dir}>
          {isWelcome ? (
            <WelcomeHero
              formRef={formRef}
              titleRef={titleRef}
              onSubmit={leaveWelcome}
              activePillar={welcomePillar}
              onSelectPillar={setWelcomePillar}
              introHeld={introHeld}
              startLabel={welcomeStartLabel}
              theme={resolvedTheme}
              compact={compact}
            />
          ) : (<>
          <section className="onboarding-copy">
            <span className="onboarding-eyebrow">{termsOnly ? 'Updated terms' : `Step ${stepNumber} of ${stepCount}`}</span>
            <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>{copy.title}</h1>
            <p>{copy.text}</p>
          </section>
          <section className="onboarding-visual-wrap">
            {isTerms ? (
              <TermsPanel formRef={formRef} onSubmit={agree} />
            ) : isTheme ? (
              <ThemeForm formRef={formRef} onSubmit={next} theme={themeChoice} onPick={pickTheme} />
            ) : isProfile ? (
              <ProfileForm
                formRef={formRef}
                onSubmit={continueAfterProfile}
                {...{ name, setName, avatar, setAvatar, folder, folderStatus }}
                onChooseFolder={chooseFolder}
              />
            ) : isStorage ? (
              <StoragePanel formRef={formRef} onSubmit={() => setStep('ai')} />
            ) : (
              <SetupForm
                formRef={formRef}
                onSubmit={save}
                providerOptions={providerOptions}
                provider={provider}
                setProviderId={changeProvider}
                {...{ baseUrl, setBaseUrl, model, setModel, apiKey, setApiKey, showKey, setShowKey, errors }}
                weakEncryption={providerInfo?.weakEncryption}
                compact={compact}
              />
            )}
          </section>
          </>)}
        </div>
        </div>

        <footer className="onboarding-footer">
          <div className="onboarding-footer-start">
            {back && (
              <button type="button" className="onboarding-skip" onClick={goBack} disabled={busy}>
                <ArrowLeft size={16} /> Back
              </button>
            )}
          </div>
          <div className="onboarding-actions">
            {isLast && status?.kind === 'error' && <span className="onboarding-error" role="alert"><CircleAlert size={15} /> {status.text}</span>}
            {isLast && (
              <button type="button" className="onboarding-skip" onClick={skipAi} disabled={busy}>
                Skip for now
              </button>
            )}
            {isLast ? (
              <button
                type="button"
                className="onboarding-next"
                onClick={save}
                disabled={busy}
              >
                {status?.kind === 'busy' ? <Loader2 className="animate-spin" size={18} /> : status?.kind === 'ok' && <Check size={18} />}
                {busy ? status.text : <>Start building <ArrowRight size={18} /></>}
              </button>
            ) : (
              <button type="button" className="onboarding-next" onClick={next} disabled={busy}>
                {isWelcome ? welcomeStartLabel : isTerms ? 'I agree' : isStorage ? 'I understand' : 'Continue'} <ArrowRight size={18} />
              </button>
            )}
          </div>
        </footer>
      </main>
    </div>
  );
}
