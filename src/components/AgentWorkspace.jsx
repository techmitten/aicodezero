import { useCallback, useEffect, useRef, useState } from 'react';
import { zipSync } from 'fflate';
import {
  ArrowUp, Bot, ChevronRight, Cpu, Download, ExternalLink, Eye, File, FilePen, FileText, FolderOpen, Loader2, LockKeyhole, Paperclip, Plus,
  RefreshCw, ShieldCheck, Square, Terminal, TriangleAlert, X,
} from 'lucide-react';
import Markdown from './Markdown';
import ConfirmModal from './ConfirmModal';
import { ConfirmedLink } from './ExternalLinkConfirm';
import PollinationsSignIn from './PollinationsSignIn';
import { AgentError, agentStatus, createComputer, downloadOutputFile, endComputer, listOutputFiles, runAgent, uploadInputFile } from '../lib/agent';
import { blobBytes, cacheBlobs, ensureBlobs, putBlobs } from '../lib/blobStore';
import { sha256Hex } from '../lib/codebase/hash';
import { checkContent } from '../lib/moderation';
import ErrorText from './ErrorText';
import { saveFile } from '../lib/saveFile';

// The Agent studio's workspace (studioMode 'agent'): a chat with an assistant
// that has its own Linux computer, run on the user's own Pollinations
// sign-in (src/lib/agent.js, electron/server/agentApi.js), so it spends the
// user's Pollen. It replaces the build/preview workspace, since nothing here
// is a page to preview. The computer is deleted when the chat ends (New
// chat, leaving the studio, closing the tab).
//
// Files: the agent saves everything meant for the user in one folder on its
// computer (OUTPUTS_DIR in agentApi.js), and the Files panel is the user's
// only view into the computer: it lists that folder and downloads from it.

const TOOL_LABEL = {
  run_command: { Icon: Terminal, verb: 'Ran', running: 'Running' },
  read_file: { Icon: FileText, verb: 'Read', running: 'Reading' },
  write_file: { Icon: FilePen, verb: 'Wrote', running: 'Writing' },
  edit_file: { Icon: FilePen, verb: 'Edited', running: 'Editing' },
  open_preview: { Icon: Eye, verb: 'Previewed', running: 'Opening preview' },
  lint: { Icon: ShieldCheck, verb: 'Linted', running: 'Linting' },
};

const MAX_ATTACH_BYTES = 1_000_000;
const formatSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
// The server's download limit (MAX_DOWNLOAD_BYTES in agentApi.js).
const MAX_DOWNLOAD_BYTES = 1_000_000;

// The computer's outputs folder: every file the agent saved for the user.
function FilesPanel({ files, computer, loading, error, downloading, downloadingAll, onRefresh, onDownload, onDownloadAll, onClose, className = '' }) {
  const downloadableCount = files.filter((f) => f.hash || (computer === 'on' && f.size <= MAX_DOWNLOAD_BYTES)).length;
  return (
    <aside className={`flex-col border-slate-200 bg-slate-50/95 dark:border-white/10 lg:bg-transparent ${className}`} aria-label="Files">
      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
        <FolderOpen size={15} className="text-slate-500 dark:text-slate-400" aria-hidden="true" />
        <h2 className="text-sm font-bold text-slate-800">Files</h2>
        {files.length > 0 && (
          <button
            type="button"
            onClick={onDownloadAll}
            disabled={!downloadableCount || downloadingAll || Boolean(downloading)}
            aria-label="Download all as zip"
            title={!downloadableCount ? `All files exceed the ${formatSize(MAX_DOWNLOAD_BYTES)} per-file limit.` : 'Download all as .zip'}
            className="ml-auto inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 disabled:cursor-default disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10"
          >
            {downloadingAll
              ? <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              : <Download size={12} aria-hidden="true" />}
            <span>Download all</span>
          </button>
        )}
        <button
          type="button"
          onClick={onRefresh}
          disabled={computer !== 'on' || loading}
          aria-label="Refresh files"
          title="Refresh"
          className={`${files.length > 0 ? '' : 'ml-auto '}inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 disabled:cursor-default disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10`}
        >
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
        </button>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close files" className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 lg:hidden dark:text-slate-400 dark:hover:bg-white/10">
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="chat-scrollbar min-h-0 flex-1 overflow-y-auto p-2">
        {error && <p role="alert" className="m-2 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:bg-amber-500/15">{error}</p>}
        {!files.length ? (
          <p className="px-2 py-6 text-center text-xs leading-relaxed text-slate-600 dark:text-slate-400">
            {computer === 'ended'
              ? 'The computer was deleted, and its files with it.'
              : 'Files the Agent makes for you appear here. Download them before the chat ends: the computer and its files are deleted then.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {files.map((file) => {
              const tooBig = !file.hash && file.size > MAX_DOWNLOAD_BYTES;
              const canDownload = Boolean(file.hash) || (computer === 'on' && !tooBig);
              return (
                <li key={file.path}>
                  <button
                    type="button"
                    onClick={() => onDownload(file)}
                    disabled={!canDownload || downloading === file.path}
                    title={tooBig ? `Too large to download (limit ${formatSize(MAX_DOWNLOAD_BYTES)}). Ask the Agent to compress or split it.` : `Download ${file.path}`}
                    className="group flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-200/60 disabled:cursor-default dark:hover:bg-white/10"
                  >
                    <File size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-slate-700">{file.path}</span>
                    <span className={`shrink-0 text-[11px] ${tooBig ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>{formatSize(file.size)}</span>
                    {downloading === file.path
                      ? <Loader2 size={13} className="shrink-0 animate-spin text-slate-400" aria-hidden="true" />
                      : <Download size={13} className={`shrink-0 ${tooBig ? 'text-slate-300' : 'text-slate-400 group-hover:text-slate-700'}`} aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

function PreviewPanel({ preview, reloadKey, onReload, onClose }) {
  if (!preview?.url) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2 dark:border-white/10">
        <span className="min-w-0 flex-1 truncate rounded-md bg-slate-200/70 px-2 py-1 font-mono text-xs text-slate-700 dark:bg-white/10 dark:text-slate-300">
          {`port ${preview.port}${preview.path && preview.path !== '/' ? preview.path : ''}`}
        </span>
        <button
          type="button"
          onClick={onReload}
          aria-label="Reload preview"
          title="Reload preview"
          className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
        >
          <RefreshCw size={13} aria-hidden="true" />
        </button>
        <ConfirmedLink
          href={preview.url}
          site="Pollinations sandbox preview"
          why="To open this app preview in a new browser tab."
          aria-label="Open preview in new tab"
          title="Open in new tab"
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
        >
          <ExternalLink size={13} aria-hidden="true" />
        </ConfirmedLink>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-600 hover:bg-slate-200 lg:hidden dark:text-slate-300 dark:hover:bg-white/10"
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <iframe
        key={`${preview.url}:${reloadKey}`}
        src={preview.url}
        title="Agent Live Preview"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
        className="min-h-0 w-full flex-1 border-0 bg-white"
      />
    </div>
  );
}

const toolSubject = (name, args) => {
  if (name === 'run_command') return String(args.command || '');
  if (name === 'open_preview') return `port ${args.port || ''}${args.path && args.path !== '/' ? args.path : ''}`;
  if (name === 'lint') return String(args.path || '/home/user');
  return String(args.path || '');
};

const COMPUTER_STATUS = {
  off: { label: 'Computer starts when needed', tone: 'text-slate-600 dark:text-slate-400' },
  on: { label: 'Computer running', tone: 'text-emerald-600 dark:text-emerald-400' },
  ended: { label: 'Computer deleted', tone: 'text-slate-600 dark:text-slate-400' },
};

function ToolStep({ step }) {
  const [open, setOpen] = useState(false);
  const base = TOOL_LABEL[step.name] || { Icon: Cpu, verb: 'Used', running: 'Using' };
  const Icon = base.Icon;
  const verb = step.name === 'lint' && step.args?.auto ? 'Auto-linted' : base.verb;
  const running = step.name === 'lint' && step.args?.auto ? 'Auto-linting' : base.running;
  const r = step.result || {};
  const hasExit = step.name === 'run_command' || step.name === 'lint';
  const failed = Boolean(r.error) || (hasExit && r.exitCode != null && r.exitCode !== 0);
  const detail = hasExit
    ? [r.stdout, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join('\n') || (r.error ? '' : '(no output)')
    : step.name === 'read_file' ? r.content
      : step.name === 'write_file' ? String(step.args.content || '')
        : step.name === 'edit_file' ? `- ${String(step.args.old_text || '')}\n+ ${String(step.args.new_text || '')}`
          : step.name === 'open_preview' ? String(r.previewUrl || '')
            : '';
  return (
    <div className="rounded-xl border border-slate-300/80 bg-surface text-[13px] shadow-xs dark:border-white/10 dark:bg-white/5 dark:shadow-none">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={step.status === 'running' || !(detail || r.error)}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left disabled:cursor-default"
        aria-expanded={open}
      >
        {step.status === 'running'
          ? <Loader2 size={14} className="shrink-0 animate-spin text-slate-600" aria-hidden="true" />
          : <Icon size={14} className={`shrink-0 ${failed ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700'}`} aria-hidden="true" />}
        <span className="shrink-0 font-semibold text-slate-900">{step.status === 'running' ? running : verb}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-slate-900 dark:bg-white/10">{toolSubject(step.name, step.args)}</code>
        {(step.name === 'run_command' || step.name === 'lint') && r.exitCode != null && (
          <span className={`shrink-0 font-mono text-xs ${failed ? 'text-amber-600 dark:text-amber-400' : 'text-slate-600'}`}>exit {r.exitCode}</span>
        )}
        {(detail || r.error) && step.status !== 'running' && (
          <ChevronRight size={14} className={`shrink-0 text-slate-600 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        )}
      </button>
      {open && (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word border-t border-slate-200 px-3 py-2 font-mono text-[13px] text-slate-900 dark:border-white/10">
          {r.error ? `Error: ${r.error}` : detail}
        </pre>
      )}
    </div>
  );
}

// What a saved chat keeps of each step: tool output is cut so a long chat
// stays small in the projects store.
const SAVED_OUTPUT = 4000;
const forSaving = (items) => items
  .filter((item) => item.kind !== 'thinking')
  .map((item) => {
    if (item.kind !== 'tool') return item;
    const r = { ...(item.result || {}) };
    for (const field of ['stdout', 'stderr', 'content']) {
      if (typeof r[field] === 'string' && r[field].length > SAVED_OUTPUT) r[field] = `${r[field].slice(0, SAVED_OUTPUT)}\n… (cut)`;
    }
    const args = { ...(item.args || {}) };
    if (typeof args.content === 'string' && args.content.length > SAVED_OUTPUT) args.content = `${args.content.slice(0, SAVED_OUTPUT)}\n… (cut)`;
    return { ...item, status: 'done', args, result: r };
  });

// Told to the agent with the first message after a saved chat is reopened.
const REOPENED_NOTE = '(This chat was reopened later. Your earlier computer and every file on it were deleted when the chat ended, so a new, empty computer is used from now on.)';

export default function AgentWorkspace({ initialPrompt = '', saved = null, projectId = null, onSave = null, onNewChat = null }) {
  // This chat's computer ({ sandboxId }); restored from saved chat if still alive.
  const computerRef = useRef(null);
  computerRef.current ??= saved?.sandboxId ? { sandboxId: saved.sandboxId } : createComputer();
  const [items, setItems] = useState(() => (saved?.items?.length && !saved?.sandboxId
    ? [...saved.items, { kind: 'note', text: 'Reopened. The earlier computer and its files were deleted when this chat ended; a new computer starts when needed.' }]
    : Array.isArray(saved?.items) ? saved.items : []));
  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState(null);
  const [attachError, setAttachError] = useState('');
  const fileInputRef = useRef(null);
  const [running, setRunning] = useState(false);
  const [computer, setComputer] = useState(() => (saved?.sandboxId ? 'on' : 'off'));
  // The Pollinations sign-in panel: null, or { machines, waiting (a message
  // is held for it) } while it's shown.
  const [signIn, setSignIn] = useState(null);
  const messagesRef = useRef(Array.isArray(saved?.messages) ? saved.messages : []);
  const reopenedRef = useRef(Boolean(saved?.messages?.length && !saved?.sandboxId));
  // The project this chat is saved as (null until its first save).
  const projectIdRef = useRef(projectId);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Set synchronously, so a second send can't slip in before `running`
  // re-renders.
  const busyRef = useRef(false);
  // The message held until the user has signed in.
  const waitingRef = useRef('');
  const abortRef = useRef(null);
  const bottomRef = useRef(null);
  const [files, setFiles] = useState(() => (Array.isArray(saved?.files) ? saved.files : []));
  const filesRef = useRef(files);
  filesRef.current = files;
  const [filesOpen, setFilesOpen] = useState(false);
  const [preview, setPreview] = useState(null);
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const [rightTab, setRightTab] = useState('files');
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [downloading, setDownloading] = useState('');
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [confirmNewChat, setConfirmNewChat] = useState(false);
  const refreshTimerRef = useRef(null);

  const saveChat = useCallback((nextFiles = filesRef.current) => {
    const toSave = forSaving(itemsRef.current);
    if (!onSave || !toSave.some((item) => item.kind === 'user')) return;
    const savedId = onSave(projectIdRef.current, {
      items: toSave,
      messages: messagesRef.current,
      sandboxId: computerRef.current?.sandboxId || '',
      files: nextFiles,
    });
    projectIdRef.current = savedId;
    if (savedId && Array.isArray(nextFiles)) {
      const entries = new Map();
      for (const f of nextFiles) {
        if (!f?.hash) continue;
        const bytes = blobBytes(f.hash);
        if (bytes) entries.set(f.hash, bytes);
      }
      if (entries.size) putBlobs(savedId, entries).catch(() => {});
    }
  }, [onSave]);

  // Reads the outputs folder. Free: it never starts the computer or adds time.
  const refreshFiles = useCallback(async () => {
    const chat = computerRef.current;
    setFilesLoading(true);
    try {
      const result = await listOutputFiles(chat);
      if (computerRef.current !== chat) return;
      // Unused for 10 minutes, the computer is deleted by its lease running out.
      if (result.running === false) {
        setComputer((state) => (state === 'on' ? 'ended' : state));
        if (chat?.sandboxId) {
          chat.sandboxId = '';
          reopenedRef.current = true;
        }
        // Keep locally persisted files so they remain accessible after reopen/expiry.
        setFilesError('');
        return;
      }
      const prevByPath = new Map(filesRef.current.map((f) => [f.path, f]));
      const nextFiles = [];
      const newBlobs = new Map();
      for (const file of (result.files || [])) {
        const prev = prevByPath.get(file.path);
        if (prev?.hash && prev.size === file.size && prev.modified === file.modified) {
          nextFiles.push({ ...file, hash: prev.hash });
          continue;
        }
        if (file.size <= MAX_DOWNLOAD_BYTES) {
          try {
            const { blob } = await downloadOutputFile(chat, file.path);
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const hash = await sha256Hex(bytes);
            newBlobs.set(hash, bytes);
            nextFiles.push({ ...file, hash });
            continue;
          } catch {
            // Keep metadata even if caching fails; user can retry download.
          }
        }
        nextFiles.push(file);
      }
      if (newBlobs.size) {
        cacheBlobs(newBlobs);
        if (projectIdRef.current) await putBlobs(projectIdRef.current, newBlobs);
      }
      if (computerRef.current !== chat) return;
      setFiles(nextFiles);
      filesRef.current = nextFiles;
      setFilesError(result.more ? 'Only the first 300 files are shown.' : '');
      saveChat(nextFiles);
    } catch (err) {
      if (computerRef.current === chat) setFilesError(err.message);
    } finally {
      setFilesLoading(false);
    }
  }, [saveChat]);
  // After agent steps, once things settle.
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(refreshFiles, 700);
  }, [refreshFiles]);
  useEffect(() => () => clearTimeout(refreshTimerRef.current), []);

  const readFileBytes = async (file) => {
    if (file.hash) {
      if (projectIdRef.current) await ensureBlobs(projectIdRef.current, [file.hash]);
      const cached = blobBytes(file.hash);
      if (cached) return { name: file.path.split('/').pop() || file.path, blob: new Blob([cached.buffer]) };
    }
    return downloadOutputFile(computerRef.current, file.path);
  };

  const downloadFile = async (file) => {
    setDownloading(file.path);
    setFilesError('');
    try {
      const { name, blob } = await readFileBytes(file);
      await saveFile(blob, name);
    } catch (err) {
      if (err instanceof AgentError && err.ended) {
        setComputer('ended');
      }
      setFilesError(err.message);
    } finally {
      setDownloading('');
    }
  };

  const downloadAllFiles = async () => {
    const downloadable = files.filter((f) => f.hash || (computer === 'on' && f.size <= MAX_DOWNLOAD_BYTES));
    if (!downloadable.length || downloadingAll) return;
    setDownloadingAll(true);
    setFilesError('');
    try {
      const entries = {};
      for (const file of downloadable) {
        const { blob } = await readFileBytes(file);
        entries[file.path] = new Uint8Array(await blob.arrayBuffer());
      }
      const zipped = zipSync(entries);
      await saveFile(new Blob([zipped.buffer], { type: 'application/zip' }), 'agent-files.zip');
      const skipped = files.length - downloadable.length;
      if (skipped > 0) {
        setFilesError(`Downloaded ${downloadable.length} files; skipped ${skipped} over ${formatSize(MAX_DOWNLOAD_BYTES)}.`);
      }
    } catch (err) {
      if (err instanceof AgentError && err.ended) {
        setComputer('ended');
      }
      setFilesError(err.message);
    } finally {
      setDownloadingAll(false);
    }
  };

  // Clean up the computer when leaving this workspace in the app (not on
  // browser refresh, so reloading keeps the running sandbox and its files).
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    const chat = computerRef.current;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      setTimeout(() => {
        if (!mountedRef.current) endComputer(chat);
      }, 0);
    };
  }, []);

  // Verify any saved sandbox and refresh its files list after a page reload,
  // and warm locally saved file blobs from disk/IndexedDB.
  useEffect(() => {
    const hashes = (saved?.files || []).map((f) => f.hash).filter(Boolean);
    if (projectId && hashes.length) ensureBlobs(projectId, hashes).catch(() => {});
    if (saved?.sandboxId) refreshFiles();
  }, [projectId, saved?.files, saved?.sandboxId, refreshFiles]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [items]);

  const addItem = (item) => setItems((list) => [...list, item]);

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAttachError('');
    if (file.size > MAX_ATTACH_BYTES) {
      setAttachError(`${file.name} is too large (limit ${formatSize(MAX_ATTACH_BYTES)}).`);
      return;
    }
    try {
      const content = await file.text();
      if (content.includes('\0')) {
        setAttachError(`${file.name} appears to be a binary file. Only text and code files can be attached.`);
        return;
      }
      setAttachment({ name: file.name, size: file.size, content });
    } catch {
      setAttachError(`Could not read ${file.name}.`);
    }
  };

  const send = useCallback(async (raw, attached = null) => {
    const text = String(raw || '').trim();
    if ((!text && !attached) || busyRef.current) return;
    busyRef.current = true;
    setInput('');
    setAttachment(null);
    setAttachError('');
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const status = await agentStatus();
      if (!status.signedIn || status.machines === false) {
        // Sent again once the sign-in panel reports success.
        waitingRef.current = { text, attached };
        setSignIn({ machines: Boolean(status.signedIn), waiting: true });
        return;
      }
      waitingRef.current = null;
      setSignIn(null);
      const displayText = attached
        ? (text ? `${text}\n\n[Attached: ${attached.name}]` : `[Attached: ${attached.name}]`)
        : text;
      addItem({ kind: 'user', text: displayText });
      const checkText = [text, attached ? `${attached.name}\n${attached.content}` : ''].filter(Boolean).join('\n\n');
      const check = await checkContent({ text: checkText, signal: controller.signal });
      if (!check.allowed) {
        addItem({ kind: 'error', text: check.message });
        return;
      }
      addItem({ kind: 'thinking' });
      let uploadedPath = '';
      if (attached) {
        const uploaded = await uploadInputFile(computerRef.current, attached.name, attached.content, controller.signal);
        if (uploaded.started) setComputer('on');
        uploadedPath = uploaded.path;
      }
      const attachedBlock = uploadedPath
        ? `Attached file saved on your computer at \`${uploadedPath}\` (${attached.name}, ${formatSize(attached.size)}). Use \`read_file\` or \`run_command\` to inspect it.`
        : '';
      const userBody = [text, attachedBlock].filter(Boolean).join('\n\n');
      const content = reopenedRef.current ? `${REOPENED_NOTE}\n\n${userBody}` : userBody;
      const conversation = [...messagesRef.current, { role: 'user', content }];
      messagesRef.current = conversation;
      reopenedRef.current = false;
      const onEvent = (event) => {
        setItems((list) => {
          const rest = list.filter((item) => item.kind !== 'thinking');
          if (event.type === 'thinking') return [...rest, { kind: 'thinking' }];
          if (event.type === 'text') return [...rest, { kind: 'assistant', text: event.text }];
          if (event.type === 'tool') {
            const step = { kind: 'tool', id: event.id, name: event.name, args: event.args, status: event.status, result: event.result };
            const at = rest.findIndex((item) => item.kind === 'tool' && item.id === event.id);
            if (at < 0) return [...rest, step];
            const next = [...rest];
            next[at] = step;
            return next;
          }
          return list;
        });
        if (event.type === 'computer') setComputer('on');
        if (event.type === 'preview') {
          setPreview({ url: event.url, port: event.port, path: event.path || '/' });
          setPreviewReloadKey((k) => k + 1);
          setRightTab('preview');
        }
        if (event.type === 'tool' && event.status === 'done') scheduleRefresh();
      };
      try {
        messagesRef.current = await runAgent({ messages: conversation, computer: computerRef.current, onEvent, signal: controller.signal });
      } catch (err) {
        if (err.partial) messagesRef.current = err.partial;
        throw err;
      }
    } catch (err) {
      setItems((list) => list.filter((item) => item.kind !== 'thinking'));
      if (err?.name === 'AbortError') {
        addItem({ kind: 'note', text: 'Stopped.' });
      } else {
        if (err instanceof AgentError && err.ended) {
          setComputer('ended');
          setFiles([]);
          setPreview(null);
          setRightTab('files');
        }
        addItem({ kind: 'error', text: err?.message || 'Something went wrong.' });
        if (err instanceof AgentError && err.signIn) setSignIn({ machines: err.machines, waiting: false });
      }
      // A stopped or failed run can leave a tool call without its result;
      // drop the unfinished turn so the next message starts cleanly.
      const convo = messagesRef.current;
      const lastUser = convo.map((m) => m.role).lastIndexOf('user');
      const tail = convo.slice(lastUser + 1);
      const answered = tail.length && tail.at(-1).role === 'assistant' && !tail.at(-1).tool_calls?.length;
      if (lastUser >= 0 && !answered) messagesRef.current = convo.slice(0, lastUser);
    } finally {
      setItems((list) => list.filter((item) => item.kind !== 'thinking'));
      abortRef.current = null;
      busyRef.current = false;
      setRunning(false);
      // Save the chat once its items have settled (next tick).
      setTimeout(() => saveChat(), 0);
    }
  }, [scheduleRefresh, saveChat]);

  // The first message comes from the home page's composer.
  // Scheduled on a 0ms timer so React StrictMode's mount→cleanup→remount
  // cycle doesn't abort the first request before it can run.
  const sentInitial = useRef(false);
  useEffect(() => {
    if (sentInitial.current || !initialPrompt) return undefined;
    const id = setTimeout(() => {
      if (sentInitial.current) return;
      sentInitial.current = true;
      send(initialPrompt);
    }, 0);
    return () => clearTimeout(id);
  }, [initialPrompt, send]);

  // Prompt to sign in immediately if the workspace opens without a pending prompt.
  useEffect(() => {
    if (initialPrompt) return undefined;
    let active = true;
    agentStatus().then((status) => {
      if (!active) return;
      if (!status.signedIn || status.machines === false) {
        setSignIn({ machines: Boolean(status.signedIn), waiting: false });
      }
    });
    return () => { active = false; };
  }, [initialPrompt]);

  // Signed in from the panel: a held message goes out.
  const onSignedIn = () => {
    setSignIn(null);
    const held = waitingRef.current;
    waitingRef.current = null;
    if (held && (held.text || held.attached)) send(held.text, held.attached);
  };

  const startNewChat = () => {
    abortRef.current?.abort();
    endComputer(computerRef.current);
    computerRef.current = createComputer();
    messagesRef.current = [];
    setItems([]);
    setAttachment(null);
    setAttachError('');
    setComputer('off');
    clearTimeout(refreshTimerRef.current);
    setFiles([]);
    setFilesError('');
    setPreview(null);
    setRightTab('files');
    setFilesOpen(false);
    waitingRef.current = null;
    setSignIn(null);
    onNewChat?.();
  };

  const status = COMPUTER_STATUS[computer];

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
        <Bot size={18} className="text-slate-600" aria-hidden="true" />
        <h1 className="text-sm font-bold text-slate-800">Agent</h1>
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${status.tone}`}>
          <Cpu size={13} aria-hidden="true" />
          {status.label}
        </span>
        {preview && (
          <button
            type="button"
            onClick={() => { setRightTab('preview'); setFilesOpen(true); }}
            aria-label="Preview"
            className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:hidden dark:border-white/15 dark:hover:bg-white/10"
          >
            <Eye size={13} aria-hidden="true" />
            Preview
          </button>
        )}
        <button
          type="button"
          onClick={() => { setRightTab('files'); setFilesOpen(true); }}
          aria-label={`Files (${files.length})`}
          className={`${preview ? '' : 'ml-auto '}inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:hidden dark:border-white/15 dark:hover:bg-white/10`}
        >
          <FolderOpen size={13} aria-hidden="true" />
          Files{files.length ? ` (${files.length})` : ''}
        </button>
        <button
          type="button"
          onClick={() => setConfirmNewChat(true)}
          disabled={!items.length && !running}
          className="inline-flex lg:ml-auto cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-default disabled:opacity-50 dark:border-white/15 dark:hover:bg-white/10"
        >
          <Plus size={13} aria-hidden="true" />
          New chat
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="chat-scrollbar min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-5">
          {!items.length && !signIn && (
            <p className="py-10 text-center text-sm text-slate-600 dark:text-slate-400">
              Ask for anything. The Agent can run code, install packages and work with files on its own Linux computer.
            </p>
          )}
          {items.map((item, i) => {
            if (item.kind === 'user') {
              return (
                <div key={i} className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl bg-slate-900 px-4 py-2.5 text-sm text-white dark:bg-white dark:text-slate-50">
                  {item.text}
                </div>
              );
            }
            if (item.kind === 'assistant') {
              return (
                <div key={i} className="max-w-none rounded-2xl border border-slate-300/80 bg-surface px-4 py-3 text-[15px] leading-relaxed text-slate-950 shadow-xs dark:border-white/10 dark:bg-white/5 dark:shadow-none">
                  <Markdown text={item.text} />
                </div>
              );
            }
            if (item.kind === 'tool') return <ToolStep key={item.id || i} step={item} />;
            if (item.kind === 'thinking') {
              return (
                <div key={i} className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  Thinking…
                </div>
              );
            }
            if (item.kind === 'note') return <p key={i} className="text-xs text-slate-600 dark:text-slate-400">{item.text}</p>;
            return (
              <div key={i} role="alert" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-300/30 dark:bg-amber-500/15">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1"><ErrorText text={item.text} /></span>
              </div>
            );
          })}
          {signIn && <PollinationsSignIn key={signIn.machines ? 'machines' : 'sign-in'} machines={signIn.machines} waiting={signIn.waiting} onSignedIn={onSignedIn} />}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* The composer: one white pill floating over the chat, with New chat
          (+) on the left, attach and send on the right. */}
      <form
        className="px-4 pb-3 pt-2"
        onSubmit={(e) => { e.preventDefault(); send(input, attachment); }}
      >
        {(attachment || attachError) && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-2 px-2">
            {attachment && (
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 bg-surface px-2.5 py-1 text-xs font-medium text-slate-800 shadow-xs dark:border-white/15 dark:bg-white/10">
                <FileText size={13} className="shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />
                <span className="max-w-56 truncate">{attachment.name}</span>
                <span className="text-slate-500 dark:text-slate-400">({formatSize(attachment.size)})</span>
                <button
                  type="button"
                  onClick={() => setAttachment(null)}
                  aria-label={`Remove ${attachment.name}`}
                  className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-slate-500 hover:bg-slate-200 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/15"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            )}
            {attachError && (
              <span role="alert" className="text-xs text-red-600 dark:text-red-400">{attachError}</span>
            )}
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          onChange={handleFileChange}
          className="hidden"
          aria-hidden="true"
          tabIndex={-1}
        />
        <div className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-4xl bg-surface p-2 shadow-[0_10px_40px_-8px_rgba(30,41,90,0.18),0_2px_8px_rgba(30,41,90,0.06)] ring-1 ring-slate-900/4 dark:ring-white/10">
          <button
            type="button"
            onClick={() => setConfirmNewChat(true)}
            disabled={!items.length && !running}
            aria-label="New chat"
            title="New chat"
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-slate-100 text-slate-800 transition-colors hover:bg-slate-200 disabled:cursor-default dark:bg-white/10 dark:hover:bg-white/15"
          >
            <Plus size={20} strokeWidth={2} aria-hidden="true" />
          </button>
          <textarea
            id="prompt"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input, attachment);
              }
            }}
            rows={1}
            placeholder={running ? 'The Agent is working…' : 'Message the Agent...'}
            aria-label="Message the Agent"
            className="max-h-48 min-h-11 flex-1 resize-none bg-transparent px-3 py-[0.7rem] text-[15px] leading-6 text-slate-900 outline-none placeholder:text-slate-500 dark:placeholder:text-slate-400"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={running}
            aria-label="Attach a file"
            title="Attach a file"
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-slate-800 transition-colors hover:bg-slate-100 disabled:cursor-default disabled:opacity-40 dark:hover:bg-white/10"
          >
            <Paperclip size={20} strokeWidth={2} aria-hidden="true" />
          </button>
          {running ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              aria-label="Stop"
              title="Stop"
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0f1b33] text-white transition-colors hover:bg-[#1c2b4a] dark:bg-white dark:text-slate-50 dark:hover:bg-slate-800"
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() && !attachment}
              aria-label="Send"
              title="Send"
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0f1b33] text-white transition-colors hover:bg-[#1c2b4a] disabled:cursor-default disabled:opacity-40 dark:bg-white dark:text-slate-50 dark:hover:bg-slate-800"
            >
              <ArrowUp size={20} strokeWidth={2.5} aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="mx-auto mt-2.5 flex max-w-3xl items-center justify-center gap-1.5 text-center text-xs text-slate-600 dark:text-slate-400">
          <LockKeyhole size={12} className="shrink-0" aria-hidden="true" />
          <span>
            Runs on your{' '}
            <ConfirmedLink
              href="https://pollinations.ai/terms"
              site="Pollinations"
              why="To view Pollinations’ terms of service."
              className="underline hover:text-slate-700"
            >
              Pollen
            </ConfirmedLink>
            . The computer is private to you and deleted when this chat ends. Download anything you want to keep.
          </span>
        </p>
      </form>
      </div>

      {preview ? (
        <div
          className={`${filesOpen ? 'flex' : 'hidden'} absolute inset-0 z-20 flex-col border-slate-200 bg-slate-50/95 dark:border-white/10 lg:static lg:z-auto lg:flex lg:shrink-0 lg:border-l lg:bg-transparent ${
            rightTab === 'preview' ? 'lg:w-[48%] lg:max-w-2xl' : 'lg:w-72'
          }`}
        >
          <div className="flex items-center gap-1 border-b border-slate-200 px-3 py-1.5 dark:border-white/10">
            <button
              type="button"
              onClick={() => setRightTab('preview')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                rightTab === 'preview'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10'
              }`}
            >
              <Eye size={13} aria-hidden="true" />
              Preview
            </button>
            <button
              type="button"
              onClick={() => setRightTab('files')}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                rightTab === 'files'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10'
              }`}
            >
              <FolderOpen size={13} aria-hidden="true" />
              Files{files.length ? ` (${files.length})` : ''}
            </button>
          </div>
          {rightTab === 'preview' ? (
            <PreviewPanel
              preview={preview}
              reloadKey={previewReloadKey}
              onReload={() => setPreviewReloadKey((k) => k + 1)}
              onClose={() => setFilesOpen(false)}
            />
          ) : (
            <FilesPanel
              files={files}
              computer={computer}
              loading={filesLoading}
              error={filesError}
              downloading={downloading}
              downloadingAll={downloadingAll}
              onRefresh={refreshFiles}
              onDownload={downloadFile}
              onDownloadAll={downloadAllFiles}
              onClose={() => setFilesOpen(false)}
              className="flex min-h-0 flex-1"
            />
          )}
        </div>
      ) : (
        <FilesPanel
          files={files}
          computer={computer}
          loading={filesLoading}
          error={filesError}
          downloading={downloading}
          downloadingAll={downloadingAll}
          onRefresh={refreshFiles}
          onDownload={downloadFile}
          onDownloadAll={downloadAllFiles}
          onClose={() => setFilesOpen(false)}
          className={`${filesOpen ? 'flex' : 'hidden'} absolute inset-0 z-20 lg:static lg:z-auto lg:flex lg:w-72 lg:shrink-0 lg:border-l`}
        />
      )}
      </div>
      {confirmNewChat && (
        <ConfirmModal
          title="Start a new chat?"
          subtitle="Your chat history stays in Saved projects."
          onClose={() => setConfirmNewChat(false)}
          onConfirm={() => {
            setConfirmNewChat(false);
            startNewChat();
          }}
          confirmLabel="New chat"
          confirmClass="brand-fill-text inline-flex items-center gap-1.5 rounded-lg px-5 py-2 font-semibold bg-brand text-white hover:bg-brand-hover transition-colors"
        >
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 leading-relaxed flex items-start gap-3 dark:border-amber-300/30 dark:bg-amber-500/15">
            <TriangleAlert size={18} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Starting a new chat deletes the Agent&apos;s Linux computer and any files in the Files panel. Download anything you want to keep first.
            </span>
          </div>
        </ConfirmModal>
      )}
    </div>
  );
}
