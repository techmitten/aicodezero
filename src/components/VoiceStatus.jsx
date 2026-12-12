import { useState } from 'react';

// The voice input status under the prompt: one quiet line that opens and
// closes smoothly and keeps the same shape in every state. A small mark, a
// short label, then the next step in a softer tone (the part that gives way
// on narrow screens). The download shows a slim bar with a fixed-width
// percentage, so nothing moves as the numbers change.
//
// `state` is one of starting, listening, transcribing, downloading, ready,
// or null when there is nothing to say. While the row closes it keeps showing
// the last state, so it doesn't empty out before it has collapsed.

const touchScreen = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

function describe(state, progress) {
  const verb = touchScreen() ? 'Tap' : 'Click';
  switch (state) {
    case 'starting':
      return { label: 'Starting microphone…' };
    case 'listening':
      return { label: 'Listening', hint: `${verb} the mic to finish`, speech: `Listening. ${verb} the microphone when you're done.` };
    case 'transcribing':
      return { label: 'Transcribing…' };
    case 'downloading':
      return progress == null
        ? { label: 'Preparing voice input…' }
        : { label: 'Downloading voice model', speech: 'Downloading the voice model' };
    case 'ready':
      return { label: 'Voice input ready', hint: `${verb} the mic to speak`, speech: `Voice input is ready. ${verb} the microphone to speak.` };
    default:
      return { label: '' };
  }
}

export default function VoiceStatus({ state, progress }) {
  const [shown, setShown] = useState(state);
  if (state && state !== shown) setShown(state);
  const open = Boolean(state);
  const view = state || shown;
  const { label, hint, speech } = describe(view, progress);
  const percent = view === 'downloading' && progress != null ? Math.max(0, Math.min(100, Math.round(progress))) : null;

  return (
    <div className={`voice-status${open ? ' is-open' : ''}`}>
      {/* Screen readers hear each state once, in full, not the percentages. */}
      <span role="status" className="sr-only">{open ? (speech || label) : ''}</span>
      <div className="voice-status-clip" aria-hidden="true">
        {view && (
          <div key={view} className="voice-status-row" data-state={view}>
            <span className="voice-status-mark" />
            <span className="voice-status-label">{label}</span>
            {view === 'downloading' && (
              <>
                <span className={`voice-status-bar${percent == null ? ' is-indeterminate' : ''}`}>
                  <span style={percent == null ? undefined : { width: `${percent}%` }} />
                </span>
                {percent != null && <span className="voice-status-pct">{percent}%</span>}
              </>
            )}
            {hint && <span className="voice-status-hint">{hint}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
