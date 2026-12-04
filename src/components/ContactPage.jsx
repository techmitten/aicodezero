import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, CircleAlert, Send } from 'lucide-react';
import '../styles/app/contact-page.css';
import { PRIVACY_URL } from '../lib/legal';
import {
  MAX_CONTACT_LENGTH, MAX_CONTACT_NAME_LENGTH, MAX_CONTACT_SUBJECT_LENGTH,
  sendContactMessage, validateContact,
} from '../lib/contact';

const WEB3FORMS_PRIVACY_URL = 'https://web3forms.com/privacy';

// General Contact page opened from Help > Contact in HeroSidebar.
// Submits to Web3Forms via lib/contact.js.
export default function ContactPage({ onBack }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  // Bot protection (see lib/aicodezeroInbox.js): a hidden honeypot and when
  // the form opened.
  const [botcheck, setBotcheck] = useState(false);
  const [openedAt] = useState(() => Date.now());
  // idle | sending | sent | error
  const [state, setState] = useState('idle');
  const [result, setResult] = useState('');
  const abortRef = useRef(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = async (event) => {
    event.preventDefault();
    const problem = validateContact({ name, email, message });
    if (problem) {
      setState('error');
      setResult(problem);
      return;
    }
    setState('sending');
    setResult('');
    abortRef.current = new AbortController();
    const outcome = await sendContactMessage(
      { name, email, subject, message, botcheck, openedAt },
      { signal: abortRef.current.signal },
    );
    if (abortRef.current?.signal.aborted) return;
    setState(outcome.ok ? 'sent' : 'error');
    setResult(outcome.message);
  };

  const resetForm = () => {
    setSubject('');
    setMessage('');
    setState('idle');
    setResult('');
  };

  const sending = state === 'sending';

  return (
    <main id="contact-page" className="contact-page mx-auto w-full max-w-3xl flex-1 px-4 sm:px-6 md:px-10" aria-labelledby="contact-page-title">
      <button type="button" onClick={onBack} className="studio-nav-link studio-focus contact-page-back">
        <ArrowLeft size={16} aria-hidden="true" /> Back
      </button>

      <header className="contact-page-header">
        <span className="studio-eyebrow"><span className="studio-eyebrow-dot" aria-hidden="true" /> Get in touch</span>
        <h1 id="contact-page-title" className="studio-text-strong">Contact <span>us.</span></h1>
        <p className="studio-text-muted">Questions, support requests, or partnership ideas — send us a note and we’ll reply by email.</p>
      </header>

      <section className="contact-page-card" aria-label="Contact form">
        {state === 'sent' ? (
          <div className="flex flex-col items-center py-8 text-center">
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500 ring-8 ring-emerald-500/10">
              <CheckCircle2 size={28} aria-hidden="true" />
            </span>
            <p role="status" className="mt-5 text-lg font-semibold studio-text-strong">{result}</p>
            <p className="mt-2 max-w-md text-sm studio-text-muted">
              We’ve received your message and will get back to you at <span className="font-medium studio-text-strong">{email.trim()}</span>.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-3">
              <button type="button" onClick={resetForm} className="studio-ghost-btn studio-focus contact-page-secondary">
                Send another message
              </button>
              <button type="button" onClick={onBack} className="studio-focus contact-page-submit">
                Back to studio
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="contact-name" className="block text-sm font-semibold studio-text-strong">
                  Name
                </label>
                <input
                  id="contact-name"
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={MAX_CONTACT_NAME_LENGTH}
                  autoComplete="name"
                  placeholder="Your name"
                  required
                  className="contact-page-input"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="contact-email" className="block text-sm font-semibold studio-text-strong">
                  Email
                </label>
                <input
                  id="contact-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  autoComplete="email"
                  placeholder="you@example.com"
                  required
                  className="contact-page-input"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="contact-subject" className="block text-sm font-semibold studio-text-strong">
                Subject <span className="font-normal studio-text-soft">(optional)</span>
              </label>
              <input
                id="contact-subject"
                type="text"
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                maxLength={MAX_CONTACT_SUBJECT_LENGTH}
                placeholder="What’s this about?"
                className="contact-page-input"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="contact-message" className="block text-sm font-semibold studio-text-strong">
                Message
              </label>
              <textarea
                id="contact-message"
                rows={4}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={MAX_CONTACT_LENGTH}
                placeholder="How can we help?"
                required
                className="contact-page-input resize-y"
              />
              <p className="text-right text-xs tabular-nums studio-text-soft" aria-hidden="true">
                {message.length} / {MAX_CONTACT_LENGTH}
              </p>
            </div>

            {/* Honeypot: clipped out of view rather than display:none, which
                some bots skip; hidden from screen readers and the Tab order. */}
            <div aria-hidden="true" className="sr-only">
              <label htmlFor="contact-botcheck">Leave this unticked</label>
              <input
                id="contact-botcheck"
                type="checkbox"
                name="botcheck"
                tabIndex={-1}
                autoComplete="off"
                checked={botcheck}
                onChange={(event) => setBotcheck(event.target.checked)}
              />
            </div>

            {state === 'error' && result && (
              <p role="alert" className="flex items-start gap-2 text-sm text-red-500">
                <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{result}</span>
              </p>
            )}

            <div className="flex flex-col gap-3 border-t border-(--sc-line) pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs leading-relaxed studio-text-soft sm:max-w-md">
                Only what you enter here is sent via Web3Forms. By sending a message you agree to our{' '}
                <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="contact-page-link studio-focus">Privacy Policy</a>
                {' '}and{' '}
                <a href={WEB3FORMS_PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="contact-page-link studio-focus">Web3Forms&rsquo; privacy policy</a>.
              </p>
              <button type="submit" disabled={sending} className="studio-focus contact-page-submit shrink-0">
                {!sending && <Send size={15} aria-hidden="true" />}
                {sending ? 'Sending…' : 'Send message'}
              </button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
