import { useCallback, useState } from 'react';
import { ArrowLeft, Check, CircleAlert, Download, X } from 'lucide-react';
import StoreReviews from './StoreReviews';
import { RatingSummary } from './Stars';
import { installApp } from '../../lib/store/install';
import { isDesktop } from '../../lib/desktop';
import { isAndroidApp } from '../../lib/saveFile';

export const ICON_BTN = 'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 dark:hover:bg-white/[0.08] dark:hover:text-white';
const PRIMARY = 'brand-fill-text inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-brand px-5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400/60 disabled:opacity-60';
const KIND_LABEL = { app: 'App', game: 'Game' };

// Inside the desktop or Android app, "Install" hands over to the browser.
const opensInBrowser = () => isDesktop || isAndroidApp();

export function AppIcon({ entry, size = 56, className = '' }) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[22%] ring-1 ring-slate-200 dark:ring-white/10 ${className}`}
      style={{ width: size, height: size, backgroundColor: entry.background }}
      aria-hidden="true"
    >
      {failed ? (
        <span className="text-lg font-bold text-white mix-blend-difference">{entry.name.slice(0, 1)}</span>
      ) : (
        <img src={entry.icon} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setFailed(true)} className="h-full w-full object-cover" />
      )}
    </span>
  );
}

function InstallButton({ entry }) {
  // idle | opening | opened
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');
  const install = async () => {
    setState('opening');
    setError('');
    try {
      await installApp(entry);
      setState('opened');
    } catch {
      setState('idle');
      setError('The app couldn’t be opened. Check your connection and try again.');
    }
  };
  const note = state === 'opened'
    ? 'Finish installing in the browser window that opened.'
    : opensInBrowser() ? 'Opens in your browser to install.' : 'Opens the app with an install dialog.';
  return (
    <div className="flex flex-col gap-1">
      <button type="button" onClick={install} disabled={state === 'opening'} className={PRIMARY}>
        <Download size={16} aria-hidden="true" />
        Install
      </button>
      {(note || error) && (
        <p role={error ? 'alert' : 'status'} className={`max-w-[15rem] text-[11px] leading-snug ${error ? 'text-red-600' : 'text-slate-500'}`}>
          {error && <CircleAlert size={12} className="mr-1 inline" aria-hidden="true" />}
          {error || note}
        </p>
      )}
    </div>
  );
}

// An app's page: what it is, install, screenshots, reviews.
export default function StoreAppDetail({ entry, rating, onRatingChange, onBack, onClose }) {
  const handleRating = useCallback((next) => onRatingChange(entry.slug, next), [entry.slug, onRatingChange]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 px-4 py-3 sm:px-5 dark:border-white/10">
        <button type="button" onClick={onBack} aria-label="Back to the App Store" title="Back (Esc)" className={ICON_BTN}>
          <ArrowLeft size={18} aria-hidden="true" />
        </button>
        <p className="min-w-0 flex-1 truncate text-sm font-medium text-slate-500">App Store</p>
        <button type="button" onClick={onClose} aria-label="Close" className={ICON_BTN}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto custom-scrollbar">
        <div className="mx-auto max-w-4xl space-y-8 px-4 py-6 sm:px-6">
          <header className="flex flex-col gap-5 sm:flex-row sm:items-start">
            <AppIcon entry={entry} size={88} />
            <div className="min-w-0 flex-1">
              <h2 id="store-modal-title" className="text-2xl font-semibold tracking-tight text-slate-900">{entry.name}</h2>
              <p className="mt-0.5 text-sm text-slate-500">by {entry.author} · {entry.category}</p>
              <RatingSummary rating={rating} className="mt-1.5" />
              <p className="mt-3 text-sm leading-relaxed text-slate-600">{entry.description}</p>
              <div className="mt-4 flex flex-wrap items-start gap-2">
                <InstallButton entry={entry} />
              </div>
            </div>
          </header>

          {entry.screenshotUrls.length > 0 && (
            <section aria-label="Screenshots">
              <ul className="flex snap-x gap-3 overflow-x-auto pb-2 custom-scrollbar">
                {entry.screenshotUrls.map((src, i) => (
                  <li key={src} className="w-[85%] shrink-0 snap-start sm:w-[min(32rem,70%)]">
                    <div className="overflow-hidden rounded-xl ring-1 ring-slate-200 dark:ring-white/10" style={{ backgroundColor: entry.background }}>
                      <img src={src} alt={`${entry.name} screenshot ${i + 1}`} loading="lazy" decoding="async" className="aspect-[16/10] w-full object-cover object-top" />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby={`about-${entry.slug}`} className="grid gap-6 md:grid-cols-[minmax(0,1fr)_14rem]">
            <div>
              <h3 id={`about-${entry.slug}`} className="text-base font-semibold text-slate-900">About this {KIND_LABEL[entry.kind].toLowerCase()}</h3>
              <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-slate-600">{entry.longDescription}</p>
              {entry.features.length > 0 && (
                <ul className="mt-4 space-y-1.5">
                  {entry.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2 text-sm text-slate-700">
                      <Check size={15} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden="true" />
                      {feature}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <dl className="grid h-fit grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-slate-200 p-4 text-sm md:grid-cols-1 dark:border-white/10">
              {[
                ['Type', KIND_LABEL[entry.kind]],
                ['Made by', entry.author],
                ['Version', entry.version],
                ['Updated', new Date(`${entry.updatedAt}T00:00:00`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })],
              ].map(([term, value]) => (
                <div key={term}>
                  <dt className="text-xs text-slate-500">{term}</dt>
                  <dd className="font-medium text-slate-800">{value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <StoreReviews app={entry.slug} onRatingChange={handleRating} />
        </div>
      </div>
    </div>
  );
}
