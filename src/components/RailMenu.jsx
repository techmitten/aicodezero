import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const MENU_WIDTH = 220;
const GAP = 6;
const EDGE = 8;

// A small menu that opens beside a side-rail key (Help, History, Import &
// Export). Portaled to <body> with fixed positioning so the rail can't clip
// it. `align` lines its bottom edge up with the key's (it grows upward, for
// keys near the foot of the rail) or its top edge (it grows downward, for
// keys near the top). A long menu (History) scrolls inside the window.
// Items are elements with role="menuitem" (or menuitemcheckbox); use
// `railMenuItemClass` for their look.
export const railMenuItemClass = 'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-200/75 hover:text-slate-900 focus-visible:bg-slate-200/75 focus-visible:text-slate-900 focus-visible:outline-none aria-checked:bg-slate-200/60 aria-checked:text-slate-900 dark:hover:bg-white/10 dark:hover:text-white dark:focus-visible:bg-white/10 dark:focus-visible:text-white dark:aria-checked:bg-white/10 dark:aria-checked:text-white [&_svg]:transition-transform [&_svg]:duration-150 hover:[&_svg]:scale-110';

export default function RailMenu({ open, onClose, anchorRef, label, focusOnOpen = true, onMouseEnter, onMouseLeave, align = 'bottom', width = MENU_WIDTH, children }) {
  const menuRef = useRef(null);

  // To the right of the key, kept inside the window. Set before paint.
  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const rect = anchorRef.current?.getBoundingClientRect();
    if (!menu || !rect) return;
    const height = menu.offsetHeight;
    const wanted = align === 'top' ? rect.top : rect.bottom - height;
    const top = Math.min(wanted, window.innerHeight - EDGE - height);
    const left = Math.min(rect.right + GAP, window.innerWidth - width - EDGE);
    menu.style.top = `${Math.max(EDGE, top)}px`;
    menu.style.left = `${Math.max(EDGE, left)}px`;
  }, [open, anchorRef, align, width]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return undefined;
    if (focusOnOpen) menuRef.current?.querySelector('[role^="menuitem"]')?.focus({ preventScroll: true });
    const onPointerDown = (event) => {
      if (menuRef.current?.contains(event.target) || anchorRef.current?.contains(event.target)) return;
      onCloseRef.current(false);
    };
    const onDismiss = () => onCloseRef.current(false);
    // Scrolling the page moves the key out from under the menu; scrolling
    // the menu's own list (History) doesn't.
    const onScroll = (event) => {
      if (!menuRef.current?.contains(event.target)) onDismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, anchorRef, focusOnOpen]);

  const onKeyDown = (event) => {
    const items = [...(menuRef.current?.querySelectorAll('[role^="menuitem"]') || [])];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      // Handled here so an outer Escape handler doesn't also fire.
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      items[event.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (event.key === 'Tab') {
      onClose(false);
    }
  };

  if (!open) return null;
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="rail-menu fixed z-80 overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-surface p-1 shadow-xl animate-fade-in chat-scrollbar"
      style={{ width, maxHeight: `calc(100vh - ${EDGE * 2}px)`, top: -9999, left: -9999 }}
    >
      {children}
    </div>,
    document.body,
  );
}
