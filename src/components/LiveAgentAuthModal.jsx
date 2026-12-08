import { KeyRound, Loader2, LockKeyhole, ShieldCheck } from 'lucide-react';
import Modal, { ModalCloseButton } from './Modal';
import { PRIMARY_BUTTON } from './SettingControls';

/**
 * Minimal sign-in prompt shown when an unauthenticated user submits a task in Live Agent.
 */
export default function LiveAgentAuthModal({
  open,
  authEnabled = true,
  authLoaded = true,
  onSignIn,
  onSignUp,
  onClose,
}) {
  if (!open) return null;

  return (
    <Modal
      zIndex={80}
      cardClass="w-full max-w-md bg-surface rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-scale-in flex flex-col"
      cardProps={{ role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'live-agent-auth-modal-title' }}
    >
      <div className="shrink-0 px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
            <LockKeyhole size={16} aria-hidden="true" />
          </span>
          <h2 id="live-agent-auth-modal-title" className="text-base font-semibold text-slate-900 truncate">
            Sign in to run Live Agent
          </h2>
        </div>
        <ModalCloseButton onClick={onClose} />
      </div>

      <div className="p-6 space-y-4">
        <p className="text-sm text-slate-600 leading-relaxed">
          Live Agent spins up a private Linux sandbox to run code, install packages, and preview results. Sign in so your session and files stay tied to your account.
        </p>

        <ul className="space-y-2.5 text-sm text-slate-600">
          <li className="flex items-start gap-2.5">
            <ShieldCheck size={16} className="shrink-0 mt-0.5 text-slate-500" aria-hidden="true" />
            <span>Isolated sandbox bound to your account, auto-cleaned when idle.</span>
          </li>
          <li className="flex items-start gap-2.5">
            <KeyRound size={16} className="shrink-0 mt-0.5 text-slate-500" aria-hidden="true" />
            <span>Uses your own AI provider key from Settings &rarr; AI.</span>
          </li>
        </ul>

        {!authLoaded && (
          <div className="flex items-center gap-2 text-xs text-slate-500 pt-1" role="status">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span>Checking your sign-in status…</span>
          </div>
        )}

        {authLoaded && !authEnabled && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600" role="status">
            Sign-in is not configured on this server yet. Add Clerk keys to enable Live Agent.
          </div>
        )}
      </div>

      <div className="shrink-0 bg-slate-50 px-6 py-4 flex items-center justify-end gap-2.5">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-800 transition-colors"
        >
          Cancel
        </button>
        {authLoaded && authEnabled && (
          <>
            {onSignUp && (
              <button
                type="button"
                onClick={() => {
                  onClose?.();
                  onSignUp();
                }}
                className="rounded-lg border border-slate-200 bg-surface px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 transition-colors"
              >
                Create account
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onClose?.();
                onSignIn?.();
              }}
              className={PRIMARY_BUTTON}
            >
              Sign in
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
