import { useEffect, useId, useRef, useState } from 'react';
import '../styles/app/desktop-onboarding.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CornerDownLeft, CircleAlert, CircleCheck, Cpu, Download, Eye, EyeOff,
  FileText, FolderOpen, Github, Globe, HardDrive, Info, KeyRound, Laptop, Loader2, Mail, MonitorSmartphone, Moon, Plug, ShieldCheck, Sparkles, Star, Sun, Trash2, UserRound, X,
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

// Signing in with a provider like Google through Clerk leaves the page and
// comes back, which starts onboarding over. The accounts slide notes itself
// here first so setup resumes on it (terms and theme are already saved).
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

// Vercel's triangle mark, for the Continue with Vercel button.
function VercelMark() {
  return (
    <svg width="15" height="15" viewBox="0 0 76 65" fill="currentColor" aria-hidden="true">
      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
    </svg>
  );
}

// Browser version only, after the profile. Where both Google Drive backup
// (lib/googleDrive) and AI Code Zero accounts (Clerk) are set up, one
// "Continue with Google" does both: Clerk's Google sign-in asks for drive.file
// too (the scope is set on the Clerk Google connection), so Google shows one
// screen, and Drive sync takes its token from the account
// (/api/drive/token). The two rows say plainly what that one sign-in does,
// and each turns green once it's done.
// Where only one of the two is set up, its own card shows.
const DRIVE_AFTER_SIGN_IN_KEY = 'aicodezero-onboarding-drive';
// Set when Clerk couldn't ask Google for Drive on the account.
const ACCOUNT_DRIVE_REFUSED_KEY = 'aicodezero-onboarding-drive-refused';

// Leaves for Google and comes back to the accounts slide, which then asks for
// Drive and turns on the backup by itself.
function startGoogleSignIn(auth, showDrive) {
  const session = safeStorage('session');
  session?.setItem(RESUME_STEP_KEY, 'accounts');
  if (showDrive) session?.setItem(DRIVE_AFTER_SIGN_IN_KEY, '1');
  return auth.signInWithGoogle();
}

// The other ways to create the account: GitHub or Vercel, for people who'd rather
// not use Google. Neither gives Drive access, so backup stays a separate step.
function startGitHubSignIn(auth) {
  safeStorage('session')?.setItem(RESUME_STEP_KEY, 'accounts');
  return auth.signInWithGitHub();
}

function startVercelSignIn(auth) {
  safeStorage('session')?.setItem(RESUME_STEP_KEY, 'accounts');
  return auth.signInWithVercel();
}

// Opens Clerk's auth modal for email sign-in or sign-up. Sets the resume
// key in case the user switches to an OAuth redirect inside the modal.
function startEmailSignIn(auth) {
  safeStorage('session')?.setItem(RESUME_STEP_KEY, 'accounts');
  return auth.openSignIn();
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

// Continue on the accounts slide with the backup or the account still
// missing: what that costs, with one more chance to sign in. Portaled like
// NeedKeyModal.
function SkipAccountsModal({ missingDrive, missingAccount, canSignIn, onSignIn, onSignInGitHub, onSignInVercel, onSignInEmail, onStay, onSkip }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const cons = [
    ...(missingDrive ? [
      { icon: Trash2, text: 'Your projects are saved only in this browser. Clearing its data, or a browser that clears it for you, deletes them for good.' },
      { icon: MonitorSmartphone, text: 'You can’t open your projects on your other devices or browsers.' },
    ] : []),
    ...(missingAccount ? [
      { icon: Cpu, text: 'No Live Agent, the assistant with its own Linux computer.' },
      { icon: Star, text: 'You can’t rate or review apps in the App Store.' },
    ] : []),
  ];
  const signIn = async (what, start, failure) => {
    setBusy(what);
    setError('');
    try {
      await start();
    } catch (err) {
      logError(failure, err);
      setError(err?.message || failure);
      setBusy('');
    }
  };
  // GitHub, Vercel, and email only make up for a missing account, not a missing backup.
  const offerGitHub = canSignIn && !missingDrive && onSignInGitHub;
  const offerVercel = canSignIn && !missingDrive && onSignInVercel;
  const offerEmail = canSignIn && !missingDrive && onSignInEmail;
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
      <h2 id="onboarding-skip-title">{missingDrive ? 'Continue without Google Drive?' : 'Continue without an account?'}</h2>
      <p id="onboarding-skip-text">{(offerGitHub || offerVercel || offerEmail) ? 'Without signing in:' : 'Without signing in with Google:'}</p>
      <ul className="onboarding-skip-cons">
        {cons.map(({ icon: Icon, text }) => (
          <li key={text}><Icon size={16} aria-hidden="true" /> <span>{text}</span></li>
        ))}
      </ul>
      <p className="onboarding-skip-later">You can sign in or start saving to Google Drive later in Settings.</p>
      {error && <p className="onboarding-key-help is-error" role="alert">{error}</p>}
      <div className="onboarding-skip-actions">
        <button type="button" className="onboarding-skip" onClick={onSkip} disabled={Boolean(busy)}>Continue without</button>
        {offerGitHub && (
          <button type="button" className="onboarding-github-button" onClick={() => signIn('github', onSignInGitHub, 'Could not open GitHub sign-in.')} disabled={Boolean(busy)}>
            {busy === 'github' ? <Loader2 className="animate-spin" size={18} /> : <Github size={18} aria-hidden="true" />} GitHub
          </button>
        )}
        {offerVercel && (
          <button type="button" className="onboarding-vercel-button" onClick={() => signIn('vercel', onSignInVercel, 'Could not open Vercel sign-in.')} disabled={Boolean(busy)}>
            {busy === 'vercel' ? <Loader2 className="animate-spin" size={18} /> : <VercelMark />} Vercel
          </button>
        )}
        {offerEmail && (
          <button type="button" className="onboarding-email-button" onClick={() => signIn('email', onSignInEmail, 'Could not open email sign-in.')} disabled={Boolean(busy)}>
            <Mail size={18} aria-hidden="true" /> Email
          </button>
        )}
        {canSignIn ? (
          <button type="button" className="onboarding-google-button" onClick={() => signIn('google', onSignIn, 'Could not open Google sign-in.')} disabled={Boolean(busy)} autoFocus>
            {busy === 'google' ? <Loader2 className="animate-spin" size={18} /> : <GoogleMark />} Sign in with Google
          </button>
        ) : (
          <button type="button" className="onboarding-next" onClick={onStay} autoFocus>Go back</button>
        )}
      </div>
    </Modal>,
    document.body,
  );
}

function AccountsPanel({ formRef, onSubmit, onDone, showDrive, auth, onBack, skipWarning, stepLabel }) {
  const drive = useDriveSyncStatus();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const driveConnected = drive.state !== 'off';
  const driveTitleRef = useRef(null);
  const skipDriveRef = useRef(null);
  const restoreSkipFocus = useRef(false);

  useEffect(() => {
    if (!showDrive) return;
    if (skipWarning) {
      restoreSkipFocus.current = true;
      return;
    }
    const target = (restoreSkipFocus.current && skipDriveRef.current) || driveTitleRef.current;
    target?.focus({ preventScroll: true });
    restoreSkipFocus.current = false;
  }, [showDrive, skipWarning]);

  const run = async (what, task, failure) => {
    setBusy(what);
    setError('');
    try {
      await task();
    } catch (err) {
      logError(failure, err);
      setError(err?.message || failure);
    } finally {
      setBusy('');
    }
  };

  // Google's popup, for Drive on its own (no account, or an email account).
  const connectDrive = () => run('drive', async () => {
    await driveSync.connect();
    onDone();
  }, 'Could not connect Google Drive.');

  // Both at once: leaves for Google and comes back to this slide, which then
  // turns on the backup with no second sign-in.
  const continueWithGoogle = () => run('google', () => startGoogleSignIn(auth, showDrive), 'Could not open Google sign-in.');
  // The account alone (email, GitHub, Vercel, etc.) via Clerk's auth modal.
  const continueWithOtherWays = () => run('clerk', () => startEmailSignIn(auth), 'Could not open sign-in.');

  // Signed in with Google but Drive not allowed yet: when the user clicks,
  // ask Google for Drive on that same account. 'asked' marks the trip so a
  // refusal doesn't loop.
  // Clerk can refuse to ask at all (its shared development credentials
  // can't add scopes): that isn't the user's problem, so no error is shown,
  // and the button falls back to Google's own popup for Drive.
  const [accountDriveRefused, setAccountDriveRefused] = useState(() => safeStorage('session')?.getItem(ACCOUNT_DRIVE_REFUSED_KEY) === '1');
  const allowDrive = async () => {
    setBusy('drive');
    setError('');
    const session = safeStorage('session');
    try {
      session?.setItem(RESUME_STEP_KEY, 'accounts');
      session?.setItem(DRIVE_AFTER_SIGN_IN_KEY, 'asked');
      await auth.allowGoogleDrive();
    } catch (err) {
      logWarn('Clerk could not ask Google for Drive access; using the Google popup instead', err);
      session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
      session?.setItem(ACCOUNT_DRIVE_REFUSED_KEY, '1');
      setAccountDriveRefused(true);
      setBusy('');
    }
  };

  const turnOnBackup = () => run('drive', async () => {
    await driveSync.connectWithAccount();
    onDone();
  }, 'Could not start saving to Google Drive.');

  // Guards against duplicate runs (e.g. React StrictMode or intermediate
  // re-renders while an async Drive step is in flight).
  const autoStepRef = useRef(null);

  // Back from "Continue with Google": the Clerk Google connection asks for
  // drive.file in that same sign-in, so turn backup on right away. Without it,
  // don't send the user back to Google on their own: the button offers Drive.
  const pending = showDrive && auth.isSignedIn && auth.userLoaded ? safeStorage('session')?.getItem(DRIVE_AFTER_SIGN_IN_KEY) : null;
  useEffect(() => {
    if (!pending) return undefined;
    const session = safeStorage('session');
    if (driveConnected) {
      session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
      autoStepRef.current = null;
      onDone();
      return undefined;
    }
    if (auth.googleDrive) {
      if (autoStepRef.current === 'connect') return undefined;
      autoStepRef.current = 'connect';
      // Clear the handoff flag only once connectWithAccount finishes, so an
      // intermediate re-render (or StrictMode double-effect) cannot cancel it
      // and leave the user on this slide being asked to sign in again.
      run('drive', async () => {
        try {
          await driveSync.connectWithAccount();
          session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
          onDone();
        } catch (err) {
          session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
          throw err;
        } finally {
          autoStepRef.current = null;
        }
      }, 'Could not start saving to Google Drive.');
      return undefined;
    }
    // Back from Google (the sign-in itself, or asking for Drive) without Drive
    // showing yet: Clerk may not have refreshed the account, so reload it once
    // before deciding. Still no Drive (unticked on Google's screen, or the
    // Clerk Google connection doesn't ask for drive.file): no error and no
    // second trip to Google; the button falls back to Google's popup.
    if (pending === 'asked' || (pending === '1' && auth.signedInWithGoogle)) {
      if (autoStepRef.current === 'reload') return undefined;
      autoStepRef.current = 'reload';
      (async () => {
        try {
          const granted = await auth.reloadUser();
          if (granted) {
            // auth.googleDrive will flip to true and re-trigger this effect.
            session?.setItem(DRIVE_AFTER_SIGN_IN_KEY, 'reloaded');
            return;
          }
        } catch (err) {
          logWarn('Could not refresh the account', err);
        } finally {
          autoStepRef.current = null;
        }
        session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
        session?.setItem(ACCOUNT_DRIVE_REFUSED_KEY, '1');
        setAccountDriveRefused(true);
      })();
      return undefined;
    }
    if (autoStepRef.current) return undefined;
    session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
    if (pending === 'reloaded') {
      session?.setItem(ACCOUNT_DRIVE_REFUSED_KEY, '1');
      setAccountDriveRefused(true);
    }
    return undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, auth.googleDrive, auth.signedInWithGoogle, driveConnected]);

  const errorNote = error && <p className="onboarding-key-help is-error" role="alert">{error}</p>;

  if (showDrive) {
    const handleYes = () => {
      if (driveConnected) {
        onDone();
        return;
      }
      driveTitleRef.current?.focus({ preventScroll: true });
      if (auth.enabled) {
        if (!auth.isSignedIn) {
          continueWithGoogle();
        } else if (auth.googleDrive) {
          turnOnBackup();
        } else if (auth.signedInWithGoogle && !accountDriveRefused) {
          allowDrive();
        } else {
          connectDrive();
        }
      } else {
        connectDrive();
      }
    };

    const signedIn = auth.enabled && auth.isSignedIn;
    const needsSignIn = auth.enabled && !signedIn;
    // A Google redirect can leave a Drive handoff pending before the request starts.
    const hasPendingDrive = Boolean(safeStorage('session')?.getItem(DRIVE_AFTER_SIGN_IN_KEY));
    const finishing = signedIn && !driveConnected && (Boolean(busy) || hasPendingDrive);
    const driveBusy = Boolean(busy) || finishing;
    const isDisabled = driveBusy || (needsSignIn && !auth.isLoaded);
    const yesLabel = driveConnected
      ? 'Continue'
      : finishing
        ? 'Connecting Drive…'
        : needsSignIn ? 'Sign in with Google' : 'Connect Google Drive';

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
          onKeyDown: (event) => handleOnboardingModalKeys(event, () => { if (!driveBusy) onBack(); }),
        }}
      >
        <header className="onboarding-drive-header">
          <span id="onboarding-drive-step" className="onboarding-eyebrow"><Sparkles size={14} aria-hidden="true" /> {stepLabel}</span>
          <button type="button" className="onboarding-drive-close" aria-label="Back to theme setup" onClick={onBack} disabled={driveBusy}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <h2 id="onboarding-drive-title" ref={driveTitleRef} tabIndex={-1}>
          {driveConnected ? 'Google Drive is connected' : signedIn ? (
            <>One last step: <span className="onboarding-title-accent">connect Google Drive.</span></>
          ) : 'Back up projects to Google Drive'}
        </h2>
        <p id="onboarding-drive-description">
          Save projects in a private “AI Code Zero” folder in your Google Drive. AI Code Zero can access only the files it creates.
        </p>
        {signedIn && (
          <p className="onboarding-account-note is-success" role="status">
            <Check size={16} aria-hidden="true" />
            <span>
              <strong>You’re signed in</strong>{(auth.userEmail || auth.userName) ? <> as {auth.userEmail || auth.userName}</> : null}.
              {' '}{driveConnected
                ? 'Your projects now save to Google Drive.'
                : finishing ? 'Finishing your backup setup…' : null}
            </span>
          </p>
        )}
        {!driveConnected && <p className="onboarding-drive-later">If you skip, projects stay in this browser. You can connect Google Drive later in Settings.</p>}
        {errorNote}
        <footer className="onboarding-drive-choice">
          <button type="button" className="onboarding-drive-option is-primary" onClick={handleYes} disabled={isDisabled}>
            {driveBusy ? <Loader2 className="animate-spin" size={18} aria-hidden="true" /> : driveConnected ? <Check size={18} aria-hidden="true" /> : <GoogleMark />} {yesLabel}
          </button>
          {(!driveConnected || needsSignIn) && (
            <button type="button" className="onboarding-drive-option" ref={skipDriveRef} onClick={onSubmit} disabled={driveBusy}>
              {driveConnected ? 'More options' : 'Not now'}
            </button>
          )}
        </footer>
      </Modal>,
      document.body,
    );
  }

  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-accounts" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      {auth.enabled && (
        <section className={`onboarding-account-card onboarding-google-card${auth.isSignedIn ? ' is-done' : ''}`} aria-labelledby="onboarding-account-title">
          <header>
            <span className="onboarding-free-icon">
              {auth.isSignedIn ? <Check size={18} aria-hidden="true" /> : <GoogleMark />}
            </span>
            <span className="onboarding-account-heading">
              <strong id="onboarding-account-title">
                {auth.isSignedIn ? 'You’re signed in' : 'Why sign in with Google?'}
              </strong>
              <small>
                {auth.isSignedIn
                  ? (auth.userEmail || auth.userName || 'Your AI Code Zero account is ready')
                  : 'One click, no new password — totally optional'}
              </small>
            </span>
            {auth.isSignedIn && (
              <span className="onboarding-account-badge"><Check size={15} /> Ready</span>
            )}
          </header>
          <ul className="onboarding-google-list" aria-label="What signing in unlocks">
            <li className={auth.isSignedIn ? 'is-done' : ''}>
              <span className="onboarding-google-step">
                {auth.isSignedIn ? <Check size={15} aria-label="Done" /> : <Cpu size={15} aria-hidden="true" />}
              </span>
              <span>
                <strong>Live Agent with a cloud sandbox</strong>
                <span>Get an AI assistant with its own private Linux computer to run scripts and analyze files.</span>
              </span>
            </li>
            <li className={auth.isSignedIn ? 'is-done' : ''}>
              <span className="onboarding-google-step">
                {auth.isSignedIn ? <Check size={15} aria-label="Done" /> : <Star size={15} aria-hidden="true" />}
              </span>
              <span>
                <strong>App Store ratings &amp; reviews</strong>
                <span>Rate community apps, share feedback, and keep your activity tied to one profile.</span>
              </span>
            </li>
            <li className={auth.isSignedIn ? 'is-done' : ''}>
              <span className="onboarding-google-step">
                {auth.isSignedIn ? <Check size={15} aria-label="Done" /> : <Sparkles size={15} aria-hidden="true" />}
              </span>
              <span>
                <strong>Instant profile setup</strong>
                <span>Automatically brings over your name and photo so you can skip the next step.</span>
              </span>
            </li>
          </ul>
          {!auth.isSignedIn && (
            <>
              <button type="button" className="onboarding-google-button" onClick={continueWithGoogle} disabled={!auth.isLoaded || Boolean(busy)}>
                {busy === 'google' ? <Loader2 className="animate-spin" size={18} /> : <GoogleMark />} Continue with Google
              </button>
              <button
                type="button"
                className="onboarding-more-options"
                onClick={continueWithOtherWays}
                disabled={!auth.isLoaded || Boolean(busy)}
              >
                Other ways to sign in
              </button>
              <p className="onboarding-github-note">
                Prefer email, GitHub, or Vercel? You can use those too.
              </p>
            </>
          )}
          {!showDrive && errorNote}
        </section>
      )}
      {!showDrive && (
        <p className="onboarding-account-note is-info" role="note">
          <HardDrive size={16} aria-hidden="true" /> Your projects stay saved in this browser. You can export a backup anytime in <strong>Settings → Data</strong>.
        </p>
      )}
    </form>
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
const STEP_RANK = { welcome: 0, terms: 1, theme: 2, accounts: 2.5, profile: 3, storage: 4, ai: 5 };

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
    const nextStage = next === 'accounts' && showDrive ? 'theme' : next;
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
    setStep(hasStorage ? 'storage' : 'ai');
  };
  // After the theme (web only): the optional Google Drive and AI Code Zero
  // sign-ins, which also explain browser storage. Signing in (Google or
  // GitHub) gives the name and photo, so the profile slide only follows for
  // someone who stays signed out. Where neither is set up, the profile and
  // then the browser storage slide on their own. Then the AI form.
  const auth = useStoreAuth();
  const showDrive = driveSync.available();
  const driveStatus = useDriveSyncStatus();
  const [skipWarning, setSkipWarning] = useState(false);
  // Continue on the accounts slide: straight on when everything offered is
  // set up, otherwise a warning about what's missing first.
  const missingDrive = showDrive && driveStatus.state === 'off';
  const missingAccount = auth.enabled && !auth.isSignedIn;
  const afterAccounts = () => {
    // The account's name stands in for the one the profile slide used to ask for.
    if (auth.isSignedIn && needsName) {
      const accountName = cleanName(auth.userName || auth.userUsername);
      if (accountName) {
        try {
          saveProfile({ name: accountName, avatar });
        } catch (err) {
          logWarn('Could not save the name from the account', err);
        }
      }
    }
    setStep('ai');
  };
  const continueFromAccounts = () => {
    if (missingDrive || missingAccount) setSkipWarning(true);
    else afterAccounts();
  };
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
  const isAccounts = step === 'accounts';
  const isDriveModal = isAccounts && showDrive;
  const stageStep = isDriveModal ? 'theme' : step;
  const showsTheme = stageStep === 'theme';
  const isLast = step === 'ai';
  // The slides in order; storage and accounts only appear where they apply.
  const steps = termsOnly
    ? ['terms']
    : hasAccounts
      ? ['welcome', 'terms', 'theme', 'accounts', 'ai']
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
        ? () => setStep(hasAccounts ? 'accounts' : 'profile')
        : isProfile
        ? continueAfterProfile
        : isAccounts
          ? continueFromAccounts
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
            ) : isAccounts ? (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Unlock more with <span className="onboarding-title-accent">Google.</span>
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
            ) : isAccounts ? (
              <p>Sign in in one click to unlock Live Agent, App Store reviews, and an instant profile. Totally optional.</p>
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
            ) : isAccounts ? (
              <AccountsPanel formRef={formRef} onSubmit={continueFromAccounts} onDone={afterAccounts} showDrive={false} auth={auth} />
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
          <AccountsPanel
            onSubmit={continueFromAccounts}
            onDone={afterAccounts}
            showDrive
            auth={auth}
            onBack={goBack}
            skipWarning={skipWarning}
            stepLabel={`Step ${stepNumber} of ${stepCount}`}
          />
        )}

        {isAccounts && skipWarning && (
          <SkipAccountsModal
            missingDrive={missingDrive}
            missingAccount={missingAccount}
            canSignIn={missingAccount && auth.isLoaded}
            onSignIn={() => startGoogleSignIn(auth, showDrive)}
            onSignInGitHub={() => startGitHubSignIn(auth)}
            onSignInVercel={() => startVercelSignIn(auth)}
            onSignInEmail={() => {
              setSkipWarning(false);
              startEmailSignIn(auth);
            }}
            onStay={() => setSkipWarning(false)}
            onSkip={() => { setSkipWarning(false); afterAccounts(); }}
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
