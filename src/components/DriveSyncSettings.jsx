import { useState } from 'react';
import { CloudUpload, RefreshCw, Unplug, Loader2, CircleCheck, CircleAlert, PauseCircle } from 'lucide-react';
import { SettingRow, SECONDARY_BUTTON } from './SettingControls';
import { driveSync } from '../lib/googleDrive';
import { logError } from '../lib/errorLog';
import useDriveSyncStatus from '../hooks/useDriveSyncStatus';

const formatTime = (iso) => {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

// Settings → Data → Google Drive (browser version only; DataSettings checks
// driveSync.available()). Projects stay in this browser and are mirrored to an
// "AI Code Zero" folder in the user's Drive.
export default function DriveSyncSettings() {
  const status = useDriveSyncStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const connected = status.state !== 'off';

  const act = (action, what) => async () => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      logError(`Could not ${what} Google Drive`, err);
      setError(err?.message || `Could not ${what} Google Drive.`);
    } finally {
      setBusy(false);
    }
  };

  const line = error ? { kind: 'error', text: error }
    : status.state === 'syncing' ? { kind: 'busy', text: 'Syncing…' }
      : status.state === 'paused' ? { kind: 'paused', text: 'Paused: your Google sign-in expired. Reconnect to keep syncing.' }
        : status.state === 'error' ? { kind: 'error', text: status.message || 'The last sync failed. It will try again with your next change.' }
          : status.state === 'idle' && status.lastSyncedAt ? { kind: 'ok', text: `Last synced ${formatTime(status.lastSyncedAt)}.` }
            : null;

  const details = line && (
    <p
      role={line.kind === 'error' ? 'alert' : 'status'}
      className={`inline-flex items-center gap-1.5 text-xs ${line.kind === 'error' ? 'text-red-600' : line.kind === 'ok' ? 'text-emerald-600' : line.kind === 'paused' ? 'text-amber-600' : 'text-slate-500'}`}
    >
      {line.kind === 'busy' && <Loader2 size={14} className="animate-spin" />}
      {line.kind === 'ok' && <CircleCheck size={14} />}
      {line.kind === 'error' && <CircleAlert size={14} />}
      {line.kind === 'paused' && <PauseCircle size={14} />}
      {line.text}
    </p>
  );

  if (!connected) {
    return (
      <SettingRow
        id="set-drive"
        title="Google Drive sync"
        details={details}
        description="Keep a copy of your projects in an “AI Code Zero” folder in your Google Drive, and open them in any browser you connect. AI Code Zero can only see the files it creates there."
      >
        <button type="button" onClick={act(() => driveSync.connect(), 'connect')} disabled={busy} className={SECONDARY_BUTTON}>
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <CloudUpload size={14} aria-hidden="true" />} Connect Google Drive
        </button>
      </SettingRow>
    );
  }

  return (
    <SettingRow
      id="set-drive"
      title="Google Drive sync"
      details={details}
      description={(
        <>
          Syncing with <strong className="font-semibold">{driveSync.email || 'your Google Drive'}</strong>. Disconnecting stops syncing; the files already in Drive stay there.
        </>
      )}
    >
      <div className="flex flex-wrap gap-2">
        {status.state === 'paused' ? (
          <button type="button" onClick={act(() => driveSync.reconnect(), 'reconnect')} disabled={busy} className={SECONDARY_BUTTON}>
            <RefreshCw size={14} aria-hidden="true" /> Reconnect
          </button>
        ) : (
          <button type="button" onClick={act(() => driveSync.syncNow(), 'sync with')} disabled={busy || status.state === 'syncing'} className={SECONDARY_BUTTON}>
            <RefreshCw size={14} aria-hidden="true" /> Sync now
          </button>
        )}
        <button type="button" onClick={act(() => driveSync.disconnect(), 'disconnect')} disabled={busy} className={SECONDARY_BUTTON}>
          <Unplug size={14} aria-hidden="true" /> Disconnect
        </button>
      </div>
    </SettingRow>
  );
}
