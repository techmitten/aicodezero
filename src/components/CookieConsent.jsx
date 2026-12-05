import { useEffect, useState } from 'react';
import { Cookie, ShieldCheck } from 'lucide-react';
import Modal, { ModalCloseButton } from './Modal';
import { ConfirmedLink } from './ExternalLinkConfirm';
import { PRIMARY_BUTTON, SECONDARY_BUTTON, Switch } from './SettingControls';
import { PRIVACY_URL } from '../lib/legal';
import {
  applyCookieConsent,
  isWebRuntime,
  loadCookieConsent,
  onCookieConsentChange,
  onOpenCookiePreferences,
  saveCookieConsent,
} from '../lib/cookieConsent';

export default function CookieConsent({ ready = true }) {
  const isWeb = isWebRuntime();
  const [consent, setConsent] = useState(() => (isWeb ? loadCookieConsent() : null));
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [analyticsDraft, setAnalyticsDraft] = useState(() => Boolean(consent?.analytics));

  useEffect(() => {
    if (!isWeb) return undefined;
    const current = loadCookieConsent();
    if (current) applyCookieConsent(current);
    const unsubConsent = onCookieConsentChange((next) => {
      setConsent(next);
      setAnalyticsDraft(Boolean(next?.analytics));
    });
    const unsubPrefs = onOpenCookiePreferences(() => {
      const latest = loadCookieConsent();
      setAnalyticsDraft(Boolean(latest?.analytics));
      setPreferencesOpen(true);
    });
    return () => {
      unsubConsent();
      unsubPrefs();
    };
  }, [isWeb]);

  useEffect(() => {
    if (!preferencesOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setPreferencesOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [preferencesOpen]);

  if (!isWeb) return null;

  const acceptAll = () => {
    saveCookieConsent({ analytics: true });
    setPreferencesOpen(false);
  };

  const savePreferences = () => {
    saveCookieConsent({ analytics: analyticsDraft });
    setPreferencesOpen(false);
  };

  const openCustomize = () => {
    setAnalyticsDraft(Boolean(consent?.analytics));
    setPreferencesOpen(true);
  };

  const showBanner = ready && !consent && !preferencesOpen;

  return (
    <>
      {showBanner && (
        <section
          aria-label="Cookie consent"
          className="fixed bottom-4 left-4 right-4 sm:left-4 sm:right-auto sm:max-w-md z-80 rounded-2xl border border-slate-200 dark:border-white/15 bg-surface dark:bg-[#1b1c20] p-4 sm:p-5 shadow-xl dark:shadow-[0_20px_48px_rgba(0,0,0,0.85)] dark:ring-1 dark:ring-white/10 text-sm text-slate-700"
        >
          <div className="flex items-start gap-3">
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-white/10 text-slate-900">
              <Cookie size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-semibold text-slate-900">Cookie preferences</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                We use essential browser storage for your projects, settings, and session, and optional analytics cookies (Umami and Microsoft Clarity) to improve the web app.{' '}
                <ConfirmedLink
                  href={PRIVACY_URL}
                  why="The Privacy Policy is published on the AI Code Zero website, not inside the app."
                  className="font-semibold text-indigo-600 hover:underline"
                >
                  Privacy Policy
                </ConfirmedLink>
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={openCustomize}
              className={SECONDARY_BUTTON}
            >
              Customize
            </button>
            <button
              type="button"
              onClick={acceptAll}
              className={`${PRIMARY_BUTTON} px-3.5 py-1.5`}
            >
              Accept all
            </button>
          </div>
        </section>
      )}

      {preferencesOpen && (
        <Modal
          zIndex={90}
          cardProps={{
            role: 'dialog',
            'aria-modal': 'true',
            'aria-labelledby': 'cookie-prefs-title',
          }}
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
            <div className="flex items-center gap-2.5">
              <Cookie size={18} className="text-slate-700" aria-hidden="true" />
              <h2 id="cookie-prefs-title" className="text-base font-semibold text-slate-900">
                Cookie preferences
              </h2>
            </div>
            <ModalCloseButton onClick={() => setPreferencesOpen(false)} />
          </div>

          <div className="divide-y divide-slate-200 px-5 py-4 text-sm">
            <p className="pb-4 text-xs leading-relaxed text-slate-600">
              Choose which cookies and browser storage AI Code Zero may use on the web. You can change your choice anytime in{' '}
              <span className="font-semibold text-slate-700">Settings → About → Legal</span>.{' '}
              <ConfirmedLink
                href={PRIVACY_URL}
                why="The Privacy Policy is published on the AI Code Zero website, not inside the app."
                className="font-semibold text-indigo-600 hover:underline"
              >
                Privacy Policy
              </ConfirmedLink>
            </p>

            <div className="py-4 flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">Essential storage &amp; cookies</h3>
                  <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                    <ShieldCheck size={12} aria-hidden="true" />
                    Always on
                  </span>
                </div>
                <p className="mt-1 text-xs leading-snug text-slate-600">
                  Required to save your projects locally, remember your theme and workspace settings, keep your sign-in session, and store your cookie preference.
                </p>
              </div>
            </div>

            <div className="pt-4 flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h3 id="cookie-pref-analytics" className="text-sm font-semibold text-slate-900">
                  Analytics
                </h3>
                <p id="cookie-pref-analytics-desc" className="mt-1 text-xs leading-snug text-slate-600">
                  Helps us understand feature usage and page performance via Umami and Microsoft Clarity. Your prompts and generated app code are never sent to analytics.
                </p>
              </div>
              <Switch
                checked={analyticsDraft}
                onChange={setAnalyticsDraft}
                labelledBy="cookie-pref-analytics"
                describedBy="cookie-pref-analytics-desc"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3.5">
            <button
              type="button"
              onClick={savePreferences}
              className={SECONDARY_BUTTON}
            >
              Save preferences
            </button>
            <button
              type="button"
              onClick={acceptAll}
              className={`${PRIMARY_BUTTON} px-4 py-1.5`}
            >
              Accept all
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
