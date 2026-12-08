import { useEffect, useId, useRef, useState } from 'react';
import '../styles/app/desktop-onboarding.css';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, Check, ChevronDown, CircleAlert, CircleCheck, CloudUpload, Cpu, Download, Eye, EyeOff,
  FileText, FolderOpen, Gamepad2, Github, Globe, HardDrive, Info, KeyRound, Laptop, Loader2, Mail, MonitorSmartphone, Moon, Plug, ShieldCheck, Smartphone, Sparkles, Star, Sun, Terminal, Trash2, UserRound, X,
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
    ? { title: 'Add your API key first', text: `Zero Code gets the list of models from ${providerLabel}, so it needs your ${providerLabel} API key before you can choose one. Paste your key in the API key box, then pick a model.`, action: 'Add my key' }
    : { title: 'Choose a provider first', text: 'Zero Code gets the list of models from your AI provider, so choose a provider and paste its API key before you pick a model.', action: 'Choose a provider' };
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
    { icon: HardDrive, title: 'Kept in the app', text: 'Your projects are stored inside Zero Code on this device, not as files on your computer, and not on Zero Code’s servers.' },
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
        Zero Code is not responsible for any lost data, including projects removed from your browser’s storage. Please export backups regularly.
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
// (lib/googleDrive) and Zero Code accounts (Clerk) are set up, one
// "Continue with Google" does both: Clerk's Google sign-in, then (on its own,
// back on this slide) Google's screen to allow drive.file for that same
// account, and Drive sync takes its token from the account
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
        onKeyDown: (event) => { if (event.key === 'Escape') { event.stopPropagation(); onStay(); } },
      }}
    >
      <span className="onboarding-info-icon"><CircleAlert size={22} /></span>
      <h2 id="onboarding-skip-title">{missingDrive ? 'Continue without a backup?' : 'Continue without an account?'}</h2>
      <p id="onboarding-skip-text">{(offerGitHub || offerVercel || offerEmail) ? 'Without signing in:' : 'Without signing in with Google:'}</p>
      <ul className="onboarding-skip-cons">
        {cons.map(({ icon: Icon, text }) => (
          <li key={text}><Icon size={16} aria-hidden="true" /> <span>{text}</span></li>
        ))}
      </ul>
      <p className="onboarding-skip-later">You can sign in or turn on Drive backup later in Settings.</p>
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

function AccountsPanel({ formRef, onSubmit, showDrive, auth }) {
  const drive = useDriveSyncStatus();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const driveConnected = drive.state !== 'off';
  const combined = showDrive && auth.enabled;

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
  const connectDrive = () => run('drive', () => driveSync.connect(), 'Could not connect Google Drive.');

  // Both at once: leaves for Google and comes back to this slide, which then
  // turns on the backup with no second sign-in.
  const continueWithGoogle = () => run('google', () => startGoogleSignIn(auth, showDrive), 'Could not open Google sign-in.');
  // The account alone (email, GitHub, Vercel, etc.) via Clerk's auth modal.
  const continueWithOtherWays = () => run('clerk', () => startEmailSignIn(auth), 'Could not open sign-in.');

  // Signed in with Google but Drive not allowed yet: ask Google for Drive on
  // that same account. 'asked' marks the trip so a refusal doesn't loop.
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

  const turnOnBackup = () => run('drive', () => driveSync.connectWithAccount(), 'Could not turn on Google Drive backup.');

  // Back from "Continue with Google": first ask Google to allow Drive for
  // that account (no account picker this time), then, back again, turn the
  // backup on. Both happen by themselves, so the user signs in only once.
  const pending = showDrive && auth.isSignedIn && auth.userLoaded ? safeStorage('session')?.getItem(DRIVE_AFTER_SIGN_IN_KEY) : null;
  useEffect(() => {
    if (!pending) return undefined;
    const session = safeStorage('session');
    if (driveConnected) {
      session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
      return undefined;
    }
    if (auth.googleDrive) {
      session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
      // Wait for the account's Drive token getter (lib/store/auth.jsx) to be set.
      const timer = window.setTimeout(turnOnBackup, 0);
      return () => window.clearTimeout(timer);
    }
    if (pending === '1' && auth.signedInWithGoogle && !accountDriveRefused) {
      allowDrive();
      return undefined;
    }
    // Back from asking for Drive without it showing yet: Clerk may not have
    // refreshed the account, so reload it once before deciding. Still no
    // Drive (declined, or Clerk dropped the scope): no error, the button
    // falls back to Google's popup.
    if (pending === 'asked') {
      session?.setItem(DRIVE_AFTER_SIGN_IN_KEY, 'reloaded');
      auth.reloadUser().catch((err) => logWarn('Could not refresh the account', err));
      return undefined;
    }
    session?.removeItem(DRIVE_AFTER_SIGN_IN_KEY);
    if (pending === 'reloaded') {
      session?.setItem(ACCOUNT_DRIVE_REFUSED_KEY, '1');
      setAccountDriveRefused(true);
    }
    return undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, auth.googleDrive, auth.signedInWithGoogle]);

  const no = <X size={16} className="is-no" aria-label="No" />;
  const yes = <Check size={16} className="is-yes" aria-label="Yes" />;
  const errorNote = error && <p className="onboarding-key-help is-error" role="alert">{error}</p>;

  if (combined) {
    const bothDone = auth.isSignedIn && driveConnected;
    // The one button: whatever is still missing, without a second Google
    // sign-in where the account can give Drive access.
    let action = null;
    if (!auth.isSignedIn) {
      action = (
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
            Other sign-in methods create the account only. You can still back up to Google Drive after.
          </p>
        </>
      );
    } else if (!driveConnected) {
      const onClick = auth.googleDrive ? turnOnBackup : auth.signedInWithGoogle && !accountDriveRefused ? allowDrive : connectDrive;
      action = (
        <button type="button" className="onboarding-google-button" onClick={onClick} disabled={Boolean(busy)}>
          {busy === 'drive' ? <Loader2 className="animate-spin" size={18} /> : <GoogleMark />} {auth.signedInWithGoogle ? 'Turn on Drive backup' : 'Back up with Google Drive'}
        </button>
      );
    }

    return (
      <form ref={formRef} className="desktop-onboarding-setup onboarding-accounts" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        <section className={`onboarding-account-card onboarding-google-card${bothDone ? ' is-done' : ''}`} aria-labelledby="onboarding-google-title">
          <header>
            <span className="onboarding-free-icon"><GoogleMark /></span>
            <span className="onboarding-account-heading">
              <strong id="onboarding-google-title">{bothDone ? 'You’re all set' : auth.isSignedIn && !auth.signedInWithGoogle ? 'Back up your projects' : 'One Google sign-in does two things'}</strong>
              <small>{busy === 'drive' && !auth.googleDrive ? 'Opening Google to allow Drive access…' : auth.isSignedIn ? auth.userEmail || auth.userName || 'Signed in' : 'Optional. You can skip this.'}</small>
            </span>
          </header>
          <ol className="onboarding-google-list">
            <li className={driveConnected ? 'is-done' : ''}>
              <span className="onboarding-google-step">{driveConnected ? <Check size={15} aria-label="Done" /> : <CloudUpload size={15} aria-hidden="true" />}</span>
              <span>
                <strong>Backs up your projects to Google Drive</strong>
                <span>Saves to a private “Zero Code” folder — the app only sees files it creates.</span>
              </span>
            </li>
            <li className={auth.isSignedIn ? 'is-done' : ''}>
              <span className="onboarding-google-step">{auth.isSignedIn ? <Check size={15} aria-label="Done" /> : <UserRound size={15} aria-hidden="true" />}</span>
              <span>
                <strong>Creates your Zero Code account</strong>
                <span>Unlocks Live Agent (private cloud sandbox), App Store reviews, and instant profile setup.</span>
              </span>
            </li>
          </ol>
          {action}
          {errorNote}
        </section>
        {!driveConnected && (
          <p className="onboarding-account-note" role="note">
            <Trash2 size={16} aria-hidden="true" /> Without Drive backup, projects live only in this browser. Clearing its data deletes them.
          </p>
        )}
      </form>
    );
  }

  return (
    <form ref={formRef} className="desktop-onboarding-setup onboarding-accounts" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      {showDrive && (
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
              <button type="button" className="onboarding-account-button" onClick={connectDrive} disabled={Boolean(busy)}>
                {busy === 'drive' ? <Loader2 className="animate-spin" size={16} /> : <GoogleMark />} Sign in with Google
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
          {errorNote}
        </section>
      )}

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
                  ? (auth.userEmail || auth.userName || 'Your Zero Code account is ready')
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
// panel beside a form), it is one centred composition: a greeting, the
// headline, and a small looping demo of the product itself, a prompt typed
// into the chat on the left and the result appearing in the preview on the
// right, as the real workspace lays them out.
const WELCOME_SCENES = [
  {
    id: 'app',
    label: 'App',
    icon: Smartphone,
    url: 'habit-flow.app',
    badge: 'Live preview',
    prompt: 'A habit tracker with weekly streaks',
    building: 'Generating app & state…',
    done: 'Ready. Click any element to edit.',
  },
  {
    id: 'website',
    label: 'Website',
    icon: Globe,
    url: 'crumbandco.com',
    badge: 'Live preview',
    prompt: 'A landing page for a neighborhood bakery',
    building: 'Designing sections & copy…',
    done: 'Ready. Click any text or photo to edit.',
  },
  {
    id: 'game',
    label: 'Game',
    icon: Gamepad2,
    url: 'star-blaster.game',
    badge: '60 FPS',
    prompt: 'A space shooter with power-ups',
    building: 'Wiring physics & controls…',
    done: 'Ready. Playable right in the preview.',
  },
  {
    id: 'agent',
    label: 'Live Agent',
    icon: Terminal,
    url: 'sandbox:~/workspace',
    badge: 'Linux VM',
    prompt: 'Analyze sales.csv and build a PDF report',
    building: 'Running Python in Linux…',
    done: 'Done. 2 files saved to workspace.',
  },
];
const WELCOME_TYPE_MS = 34;
const WELCOME_BUILD_MS = 850;
const WELCOME_HOLD_MS = 4000;

// Types each scene's prompt, "builds" it, holds the result, then moves on.
// Clicking a studio pill jumps straight to that scene. With reduced motion it
// shows the selected scene finished and stays there.
function useWelcomeDemo() {
  const [reduced] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  const [demo, setDemo] = useState(() => ({ scene: 0, typed: reduced ? Infinity : 0, built: reduced }));
  const selectScene = (index) => {
    setDemo({ scene: index, typed: reduced ? Infinity : 1, built: reduced });
  };
  useEffect(() => {
    if (reduced) return undefined;
    const prompt = WELCOME_SCENES[demo.scene].prompt;
    // The first scene waits for the slide's own entrance to finish.
    const startDelay = demo.typed === 0 && demo.scene === 0 ? 900 : 0;
    let delay;
    let next;
    if (demo.typed < prompt.length) {
      delay = demo.typed === 0 ? Math.max(startDelay, 320) : WELCOME_TYPE_MS;
      next = { ...demo, typed: demo.typed + 1 };
    } else if (!demo.built) {
      delay = WELCOME_BUILD_MS;
      next = { ...demo, built: true };
    } else {
      delay = WELCOME_HOLD_MS;
      next = { scene: (demo.scene + 1) % WELCOME_SCENES.length, typed: 0, built: false };
    }
    const timer = setTimeout(() => setDemo(next), delay);
    return () => clearTimeout(timer);
  }, [demo, reduced]);
  return { ...demo, selectScene };
}

function WelcomePreview({ id }) {
  if (id === 'app') {
    const habits = [
      { name: 'Morning run', pct: '5/7', days: [1, 1, 0, 1, 1, 1, 0] },
      { name: 'Read 20 pages', pct: '7/7', days: [1, 1, 1, 1, 1, 1, 1] },
      { name: 'No phone after 10', pct: '4/7', days: [0, 1, 1, 0, 1, 1, 0] },
    ];
    return (
      <div className="welcome-mock welcome-mock-app">
        <div className="welcome-mock-row welcome-mock-head">
          <div>
            <strong>HabitFlow</strong>
            <small>Week 14 · 84% complete</small>
          </div>
          <span className="welcome-app-pill">7d streak</span>
        </div>
        {habits.map(({ name, pct, days }) => (
          <div className="welcome-mock-row welcome-habit" key={name}>
            <span className="welcome-habit-name">{name}</span>
            <span className="welcome-habit-meta">
              <span className="welcome-habit-days">{days.map((done, i) => <i key={i} className={done ? 'is-done' : ''} />)}</span>
              <span className="welcome-habit-pct">{pct}</span>
            </span>
          </div>
        ))}
        <div className="welcome-mock-row welcome-habit-streak">
          <span>Weekly goal</span>
          <span className="welcome-habit-bar"><i /></span>
          <strong>84%</strong>
        </div>
      </div>
    );
  }
  if (id === 'website') {
    const menu = [
      { title: 'Sourdough', note: 'Baked 6am', tone: 'warm' },
      { title: 'Croissants', note: 'French butter', tone: 'gold' },
      { title: 'Espresso', note: 'House roast', tone: 'roast' },
    ];
    return (
      <div className="welcome-mock welcome-mock-site">
        <div className="welcome-mock-row welcome-site-nav">
          <strong>Crumb &amp; Co.</strong>
          <span>Menu</span>
          <span>Visit</span>
          <em>Order</em>
        </div>
        <div className="welcome-mock-row welcome-site-hero">
          <div className="welcome-site-copy">
            <span className="welcome-site-kicker">★ 4.9 · Elm Street Bakery</span>
            <strong>Baked fresh every morning</strong>
            <span>Sourdough, flaky pastries &amp; small-batch coffee.</span>
          </div>
          <div className="welcome-site-cta">Order pickup →</div>
        </div>
        <div className="welcome-mock-row welcome-site-tiles">
          {menu.map(({ title, note, tone }) => (
            <div key={title} className={`welcome-site-tile is-${tone}`}>
              <strong>{title}</strong>
              <span>{note}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (id === 'agent') {
    const bars = [38, 52, 46, 68, 84, 100];
    return (
      <div className="welcome-mock welcome-mock-agent">
        <div className="welcome-mock-row welcome-agent-cmd"><span>$</span> python3 analyze.py sales.csv</div>
        <div className="welcome-mock-row welcome-agent-out">✓ Parsed 1,420 rows · Q4 revenue +24%</div>
        <div className="welcome-mock-row welcome-agent-chart">
          <span className="welcome-agent-chart-label">Q4 Growth</span>
          <span className="welcome-agent-bars">
            {bars.map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}
          </span>
          <strong>+24%</strong>
        </div>
        <div className="welcome-mock-row welcome-agent-files">
          <span><FileText size={11} /> sales-report.pdf <em>420 KB</em></span>
          <span><FileText size={11} /> chart.png <em>84 KB</em></span>
        </div>
      </div>
    );
  }
  return (
    <div className="welcome-mock welcome-mock-game">
      <div className="welcome-mock-row welcome-game-hud">
        <span>SCORE <b>01,240</b></span>
        <span className="welcome-game-combo">x4 COMBO</span>
        <span className="welcome-game-lives"><i /><i /><i /></span>
      </div>
      <div className="welcome-mock-row welcome-game-field">
        <i className="welcome-game-enemy" /><i className="welcome-game-enemy" /><i className="welcome-game-enemy" /><i className="welcome-game-enemy" />
        <i className="welcome-game-power" />
        <i className="welcome-game-shot" />
        <i className="welcome-game-ship" />
      </div>
    </div>
  );
}

function WelcomeDemo() {
  const { scene, typed, built, selectScene } = useWelcomeDemo();
  const { id, prompt, url, badge, building, done } = WELCOME_SCENES[scene];
  const typing = typed < prompt.length;
  return (
    <div className="welcome-demo" data-scene={id}>
      <div className="welcome-demo-studios" role="tablist" aria-label="Studio previews">
        {WELCOME_SCENES.map((item, index) => {
          const Icon = item.icon;
          const active = item.id === id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? 'is-active' : ''}
              onClick={() => selectScene(index)}
            >
              <Icon size={13} aria-hidden="true" />
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="welcome-demo-window" aria-hidden="true">
        <div className="welcome-demo-chrome">
          <span className="welcome-chrome-dots"><i /><i /><i /></span>
          <span className="welcome-chrome-url">{url}</span>
          <span className={`welcome-chrome-badge${built ? ' is-live' : ''}`}>
            <i /> {built ? badge : 'Building'}
          </span>
        </div>

        <div className="welcome-demo-body">
          <div className="welcome-demo-chat">
            <div className="welcome-demo-thread">
              <div className="welcome-demo-msg">
                <span className="welcome-demo-bot"><Sparkles size={11} /></span>
                <p>What would you like to build?</p>
              </div>
              {typed > 0 && (
                <p className="welcome-demo-prompt">
                  {prompt.slice(0, typed)}
                  {typing && <span className="welcome-demo-caret" />}
                </p>
              )}
              {!typing && (
                <div className={`welcome-demo-status ${built ? 'is-built' : 'is-building'}`}>
                  {built
                    ? <><CircleCheck size={13} /> <span>{done}</span></>
                    : <><Loader2 size={13} className="animate-spin" /> <span>{building}</span></>}
                </div>
              )}
            </div>
            <div className="welcome-demo-composer">
              <span>Ask for a change…</span>
              <i><ArrowUp size={11} /></i>
            </div>
          </div>

          <div className={`welcome-demo-preview${built ? ' is-built' : ''}`} key={id}>
            {built ? (
              <WelcomePreview id={id} />
            ) : (
              <div className="welcome-demo-skeleton">
                <span className="welcome-skel-line is-short" />
                <span className="welcome-skel-line is-long" />
                <div className="welcome-skel-cards"><i /><i /><i /></div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function WelcomeHero({ formRef, titleRef, onSubmit }) {
  return (
    <form ref={formRef} className="welcome-hero" noValidate onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <p className="welcome-greeting">Welcome to Zero Code</p>
      <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
        <span>Idea to Production</span> <span>In a Few Minutes</span>
      </h1>
      <p className="welcome-lede">
        Ask in plain English for an app, website, or browser game, or let the Live Agent build and run code on its own Linux computer.{' '}
        <span>Setup takes about a minute.</span>
      </p>
      <WelcomeDemo />
      <p className="welcome-more">
        <a href="https://aicodezero.com" target="_blank" rel="noopener noreferrer">
          Learn more at aicodezero.com <ArrowUpRight size={14} aria-hidden="true" />
        </a>
      </p>
    </form>
  );
}

// Second slide (or sole slide when `termsOnly`): the Terms of Service and
// Privacy Policy, agreed to with the "I agree" button before continuing.
function TermsPanel({ formRef, onSubmit }) {
  const documents = [
    { icon: FileText, title: 'Terms of Service', href: TERMS_URL, text: 'The rules for using Zero Code and the projects you build with it.' },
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
    setStep(hasStorage ? 'storage' : 'ai');
  };
  // After the theme (web only): the optional Google Drive and Zero Code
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
    if (!auth.isSignedIn) {
      setStep('profile');
      return;
    }
    // The account's name stands in for the one the profile slide asks for.
    if (needsName) {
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
    : hasAccounts
      ? ['welcome', 'terms', 'theme', 'accounts', ...(auth.isSignedIn ? [] : ['profile']), 'ai']
      : ['welcome', 'terms', 'theme', 'profile', ...(hasStorage ? ['storage'] : []), 'ai'];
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
        ? () => setStep(hasAccounts ? 'accounts' : 'profile')
        : isProfile
        ? continueAfterProfile
        : isAccounts
          ? continueFromAccounts
          : () => setStep('ai');

  return (
    <div className="desktop-onboarding" role="dialog" aria-modal="true" aria-labelledby="desktop-onboarding-title">
      <div className="onboarding-backdrop" aria-hidden="true"><i /><i /><i /></div>
      <main className={`desktop-onboarding-card is-setup${isWelcome || (termsOnly && isTerms) ? ' is-welcome' : ''}${isWelcome ? ' is-intro' : ''}`}>
        <header className="onboarding-topbar">
          <div className="onboarding-brand">
            <img src="/aicodezero-logo-dark.svg" alt="Zero Code" width={527} height={112} className="onboarding-wordmark-dark" />
            <img src="/aicodezero-logo-light.svg" alt="Zero Code" width={527} height={112} className="onboarding-wordmark-light" />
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
        <div className={`onboarding-stage${isWelcome ? ' is-intro' : ''}`} key={step} ref={stageRef} data-dir={slide.dir}>
          {isWelcome ? (
            <WelcomeHero formRef={formRef} titleRef={titleRef} onSubmit={() => setStep('terms')} />
          ) : (<>
          <section className="onboarding-copy has-panel">
            <span className="onboarding-eyebrow"><Sparkles size={14} /> {termsOnly ? 'Updated terms' : `Step ${stepNumber} of ${stepCount}`}</span>
            {isTerms ? (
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
                {showDrive
                  ? <>Keep your work <span className="onboarding-title-accent">safe.</span></>
                  : <>Unlock more with <span className="onboarding-title-accent">Google.</span></>}
              </h1>
            ) : (
              <h1 id="desktop-onboarding-title" ref={titleRef} tabIndex={-1}>
                Choose the AI that <span className="onboarding-title-accent">builds with you.</span>
              </h1>
            )}
            {isTerms ? (
              <p>{termsOnly
                ? 'Please review the latest Terms of Service and Privacy Policy before you continue using Zero Code.'
                : 'Please review how Zero Code works and how your data is handled before you continue.'}</p>
            ) : isTheme ? (
              <p>Pick the look you like. You can switch any time with the sun and moon button.</p>
            ) : isProfile ? (
              <p>{isDesktop
                ? 'Type your name or a nickname and pick an avatar. Both appear next to your messages in the chat. Then choose where your projects are saved. You can change these later by replaying onboarding in Settings.'
                : 'Type your name or a nickname and pick an avatar. Both appear next to your messages in the chat.'}</p>
            ) : isStorage ? (
              <p>Before you start, here is how saving works in the web version of Zero Code.</p>
            ) : isAccounts ? (
              <p>{showDrive && auth.enabled
                ? 'Right now your projects are saved only in this browser. Sign in with Google once to back them up to your Drive and get a Zero Code account.'
                : showDrive
                  ? 'Back up your projects to your Google Drive so you never lose them. Optional.'
                  : 'Sign in in one click to unlock Live Agent, App Store reviews, and an instant profile. Totally optional.'}</p>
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
              <AccountsPanel formRef={formRef} onSubmit={continueFromAccounts} showDrive={showDrive} auth={auth} />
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
