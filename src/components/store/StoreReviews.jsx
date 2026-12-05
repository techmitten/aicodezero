import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Loader2, LogIn } from 'lucide-react';
import { FIELD_CLASS, PRIMARY_BUTTON } from '../SettingControls';
import { StarPicker, StarRow } from './Stars';
import { fetchReviews, postReview } from '../../lib/store/reviews';
import { useStoreAuth } from '../../lib/store/authContext.js';
import { safeStorage } from '../../lib/config.js';
import { MAX_REVIEW_BODY, MAX_REVIEW_NAME } from '../../../electron/server/storeApi.js';

const NAME_KEY = 'aicodezero:store-review-name';
const readSavedName = () => {
  try {
    return safeStorage('local')?.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
};
const saveName = (name) => {
  try {
    safeStorage('local')?.setItem(NAME_KEY, name);
  } catch { /* storage blocked: the name just isn't remembered */ }
};

const formatDate = (value) => {
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

function Histogram({ histogram, count }) {
  return (
    <ul className="w-full max-w-xs space-y-1" aria-label="Ratings breakdown">
      {[5, 4, 3, 2, 1].map((stars) => {
        const n = histogram[stars - 1] || 0;
        const share = count ? (n / count) * 100 : 0;
        return (
          <li key={stars} className="flex items-center gap-2 text-xs text-slate-500">
            <span className="w-3 tabular-nums">{stars}</span>
            <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
              <span className="block h-full rounded-full bg-amber-400" style={{ width: `${share}%` }} />
            </span>
            <span className="w-6 text-right tabular-nums">{n}</span>
          </li>
        );
      })}
    </ul>
  );
}

function ReviewForm({ app, mine, onSaved }) {
  const { enabled, isLoaded, isSignedIn, userName, getToken, openSignIn } = useStoreAuth();
  const [name, setName] = useState(() => mine?.name || readSavedName() || userName);
  const [rating, setRating] = useState(mine?.rating || 0);
  const [body, setBody] = useState(mine?.body || '');
  // idle | sending | sent | error
  const [state, setState] = useState('idle');
  const [message, setMessage] = useState('');
  const abortRef = useRef(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  if (!isLoaded) {
    return (
      <div className="rounded-xl border border-slate-200 p-4 text-sm text-slate-500 dark:border-white/10">
        Checking sign-in…
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4 dark:border-white/10">
        <div>
          <h4 className="text-sm font-semibold text-slate-900">Write a review</h4>
          <p className="mt-0.5 text-xs text-slate-500">
            {enabled
              ? 'Sign in to leave a rating or review. Reviews are checked before appearing publicly.'
              : 'Sign-in is not configured on this server, so reviews cannot be submitted here.'}
          </p>
        </div>
        {enabled && (
          <button type="button" onClick={openSignIn} className={PRIMARY_BUTTON}>
            <LogIn size={15} aria-hidden="true" />
            Sign in to review
          </button>
        )}
      </div>
    );
  }

  const submit = async (event) => {
    event.preventDefault();
    if (!rating) {
      setState('error');
      setMessage('Choose a rating from 1 to 5 stars.');
      return;
    }
    if (!name.trim()) {
      setState('error');
      setMessage('Enter the name to show with your review.');
      return;
    }
    setState('sending');
    setMessage('');
    abortRef.current = new AbortController();
    let result;
    try {
      const token = await getToken();
      result = await postReview({ app, name: name.trim(), rating, body: body.trim() }, { token, signal: abortRef.current.signal });
    } catch {
      return;
    }
    if (!result.ok) {
      setState('error');
      setMessage(result.message);
      return;
    }
    saveName(name.trim());
    setState('sent');
    setMessage(mine ? 'Your updated review was submitted for approval.' : 'Thanks! Your review was submitted and is awaiting approval.');
    onSaved();
  };

  const sending = state === 'sending';
  return (
    <form onSubmit={submit} noValidate className="space-y-3 rounded-xl border border-slate-200 p-4 dark:border-white/10">
      <h4 className="text-sm font-semibold text-slate-900">{mine ? 'Edit your review' : 'Write a review'}</h4>
      {(mine?.hidden || mine?.status === 'rejected') && (
        <p className="text-xs text-slate-500">Your review wasn&rsquo;t approved and isn&rsquo;t shown to others.</p>
      )}
      {!mine?.hidden && mine?.status === 'pending' && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
          Your review is awaiting approval before it appears publicly.
        </p>
      )}
      <StarPicker value={rating} onChange={setRating} disabled={sending} name={`rating-${app}`} />
      <div className="space-y-1.5">
        <label htmlFor={`review-name-${app}`} className="block text-xs font-semibold text-slate-700">Name shown with your review</label>
        <input
          id={`review-name-${app}`}
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={MAX_REVIEW_NAME}
          autoComplete="nickname"
          disabled={sending}
          className={FIELD_CLASS}
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor={`review-body-${app}`} className="block text-xs font-semibold text-slate-700">
          Your review <span className="font-normal text-slate-500">(optional)</span>
        </label>
        <textarea
          id={`review-body-${app}`}
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={MAX_REVIEW_BODY}
          rows={3}
          disabled={sending}
          className={`${FIELD_CLASS} resize-y`}
        />
      </div>
      {message && (
        <p
          role={state === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-1.5 text-xs ${state === 'error' ? 'text-red-600' : 'text-emerald-600'}`}
        >
          {state === 'error'
            ? <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />
            : <CircleCheck size={14} className="mt-px shrink-0" aria-hidden="true" />}
          {message}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11px] leading-snug text-slate-500">Reviews are checked before they appear publicly. One review per app.</p>
        <button type="submit" disabled={sending} className={PRIMARY_BUTTON}>
          {sending ? 'Posting…' : mine ? 'Update review' : 'Post review'}
        </button>
      </div>
    </form>
  );
}

// Ratings and reviews on an app's page.
export default function StoreReviews({ app, onRatingChange }) {
  const { isLoaded, isSignedIn, userId, getToken } = useStoreAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!isLoaded) return undefined;
    const controller = new AbortController();
    Promise.resolve(isSignedIn ? getToken() : null)
      .then((token) => fetchReviews(app, { token, signal: controller.signal }))
      .then(
        (result) => {
          setData(result);
          setError('');
          onRatingChange?.({ average: result.average, count: result.count });
        },
        (err) => {
          if (!controller.signal.aborted) setError(err.message || 'Reviews can’t be loaded right now.');
        },
      );
    return () => controller.abort();
  }, [app, reload, onRatingChange, isLoaded, isSignedIn, userId, getToken]);

  return (
    <section aria-labelledby={`reviews-${app}`} className="space-y-4">
      <h3 id={`reviews-${app}`} className="text-base font-semibold text-slate-900">Ratings and reviews</h3>
      {error && !data && (
        <p role="alert" className="flex items-center gap-1.5 text-sm text-slate-500">
          <CircleAlert size={15} aria-hidden="true" /> {error}
        </p>
      )}
      {!error && !data && (
        <p className="flex items-center gap-1.5 text-sm text-slate-500">
          <Loader2 size={15} className="animate-spin" aria-hidden="true" /> Loading reviews…
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-wrap items-center gap-6">
            <div className="text-center">
              <p className="text-4xl font-semibold tabular-nums text-slate-900">{data.count ? data.average.toFixed(1) : '–'}</p>
              <StarRow value={data.average} size={14} className="mt-1" />
              <p className="mt-1 text-xs text-slate-500">{data.count ? `${data.count} review${data.count === 1 ? '' : 's'}` : 'No reviews yet'}</p>
            </div>
            <Histogram histogram={data.histogram} count={data.count} />
          </div>
          <ReviewForm key={data.mine?.id || 'new'} app={app} mine={data.mine} onSaved={() => setReload((n) => n + 1)} />
          {data.reviews.length > 0 && (
            <ul className="space-y-4">
              {data.reviews.map((review) => (
                <li key={review.id} className="border-b border-slate-100 pb-4 last:border-0 dark:border-white/6">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="text-sm font-semibold text-slate-900">{review.name}</span>
                    <StarRow value={review.rating} size={12} />
                    <span className="sr-only">{`${review.rating} out of 5 stars`}</span>
                    <span className="text-xs text-slate-500">{formatDate(review.createdAt)}</span>
                  </div>
                  {review.body && <p className="mt-1.5 whitespace-pre-line wrap-break-word text-sm leading-relaxed text-slate-600">{review.body}</p>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

