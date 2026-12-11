import { useRef } from 'react';

// Tab lands on the selected mode and arrow keys move between modes.
const MODES = [
  { id: 'build', label: 'Build', hint: 'Build: your message changes the project' },
  { id: 'ask', label: 'Ask', hint: 'Ask: get an answer without changing anything' },
];

export default function ChatModeToggle({ chatMode, onChatModeChange, disabled = false, className = '' }) {
  const selected = chatMode === 'ask' ? 'ask' : 'build';
  const refs = useRef({});
  const choose = (id) => {
    if (id !== chatMode) onChatModeChange(id);
  };
  const handleKeyDown = (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const next = selected === 'build' ? 'ask' : 'build';
    choose(next);
    refs.current[next]?.focus();
  };
  return (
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
  );
}
