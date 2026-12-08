import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UserProfile } from '@clerk/react';
import {
  ArrowLeft,
  Bot,
  CircleAlert,
  CircleCheck,
  CloudUpload,
  Loader2,
  LogIn,
  LogOut,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Star,
  Trash2,
  TriangleAlert,
  Unplug,
  UserPlus,
} from 'lucide-react';
import '../styles/app/account-page.css';
import { useStoreAuth } from '../lib/store/authContext';
import { driveSync } from '../lib/googleDrive';
import { logError } from '../lib/errorLog';
import useDriveSyncStatus from '../hooks/useDriveSyncStatus';
import ConfirmModal from './ConfirmModal';
import SignOutConfirmModal from './SignOutConfirmModal';

const ACCOUNT_BENEFITS = [
  {
    Icon: Bot,
    title: 'Live Agent sandbox',
    description: 'Run code, install packages, and build files in a private cloud Linux computer tied to your account.',
  },
  {
    Icon: Star,
    title: 'App Store reviews',
    description: 'Rate and review published apps in the AI Code Zero App Store.',
  },
  {
    Icon: ShieldCheck,
    title: 'Profile & security controls',
    description: 'Update your avatar, email, password, connected accounts, and active sessions at any time.',
  },
];

function isReverificationCancelled(err) {
  const code = err?.code || err?.errors?.[0]?.code || '';
  const msg = String(err?.message || '').toLowerCase();
  return code === 'reverification_cancelled' || msg.includes('cancel');
}

function formatDriveSyncTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function GoogleDriveSyncSection({ embedded = false }) {
  const status = useDriveSyncStatus();
  const [busyAction, setBusyAction] = useState('');
  const [error, setError] = useState('');
  const connected = status.state !== 'off';
  const busy = Boolean(busyAction);

  const run = (actionName, task, label) => async () => {
    setBusyAction(actionName);
    setError('');
    try {
      await task();
    } catch (err) {
      logError(`Could not ${label} Google Drive`, err);
      setError(err?.message || `Could not ${label} Google Drive.`);
    } finally {
      setBusyAction('');
    }
  };

  const statusLine = error ? { kind: 'error', text: error }
    : status.state === 'syncing' ? { kind: 'busy', text: 'Syncing…' }
      : status.state === 'paused' ? { kind: 'paused', text: 'Paused: your Google sign-in expired. Reconnect to keep syncing.' }
        : status.state === 'error' ? { kind: 'error', text: status.message || 'The last sync failed. It will try again with your next change.' }
          : status.state === 'idle' && status.lastSyncedAt ? { kind: 'ok', text: `Last synced ${formatDriveSyncTime(status.lastSyncedAt)}.` }
            : null;

  return (
    <section
      className={embedded
        ? 'space-y-4'
        : 'flex flex-col gap-4 border-t border-(--sc-line) pt-4 sm:flex-row sm:items-center sm:justify-between'}
      aria-label="Google Drive sync"
    >
      <div className="min-w-0 space-y-1">
        <h2 className="text-base font-bold studio-text-strong">Google Drive sync</h2>
        <p className="text-sm leading-relaxed studio-text-muted">
          {connected ? (
            <>
              Syncing with <strong className="font-semibold studio-text-strong">{driveSync.email || 'your Google Drive'}</strong>. Disconnecting stops syncing; the files already in Drive stay there.
            </>
          ) : (
            'Keep a copy of your projects in an “AI Code Zero” folder in your Google Drive, and open them in any browser you connect.'
          )}
        </p>
        {statusLine && (
          <p
            role={statusLine.kind === 'error' ? 'alert' : 'status'}
            className={`inline-flex items-center gap-1.5 text-xs ${
              statusLine.kind === 'error'
                ? 'text-red-400'
                : statusLine.kind === 'ok'
                  ? 'text-emerald-500'
                  : statusLine.kind === 'paused'
                    ? 'text-amber-500'
                    : 'studio-text-muted'
            }`}
          >
            {statusLine.kind === 'busy' && <Loader2 size={14} className="animate-spin shrink-0" aria-hidden="true" />}
            {statusLine.kind === 'ok' && <CircleCheck size={14} className="shrink-0" aria-hidden="true" />}
            {statusLine.kind === 'error' && <CircleAlert size={14} className="shrink-0" aria-hidden="true" />}
            {statusLine.kind === 'paused' && <PauseCircle size={14} className="shrink-0" aria-hidden="true" />}
            <span>{statusLine.text}</span>
          </p>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2.5">
        {!connected ? (
          <button
            type="button"
            onClick={run('connect', () => driveSync.connect(), 'connect')}
            disabled={busy}
            className="studio-focus account-page-primary-btn"
          >
            {busyAction === 'connect'
              ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              : <CloudUpload size={15} aria-hidden="true" />}
            {busyAction === 'connect' ? 'Connecting…' : 'Connect Google Drive'}
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={run('reconnect', () => driveSync.reconnect(), 'reconnect')}
              disabled={busy || status.state === 'syncing'}
              className={status.state === 'paused'
                ? 'studio-focus account-page-primary-btn'
                : 'studio-ghost-btn studio-focus account-page-secondary-btn'}
            >
              {busyAction === 'reconnect'
                ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                : <RefreshCw size={15} aria-hidden="true" />}
              {busyAction === 'reconnect' ? 'Reconnecting…' : 'Reconnect'}
            </button>
            {status.state !== 'paused' && (
              <button
                type="button"
                onClick={run('sync', () => driveSync.syncNow(), 'sync with')}
                disabled={busy || status.state === 'syncing'}
                className="studio-ghost-btn studio-focus account-page-secondary-btn"
              >
                {busyAction === 'sync'
                  ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  : <RefreshCw size={15} aria-hidden="true" />}
                {busyAction === 'sync' ? 'Syncing…' : 'Sync now'}
              </button>
            )}
            <button
              type="button"
              onClick={run('disconnect', () => driveSync.disconnect(), 'disconnect')}
              disabled={busy}
              className="studio-ghost-btn studio-focus account-page-secondary-btn"
            >
              {busyAction === 'disconnect'
                ? <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                : <Unplug size={15} aria-hidden="true" />}
              {busyAction === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

// Account page opened from the bottom of HeroSidebar (both desktop rail and
// mobile menu). Embeds Clerk's <UserProfile /> when signed in and provides
// quick sign-in, sign-up and sign-out. Account deletion is a custom
// "Danger zone" tab inside <UserProfile />.
export default function AccountPage({ onBack, theme = 'dark', deleteRequestId = 0 }) {
  const auth = useStoreAuth();
  const [signingOut, setSigningOut] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState('');
  const handledDeleteReqRef = useRef(0);

  useEffect(() => {
    if (deleteRequestId > 0 && deleteRequestId !== handledDeleteReqRef.current && auth.isSignedIn) {
      handledDeleteReqRef.current = deleteRequestId;
      setActionError('');
      setDeleteConfirmText('');
      setDeleteOpen(true);
    }
  }, [deleteRequestId, auth.isSignedIn]);

  const clerkAppearance = useMemo(() => {
    const isLight = theme === 'light';
    return {
      variables: isLight
        ? {
          colorBackground: '#ffffff',
          colorInputBackground: '#f8fafc',
          colorText: '#0b1220',
          colorTextSecondary: 'rgba(11, 18, 32, 0.72)',
          colorInputText: '#0b1220',
          colorPrimary: '#d9472f',
          colorDanger: '#dc2626',
          borderRadius: '0.875rem',
        }
        : {
          colorBackground: '#111113',
          colorInputBackground: '#18181b',
          colorText: '#ffffff',
          colorTextSecondary: 'rgba(255, 255, 255, 0.72)',
          colorInputText: '#ffffff',
          colorPrimary: '#ec6452',
          colorDanger: '#ef4444',
          colorNeutral: '#ffffff',
          borderRadius: '0.875rem',
        },
      elements: {
        rootBox: { width: '100%', maxWidth: '100%' },
        // Clerk gives the card a fixed tall height (about 50rem), which left a
        // screenful of empty space under the short Profile tab. Let it fit its
        // content; the page itself scrolls when a tab (Security) runs longer.
        cardBox: { width: '100%', maxWidth: '100%', height: 'auto', minHeight: '22rem', boxShadow: 'none', border: 'none' },
        // Deleting lives on our Danger zone tab (with its type-DELETE check),
        // so hide Clerk's own Delete account row on the Security tab.
        profileSection__danger: { display: 'none' },
      },
    };
  }, [theme]);

  const [signOutOpen, setSignOutOpen] = useState(false);
  const handleSignOut = async () => {
    setActionError('');
    setSigningOut(true);
    try {
      await auth.signOut();
      setSignOutOpen(false);
    } catch (err) {
      setActionError(err?.message || 'Could not sign out. Please try again.');
    } finally {
      setSigningOut(false);
    }
  };

  const openDeleteModal = () => {
    setActionError('');
    setDeleteConfirmText('');
    setDeleteOpen(true);
  };

  const closeDeleteModal = () => {
    if (deleting) return;
    setDeleteOpen(false);
    setDeleteConfirmText('');
  };

  const handleDeleteAccount = async () => {
    setActionError('');
    setDeleting(true);
    try {
      await auth.deleteAccount();
      setDeleteOpen(false);
      setDeleteConfirmText('');
    } catch (err) {
      if (!isReverificationCancelled(err)) {
        setActionError(err?.errors?.[0]?.longMessage || err?.message || 'Could not delete your account. Please try again.');
      }
      setDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  const showDriveCard = driveSync.available();

  return (
    <main id="account-page" className="account-page mx-auto w-full max-w-4xl flex-1 px-4 sm:px-6 md:px-10" aria-labelledby="account-page-title">
      <button type="button" onClick={onBack} className="studio-nav-link studio-focus account-page-back">
        <ArrowLeft size={16} aria-hidden="true" /> Back
      </button>

      <header className="account-page-header flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <span className="studio-eyebrow">
            <span className="studio-eyebrow-dot" aria-hidden="true" />
            {auth.isSignedIn ? 'Account · Signed in' : 'Account'}
          </span>
          <h1 id="account-page-title" className="studio-text-strong">
            Your <span>account.</span>
          </h1>
          <p className="studio-text-muted">
            {auth.isSignedIn
              ? 'Manage your profile, connected sign-in methods, security settings, and active sessions.'
              : 'Sign in with Clerk to manage your profile, use Live Agent, and rate apps in the App Store.'}
          </p>
        </div>

        {auth.enabled && auth.isLoaded && auth.isSignedIn && (
          <div className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => setSignOutOpen(true)}
              disabled={signingOut}
              className="studio-ghost-btn studio-focus account-page-secondary-btn"
            >
              {signingOut ? (
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              ) : (
                <LogOut size={15} aria-hidden="true" />
              )}
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        )}
      </header>

      {!auth.enabled ? (
        <section className="account-page-card space-y-4" aria-label="Account unavailable">
          <p className="text-sm studio-text-muted">
            Clerk authentication is not configured on this build. Add a Clerk publishable key to enable sign-in and account management.
          </p>
          <div>
            <button type="button" onClick={onBack} className="studio-focus account-page-primary-btn">
              Back to studio
            </button>
          </div>
          {showDriveCard && <GoogleDriveSyncSection />}
        </section>
      ) : !auth.isLoaded ? (
        <section className="account-page-card flex items-center justify-center gap-3 py-12" aria-label="Loading account">
          <Loader2 size={20} className="animate-spin studio-text-muted" aria-hidden="true" />
          <span className="text-sm font-medium studio-text-muted">Loading your account…</span>
        </section>
      ) : !auth.isSignedIn ? (
        <section className="account-page-card space-y-6" aria-label="Sign in to your account">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={auth.openSignIn} className="studio-focus account-page-primary-btn">
              <LogIn size={16} aria-hidden="true" />
              Sign in
            </button>
            <button type="button" onClick={auth.openSignUp} className="studio-ghost-btn studio-focus account-page-secondary-btn">
              <UserPlus size={16} aria-hidden="true" />
              Create account
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {ACCOUNT_BENEFITS.map(({ Icon, title, description }) => (
              <div key={title} className="account-page-feature">
                <Icon size={18} className="mt-0.5 shrink-0 studio-text-strong" aria-hidden="true" />
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold studio-text-strong">{title}</h2>
                  <p className="mt-1 text-xs leading-relaxed studio-text-muted">{description}</p>
                </div>
              </div>
            ))}
          </div>
          {showDriveCard && <GoogleDriveSyncSection />}
        </section>
      ) : (
        <div className="space-y-4">
          {actionError && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-400">
              <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{actionError}</span>
            </p>
          )}

          <section className="account-page-clerk-wrap" aria-label="Account and security settings">
            <UserProfile routing="virtual" appearance={clerkAppearance}>
              <UserProfile.Page label="profile" />
              <UserProfile.Page label="security" />
              {showDriveCard && (
                <UserProfile.Page label="Google Drive" url="google-drive" labelIcon={<CloudUpload size={16} />}>
                  <GoogleDriveSyncSection embedded />
                </UserProfile.Page>
              )}
              <UserProfile.Page label="Danger zone" url="danger-zone" labelIcon={<TriangleAlert size={16} />}>
                <section className="account-page-danger-card" aria-label="Danger zone">
                  <h2 className="text-base font-bold text-red-500">Delete account</h2>
                  <p className="mt-1 text-sm leading-relaxed studio-text-muted">
                    Permanently delete your Clerk account and sign out immediately. Projects saved locally on this device are not deleted.
                  </p>
                  <button
                    type="button"
                    onClick={openDeleteModal}
                    disabled={deleting}
                    className="studio-focus account-page-danger-btn mt-4"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    Delete account
                  </button>
                </section>
              </UserProfile.Page>
            </UserProfile>
          </section>

        </div>
      )}

      {deleteOpen && createPortal(
        <ConfirmModal
          title="Delete your account?"
          subtitle="This action is permanent and cannot be undone."
          onClose={closeDeleteModal}
          onConfirm={handleDeleteAccount}
          confirmLabel="Delete account"
          busyLabel="Deleting…"
          busy={deleting}
          confirmDisabled={deleteConfirmText.trim().toUpperCase() !== 'DELETE'}
          confirmClass="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          icon={Trash2}
          zIndex={90}
        >
          <p className="text-sm text-slate-600">
            Your Clerk account{auth.userEmail ? ` (${auth.userEmail})` : ''} and its active sessions will be permanently deleted. Projects saved locally on this device will remain untouched.
          </p>
          <div className="space-y-1.5">
            <label htmlFor="account-delete-confirm" className="block text-xs font-semibold text-slate-700">
              Type <span className="font-mono font-bold">DELETE</span> to confirm
            </label>
            <input
              id="account-delete-confirm"
              type="text"
              value={deleteConfirmText}
              onChange={(event) => setDeleteConfirmText(event.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-red-500 focus:outline-none dark:border-white/15 dark:bg-white/5 dark:text-white"
            />
          </div>
        </ConfirmModal>,
        document.body,
      )}

      <SignOutConfirmModal
        open={signOutOpen}
        busy={signingOut}
        onClose={() => { if (!signingOut) setSignOutOpen(false); }}
        onConfirm={handleSignOut}
      />
    </main>
  );
}
