import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Flag, Loader2, Send } from 'lucide-react';
import Modal, { ModalCloseButton } from './Modal';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './SettingControls';
import { isDesktop } from '../lib/desktop';
import {
  MAX_REPORT_DETAILS, REPORT_REASONS, onAiImageReportRequest, reportImageFrom, reportImageUrl, sendAiImageReport,
} from '../lib/aiImageReport';

const LABEL_CLASS = 'block text-sm font-semibold text-slate-900';
const INPUT_CLASS = 'w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 transition-colors hover:border-slate-400/70 focus:border-indigo-500 focus:bg-surface focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-white/10 dark:bg-black/40 dark:hover:border-white/20 dark:focus:border-white/40 dark:focus:ring-white/10';
const PRIVACY_URL = 'https://www.aicodezero.com/privacy';
const WEB3FORMS_PRIVACY_URL = 'https://web3forms.com/privacy';
const LINK_CLASS = 'font-medium text-indigo-600 underline underline-offset-2 hover:text-indigo-700 dark:text-slate-900 dark:decoration-white/40 dark:hover:text-white';

const platformName = () => {
  const capacitor = window.Capacitor?.getPlatform?.();
  if (capacitor && capacitor !== 'web') return capacitor;
  return isDesktop ? 'desktop' : 'web';
};

// "Report image": what's wrong, optional details and email, and the image as
// it will be sent (512×512). Escape closes only this dialog.
function AiImageReportModal({ request, onClose }) {
  // A public URL (Pollinations) is sent as is; anything else is scaled to a
  // 512×512 copy here, unless the preview already sent one.
  const url = reportImageUrl(request.url);
  const needsCopy = !url && !request.image && Boolean(request.src);
  const [image, setImage] = useState(url ? '' : request.image || '');
  const [preparing, setPreparing] = useState(needsCopy);
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const [email, setEmail] = useState('');
  const [botcheck, setBotcheck] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const [state, setState] = useState('idle'); // idle | sending | sent | error
  const [result, setResult] = useState('');
  const abortRef = useRef(null);

  useEffect(() => {
    if (!needsCopy) return undefined;
    let live = true;
    reportImageFrom(request.src).then((dataUrl) => {
      if (!live) return;
      setImage(dataUrl);
      setPreparing(false);
    });
    return () => { live = false; };
  }, [request, needsCopy]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = async (event) => {
    event.preventDefault();
    setState('sending');
    setResult('');
    abortRef.current = new AbortController();
    const outcome = await sendAiImageReport({
      reason, details, email, image, url,
      source: request.source, provider: request.provider, prompt: request.prompt, name: request.name,
      botcheck, openedAt,
    }, { signal: abortRef.current.signal, platform: platformName() });
    if (abortRef.current?.signal.aborted) return;
    setState(outcome.ok ? 'sent' : 'error');
    setResult(outcome.message);
  };

  const sending = state === 'sending';
  const shown = image || url;
  return (
    <Modal
      zIndex={90}
      cardClass="w-full max-w-md bg-surface rounded-2xl shadow-xl border border-slate-200 dark:border-white/10 dark:bg-[#0e0e0e] overflow-hidden animate-scale-in flex flex-col max-h-[calc(100dvh-2rem)] sm:max-h-[90vh]"
      cardProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'report-image-title' }}
    >
      <div className="shrink-0 flex items-center gap-3 px-6 py-4 border-b border-slate-100 dark:border-white/10">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-500/10 text-rose-600">
          <Flag size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="report-image-title" className="text-base font-semibold text-slate-900">Report AI image</h2>
          <p className="text-xs text-slate-600">Tell us what’s wrong. A person on the AI Code Zero team reviews every report.</p>
        </div>
        <ModalCloseButton onClick={onClose} />
      </div>
      {state === 'sent' ? (
        <>
          <div className="flex flex-col items-center px-6 py-10 text-center text-sm text-slate-700">
            <CircleCheck size={36} className="text-emerald-600" aria-hidden="true" />
            <p role="status" className="mt-4 font-semibold text-slate-900">{result}</p>
            <p className="mt-1.5 max-w-xs">You can delete the image now; the report keeps its own copy.</p>
          </div>
          <div className="shrink-0 border-t border-slate-100 bg-slate-50 dark:border-white/10 dark:bg-white/[0.02] px-6 py-4 flex justify-end">
            <button type="button" onClick={onClose} autoFocus className={PRIMARY_BUTTON}>Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} noValidate className="flex min-h-0 flex-col">
          <div className="p-6 space-y-5 overflow-y-auto text-sm text-slate-700">
            <div className="flex justify-center">
              {preparing ? (
                <span className="flex h-32 w-32 items-center justify-center rounded-lg border border-slate-200 text-slate-500">
                  <Loader2 size={18} className="animate-spin" aria-label="Preparing the image" />
                </span>
              ) : shown ? (
                <img src={shown} alt="The image being reported" className="h-32 w-32 rounded-lg border border-slate-200 object-contain bg-white" />
              ) : null}
            </div>
            <fieldset className="space-y-2">
              <legend className={LABEL_CLASS}>What’s wrong with it?</legend>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {REPORT_REASONS.map((option) => (
                  <label
                    key={option}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-indigo-400/60 ${
                      reason === option
                        ? 'border-rose-400/80 bg-rose-50/80 text-slate-900 dark:border-white/30 dark:bg-white/[0.07]'
                        : 'border-slate-200 text-slate-600 hover:border-slate-300 hover:bg-slate-50 dark:border-white/10 dark:hover:bg-white/5'
                    }`}
                  >
                    <input type="radio" name="report-reason" value={option} checked={reason === option} onChange={() => setReason(option)} className="accent-rose-600" />
                    {option}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="space-y-1.5">
              <label htmlFor="report-details" className={LABEL_CLASS}>
                Details <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <textarea
                id="report-details"
                rows={3}
                value={details}
                onChange={(event) => setDetails(event.target.value)}
                maxLength={MAX_REPORT_DETAILS}
                className={`${INPUT_CLASS} resize-y`}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="report-email" className={LABEL_CLASS}>
                Your email <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <input
                id="report-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                placeholder="Only if you’d like a reply"
                className={INPUT_CLASS}
              />
            </div>
            <div aria-hidden="true" className="sr-only">
              <label htmlFor="report-botcheck">Leave this unticked</label>
              <input id="report-botcheck" type="checkbox" name="botcheck" tabIndex={-1} autoComplete="off" checked={botcheck} onChange={(event) => setBotcheck(event.target.checked)} />
            </div>
            {state === 'error' && result && (
              <p role="alert" className="flex items-start gap-1.5 text-xs text-red-600">
                <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />{result}
              </p>
            )}
          </div>
          <div className="shrink-0 border-t border-slate-100 bg-slate-50 dark:border-white/10 dark:bg-white/[0.02] px-6 py-4 space-y-3">
            <p className="text-xs leading-snug text-slate-600">
              The report includes this image (its web address, or a copy scaled to 512×512), its prompt if known, and what you type here. It is delivered through Web3Forms. See our{' '}
              <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>Privacy Policy</a>
              {' '}and{' '}
              <a href={WEB3FORMS_PRIVACY_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>Web3Forms&rsquo; privacy policy</a>.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>Cancel</button>
              <button type="submit" disabled={sending || preparing || !reason} className={PRIMARY_BUTTON}>
                {!sending && <Send size={15} aria-hidden="true" />}
                {sending ? 'Sending…' : 'Send report'}
              </button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}

// Mounted once next to the app root: opens the dialog for each
// requestAiImageReport() from anywhere in the app.
export default function AiImageReportHost() {
  const [request, setRequest] = useState(null);
  useEffect(() => onAiImageReportRequest((detail) => setRequest({ ...detail })), []);
  if (!request) return null;
  return <AiImageReportModal key={openedKey(request)} request={request} onClose={() => setRequest(null)} />;
}

let counter = 0;
const keys = new WeakMap();
const openedKey = (request) => {
  if (!keys.has(request)) keys.set(request, ++counter);
  return keys.get(request);
};
