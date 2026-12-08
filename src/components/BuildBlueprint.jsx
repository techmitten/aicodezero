import { useEffect, useState } from 'react';
import { Code2, EyeOff, FileCode2 } from 'lucide-react';
import ThinkingElapsed from './ThinkingElapsed';
import {
  BUILD_STEPS as STEPS,
  BUILD_STEP_REASONING as REASONING,
  BUILD_STEP_CHECKING as CHECKING,
  buildBlueprintStage as rawStage,
} from '../lib/buildMessages';

export default function BuildBlueprint({
  isTouch = false,
  isThinking = false,
  thinkingSince = null,
  status = null,
  page = null,
  codeRef = null,
  codeSlot = null,
}) {
  const [chars, setChars] = useState(0);
  const [lines, setLines] = useState(0);
  const [showCode, setShowCode] = useState(false);
  const [furthest, setFurthest] = useState(0);
  // The Reasoning step is listed only once the model has actually reasoned, so
  // builds with reasoning off don't tick a step that never happened.
  const [hasReasoned, setHasReasoned] = useState(false);

  // Five reads a second is plenty for the line counter.
  useEffect(() => {
    if (!codeRef) return undefined;
    const id = setInterval(() => {
      const text = codeRef.current || '';
      setChars((prev) => (prev === text.length ? prev : text.length));
      let n = 0;
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n += 1;
      setLines((prev) => (prev === n ? prev : n));
    }, 200);
    return () => clearInterval(id);
  }, [codeRef]);

  if (isThinking && !hasReasoned) setHasReasoned(true);
  const next = rawStage({ isThinking, status, hasCode: chars > 0 || Boolean(page?.page), canSeeCode: Boolean(codeRef) });
  if (next > furthest) setFurthest(next);
  // The model reasons again before each tool-calling turn, so "Reasoning" is
  // the active step whenever it is thinking, until the build reaches checks
  // (a repair pass that thinks stays on "Checking for errors").
  const stage = isThinking && furthest < CHECKING ? REASONING : furthest;

  const fileName = page?.page || 'index.html';

  const detail = (index) => {
    if (index !== stage) return null;
    if (index === REASONING && isThinking) return <><ThinkingElapsed since={thinkingSince} /> elapsed</>;
    if (index === 2 && page?.page) {
      return page.total > 1 ? `${page.page} · page ${page.step} of ${page.total}` : page.page;
    }
    if (status && status !== 'Synthesizing your app from your prompt.') return status;
    return null;
  };

  // Reasoning is listed only once the model has actually reasoned.
  const visibleSteps = STEPS.map((_, i) => i).filter((i) => i !== REASONING || hasReasoned);
  const currentDetail = detail(stage);

  return (
    <div className={`build-blueprint${isTouch ? '' : ' is-wide'}${showCode && codeSlot ? ' is-code' : ''}`} role="status" aria-live="polite">
      {showCode && codeSlot ? (
        // An editor window around the stream: the file being written and a
        // numbered gutter (LiveCodePeek sets the line counter).
        <div className="build-blueprint-code">
          <div className="build-blueprint-code-bar" aria-hidden="true">
            <span className="build-blueprint-code-lights"><i /><i /><i /></span>
            <span key={fileName} className="build-blueprint-code-tab">
              <FileCode2 size={12} />
              {fileName}
            </span>
          </div>
          <div className="build-blueprint-code-screen">{codeSlot}</div>
        </div>
      ) : (
        <div className="build-blueprint-frame" aria-hidden="true">
          <img className="build-blueprint-logo" src="/favicon.svg" alt="" />
        </div>
      )}

      {/* Only the current step is named, centred, so step names of different
          lengths never leave a ragged edge. The pips show where it is in the
          sequence; each carries its step name for screen readers. */}
      <div className="build-blueprint-steps">
        <p key={STEPS[stage]} className="build-blueprint-now">{STEPS[stage]}</p>
        {/* Always rendered, so the pips below don't jump as details come and go. */}
        <p key={String(currentDetail ?? '')} className="build-blueprint-step-detail">{currentDetail || '\u00a0'}</p>
        <ol className="build-blueprint-pips" aria-label={`Step ${visibleSteps.indexOf(stage) + 1} of ${visibleSteps.length}`}>
          {visibleSteps.map((i) => {
            const state = i < stage ? 'done' : i === stage ? 'active' : 'todo';
            return (
              <li key={STEPS[i]} className={`build-blueprint-pip is-${state}`} aria-current={state === 'active' ? 'step' : undefined}>
                <span className="sr-only">{STEPS[i]}{state === 'done' ? ', done' : ''}</span>
              </li>
            );
          })}
        </ol>
      </div>

      <div className="build-blueprint-footer">
        {codeRef && lines > 0 && <span className="tabular-nums">{lines.toLocaleString()} lines</span>}
        {codeRef && codeSlot && (
          <button type="button" className="build-blueprint-toggle" onClick={() => setShowCode((v) => !v)} aria-pressed={showCode}>
            {showCode ? <EyeOff size={12} aria-hidden="true" /> : <Code2 size={12} aria-hidden="true" />}
            {showCode ? 'Hide code' : 'Show code'}
          </button>
        )}
      </div>
    </div>
  );
}
