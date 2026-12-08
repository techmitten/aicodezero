import { useCallback, useEffect, useRef, useState } from 'react';
import lightLockup from '../assets/brand/lockup-light.svg';
import darkLockup from '../assets/brand/lockup-dark.svg';

const HOLD_MS = 2100;
const REDUCED_HOLD_MS = 1550;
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
      aria-label="Loading Zero Code"
      onClick={startFadeOut}
      className={`fixed inset-0 z-9999 flex flex-col items-center justify-center select-none bg-[#FCEFE0] dark:bg-black transition-all duration-300 ease-out ${
        fading ? 'opacity-0 scale-[1.015] pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      <div className="splash-lockup flex flex-col items-center gap-8">
        <div className="w-[min(76vw,24rem)]">
          <img src={lightLockup} width={527} height={140} alt="Zero Code — Build the Future" className="block h-auto w-full dark:hidden" />
          <img src={darkLockup} width={527} height={140} alt="Zero Code — Build the Future" className="hidden h-auto w-full dark:block" />
        </div>

        <div className="w-24 h-1 rounded-full bg-slate-900/10 dark:bg-white/10 overflow-hidden">
          <div className="splash-bar h-full rounded-full bg-[#FD1324]" />
        </div>
      </div>
    </div>
  );
}
