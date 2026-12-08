import { useEffect, useRef, useState } from 'react';
import {
  Check, CircleAlert, CloudUpload, ExternalLink, Globe, KeyRound, Loader2, Lock, RefreshCw, Trash2,
} from 'lucide-react';
import Modal, { ModalCloseButton } from './Modal';
import SignOutConfirmModal from './SignOutConfirmModal';
import { FIELD_CLASS, PRIMARY_BUTTON, SECONDARY_BUTTON } from './SettingControls';
import { CopyButton, LINK_CLASS, StatusDot } from './PublishControls';
import { ConfirmedLink } from './ExternalLinkConfirm';
import ShareIcon from './ShareIcons';
import { shareLinks } from '../lib/share';
import {
  MAX_VERCEL_PROJECT_NAME, VERCEL_SUFFIX, isValidVercelName, loadVercelProject, normalizeVercelName,
  saveVercelProject, suggestVercelName, vercelDeploymentStatus, vercelProjectUrl,
  vercelPublish, vercelSaveToken, vercelSignOut, vercelStatus, vercelUnpublish,
} from '../lib/vercel';

const LABEL_CLASS = 'block text-sm font-semibold text-slate-900';

const PROJECT_KIND_LABEL = {
  node: 'Node.js / Web app',
  python: 'Python app',
  vercel: 'Vercel project',
  api: 'Serverless API',
  static: 'Static site',
};

const BUILD_STATE_LABEL = {
  QUEUED: 'Queued on Vercel…',
  INITIALIZING: 'Initializing build…',
  BUILDING: 'Building on Vercel…',
};

function VercelTriangle({ size = 14, className = '' }) {
  return (
    <svg width={size} height={size} viewBox="0 0 76 65" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M37.5274 0L75.0548 65H0L37.5274 0Z" />
    </svg>
  );
}

function SitePreview({ title, live = false, pending = false, pendingLabel = 'Building…', editable = false, children }) {
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
      <div className="flex items-end gap-2 px-2 pt-2">
        <div className="flex min-w-0 max-w-[70%] items-center gap-2 rounded-t-lg border border-b-0 border-slate-200 bg-surface px-3 py-1.5">
          <Globe size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-slate-700">{title}</span>
        </div>
        {live && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 pb-1.5 pr-1 text-xs font-semibold text-emerald-600">
            <StatusDot ok size="h-2 w-2" />Live
          </span>
        )}
        {!live && pending && (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 pb-1.5 pr-1 text-xs font-semibold text-slate-600">
            <StatusDot ok={false} size="h-2 w-2" />{pendingLabel}
          </span>
        )}
      </div>
      <div className="border-t border-slate-200 p-2">
        <div
          className={`flex items-center gap-2 rounded-lg bg-surface px-3 py-2 ${editable
            ? 'border border-slate-300 transition-colors hover:border-slate-400 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/30'
            : 'border border-transparent'}`}
        >
          <Lock size={14} className="shrink-0 text-slate-400" aria-label="HTTPS" />
          {children}
        </div>
      </div>
    </div>
  );
}

export default function VercelPublishDialog({
  projectId,
  projectName,
  publishPlan,
  buildBundle,
  onPublishedChange,
  onClose,
}) {
  const saved = loadVercelProject(projectId);
  const [step, setStep] = useState('checking'); // checking | auth | publish | manage | building | done
  const [account, setAccount] = useState({ username: '', email: '' });
  const [tokenInput, setTokenInput] = useState('');
  const [nameInput, setNameInput] = useState(() => saved?.name || suggestVercelName(projectName));
  const [liveRecord, setLiveRecord] = useState(saved);
  const [buildState, setBuildState] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);

  const pollTimer = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(pollTimer.current);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, busy]);

  useEffect(() => {
    let active = true;
    vercelStatus().then((res) => {
      if (!active) return;
      if (res?.error) {
        setError(res.error);
        setStep('auth');
        return;
      }
      setAccount({
        username: res?.username || '',
        email: res?.email || '',
      });
      if (res?.signedIn) {
        setStep(saved?.name ? 'manage' : 'publish');
      } else {
        setStep('auth');
      }
    });
    return () => { active = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSaveToken = async (event) => {
    event.preventDefault();
    setError('');
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      setError('Paste your Vercel Access Token first.');
      return;
    }
    setBusy(true);
    const res = await vercelSaveToken(trimmed);
    if (!mounted.current) return;
    setBusy(false);
    if (res?.error) {
      setError(res.error);
      return;
    }
    setTokenInput('');
    setAccount((prev) => ({
      ...prev,
      username: res.username || '',
      email: res.email || '',
    }));
    setStep(liveRecord?.name ? 'manage' : 'publish');
  };

  const handleSignOut = async () => {
    setError('');
    setBusy(true);
    await vercelSignOut();
    if (!mounted.current) return;
    setBusy(false);
    setAccount((prev) => ({ ...prev, username: '', email: '' }));
    setStep('auth');
  };

  const pollDeployment = (deploymentId, targetName, initialUrl, initialInspector) => {
    let attempts = 0;
    const tick = async () => {
      if (!mounted.current) return;
      attempts += 1;
      const res = await vercelDeploymentStatus(deploymentId);
      if (!mounted.current) return;
      if (res?.signedOut) {
        setBusy(false);
        setError(res.error || 'Your Vercel session expired.');
        setStep('auth');
        return;
      }
      if (res?.error) {
        if (attempts < 4) {
          pollTimer.current = setTimeout(tick, 3000);
          return;
        }
        // Keep the deployment URL even if polling failed temporarily.
        const record = { name: targetName, url: initialUrl, inspectorUrl: initialInspector };
        saveVercelProject(projectId, record);
        setLiveRecord(record);
        onPublishedChange?.(record);
        setBusy(false);
        setStep('done');
        return;
      }

      const state = String(res.readyState || '').toUpperCase();
      setBuildState(state);
      const url = res.url || initialUrl;
      const inspectorUrl = res.inspectorUrl || initialInspector;

      if (state === 'READY') {
        const record = { name: targetName, url, inspectorUrl };
        saveVercelProject(projectId, record);
        setLiveRecord(record);
        onPublishedChange?.(record);
        setBusy(false);
        setStep('done');
        return;
      }
      if (state === 'ERROR' || state === 'CANCELED') {
        setBusy(false);
        setError(res.errorMessage || 'Vercel could not build this project. Open the build logs on Vercel to see why.');
        setLiveRecord({ name: targetName, url, inspectorUrl });
        setStep(saved?.name ? 'manage' : 'publish');
        return;
      }
      if (attempts >= 45) {
        const record = { name: targetName, url, inspectorUrl };
        saveVercelProject(projectId, record);
        setLiveRecord(record);
        onPublishedChange?.(record);
        setBusy(false);
        setStep('done');
        return;
      }
      pollTimer.current = setTimeout(tick, 2500);
    };
    pollTimer.current = setTimeout(tick, 2000);
  };

  const handlePublish = async (overrideName) => {
    setError('');
    const targetName = normalizeVercelName(overrideName ?? nameInput);
    if (!isValidVercelName(targetName)) {
      setError('Project name must use lowercase letters, numbers, dots, underscores, or single dashes.');
      return;
    }
    setNameInput(targetName);
    setBusy(true);
    setBuildState('UPLOADING');
    setStep('building');

    let bundle;
    try {
      bundle = await buildBundle();
    } catch (err) {
      if (!mounted.current) return;
      setBusy(false);
      setError(err?.message || 'Could not read project files for publishing.');
      setStep(liveRecord?.name ? 'manage' : 'publish');
      return;
    }

    const res = await vercelPublish(targetName, bundle.files, bundle.projectSettings);
    if (!mounted.current) return;
    if (res?.signedOut) {
      setBusy(false);
      setError(res.error || 'Connect your Vercel account before publishing.');
      setStep('auth');
      return;
    }
    if (res?.error) {
      setBusy(false);
      setError(res.error);
      setStep(liveRecord?.name ? 'manage' : 'publish');
      return;
    }

    const finalName = res.projectName || targetName;
    const finalUrl = res.url || vercelProjectUrl(finalName);
    const inspectorUrl = res.inspectorUrl || '';
    const state = String(res.readyState || 'BUILDING').toUpperCase();
    setBuildState(state);

    if (state === 'READY' || !res.id) {
      const record = { name: finalName, url: finalUrl, inspectorUrl };
      saveVercelProject(projectId, record);
      setLiveRecord(record);
      onPublishedChange?.(record);
      setBusy(false);
      setStep('done');
      return;
    }

    pollDeployment(res.id, finalName, finalUrl, inspectorUrl);
  };

  const handleUnpublish = async () => {
    if (!liveRecord?.name) return;
    setError('');
    setBusy(true);
    const res = await vercelUnpublish(liveRecord.name);
    if (!mounted.current) return;
    setBusy(false);
    if (res?.signedOut) {
      setError(res.error || 'Connect your Vercel account again.');
      setStep('auth');
      return;
    }
    if (res?.error) {
      setError(res.error);
      return;
    }
    saveVercelProject(projectId, null);
    setLiveRecord(null);
    setConfirmRemove(false);
    onPublishedChange?.(null);
    setNameInput(suggestVercelName(projectName));
    setStep('publish');
  };

  const projectKindLabel = PROJECT_KIND_LABEL[publishPlan?.kind] || 'Web project';
  const fileCount = publishPlan?.entries?.length || 0;
  const accountLabel = account.username || account.email;
  const displayUrl = liveRecord?.url || vercelProjectUrl(nameInput);

  return (
    <Modal
      cardProps={{ role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'vercel-publish-title' }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white dark:bg-white dark:text-slate-900">
            <VercelTriangle size={14} />
          </span>
          <div className="min-w-0">
            <h2 id="vercel-publish-title" className="text-base font-bold text-slate-900">
              Publish to Vercel
            </h2>
            <p className="text-xs text-slate-600 truncate">
              {projectKindLabel} · {fileCount} {fileCount === 1 ? 'file' : 'files'}
            </p>
          </div>
        </div>
        <ModalCloseButton onClick={onClose} disabled={busy} />
      </div>

      <div className="space-y-4 px-5 py-4">
        {error && (
          <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-700 dark:border-red-400/30 dark:bg-red-500/15 dark:text-red-200">
            <CircleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
              <p>{error}</p>
              {liveRecord?.inspectorUrl && (
                <ConfirmedLink href={liveRecord.inspectorUrl} className="inline-flex items-center gap-1 font-semibold underline">
                  View build logs on Vercel <ExternalLink size={11} aria-hidden="true" />
                </ConfirmedLink>
              )}
            </div>
          </div>
        )}

        {step === 'checking' && (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-slate-600">
            <Loader2 size={16} className="animate-spin" aria-hidden="true" />
            Checking Vercel connection…
          </div>
        )}

        {step === 'auth' && (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-slate-700">
              Connect your free <ConfirmedLink href="https://vercel.com" className={LINK_CLASS}>Vercel</ConfirmedLink> account to publish Live Agent apps—including static sites, React/Next.js apps, Node.js APIs, and Python apps—to a free <code className="rounded bg-slate-100 px-1 py-0.5 text-xs">.vercel.app</code> address.
            </p>

            <form onSubmit={handleSaveToken} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="space-y-1">
                <label htmlFor="vercel-token-input" className={LABEL_CLASS}>
                  Vercel Access Token
                </label>
                <p className="text-xs leading-relaxed text-slate-600">
                  Create a free token at{' '}
                  <ConfirmedLink href="https://vercel.com/account/tokens" className={LINK_CLASS}>
                    vercel.com/account/tokens
                  </ConfirmedLink>
                  {' '}and paste it below. Your token is kept private and never written into your project.
                </p>
              </div>
              <input
                id="vercel-token-input"
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste your Vercel Access Token"
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                className={FIELD_CLASS}
              />
              <button
                type="submit"
                disabled={busy || !tokenInput.trim()}
                className={`${PRIMARY_BUTTON} w-full justify-center`}
              >
                {busy ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <KeyRound size={15} aria-hidden="true" />}
                Connect Vercel
              </button>
            </form>
          </div>
        )}

        {step === 'publish' && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="vercel-project-name" className={LABEL_CLASS}>
                Project address
              </label>
              <SitePreview title={projectName || 'Agent project'} editable>
                <span className="text-xs text-slate-400 select-none">https://</span>
                <input
                  id="vercel-project-name"
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value.toLowerCase())}
                  maxLength={MAX_VERCEL_PROJECT_NAME}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={busy}
                  className="min-w-0 flex-1 bg-transparent text-sm font-medium text-slate-900 outline-none"
                  placeholder="my-agent-app"
                />
                <span className="shrink-0 text-xs font-medium text-slate-500 select-none">{VERCEL_SUFFIX}</span>
              </SitePreview>
              <p className="text-xs text-slate-600">
                Vercel auto-detects frameworks and builds your project on its servers.
              </p>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <div className="min-w-0 text-xs text-slate-600 truncate">
                Connected as <span className="font-semibold text-slate-800">{accountLabel}</span>{' '}
                <button type="button" onClick={() => setSignOutOpen(true)} disabled={busy} className="ml-1 text-slate-500 underline hover:text-slate-800">
                  Sign out
                </button>
              </div>
              <button
                type="button"
                onClick={() => handlePublish()}
                disabled={busy || !nameInput.trim()}
                className={PRIMARY_BUTTON}
              >
                <CloudUpload size={15} aria-hidden="true" />
                Publish
              </button>
            </div>
          </div>
        )}

        {step === 'building' && (
          <div className="space-y-4 py-3">
            <SitePreview
              title={projectName || 'Agent project'}
              pending
              pendingLabel={buildState === 'UPLOADING' ? 'Uploading…' : (BUILD_STATE_LABEL[buildState] || 'Building…')}
            >
              <span className="truncate text-sm font-medium text-slate-700">{displayUrl}</span>
            </SitePreview>
            <div className="flex items-center justify-center gap-2 text-sm text-slate-600">
              <Loader2 size={16} className="animate-spin text-indigo-600" aria-hidden="true" />
              <span>
                {buildState === 'UPLOADING'
                  ? `Uploading ${fileCount} ${fileCount === 1 ? 'file' : 'files'} to Vercel…`
                  : (BUILD_STATE_LABEL[buildState] || 'Building your deployment on Vercel…')}
              </span>
            </div>
          </div>
        )}

        {(step === 'manage' || step === 'done') && liveRecord && (
          <div className="space-y-4">
            {step === 'done' && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-200">
                <Check size={15} className="shrink-0" aria-hidden="true" />
                Your Live Agent project is live on Vercel!
              </div>
            )}

            <SitePreview title={projectName || 'Agent project'} live>
              <ConfirmedLink
                href={liveRecord.url}
                className="min-w-0 flex-1 truncate text-sm font-medium text-indigo-600 hover:underline"
              >
                {liveRecord.url}
              </ConfirmedLink>
              <CopyButton value={liveRecord.url} label="live URL" />
            </SitePreview>

            <div className="flex flex-wrap items-center gap-2">
              <ConfirmedLink
                href={liveRecord.url}
                className={`${PRIMARY_BUTTON} flex-1 justify-center`}
              >
                <ExternalLink size={14} aria-hidden="true" />
                Open site
              </ConfirmedLink>
              <button
                type="button"
                onClick={() => handlePublish(liveRecord.name)}
                disabled={busy}
                className={SECONDARY_BUTTON}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Update deployment
              </button>
            </div>

            {step === 'done' && (
              <div className="flex items-center gap-2 pt-1">
                <span className="text-xs font-medium text-slate-500">Share:</span>
                {shareLinks(liveRecord.url, projectName || 'My Live Agent app').map(({ id, label, href }) => (
                  <ConfirmedLink
                    key={id}
                    href={href}
                    aria-label={`Share on ${label}`}
                    title={`Share on ${label}`}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                  >
                    <ShareIcon id={id} />
                  </ConfirmedLink>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-xs text-slate-600">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => { setNameInput(suggestVercelName(projectName)); setStep('publish'); }}
                  disabled={busy}
                  className="font-medium text-slate-700 hover:underline"
                >
                  Publish to new project
                </button>
                {liveRecord.inspectorUrl && (
                  <ConfirmedLink href={liveRecord.inspectorUrl} className="inline-flex items-center gap-1 font-medium text-slate-700 hover:underline">
                    Vercel logs <ExternalLink size={11} aria-hidden="true" />
                  </ConfirmedLink>
                )}
              </div>

              {!confirmRemove ? (
                <button
                  type="button"
                  onClick={() => setConfirmRemove(true)}
                  disabled={busy}
                  className="inline-flex items-center gap-1 font-medium text-red-600 hover:underline"
                >
                  <Trash2 size={12} aria-hidden="true" />
                  Remove
                </button>
              ) : (
                <span className="inline-flex items-center gap-2">
                  <span className="text-red-700 font-semibold">Delete from Vercel?</span>
                  <button
                    type="button"
                    onClick={handleUnpublish}
                    disabled={busy}
                    className="font-semibold text-red-600 underline"
                  >
                    Yes, delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemove(false)}
                    disabled={busy}
                    className="text-slate-500 underline"
                  >
                    Cancel
                  </button>
                </span>
              )}
            </div>

            <div className="text-xs text-slate-500">
              Connected to Vercel as <span className="font-semibold text-slate-700">{accountLabel}</span>{' '}
              <button type="button" onClick={() => setSignOutOpen(true)} disabled={busy} className="ml-1 underline hover:text-slate-800">
                Sign out
              </button>
            </div>
          </div>
        )}
      </div>
      <SignOutConfirmModal
        open={signOutOpen}
        title="Sign out of Vercel?"
        description="Your Vercel token will be removed from this browser. Existing deployments stay online."
        busy={busy}
        zIndex={100}
        onClose={() => { if (!busy) setSignOutOpen(false); }}
        onConfirm={async () => {
          await handleSignOut();
          if (mounted.current) setSignOutOpen(false);
        }}
      />
    </Modal>
  );
}
