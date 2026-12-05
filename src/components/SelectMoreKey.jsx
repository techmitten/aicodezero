import { BoxSelect } from 'lucide-react';

// Click-to-edit's select mode key (ElementToolbar, ElementGroupToolbar). On a
// touchscreen there is no Shift key and a finger drag scrolls, so neither
// Shift+click nor the selection box can pick several elements: with this on,
// every tap on the page adds an element or takes it out again. Shown on
// touchscreens, and wherever select mode is already on.

const coarsePointer = () => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);

export default function SelectMoreKey({ on = false, onToggle }) {
  if (!onToggle || (!on && !coarsePointer())) return null;
  return (
    <button
      type="button"
      onClick={() => onToggle(!on)}
      aria-pressed={on}
      className="nav-btn nav-ghost element-bar-btn element-bar-select-more"
      data-tip={on ? 'Tap elements to add or remove them. Tap again to stop' : 'Pick several elements: each tap adds or removes one'}
    >
      <BoxSelect size={15} aria-hidden="true" />
      <span>{on ? 'Selecting' : 'Select more'}</span>
    </button>
  );
}
