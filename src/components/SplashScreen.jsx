import { useCallback, useEffect, useRef, useState } from 'react';

const HOLD_MS = 1100;
const REDUCED_HOLD_MS = 550;
const FADE_MS = 320;

/**
 * Brief full-screen brand splash shown on cold app launch unless disabled in
 * Settings → Appearance. Clicking or pressing Escape/Enter/Space skips it.
 */
export default function SplashScreen({ onDone }) {
  const [fading, setFading] = useState(false);
  const doneRef = useRef(false);
  const fadeTimerRef = useRef(null);
  const finishTimerRef = useRef(null);

  // Through a ref: a parent that re-renders (with a new onDone each time)
  // would otherwise restart the hold timer below and never get past it.
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);
  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDoneRef.current?.();
  }, []);

  const startFadeOut = useCallback(() => {
    setFading((already) => {
      if (already || doneRef.current) return already;
      clearTimeout(fadeTimerRef.current);
      finishTimerRef.current = setTimeout(finish, FADE_MS);
      return true;
    });
  }, [finish]);

  useEffect(() => {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    fadeTimerRef.current = setTimeout(startFadeOut, reduced ? REDUCED_HOLD_MS : HOLD_MS);
    return () => {
      clearTimeout(fadeTimerRef.current);
      clearTimeout(finishTimerRef.current);
    };
  }, [startFadeOut]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        startFadeOut();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [startFadeOut]);

  return (
    <div
      role="status"
      aria-label="Loading AI Code Zero"
      onClick={startFadeOut}
      className={`fixed inset-0 z-9999 flex flex-col items-center justify-center select-none bg-[#f1f3f5] dark:bg-[#080808] transition-all duration-300 ease-out ${
        fading ? 'opacity-0 scale-[1.015] pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      <div className="splash-lockup flex flex-col items-center gap-4">
        <div className="rounded-[22px] shadow-lg shadow-slate-900/10 dark:shadow-black/60 dark:ring-1 dark:ring-white/10 overflow-hidden">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 512 512"
            className="w-20 h-20 block"
            aria-hidden="true"
          >
            <rect width="512" height="512" rx="110" fill="#151515" />
            <g transform="translate(90.74 403.35) scale(2.5)">
              <path
                fill="#FFFFFF"
                transform="translate(0.14 0)"
                d="M-0.14 0 41 -100H61.57L102.43 0H83.29L72.29 -27.86H29.14L18.14 0ZM34.86 -42.29H66.86L50.86 -82.86Z"
              />
              <rect fill="#FFFFFF" x="110.23" y="-84.26" width="16.71" height="84.26" />
              <circle className="splash-dot" fill="#EE5E4E" cx="118.59" cy="-104.26" r="13.62" />
            </g>
          </svg>
        </div>

        <div className="text-center">
          <p className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
            AI Code Zero
          </p>
        </div>

        <div className="w-24 h-1 rounded-full bg-slate-900/10 dark:bg-white/10 overflow-hidden">
          <div className="splash-bar h-full rounded-full bg-[#EE5E4E]" />
        </div>
      </div>
    </div>
  );
}
