import { useState } from 'react';
import { SettingRow, FIELD_CLASS, SECONDARY_BUTTON } from './SettingControls';
import { loadOutputTokenLimit, saveOutputTokenLimit } from '../lib/config';
import { defaultBuildMaxTokens } from '../../electron/server/providers.js';

// Building has an app default for the saved model (applied by the chat
// proxy); Ask leaves the limit to the AI provider.
const formatTokens = (count) => count.toLocaleString('en-US');
const defaultLabel = (askMode, buildDefault, isLocal = false) => (askMode ? 'Provider default' : isLocal ? 'Server default' : `Default (${formatTokens(buildDefault)})`);

function OutputTokenLimit({ askMode = false, isLocal = false, buildDefault, title, description }) {
  const [draft, setDraft] = useState(() => String(loadOutputTokenLimit(askMode) ?? ''));
  const [invalid, setInvalid] = useState(false);
  const id = askMode ? 'set-max-tokens-ask' : 'set-max-tokens-build';

  const changeLimit = (event) => {
    const input = event.target;
    const value = input.value === '' ? null : Number(input.value);
    const valid = !input.validity.badInput && (value === null || (Number.isSafeInteger(value) && value > 0));
    setDraft(input.value);
    setInvalid(!valid);
    if (valid) saveOutputTokenLimit(value, askMode);
  };

  const useProviderDefault = () => {
    setDraft('');
    setInvalid(false);
    saveOutputTokenLimit(null, askMode);
  };

  return (
    <SettingRow
      id={id}
      title={title}
      description={description}
      details={invalid && <p id={`${id}-error`} role="alert" className="text-xs text-red-600">Not saved. Enter a positive whole number or clear the field to use the {askMode ? 'provider default' : 'default'}.</p>}
    >
      <div className="flex w-44 max-w-full flex-col items-start gap-2 sm:items-end">
        <input
          type="number"
          min="1"
          step="1"
          value={draft}
          onChange={changeLimit}
          placeholder={defaultLabel(askMode, buildDefault, isLocal)}
          aria-labelledby={id}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-error` : undefined}
          className={FIELD_CLASS}
        />
        {(draft !== '' || invalid) && <button type="button" onClick={useProviderDefault} className={SECONDARY_BUTTON} aria-label={askMode ? 'Use provider default for Ask' : 'Use default for building'}>{askMode ? 'Use provider default' : 'Use default'}</button>}
      </div>
    </SettingRow>
  );
}

// `provider`: the saved AI settings (provider.get() result), null until read.
export default function OutputTokenSettings({ provider }) {
  if (!provider) return null;
  const buildDefault = defaultBuildMaxTokens(provider.id, provider.model);
  const isLocal = Boolean(provider.local);
  return (
    <>
      <OutputTokenLimit
        isLocal={isLocal}
        buildDefault={buildDefault}
        title="Output tokens: building"
        description={isLocal
          ? 'Maximum tokens per response when building. Leave empty to let your local server choose.'
          : `Maximum tokens per response when building, including thinking. Leave empty for the default of ${formatTokens(buildDefault)}.`}
      />
      <OutputTokenLimit askMode title="Output tokens: Ask" description="Maximum tokens per Ask response. Leave empty to let your AI provider choose." />
    </>
  );
}
