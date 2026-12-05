import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

const MENU_WIDTH = 220;
const GAP = 6;

// A small menu that opens beside a side-rail key (the Help key). Portaled to
// <body> with fixed positioning so the rail can't clip it; it stays in the
// rail's React tree, so hovering it keeps a peeking rail open, and
// `data-hero-rail-popover` tells the rail's focus tracking it still counts as
// inside the rail. Items are elements with role="menuitem" (or
// menuitemcheckbox); use `railMenuItemClass` for their look.
export const railMenuItemClass = 'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium text-slate-700 transition-colors duration-150 hover:bg-slate-200/75 hover:text-slate-900 focus-visible:bg-slate-200/75 focus-visible:text-slate-900 focus-visible:outline-none aria-checked:bg-slate-200/60 aria-checked:text-slate-900 dark:hover:bg-white/10 dark:hover:text-white dark:focus-visible:bg-white/10 dark:focus-visible:text-white dark:aria-checked:bg-white/10 dark:aria-checked:text-white [&_svg]:transition-transform [&_svg]:duration-150 hover:[&_svg]:scale-110';

export default function RailMenu({ open, onClose, anchorRef, label, focusOnOpen = true, onMouseEnter, onMouseLeave, children }) {
  const menuRef = useRef(null);

  // To the right of the key, bottom edges aligned so it grows upward from
  // keys near the foot of the rail. Set before paint.
  useLayoutEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const menu = menuRef.current;
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!menu || !rect) return;
      const top = Math.min(rect.bottom - menu.offsetHeight, window.innerHeight - 8 - menu.offsetHeight);
      const left = Math.min(rect.right + GAP, window.innerWidth - MENU_WIDTH - 8);
      menu.style.top = `${Math.max(8, top)}px`;
      menu.style.left = `${Math.max(8, left)}px`;
    };
    place();
    // The rail can still be animating its width (hover peek) when the menu opens;
    // re-place once it settles so the menu never jumps later, e.g. on click.
    document.addEventListener('transitionend', place, true);
    return () => document.removeEventListener('transitionend', place, true);
  }, [open, anchorRef]);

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
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [open, anchorRef, focusOnOpen]);

  const onKeyDown = (event) => {
    const items = [...(menuRef.current?.querySelectorAll('[role^="menuitem"]') || [])];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      // Handled here so the rail's own Escape (fold a peek) doesn't also fire.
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
      data-hero-rail-popover=""
      onKeyDown={onKeyDown}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className="fixed z-80 rounded-xl border border-slate-200 bg-surface p-1 shadow-xl animate-fade-in"
      style={{ width: MENU_WIDTH, top: -9999, left: -9999 }}
    >
      {children}
    </div>,
    document.body,
  );
}
