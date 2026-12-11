import { useState } from 'react';
import { SettingRow, FIELD_CLASS, SECONDARY_BUTTON } from './SettingControls';
import { loadBuildStepLimit, saveBuildStepLimit } from '../lib/config';

const ID = 'set-build-steps';

// The most AI steps one build may take (config.js loadBuildStepLimit). Empty,
// the default, means no limit.
export default function BuildStepSetting() {
  const [draft, setDraft] = useState(() => String(loadBuildStepLimit() ?? ''));
  const [invalid, setInvalid] = useState(false);

  const changeLimit = (event) => {
    const input = event.target;
    const value = input.value === '' ? null : Number(input.value);
    const valid = !input.validity.badInput && (value === null || (Number.isSafeInteger(value) && value > 0));
    setDraft(input.value);
    setInvalid(!valid);
    if (valid) saveBuildStepLimit(value);
  };

  const removeLimit = () => {
    setDraft('');
    setInvalid(false);
    saveBuildStepLimit(null);
  };

  return (
    <SettingRow
      id={ID}
      title="AI steps per build"
      description="Each step is one AI request while building or editing: reading code, writing a file or making a change. A build stops when it reaches this many steps. Leave empty for no limit."
      details={invalid && <p id={`${ID}-error`} role="alert" className="text-xs text-red-600">Not saved. Enter a positive whole number or clear the field for no limit.</p>}
    >
      <div className="flex w-44 max-w-full flex-col items-start gap-2 sm:items-end">
        <input
          type="number"
          min="1"
          step="1"
          value={draft}
          onChange={changeLimit}
          placeholder="No limit"
          aria-labelledby={ID}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${ID}-error` : undefined}
          className={FIELD_CLASS}
        />
        {(draft !== '' || invalid) && <button type="button" onClick={removeLimit} className={SECONDARY_BUTTON}>No limit</button>}
      </div>
    </SettingRow>
  );
}
