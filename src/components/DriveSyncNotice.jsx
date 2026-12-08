import { useEffect, useState } from 'react';
import { CloudAlert, CloudDownload, X } from 'lucide-react';
import { driveSync } from '../lib/googleDrive';
import { logError } from '../lib/errorLog';
import useDriveSyncStatus from '../hooks/useDriveSyncStatus';

// Google Drive sync notices (browser version): sync paused because the
// Google sign-in expired, or the open project was updated from Drive by
// another browser. Sync runs in the background, so these are the only way
// the user hears about either.
export default function DriveSyncNotice({ currentProjectId, onReloadProject }) {
  const status = useDriveSyncStatus();
  // The status that was dismissed: a later pause is a new status object, so
  // it shows again.
  const [dismissedStatus, setDismissedStatus] = useState(null);
  const [updatedId, setUpdatedId] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => driveSync.onPulled((ids) => {
    if (currentProjectId && ids.includes(currentProjectId)) setUpdatedId(currentProjectId);
  }), [currentProjectId]);

  const reconnect = async () => {
    setError('');
    try {
      await driveSync.reconnect();
    } catch (err) {
      logError('Could not reconnect Google Drive', err);
      setError(err?.message || 'Could not reconnect Google Drive.');
    }
  };

  let body = null;
  if (updatedId && updatedId === currentProjectId) {
    body = {
      icon: <CloudDownload size={18} className="text-brand shrink-0 mt-0.5" />,
      text: 'This project was changed in another browser and the new version was downloaded from Google Drive. Reload it to see the changes (saving here first replaces them).',
      action: { label: 'Reload project', run: () => { setUpdatedId(null); onReloadProject?.(currentProjectId); } },
      dismiss: () => setUpdatedId(null),
    };
  } else if (status.state === 'paused' && dismissedStatus !== status) {
    body = {
      icon: <CloudAlert size={18} className="text-amber-500 shrink-0 mt-0.5" />,
      text: error || 'Google Drive sync is paused because your Google sign-in expired. Your projects are still saved in this browser.',
      action: { label: 'Reconnect', run: reconnect },
      dismiss: () => setDismissedStatus(status),
    };
  }
  if (!body) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[94] w-[calc(100%-2rem)] max-w-lg flex items-start gap-3 rounded-xl border border-slate-200 bg-surface px-4 py-3 shadow-xl text-sm text-slate-700"
    >
      {body.icon}
      <span className="flex-1 min-w-0 wrap-break-word">{body.text}</span>
      <button type="button" onClick={body.action.run} className="shrink-0 font-semibold text-brand hover:underline">
        {body.action.label}
      </button>
      <button
        type="button"
        onClick={body.dismiss}
        className="text-slate-400 hover:text-slate-700 p-1 -m-1 rounded-lg transition-colors"
        aria-label="Dismiss"
      >
        <X size={16} />
      </button>
    </div>
  );
}
