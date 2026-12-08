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
            <path
              fill="#0A0A0A"
              d="M118 0H394C477.4 0 512 34.6 512 118V394C512 477.4 477.4 512 394 512H118C34.6 512 0 477.4 0 394V118C0 34.6 34.6 0 118 0Z"
            />
            <path
              fill="none"
              stroke="#fff"
              strokeWidth="44"
              strokeLinecap="round"
              d="M106 296C146 166 206 166 246 252S348 346 382 214"
            />
            <circle className="splash-dot" fill="#E9604F" cx="388" cy="196" r="46" />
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
