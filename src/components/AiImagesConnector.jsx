import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, ExternalLink, Loader2, ShieldCheck, ShieldAlert } from 'lucide-react';
import { ConfirmedLink } from './ExternalLinkConfirm';
import { SettingRow, Switch, SelectMenu, FIELD_CLASS, SECONDARY_BUTTON } from './SettingControls';
import { CONNECTOR_DEFINITIONS } from '../lib/connectors';
import {
  AI_IMAGE_PROVIDERS, aiImageProvidersWithKey, aiImagesFields, aiImagesStatus, saveAiImageKey, forgetAiImageKey, setDefaultAiImageProvider,
} from '../lib/aiImages';

const PROTECTION = {
  keychain: { safe: true, text: 'Your keys are encrypted with your computer’s keychain and never leave this device except to reach the provider.' },
  weak: { safe: false, text: 'No system keychain was found, so your keys are stored with weak protection on this computer. Install or unlock a keyring (such as GNOME Keyring or KWallet) for full encryption.' },
  keystore: { safe: true, text: 'Your keys are encrypted by the Android Keystore and only sent to the provider.' },
  browser: { safe: true, text: 'Your keys are encrypted in this browser (AES-GCM, with a key the browser won’t export) and go straight to the provider, never to AI Code Zero’s server.' },
  memory: { safe: false, text: 'This browser can’t store encrypted keys here (a private window or blocked site data), so keys are kept only until you close the page.' },
};

// One provider's key: a hint and Remove when saved, else a field and Save.
function ProviderKey({ provider, hint, onSaved }) {
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fieldId = `set-ai-images-${provider.id}`;

  const save = async (event) => {
    event.preventDefault();
    if (!draft.trim() || busy) return;
    setBusy(true);
    setError('');
    const result = await saveAiImageKey(provider.id, draft);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    setDraft('');
    onSaved(result);
  };

  const remove = async () => {
    setBusy(true);
    setError('');
    const result = await forgetAiImageKey(provider.id);
    setBusy(false);
    if (result.error) setError(result.error);
    else onSaved(result);
  };

  return (
    <div className="py-4 space-y-2">
      <label htmlFor={fieldId} className="block text-sm font-semibold text-slate-900">{provider.name}</label>
      {hint
        ? (
          <div className="flex flex-wrap items-center gap-3">
            <p role="status" className="inline-flex min-w-0 flex-1 items-start gap-1.5 text-xs text-emerald-600">
              <CircleCheck size={14} className="mt-px shrink-0" aria-hidden="true" />
              {`Connected with the key ending in ${hint}.`}
            </p>
            <button type="button" onClick={remove} disabled={busy} className={SECONDARY_BUTTON}>Remove key</button>
          </div>
        )
        : (
          <form onSubmit={save} className="space-y-2">
            <div className="flex gap-2">
              <input
                id={fieldId}
                type="password"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={provider.placeholder}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={Boolean(error)}
                aria-describedby={`${fieldId}-help`}
                className={`${FIELD_CLASS} font-mono`}
              />
              <button type="submit" className={`${SECONDARY_BUTTON} shrink-0`} disabled={busy || !draft.trim()}>
                {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                {busy ? 'Checking…' : 'Save key'}
              </button>
            </div>
            <p id={`${fieldId}-help`} className="text-xs leading-snug text-slate-600">
              <ConfirmedLink
                href={provider.keyUrl}
                why={`To create or copy the key that lets AI Code Zero make images with ${provider.name}. Keys are made on the provider's own website.`}
                className="inline-flex items-center gap-1 font-semibold text-indigo-600 hover:underline"
              >
                {provider.keyLinkLabel}<ExternalLink size={11} aria-hidden="true" />
              </ConfirmedLink>
            </p>
          </form>
        )}
      {error && (
        <p role="alert" className="inline-flex items-start gap-1.5 text-xs text-red-600">
          <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />{error}
        </p>
      )}
    </div>
  );
}

// Settings → Extensions → AI Images: the switch, a key for each provider and
// the default provider. `state` is the connector's saved state
// (lib/connectors.js); `onChange` merges fields into it, like the other
// connector pages.
export default function AiImagesConnector({ state, onChange }) {
  const [defaultError, setDefaultError] = useState('');
  // How the keys are protected on this host, from the key store.
  const [protection, setProtection] = useState('');
  const withKeys = aiImageProvidersWithKey(state);

  // The keys can change behind our back (another window, a deleted key file),
  // so the key store has the last word on which exist.
  useEffect(() => {
    let live = true;
    aiImagesStatus().then((status) => {
      if (!live || status.error) return;
      setProtection(status.protection || '');
      const fields = aiImagesFields(status);
      if (JSON.stringify([fields.keys, fields.defaultProvider]) !== JSON.stringify([state.keys, state.defaultProvider])) onChange(fields);
    });
    return () => { live = false; };
    // Once per visit to the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyStatus = (status) => {
    setProtection(status.protection || '');
    onChange(aiImagesFields(status));
  };

  const chooseDefault = async (provider) => {
    setDefaultError('');
    const result = await setDefaultAiImageProvider(provider);
    if (result.error) setDefaultError(result.error);
    else applyStatus(result);
  };

  const note = PROTECTION[protection];
  return (
    <>
      <SettingRow id="set-ai-images" title="Enable AI Images" description={CONNECTOR_DEFINITIONS['ai-images'].page.enableDescription}>
        <Switch checked={state.enabled} onChange={(enabled) => onChange({ enabled })} labelledBy="set-ai-images" />
      </SettingRow>
      {state.enabled && (
        <>
          <div className="py-4">
            <h4 className="text-sm font-semibold text-slate-900">API keys</h4>
            <p className="mt-0.5 text-xs leading-snug text-slate-600">
              Add a key for one or more providers. Each image is billed by the provider to your account.
            </p>
            {note && (
              <p className={`mt-2 inline-flex items-start gap-1.5 text-xs leading-snug ${note.safe ? 'text-slate-600' : 'text-amber-700'}`}>
                {note.safe
                  ? <ShieldCheck size={14} className="mt-px shrink-0 text-emerald-600" aria-hidden="true" />
                  : <ShieldAlert size={14} className="mt-px shrink-0" aria-hidden="true" />}
                {note.text}
              </p>
            )}
          </div>
          {AI_IMAGE_PROVIDERS.map((provider) => (
            <ProviderKey key={provider.id} provider={provider} hint={state.keys[provider.id]} onSaved={applyStatus} />
          ))}
          {withKeys.length > 1 && (
            <SettingRow id="set-ai-images-default" title="Default provider" description="Used unless you pick another one when making an image.">
              <SelectMenu
                label="Default provider"
                labelledBy="set-ai-images-default"
                value={state.defaultProvider}
                onChange={chooseDefault}
                options={withKeys.map((p) => ({ value: p.id, label: p.name }))}
              />
            </SettingRow>
          )}
          {defaultError && (
            <p role="alert" className="inline-flex items-start gap-1.5 pb-4 text-xs text-red-600">
              <CircleAlert size={14} className="mt-px shrink-0" aria-hidden="true" />{defaultError}
            </p>
          )}
          <div className="py-4 space-y-1">
            <h4 className="text-sm font-semibold text-slate-900">Where to use it</h4>
            <p className="text-xs leading-snug text-slate-600">
              Settings → Tools → My images has a Generate box. In Edit Mode, right-click the page to add an AI image, or right-click an image to replace it with one.
            </p>
          </div>
        </>
      )}
    </>
  );
}
