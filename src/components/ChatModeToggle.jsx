import { useRef } from 'react';
import { Hammer, MessageCircleQuestion } from 'lucide-react';

// Tab lands on the selected mode and arrow keys move between modes.
const MODES = [
  { id: 'build', label: 'Build', hint: 'Build: your message changes the project' },
  { id: 'ask', label: 'Ask', hint: 'Ask: get an answer without changing anything' },
];

export default function ChatModeToggle({ chatMode, onChatModeChange, disabled = false, className = '', compactOnPhone = false }) {
  const selected = chatMode === 'ask' ? 'ask' : 'build';
  const next = selected === 'build' ? 'ask' : 'build';
  const ModeIcon = selected === 'build' ? Hammer : MessageCircleQuestion;
  const cycleLabel = onChatModeChange
    ? (selected === 'build' ? 'Build mode. Switch to Ask' : 'Ask mode. Switch to Build')
    : 'Build and Ask are unavailable in Agent studio';
  const refs = useRef({});
  const choose = (id) => {
    if (id !== chatMode) onChatModeChange(id);
  };
  const handleKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    choose(next);
    refs.current[next]?.focus();
  };
  return (
    <>
      {onChatModeChange && (
        <div
          role="radiogroup"
          aria-label="Message mode"
          data-tour="mode"
          className={`chat-mode-switch${className ? ` ${className}` : ''}`}
          onKeyDown={handleKeyDown}
        >
          {MODES.map((mode) => {
            const active = mode.id === selected;
            return (
              <button
                key={mode.id}
                ref={(el) => { refs.current[mode.id] = el; }}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                disabled={disabled}
                onClick={() => choose(mode.id)}
                title={mode.hint}
                className="chat-mode-switch-option"
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      )}
      {compactOnPhone && (
        <button
          type="button"
          onClick={() => choose(next)}
          disabled={disabled || !onChatModeChange}
          aria-label={cycleLabel}
          title={cycleLabel}
          className="chat-mode-cycle composer-key"
        >
          <ModeIcon size={18} aria-hidden="true" />
        </button>
      )}
    </>
  );
}
