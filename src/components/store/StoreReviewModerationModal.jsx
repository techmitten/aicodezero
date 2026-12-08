import { useCallback, useEffect, useState } from 'react';
import { Check, CircleAlert, Loader2, LogIn, LogOut, ShieldCheck, Trash2, X } from 'lucide-react';
import Modal from '../Modal';
import { PRIMARY_BUTTON } from '../SettingControls';
import SignOutConfirmModal from '../SignOutConfirmModal';
import { StarRow } from './Stars';
import { fetchAdminReviews, moderateAdminReview } from '../../lib/store/reviews';
import { useStoreAuth } from '../../lib/store/authContext.js';

const TABS = [
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all', label: 'All' },
];

const STATUS_BADGE = {
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-200',
  approved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200',
  rejected: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300',
};

const formatDate = (value) => {
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

export default function StoreReviewModerationModal({ entries, onClose, onChanged }) {
  const { enabled, isLoaded, isSignedIn, userId, getToken, openSignIn, signOut } = useStoreAuth();
  const [status, setStatus] = useState('pending');
  const [reviews, setReviews] = useState([]);
  const [counts, setCounts] = useState({ pending: 0, approved: 0, rejected: 0 });
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState('');
  const [signOutOpen, setSignOutOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const confirmSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signOut();
      setSignOutOpen(false);
    } finally {
      setSigningOut(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const load = useCallback(async (tab, signal) => {
    setLoading(true);
    setError('');
    setForbidden(false);
    try {
      const token = await getToken();
      const result = await fetchAdminReviews({ token, status: tab, signal });
      setReviews(result.reviews);
      setCounts(result.counts);
    } catch (err) {
      if (signal?.aborted) return;
      if (err.status === 403) setForbidden(true);
      if (err.status === 401 && isSignedIn) {
        setError('Your Clerk session token could not be verified by the server. Check that CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY / CLERK_JWT_KEY belong to the same Clerk instance.');
      } else {
        setError(err.message || 'Could not load reviews.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [getToken, isSignedIn]);

  useEffect(() => {
    if (!isLoaded || !isSignedIn) return undefined;
    const controller = new AbortController();
    load(status, controller.signal);
    return () => controller.abort();
  }, [isLoaded, isSignedIn, userId, status, load]);

  const act = async (id, action) => {
    setBusyId(id);
    setError('');
    try {
      const token = await getToken();
      await moderateAdminReview({ token, id, action });
      await load(status);
      onChanged?.();
    } catch (err) {
      setError(err.message || 'Could not update review.');
    } finally {
      setBusyId(null);
    }
  };

  const nameForSlug = (slug) => entries.find((entry) => entry.slug === slug)?.name || slug;

  return (
    <Modal
      zIndex={70}
      scrimClass="fixed inset-0 bg-scrim backdrop-blur-sm flex items-center justify-center p-2 sm:p-6 animate-fade-in"
      cardClass="w-full max-w-3xl bg-surface rounded-2xl border border-slate-200 shadow-2xl dark:bg-[#17171c] dark:border-white/12 overflow-clip flex flex-col max-h-[calc(100dvh-1rem)] sm:max-h-[85vh] animate-scale-in"
      cardProps={{ role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'store-moderation-title' }}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
        <div className="flex items-center gap-2.5">
          <ShieldCheck size={18} className="text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
          <h2 id="store-moderation-title" className="text-base font-semibold text-slate-900">Review Moderation</h2>
        </div>
        <div className="flex items-center gap-2">
          {isSignedIn && (
            <button
              type="button"
              onClick={() => setSignOutOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/8"
            >
              <LogOut size={13} aria-hidden="true" />
              Sign out
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/8 dark:hover:text-white"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      {!isLoaded ? (
        <p className="flex items-center gap-2 p-6 text-sm text-slate-500">
          <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Checking sign-in…
        </p>
      ) : !isSignedIn ? (
        <div className="space-y-4 p-5 sm:p-6">
          <p className="text-sm text-slate-600">
            {enabled
              ? 'Sign in with an admin Clerk account to approve or reject pending App Store reviews.'
              : 'Clerk authentication is not configured on this build.'}
          </p>
          {enabled && (
            <div className="flex justify-end">
              <button type="button" onClick={openSignIn} className={PRIMARY_BUTTON}>
                <LogIn size={15} aria-hidden="true" />
                Sign in with Clerk
              </button>
            </div>
          )}
        </div>
      ) : forbidden ? (
        <div className="space-y-3 p-5 sm:p-6">
          <p role="alert" className="flex items-start gap-2 text-sm text-red-600">
            <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{error || 'You do not have permission to moderate reviews.'}</span>
          </p>
          {userId && (
            <p className="text-xs text-slate-500">
              Signed in as <code className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-white/10">{userId}</code>. Add this ID to <code className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-white/10">STORE_ADMIN_USER_IDS</code> (or assign the <code className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-white/10">org:admin</code> role) to grant moderation access.
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-5 py-3 dark:border-white/10">
            <div role="tablist" aria-label="Review status" className="inline-flex rounded-lg bg-slate-100 p-0.5 dark:bg-black/30 dark:ring-1 dark:ring-white/10">
              {TABS.map(({ key, label }) => {
                const selected = status === key;
                const count = key === 'all' ? counts.pending + counts.approved + counts.rejected : counts[key] ?? 0;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setStatus(key)}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
                      selected
                        ? 'bg-surface text-slate-900 shadow-sm dark:bg-white/12 dark:text-white'
                        : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                    }`}
                  >
                    {label}
                    <span className="text-[11px] tabular-nums opacity-70">{count}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5 custom-scrollbar">
            {error && (
              <p role="alert" className="mb-4 flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300">
                <CircleAlert size={14} className="shrink-0" aria-hidden="true" /> {error}
              </p>
            )}
            {loading && reviews.length === 0 ? (
              <p className="flex items-center gap-2 py-8 text-sm text-slate-500">
                <Loader2 size={16} className="animate-spin" aria-hidden="true" /> Loading reviews…
              </p>
            ) : reviews.length === 0 ? (
              <p className="py-10 text-center text-sm text-slate-500">
                {status === 'pending' ? 'No pending reviews to approve.' : 'No reviews in this view.'}
              </p>
            ) : (
              <ul className="space-y-3">
                {reviews.map((review) => {
                  const busy = busyId === review.id;
                  return (
                    <li key={review.id} className="rounded-xl border border-slate-200 p-4 dark:border-white/10">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">{review.name}</span>
                            <StarRow value={review.rating} size={12} />
                            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${STATUS_BADGE[review.status] || STATUS_BADGE.pending}`}>
                              {review.status}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500">
                            {nameForSlug(review.app)} · {formatDate(review.updatedAt || review.createdAt)}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {review.status !== 'approved' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => act(review.id, 'approve')}
                              className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                            >
                              <Check size={14} aria-hidden="true" /> Approve
                            </button>
                          )}
                          {review.status !== 'rejected' && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => act(review.id, 'reject')}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/8"
                            >
                              <X size={14} aria-hidden="true" /> Reject
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => act(review.id, 'delete')}
                            aria-label={`Delete review by ${review.name}`}
                            title="Delete review"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-red-50 hover:text-red-600 disabled:opacity-50 dark:hover:bg-red-500/10 dark:hover:text-red-300"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      {review.body && (
                        <p className="mt-2 whitespace-pre-line wrap-break-word text-sm leading-relaxed text-slate-700 dark:text-slate-300">{review.body}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
      <SignOutConfirmModal
        open={signOutOpen}
        busy={signingOut}
        zIndex={100}
        onClose={() => { if (!signingOut) setSignOutOpen(false); }}
        onConfirm={confirmSignOut}
      />
    </Modal>
  );
}
