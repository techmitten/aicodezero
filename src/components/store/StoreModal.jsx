import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Search, ShieldCheck, Sparkles, X } from 'lucide-react';
import Modal from '../Modal';
import StoreSubmitModal from './StoreSubmitModal';
import StoreReviewModerationModal from './StoreReviewModerationModal';
import StoreAppDetail, { AppIcon, ICON_BTN } from './StoreAppDetail';
import { filterEntries } from '../../lib/store/catalog';
import { BUNDLED_CATALOG, loadCatalog } from '../../lib/store/loadCatalog';
import { fetchRatings } from '../../lib/store/reviews';

const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'app', label: 'Apps' },
  { key: 'game', label: 'Games' },
];

// Browsing shows only each app's icon and name, like a phone's app store;
// everything else is on the app's page.
function StoreCard({ entry, onOpen }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="group flex w-full flex-col items-center gap-2 rounded-2xl p-2 text-center transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 dark:hover:bg-white/5"
      >
        <AppIcon entry={entry} size={72} className="shadow-sm transition-transform duration-200 group-hover:-translate-y-0.5" />
        <span className="line-clamp-2 w-full text-[13px] font-medium leading-tight text-slate-800">{entry.name}</span>
      </button>
    </li>
  );
}

// The App Store, opened from the side rail: approved apps built with
// AI Code Zero, each with its own page, reviews, and Install (as a PWA).
export default function StoreModal({ onClose }) {
  const [entries, setEntries] = useState(BUNDLED_CATALOG);
  const [ratings, setRatings] = useState({});
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [activeSlug, setActiveSlug] = useState(null);
  const [isSubmitOpen, setIsSubmitOpen] = useState(false);
  const [isModerationOpen, setIsModerationOpen] = useState(false);

  const refreshRatings = useCallback((signal) => fetchRatings({ signal }).then((result) => setRatings(result)), []);

  useEffect(() => {
    let cancelled = false;
    loadCatalog().then((result) => { if (!cancelled) setEntries(result.entries); });
    const controller = new AbortController();
    fetchRatings({ signal: controller.signal }).then((result) => { if (!cancelled) setRatings(result); });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, []);

  const active = entries.find((entry) => entry.slug === activeSlug) || null;

  // Escape backs out one layer: the app's page, then the store. The submit
  // dialog handles its own Escape (capture phase).
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      if (active) setActiveSlug(null);
      else onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active, onClose]);

  const updateRating = useCallback((slug, rating) => {
    setRatings((current) => {
      const before = current[slug];
      if (before?.average === rating.average && before?.count === rating.count) return current;
      return { ...current, [slug]: rating };
    });
  }, []);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map(({ key }) => [
    key, key === 'all' ? entries.length : entries.filter((entry) => entry.kind === key).length,
  ])), [entries]);
  const visible = filterEntries(entries, { kind: filter, query });

  let body;
  if (active) {
    body = (
      <StoreAppDetail
        entry={active}
        rating={ratings[active.slug]}
        onRatingChange={updateRating}
        onBack={() => setActiveSlug(null)}
        onClose={onClose}
      />
    );
  } else {
    body = (
      <>
        <div className="flex shrink-0 items-start justify-between gap-4 px-5 pt-5 pb-4 sm:px-6 sm:pt-6">
          <div className="min-w-0">
            <p className="mb-1.5 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.12em] text-indigo-600">
              <Sparkles size={13} aria-hidden="true" />
              Built with AI Code Zero
            </p>
            <h2 id="store-modal-title" className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl">App Store</h2>
            <p className="mt-1 text-sm text-slate-500">Apps and games made with AI Code Zero. Install one on your device.</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setIsSubmitOpen(true)}
              className="brand-fill-text hidden h-9 items-center gap-1.5 rounded-lg bg-brand px-3.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 sm:inline-flex"
            >
              <Plus size={16} aria-hidden="true" />
              Submit
            </button>
            <button
              type="button"
              onClick={() => setIsModerationOpen(true)}
              aria-label="Moderate reviews"
              title="Moderate reviews"
              className={`${ICON_BTN} -mt-1`}
            >
              <ShieldCheck size={18} aria-hidden="true" />
            </button>
            <button type="button" onClick={onClose} aria-label="Close" className={`${ICON_BTN} -mr-1.5 -mt-1`}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex shrink-0 flex-col gap-3 border-b border-slate-200 px-5 pb-4 sm:flex-row sm:items-center sm:px-6 dark:border-white/10">
          <div role="tablist" aria-label="Filter by type" className="inline-flex w-fit max-w-full overflow-x-auto rounded-lg bg-slate-100 p-0.5 dark:bg-black/30 dark:ring-1 dark:ring-white/10">
            {FILTERS.filter(({ key }) => counts[key] > 0).map(({ key, label }) => {
              const selected = filter === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setFilter(key)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 ${selected
                      ? 'bg-surface text-slate-900 shadow-sm dark:bg-white/12 dark:text-white dark:shadow-none'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-white'
                    }`}
                >
                  {label}
                  <span className={`text-[11px] tabular-nums ${selected ? 'text-slate-500 dark:text-white/60' : 'text-slate-400 dark:text-slate-500'}`}>{counts[key]}</span>
                </button>
              );
            })}
          </div>
          <label className="relative sm:ml-auto sm:w-64">
            <span className="sr-only">Search the App Store</span>
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search apps"
              className="h-9 w-full rounded-lg border border-slate-300 bg-transparent pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 dark:border-white/15"
            />
          </label>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
          {visible.length === 0 && (
            <p className="px-6 pt-10 text-center text-sm text-slate-500">No apps match &ldquo;{query.trim()}&rdquo;.</p>
          )}
          <ul className="grid grid-cols-3 gap-x-2 gap-y-4 p-4 min-[480px]:grid-cols-4 sm:grid-cols-5 sm:p-6 md:grid-cols-6 lg:grid-cols-8">
            {visible.map((entry) => (
              <StoreCard key={entry.slug} entry={entry} onOpen={() => setActiveSlug(entry.slug)} />
            ))}
            <li>
              <button
                type="button"
                onClick={() => setIsSubmitOpen(true)}
                className="group flex w-full flex-col items-center gap-2 rounded-2xl p-2 text-center transition-colors hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 dark:hover:bg-white/5"
              >
                <span className="flex h-18 w-18 items-center justify-center rounded-[22%] border-2 border-dashed border-slate-300 text-slate-500 transition-colors group-hover:border-indigo-400 group-hover:text-indigo-600 dark:border-white/20" aria-hidden="true">
                  <Plus size={26} />
                </span>
                <span className="line-clamp-2 w-full text-[13px] font-medium leading-tight text-slate-800">Submit your app</span>
              </button>
            </li>
          </ul>
        </div>
      </>
    );
  }

  return (
    <>
      <Modal
        zIndex={60}
        scrimClass="fixed inset-0 bg-scrim backdrop-blur-sm flex items-center justify-center p-2 sm:p-6 animate-fade-in"
        cardClass="store-modal-card w-full max-w-6xl bg-surface rounded-2xl border border-slate-200 shadow-2xl dark:bg-[#17171c] dark:border-white/12 dark:shadow-[0_24px_64px_-16px_rgb(0_0_0/0.9)] overflow-clip flex flex-col h-[calc(100dvh-1rem)] sm:h-[min(900px,92vh)] animate-scale-in"
        cardProps={{ role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'store-modal-title' }}
      >
        {body}
      </Modal>
      {isSubmitOpen && <StoreSubmitModal onClose={() => setIsSubmitOpen(false)} />}
      {isModerationOpen && (
        <StoreReviewModerationModal
          entries={entries}
          onClose={() => setIsModerationOpen(false)}
          onChanged={() => { refreshRatings(); }}
        />
      )}
    </>
  );
}
