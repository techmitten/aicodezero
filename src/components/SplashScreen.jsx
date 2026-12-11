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
      aria-label="Loading AppBlips"
      onClick={startFadeOut}
      className={`splash-root fixed inset-0 z-9999 flex flex-col items-center justify-center overflow-hidden select-none transition-all duration-300 ease-out ${
        fading ? 'opacity-0 scale-[1.015] pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      <SplashBackdrop />

      <div className="splash-lockup relative flex flex-col items-center">
        <div className="splash-tile relative w-[clamp(112px,11vw,168px)] aspect-square rounded-[24%]">
          <span className="splash-tile-glow" aria-hidden="true" />
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 512 512"
            className="relative w-full h-full block"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id="splash-dot-fill" cx="0.38" cy="0.35" r="0.7">
                <stop offset="0" stopColor="#FF7A6E" />
                <stop offset="0.55" stopColor="#F2453A" />
                <stop offset="1" stopColor="#D92F27" />
              </radialGradient>
            </defs>
            <path
              fill="none"
              stroke="#fff"
              strokeWidth="40"
              strokeLinecap="round"
              d="M126 318C150 214 214 196 250 262S344 352 374 236"
            />
            <circle
              className="splash-dot"
              fill="url(#splash-dot-fill)"
              cx="390"
              cy="196"
              r="38"
            />
          </svg>
        </div>

        <p className="mt-[clamp(18px,2.2vw,30px)] text-[clamp(38px,3.6vw,56px)] leading-none tracking-[-0.01em] text-white">
          <span className="font-normal">App</span>
          <span className="font-bold">Blips</span>
          <span className="splash-reg align-baseline text-[0.2em] font-normal text-white/70 ml-[0.08em]">®</span>
        </p>

        <p className="mt-[clamp(20px,2.4vw,34px)] flex items-center gap-[0.9em] text-[clamp(12px,1.15vw,17px)] font-medium uppercase tracking-[0.28em] text-white/80">
          <span>Build</span>
          <span className="splash-sep" aria-hidden="true" />
          <span>Launch</span>
          <span className="splash-sep" aria-hidden="true" />
          <span>Publish</span>
        </p>

        <div className="splash-track mt-[clamp(32px,3.6vw,52px)] w-[clamp(240px,17vw,320px)] h-[clamp(6px,0.55vw,9px)] rounded-full">
          <div className="splash-bar h-full rounded-full" />
        </div>
      </div>
    </div>
  );
}

/** Dark backdrop with soft wave sheens and the glowing red accent curve. */
function SplashBackdrop() {
  return (
    <svg
      className="absolute inset-0 w-full h-full pointer-events-none"
      viewBox="0 0 1828 860"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <radialGradient id="splash-bg" cx="0.5" cy="0.45" r="0.75">
          <stop offset="0" stopColor="#16161a" />
          <stop offset="0.6" stopColor="#0b0b0d" />
          <stop offset="1" stopColor="#050506" />
        </radialGradient>
        <linearGradient id="splash-sheen-tl" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.07" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="splash-sheen-br" x1="1" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0.06" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="splash-red-line" gradientUnits="userSpaceOnUse" x1="900" y1="0" x2="1828" y2="0">
          <stop offset="0" stopColor="#ff3b30" stopOpacity="0" />
          <stop offset="0.35" stopColor="#ff3b30" stopOpacity="0.35" />
          <stop offset="0.54" stopColor="#ff5a4e" stopOpacity="1" />
          <stop offset="0.72" stopColor="#ff3b30" stopOpacity="0.45" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0.18" />
        </linearGradient>
        <radialGradient id="splash-red-glow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ff2d20" stopOpacity="0.55" />
          <stop offset="0.4" stopColor="#ff2d20" stopOpacity="0.18" />
          <stop offset="1" stopColor="#ff2d20" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="splash-center-glow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ff3b30" stopOpacity="0.10" />
          <stop offset="1" stopColor="#ff3b30" stopOpacity="0" />
        </radialGradient>
        <filter id="splash-blur" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>

      <rect width="1828" height="860" fill="url(#splash-bg)" />
      <ellipse cx="914" cy="300" rx="260" ry="160" fill="url(#splash-center-glow)" />

      {/* Top-left sheens */}
      <path d="M0 0H640C470 150 260 260 0 300Z" fill="url(#splash-sheen-tl)" />
      <path d="M0 0H470C340 120 190 200 0 205Z" fill="url(#splash-sheen-tl)" />
      <path d="M0 205C190 200 340 120 470 0" fill="none" stroke="#fff" strokeOpacity="0.12" strokeWidth="1.5" />
      <path d="M0 300C260 260 470 150 640 0" fill="none" stroke="#fff" strokeOpacity="0.07" strokeWidth="1.2" />
      <path d="M0 120C120 110 220 60 300 0" fill="none" stroke="#fff" strokeOpacity="0.05" strokeWidth="1" />

      {/* Bottom-right sheens */}
      <path d="M1828 360C1640 430 1520 560 1390 650C1200 780 900 845 560 860H1828Z" fill="url(#splash-sheen-br)" />
      <path d="M1828 360C1640 430 1520 560 1390 650C1200 780 900 845 560 860" fill="none" stroke="#fff" strokeOpacity="0.14" strokeWidth="1.5" />
      <path d="M1828 620C1620 640 1380 750 1120 860" fill="none" stroke="#fff" strokeOpacity="0.06" strokeWidth="1.2" />

      {/* Glowing red accent curve */}
      <ellipse cx="1405" cy="648" rx="230" ry="90" fill="url(#splash-red-glow)" transform="rotate(-18 1405 648)" />
      <path
        d="M1828 545C1660 555 1520 600 1405 648C1250 712 1020 800 700 860"
        fill="none"
        stroke="url(#splash-red-line)"
        strokeWidth="6"
        filter="url(#splash-blur)"
      />
      <path
        d="M1828 545C1660 555 1520 600 1405 648C1250 712 1020 800 700 860"
        fill="none"
        stroke="url(#splash-red-line)"
        strokeWidth="1.6"
      />
    </svg>
  );
}
