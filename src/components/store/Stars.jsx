import { useState } from 'react';
import { Star } from 'lucide-react';

// A rating shown as five stars, filled to the nearest half.
export function StarRow({ value = 0, size = 14, className = '' }) {
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`} aria-hidden="true">
      {[1, 2, 3, 4, 5].map((n) => {
        const fill = Math.max(0, Math.min(1, value - n + 1));
        const shown = fill >= 0.75 ? 1 : fill >= 0.25 ? 0.5 : 0;
        return (
          <span key={n} className="relative inline-flex" style={{ width: size, height: size }}>
            <Star size={size} className="absolute inset-0 text-slate-300 dark:text-white/20" strokeWidth={1.75} />
            {shown > 0 && (
              <span className="absolute inset-0 overflow-hidden" style={{ width: shown === 1 ? size : size / 2 }}>
                <Star size={size} className="fill-amber-400 text-amber-400" strokeWidth={1.75} />
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}

// "4.6 ★★★★½ (12)", or nothing before the first review.
export function RatingSummary({ rating, size = 13, className = '' }) {
  if (!rating?.count) return null;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs text-slate-500 ${className}`}>
      <span className="font-semibold tabular-nums text-slate-700">{rating.average.toFixed(1)}</span>
      <StarRow value={rating.average} size={size} />
      <span className="tabular-nums">({rating.count})</span>
      <span className="sr-only">{`Rated ${rating.average.toFixed(1)} out of 5 from ${rating.count} review${rating.count === 1 ? '' : 's'}`}</span>
    </span>
  );
}

const LABELS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

// Choosing 1–5 stars: a radio group, so arrow keys work.
export function StarPicker({ value, onChange, disabled = false, name = 'rating' }) {
  const [hover, setHover] = useState(0);
  const shown = hover || value;
  return (
    <div className="flex items-center gap-2">
      <div role="radiogroup" aria-label="Your rating" className="inline-flex" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className={`relative cursor-pointer p-0.5 ${disabled ? 'cursor-not-allowed opacity-60' : ''}`} onMouseEnter={() => !disabled && setHover(n)}>
            <input
              type="radio"
              name={name}
              value={n}
              checked={value === n}
              onChange={() => onChange(n)}
              disabled={disabled}
              className="peer sr-only"
              aria-label={`${n} star${n === 1 ? '' : 's'}`}
            />
            <Star
              size={26}
              strokeWidth={1.75}
              aria-hidden="true"
              className={`rounded transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-indigo-400/60 ${
                n <= shown ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-white/25'
              }`}
            />
          </label>
        ))}
      </div>
      <span className="text-xs font-medium text-slate-500" aria-live="polite">{LABELS[shown]}</span>
    </div>
  );
}
