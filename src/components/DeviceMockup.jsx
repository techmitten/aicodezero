import { memo, useCallback, useEffect, useLayoutEffect, useState, useRef } from 'react';
import {
  Sparkles, Zap, ShieldAlert, Layers, X, Brain, Loader2
} from 'lucide-react';
import ThinkingElapsed from './ThinkingElapsed';
import BuildBlueprint from './BuildBlueprint';
import { PREVIEW_MODES, PREVIEW_SHUTTER_MS } from '../lib/constants';
import { getEffectivePreviewBox, syntaxHighlightHtml } from '../lib/helpers';

const BUILDING_MESSAGES = [
  'Generating HTML, CSS & JavaScript',
  'Laying out the page structure',
  'Wiring up interactivity',
  'Sanding down rough edges',
  'Sweating the small details',
  'Tuning the visual rhythm',
  'Teaching pixels to behave',
  'Compiling good ideas into code',
  'Double-checking the logic',
  'Polishing the finishing touches',
  'Almost there',
  'Choosing a font that means it',
  'Aligning things to the grid',
  'Negotiating with the box model',
  'Convincing divs to cooperate',
  'Balancing whitespace and content',
  'Wiring buttons up to actions',
  'Making sure the buttons feel clickable',
  'Sketching the component tree',
  'Naming things (the hard part)',
  'Refactoring before you even see it',
  'Chasing down a stray semicolon',
  'Straightening out the layout',
  'Bringing the color palette together',
  'Adding a dash of motion',
  'Smoothing out transitions',
  'Making the empty states less empty',
  'Getting the spacing just right',
  'Running a few sanity checks',
  'Checking things at every screen size',
  'Making it feel snappy',
  'Optimizing for the first impression',
  'Untangling nested elements',
  'Giving hover states some personality',
  'Making sure nothing overlaps',
  'Reviewing the interaction flow',
  'Buffing up the finer details',
  'Assembling the moving parts',
  'Bringing the design to life',
  'Making pixels behave themselves',
  'Fitting the last few pieces together',
  'Proofreading the copy',
  'Verifying everything lines up',
  'Adding the finishing flourishes',
  'Making it production-worthy',
  'Wrapping up the last details',
  'Firming up the edge cases',
  'Reticulating splines',
  'Coaxing the CSS into place',
  'Bringing order to the markup',
  'Putting the final coat of polish on',
  'Drafting the first pass',
  'Sketching a rough layout',
  'Filling in the blanks',
  'Connecting the dots',
  'Turning ideas into markup',
  'Mapping out the user flow',
  'Setting up the scaffolding',
  'Framing the page',
  'Bringing structure to the chaos',
  'Shaping raw ideas into pixels',
  'Threading state through the app',
  'Hooking up the event handlers',
  'Making sure the state stays in sync',
  "Debugging before there's a bug",
  'Preemptively fixing edge cases',
  'Tidying up the DOM tree',
  'Flattening unnecessary nesting',
  'Trimming the excess',
  'Cutting out the clutter',
  'Simplifying where it counts',
  'Choosing colors that work together',
  'Picking a palette with intention',
  'Getting the contrast right',
  'Making text easy on the eyes',
  'Sizing things to feel right',
  'Adjusting the rhythm of the layout',
  'Lining up the details',
  'Squaring away the corners',
  'Rounding off rough edges',
  'Adding a little shadow depth',
  'Layering things just so',
  'Making the interface feel alive',
  'Bringing in some personality',
  'Sprinkling in delight',
  'Making sure it feels intuitive',
  'Testing the tap targets',
  'Making buttons big enough to tap',
  'Checking things work on mobile too',
  "Making sure text doesn't wrap awkwardly",
  'Keeping things responsive',
  'Stress-testing the layout',
  'Running through the happy path',
  'Accounting for the unhappy path',
  'Handling the tricky inputs',
  'Making forms feel friendly',
  'Validating as it goes',
  'Wiring up the finishing logic',
  'Cross-checking the details',
  'Buttoning things up',
  'Spinning up the build',
  'Warming up the compiler',
  'Sketching the wireframes',
  'Turning wireframes into reality',
  'Blocking out the sections',
  'Establishing a visual hierarchy',
  'Deciding what deserves emphasis',
  'Working out the information architecture',
  'Grouping related elements',
  'Giving related things room to breathe',
  'Drawing the eye where it matters',
  'Making the call-to-action stand out',
  'Making sure nothing competes for attention',
  'Balancing the composition',
  'Finding the right visual weight',
  'Choosing icons that fit',
  'Matching iconography to tone',
  'Picking type sizes that scale well',
  'Setting a comfortable line height',
  'Making paragraphs easy to scan',
  'Shortening walls of text',
  'Writing copy that gets to the point',
  'Making labels clearer',
  'Renaming things that were named in a hurry',
  'Sweeping up unused styles',
  'Deduplicating repeated markup',
  'Extracting a reusable pattern',
  'Consolidating similar components',
  'Keeping the markup semantic',
  'Adding the right ARIA labels',
  'Making sure screen readers are happy',
  'Testing with the keyboard only',
  'Making focus states visible',
  'Checking color contrast ratios',
  'Making sure links look like links',
  'Making sure buttons look like buttons',
  'Distinguishing primary from secondary actions',
  'Softening harsh transitions',
  'Easing the animation curves',
  'Timing the micro-interactions',
  'Adding subtle hover feedback',
  'Making loading states feel purposeful',
  'Designing a graceful empty state',
  'Handling the no-data case',
  'Writing a friendlier error message',
  'Catching edge cases before they catch you',
  'Guarding against bad input',
  'Sanitizing what needs sanitizing',
  'Making sure numbers format correctly',
  'Getting the dates right',
  'Handling long text gracefully',
  'Truncating where it makes sense',
  'Making images scale properly',
  'Keeping aspect ratios intact',
  'Compressing what can be compressed',
  'Trimming unnecessary weight',
  'Speeding up the first paint',
  'Deferring what can wait',
  'Loading the essentials first',
  'Making the app feel instant',
  'Smoothing out scroll behavior',
  'Getting the touch targets comfortable',
  'Making gestures feel natural',
  'Double-checking the tab order',
  'Making sure modals trap focus properly',
  "Closing dialogs the way you'd expect",
  'Making dropdowns behave',
  'Getting z-index sorted out',
  'Untangling overlapping layers',
  'Making sure nothing clips awkwardly',
  'Fixing an off-by-one pixel',
  'Nudging things into alignment',
  'Centering what should be centered',
  'Making margins consistent',
  'Standardizing the spacing scale',
  'Applying the design tokens',
  'Keeping the styles consistent',
  'Reconciling light and dark mode',
  'Making sure both themes look intentional',
  'Checking contrast in both themes',
  'Verifying the color tokens carry through',
  'Giving the UI a final gut check',
  'Comparing against the original idea',
  'Making sure it matches the vision',
  'Adding a bit of visual flair',
  'Keeping the flair tasteful',
  'Resisting the urge to overdesign',
  'Knowing when to stop tweaking',
  'Running one more pass',
  'Reviewing with fresh eyes',
  'Catching what was missed the first time',
  'Making sure everything still works together',
  'Bringing it all together',
  'Getting close to done',
  'Wrapping things up nicely',
  'Putting on the finishing touches',
  'Getting ready to ship',
  'Squaring the last few loose ends',
  'Making one final pass',
  'Sealing up the details',
];

function pickNextIndex(previousIndex) {
  if (BUILDING_MESSAGES.length <= 1) return 0;
  let next = Math.floor(Math.random() * BUILDING_MESSAGES.length);
  while (next === previousIndex) {
    next = Math.floor(Math.random() * BUILDING_MESSAGES.length);
  }
  return next;
}

// Mounted fresh each time the building overlay appears, so its message index
// naturally starts random without needing a reset effect.
function BuildingStatusMessage() {
  const [messageIndex, setMessageIndex] = useState(() => pickNextIndex(-1));

  useEffect(() => {
    const interval = setInterval(() => {
      setMessageIndex((prev) => pickNextIndex(prev));
    }, 3400);
    return () => clearInterval(interval);
  }, []);

  return (
    <p key={messageIndex} className="building-status building-status-live text-xs sm:text-sm text-slate-600 font-medium animate-fade-in-up">
      {BUILDING_MESSAGES[messageIndex]}
    </p>
  );
}

// Small terminal-style window that follows the last few lines of code as the
// model writes them. Presentational only: it reads the stream text through a
// ref and never touches generatedCode. Network chunks arrive in bursts, so
// rather than rendering them as they land it reveals the text on animation
// frames at a steady pace that speeds up in proportion to the backlog -- it
// types, rather than flickers.
// Most lines kept from the stream: enough to fill the tallest card (640px,
// about 27 lines). How many are shown is measured from the card (see
// `capacity` in LiveCodePeek).
const PEEK_LINES = 34;

// One highlighted line. Memoized on its text so lines that have finished
// streaming are never touched again -- only the line being written re-renders.
const PeekLine = memo(function PeekLine({ text }) {
  // syntaxHighlightHtml returns '' for an empty string, which would render no
  // row at all; a blank line must still take one line of height, or the panel
  // shows a varying number of rows as blank lines scroll through it.
  return <span className="peek-line" dangerouslySetInnerHTML={{ __html: syntaxHighlightHtml(text || ' ') }} />;
});

// `bare` drops the card (border, header and footer) so the code sits straight
// on the build screen, as in the blueprint's Show code view.
function LiveCodePeek({ codeRef, page = null, reasoning = '', className = '', bare = false }) {
  const [view, setView] = useState({ start: 0, lines: [] });
  // Flips one frame after the first lines exist so the entrance transitions
  // from the hidden state instead of appearing already visible.
  const [entered, setEntered] = useState(false);
  const hasLines = view.lines.length > 0;
  // Lines that fit the tall card. Lines fill from the top until the card is
  // full, then the newest stays at the bottom and older ones scroll off. Plain
  // CSS can't do both (bottom-aligned leaves a gap above a short stream), so
  // the body shows exactly as many lines as fit.
  const bodyRef = useRef(null);
  const [capacity, setCapacity] = useState(PEEK_LINES);
  const shown = view.lines.length > capacity ? view.lines.slice(-capacity) : view.lines;
  const shownStart = view.start + view.lines.length - shown.length;
  const scrolledOff = shownStart > 0;
  // Keep the visible panel anchored to the newest thought. Without this, the
  // intentionally compact preview shows the beginning of a long reasoning
  // stream and then appears to stop while the text continues arriving.
  // The tail is long enough to fill the full-height panel shown before any
  // code exists; shorter windows clip the excess off the top.
  const visibleReasoning = reasoning.length > 2400 ? `…${reasoning.slice(-2400)}` : reasoning;

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const style = getComputedStyle(el);
      const lineHeight = parseFloat(style.lineHeight);
      const inner = el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (lineHeight > 0 && inner > 0) {
        setCapacity(Math.max(1, Math.min(PEEK_LINES, Math.floor(inner / lineHeight))));
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasLines]);

  useEffect(() => {
    const id = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    let raf = 0;
    let cursor = 0;
    let lastKey = '';
    let revealed = '';
    const tick = () => {
      const text = codeRef?.current || '';
      if (!text.startsWith(revealed)) {
        // A shorter copy of what's on screen (an empty ref between edit
        // streams, or a cut-off chunk) keeps the last frame. Rewinding the
        // cursor would replay from the first, mostly-indentation characters,
        // which reads as the card going blank mid-build.
        if (revealed.startsWith(text)) {
          raf = requestAnimationFrame(tick);
          return;
        }
        // Otherwise resume where the two agree: a new stream types from the
        // top, a reworded tail only from where it changed.
        let same = 0;
        while (same < revealed.length && revealed[same] === text[same]) same += 1;
        cursor = same;
      }
      const backlog = text.length - cursor;
      if (backlog > 1200) cursor = text.length - 1200; // don't replay a huge burst
      if (backlog > 0) {
        cursor += Math.min(backlog, Math.max(2, Math.ceil(backlog / 24)));
        revealed = text.slice(0, cursor);
        const all = revealed.split('\n');
        const start = Math.max(0, all.length - PEEK_LINES);
        const lines = all.slice(start).map((line) => line.slice(0, 240));
        const key = `${start}\u0000${lines.join('\n')}`;
        if (key !== lastKey) {
          lastKey = key;
          setView({ start, lines });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [codeRef]);

  return (
    <div className={`live-code-peek ${bare ? 'is-bare' : 'w-[min(600px,92%)]'} text-left ${(reasoning || entered) ? 'is-visible' : ''} ${className}`}>
      {!bare && <div className="live-code-peek-bar">
        <Loader2 className="live-code-peek-spinner animate-spin motion-reduce:animate-none" size={13} aria-hidden="true" />
        <span className="live-code-peek-label">Building</span>
        {page?.page && <span key={page.page} className="live-code-peek-page">{page.page}</span>}
      </div>}
      {hasLines && (
        <pre ref={bodyRef} className={`live-code-peek-body ${scrolledOff ? 'is-scrolled' : ''}`}>
          {/* Starts the gutter counter at the first shown line, so numbers
              stay true as older lines scroll off (shown in the blueprint). */}
          <code style={{ counterReset: `peek-ln ${shownStart}` }}>
            {shown.map((line, i) => (
              <PeekLine key={shownStart + i} text={line} />
            ))}
          </code>
        </pre>
      )}
      {reasoning && (
        <div className="live-code-peek-reasoning" aria-label="Model reasoning">
          <span className="live-code-peek-reasoning-label">thinking</span>
          <span className="live-code-peek-reasoning-text"><span>{visibleReasoning}</span></span>
        </div>
      )}
      {!bare && (
        <div className="live-code-peek-footer">
          <span className="live-code-peek-activity" aria-hidden="true">
            <i /><i /><i /><i /><i /><i /><i /><i />
          </span>
          <span className="live-code-peek-footer-label">Writing code...</span>
        </div>
      )}
    </div>
  );
}

// Scaled device mockup (phone/tablet/desktop chrome) wrapping the sandboxed
// preview iframe. The srcDoc fed here is the bridge-injected document computed
// at render time in App -- never `generatedCode` itself.
function SystemClock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const updateTime = () => setNow(new Date());
    const interval = window.setInterval(updateTime, 1000);
    window.addEventListener('focus', updateTime);
    document.addEventListener('visibilitychange', updateTime);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', updateTime);
      document.removeEventListener('visibilitychange', updateTime);
    };
  }, []);

  return (
    <span className="building-device-time">
      {now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
    </span>
  );
}

// Every edit (a drag-drop, a text change), version switch and generation
// hands the preview a new srcDoc. Navigating the visible frame blanks it
// until the new document paints -- the whole preview flashes, longest for
// React apps waiting on esm.sh. So the new document loads in a second frame
// underneath while the old one stays on top (inert, clicks pass through),
// and they swap once the new one has loaded and painted. Both frames stay
// mounted and laid out for good: see the comment on the iframe below for
// why a document must never land in a frame that was just created or shown.
const COVER_SETTLE_MS = 80;
const COVER_MAX_MS = 3000;

function useDoubleBufferedDoc(srcDoc) {
  const [frames, setFrames] = useState(() => ({ docs: [srcDoc, ''], live: 0, covering: false, seen: srcDoc }));
  if (frames.seen !== srcDoc) {
    const docs = [...frames.docs];
    let { live, covering } = frames;
    if (!srcDoc) {
      docs[0] = docs[1] = '';
      covering = false;
    } else if (covering || !docs[live]) {
      // Already covered by the last painted document (or nothing to keep
      // showing): just point the loading frame at the newest one.
      docs[live] = srcDoc;
    } else {
      live = 1 - live;
      docs[live] = srcDoc;
      covering = true;
    }
    setFrames({ docs, live, covering, seen: srcDoc });
  }

  const uncover = useCallback(() => {
    setFrames((f) => {
      if (!f.covering) return f;
      const docs = [...f.docs];
      // Unload the old document so its timers, audio and bridge stop.
      docs[1 - f.live] = '';
      return { ...f, docs, covering: false };
    });
  }, []);

  const settleRef = useRef({ timer: 0, raf: 0 });
  const onLiveLoad = useCallback(() => {
    const s = settleRef.current;
    clearTimeout(s.timer);
    cancelAnimationFrame(s.raf);
    // `load` comes before a React root's first render is painted; give it a
    // moment and two frames so the swap reveals a painted page.
    s.timer = setTimeout(() => {
      s.raf = requestAnimationFrame(() => { s.raf = requestAnimationFrame(uncover); });
    }, COVER_SETTLE_MS);
  }, [uncover]);

  // A document that never fires `load` (a hung request) must not leave the
  // stale one up forever.
  useEffect(() => {
    if (!frames.covering) return undefined;
    const id = setTimeout(uncover, COVER_MAX_MS);
    return () => clearTimeout(id);
  }, [frames.covering, frames.seen, uncover]);

  useEffect(() => () => {
    clearTimeout(settleRef.current.timer);
    cancelAnimationFrame(settleRef.current.raf);
  }, []);

  return { frames, onLiveLoad };
}

export default function DeviceMockup({
  mode,
  orientation,
  flipClass,
  onFlipAnimationEnd,
  zoomLevel,
  fillSize = null,
  isBareFill = false,
  // The preview container is changing size (usePreviewViewport): follow it
  // without the size transition.
  isContainerResizing = false,
  iframeRef,
  srcDoc,
  shutterCount = 0,
  isGenerating,
  generationStatus,
  thinkingSince = null,
  liveCodeRef = null,
  liveCodePage = null,
  streamingReasoning = '',
  studioMode = 'app',
  hasCode,
  isAutoFixing = false,
  isTransitioning = false,
  onCancelGeneration,
  tabTitle = '',
}) {
  const { frames, onLiveLoad } = useDoubleBufferedDoc(srcDoc);
  const box = fillSize || getEffectivePreviewBox(mode, orientation);
  const isErrorAutoFix = isAutoFixing || Boolean(
    generationStatus?.toLowerCase().includes('runtime error') ||
    generationStatus?.toLowerCase().includes('syntax error')
  );
  // Reasoning is on and the model hasn't produced output yet.
  const isThinking = Boolean(thinkingSince) && !isErrorAutoFix;
  // Normal builds show the blueprint (BuildBlueprint) with the code window one
  // click away. The status block with its cancel control stays for repairs,
  // where the error matters.
  const showBuildStatus = isErrorAutoFix;
  const sizeTransition = isContainerResizing ? 'transition-none' : 'transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]';

  return (
    <div
      className={`palette-stock device-stage relative shrink-0 flex items-center justify-center ${sizeTransition}`}
      style={{
        // Full size fills the preview canvas. Sized in CSS rather than from
        // the measured fillSize so it tracks the canvas in the same frame
        // while the side menu or build pane animates; the measured size lags
        // a frame and left a strip of stage beside the page. Same inset and
        // minimums as usePreviewViewport's fill measurement.
        ...(fillSize
          ? {
            width: `max(320px, calc(100% - ${isBareFill ? 0 : 16}px))`,
            height: `max(240px, calc(100% - ${isBareFill ? 0 : 16}px))`,
          }
          : { width: box.width * zoomLevel, height: box.height * zoomLevel })
      }}
    >
      <div
        className={`device-embedded-browser ${PREVIEW_MODES[mode].deviceClass}${isBareFill ? ' device-bare' : ''}${PREVIEW_MODES[mode].isTouchChrome && orientation === 'landscape' ? ' device-landscape' : ''}${flipClass ? ` ${flipClass}` : ''} ${sizeTransition}`}
        style={{
          '--preview-zoom': zoomLevel,
          ...(fillSize ? { width: '100%', height: '100%' } : null)
        }}
        onAnimationEnd={onFlipAnimationEnd}
      >
        {/* Screen */}
        <div className={`${PREVIEW_MODES[mode].isTouchChrome ? 'device-screen device-screen-mobile' : 'device-screen'} select-text ${sizeTransition}`}>
          <div className={`${PREVIEW_MODES[mode].isTouchChrome ? 'device-preview-surface device-preview-surface-mobile' : 'device-preview-surface'} ${sizeTransition}`}>
            {/* Always mounted (even before the first generation) so the very
                first real `srcDoc` assignment is an attribute update on an
                already-connected iframe, not a fresh element creation -- the
                same shape every later regeneration already goes through.

                It is also never `display: none`. The empty-state card below is
                an overlay painted ON TOP of it rather than a replacement for
                it, because hiding the iframe would mean the first real
                `srcDoc` lands on a frame that has never been rendered -- the
                document navigates and the frame gets its first layout in the
                same commit, and Chromium then routinely leaves that frame's
                compositor surface blank (white) until something forces it to
                recomposite. That is the "white until I toggle Code/Preview or
                switch device" bug: both of those force a fresh element or a
                relayout. Keeping the frame laid out at all times means a new
                document always commits into an already-rendering frame.

                There are two of them (see useDoubleBufferedDoc). Only the live
                one -- the frame holding the newest document -- gets the ref
                and the data-aicodezero-browser marker, so the bridge and the
                tests address it. Their
                order never changes: moving an iframe in the DOM reloads it.
                The wrapper's own stacking context keeps the frames' z-index
                below the overlays that follow. */}
            <div className="absolute inset-0 isolate">
              {[0, 1].map((slot) => {
                const isLive = slot === frames.live;
                const onTop = isLive !== frames.covering;
                return (
                  <iframe
                    key={slot}
                    ref={isLive ? iframeRef : undefined}
                    title="AI Code Zero Browser"
                    data-aicodezero-browser={isLive ? 'true' : undefined}
                    srcDoc={frames.docs[slot]}
                    onLoad={isLive ? onLiveLoad : undefined}
                    inert={!isLive}
                    // White behind the page, as a browser tab has. Chromium
                    // only paints an iframe's own backdrop when its colour
                    // scheme differs from the app's, so in light theme a page
                    // without a background showed the device's black screen
                    // (and its black text vanished on it).
                    style={{ zIndex: onTop ? 1 : 0, background: '#fff' }}
                    className={`absolute inset-0 w-full h-full border-none ${isTransitioning ? 'overflow-hidden pointer-events-none' : !isLive ? 'pointer-events-none' : ''}`}
                    // Same for both frames, never tied to isLive: a frame
                    // turns live in the same commit that hands it the new
                    // srcDoc, and Chromium keeps the `scrolling` value from
                    // when that navigation started. A back frame held at "no"
                    // brought every edited page up with no scroll bar and a
                    // dead wheel until a device switch toggled it again
                    // (testing/testPreviewFrameSwap.mjs).
                    scrolling={isTransitioning ? 'no' : 'auto'}
                    sandbox="allow-scripts allow-forms allow-popups"
                    referrerPolicy="no-referrer"
                    allow=""
                    tabIndex={!isLive ? -1 : undefined}
                  />
                );
              })}
            </div>
            {/* Camera-shutter blink after each screenshot, so it's visible
                when the user takes a picture. Remounted per shot
                by its key; it plays once and ends invisible. Painted after
                the capture, so it never appears in one. */}
            {shutterCount > 0 && (
              <div
                key={shutterCount}
                className="preview-shutter"
                style={{ '--shutter-ms': `${PREVIEW_SHUTTER_MS}ms` }}
                aria-hidden="true"
              >
                <div className="preview-shutter-blade preview-shutter-top" />
                <div className="preview-shutter-blade preview-shutter-bottom" />
                <div className="preview-shutter-flash" />
              </div>
            )}
            {!hasCode && (
              <div className="preview-empty-backdrop absolute inset-0 flex flex-col items-center justify-center p-6 sm:p-8 text-center select-none overflow-hidden">
                {/* Ambient glow */}
                <div className="preview-empty-glow absolute inset-0 pointer-events-none" />

                <div className="relative z-10 flex flex-col items-center transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]">
                  {/* The app icon, then two wordmarks, one visible per theme:
                      dark lettering for light, white for dark. */}
                  <div className={`preview-empty-logo relative mb-4 max-w-full ${mode === 'mobile' ? 'w-76' : 'w-80 sm:w-104'}`}>
                    <img
                      src="/favicon.svg"
                      alt=""
                      aria-hidden="true"
                      className="preview-empty-logo-icon select-none"
                      draggable={false}
                    />
                    <img
                      src="/aicodezero-wordmark-light.svg"
                      alt="AI Code Zero"
                      width={1963}
                      height={276}
                      className="preview-empty-logo-img preview-empty-logo-light select-none"
                      draggable={false}
                    />
                    <img
                      src="/aicodezero-wordmark-dark.svg"
                      alt=""
                      aria-hidden="true"
                      width={1963}
                      height={276}
                      className="preview-empty-logo-img preview-empty-logo-dark select-none"
                      draggable={false}
                    />
                  </div>

                  <h4 className="preview-empty-title text-base sm:text-lg font-bold tracking-tight mb-1.5">
                    Live Browser
                  </h4>
                  <p className="preview-empty-subtitle text-xs sm:text-sm max-w-68 leading-relaxed mb-6">
                    Enter a prompt to generate and interact with your app in real-time.
                  </p>

                  {/* Sized to the longest row so the left-aligned rows sit
                      centred under the title instead of in a wider column. */}
                  <div className="flex flex-col gap-2 w-max max-w-full">
                    <div className="preview-empty-pill flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium">
                      <Zap size={14} className="text-amber-500 shrink-0" />
                      <span className="whitespace-nowrap">Instant live rendering</span>
                    </div>
                    <div className="preview-empty-pill flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium">
                      <ShieldAlert size={14} className="text-emerald-500 shrink-0" />
                      <span className="whitespace-nowrap">Sandboxed origin security</span>
                    </div>
                    <div className="preview-empty-pill flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs sm:text-sm font-medium">
                      <Layers size={14} className="text-indigo-500 shrink-0" />
                      <span className="whitespace-nowrap">Tailwind CSS &amp; JS built-in</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
          {(isGenerating || isErrorAutoFix) && (
            <div className={`building-overlay is-${mode}${PREVIEW_MODES[mode].isTouchChrome && orientation === 'landscape' ? ' is-landscape' : ''} absolute inset-0 flex flex-col items-center justify-center z-10 p-6 text-center`}>
              <div className="building-device-status" aria-hidden="true">
                <SystemClock />
                <span className="building-device-title">{tabTitle?.trim() || 'Your Workspace'}</span>
                <span className="building-device-icons">
                  <span className="building-signal"><i /><i /><i /><i /></span>
                  <svg className="building-wifi" viewBox="0 0 16 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                    <path d="M1.2 4.4a9.6 9.6 0 0 1 13.6 0" />
                    <path d="M3.9 7.2a5.8 5.8 0 0 1 8.2 0" />
                    <circle cx="8" cy="10.1" r="1.25" fill="currentColor" stroke="none" />
                  </svg>
                  <span className="building-battery"><i /></span>
                </span>
              </div>
              {/* Only a phone held upright has the camera island at the top. */}
              {mode === 'mobile' && orientation !== 'landscape' && (
                <div className="building-device-notch" aria-hidden="true"><span /></div>
              )}
              {showBuildStatus && (
                <div className="building-main flex flex-col items-center transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)]">
                  <div className="building-spinner relative w-16 h-16 mb-6">
                    <div className="building-spinner-track absolute inset-0 border-4 border-blue-100 rounded-full"></div>
                    <div className="building-spinner-ring absolute inset-0 border-4 border-blue-600 rounded-full border-t-transparent animate-spin"></div>
                    {isThinking ? (
                      <Brain className="building-spinner-glyph absolute inset-0 m-auto text-blue-500 animate-pulse" size={22} />
                    ) : (
                      <Sparkles className="building-spinner-glyph absolute inset-0 m-auto text-blue-500" size={22} />
                    )}
                  </div>
                  <h3 className="building-title text-sm sm:text-base font-semibold text-slate-900 mb-1">
                    {isErrorAutoFix || generationStatus?.includes('Syntax errors found')
                      ? 'Auto Error Checking'
                      : isThinking
                        ? 'Thinking...'
                      : generationStatus?.startsWith('Analyzing') 
                        ? 'Planning...'
                        : 'Building...'}
                  </h3>
                  {isThinking ? (
                    <>
                      <p role="status" className="building-status building-status-live text-xs sm:text-sm text-slate-600 font-medium animate-fade-in-up">
                        Reasoning through your request
                      </p>
                      <span className="building-progress-dots" aria-hidden="true"><i /><i /><i /></span>
                      <p className="building-remaining"><ThinkingElapsed since={thinkingSince} /> elapsed</p>
                    </>
                  ) : isErrorAutoFix || generationStatus?.includes('Syntax errors found') || generationStatus?.startsWith('Analyzing') ? (
                    <p className="building-status text-xs sm:text-sm text-slate-600 font-medium animate-fade-in-up">
                      {generationStatus && !generationStatus.toLowerCase().includes('error') && generationStatus !== 'Synthesizing your app from your prompt.'
                        ? generationStatus
                        : 'Verifying code...'}
                    </p>
                  ) : generationStatus && generationStatus !== 'Synthesizing your app from your prompt.' ? (
                    <p key={generationStatus} className="building-status building-status-live text-xs sm:text-sm text-slate-600 font-medium animate-fade-in-up">
                      {generationStatus}
                    </p>
                  ) : (
                    <BuildingStatusMessage />
                  )}
                  {/* Auto-fix can run past the chat panel's cancel control -- it
                      stays active through the preview settlement window, and the
                      panel is hidden on mobile once the preview takes over. Give
                      the overlay its own stop control so a repair loop is always
                      escapable. */}
                  {isErrorAutoFix && onCancelGeneration && (
                    <button
                      type="button"
                      onClick={onCancelGeneration}
                      className="building-cancel mt-5 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all"
                      aria-label="Cancel"
                      title="Cancel"
                    >
                      <X size={13} strokeWidth={2.75} aria-hidden="true" />
                      <span>Cancel</span>
                    </button>
                  )}
                </div>
              )}
              {isErrorAutoFix && liveCodeRef && (
                <LiveCodePeek
                  codeRef={liveCodeRef}
                  page={liveCodePage}
                  reasoning={streamingReasoning}
                  className="mt-6"
                />
              )}
              {!isErrorAutoFix && (
                <BuildBlueprint
                  studioMode={studioMode}
                  isTouch={PREVIEW_MODES[mode].isTouchChrome}
                  isThinking={isThinking}
                  thinkingSince={thinkingSince}
                  status={generationStatus}
                  page={liveCodePage}
                  codeRef={liveCodeRef}
                  codeSlot={liveCodeRef ? (
                    <LiveCodePeek bare codeRef={liveCodeRef} page={liveCodePage} reasoning={streamingReasoning} />
                  ) : null}
                />
              )}
            </div>
          )}
        </div>

        {mode === 'mobile' ? (
          orientation === 'landscape' ? (
            <>
              {/* Speaker slit & Front camera & Sensor */}
              <div className="device-speaker-slit-landscape animate-fade-in" aria-hidden="true" />
              <div className="device-front-camera-landscape animate-fade-in" aria-hidden="true" />
              <div className="device-sensor-dot-landscape animate-fade-in" aria-hidden="true" />

              {/* Antenna bands */}
              <div className="device-antenna device-antenna-h top-[-2.5px] left-17" aria-hidden="true" />
              <div className="device-antenna device-antenna-h top-[-2.5px] right-17" aria-hidden="true" />
              <div className="device-antenna device-antenna-h bottom-[-2.5px] left-17" aria-hidden="true" />
              <div className="device-antenna device-antenna-h bottom-[-2.5px] right-17" aria-hidden="true" />

              {/* Hardware buttons */}
              <div className="device-hw-btn-landscape -top-0.75 left-20 h-0.75 w-6 rounded-t-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn-landscape -top-0.75 left-29.5 h-0.75 w-11 rounded-t-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn-landscape -top-0.75 left-43 h-0.75 w-11 rounded-t-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn-landscape -bottom-0.75 left-32.5 h-0.75 w-16 rounded-b-xs animate-fade-in" aria-hidden="true" />

              {/* Home Indicator (right bezel) */}
              <div className="absolute right-2.25 inset-y-0 flex items-center justify-center z-20 pointer-events-none animate-fade-in">
                <div className="device-home-indicator-bar-landscape"></div>
              </div>
            </>
          ) : (
            <>
              {/* Speaker slit & Front camera & Sensor */}
              <div className="device-speaker-slit animate-fade-in" aria-hidden="true" />
              <div className="device-front-camera animate-fade-in" aria-hidden="true" />
              <div className="device-sensor-dot animate-fade-in" aria-hidden="true" />

              {/* Antenna bands */}
              <div className="device-antenna device-antenna-v left-[-2.5px] top-17" aria-hidden="true" />
              <div className="device-antenna device-antenna-v left-[-2.5px] bottom-17" aria-hidden="true" />
              <div className="device-antenna device-antenna-v right-[-2.5px] top-17" aria-hidden="true" />
              <div className="device-antenna device-antenna-v right-[-2.5px] bottom-17" aria-hidden="true" />

              {/* Hardware buttons */}
              <div className="device-hw-btn -left-0.75 top-20 w-0.75 h-6 rounded-l-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn -left-0.75 top-29.5 w-0.75 h-11 rounded-l-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn -left-0.75 top-43 w-0.75 h-11 rounded-l-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn -right-0.75 top-32.5 w-0.75 h-16 rounded-r-xs animate-fade-in" aria-hidden="true" />

              {/* Home Indicator (bottom bezel) */}
              <div className="absolute bottom-2.25 inset-x-0 flex justify-center z-20 pointer-events-none animate-fade-in">
                <div className="device-home-indicator-bar"></div>
              </div>
            </>
          )
        ) : mode === 'tablet' ? (
          // Same hardware vocabulary as the phone (.device-hw-btn etc.),
          // laid out like a current tablet: front camera centred in the
          // bezel, power key on the top edge, volume keys high on the right.
          // Landscape maps edges the way the phone does (top -> left,
          // right -> bottom).
          orientation === 'landscape' ? (
            <>
              <div className="device-front-camera-landscape device-tablet-camera animate-fade-in" aria-hidden="true" />

              <div className="device-antenna device-antenna-h top-[-2.5px] left-24" aria-hidden="true" />
              <div className="device-antenna device-antenna-h top-[-2.5px] right-24" aria-hidden="true" />
              <div className="device-antenna device-antenna-h bottom-[-2.5px] left-24" aria-hidden="true" />
              <div className="device-antenna device-antenna-h bottom-[-2.5px] right-24" aria-hidden="true" />

              <div className="device-hw-btn -left-0.75 bottom-16 w-0.75 h-12 rounded-l-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn-landscape -bottom-0.75 left-16 h-0.75 w-11 rounded-b-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn-landscape -bottom-0.75 left-30 h-0.75 w-11 rounded-b-xs animate-fade-in" aria-hidden="true" />

              <div className="absolute right-2.25 inset-y-0 flex items-center justify-center z-20 pointer-events-none animate-fade-in">
                <div className="device-home-indicator-bar-landscape device-tablet-home-indicator"></div>
              </div>
            </>
          ) : (
            <>
              <div className="device-front-camera device-tablet-camera animate-fade-in" aria-hidden="true" />

              <div className="device-antenna device-antenna-v left-[-2.5px] top-24" aria-hidden="true" />
              <div className="device-antenna device-antenna-v left-[-2.5px] bottom-24" aria-hidden="true" />
              <div className="device-antenna device-antenna-v right-[-2.5px] top-24" aria-hidden="true" />
              <div className="device-antenna device-antenna-v right-[-2.5px] bottom-24" aria-hidden="true" />

              <div className="device-hw-btn-landscape -top-0.75 right-16 h-0.75 w-12 rounded-t-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn -right-0.75 top-16 w-0.75 h-11 rounded-r-xs animate-fade-in" aria-hidden="true" />
              <div className="device-hw-btn -right-0.75 top-30 w-0.75 h-11 rounded-r-xs animate-fade-in" aria-hidden="true" />

              <div className="absolute bottom-2.25 inset-x-0 flex justify-center z-20 pointer-events-none animate-fade-in">
                <div className="device-home-indicator-bar device-tablet-home-indicator"></div>
              </div>
            </>
          )
        ) : null}
      </div>
    </div>
  );
}
