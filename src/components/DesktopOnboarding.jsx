import { useEffect, useId, useRef, useState } from 'react';
import '../styles/app/desktop-onboarding.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert, CircleCheck, CloudUpload, Cpu, Download, Eye, EyeOff,
  FileText, FolderOpen, Globe, HardDrive, Info, KeyRound, Laptop, Loader2, MonitorSmartphone, Moon, Plug, ShieldCheck, Sparkles, Star, Sun, Trash2, UserRound, X,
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
import { useStoreAuth } from '../lib/store/authContext';
import useDriveSyncStatus from '../hooks/useDriveSyncStatus';
import { safeStorage } from '../lib/config';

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

// Signing in with a provider like Google through Clerk leaves the page and
// comes back, which starts onboarding over. The accounts slide notes itself
// here first so setup resumes on it (name, avatar and terms are already saved).
const RESUME_STEP_KEY = 'aicodezero-onboarding-resume';
const readResumeStep = () => (safeStorage('session')?.getItem(RESUME_STEP_KEY) === 'accounts' ? 'accounts' : null);
const clearResumeStep = () => safeStorage('session')?.removeItem(RESUME_STEP_KEY);

// Google's "G", for the Sign in with Google button.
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

// Browser version only, after the profile: two optional sign-ins, kept to
// icons and a few words. Google Drive keeps a copy of the projects
// (lib/googleDrive), and its ✗/✓ table shows what staying in this browser
// alone costs (this slide replaces the storage slide). An AI Code Zero
// account (Clerk) unlocks Live Agent and App Store reviews.
function AccountsPanel({ formRef, onSubmit, showDrive, auth }) {
  const drive = useDriveSyncStatus();
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveError, setDriveError] = useState('');
  const driveConnected = drive.state !== 'off';

  const connectDrive = async () => {
    setDriveBusy(true);
    setDriveError('');
    try {
      await driveSync.connect();
    } catch (err) {
      logError('Could not connect Google Drive during setup', err);
      setDriveError(err?.message || 'Could not connect Google Drive.');
    } finally {
      setDriveBusy(false);
    }
  };

  const signIn = () => {
    safeStorage('session')?.setItem(RESUME_STEP_KEY, 'accounts');
    auth.openSignIn();
  };

  const no = <X size={16} className="is-no" aria-label="No" />;
  const yes = <Check size={16} className="is-yes" aria-label="Yes" />;

  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-accounts" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      {showDrive ? (
        <section className={`onboarding-account-card${driveConnected ? ' is-done' : ''}`} aria-labelledby="onboarding-drive-title">
          <header>
            <span className="onboarding-free-icon"><CloudUpload size={18} /></span>
            <span className="onboarding-account-heading">
              <strong id="onboarding-drive-title">Back up to Google Drive</strong>
              <small>{driveConnected ? driveSync.email || 'Connected' : 'Recommended'}</small>
            </span>
            {driveConnected ? (
              <span className="onboarding-account-badge"><Check size={15} /> Connected</span>
            ) : (
              <button type="button" className="onboarding-account-button" onClick={connectDrive} disabled={driveBusy}>
                {driveBusy ? <Loader2 className="animate-spin" size={16} /> : <GoogleMark />} Sign in with Google
              </button>
            )}
          </header>
          <table className="onboarding-compare">
            <thead>
              <tr><th scope="col"><span className="sr-only">Feature</span></th><th scope="col">This browser</th><th scope="col">Google Drive</th></tr>
            </thead>
            <tbody>
              <tr><th scope="row"><Trash2 size={15} aria-hidden="true" /> Safe if browser data is cleared</th><td>{no}</td><td>{yes}</td></tr>
              <tr><th scope="row"><MonitorSmartphone size={15} aria-hidden="true" /> Open on your other devices</th><td>{no}</td><td>{yes}</td></tr>
            </tbody>
          </table>
          {driveError && <p className="onboarding-key-help is-error" role="alert">{driveError}</p>}
        </section>
      ) : (
        <p className="onboarding-account-note" role="note">
          <Trash2 size={16} aria-hidden="true" /> Projects stay in this browser. Clearing its data deletes them, so export backups in Settings → Data.
        </p>
      )}

      {auth.enabled && (
        <section className={`onboarding-account-card${auth.isSignedIn ? ' is-done' : ''}`} aria-labelledby="onboarding-account-title">
          <header>
            <span className="onboarding-free-icon"><UserRound size={18} /></span>
            <span className="onboarding-account-heading">
              <strong id="onboarding-account-title">AI Code Zero account</strong>
              <small>{auth.isSignedIn ? auth.userEmail || auth.userName || 'Signed in' : 'Google or email'}</small>
            </span>
            {auth.isSignedIn ? (
              <span className="onboarding-account-badge"><Check size={15} /> Signed in</span>
            ) : (
              <button type="button" className="onboarding-account-button" onClick={signIn} disabled={!auth.isLoaded}>Sign in</button>
            )}
          </header>
          <ul className="onboarding-account-perks" aria-label="An account unlocks">
            <li><Cpu size={15} aria-hidden="true" /> Live Agent</li>
            <li><Star size={15} aria-hidden="true" /> App Store reviews</li>
          </ul>
        </section>
      )}
    </form>
  );
}

// First slide: welcomes the user, explains what AI Code Zero is, and encourages
// them to get started.
function WelcomePanel({ formRef, onSubmit }) {
  const highlights = [
    {
      icon: Sparkles,
      title: 'Apps, websites & games from a prompt',
      text: 'Describe what you want in plain English and AI Code Zero builds it for you—no coding required.',
    },
    {
      icon: MonitorSmartphone,
      title: 'Instant live preview & visual editing',
      text: 'Watch your creation run side by side, click elements to edit them directly, or inspect and tweak the code.',
    },
    {
      icon: Globe,
      title: 'Yours to keep, export, or publish',
      text: 'Download your project as standalone HTML or a React + Vite codebase, or publish online in one click.',
    },
  ];
  return (
    <form ref={formRef} className="desktop-onboarding-setup" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <ul className="onboarding-free-list">
        {highlights.map(({ icon: Icon, title, text }) => (
          <li key={title}>
            <span className="onboarding-free-icon"><Icon size={18} /></span>
            <span><strong>{title}</strong><span>{text}</span></span>
          </li>
        ))}
      </ul>
      <p className="onboarding-key-help">
        Want to learn more about the project?
        <a href="https://aicodezero.com" target="_blank" rel="noopener noreferrer">
          Visit aicodezero.com <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </p>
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
const STEP_RANK = { welcome: 0, terms: 1, theme: 2, profile: 3, storage: 4, accounts: 4, ai: 5 };

export default function DesktopOnboarding({ providerInfo, onComplete: finishSetup, onExit: exitSetup, termsOnly = false, onAgree, resolvedTheme, onToggleTheme, onSetTheme }) {
  const [step, setCurrentStep] = useState(() => (termsOnly ? 'terms' : readResumeStep() || 'welcome'));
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
      ghost.addEventListener('animationend', () => ghost.remove(), { once: true });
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

  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); }, [step]);
  // The resume note is used once: dropped on opening (it was read above) and
  // when setup closes, so a sign-in that never left the page doesn't make a
  // later replay of setup open on the accounts slide.
  useEffect(() => {
    clearResumeStep();
    return clearResumeStep;
  }, []);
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
    setStep(hasAccounts ? 'accounts' : hasStorage ? 'storage' : 'ai');
  };
  // After the profile (web only): the optional Google Drive and AI Code Zero
  // sign-ins, which also explain browser storage; or, where neither is set
  // up, the browser storage slide on its own. Then the AI form.
  const auth = useStoreAuth();
  const showDrive = driveSync.available();
  const hasAccounts = !isDesktop && (showDrive || auth.enabled);
  const hasStorage = !isDesktop && !hasAccounts;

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
  const isTerms = step === 'terms';
  const isTheme = step === 'theme';
  const isProfile = step === 'profile';
  const pickTheme = (id) => {
    if (id === resolvedTheme) return;
    if (onSetTheme) onSetTheme(id);
    else onToggleTheme?.();
  };
  const isStorage = step === 'storage';
  const isAccounts = step === 'accounts';
  const isLast = step === 'ai';
  // The slides in order; storage and accounts only appear where they apply.
  const steps = termsOnly
    ? ['terms']
    : ['welcome', 'terms', 'theme', 'profile', ...(hasAccounts ? ['accounts'] : hasStorage ? ['storage'] : []), 'ai'];
  if (!steps.includes(step)) setCurrentStep('welcome');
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
  const next = isWelcome
    ? () => setStep('terms')
    : isTerms
      ? agree
      : isTheme
        ? () => setStep('profile')
        : isProfile
        ? continueAfterProfile
        : () => setStep('ai');

  return (
    <div className="desktop-onboarding" role="dialog" aria-modal="true" aria-labelledby="desktop-onboarding-title">
      <div className="onboarding-backdrop" aria-hidden="true"><i /><i /><i /></div>
      <main className={`desktop-onboarding-card is-setup${isWelcome || (termsOnly && isTerms) ? ' is-welcome' : ''}`}>
        <header className="onboarding-topbar">
          <div className="onboarding-brand">
            <img src="/aicodezero-logo-dark.svg" alt="AI Code Zero" width={1756} height={271} className="onboarding-wordmark-dark" />
            <img src="/aicodezero-logo-light.svg" alt="AI Code Zero" width={1756} height={271} className="onboarding-wordmark-light" />
          </div>
          <div className="onboarding-topbar-actions">
            {onToggleTheme && (
              <button
                type="button"
                className="onboarding-theme-toggle"
                onClick={onToggleTheme}
                aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                title={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              >
                {resolvedTheme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
              </button>
            )}
            {onExit ? (
              <button type="button" className="onboarding-exit" onClick={onExit} disabled={status?.kind === 'busy'}>
                Exit setup <X size={15} />
              </button>
            ) : !termsOnly && (
              <span><Laptop size={20} /> {isDesktop ? 'Desktop setup' : 'Setup'}</span>
            )}
          </div>
        </header>

        <div className="onboarding-viewport">
        <div className="onboarding-stage" key={step} ref={stageRef} data-dir={slide.dir}>
          <section className="onboarding-copy has-panel">
            <span className="onboarding-eyebrow"><Sparkles size={14} /> {termsOnly ? 'Updated terms' : isWelcome ? 'Welcome to AI Code Zero' : `Step ${stepNumber} of ${stepCount}`}</span>
            {isWelcome ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Turn your ideas into <span className="onboarding-title-accent">working apps.</span>
              </h1>
            ) : isTerms ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                {termsOnly
                  ? <>We’ve updated <span className="onboarding-title-accent">our terms.</span></>
                  : <>First, read <span className="onboarding-title-accent">the legal docs.</span></>}
              </h1>
            ) : isTheme ? (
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
            ) : isAccounts ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Keep your work <span className="onboarding-title-accent">safe.</span>
              </h1>
            ) : (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Choose the AI that <span className="onboarding-title-accent">builds with you.</span>
              </h1>
            )}
            {isWelcome ? (
              <p>AI Code Zero turns plain-English prompts into working apps, websites, and browser games with a live preview. Let’s get you set up in under a minute.</p>
            ) : isTerms ? (
              <p>{termsOnly
                ? 'Please review the latest Terms of Service and Privacy Policy before you continue using AI Code Zero.'
                : 'Please review how AI Code Zero works and how your data is handled before you continue.'}</p>
            ) : isTheme ? (
              <p>Pick the look you like. You can switch any time with the sun and moon button.</p>
            ) : isProfile ? (
              <p>{isDesktop
                ? 'Type your name or a nickname and pick an avatar. Both appear next to your messages in the chat. Then choose where your projects are saved. You can change these later by replaying onboarding in Settings.'
                : 'Type your name or a nickname and pick an avatar. Both appear next to your messages in the chat.'}</p>
            ) : isStorage ? (
              <p>Before you start, here is how saving works in the web version of AI Code Zero.</p>
            ) : isAccounts ? (
              <p>{showDrive ? 'Back up your projects and sign in. Both optional.' : 'Sign in to unlock more. Optional.'}</p>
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
            {isWelcome ? (
              <WelcomePanel formRef={formRef} onSubmit={() => setStep('terms')} />
            ) : isTerms ? (
              <TermsPanel formRef={formRef} onSubmit={agree} />
            ) : isTheme ? (
              <ThemeForm formRef={formRef} onSubmit={() => setStep('profile')} theme={resolvedTheme} onPick={pickTheme} />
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
            ) : isAccounts ? (
              <AccountsPanel formRef={formRef} onSubmit={() => setStep('ai')} showDrive={showDrive} auth={auth} />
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
            {!isLast ? (
              <button type="button" className="onboarding-next" onClick={next}>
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
