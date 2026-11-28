import { useEffect, useRef, useState } from 'react';
import { Download, Upload, FolderOpen, FolderInput, FolderArchive, Loader2, CircleCheck, CircleAlert } from 'lucide-react';
import { SettingRow, SECONDARY_BUTTON } from './SettingControls';
import { isDesktop, desktopBridge, ipcErrorMessage } from '../lib/desktop';
import { readProjectRows, writeProjectRows } from '../lib/projectsStorage';
import { loadPreviewStorage, savePreviewStorage } from '../lib/previewStorage';
import { buildBackup, backupFileName, parseBackup, mergeBackup, isBackupable } from '../lib/projectBackup';
import { logError, logWarn } from '../lib/errorLog';

const RELOAD_DELAY_MS = 1200;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Settings → Data: back up / import saved projects as a
// JSON file (lib/projectBackup.js) and, in the desktop app, the projects
// folder on disk. Imports and folder changes reload the app so every hook
// starts from the new data instead of patching live state.
export default function DataSettings() {
  const [folder, setFolder] = useState(null);
  const [status, setStatus] = useState(null); // { kind: 'busy' | 'ok' | 'error', text }
  const [zipStatus, setZipStatus] = useState(null); // same shape, for Download .zip
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (isDesktop) desktopBridge.folder.get().then(setFolder).catch((err) => logWarn('Could not read the projects folder location', err));
  }, []);

  const reloadSoon = () => setTimeout(() => window.location.reload(), RELOAD_DELAY_MS);

  const exportAll = () => {
    const allRows = readProjectRows();
    const rows = allRows.filter(isBackupable);
    const importedSites = allRows.length - rows.length;
    const sitesNote = importedSites
      ? ` ${plural(importedSites, 'imported site')} ${importedSites === 1 ? 'is' : 'are'} not included: open ${importedSites === 1 ? 'it' : 'each one'} and use Export to download it as a .zip.`
      : '';
    if (!rows.length) {
      setStatus({ kind: 'error', text: `There are no saved projects to export.${sitesNote}` });
      return;
    }
    const backup = buildBackup(rows, loadPreviewStorage);
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFileName();
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setStatus({ kind: 'ok', text: `Exported ${plural(rows.length, 'app')}.${sitesNote}` });
  };

  // Every project's current version as files (lib/projectsZip.js), imported
  // codebases included. Not re-importable: that is what Export is for.
  const downloadZip = async () => {
    setZipStatus({ kind: 'busy', text: 'Preparing the .zip…' });
    try {
      const [{ buildProjectsZip, projectsZipName }, { loadExportPageTransform }, { ensureBlobs, blobBytes, blobText }] = await Promise.all([
        import('../lib/projectsZip'),
        import('../lib/exportPages'),
        import('../lib/blobStore'),
      ]);
      const { zip, projects, missing } = await buildProjectsZip(readProjectRows(), {
        loadBlobs: ensureBlobs,
        bytesOf: blobBytes,
        textOf: blobText,
        transformPage: await loadExportPageTransform(),
      });
      if (!zip) {
        setZipStatus({ kind: 'error', text: 'There are no saved projects to download.' });
        return;
      }
      const url = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${projectsZipName()}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      if (missing.length) logWarn(`Download all projects left out ${missing.length} missing file(s): ${missing.slice(0, 10).map((m) => `${m.project}/${m.path}`).join(', ')}`);
      const missingNote = missing.length ? ` ${plural(missing.length, 'file')} could not be found and ${missing.length === 1 ? 'was' : 'were'} left out.` : '';
      setZipStatus({ kind: 'ok', text: `Downloaded ${plural(projects, 'project')}.${missingNote}` });
    } catch (err) {
      logError('Could not build the all-projects .zip', err);
      setZipStatus({ kind: 'error', text: err?.message || 'Could not build the .zip.' });
    }
  };

  const importFile = async (file) => {
    if (!file) return;
    setStatus({ kind: 'busy', text: 'Importing…' });
    try {
      const { projects, skipped } = parseBackup(await file.text());
      const result = mergeBackup(readProjectRows(), projects);
      const skippedNote = skipped ? ` ${plural(skipped, 'damaged entry')} skipped.` : '';
      if (!result.added && !result.updated) {
        setStatus({ kind: 'ok', text: `Nothing to import: your saved projects are already up to date.${skippedNote}` });
        return;
      }
      writeProjectRows(result.rows);
      result.appData.forEach(({ id, map }) => savePreviewStorage(id, map));
      const parts = [result.added && `${plural(result.added, 'new app')}`, result.updated && `${result.updated} updated`].filter(Boolean);
      setStatus({ kind: 'ok', text: `Imported ${parts.join(', ')}.${skippedNote} Reloading…` });
      reloadSoon();
    } catch (err) {
      logError(`Could not import backup ${file.name} (${file.size} bytes)`, err);
      const full = err?.name === 'QuotaExceededError';
      setStatus({
        kind: 'error',
        text: full ? 'Browser storage is full. Delete some projects or use the desktop app.' : err?.message || 'Import failed.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const openFolder = () => desktopBridge.folder.open().catch((err) => {
    logError('Could not open the projects folder', err);
    setStatus({ kind: 'error', text: ipcErrorMessage(err) || 'Could not open the folder.' });
  });

  const chooseFolder = async () => {
    try {
      const result = await desktopBridge.folder.choose();
      if (!result.changed) return;
      setFolder(result.root);
      const movedNote = result.moved ? ` Moved ${plural(result.moved, 'app')}.` : '';
      setStatus({ kind: 'ok', text: `Projects folder changed.${movedNote} Reloading…` });
      reloadSoon();
    } catch (err) {
      logError('Could not change the projects folder', err);
      setStatus({ kind: 'error', text: ipcErrorMessage(err) || 'Could not change the folder.' });
    }
  };

  const renderStatus = (line) => line && (
    <p
      role={line.kind === 'error' ? 'alert' : 'status'}
      className={`inline-flex items-center gap-1.5 text-xs ${line.kind === 'error' ? 'text-red-600' : line.kind === 'ok' ? 'text-emerald-600' : 'text-slate-500'}`}
    >
      {line.kind === 'busy' && <Loader2 size={14} className="animate-spin" />}
      {line.kind === 'ok' && <CircleCheck size={14} />}
      {line.kind === 'error' && <CircleAlert size={14} />}
      {line.text}
    </p>
  );
  const statusLine = renderStatus(status);

  return (
    <>
      {isDesktop && (
        <SettingRow
          id="set-folder"
          title="Projects folder"
          description={(
            <>
              Each app is a folder here with its <code>project.json</code> and a <code>site/</code> copy of its current pages.
              <span className="block mt-1 break-all font-mono text-[11px] text-slate-500">{folder || '…'}</span>
            </>
          )}
        >
          <div className="flex gap-2">
            <button type="button" onClick={openFolder} className={SECONDARY_BUTTON}>
              <FolderOpen size={14} aria-hidden="true" /> Open
            </button>
            <button type="button" onClick={chooseFolder} className={SECONDARY_BUTTON}>
              <FolderInput size={14} aria-hidden="true" /> Change…
            </button>
          </div>
        </SettingRow>
      )}
      <SettingRow
        id="set-export"
        title="Export all projects"
        description="Download every saved project, its version history and the data it has saved as one backup file."
      >
        <button type="button" onClick={exportAll} className={SECONDARY_BUTTON}>
          <Download size={14} aria-hidden="true" /> Export
        </button>
      </SettingRow>
      <SettingRow
        id="set-download-zip"
        title="Download all projects as a .zip"
        details={renderStatus(zipStatus)}
        description="Download the current version of every project as ready-to-use files, one folder per project, imported sites included. Version history is not included and the .zip cannot be imported back; use Export for that."
      >
        <button type="button" onClick={downloadZip} disabled={zipStatus?.kind === 'busy'} className={SECONDARY_BUTTON}>
          <FolderArchive size={14} aria-hidden="true" /> Download .zip
        </button>
      </SettingRow>
      <SettingRow
        id="set-import"
        title="Import projects"
        details={statusLine}
        description={`Add projects from a backup file${isDesktop ? ', such as one exported from AppBlips in your browser' : ''}. A project you already have is replaced only if the backup's copy is newer.`}
      >
        <button type="button" onClick={() => fileInputRef.current?.click()} disabled={status?.kind === 'busy'} className={SECONDARY_BUTTON}>
          <Upload size={14} aria-hidden="true" /> Import…
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          aria-labelledby="set-import"
          onChange={(e) => importFile(e.target.files?.[0])}
        />
      </SettingRow>
    </>
  );
}
