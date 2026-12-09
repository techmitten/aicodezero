import { WIDE_LAYOUT_QUERY } from '../lib/config';
import '../styles/app/tour.css';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, ArrowRight, Check, Compass, Download, FolderOpen, History, LayoutGrid, Menu, MessageSquarePlus, MonitorSmartphone,
  MousePointerClick, PartyPopper, Play, Plug, Plus, Repeat2, Settings, Share2, Sparkles, Store, X,
} from 'lucide-react';
import { buildHomeTourSteps, buildTourSteps, getTourState, setTourState } from '../lib/tourSteps';
import useTourGeometry from '../hooks/useTourGeometry';

const STEP_ICONS = {
  idea: Sparkles, modes: Repeat2, preview: Play, devices: MonitorSmartphone, edit: MousePointerClick,
  history: History, download: Download, share: Share2, chats: MessageSquarePlus, apps: FolderOpen, finish: PartyPopper, menu: Menu,
  studios: LayoutGrid, start: Plus, explore: Store, extensions: Plug, settings: Settings,
};

function useMediaQuery(query) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export function HomeTourInvitation({ onStart, onDecline }) {
  const dialogRef = useRef(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="tour-prompt bg-surface text-slate-900 rounded-2xl p-6 shadow-xl"
      aria-labelledby="tour-prompt-title"
      aria-describedby="tour-prompt-description"
      onCancel={(event) => { event.preventDefault(); onDecline(); }}
    >
      <h2 id="tour-prompt-title" className="text-lg font-semibold">Would you like a guided tour?</h2>
      <p id="tour-prompt-description" className="mt-2 text-sm text-slate-600">
        Get a quick introduction to AI Code Zero.
      </p>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onDecline} className="tour-button text-slate-700 hover:bg-slate-100">No thanks</button>
        <button type="button" onClick={onStart} className="tour-button tour-button-primary bg-brand brand-fill-text text-white hover:bg-brand-hover">
          Yes, start tour
        </button>
      </div>
    </dialog>
  );
}

// First-build offer. Floats over the workspace instead of pushing it down, and
// never returns once the tour has been started, finished, or dismissed. If it
// is ignored it fades away after a while; that counts as dismissed too, so it
// does not keep reappearing on every visit (Help > Take the tour stays open).
const INVITE_TIMEOUT_MS = 20000;
// Must match the .tour-invite.is-leaving animation duration in tour.css.
const INVITE_FADE_MS = 400;

export function TourInvitation({ onStart, building = false }) {
  // On a phone the toast would cover the build in progress, so it waits.
  const wideScreen = useMediaQuery(WIDE_LAYOUT_QUERY);
  const held = building && !wideScreen;
  const [visible, setVisible] = useState(() => getTourState('build') == null);
  const asideRef = useRef(null);
  const [leaving, setLeaving] = useState(false);
  // Hovering or focusing the toast pauses the countdown, so it cannot vanish
  // from under someone who is reading or about to click it.
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (!visible || held || paused || leaving) return;
    const timer = setTimeout(() => setLeaving(true), INVITE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [visible, held, paused, leaving]);

  // On a phone/tablet the toast sits above the prompt dock, whose height changes
  // as the prompt grows, so track it instead of guessing. BuildPanel may mount
  // asynchronously after TourInvitation, so watch the DOM until it appears.
  const shown = visible && !held;
  useEffect(() => {
    const aside = asideRef.current;
    if (!aside) return;
    if (!shown || wideScreen) {
      aside.style.removeProperty('--tour-invite-bottom');
      return;
    }
    let observedComposer = null;
    const resizeObserver = new ResizeObserver(() => update());
    const update = () => {
      const composer = document.querySelector('.build-panel-composer');
      if (composer !== observedComposer) {
        if (observedComposer) resizeObserver.unobserve(observedComposer);
        if (composer) resizeObserver.observe(composer);
        observedComposer = composer;
      }
      // Hidden while the Preview view is showing; then the toast rests at the screen edge.
      if (!composer || !composer.offsetParent) {
        aside.style.removeProperty('--tour-invite-bottom');
        return;
      }
      const height = window.innerHeight - composer.getBoundingClientRect().top;
      aside.style.setProperty('--tour-invite-bottom', `${Math.max(0, Math.round(height)) + 10}px`);
    };
    update();
    const mutationObserver = new MutationObserver(update);
    mutationObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    window.addEventListener('resize', update);
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [shown, wideScreen]);

  // Unmount after the fade. A timer rather than animationend so it still
  // finishes when reduced-motion turns the animation off.
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => {
      setVisible(false);
      setTourState('dismissed', 'build');
    }, INVITE_FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  if (!visible || held) return null;
  const dismiss = () => { setVisible(false); setTourState('dismissed', 'build'); };
  return (
    <aside
      ref={asideRef}
      className={`tour-invite bg-surface text-slate-900${leaving ? ' is-leaving' : ''}`}
      aria-label="Welcome to AI Code Zero"
      inert={leaving || undefined}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false); }}
    >
      <span className="tour-invite-icon" aria-hidden="true"><Compass size={18} /></span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold leading-tight">Your build is ready</p>
        <p className="text-xs text-slate-600 mt-0.5">Take a one-minute tour of your workspace.</p>
      </div>
      <button type="button" onClick={() => { dismiss(); onStart(); }} className="tour-button tour-button-primary bg-brand brand-fill-text text-white hover:bg-brand-hover">
        Start tour
      </button>
      <button type="button" onClick={dismiss} className="tour-close text-slate-500 hover:bg-slate-100" aria-label="Dismiss tour invitation"><X size={16} /></button>
    </aside>
  );
}

export default function GuidedTour({ part = 'build', onClose, onViewChange, hasCode, showCodeView, studioMode, isForcedMobile = false }) {
  const wideScreen = useMediaQuery(WIDE_LAYOUT_QUERY);
  const steps = useMemo(
    () => (part === 'home'
      ? buildHomeTourSteps({ wideScreen })
      : buildTourSteps({ wideScreen, hasCode, showCodeView, studioMode, isForcedMobile })),
    [part, wideScreen, hasCode, showCodeView, studioMode, isForcedMobile],
  );
  const [index, setIndex] = useState(0);
  // Crossing the breakpoint changes the step count; never point past the end.
  const safeIndex = Math.min(index, steps.length - 1);
  const step = steps[safeIndex];
  const last = safeIndex === steps.length - 1;
  const cardRef = useRef(null);

  useLayoutEffect(() => {
    if (step.view) onViewChange(step.view);
  }, [step.view, onViewChange]);

  const geometry = useTourGeometry({ targets: step.target, cardRef, stepKey: step.id });

  // The workspace goes inert so nothing behind the scrim is reachable; focus
  // returns to whatever launched the tour (or a sensible header control).
  useEffect(() => {
    const root = document.getElementById('root');
    const previousInert = root?.inert;
    const previousFocus = document.activeElement;
    if (root) root.inert = true;
    return () => {
      if (root) root.inert = previousInert;
      const menu = document.querySelector('[data-tour="menu"]');
      const fallback = menu?.getBoundingClientRect().width ? menu : document.querySelector('[data-tour="help"]');
      const restore = previousFocus?.isConnected && previousFocus !== document.body && !previousFocus.closest('[inert]') ? previousFocus : fallback;
      restore?.focus({ preventScroll: true });
    };
  }, []);

  // The card is visibility:hidden until the first measure, and a hidden
  // element can't take focus -- so focus once geometry exists, not on mount.
  const measured = Boolean(geometry);
  useEffect(() => {
    if (measured) cardRef.current?.focus({ preventScroll: true });
  }, [measured]);

  const finish = () => { setTourState('completed', part); onClose(); };
  const skip = () => { setTourState('dismissed', part); onClose(); };
  const go = (next) => setIndex(Math.max(0, Math.min(steps.length - 1, next)));

  const handleKeyDown = (event) => {
    if (event.key === 'Escape') { event.preventDefault(); skip(); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); if (last) finish(); else go(safeIndex + 1); return; }
    if (event.key === 'ArrowLeft') { event.preventDefault(); go(safeIndex - 1); return; }
    if (event.key === 'Tab') {
      const buttons = [...cardRef.current.querySelectorAll('button:not(:disabled)')];
      const first = buttons[0];
      const lastButton = buttons.at(-1);
      if (event.shiftKey && (document.activeElement === first || document.activeElement === cardRef.current)) {
        event.preventDefault(); lastButton.focus();
      } else if (!event.shiftKey && (document.activeElement === lastButton || document.activeElement === cardRef.current)) {
        event.preventDefault(); first.focus();
      }
    }
  };

  // A stray tap on the scrim does nothing but hand focus back to the card;
  // it never ends the tour.
  const refocus = () => cardRef.current?.focus();

  const target = geometry?.target;
  const cardStyle = !geometry
    ? { visibility: 'hidden' }
    : geometry.sheet
      ? { maxHeight: geometry.maxHeight }
      : { left: geometry.left, top: geometry.top, width: geometry.width, maxHeight: geometry.maxHeight };
  const arrowStyle = geometry?.arrow == null ? null
    : geometry.placement === 'top' || geometry.placement === 'bottom'
      ? { left: geometry.arrow }
      : { top: geometry.arrow };

  return createPortal(
    <div className="tour-layer" onKeyDown={handleKeyDown}>
      <div className="tour-hitbox" aria-hidden="true" onClick={refocus} />
      <div
        aria-hidden="true"
        className={`tour-spotlight ${target ? '' : 'tour-spotlight-empty'}`}
        style={target ? { left: target.left, top: target.top, width: target.width, height: target.height } : undefined}
      />
      <section
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-description"
        data-placement={geometry?.placement}
        className={`tour-card bg-surface text-slate-900 ${geometry?.sheet ? 'tour-card-sheet' : ''}`}
        style={cardStyle}
      >
        {arrowStyle && <span className="tour-arrow bg-surface" style={arrowStyle} aria-hidden="true" />}
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs font-semibold text-slate-500 tabular-nums" aria-hidden="true">
            {safeIndex + 1} <span className="text-slate-400">/ {steps.length}</span>
          </span>
          <button type="button" onClick={skip} aria-label="Close tour" className="tour-close text-slate-500 hover:bg-slate-100"><X size={18} /></button>
        </div>

        {/* Every step is laid out in the same grid cell, with only the current
            one shown, so the card always has the tallest step's height and
            doesn't grow or shrink as you move through the tour. */}
        <div className="tour-steps">
          {steps.map((item, i) => {
            const current = i === safeIndex;
            const ItemIcon = STEP_ICONS[item.icon] || Compass;
            return (
              <div
                key={current ? `${item.id}-current` : item.id}
                className={`tour-step-body${current ? ' is-current' : ''}`}
                aria-hidden={current ? undefined : true}
                aria-live={current ? 'polite' : undefined}
                aria-atomic={current ? 'true' : undefined}
              >
                <div className="flex items-start gap-3 mt-1">
                  <span className="tour-step-icon" aria-hidden="true"><ItemIcon size={18} /></span>
                  <div className="min-w-0">
                    {current && <p className="sr-only">Step {safeIndex + 1} of {steps.length}</p>}
                    <h2 id={current ? 'tour-title' : undefined} className="text-base font-bold leading-snug pt-1.5">{item.title}</h2>
                  </div>
                </div>
                <p id={current ? 'tour-description' : undefined} className="text-sm text-slate-600 leading-relaxed mt-3">{item.body}</p>
                {item.tips && (
                  <ul className="tour-tips mt-3">
                    {item.tips.map(tip => <li key={tip}>{tip}</li>)}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        <div className="tour-dots mt-5" role="group" aria-label="Tour steps">
          {steps.map((item, i) => (
            <button
              type="button"
              key={item.id}
              aria-label={`Go to step ${i + 1}: ${item.title}`}
              aria-current={i === safeIndex ? 'step' : undefined}
              className="tour-dot"
              onClick={() => go(i)}
            >
              <span className={i === safeIndex ? 'tour-dot-mark is-active' : i < safeIndex ? 'tour-dot-mark is-done' : 'tour-dot-mark'} />
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between gap-2 mt-3">
          <button type="button" className="tour-button text-slate-500 hover:bg-slate-100" onClick={skip}>Skip</button>
          <div className="flex gap-2">
            {safeIndex > 0 && (
              <button type="button" className="tour-button text-slate-700 hover:bg-slate-100" onClick={() => go(safeIndex - 1)}>
                <ArrowLeft size={14} /> Back
              </button>
            )}
            <button type="button" className="tour-button tour-button-primary bg-brand brand-fill-text text-white hover:bg-brand-hover" onClick={() => (last ? finish() : go(safeIndex + 1))}>
              {last ? 'Finish' : 'Next'}{last ? <Check size={14} /> : <ArrowRight size={14} />}
            </button>
          </div>
        </div>
        <p className="tour-kbd-hint text-[11px] text-slate-400 mt-3" aria-hidden="true">Use ← → to move, Esc to close</p>
      </section>
    </div>, document.body,
  );
}
