import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Eye, LogIn } from 'lucide-react';
import { ConfirmedLink } from './ExternalLinkConfirm';
import Modal, { ModalCloseButton } from './Modal';
import { SECONDARY_BUTTON } from './SettingControls';
import { useExternalConfirm } from '../hooks/useExternalConfirm';
import { agentStatus } from '../lib/agent';
import { pollinationsCheckLogin, pollinationsStartLogin } from '../lib/pollinations';
import { POLLINATIONS_EARNINGS } from '../lib/pollinationsApp';

const SIGN_IN_POLL_MS = 3000;

// The Pollinations sign-in, shown when the Agent can't run on the saved one:
// none, expired, or without the Machines permission (`machines`). The same
// sign-in as Settings → Extensions → Pollinations, so it replaces that one.
export default function PollinationsSignIn({ machines, waiting, onSignedIn }) {
  const { ask, dialog } = useExternalConfirm();
  // idle | starting | waiting | checking
  const [step, setStep] = useState('idle');
  const [code, setCode] = useState(null);
  const [error, setError] = useState('');
  const [needsMachines, setNeedsMachines] = useState(machines);
  const [showStepsImage, setShowStepsImage] = useState(false);
  const timer = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const poll = async () => {
    const result = await pollinationsCheckLogin();
    if (!mounted.current) return;
    if (result.pending) {
      timer.current = setTimeout(poll, SIGN_IN_POLL_MS);
      return;
    }
    setCode(null);
    if (!result.signedIn) {
      setError(result.error || 'The sign-in didn’t finish. Try again.');
      setStep('idle');
      return;
    }
    setStep('checking');
    const status = await agentStatus();
    if (!mounted.current) return;
    if (status.signedIn && status.machines !== false) {
      onSignedIn();
      return;
    }
    setNeedsMachines(Boolean(status.signedIn));
    setError(status.signedIn
      ? '“Run hosted sandboxes” wasn’t checked, so the Agent can’t use a computer. Sign in again and check “Run hosted sandboxes”.'
      : status.error || 'The sign-in didn’t finish. Try again.');
    setStep('idle');
  };

  const start = async () => {
    setError('');
    setStep('starting');
    const result = await pollinationsStartLogin();
    if (!mounted.current) return;
    if (result.error) {
      setError(result.error);
      setStep('idle');
      return;
    }
    setCode(result);
    setStep('waiting');
    try { window.open(result.verificationUrl, '_blank', 'noopener,noreferrer'); } catch { /* blocked */ }
    timer.current = setTimeout(poll, SIGN_IN_POLL_MS);
  };

  const cancel = () => {
    clearTimeout(timer.current);
    setCode(null);
    setStep('idle');
  };

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-white/70 px-3 py-3 text-sm text-slate-700 dark:border-white/10 dark:bg-white/5">
      {dialog}
      <div className="flex items-start gap-2">
        <LogIn size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p>
            {needsMachines
              ? 'Your Pollinations sign-in doesn’t allow Linux computers. Sign in again and check “Run hosted sandboxes” on the Pollinations page.'
              : 'The Agent runs on your own Pollinations account. Sign in, and check “Run hosted sandboxes” on the Pollinations page so it can use a Linux computer.'}
            {waiting && ' Your message is sent once you’re signed in.'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Its replies and computer time are paid from your Pollen, within the budget you set there.
            {POLLINATIONS_EARNINGS && ' Using Pollinations through AI Code Zero costs 25% more than using it directly; the extra supports AI Code Zero.'}
          </p>
        </div>
      </div>
      {step === 'waiting' && code ? (
        <div className="space-y-1.5 pl-6 text-xs">
          <p>
            Approve AI Code Zero on the Pollinations page that opened. If no page opened,{' '}
            <ConfirmedLink href={code.verificationUrl} site="Pollinations" why="To approve AI Code Zero on your Pollinations account." className="inline-flex items-center gap-1 font-semibold underline">
              open it here<ExternalLink size={11} aria-hidden="true" />
            </ConfirmedLink>.
          </p>
          <p>If Pollinations asks for a code, enter: <span className="select-all font-mono text-sm font-bold tracking-wider">{code.userCode}</span></p>
          <p role="status" className="text-slate-500 dark:text-slate-400">Waiting for you to approve…</p>
          <button type="button" onClick={cancel} className="cursor-pointer font-semibold underline">Cancel</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          <button
            type="button"
            onClick={() => ask({ site: 'Pollinations', url: 'https://enter.pollinations.ai', why: 'To sign in to your Pollinations account and approve AI Code Zero. Pollinations hosts the sign-in, so AI Code Zero never sees your password.' }, start)}
            disabled={step !== 'idle'}
            className="brand-fill-text cursor-pointer rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:cursor-default disabled:opacity-60"
          >
            {step === 'starting' ? 'Starting…' : step === 'checking' ? 'Checking…' : 'Sign in with Pollinations'}
          </button>
          <button
            type="button"
            onClick={() => setShowStepsImage(true)}
            className={`${SECONDARY_BUTTON} px-3! py-1.5! text-xs!`}
          >
            <Eye size={13} aria-hidden="true" />
            Show Me
          </button>
        </div>
      )}
      {showStepsImage && createPortal(
        <Modal
          zIndex={80}
          cardClass="w-full max-w-2xl bg-surface rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-scale-in flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[90vh]"
        >
          <div className="shrink-0 px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Pollinations sign-in steps</h3>
            <ModalCloseButton onClick={() => setShowStepsImage(false)} />
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-4 bg-slate-50 flex">
            <img
              src={`${import.meta.env.BASE_URL}pollinations_steps.jpg`}
              alt="Pollinations approval page showing where to check Run hosted sandboxes"
              className="m-auto block max-h-[75vh] h-auto w-auto max-w-full rounded-lg object-contain"
            />
          </div>
        </Modal>,
        document.body,
      )}
      {error && <p role="alert" className="pl-6 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

export function PollinationsSignInModal({ machines, onClose, onSignedIn }) {
  return (
    <Modal
      zIndex={70}
      cardClass="w-full max-w-md xl:max-w-lg bg-surface rounded-2xl shadow-xl border border-slate-200 overflow-hidden animate-scale-in flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[90vh]"
    >
      <div className="shrink-0 px-6 py-4 border-b border-slate-100 flex items-center justify-between">
        <h2 className="text-base font-semibold text-slate-900">Sign in to Pollinations</h2>
        <ModalCloseButton onClick={onClose} />
      </div>
      <div className="p-5 overflow-y-auto">
        <PollinationsSignIn machines={machines} waiting={false} onSignedIn={onSignedIn} />
      </div>
    </Modal>
  );
}
