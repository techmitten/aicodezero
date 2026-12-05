import { useCallback, useEffect, useRef, useState } from 'react';
import { zipSync } from 'fflate';
import {
  ArrowUp, Bot, ChevronRight, Cpu, Download, ExternalLink, Eye, File, FilePen, FileText, FolderOpen, Loader2, LockKeyhole, Paperclip, Pencil, Plus,
  RefreshCw, ShieldCheck, Square, Terminal, TriangleAlert, X,
} from 'lucide-react';
import Markdown from './Markdown';
import ConfirmModal from './ConfirmModal';
import { ConfirmedLink } from './ExternalLinkConfirm';
import PollinationsSignIn from './PollinationsSignIn';
import {
  AgentError, agentStatus, createComputer, deleteAgentRun, downloadOutputFile, downloadRunOutputFile,
  endComputer, followAgentRun, listOutputFiles, startAgentRun, stopAgentRun, truncateAgentHistory, uploadInputFile,
} from '../lib/agent';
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

const MAX_ATTACH_BYTES = 4 * 1024 * 1024;
const AGENT_COOLDOWN_MS = 10_000;
const formatSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
// The server's download limit (MAX_DOWNLOAD_BYTES in agentApi.js).
const MAX_DOWNLOAD_BYTES = 1_000_000;
const isFileDownloadable = (file, computer) => Boolean(file.hash) || ((computer === 'on' || Boolean(file.cached)) && file.size <= MAX_DOWNLOAD_BYTES);

// The computer's outputs folder: every file the agent saved for the user.
function FilesPanel({ files, computer, loading, error, downloading, downloadingAll, onRefresh, onDownload, onDownloadAll, onClose, className = '' }) {
  const downloadableCount = files.filter((f) => isFileDownloadable(f, computer)).length;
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
              const canDownload = isFileDownloadable(file, computer);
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
  off: {
    label: 'Computer starts when needed',
    hint: 'A private Linux sandbox starts automatically when the Agent needs to run code or work with files.',
    badge: 'border-slate-300/80 bg-slate-100 text-slate-700 dark:border-white/15 dark:bg-white/5',
    dot: 'bg-slate-400',
  },
  on: {
    label: 'Computer running',
    hint: 'Your private Linux sandbox is active and running.',
    badge: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-400/35 dark:bg-emerald-500/15',
    dot: 'bg-emerald-500',
    pulse: true,
  },
  ended: {
    label: 'Computer deleted',
    hint: 'The earlier Linux sandbox was deleted. Sending a message starts a new, empty computer.',
    badge: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-300/30 dark:bg-amber-500/15',
    dot: 'bg-amber-500',
  },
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

// A stopped or failed run can leave a tool call without its result; drop the
// unfinished turn so the next message starts cleanly.
const trimUnfinishedTurn = (convo) => {
  const lastUser = convo.map((m) => m.role).lastIndexOf('user');
  const tail = convo.slice(lastUser + 1);
  const answered = tail.length && tail.at(-1).role === 'assistant' && !tail.at(-1).tool_calls?.length;
  return lastUser >= 0 && !answered ? convo.slice(0, lastUser) : convo;
};

export default function AgentWorkspace({ initialPrompt = '', saved = null, projectId = null, backgroundRun = true, onSave = null, onNewChat = null }) {
  const backgroundRunRef = useRef(backgroundRun);
  backgroundRunRef.current = backgroundRun;
  // This chat's computer ({ sandboxId }); restored from saved chat if still alive.
  const computerRef = useRef(null);
  computerRef.current ??= saved?.sandboxId ? { sandboxId: saved.sandboxId } : createComputer();
  const hasPendingRun = Boolean(saved?.runId && saved?.runToken && saved?.runStatus === 'running');
  const [items, setItems] = useState(() => (saved?.items?.length && !saved?.sandboxId && !hasPendingRun
    ? [...saved.items, { kind: 'note', text: 'Reopened. The earlier computer and its files were deleted when this chat ended; a new computer starts when needed.' }]
    : Array.isArray(saved?.items) ? saved.items : []));
  const [input, setInput] = useState('');
  const [attachment, setAttachment] = useState(null);
  const [attachError, setAttachError] = useState('');
  const fileInputRef = useRef(null);
  const [running, setRunning] = useState(hasPendingRun);
  const [computer, setComputer] = useState(() => {
    if (saved?.sandboxId) return 'on';
    if (!hasPendingRun && (saved?.files?.length || saved?.items?.some((item) => item.kind === 'tool'))) return 'ended';
    return 'off';
  });
  // The Pollinations sign-in panel: null, or { machines, waiting (a message
  // is held for it) } while it's shown.
  const [signIn, setSignIn] = useState(null);
  const messagesRef = useRef(Array.isArray(saved?.messages) ? saved.messages : []);
  const reopenedRef = useRef(Boolean(saved?.messages?.length && !saved?.sandboxId && !hasPendingRun));
  const runRef = useRef(saved?.runId && saved?.runToken
    ? {
      runId: saved.runId,
      runToken: saved.runToken,
      privateKey: saved.runPrivateKey || '',
      status: saved.runStatus || '',
      lastSeq: saved.runLastSeq || 0,
    }
    : null);
  const userStoppedRef = useRef(false);
  // The project this chat is saved as (null until its first save).
  const projectIdRef = useRef(projectId);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Set synchronously, so a second send can't slip in before `running`
  // re-renders.
  const busyRef = useRef(hasPendingRun);
  const cooldownUntilRef = useRef(0);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const startCooldown = useCallback((ms = AGENT_COOLDOWN_MS) => {
    const until = Date.now() + Math.max(0, ms);
    if (until <= cooldownUntilRef.current) return;
    cooldownUntilRef.current = until;
    setCooldownSeconds(Math.ceil((until - Date.now()) / 1000));
  }, []);
  const cooldownActive = cooldownSeconds > 0;
  useEffect(() => {
    if (!cooldownActive) return undefined;
    const tick = () => {
      const remaining = cooldownUntilRef.current - Date.now();
      if (remaining <= 0) {
        cooldownUntilRef.current = 0;
        setCooldownSeconds(0);
      } else {
        setCooldownSeconds(Math.ceil(remaining / 1000));
      }
    };
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [cooldownActive]);
  // The message held until the user has signed in.
  const waitingRef = useRef('');
  const abortRef = useRef(null);
  const bottomRef = useRef(null);
  const [files, setFiles] = useState(() => (Array.isArray(saved?.files) ? saved.files : []));
  const filesRef = useRef(files);
  filesRef.current = files;
  const [filesOpen, setFilesOpen] = useState(false);
  const [preview, setPreview] = useState(() => saved?.preview || null);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const [previewReloadKey, setPreviewReloadKey] = useState(0);
  const [rightTab, setRightTab] = useState('files');
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [downloading, setDownloading] = useState('');
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [confirmNewChat, setConfirmNewChat] = useState(false);
  const [editingIndex, setEditingIndex] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const editTextareaRef = useRef(null);
  const refreshTimerRef = useRef(null);

  const saveChat = useCallback((nextFiles = filesRef.current, { adopt = true } = {}) => {
    const toSave = forSaving(itemsRef.current);
    if (!onSave || !toSave.some((item) => item.kind === 'user')) return;
    const savedId = onSave(projectIdRef.current, {
      items: toSave,
      messages: messagesRef.current,
      sandboxId: computerRef.current?.sandboxId || '',
      files: nextFiles,
      runId: runRef.current?.runId || '',
      runToken: runRef.current?.runToken || '',
      runPrivateKey: runRef.current?.privateKey || '',
      runStatus: runRef.current?.status || '',
      runLastSeq: runRef.current?.lastSeq || 0,
      preview: previewRef.current || null,
    }, { adopt });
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
  const saveChatRef = useRef(saveChat);
  saveChatRef.current = saveChat;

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
    if (computerRef.current?.sandboxId) {
      try {
        return await downloadOutputFile(computerRef.current, file.path);
      } catch (err) {
        if (!(err instanceof AgentError && err.ended)) throw err;
      }
    }
    if (runRef.current?.runId && runRef.current?.runToken) {
      return downloadRunOutputFile(runRef.current.runId, runRef.current.runToken, file.path, runRef.current.privateKey || '');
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
    const downloadable = files.filter((f) => isFileDownloadable(f, computer));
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

  // Caches snapshotted output files reported by a background run so they stay
  // downloadable in the local project store even after the server deletes them.
  // Returns true when every cached server file was safely saved locally.
  const syncRunFiles = useCallback(async (serverFiles, runId, runToken, privateKey = '') => {
    if (!Array.isArray(serverFiles) || !serverFiles.length) return true;
    const prevByPath = new Map(filesRef.current.map((f) => [f.path, f]));
    const nextFiles = [];
    const newBlobs = new Map();
    let allCached = true;
    for (const file of serverFiles) {
      const prev = prevByPath.get(file.path);
      if (prev?.hash && prev.size === file.size && prev.modified === file.modified) {
        nextFiles.push({ ...file, hash: prev.hash });
        continue;
      }
      if (file.cached && file.size <= MAX_DOWNLOAD_BYTES && runId && runToken) {
        try {
          const { blob } = await downloadRunOutputFile(runId, runToken, file.path, privateKey);
          const bytes = new Uint8Array(await blob.arrayBuffer());
          const hash = await sha256Hex(bytes);
          newBlobs.set(hash, bytes);
          nextFiles.push({ ...file, hash });
          continue;
        } catch {
          allCached = false;
        }
      }
      nextFiles.push(file);
    }
    if (newBlobs.size) {
      cacheBlobs(newBlobs);
      if (projectIdRef.current) await putBlobs(projectIdRef.current, newBlobs);
    }
    setFiles(nextFiles);
    filesRef.current = nextFiles;
    saveChat(nextFiles);
    return allCached;
  }, [saveChat]);

  // Stops an active foreground-only run and cleans up its computer + saved state
  // when leaving the workspace or closing the tab/computer.
  const stopActiveRunOnExit = useCallback((chat, { adopt = false } = {}) => {
    const activeRun = runRef.current;
    if (activeRun?.status === 'running') {
      activeRun.status = 'stopped';
      if (activeRun.runId && activeRun.runToken) {
        stopAgentRun(activeRun.runId, activeRun.runToken, { keepalive: true, endComputer: true });
      }
      messagesRef.current = trimUnfinishedTurn(messagesRef.current);
      const rest = itemsRef.current.filter((item) => item.kind !== 'thinking');
      itemsRef.current = [...rest, { kind: 'note', text: 'Stopped.' }];
      endComputer(chat);
      saveChatRef.current(filesRef.current, { adopt });
      return true;
    }
    return false;
  }, []);

  // Clean up the computer when leaving this workspace in the app (not on
  // browser refresh, and never while a remote background run is in progress so
  // powering off the computer lets the cloud task continue when enabled).
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    const chat = computerRef.current;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      setTimeout(() => {
        if (mountedRef.current) return;
        if (!backgroundRunRef.current && stopActiveRunOnExit(chat, { adopt: false })) return;
        if (runRef.current?.status !== 'running') endComputer(chat);
      }, 0);
    };
  }, [stopActiveRunOnExit]);

  // When background runs are turned off, closing the tab/app or powering off
  // stops any active run immediately instead of letting it keep running.
  useEffect(() => {
    const handlePageHide = () => {
      if (backgroundRunRef.current) return;
      stopActiveRunOnExit(computerRef.current, { adopt: false });
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => window.removeEventListener('pagehide', handlePageHide);
  }, [stopActiveRunOnExit]);

  // Verify any saved sandbox and refresh its files list after a page reload,
  // and warm locally saved file blobs from disk/IndexedDB.
  useEffect(() => {
    const hashes = (saved?.files || []).map((f) => f.hash).filter(Boolean);
    if (projectId && hashes.length) ensureBlobs(projectId, hashes).catch(() => {});
    if (saved?.sandboxId && !hasPendingRun) refreshFiles();
  }, [projectId, saved?.files, saved?.sandboxId, hasPendingRun, refreshFiles]);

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

  const handleRunEvent = useCallback((event) => {
    if (typeof event.seq === 'number' && runRef.current) {
      runRef.current.lastSeq = Math.max(runRef.current.lastSeq || 0, event.seq);
    }
    setItems((list) => {
      const rest = list.filter((item) => item.kind !== 'thinking');
      if (event.type === 'thinking') return [...rest, { kind: 'thinking' }];
      if (event.type === 'text') return [...rest, { kind: 'assistant', text: event.text }];
      if (event.type === 'note') return [...rest, { kind: 'note', text: event.text }];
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
      const nextPreview = { url: event.url, port: event.port, path: event.path || '/' };
      setPreview(nextPreview);
      previewRef.current = nextPreview;
      setPreviewReloadKey((k) => k + 1);
      setRightTab('preview');
    }
    if (event.type === 'files' && Array.isArray(event.files)) {
      setFiles((prev) => {
        const prevByPath = new Map(prev.map((f) => [f.path, f]));
        return event.files.map((f) => {
          const old = prevByPath.get(f.path);
          return old?.hash && old.size === f.size && old.modified === f.modified ? { ...f, hash: old.hash } : f;
        });
      });
    }
    if (event.type === 'tool' && event.status === 'done') scheduleRefresh();
  }, [scheduleRefresh]);

  const followActiveRun = useCallback(async ({ runId, runToken, privateKey = '', since = 0, controller }) => {
    try {
      const data = await followAgentRun({
        runId,
        runToken,
        privateKey,
        computer: computerRef.current,
        since,
        onEvent: handleRunEvent,
        signal: controller.signal,
      });
      if (Array.isArray(data.messages)) {
        messagesRef.current = data.status === 'stopped' ? trimUnfinishedTurn(data.messages) : data.messages;
      }
      if (data.preview && !previewRef.current) {
        setPreview(data.preview);
        previewRef.current = data.preview;
      }
      if (!data.sandboxId && messagesRef.current.length) reopenedRef.current = true;
      const hadComputer = Boolean(
        computerRef.current?.sandboxId
        || filesRef.current.length
        || (data.events || []).some((e) => e.type === 'computer')
        || itemsRef.current.some((item) => item.kind === 'tool'),
      );
      setComputer((prev) => (data.computerRunning || data.sandboxId ? 'on' : (prev === 'on' || hadComputer ? 'ended' : 'off')));
      runRef.current = {
        runId,
        runToken,
        privateKey,
        status: data.status,
        lastSeq: Math.max(runRef.current?.lastSeq || 0, (data.nextSeq || 1) - 1),
      };
      const allCached = await syncRunFiles(data.files || [], runId, runToken, privateKey);
      if (allCached) {
        await deleteAgentRun(runId, runToken);
        runRef.current = null;
      }
    } catch (err) {
      setItems((list) => list.filter((item) => item.kind !== 'thinking'));
      if (err?.name === 'AbortError') {
        if (userStoppedRef.current) {
          if (runRef.current) runRef.current.status = 'stopped';
          addItem({ kind: 'note', text: 'Stopped.' });
        } else if (!mountedRef.current && !backgroundRunRef.current) {
          // Unmounted with background runs disabled: unmount cleanup stops the run and saves.
          return;
        } else {
          // Aborted by unmount / navigation with background runs enabled: keep runStatus 'running' so reopening reconnects.
          saveChat(filesRef.current, { adopt: mountedRef.current });
          return;
        }
      } else {
        if (err.partial) messagesRef.current = err.partial;
        if (runRef.current) runRef.current.status = 'error';
        if (err instanceof AgentError && err.ended) {
          computerRef.current.sandboxId = '';
          if (messagesRef.current.length) reopenedRef.current = true;
          setComputer('ended');
          setFiles([]);
          setPreview(null);
          previewRef.current = null;
          setRightTab('files');
        }
        addItem({ kind: 'error', text: err?.message || 'Something went wrong.' });
        if (err instanceof AgentError && err.signIn) setSignIn({ machines: err.machines, waiting: false });
        const allCached = err.runData?.files?.length
          ? await syncRunFiles(err.runData.files, runId, runToken, privateKey)
          : true;
        if (allCached && err.runData) {
          await deleteAgentRun(runId, runToken);
          runRef.current = null;
        }
      }
      messagesRef.current = trimUnfinishedTurn(messagesRef.current);
    } finally {
      userStoppedRef.current = false;
      if (mountedRef.current) {
        setItems((list) => list.filter((item) => item.kind !== 'thinking'));
        abortRef.current = null;
        busyRef.current = false;
        setRunning(false);
        setTimeout(() => saveChat(), 0);
      }
    }
  }, [handleRunEvent, saveChat, syncRunFiles]);

  useEffect(() => {
    if (editingIndex !== null) {
      editTextareaRef.current?.focus();
    }
  }, [editingIndex]);

  const send = useCallback(async (raw, attached = null, keptAttachment = null) => {
    const text = String(raw || '').trim();
    const activeAttachment = keptAttachment?.name && keptAttachment?.block && computerRef.current?.sandboxId ? keptAttachment : null;
    if ((!text && !attached && !activeAttachment) || busyRef.current || Date.now() < cooldownUntilRef.current) return;
    busyRef.current = true;
    userStoppedRef.current = false;
    startCooldown(AGENT_COOLDOWN_MS);
    setEditingIndex(null);
    setEditDraft('');
    setInput('');
    setAttachment(null);
    setAttachError('');
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let startedRun = false;
    try {
      const status = await agentStatus();
      if (!status.signedIn || status.machines === false) {
        // Sent again once the sign-in panel reports success.
        cooldownUntilRef.current = 0;
        setCooldownSeconds(0);
        waitingRef.current = { text, attached, keptAttachment: activeAttachment };
        setSignIn({ machines: Boolean(status.signedIn), waiting: true });
        return;
      }
      waitingRef.current = null;
      setSignIn(null);
      const attachmentName = attached?.name || activeAttachment?.name || '';
      const displayText = attachmentName
        ? (text ? `${text}\n\n[Attached: ${attachmentName}]` : `[Attached: ${attachmentName}]`)
        : text;
      const checkText = [text, attached ? `${attached.name}\n${attached.content}` : (text ? '' : activeAttachment?.name || '')].filter(Boolean).join('\n\n');
      let moderationPass = '';
      if (checkText) {
        const needsSplit = Boolean(attached) || (!text && Boolean(activeAttachment));
        const check = await checkContent({
          text: checkText,
          ...(needsSplit ? { splitAt: text.length } : {}),
          signal: controller.signal,
        });
        if (!check.allowed) {
          addItem({ kind: 'user', text: displayText, promptText: text });
          addItem({ kind: 'error', text: check.message });
          return;
        }
        moderationPass = check.passToken || '';
      }
      let uploadedPath = '';
      let attachedBlock = activeAttachment?.block || '';
      if (attached) {
        addItem({ kind: 'user', text: displayText, promptText: text });
        addItem({ kind: 'thinking' });
        const uploaded = await uploadInputFile(computerRef.current, attached.name, attached.content, controller.signal);
        if (uploaded.started) setComputer('on');
        uploadedPath = uploaded.path;
        attachedBlock = uploadedPath
          ? `Attached file saved on your computer at \`${uploadedPath}\` (${attached.name}, ${formatSize(attached.size)}). Use \`read_file\` or \`run_command\` to inspect it.`
          : '';
        // Store the attachment block on the newly added user item so editing it
        // later preserves the uploaded file reference while the sandbox lives.
        if (attachedBlock) {
          setItems((list) => {
            const next = [...list];
            for (let idx = next.length - 1; idx >= 0; idx -= 1) {
              if (next[idx]?.kind === 'user') {
                next[idx] = { ...next[idx], attachedName: attached.name, attachedBlock };
                break;
              }
            }
            return next;
          });
        }
      } else {
        addItem({
          kind: 'user',
          text: displayText,
          promptText: text,
          ...(activeAttachment ? { attachedName: activeAttachment.name, attachedBlock } : {}),
        });
        addItem({ kind: 'thinking' });
      }
      const userBody = [text, attachedBlock].filter(Boolean).join('\n\n');
      const content = reopenedRef.current ? `${REOPENED_NOTE}\n\n${userBody}` : userBody;
      const conversation = [...messagesRef.current, { role: 'user', content }];
      messagesRef.current = conversation;
      reopenedRef.current = false;

      const started = await startAgentRun({
        messages: conversation,
        computer: computerRef.current,
        moderationPass,
        background: backgroundRunRef.current,
        signal: controller.signal,
      });
      runRef.current = {
        runId: started.runId,
        runToken: started.runToken,
        privateKey: started.privateKey,
        status: 'running',
        lastSeq: 0,
      };
      startedRun = true;
      // Persist runId + runToken + privateKey locally right away so powering
      // off immediately still lets reopening reconnect and decrypt the run.
      saveChat();
      await followActiveRun({
        runId: started.runId,
        runToken: started.runToken,
        privateKey: started.privateKey,
        since: 0,
        controller,
      });
    } catch (err) {
      if (!startedRun) {
        setItems((list) => list.filter((item) => item.kind !== 'thinking'));
        if (err?.name === 'AbortError') {
          addItem({ kind: 'note', text: 'Stopped.' });
        } else {
          addItem({ kind: 'error', text: err?.message || 'Something went wrong.' });
          if (err instanceof AgentError && err.signIn) setSignIn({ machines: err.machines, waiting: false });
          if (err instanceof AgentError && err.cooldown && err.retryAfterSeconds > 0) startCooldown(err.retryAfterSeconds * 1000);
        }
        const convo = messagesRef.current;
        const lastUser = convo.map((m) => m.role).lastIndexOf('user');
        if (lastUser >= 0) messagesRef.current = convo.slice(0, lastUser);
      }
    } finally {
      if (!startedRun) {
        setItems((list) => list.filter((item) => item.kind !== 'thinking'));
        abortRef.current = null;
        busyRef.current = false;
        setRunning(false);
        setTimeout(() => saveChat(), 0);
      }
    }
  }, [followActiveRun, saveChat, startCooldown]);

  // Reconnect to a background run when reopening a saved chat (e.g. after
  // powering the computer off and back on).
  const resumedRef = useRef(false);
  useEffect(() => {
    if (resumedRef.current || !hasPendingRun || !saved?.runId || !saved?.runToken) return undefined;
    resumedRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    const id = setTimeout(() => {
      followActiveRun({
        runId: saved.runId,
        runToken: saved.runToken,
        privateKey: saved.runPrivateKey || '',
        since: saved.runLastSeq || 0,
        controller,
      });
    }, 0);
    return () => {
      clearTimeout(id);
      controller.abort();
      resumedRef.current = false;
    };
  }, [hasPendingRun, saved?.runId, saved?.runToken, saved?.runPrivateKey, saved?.runLastSeq, followActiveRun]);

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
    if (held && (held.text || held.attached || held.keptAttachment)) send(held.text, held.attached, held.keptAttachment || null);
  };

  const startEditingItem = (index) => {
    if (busyRef.current || running) return;
    const target = itemsRef.current[index];
    if (!target || target.kind !== 'user') return;
    setEditingIndex(index);
    setEditDraft(target.promptText ?? target.text ?? '');
  };

  const cancelEditingItem = () => {
    setEditingIndex(null);
    setEditDraft('');
  };

  const submitEditedItem = (index) => {
    if (busyRef.current || running || Date.now() < cooldownUntilRef.current) return;
    const target = itemsRef.current[index];
    if (!target || target.kind !== 'user') return;
    const trimmed = editDraft.trim();
    const keptAttachment = target.attachedName && target.attachedBlock && computerRef.current?.sandboxId
      ? { name: target.attachedName, block: target.attachedBlock }
      : null;
    if (!trimmed && !keptAttachment) return;

    const truncated = truncateAgentHistory(itemsRef.current, messagesRef.current, index);
    itemsRef.current = truncated.items;
    setItems(truncated.items);
    messagesRef.current = truncated.messages;
    if (truncated.cutMsgIndex === 0) reopenedRef.current = false;
    else if (!computerRef.current?.sandboxId) reopenedRef.current = true;
    runRef.current = null;
    setSignIn(null);
    send(trimmed, null, keptAttachment);
  };

  const stopCurrentRun = () => {
    userStoppedRef.current = true;
    if (runRef.current?.runId && runRef.current?.runToken) {
      stopAgentRun(runRef.current.runId, runRef.current.runToken);
    }
    abortRef.current?.abort();
  };

  const startNewChat = () => {
    userStoppedRef.current = true;
    if (runRef.current?.runId && runRef.current?.runToken && runRef.current.status === 'running') {
      stopAgentRun(runRef.current.runId, runRef.current.runToken);
    }
    abortRef.current?.abort();
    endComputer(computerRef.current);
    computerRef.current = createComputer();
    runRef.current = null;
    messagesRef.current = [];
    setItems([]);
    setAttachment(null);
    setAttachError('');
    setComputer('off');
    clearTimeout(refreshTimerRef.current);
    setFiles([]);
    setFilesError('');
    setPreview(null);
    previewRef.current = null;
    setRightTab('files');
    setFilesOpen(false);
    setEditingIndex(null);
    setEditDraft('');
    waitingRef.current = null;
    setSignIn(null);
    onNewChat?.();
  };

  const status = COMPUTER_STATUS[computer];

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <Bot size={18} className="shrink-0 text-slate-600" aria-hidden="true" />
          <h1 className="text-sm font-bold text-slate-800">Agent</h1>
          <span
            role="status"
            title={status.hint}
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${status.badge}`}
          >
            <span className="relative flex h-2 w-2 shrink-0" aria-hidden="true">
              {status.pulse && <span className={`absolute inline-flex h-full w-full rounded-full opacity-75 motion-safe:animate-ping ${status.dot}`} />}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${status.dot}`} />
            </span>
            <Cpu size={13} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{status.label}</span>
          </span>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {preview && (
            <button
              type="button"
              onClick={() => { setRightTab('preview'); setFilesOpen(true); }}
              aria-label="Preview"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:hidden dark:border-white/15 dark:hover:bg-white/10"
            >
              <Eye size={13} aria-hidden="true" />
              Preview
            </button>
          )}
          <button
            type="button"
            onClick={() => { setRightTab('files'); setFilesOpen(true); }}
            aria-label={`Files (${files.length})`}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:hidden dark:border-white/15 dark:hover:bg-white/10"
          >
            <FolderOpen size={13} aria-hidden="true" />
            Files{files.length ? ` (${files.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setConfirmNewChat(true)}
            disabled={!items.length && !running}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-default disabled:opacity-50 dark:border-white/15 dark:hover:bg-white/10"
          >
            <Plus size={13} aria-hidden="true" />
            New chat
          </button>
        </div>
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
              if (editingIndex === i) {
                const canSubmitEdit = (Boolean(editDraft.trim()) || Boolean(item.attachedName && item.attachedBlock && computer === 'on')) && cooldownSeconds === 0;
                return (
                  <div key={i} className="ml-auto flex w-full max-w-[85%] flex-col gap-2 rounded-2xl border border-slate-300 bg-surface p-3 shadow-sm dark:border-white/15 dark:bg-white/5">
                    <textarea
                      ref={editTextareaRef}
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelEditingItem();
                        } else if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          if (canSubmitEdit) submitEditedItem(i);
                        }
                      }}
                      rows={3}
                      aria-label="Edit message"
                      className="max-h-60 min-h-16 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-400 dark:border-white/15 dark:bg-slate-50"
                    />
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>
                        {cooldownSeconds > 0
                          ? `Wait ${cooldownSeconds}s before resending. Restarting from here removes later responses.`
                          : 'Restarting from here removes later responses.'}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={cancelEditingItem}
                          className="cursor-pointer rounded-lg px-2.5 py-1.5 font-medium text-slate-600 hover:bg-slate-200/70 dark:hover:bg-white/10"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => submitEditedItem(i)}
                          disabled={!canSubmitEdit}
                          title={cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s before resending` : 'Resend'}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#0f1b33] px-3 py-1.5 font-semibold text-white hover:bg-[#1c2b4a] disabled:cursor-default disabled:opacity-40 dark:bg-white dark:text-slate-50 dark:hover:bg-slate-800"
                        >
                          <ArrowUp size={13} strokeWidth={2.5} aria-hidden="true" />
                          {cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s` : 'Resend'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }
              return (
                <div key={i} className="group ml-auto flex max-w-[85%] items-end gap-2 rounded-2xl bg-slate-900 px-4 py-2.5 text-sm text-white dark:bg-white dark:text-slate-50">
                  <span className="min-w-0 flex-1 whitespace-pre-wrap">{item.text}</span>
                  {!running && (
                    <button
                      type="button"
                      onClick={() => startEditingItem(i)}
                      aria-label="Edit message"
                      title="Edit and restart from here"
                      className="-mb-0.5 -mr-1 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center self-end rounded-md text-current opacity-65 transition-opacity hover:bg-white/15 hover:opacity-100 focus:opacity-100 dark:hover:bg-slate-50/10"
                    >
                      <Pencil size={12} aria-hidden="true" />
                    </button>
                  )}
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
        {(attachment || attachError || (!running && cooldownSeconds > 0)) && (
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
            {!running && cooldownSeconds > 0 && (
              <span className="text-xs text-slate-600 dark:text-slate-400">
                Please wait {cooldownSeconds}s before sending another message.
              </span>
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
            disabled={running}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!running && cooldownSeconds === 0) send(input, attachment);
              }
            }}
            rows={1}
            placeholder={running ? 'The Agent is working…' : 'Message the Agent...'}
            aria-label="Message the Agent"
            className="max-h-48 min-h-11 flex-1 resize-none bg-transparent px-3 py-[0.7rem] text-[15px] leading-6 text-slate-900 outline-none placeholder:text-slate-500 disabled:cursor-not-allowed disabled:opacity-60 dark:placeholder:text-slate-400"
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
              onClick={stopCurrentRun}
              aria-label="Stop"
              title="Stop"
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0f1b33] text-white transition-colors hover:bg-[#1c2b4a] dark:bg-white dark:text-slate-50 dark:hover:bg-slate-800"
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={(!input.trim() && !attachment) || cooldownSeconds > 0}
              aria-label="Send"
              title={cooldownSeconds > 0 ? `Wait ${cooldownSeconds}s before sending again` : 'Send'}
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
