import { useEffect, useId, useRef, useState } from 'react';
import '../styles/app/desktop-onboarding.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CornerDownLeft, CircleAlert, CircleCheck, Cpu, Download, Eye, EyeOff,
  FileText, FolderOpen, Globe, HardDrive, Info, KeyRound, Laptop, Loader2, MonitorSmartphone, Moon, Plug, ShieldCheck, Sparkles, Sun, Trash2, Unplug, UserRound, X,
} from 'lucide-react';
import { desktopBridge, ipcErrorMessage, providerApi, isDesktop } from '../lib/desktop';
import { logError, logWarn } from '../lib/errorLog';
import { AVATAR_IDS, AVATAR_LABELS, MAX_NAME_LENGTH, cleanName, loadProfile, saveProfile } from '../lib/profile';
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
    ? { title: 'Add your API key first', text: `AI Code Zero gets the list of models from ${providerLabel}, so it needs your ${providerLabel} API key before you can choose one. Paste your key in the API key box, then pick a model.`, action: 'Add my key' }
    : { title: 'Choose a provider first', text: 'AI Code Zero gets the list of models from your AI provider, so choose a provider and paste its API key before you pick a model.', action: 'Choose a provider' };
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
          {testShown ? testShown.text : 'Optional: test your connection before you start.'}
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
    { icon: HardDrive, title: 'Kept in the app', text: 'Your projects are stored inside AI Code Zero on this device, not as files on your computer, and not on AI Code Zero’s servers.' },
    { icon: Trash2, title: 'Clearing browser data deletes them', text: 'Clearing your cache, cookies, or site data, using a private window, or switching browsers or devices will remove your projects.' },
    { icon: Globe, title: 'Published sites stay online', text: 'Anything you publish is hosted online, so clearing your browser won’t take it down.' },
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
        AI Code Zero is not responsible for any lost data, including projects removed from your browser’s storage. Please export backups regularly.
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

function handleOnboardingModalKeys(event, onEscape) {
  if (event.key === 'Escape') {
    event.stopPropagation();
    onEscape();
    return;
  }
  if (event.key !== 'Tab') return;
  const buttons = event.currentTarget.querySelectorAll('button:not(:disabled)');
  const first = buttons[0];
  const last = buttons[buttons.length - 1];
  if (!first || !Array.from(buttons).includes(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

// Browser version only, after the theme: the optional Google Drive backup,
// through Google's own sign-in popup (lib/googleDrive). There is no
// AI Code Zero account.
//
// Continue without Drive: what that costs, with one more chance to connect.
// Portaled like NeedKeyModal.
function SkipDriveModal({ onConnect, onStay, onSkip }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      await onConnect();
    } catch (err) {
      logError('Could not connect Google Drive', err);
      setError(err?.message || 'Could not connect Google Drive.');
      setBusy(false);
    }
  };
  return createPortal(
    <Modal
      zIndex={1200}
      scrimClass="fixed inset-0 bg-scrim backdrop-blur-sm flex items-center justify-center p-4"
      cardClass="onboarding-info-modal onboarding-skip-modal animate-scale-in"
      cardProps={{
        role: 'alertdialog',
        'aria-modal': true,
        'aria-labelledby': 'onboarding-skip-title',
        'aria-describedby': 'onboarding-skip-text',
        onKeyDown: (event) => handleOnboardingModalKeys(event, onStay),
      }}
    >
      <span className="onboarding-info-icon"><CircleAlert size={22} /></span>
      <h2 id="onboarding-skip-title">Continue without Google Drive?</h2>
      <p id="onboarding-skip-text">Without Google Drive:</p>
      <ul className="onboarding-skip-cons">
        <li><Trash2 size={16} aria-hidden="true" /> <span>Your projects are saved only in this browser. Clearing its data, or a browser that clears it for you, deletes them for good.</span></li>
        <li><MonitorSmartphone size={16} aria-hidden="true" /> <span>You can’t open your projects on your other devices or browsers.</span></li>
      </ul>
      <p className="onboarding-skip-later">You can start saving to Google Drive later in Settings.</p>
      {error && <p className="onboarding-key-help is-error" role="alert">{error}</p>}
      <div className="onboarding-skip-actions">
        <button type="button" className="onboarding-skip" onClick={onSkip} disabled={busy}>Continue without</button>
        <button type="button" className="onboarding-google-button" onClick={connect} disabled={busy} autoFocus>
          {busy ? <Loader2 className="animate-spin" size={18} /> : <GoogleMark />} Connect Google Drive
        </button>
      </div>
    </Modal>,
    document.body,
  );
}

function DrivePanel({ onSubmit, onDone, onBack, skipWarning, stepLabel }) {
  const drive = useDriveSyncStatus();
  const [action, setAction] = useState(null);
  const [error, setError] = useState('');
  const busy = action !== null;
  const driveConnected = drive.state !== 'off';
  const driveTitleRef = useRef(null);
  const skipDriveRef = useRef(null);
  const restoreSkipFocus = useRef(false);

  useEffect(() => {
    if (skipWarning) {
      restoreSkipFocus.current = true;
      return;
    }
    const target = (restoreSkipFocus.current && skipDriveRef.current) || driveTitleRef.current;
    target?.focus({ preventScroll: true });
    restoreSkipFocus.current = false;
  }, [skipWarning]);

  // Google's popup: must open straight from the click.
  const handleYes = async () => {
    if (driveConnected) {
      onDone();
      return;
    }
    driveTitleRef.current?.focus({ preventScroll: true });
    setAction('connect');
    setError('');
    try {
      await driveSync.connect({ waitForSync: false });
      onDone();
    } catch (err) {
      logError('Could not connect Google Drive', err);
      setError(err?.message || 'Could not connect Google Drive.');
    } finally {
      setAction(null);
    }
  };

  const handleDisconnect = async () => {
    driveTitleRef.current?.focus({ preventScroll: true });
    setAction('disconnect');
    setError('');
    try {
      await driveSync.disconnect();
    } catch (err) {
      logError('Could not disconnect Google Drive', err);
      setError(err?.message || 'Could not disconnect Google Drive.');
    } finally {
      setAction(null);
    }
  };

  return createPortal(
    <Modal
      zIndex={1190}
      cardClass="onboarding-info-modal onboarding-drive-modal animate-scale-in"
      cardProps={{
        role: 'dialog',
        'aria-modal': !skipWarning,
        'aria-labelledby': 'onboarding-drive-title',
        'aria-describedby': 'onboarding-drive-step onboarding-drive-description',
        inert: skipWarning,
        onKeyDown: (event) => handleOnboardingModalKeys(event, () => { if (!busy) onBack(); }),
      }}
    >
      <header className="onboarding-drive-header">
        <span id="onboarding-drive-step" className="onboarding-eyebrow"><Sparkles size={14} aria-hidden="true" /> {stepLabel}</span>
        <button type="button" className="onboarding-drive-close" aria-label="Back to theme setup" onClick={onBack} disabled={busy}>
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <h2 id="onboarding-drive-title" ref={driveTitleRef} tabIndex={-1}>
        {driveConnected ? 'Google Drive is connected' : 'Back up projects to Google Drive'}
      </h2>
      <p id="onboarding-drive-description">
        Save projects in a private “AI Code Zero” folder in your Google Drive. AI Code Zero can access only the files it creates.
      </p>
      {driveConnected && (
        <p className="onboarding-account-note is-success" role="status">
          <Check size={16} aria-hidden="true" />
          <span>Your projects now save to Google Drive.</span>
        </p>
      )}
      {!driveConnected && <p className="onboarding-drive-later">If you skip, projects stay in this browser. You can connect Google Drive later in Settings.</p>}
      {error && <p className="onboarding-key-help is-error" role="alert">{error}</p>}
      <footer className="onboarding-drive-choice">
        <button type="button" className="onboarding-drive-option is-primary" onClick={handleYes} disabled={busy}>
          {action === 'connect' ? <Loader2 className="animate-spin" size={18} aria-hidden="true" /> : driveConnected ? <Check size={18} aria-hidden="true" /> : <GoogleMark />}
          {' '}{action === 'connect' ? 'Connecting Drive…' : driveConnected ? 'Continue' : 'Connect Google Drive'}
        </button>
        {driveConnected || action === 'disconnect' ? (
          <button type="button" className="onboarding-drive-option" onClick={handleDisconnect} disabled={busy}>
            {action === 'disconnect' ? <Loader2 className="animate-spin" size={18} aria-hidden="true" /> : <Unplug size={18} aria-hidden="true" />}
            {' '}{action === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
          </button>
        ) : (
          <button type="button" className="onboarding-drive-option" ref={skipDriveRef} onClick={onSubmit} disabled={busy}>
            Not now
          </button>
        )}
      </footer>
    </Modal>,
    document.body,
  );
}

// First slide: the front door. Unlike the setup slides that follow (copy
// panel beside a form), it is one centred composition over the curved horizon
// and Galaxy sky: a kinetic headline driven by a self-typing prompt line, and
// a trust strip. The logo sits in the top bar, as on every other slide.
const WELCOME_PILLARS = [
  { id: 'app', noun: 'interactive apps.', label: 'Apps', accent: '#34d399', prompt: 'Build an AI that can help me with my privacy lawsuit.' },
  { id: 'website', noun: 'custom websites.', label: 'Websites', accent: '#ec6452', prompt: 'Connect to Wireshark and record its output in plain English.' },
  { id: 'game', noun: 'browser games.', label: 'Games', accent: '#a78bfa', prompt: 'Create a 3D first-person shooter with dynamic lighting' },
  { id: 'agent', noun: 'cloud workflows.', label: 'Live Agent', accent: '#38bdf8', prompt: 'Monitor the web for new posts about my business.' },
];

const WELCOME_PILLAR_NOUNS = WELCOME_PILLARS.map((item) => item.noun);

const PROMPT_TYPE_MS = 40;
const PROMPT_SEND_MS = 320;
const PROMPT_HOLD_MS = 2600;
const PROMPT_HOLD_REDUCED_MS = 4200;

const prefersReducedMotion = () => typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function WelcomeHero({ formRef, titleRef, onSubmit, activePillar, onSelectPillar }) {
  const rotateRef = useRef(null);
  const [paused, setPaused] = useState(false);
  const [reducedMotion] = useState(prefersReducedMotion);
  // The example prompt types itself into the line, "sends" (the return mark
  // lights), and only then does the headline (and the horizon's colour, via
  // onSelectPillar) change to what it built. `mode` is the line's pillar and
  // runs one step ahead of `activePillar`, the headline's. The underline fills
  // as the prompt types, so the line doubles as the timer.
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
      className="welcome-hero"
      data-pillar={shown.id}
      style={{ '--pillar-accent': shown.accent }}
      noValidate
      onSubmit={(event) => { event.preventDefault(); onSubmit(); }}
    >
      <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1} className="welcome-headline">
        <span className="welcome-headline-lead">Natural Language into</span>{' '}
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
        style={{ '--prompt-accent': pillar.accent, '--prompt-progress': typed / pillar.prompt.length }}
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
        <span className="welcome-foot-dot" aria-hidden="true" />
        <a className="welcome-more-link" href="https://aicodezero.com" target="_blank" rel="noopener noreferrer">
          aicodezero.com <ArrowUpRight size={13} aria-hidden="true" />
        </a>
      </div>
    </form>
  );
}

// Second slide (or sole slide when `termsOnly`): the Terms of Service and
// Privacy Policy, agreed to with the "I agree" button before continuing.
function TermsPanel({ formRef, onSubmit }) {
  const documents = [
    { icon: FileText, title: 'Terms of Service', href: TERMS_URL, text: 'The rules for using AI Code Zero and the projects you build with it.' },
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

// The theme slide: two cards, each a tiny picture of the app in that theme.
// Picking one switches the whole app (and this setup) at once.
const THEME_CHOICES = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
];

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
            className={`onboarding-theme-choice ${theme === id ? 'is-selected' : ''}`}
            onClick={() => onPick(id)}
            onKeyDown={(event) => pickByKey(event, index)}
          >
            <span className={`onboarding-theme-preview is-${id}`} aria-hidden="true">
              <i className="bar" />
              <i className="side" />
              <i className="main"><b /><b /><b /></i>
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
function ProfileForm({ formRef, onSubmit, name, setName, errors, avatar, setAvatar, folder, onChooseFolder, folderStatus }) {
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
      <SetupField title="Your name" error={errors.name}>
        <span className="onboarding-key-input">
          <UserRound size={19} />
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="What should we call you?"
            aria-label="Your name"
            aria-invalid={Boolean(errors.name)}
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
// Accounts comes before the profile (web), which it can replace; storage after it.
const STEP_RANK = { welcome: 0, terms: 1, theme: 2, drive: 2.5, profile: 3, storage: 4, ai: 5 };

export default function DesktopOnboarding({ providerInfo, onComplete: finishSetup, onExit: exitSetup, termsOnly = false, onAgree, resolvedTheme, onToggleTheme, onSetTheme }) {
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
    const nextStage = next === 'drive' ? 'theme' : next;
    if (old && nextStage !== stageStep && !reduced) {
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
  const [profileAttempted, setProfileAttempted] = useState(false);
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
  const continueRef = useRef(null);
  const restoreContinueFocus = useRef(false);

  useEffect(() => {
    const target = restoreContinueFocus.current ? continueRef.current : titleRef.current;
    target?.focus({ preventScroll: true });
    restoreContinueFocus.current = false;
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

  const needsName = !cleanName(name);
  const profileErrors = profileAttempted && needsName ? { name: 'Type your name, or a nickname.' } : {};
  // Saved as each slide is left.
  const keepProfile = () => {
    try {
      saveProfile({ name, avatar });
    } catch (err) {
      // Only the chat name and avatar are lost; setup itself can go on.
      logWarn('Could not save the name and avatar', err);
    }
  };
  const continueAfterProfile = () => {
    if (needsName) {
      setProfileAttempted(true);
      formRef.current?.querySelector('[data-field="name"]')?.focus();
      return;
    }
    keepProfile();
    setStep(hasStorage ? 'storage' : 'ai');
  };
  // After the theme (web only): the optional Google Drive backup, which also
  // explains browser storage. Where Drive isn't set up, the profile and then
  // the browser storage slide on their own. Then the AI form.
  const showDrive = driveSync.available();
  const driveStatus = useDriveSyncStatus();
  const [skipWarning, setSkipWarning] = useState(false);
  // Continue on the Drive step: straight on when it's connected, otherwise a
  // warning about what's missing first.
  const missingDrive = showDrive && driveStatus.state === 'off';
  const afterDrive = () => setStep('ai');
  const continueFromDrive = () => {
    if (missingDrive) setSkipWarning(true);
    else afterDrive();
  };
  const hasDrive = !isDesktop && showDrive;
  const hasStorage = !isDesktop && !hasDrive;

  const needsProvider = !provider;
  const needsKey = !apiKey.trim();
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
  const [welcomePillar, setWelcomePillar] = useState(0);
  const welcomeTheme = WELCOME_PILLARS[welcomePillar] || WELCOME_PILLARS[0];
  const isTerms = step === 'terms';
  const isTheme = step === 'theme';
  const isProfile = step === 'profile';
  const pickTheme = (id) => {
    if (id === resolvedTheme) return;
    if (onSetTheme) onSetTheme(id);
    else onToggleTheme?.();
  };
  const isStorage = step === 'storage';
  const isDriveModal = step === 'drive';
  const stageStep = isDriveModal ? 'theme' : step;
  const showsTheme = stageStep === 'theme';
  const isLast = step === 'ai';
  // The slides in order; storage and accounts only appear where they apply.
  const steps = termsOnly
    ? ['terms']
    : hasDrive
      ? ['welcome', 'terms', 'theme', 'drive', 'ai']
      : ['welcome', 'terms', 'theme', 'profile', ...(hasStorage ? ['storage'] : []), 'ai'];
  if (!steps.includes(step)) setCurrentStep('welcome');
  const stepIndex = steps.indexOf(step);
  const back = stepIndex > 0 ? steps[stepIndex - 1] : null;
  const stepCount = steps.length;
  const stepNumber = stepIndex + 1;
  const visibleStepNumber = isDriveModal ? stepNumber - 1 : stepNumber;
  const goBack = () => {
    restoreContinueFocus.current = isDriveModal;
    setStatus(null);
    setStep(back);
  };
  const agree = () => {
    onAgree?.();
    if (termsOnly) onComplete();
    else setStep('theme');
  };
  const next = isWelcome
    ? () => setStep('terms')
    : isTerms
      ? agree
      : isTheme
        ? () => setStep(hasDrive ? 'drive' : 'profile')
        : isProfile
        ? continueAfterProfile
        : isDriveModal
          ? continueFromDrive
          : () => setStep('ai');

  return (
    <div className="desktop-onboarding" role={isDriveModal ? undefined : 'dialog'} aria-modal={isDriveModal ? undefined : true} aria-labelledby={isDriveModal ? undefined : 'desktop-onboarding-title'}>
      <div className="onboarding-backdrop" aria-hidden="true"><i /><i /><i /></div>
      <main
        className={`desktop-onboarding-card is-setup${isWelcome || (termsOnly && isTerms) ? ' is-welcome' : ''}${isWelcome ? ' is-intro' : ''}`}
        style={isWelcome ? { '--intro-dawn': welcomeTheme.accent } : undefined}
        inert={isDriveModal}
      >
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
            <img src="/aicodezero-logo-dark.svg" alt="AI Code Zero" width={1756} height={271} className="onboarding-wordmark-dark" />
            <img src="/aicodezero-logo-light.svg" alt="AI Code Zero" width={1756} height={271} className="onboarding-wordmark-light" />
          </div>
          <div className="onboarding-topbar-actions">
            {onExit ? (
              <button type="button" className="onboarding-exit" onClick={onExit} disabled={status?.kind === 'busy'}>
                Exit setup <X size={15} />
              </button>
            ) : !termsOnly && (
              <span><Laptop size={20} /> {isDesktop ? 'Desktop setup' : 'Setup'}</span>
            )}
          </div>
          {/* Phones only (CSS): one segment per step, filled up to this one.
              The step eyebrow already says "Step n of m" to screen readers. */}
          {!isWelcome && !termsOnly && (
            <ol className="onboarding-progress" aria-hidden="true">
              {steps.map((id, index) => (
                <li key={id} className={index < visibleStepNumber ? 'is-done' : undefined} />
              ))}
            </ol>
          )}
        </header>

        <div className="onboarding-viewport">
        <div className={`onboarding-stage${isWelcome ? ' is-intro' : ''}`} key={stageStep} ref={stageRef} data-dir={slide.dir}>
          {isWelcome ? (
            <WelcomeHero
              formRef={formRef}
              titleRef={titleRef}
              onSubmit={() => setStep('terms')}
              activePillar={welcomePillar}
              onSelectPillar={setWelcomePillar}
            />
          ) : (<>
          <section className="onboarding-copy has-panel">
            <span className="onboarding-eyebrow"><Sparkles size={14} /> {termsOnly ? 'Updated terms' : `Step ${visibleStepNumber} of ${stepCount}`}</span>
            {isTerms ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                {termsOnly
                  ? <>We’ve updated <span className="onboarding-title-accent">our terms.</span></>
                  : <>First, read <span className="onboarding-title-accent">the legal docs.</span></>}
              </h1>
            ) : showsTheme ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Light or dark? <span className="onboarding-title-accent">Your call.</span>
              </h1>
            ) : isProfile ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Now, what should <span className="onboarding-title-accent">we call you?</span>
              </h1>
            ) : isStorage ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Your projects live <span className="onboarding-title-accent">in the app.</span>
              </h1>
            ) : (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Choose the AI that <span className="onboarding-title-accent">builds with you.</span>
              </h1>
            )}
            {isTerms ? (
              <p>{termsOnly
                ? 'Please review the latest Terms of Service and Privacy Policy before you continue using AI Code Zero.'
                : 'Please review how AI Code Zero works and how your data is handled before you continue.'}</p>
            ) : showsTheme ? (
              <p>Pick the look you like. You can switch any time with the sun and moon button.</p>
            ) : isProfile ? (
              <p>{isDesktop
                ? 'Type your name or a nickname and pick an avatar. Both appear next to your messages in the chat. Then choose where your projects are saved. You can change these later by replaying onboarding in Settings.'
                : 'Type your name or a nickname and pick an avatar. Both appear next to your messages in the chat.'}</p>
            ) : isStorage ? (
              <p>Before you start, here is how saving works in the web version of AI Code Zero.</p>
            ) : (
              <p>Connect through Anthropic, OpenAI, Gemini, xAI, DeepSeek, or OpenRouter. You can change this later in Settings.</p>
            )}
            {isLast && (
              <ul className="onboarding-provider-row" aria-label="Supported AI providers">
                {USER_PROVIDER_OPTIONS.map(({ id, label }) => (
                  <li key={id} title={label}>
                    <ProviderGlyph id={id} />
                    <span className="sr-only">{label}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="onboarding-visual-wrap">
            {isTerms ? (
              <TermsPanel formRef={formRef} onSubmit={agree} />
            ) : showsTheme ? (
              <ThemeForm formRef={formRef} onSubmit={next} theme={resolvedTheme} onPick={pickTheme} />
            ) : isProfile ? (
              <ProfileForm
                formRef={formRef}
                onSubmit={continueAfterProfile}
                {...{ name, setName, avatar, setAvatar, folder, folderStatus }}
                errors={profileErrors}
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

        {isDriveModal && (
          <DrivePanel
            onSubmit={continueFromDrive}
            onDone={afterDrive}
            onBack={goBack}
            skipWarning={skipWarning}
            stepLabel={`Step ${stepNumber} of ${stepCount}`}
          />
        )}

        {isDriveModal && skipWarning && (
          <SkipDriveModal
            onConnect={async () => {
              await driveSync.connect({ waitForSync: false });
              setSkipWarning(false);
              afterDrive();
            }}
            onStay={() => setSkipWarning(false)}
            onSkip={() => { setSkipWarning(false); afterDrive(); }}
          />
        )}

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
            {!isLast ? (
              <button type="button" className="onboarding-next" ref={continueRef} onClick={next}>
                {isWelcome ? 'Get started' : isTerms ? 'I agree' : isStorage ? 'I understand' : 'Continue'} <ArrowRight size={18} />
              </button>
            ) : (
              <button
                type="button"
                className="onboarding-next"
                onClick={save}
                disabled={busy}
              >
                {status?.kind === 'busy' ? <Loader2 className="animate-spin" size={18} /> : status?.kind === 'ok' && <Check size={18} />}
                {busy ? status.text : <>Start building <ArrowRight size={18} /></>}
              </button>
            )}
          </div>
        </footer>
      </main>
    </div>
  );
}
