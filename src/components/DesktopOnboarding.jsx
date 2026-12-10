import { useEffect, useId, useRef, useState } from 'react';
import '../styles/app/desktop-onboarding.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CornerDownLeft, CircleAlert, CircleCheck, Cpu, Download, Eye, EyeOff,
  FileText, FolderOpen, HardDrive, Info, KeyRound, Loader2, Monitor, MonitorSmartphone, Moon, Plug, ShieldCheck, Sparkles, Sun, Trash2, Unplug, UserRound, X,
} from 'lucide-react';
import { desktopBridge, ipcErrorMessage, providerApi, isDesktop } from '../lib/desktop';
import { logError, logWarn } from '../lib/errorLog';
import { AVATAR_IDS, AVATAR_LABELS, MAX_NAME_LENGTH, loadProfile, saveProfile } from '../lib/profile';
import { USER_PROVIDER_OPTIONS } from '../../electron/server/providers.js';
import Modal from './Modal';
import ProfileAvatar from './ProfileAvatar';
import ModelCombobox from './ModelCombobox';
import useProviderModels from '../hooks/useProviderModels';
import useAnchoredList from '../hooks/useAnchoredList';
import useTestCooldown from '../hooks/useTestCooldown';
import { ONBOARDING_PROVIDER_LOGOS } from './providerLogos';
import { PRIVACY_URL, TERMS_URL } from '../lib/legal';
import { driveSync } from '../lib/googleDrive';
import useDriveSyncStatus from '../hooks/useDriveSyncStatus';
import Galaxy from './reactbits/Galaxy';
import RotatingText from './reactbits/RotatingText';

// One labelled field. `error` appears only after the user has tried to
// continue, so an untouched form doesn't open covered in red.
function SetupField({ title, error, children }) {
  return (
    <div className={`onboarding-field ${error ? 'is-invalid' : ''}`}>
      <span className="onboarding-field-label">{title}</span>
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
// the list comes from the provider, so it can't load without them. Portaled to <body> because
// the setup card's backdrop-filter would otherwise trap a fixed overlay inside
// it. It follows the app theme, as the page does.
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

function SetupForm({ formRef, onSubmit, providerOptions, provider, setProviderId, model, setModel, apiKey, setApiKey, showKey, setShowKey, weakEncryption, errors }) {
  // `provider` is null until one is picked; the empty id and key keep the
  // model list from loading for no provider.
  const modelList = useProviderModels({ id: provider ? provider.id : '', apiKey: provider ? apiKey : '' });
  const [needKey, setNeedKey] = useState(false);
  // The result belongs to the provider, key and model it was run with, so
  // editing any of them hides it rather than leaving a stale "Connected".
  const testFor = `${provider?.id || ''}\n${model.trim()}\n${apiKey.trim()}`;
  const [test, setTest] = useState(null); // { for, kind: 'busy' | 'ok' | 'error', text }
  const testShown = test?.for === testFor ? test : null;
  const testCooldown = useTestCooldown('ai');
  const canTest = Boolean(provider && apiKey.trim() && model.trim()) && testShown?.kind !== 'busy' && !testCooldown.secondsLeft;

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
        userProvider: { id: provider.id, model: model.trim(), apiKey: apiKey.trim() },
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
    if (provider && apiKey.trim()) return true;
    setNeedKey(true);
    return false;
  };
  const closeNeedKey = () => {
    setNeedKey(false);
    formRef.current?.querySelector(provider ? '[data-field="key"]' : '[data-field="provider"]')?.focus();
  };
  const keyUrl = !provider ? null : provider.id === 'gemini' ? 'https://aistudio.google.com/apikey' : provider.id === 'deepseek' ? 'https://platform.deepseek.com/api_keys' : provider.id === 'openai' ? 'https://platform.openai.com/api-keys' : provider.id === 'anthropic' ? 'https://platform.claude.com/settings/keys' : provider.id === 'xai' ? 'https://console.x.ai/team/default/api-keys' : 'https://openrouter.ai/settings/keys';

  return (
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <SetupField title="Provider" error={errors.provider}>
        <ProviderSelect options={providerOptions} value={provider?.id || ''} onChange={setProviderId} invalid={Boolean(errors.provider)} />
      </SetupField>

      <SetupField title="API key" error={errors.key}>
        <span className="onboarding-key-input">
          <KeyRound size={19} />
          <input
            type={showKey ? 'text' : 'password'}
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={provider ? `Your ${provider.label} API key` : 'Your API key'}
            aria-label={provider ? `${provider.label} API key` : 'API key'}
            aria-invalid={Boolean(errors.key)}
            data-field="key"
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
          <button type="button" onClick={() => setShowKey((value) => !value)} aria-label={showKey ? 'Hide API key' : 'Show API key'}>
            {showKey ? <EyeOff size={19} /> : <Eye size={19} />}
          </button>
        </span>
        <p className="onboarding-key-help">
          {isDesktop ? 'Stays on this computer.' : 'Saved in this browser only, never on the server.'}
          {keyUrl && <a href={keyUrl} target="_blank" rel="noopener noreferrer">Get a key <ArrowUpRight size={15} /></a>}
        </p>
        {isDesktop && weakEncryption && (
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
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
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

// Google's "G", for the Connect Google Drive button.
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

// Browser version only, after the theme: the optional Google Drive backup,
// through Google's own sign-in popup (lib/googleDrive). There is no AppBlips
// account. What Drive gives, and what skipping it costs, sit on the slide
// itself, so "Not now" needs no second warning. Connecting is the footer's
// main button (it must open Google's popup straight from the click).
function DrivePanel({ formRef, onSubmit, connected, busy, error, onDisconnect }) {
  const points = [
    { icon: ShieldCheck, title: 'Safe if you clear your browser', text: 'Projects are kept even when this browser’s data is cleared.' },
    { icon: MonitorSmartphone, title: 'On all your devices', text: 'Open your projects in any browser where you connect the same Google account.' },
    { icon: Trash2, title: 'Without it, projects stay in this browser', text: 'Clearing its data deletes them. You can connect Google Drive later in Settings.' },
  ];
  return (
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      {connected ? (
        <div className="onboarding-drive-connected">
          <p className="onboarding-account-note is-success" role="status">
            <Check size={16} aria-hidden="true" />
            <span>Your projects now save to Google Drive.</span>
          </p>
          <button type="button" className="onboarding-drive-option" onClick={onDisconnect} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" size={18} aria-hidden="true" /> : <Unplug size={18} aria-hidden="true" />}
            {' '}{busy ? 'Disconnecting…' : 'Disconnect'}
          </button>
        </div>
      ) : (
        <ul className="onboarding-free-list">
          {points.map(({ icon: Icon, title, text }) => (
            <li key={title}>
              <span className="onboarding-free-icon"><Icon size={18} /></span>
              <span><strong>{title}</strong><span>{text}</span></span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="onboarding-key-help is-error" role="alert">{error}</p>}
    </form>
  );
}

// First slide: the front door. Unlike the setup slides that follow (copy
// panel beside a form), it is one centred composition over the curved horizon
// and Galaxy sky: a kinetic headline driven by a self-typing prompt line, and
// a trust strip. The logo sits in the top bar, as on every other slide.
const WELCOME_PILLARS = [
  { id: 'app', noun: 'interactive apps.', label: 'Apps', accent: '#34d399', prompt: 'Build a habit tracker that charts my weekly streaks.' },
  { id: 'website', noun: 'custom websites.', label: 'Websites', accent: '#ec6452', prompt: 'Make a one-page site for my neighborhood bakery.' },
  { id: 'game', noun: 'browser games.', label: 'Games', accent: '#a78bfa', prompt: 'Create a 3D first-person shooter with dynamic lighting.' },
  { id: 'agent', noun: 'cloud workflows.', label: 'Live Agent', accent: '#38bdf8', prompt: 'Monitor the web for new posts about my business.' },
];

const WELCOME_PILLAR_NOUNS = WELCOME_PILLARS.map((item) => item.noun);

const PROMPT_TYPE_MS = 40;
const PROMPT_SEND_MS = 320;
const PROMPT_HOLD_MS = 2600;
const PROMPT_HOLD_REDUCED_MS = 4200;

const prefersReducedMotion = () => typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// `introHeld` is true while the launch splash still covers the slide: the
// logo's entrance waits (paused in CSS) so it plays where it can be seen.
function WelcomeHero({ formRef, titleRef, onSubmit, activePillar, onSelectPillar, introHeld, startLabel }) {
  const rotateRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion] = useState(prefersReducedMotion);
  // The example prompt types itself into the line, "sends" (the return mark
  // lights), and only then does the headline (and the horizon's colour, via
  // onSelectPillar) change to what it built. `mode` is the line's pillar and
  // runs one step ahead of `activePillar`, the headline's.
  const [mode, setMode] = useState(activePillar);
  const pillar = WELCOME_PILLARS[mode] || WELCOME_PILLARS[0];
  const shown = WELCOME_PILLARS[activePillar] || WELCOME_PILLARS[0];
  const freshLine = (id) => ({ id, typed: reducedMotion ? Infinity : 0, sent: false });
  const [line, setLine] = useState(() => freshLine(pillar.id));
  if (line.id !== pillar.id) setLine(freshLine(pillar.id));
  const typed = Math.min(line.id === pillar.id ? line.typed : 0, pillar.prompt.length);
  const sent = line.id === pillar.id && line.sent;

  useEffect(() => {
    if (line.id !== pillar.id) return undefined;
    let timer;
    if (typed < pillar.prompt.length) {
      // Advance by the time that actually passed, so a busy frame skips a
      // character instead of slowing the whole line. A beat longer after a
      // space reads as typing, not a ticker.
      const delay = pillar.prompt[typed - 1] === ' ' ? PROMPT_TYPE_MS * 2.2 : PROMPT_TYPE_MS;
      const scheduledAt = performance.now();
      timer = setTimeout(() => {
        const steps = Math.max(1, Math.floor((performance.now() - scheduledAt) / delay));
        setLine((current) => ({ ...current, typed: Math.min(current.typed + steps, pillar.prompt.length) }));
      }, delay);
    } else if (!sent) {
      timer = setTimeout(() => {
        setLine((current) => ({ ...current, sent: true }));
        rotateRef.current?.jumpTo(mode);
        onSelectPillar(mode);
      }, PROMPT_SEND_MS);
    } else if (!paused) {
      // Hovering or focusing the line holds a finished prompt in place; it
      // never freezes one half-typed.
      timer = setTimeout(
        () => setMode((mode + 1) % WELCOME_PILLARS.length),
        reducedMotion ? PROMPT_HOLD_REDUCED_MS : PROMPT_HOLD_MS,
      );
    }
    return () => clearTimeout(timer);
  }, [paused, line.id, pillar, typed, sent, mode, onSelectPillar, reducedMotion]);

  const pickMode = (index) => {
    setLine(freshLine(WELCOME_PILLARS[index].id));
    setMode(index);
  };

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
      <svg className="welcome-logo" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
        <path className="welcome-logo-tile" d="M118 0H394C477.4 0 512 34.6 512 118V394C512 477.4 477.4 512 394 512H118C34.6 512 0 477.4 0 394V118C0 34.6 34.6 0 118 0Z" />
        <path className="welcome-logo-wave" pathLength="1" d="M106 296C146 166 206 166 246 252S348 346 382 214" />
        <circle className="welcome-logo-dot" cx="388" cy="196" r="46" />
      </svg>
      <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1} className="welcome-headline">
        <span className="welcome-headline-lead">Let’s build</span>{' '}
        <span className="welcome-headline-rotor">
          <span className="welcome-headline-sizer" aria-hidden="true">
            {WELCOME_PILLAR_NOUNS.map((noun) => <span key={noun}>{noun}</span>)}
          </span>
          <RotatingText
            ref={rotateRef}
            texts={WELCOME_PILLAR_NOUNS}
            effect="slide"
            animatePresenceMode="sync"
            blur={3}
            splitBy="words"
            staggerDuration={0.035}
            auto={false}
            mainClassName="welcome-rotating-noun"
          />
        </span>
      </h1>

      <p className="welcome-lede">
        Describe your idea, refine it visually on a live canvas, or hand complex code and data tasks to a private Linux cloud computer.
      </p>

      <div
        className={`welcome-prompt${paused ? ' is-paused' : ''}${sent ? ' is-sent' : ''}`}
        style={{ '--prompt-accent': pillar.accent }}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false);
        }}
      >
        <div className="welcome-prompt-modes" role="tablist" aria-label="What you can build">
          {WELCOME_PILLARS.map((item, index) => {
            const selected = index === mode;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="welcome-prompt-line"
                className={`welcome-prompt-mode${selected ? ' is-active' : ''}`}
                style={{ '--mode-accent': item.accent }}
                onClick={() => pickMode(index)}
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <div key={pillar.id} id="welcome-prompt-line" role="tabpanel" aria-label={`Example: ${pillar.prompt}`} className="welcome-prompt-line">
          <span className="welcome-prompt-text" aria-hidden="true">
            <span className="welcome-prompt-ghost">{pillar.prompt}</span>
            <span className="welcome-prompt-typed">
              {pillar.prompt.slice(0, typed)}
              <i className="welcome-prompt-caret" />
            </span>
          </span>
          <CornerDownLeft size={17} className="welcome-prompt-send" aria-hidden="true" />
        </div>
      </div>

      <div className="welcome-foot">
        <ul className="welcome-trust" aria-label="Privacy and ownership highlights">
          <li><KeyRound size={13} aria-hidden="true" /> Bring your own API key</li>
          <li><ShieldCheck size={13} aria-hidden="true" /> Keys stay on your device</li>
          <li><Sparkles size={13} aria-hidden="true" /> Export &amp; own your code</li>
        </ul>
        <a className="welcome-more-link" href="https://appblips.com" target="_blank" rel="noopener noreferrer">
          appblips.com <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      </div>

      {/* Desktop and tablet: the start key sits under the prompt it
          introduces. Phones keep it in the sticky footer (CSS). */}
      <button type="submit" className="onboarding-next welcome-cta">
        {startLabel} <ArrowRight size={18} />
      </button>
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
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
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
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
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
// Google Drive (web, where it's set up) takes the place of the profile and
// storage slides.
const STEP_RANK = { welcome: 0, terms: 1, theme: 2, drive: 3, profile: 3, storage: 4, ai: 5 };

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
    text: 'System follows your device’s setting. You can switch any time with the sun and moon button.',
  },
  drive: {
    title: 'Back up projects to Google Drive',
    text: 'Save projects in a private “AppBlips” folder in your Google Drive. AppBlips can see only the files it creates.',
  },
  driveConnected: {
    title: 'Google Drive is connected',
    text: 'Your projects save to a private “AppBlips” folder in your Google Drive. AppBlips can see only the files it creates.',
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
    text: 'Connect through Anthropic, OpenAI, Gemini, xAI, DeepSeek, or OpenRouter. You can change this later in Settings.',
  },
};

export default function DesktopOnboarding({ providerInfo, onComplete: finishSetup, onExit: exitSetup, termsOnly = false, welcomeOnly = false, introHeld = false, onAgree, resolvedTheme, themePreference, onToggleTheme, onSetTheme }) {
  const [step, setCurrentStep] = useState(() => (termsOnly ? 'terms' : 'welcome'));
  // Slide direction follows the step order; only updated when the step
  // changes so unrelated re-renders don't restart the animation.
  const [slide, setSlide] = useState({ step, rank: STEP_RANK[step], dir: 'forward' });
  if (slide.step !== step) {
    const rank = STEP_RANK[step];
    setSlide({ step, rank, dir: rank < slide.rank ? 'back' : 'forward' });
  }
  // The push: a frozen copy of the outgoing slide slides off while the new
  // one slides in after it. A DOM clone, so the old slide's form state isn't
  // kept alive; it's removed when its animation ends.
  const stageRef = useRef(null);
  const setStep = (next) => {
    const old = stageRef.current;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (old && next !== step && !reduced) {
      const viewport = old.parentNode;
      viewport.querySelectorAll('.is-leaving').forEach((el) => el.remove());
      const ghost = old.cloneNode(true);
      ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
      ghost.classList.add('is-leaving');
      ghost.dataset.dir = STEP_RANK[next] < STEP_RANK[step] ? 'back' : 'forward';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      // `animationend` bubbles up from the slide's own child animations (the
      // welcome slide's fade-ins), so only remove the ghost when its push-out ends.
      const onEnd = (event) => {
        if (event.target !== ghost) return;
        ghost.removeEventListener('animationend', onEnd);
        ghost.remove();
      };
      ghost.addEventListener('animationend', onEnd);
      viewport.appendChild(ghost);
      ghost.scrollTop = old.scrollTop;
    }
    setCurrentStep(next);
  };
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
  const providerOptions = USER_PROVIDER_OPTIONS;
  const [providerId, setProviderId] = useState(providerInfo?.id || '');
  const provider = providerOptions.find((option) => option.id === providerId) || null;
  const changeProvider = (id) => { setProviderId(id); setModel(''); setApiKey(''); };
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

  // After the theme (web only, where Drive is set up): the optional Google
  // Drive backup. Elsewhere the profile and (web) the browser storage slide.
  const showDrive = driveSync.available();
  const driveStatus = useDriveSyncStatus();
  const driveConnected = driveStatus.state !== 'off';
  const [driveAction, setDriveAction] = useState(null); // 'connect' | 'disconnect' | null
  const [driveError, setDriveError] = useState('');
  const hasDrive = !isDesktop && showDrive;
  const hasStorage = !isDesktop && !hasDrive;
  // Google's popup must open straight from the click, so this runs in the
  // click handler itself.
  const connectDrive = async () => {
    setDriveAction('connect');
    setDriveError('');
    try {
      await driveSync.connect({ waitForSync: false });
      setStep('ai');
    } catch (err) {
      logError('Could not connect Google Drive', err);
      setDriveError(err?.message || 'Could not connect Google Drive.');
    } finally {
      setDriveAction(null);
    }
  };
  const disconnectDrive = async () => {
    setDriveAction('disconnect');
    setDriveError('');
    try {
      await driveSync.disconnect();
    } catch (err) {
      logError('Could not disconnect Google Drive', err);
      setDriveError(err?.message || 'Could not disconnect Google Drive.');
    } finally {
      setDriveAction(null);
    }
  };

  const needsProvider = !provider;
  const needsKey = !apiKey.trim();
  const needsModel = !model.trim();
  const errors = attempted ? {
    provider: needsProvider ? 'Choose your AI provider.' : '',
    key: needsKey ? (provider ? `Paste your ${provider.label} API key here.` : 'Paste your API key here.') : '',
    model: needsModel ? 'Choose a model, or type its ID.' : '',
  } : {};
  const busy = status?.kind === 'busy' || status?.kind === 'ok' || driveAction !== null;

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
      await providerApi.set({ enabled: true, id: provider.id, model: model.trim(), apiKey: apiKey.trim() });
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
  // A returning user (onboarding already done) goes straight home from the
  // welcome slide; a new one starts setup.
  const welcomeStartLabel = welcomeOnly ? 'Let’s Go' : 'Get started';
  const [welcomePillar, setWelcomePillar] = useState(0);
  const isTerms = step === 'terms';
  const isTheme = step === 'theme';
  const isDrive = step === 'drive';
  const isProfile = step === 'profile';
  const isStorage = step === 'storage';
  const isLast = step === 'ai';
  const themeChoice = themePreference || resolvedTheme;
  const pickTheme = (id) => {
    if (onSetTheme) onSetTheme(id);
    else if (id !== resolvedTheme) onToggleTheme?.();
  };
  // The slides in order; Drive, profile and storage only appear where they apply.
  const steps = termsOnly
    ? ['terms']
    : welcomeOnly
      ? ['welcome']
      : hasDrive
      ? ['welcome', 'terms', 'theme', 'drive', 'ai']
      : ['welcome', 'terms', 'theme', 'profile', ...(hasStorage ? ['storage'] : []), 'ai'];
  if (!steps.includes(step)) setCurrentStep('welcome');
  const stepIndex = steps.indexOf(step);
  const back = stepIndex > 0 ? steps[stepIndex - 1] : null;
  const stepCount = steps.length;
  const stepNumber = stepIndex + 1;
  const goBack = () => {
    setStatus(null);
    setDriveError('');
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
        ? () => setStep(hasDrive ? 'drive' : 'profile')
        : isProfile
          ? continueAfterProfile
          : isDrive
            ? (driveConnected ? () => setStep('ai') : connectDrive)
            : () => setStep('ai');
  const copy = SLIDE_COPY[
    isTerms && termsOnly ? 'termsUpdated'
      : isDrive && driveConnected ? 'driveConnected'
        : step
  ];

  return (
    <div className="desktop-onboarding" role="dialog" aria-modal="true" aria-labelledby="desktop-onboarding-title">
      <div className="onboarding-backdrop" aria-hidden="true"><i /><i /><i /></div>
      <main className={`desktop-onboarding-card is-setup${isWelcome || (termsOnly && isTerms) ? ' is-welcome' : ''}${isWelcome ? ' is-intro' : ''}`}>
        {isWelcome && (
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
              lightMode={resolvedTheme === 'light'}
              opacity={resolvedTheme === 'light' ? 0.28 : 0.88}
            />
          </div>
        )}
        <header className="onboarding-topbar">
          <div className="onboarding-brand">
            <img src="/favicon.svg" alt="" width={512} height={512} className="onboarding-brand-mark" />
            <img src="/appblips-wordmark-dark.svg" alt="AppBlips" width={1203} height={276} className="onboarding-wordmark-dark" />
            <img src="/appblips-wordmark-light.svg" alt="AppBlips" width={1203} height={276} className="onboarding-wordmark-light" />
          </div>
          {/* One segment per step, filled up to this one. The step line above
              each heading already says "Step n of m" to screen readers. */}
          {!isWelcome && !termsOnly && (
            <ol className="onboarding-progress" aria-hidden="true">
              {steps.map((id, index) => (
                <li key={id} className={index < stepNumber ? 'is-done' : undefined} />
              ))}
            </ol>
          )}
          {onExit && (
            <div className="onboarding-topbar-actions">
              <button type="button" className="onboarding-exit" onClick={onExit} disabled={status?.kind === 'busy'}>
                Exit setup <X size={15} />
              </button>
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
            ) : isDrive ? (
              <DrivePanel
                formRef={formRef}
                onSubmit={next}
                connected={driveConnected}
                busy={driveAction === 'disconnect'}
                error={driveError}
                onDisconnect={disconnectDrive}
              />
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
                {...{ model, setModel, apiKey, setApiKey, showKey, setShowKey, errors }}
                weakEncryption={providerInfo?.weakEncryption}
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
            {isDrive && !driveConnected && (
              <button type="button" className="onboarding-skip" onClick={() => setStep('ai')} disabled={busy}>
                Not now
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
            ) : isDrive && !driveConnected ? (
              <button type="button" className="onboarding-next" onClick={connectDrive} disabled={busy}>
                {driveAction === 'connect' ? <Loader2 className="animate-spin" size={18} aria-hidden="true" /> : <GoogleMark />}
                {driveAction === 'connect' ? 'Connecting…' : 'Connect Google Drive'}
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
