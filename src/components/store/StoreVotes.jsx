import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Loader2, ThumbsDown, ThumbsUp } from 'lucide-react';
import { fetchVotes, postVote } from '../../lib/store/votes';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "👍 12 · 👎 3", or nothing before the first vote.
export function VoteSummary({ rating, className = '' }) {
  if (!rating || (!rating.up && !rating.down)) return null;
  return (
    <span className={`inline-flex items-center gap-2.5 text-xs text-slate-500 ${className}`}>
      <span className="inline-flex items-center gap-1" aria-hidden="true"><ThumbsUp size={13} /> <span className="tabular-nums">{rating.up}</span></span>
      <span className="inline-flex items-center gap-1" aria-hidden="true"><ThumbsDown size={13} /> <span className="tabular-nums">{rating.down}</span></span>
      <span className="sr-only">{`${plural(rating.up, 'up vote')}, ${plural(rating.down, 'down vote')}`}</span>
    </span>
  );
}

const VOTE_BUTTON = 'inline-flex h-10 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 disabled:opacity-60';
const IDLE = 'border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-white/12 dark:hover:bg-white/6';
const UP_ON = 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300';
const DOWN_ON = 'border-red-400 bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-300';

// Thumbs up or down on an app's page. No sign-in, no text, shown right away;
// clicking your current vote again takes it back.
export default function StoreVotes({ app, onRatingChange }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const abortRef = useRef(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    fetchVotes(app, { signal: controller.signal }).then(
      (result) => {
        setData(result);
        setError('');
        onRatingChange?.({ up: result.up, down: result.down });
      },
      (err) => {
        if (!controller.signal.aborted) setError(err.message || 'Votes can’t be loaded right now.');
      },
    );
    return () => controller.abort();
  }, [app, onRatingChange]);

  const cast = async (value) => {
    if (!data || sending) return;
    const next = data.mine === value ? 0 : value;
    setSending(true);
    setError('');
    abortRef.current = new AbortController();
    let result;
    try {
      result = await postVote(app, next, { signal: abortRef.current.signal });
    } catch {
      return;
    }
    setSending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setData({ up: result.up, down: result.down, mine: result.mine });
    onRatingChange?.({ up: result.up, down: result.down });
  };

  return (
    <section aria-labelledby={`votes-${app}`} className="space-y-3">
      <h3 id={`votes-${app}`} className="text-base font-semibold text-slate-900">Do you like it?</h3>
      {!data && !error && (
        <p className="flex items-center gap-1.5 text-sm text-slate-500">
          <Loader2 size={15} className="animate-spin" aria-hidden="true" /> Loading votes…
        </p>
      )}
      {data && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => cast(1)}
            disabled={sending}
            aria-pressed={data.mine === 1}
            aria-label={`Vote up (${plural(data.up, 'up vote')})`}
            className={`${VOTE_BUTTON} ${data.mine === 1 ? UP_ON : IDLE}`}
          >
            <ThumbsUp size={16} aria-hidden="true" className={data.mine === 1 ? 'fill-current' : ''} />
            <span className="tabular-nums">{data.up}</span>
          </button>
          <button
            type="button"
            onClick={() => cast(-1)}
            disabled={sending}
            aria-pressed={data.mine === -1}
            aria-label={`Vote down (${plural(data.down, 'down vote')})`}
            className={`${VOTE_BUTTON} ${data.mine === -1 ? DOWN_ON : IDLE}`}
          >
            <ThumbsDown size={16} aria-hidden="true" className={data.mine === -1 ? 'fill-current' : ''} />
            <span className="tabular-nums">{data.down}</span>
          </button>
          <p className="text-xs text-slate-500">
            {data.mine ? 'Thanks for voting. Click your vote again to take it back.' : 'One vote per app. No sign-in needed.'}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="flex items-center gap-1.5 text-sm text-red-600">
          <CircleAlert size={15} aria-hidden="true" /> {error}
        </p>
      )}
    </section>
  );
}
