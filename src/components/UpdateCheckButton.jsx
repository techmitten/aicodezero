import { ConfirmedLink } from './ExternalLinkConfirm';
import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { SECONDARY_BUTTON } from './SettingControls';
import DebUpdateHelp from './DebUpdateHelp';
import { isDesktop, desktopBridge } from '../lib/desktop';
import { UPDATE_GUIDE_URL } from '../lib/updates';
import { logError } from '../lib/errorLog';
import { openExternalNow } from '../lib/externalLinks';

// The "Check now" button and its answer for Settings → Workspace → Check for
// updates. The check itself lives in hooks/useUpdateCheck.js.
export function UpdateCheckButton({ checking, onCheck }) {
  return (
    <button type="button" onClick={onCheck} disabled={checking} className={SECONDARY_BUTTON}>
      <RefreshCw size={14} aria-hidden="true" className={checking ? 'animate-spin' : ''} />
      {/* Both labels share one grid cell so the button keeps its width. */}
      <span className="grid">
        <span className={`col-start-1 row-start-1 ${checking ? 'invisible' : ''}`}>Check now</span>
        <span className={`col-start-1 row-start-1 ${checking ? '' : 'invisible'}`} aria-hidden={!checking}>Checking…</span>
      </span>
    </button>
  );
}

export function UpdateCheckResult({ result }) {
  const [installing, setInstalling] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  if (!result) return null;

  const install = () => {
    setInstalling(true);
    setInstallFailed(false);
    desktopBridge.updates.install().catch((err) => {
      logError('Could not install the downloaded update', err);
      setInstalling(false);
      setInstallFailed(true);
    });
  };

  const openStore = () => {
    openExternalNow(result.url);
  };

  const text = {
    current: "You're up to date.",
    failed: `Couldn't reach ${result.snap ? 'the Snap Store' : 'GitHub'} to check. Check your internet connection and try again.`,
    downloading: `AI Code Zero ${result.version} is downloading in the background. You'll be offered a restart when it's ready.`,
    ready: `AI Code Zero ${result.version} has downloaded. Restart to use it now, or it installs the next time you close AI Code Zero.`,
    available: `AI Code Zero ${result.version} is available.`,
    store: result.snap
      ? 'Ubuntu updates AI Code Zero for you in the background. To check for a new version now, open AI Code Zero in App Center.'
      : result.store === 'flatpak'
      ? 'Your system Software app updates AI Code Zero from Flathub. To check for a new version now, open AI Code Zero on Flathub.'
      : 'The Microsoft Store updates AI Code Zero for you. To check for a new version now, open AI Code Zero in the Store.',
  }[result.status];

  return (
    <div role="status" aria-live="polite" className="text-xs leading-snug">
      <p className={result.status === 'failed' ? 'text-red-600' : 'text-slate-600'}>{text}</p>
      {installFailed && (
        <p className="mt-1.5 text-red-600">
          The update couldn't start. Close AI Code Zero to install it, or download the new installer from the releases page.
        </p>
      )}
      {result.status === 'ready' && (
        <div className="mt-2">
          <button type="button" onClick={install} disabled={installing} className={SECONDARY_BUTTON}>
            {installing ? 'Restarting…' : 'Restart to update'}
          </button>
        </div>
      )}
      {result.status === 'available' && isDesktop && result.deb && (
        <div className="mt-1.5">
          <DebUpdateHelp update={result} Link={ConfirmedLink} />
        </div>
      )}
      {(result.status === 'store' || (result.status === 'available' && (result.snap || result.store === 'microsoft' || result.store === 'flatpak'))) && (
        <div className="mt-2">
          {/* Opens the Store app, not a website, so it skips the "leaves
              AI Code Zero for this website" confirm: the label says where it goes. */}
          <button type="button" onClick={openStore} className={SECONDARY_BUTTON}>
            {result.snap ? 'Open App Center' : result.store === 'flatpak' ? 'Open Flathub' : 'Open Microsoft Store'}
          </button>
          {result.snap && result.status === 'available' && <p className="mt-1.5 text-slate-600">Close AI Code Zero before updating it in App Center.</p>}
          {result.store === 'microsoft' && <p className="mt-1.5 text-slate-600">The update may take a little longer to appear while Microsoft approves it.</p>}
          {result.store === 'flatpak' && result.status === 'available' && <p className="mt-1.5 text-slate-600">The update may take a little longer to appear on Flathub after a release.</p>}
        </div>
      )}
      {result.status === 'available' && !result.snap && result.store !== 'microsoft' && result.store !== 'flatpak' && !(isDesktop && result.deb) && (
        <div className="mt-2 flex flex-wrap gap-2">
          <ConfirmedLink href={isDesktop && result.downloadUrl ? result.downloadUrl : result.url} why={isDesktop ? 'To download the newer version of AI Code Zero from the AI Code Zero release page.' : 'To read what changed in the newest version of AI Code Zero.'} className={SECONDARY_BUTTON}>
            {isDesktop ? 'Download' : "What's new"}
          </ConfirmedLink>
          {!isDesktop && (
            <ConfirmedLink href={UPDATE_GUIDE_URL} why="To read step-by-step instructions for updating the browser version." className={SECONDARY_BUTTON}>
              How to update
            </ConfirmedLink>
          )}
        </div>
      )}
    </div>
  );
}
