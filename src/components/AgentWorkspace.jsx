import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { zipSync } from 'fflate';
import {
  ArrowUp, Bot, ChevronRight, Cpu, Download, ExternalLink, Eye, File, FilePen, FileText, FolderOpen, Globe, Loader2, LockKeyhole, Paperclip, Pencil, Plus,
  RefreshCw, Search, ShieldCheck, Square, Terminal, TriangleAlert, X,
} from 'lucide-react';
import Markdown from './Markdown';
import ConfirmModal from './ConfirmModal';
import { ConfirmedLink } from './ExternalLinkConfirm';
import {
  AgentError, agentStatus, createComputer, downloadOutputFile, endComputer, forgetAgentStatus, listOutputFiles, runAgent,
  safeUploadName, truncateAgentHistory, uploadInputFile,
} from '../lib/agent';
import {
  addAgentAttachments, formatFileSize as formatSize, MAX_AGENT_ATTACHMENTS, MAX_MESSAGE_IMAGES,
} from '../lib/agentAttachments';
import { blobBytes, cacheBlobs, ensureBlobs, putBlobs } from '../lib/blobStore';
import { sha256Hex } from '../lib/codebase/hash';
import { checkContent } from '../lib/moderation';
import { AGENT_REOPENED_NOTE as REOPENED_NOTE, agentAttachedNote } from '../../electron/server/moderationPass.js';
import { repairConversation, withoutOldImages } from '../../electron/server/agentContext.js';
import ErrorText from './ErrorText';
import { saveFile } from '../lib/saveFile';
import { loadVercelProject } from '../lib/vercel';
import { buildAgentVercelBundle, findAgentPublishPlan } from '../lib/agentPublish';
import PollinationsSignIn from './PollinationsSignIn';

const VercelPublishDialog = lazy(() => import('./VercelPublishDialog'));

// Whether the saved Pollinations sign-in can run the Agent, and what the
// sign-in panel asks for when it can't (a sign-in, or the Machines permission).
const canRun = (status) => Boolean(status.signedIn) && status.machines !== false;
const setupNoticeFor = (status) => ({ kind: 'pollinations', machines: Boolean(status.signedIn) });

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
  web_search: { Icon: Search, verb: 'Searched', running: 'Searching' },
  web_fetch: { Icon: Globe, verb: 'Read page', running: 'Reading page' },
};

// Shared by a user bubble and its message in the conversation, so
// edit-and-resend finds where to cut (truncateAgentHistory).
const newUid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

const compactNumber = (n) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
// What one message cost, under the Agent's answer.
const usageLine = ({ steps = 0, seconds = 0, promptTokens = 0, cachedTokens = 0, completionTokens = 0 }) => {
  const parts = [`${steps} ${steps === 1 ? 'step' : 'steps'}`, `${seconds}s`];
  if (promptTokens || completionTokens) {
    const cached = promptTokens ? Math.round((cachedTokens / promptTokens) * 100) : 0;
    parts.push(`${compactNumber(promptTokens)} tokens in${cached ? ` (${cached}% cached)` : ''}`, `${compactNumber(completionTokens)} out`);
  }
  return parts.join(' · ');
};

const AGENT_COOLDOWN_MS = 10_000;
const COMPUTER_STATUS_POLL_MS = 30_000;

// Names for a message's attached files on the computer, none the same:
// "notes.txt" twice becomes notes.txt and notes-2.txt.
const uploadNames = (attachments) => {
  const used = new Set();
  return attachments.map((a) => {
    const name = safeUploadName(a.name);
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let n = 2; used.has(candidate); n += 1) candidate = `${stem}-${n}${ext}`;
    used.add(candidate);
    return candidate;
  });
};
// The server's download limit (MAX_DOWNLOAD_BYTES in agentApi.js).
const MAX_DOWNLOAD_BYTES = 1_000_000;
const isFileDownloadable = (file, computer) => Boolean(file.hash) || (computer === 'on' && file.size <= MAX_DOWNLOAD_BYTES);

// The agent sometimes links to a file it saved, as
// "sandbox:/home/user/outputs/report.md". -> that file's path as the Files
// panel has it, or ''.
const linkedFilePath = (href) => {
  const match = /^(?:sandbox:|file:\/\/)?\/home\/user\/outputs\/(.+)$/.exec(String(href || ''));
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
};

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
  if (name === 'web_search') return String(args.query || '');
  if (name === 'web_fetch') return String(args.url || '');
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
  // The syntax check a write or edit ran on the file (agentApi.js).
  const badSyntax = r.check?.ok === false;
  const failed = Boolean(r.error) || badSyntax || (hasExit && r.exitCode != null && r.exitCode !== 0);
  const body = hasExit
    ? [r.stdout, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join('\n') || (r.error ? '' : '(no output)')
    : step.name === 'read_file' || step.name === 'web_search' || step.name === 'web_fetch' ? r.content
      : step.name === 'write_file' ? String(step.args.content || '')
        : step.name === 'edit_file' ? `- ${String(step.args.old_text || '')}\n+ ${String(step.args.new_text || '')}`
          : step.name === 'open_preview' ? String(r.previewUrl || '')
            : '';
  const detail = badSyntax ? `Syntax check failed:\n${r.check.output || ''}\n\n${body || ''}` : body;
  return (
    <div data-agent-step="" className="text-[13px]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={step.status === 'running' || !(detail || r.error)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-100 disabled:cursor-default disabled:hover:bg-transparent dark:hover:bg-white/5"
        aria-expanded={open}
      >
        {step.status === 'running'
          ? <Loader2 size={14} className="shrink-0 animate-spin text-slate-600" aria-hidden="true" />
          : <Icon size={14} className={`shrink-0 ${failed ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700'}`} aria-hidden="true" />}
        <span className="shrink-0 font-semibold text-slate-800">{step.status === 'running' ? running : verb}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-slate-600 dark:text-slate-400">{toolSubject(step.name, step.args)}</code>
        {(step.name === 'run_command' || step.name === 'lint') && r.exitCode != null && (
          <span className={`shrink-0 font-mono text-xs ${failed ? 'text-amber-600 dark:text-amber-400' : 'text-slate-600'}`}>exit {r.exitCode}</span>
        )}
        {badSyntax && step.status !== 'running' && (
          <span className="shrink-0 font-mono text-xs text-amber-600 dark:text-amber-400">syntax error</span>
        )}
        {(detail || r.error) && step.status !== 'running' && (
          <ChevronRight size={14} className={`shrink-0 text-slate-600 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        )}
      </button>
      {open && (
        <pre className="mx-2 mb-1.5 max-h-72 overflow-auto whitespace-pre-wrap wrap-break-word rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[12.5px] text-slate-900 dark:border-white/10 dark:bg-white/5">
          {r.error ? `Error: ${r.error}` : detail}
        </pre>
      )}
    </div>
  );
}

// One line for a run of finished steps: "Ran 3 commands, wrote 2 files".
const STEP_SUMMARY = [
  [['run_command'], 'ran', 'command', 'commands'],
  [['read_file'], 'read', 'file', 'files'],
  [['write_file'], 'wrote', 'file', 'files'],
  [['edit_file'], 'edited', 'file', 'files'],
  [['lint'], 'checked the code', '', ''],
  [['web_search'], 'searched the web', '', ''],
  [['web_fetch'], 'read', 'page', 'pages'],
  [['open_preview'], 'opened the preview', '', ''],
];
const summarizeSteps = (steps) => {
  const parts = [];
  for (const [names, verb, one, many] of STEP_SUMMARY) {
    const n = steps.filter((step) => names.includes(step.name)).length;
    if (!n) continue;
    parts.push(one ? `${verb} ${n} ${n === 1 ? one : many}` : verb);
  }
  const known = new Set(STEP_SUMMARY.flatMap(([names]) => names));
  const other = steps.filter((step) => !known.has(step.name)).length;
  if (other) parts.push(`used ${other} other ${other === 1 ? 'tool' : 'tools'}`);
  const text = parts.join(', ') || 'Worked';
  return text[0].toUpperCase() + text.slice(1);
};

// A run of consecutive steps, folded into one line of the Agent's turn.
// While the Agent works, the line shows the step it is on, replaced by the
// next one as it starts, so steps don't pile up in the chat. When done, it
// shows a summary. Clicking it lists every step.
function StepGroup({ steps, live }) {
  const [open, setOpen] = useState(false);
  const current = steps.find((step) => step.status === 'running') || (live ? steps.at(-1) : null);
  const failed = steps.filter((step) => {
    const r = step.result || {};
    return Boolean(r.error) || r.check?.ok === false
      || ((step.name === 'run_command' || step.name === 'lint') && r.exitCode != null && r.exitCode !== 0);
  }).length;
  const label = current && (TOOL_LABEL[current.name] || { running: 'Using', verb: 'Used' });
  const auto = current?.name === 'lint' && current.args?.auto;
  const action = current && (current.status === 'running'
    ? (auto ? 'Auto-linting' : label.running)
    : (auto ? 'Auto-linted' : label.verb));
  return (
    <div data-agent-steps="" className="w-full">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-2 text-left text-[13px] text-slate-600 hover:text-slate-900"
      >
        {current
          ? <Loader2 size={13} className="shrink-0 animate-spin" aria-hidden="true" />
          : <Cpu size={13} className="shrink-0" aria-hidden="true" />}
        {current ? (
          <span data-agent-current-step="" className="flex min-w-0 items-center gap-1.5">
            <span className="shrink-0 font-semibold text-slate-800">{action}</span>
            <code className="min-w-0 truncate font-mono text-[12.5px]">{toolSubject(current.name, current.args || {})}</code>
            <span className="shrink-0 text-slate-500">{`· step ${steps.indexOf(current) + 1}`}</span>
          </span>
        ) : <span className="truncate">{summarizeSteps(steps)}</span>}
        {!current && failed > 0 && (
          <span className="shrink-0 text-amber-600 dark:text-amber-400">{`· ${failed} failed`}</span>
        )}
        <ChevronRight size={13} className={`shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="mt-1 flex flex-col border-l-2 border-slate-200 pl-2 dark:border-white/10">
          {steps.map((step, i) => <ToolStep key={step.id || i} step={step} />)}
        </div>
      )}
    </div>
  );
}

// The chat as turns: each user message, then everything the Agent did and
// said in answer as one block, its consecutive steps folded into groups.
// Items keep their index, which edit-and-resend uses.
const chatTurns = (items) => {
  const turns = [];
  items.forEach((item, index) => {
    if (item.kind === 'user') {
      turns.push({ kind: 'user', item, index });
      return;
    }
    let turn = turns.at(-1);
    if (!turn || turn.kind !== 'agent') {
      turn = { kind: 'agent', index, parts: [] };
      turns.push(turn);
    }
    const last = turn.parts.at(-1);
    if (item.kind === 'tool' && last?.kind === 'steps') last.steps.push(item);
    else if (item.kind === 'tool') turn.parts.push({ kind: 'steps', index, steps: [item] });
    else turn.parts.push({ kind: item.kind, index, item });
  });
  return turns;
};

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

// A run that ended early (Stop, an error) leaves the step it was on spinning.
const settleSteps = (list) => list
  .filter((item) => item.kind !== 'thinking')
  .map((item) => (item.kind === 'tool' && item.status === 'running'
    ? { ...item, status: 'done', result: item.result || { error: 'Stopped before it finished.' } }
    : item));

export default function AgentWorkspace({ initialPrompt = '', initialAttachments = null, saved = null, projectId = null, projectName = '', onSave = null, onNewChat = null }) {
  // This chat's computer ({ sandboxId }); restored from saved chat if still alive.
  const computerRef = useRef(null);
  computerRef.current ??= saved?.sandboxId ? { sandboxId: saved.sandboxId } : createComputer();
  // A computer existed earlier and is gone now (not merely never started).
  const hadEndedComputer = Boolean(!saved?.sandboxId
    && (saved?.files?.length || saved?.items?.some((item) => item.kind === 'tool')));
  const [items, setItems] = useState(() => (saved?.items?.length && hadEndedComputer
    ? [...saved.items, { kind: 'note', text: 'Reopened. The earlier computer and its files were deleted when this chat ended; a new computer starts when needed.' }]
    : Array.isArray(saved?.items) ? saved.items : []));
  const [input, setInput] = useState('');
  // Read files (agentAttachments.js) for the next message.
  const [attachments, setAttachments] = useState([]);
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [attachError, setAttachError] = useState('');
  // The images each message showed the model, by its uid, so an edited
  // message is sent with them again. Not saved.
  const imagesByUidRef = useRef(new Map());
  const fileInputRef = useRef(null);
  const [running, setRunning] = useState(false);
  const [computer, setComputer] = useState(() => {
    if (saved?.sandboxId) return 'on';
    if (hadEndedComputer) return 'ended';
    return 'off';
  });
  // The Pollinations sign-in panel, shown when the saved sign-in is missing or
  // lacks the Machines permission: null, or { kind: 'pollinations', machines,
  // waiting (a message is held for it) }.
  const [setupNotice, setSetupNotice] = useState(null);
  const messagesRef = useRef(Array.isArray(saved?.messages) ? saved.messages : []);
  const reopenedRef = useRef(Boolean(saved?.messages?.length && hadEndedComputer));
  // The project this chat is saved as (null until its first save).
  const projectIdRef = useRef(projectId);
  const [savedProjectId, setSavedProjectId] = useState(projectId);
  useEffect(() => {
    if (projectId) {
      projectIdRef.current = projectId;
      setSavedProjectId(projectId);
    }
  }, [projectId]);
  const [isPublishOpen, setIsPublishOpen] = useState(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Set synchronously, so a second send can't slip in before `running`
  // re-renders.
  const busyRef = useRef(false);
  // The run that owns this chat. New chat takes the chat away from a run that
  // is still finishing, which then must not write into the new one.
  const runRef = useRef(null);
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
  const mountedRef = useRef(false);
  const refreshingRef = useRef(false);
  const refreshAgainRef = useRef(false);

  // Makes the conversation sendable again after a run that was cut short
  // (Stop, an error, a reload mid-run), keeping the work it did. A message
  // that got no reply at all is dropped from it; if that message carried the
  // "reopened" note, the next one carries it instead.
  const repairMessages = useCallback(() => {
    const { messages, dropped } = repairConversation(messagesRef.current);
    messagesRef.current = messages;
    if (dropped && String(dropped.content || '').startsWith(REOPENED_NOTE)) reopenedRef.current = true;
  }, []);

  // The parent's save callback is a new function on each of its renders, and
  // saving re-renders the parent. Read through a ref, so that saveChat (and
  // the Files refresh, and the effects that depend on it) keep their identity
  // instead of running again after every save.
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const saveChat = useCallback((nextFiles = filesRef.current) => {
    const toSave = forSaving(itemsRef.current);
    if (!onSaveRef.current || !toSave.some((item) => item.kind === 'user')) return;
    const savedId = onSaveRef.current(projectIdRef.current, {
      items: toSave,
      // Saved without images: they were seen when asked about, and would make
      // every save large.
      messages: withoutOldImages(messagesRef.current, { keepLast: false }),
      sandboxId: computerRef.current?.sandboxId || '',
      files: nextFiles,
      preview: previewRef.current || null,
    });
    projectIdRef.current = savedId;
    if (savedId) setSavedProjectId(savedId);
    if (savedId && Array.isArray(nextFiles)) {
      const entries = new Map();
      for (const f of nextFiles) {
        if (!f?.hash) continue;
        const bytes = blobBytes(f.hash);
        if (bytes) entries.set(f.hash, bytes);
      }
      if (entries.size) putBlobs(savedId, entries).catch(() => {});
    }
  }, []);
  const saveChatRef = useRef(saveChat);
  saveChatRef.current = saveChat;

  // Reads the outputs folder. Free: it never starts the computer or adds time.
  const refreshFiles = useCallback(async (options = null) => {
    const quiet = Boolean(options?.quiet);
    // One at a time: a refresh downloads the files that changed, and the
    // agent's steps ask for one faster than that can take.
    if (refreshingRef.current) {
      refreshAgainRef.current = true;
      return;
    }
    refreshingRef.current = true;
    const chat = computerRef.current;
    if (!quiet) setFilesLoading(true);
    try {
      const result = await listOutputFiles(chat);
      if (computerRef.current !== chat) return;
      // Unused for about 10 minutes, the computer is deleted by its lease running out.
      if (result.running === false) {
        // While the agent is working, its own next step finds out for
        // certain. Forgetting the computer here would make that step start a
        // new, empty one in the middle of the task.
        if (busyRef.current) return;
        setComputer((state) => (state === 'on' ? 'ended' : state));
        const hadSandbox = Boolean(chat?.sandboxId);
        if (hadSandbox) {
          chat.sandboxId = '';
          reopenedRef.current = true;
        }
        if (previewRef.current) {
          setPreview(null);
          previewRef.current = null;
          setRightTab('files');
        }
        // Keep locally persisted files so they remain accessible after reopen/expiry.
        setFilesError('');
        if (hadSandbox) saveChat();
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
      if (!quiet && computerRef.current === chat) setFilesError(err.message);
    } finally {
      refreshingRef.current = false;
      if (!quiet) setFilesLoading(false);
      if (refreshAgainRef.current) {
        refreshAgainRef.current = false;
        if (mountedRef.current && computerRef.current === chat) scheduleRefreshRef.current?.();
      }
    }
  }, [saveChat]);
  // After agent steps, once things settle.
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(refreshFiles, 700);
  }, [refreshFiles]);
  const scheduleRefreshRef = useRef(scheduleRefresh);
  scheduleRefreshRef.current = scheduleRefresh;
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

  // A link in a reply to one of the files in the panel downloads that file.
  const fileLinkAction = (href) => {
    const path = linkedFilePath(href);
    const file = path && files.find((f) => f.path === path);
    return file && isFileDownloadable(file, computer) ? () => downloadFile(file) : null;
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

  // Clean up the computer when leaving this workspace in the app (not on
  // browser refresh, so reloading keeps the running sandbox and its files).
  // An Agent run lives in this page: leaving or closing it stops the run.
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

  // Once, when a saved chat opens: verify its sandbox and refresh its files
  // list (after a page reload), and warm locally saved file blobs from
  // disk/IndexedDB.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    const hashes = (saved?.files || []).map((f) => f.hash).filter(Boolean);
    if (projectId && hashes.length) ensureBlobs(projectId, hashes).catch(() => {});
    if (saved?.sandboxId) refreshFiles();
  }, [projectId, saved?.files, saved?.sandboxId, refreshFiles]);

  // Poll whether an active computer is still alive so the status badge
  // updates to "Computer deleted" without requiring a page refresh.
  useEffect(() => {
    if (computer !== 'on' || running) return undefined;
    const check = () => {
      if (document.visibilityState === 'hidden' || busyRef.current || refreshingRef.current) return;
      refreshFiles({ quiet: true });
    };
    const id = setInterval(check, COMPUTER_STATUS_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [computer, running, refreshFiles]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [items]);

  const addItem = (item) => setItems((list) => [...list, item]);

  const attachFiles = async (picked) => {
    if (!picked.length) return;
    setAttachError('');
    const { attachments: next, error } = await addAgentAttachments(attachmentsRef.current, picked);
    if (!mountedRef.current) return;
    setAttachments(next);
    setAttachError(error);
  };

  const handleFileChange = (e) => {
    const picked = [...(e.target.files || [])];
    e.target.value = '';
    attachFiles(picked);
  };

  // A pasted file (a screenshot, a file copied in the file manager) is
  // attached like a picked one. Pasted text goes in the message as usual.
  const handlePaste = (e) => {
    const pasted = [...(e.clipboardData?.items || [])]
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (!pasted.length) return;
    e.preventDefault();
    attachFiles(pasted);
  };

  // One step of the running agent (runAgent's onEvent).
  const handleAgentEvent = useCallback((event) => {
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
    if (event.type === 'computer' && event.started) setComputer('on');
    // The computer was deleted under a running agent, which has been told and
    // carries on (a new one starts with its next tool call). Files already
    // fetched stay downloadable; the preview's address is dead.
    if (event.type === 'computer' && event.ended) {
      setComputer('ended');
      setPreview(null);
      previewRef.current = null;
      setRightTab('files');
    }
    if (event.type === 'preview') {
      const nextPreview = { url: event.url, port: event.port, path: event.path || '/' };
      setPreview(nextPreview);
      previewRef.current = nextPreview;
      setPreviewReloadKey((k) => k + 1);
      setRightTab('preview');
    }
    if (event.type === 'tool' && event.status === 'done') scheduleRefresh();
  }, [scheduleRefresh]);

  useEffect(() => {
    if (editingIndex !== null) {
      editTextareaRef.current?.focus();
    }
  }, [editingIndex]);

  // `attachedList`: files read for this message (agentAttachments.js).
  // `keptAttachment`: { name, block, images } of an edited message whose files
  // are still on the computer.
  const send = useCallback(async (raw, attachedList = [], keptAttachment = null) => {
    const text = String(raw || '').trim();
    const chat = computerRef.current;
    const attached = Array.isArray(attachedList) ? attachedList : [];
    const activeAttachment = keptAttachment?.name && keptAttachment?.block && chat?.sandboxId ? keptAttachment : null;
    if ((!text && !attached.length && !activeAttachment) || busyRef.current || Date.now() < cooldownUntilRef.current) return;
    busyRef.current = true;
    const run = {};
    runRef.current = run;
    const mine = () => runRef.current === run;
    startCooldown(AGENT_COOLDOWN_MS);
    setEditingIndex(null);
    setEditDraft('');
    setInput('');
    setAttachments([]);
    setAttachError('');
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = Date.now();
    let used = null;
    try {
      const status = await agentStatus({ cached: true });
      if (!mine()) return;
      if (!canRun(status)) {
        cooldownUntilRef.current = 0;
        setCooldownSeconds(0);
        waitingRef.current = { text, attached, keptAttachment: activeAttachment };
        setSetupNotice({
          ...setupNoticeFor(status),
          waiting: true,
        });
        return;
      }
      waitingRef.current = null;
      setSetupNotice(null);
      const uid = newUid();
      const attachmentName = attached.length ? attached.map((a) => a.name).join(', ') : (activeAttachment?.name || '');
      const displayText = attachmentName
        ? (text ? `${text}\n\n[Attached: ${attachmentName}]` : `[Attached: ${attachmentName}]`)
        : text;
      // What is checked: the typed text, then each text file's name and
      // content, and other files' names (their content can't be read here).
      const checkText = [
        text,
        ...attached.map((a) => (typeof a.text === 'string' ? `${a.name}\n${a.text}` : a.name)),
        ...(!attached.length && !text && activeAttachment ? [activeAttachment.name] : []),
      ].filter(Boolean).join('\n\n');
      // The images the model sees with this message (the rest only go to the
      // computer), each checked too.
      const images = (attached.length ? attached.map((a) => a.image).filter(Boolean) : activeAttachment?.images || [])
        .slice(0, MAX_MESSAGE_IMAGES);
      let moderationPass = '';
      if (checkText) {
        const needsSplit = attached.length > 0 || (!text && Boolean(activeAttachment));
        const check = await checkContent({
          text: checkText,
          ...(needsSplit ? { splitAt: text.length } : {}),
          signal: controller.signal,
        });
        if (!mine()) return;
        const imageCheck = check.allowed && images.length
          ? await checkContent({ images, signal: controller.signal })
          : check;
        if (!mine()) return;
        if (!imageCheck.allowed) {
          addItem({ kind: 'user', uid, text: displayText, promptText: text });
          addItem({ kind: 'error', text: imageCheck.message });
          return;
        }
        moderationPass = check.passToken || '';
      }
      let attachedBlock = activeAttachment?.block || '';
      if (attached.length) {
        addItem({ kind: 'user', uid, text: displayText, promptText: text });
        addItem({ kind: 'thinking' });
        const names = uploadNames(attached);
        const notes = [];
        for (let i = 0; i < attached.length; i += 1) {
          const a = attached[i];
          const uploaded = await uploadInputFile(chat, names[i], a.bytes || a.text, controller.signal);
          if (!mine()) return;
          if (uploaded.started) setComputer('on');
          notes.push(agentAttachedNote(uploaded.path, a.name, formatSize(a.size)));
        }
        attachedBlock = notes.join('\n\n');
        // Kept on the user's bubble, so the message edited and sent again
        // still points at its files while the computer lives.
        setItems((list) => list.map((item) => (item.kind === 'user' && item.uid === uid
          ? { ...item, attachedName: attachmentName, attachedBlock }
          : item)));
      } else {
        addItem({
          kind: 'user',
          uid,
          text: displayText,
          promptText: text,
          ...(activeAttachment ? { attachedName: activeAttachment.name, attachedBlock } : {}),
        });
        addItem({ kind: 'thinking' });
      }
      // An earlier run may have been cut short (also by a reload, which no
      // code here saw happen).
      repairMessages();
      const userBody = [text, attachedBlock].filter(Boolean).join('\n\n');
      const content = reopenedRef.current ? `${REOPENED_NOTE}\n\n${userBody}` : userBody;
      if (images.length) imagesByUidRef.current.set(uid, images);
      const conversation = withoutOldImages([...messagesRef.current, { role: 'user', content, uid, ...(images.length ? { images } : {}) }]);
      messagesRef.current = conversation;
      reopenedRef.current = false;

      try {
        const done = await runAgent({
          messages: conversation,
          computer: chat,
          moderationPass,
          onEvent: (event) => {
            if (!mine()) return;
            if (event.type === 'usage') used = event;
            else handleAgentEvent(event);
          },
          // Kept as it grows, so the saves made during the run (after each
          // step's Files refresh) and a Stop hold the work done so far.
          onProgress: (convo) => {
            if (mine()) messagesRef.current = [...convo];
          },
          signal: controller.signal,
        });
        if (mine()) messagesRef.current = done;
      } catch (err) {
        if (mine() && err.partial) messagesRef.current = err.partial;
        throw err;
      }
    } catch (err) {
      if (!mine()) return;
      if (err?.name === 'AbortError') {
        addItem({ kind: 'note', text: 'Stopped. Say “continue” to carry on from here.' });
      } else {
        if (err instanceof AgentError && err.ended) {
          chat.sandboxId = '';
          if (messagesRef.current.length) reopenedRef.current = true;
          setComputer('ended');
          setFiles([]);
          setPreview(null);
          previewRef.current = null;
          setRightTab('files');
        }
        addItem({ kind: 'error', text: err?.message || 'Something went wrong.' });
        if (err instanceof AgentError && err.signIn) setSetupNotice({ kind: 'pollinations', machines: err.machines, waiting: false });
        if (err instanceof AgentError && err.cooldown && err.retryAfterSeconds > 0) startCooldown(err.retryAfterSeconds * 1000);
      }
      repairMessages();
    } finally {
      if (mine()) {
        runRef.current = null;
        abortRef.current = null;
        busyRef.current = false;
        // Not saved once the workspace is gone: saving adopts the chat as the
        // open project, and the user has moved on to something else. What the
        // run did is in the saves made as it went.
        if (mountedRef.current) {
          setItems((list) => {
            const settled = settleSteps(list);
            if (!used) return settled;
            const { steps, promptTokens, cachedTokens, completionTokens } = used;
            return [...settled, { kind: 'usage', steps, promptTokens, cachedTokens, completionTokens, seconds: Math.round((Date.now() - startedAt) / 1000) }];
          });
          setRunning(false);
          setTimeout(() => saveChat(), 0);
          if (chat.sandboxId) scheduleRefresh();
        }
      }
    }
  }, [handleAgentEvent, repairMessages, saveChat, scheduleRefresh, startCooldown]);

  // The first message comes from the home page's composer.
  // Scheduled on a 0ms timer so React StrictMode's mount→cleanup→remount
  // cycle doesn't abort the first request before it can run.
  const sentInitial = useRef(false);
  useEffect(() => {
    if (sentInitial.current || (!initialPrompt && !initialAttachments?.length)) return undefined;
    const id = setTimeout(() => {
      if (sentInitial.current) return;
      sentInitial.current = true;
      send(initialPrompt, initialAttachments || []);
    }, 0);
    return () => clearTimeout(id);
  }, [initialPrompt, initialAttachments, send]);

  // Prompt to sign in immediately if the workspace opens without a pending prompt.
  useEffect(() => {
    if (initialPrompt || initialAttachments?.length) return undefined;
    let active = true;
    agentStatus().then((status) => {
      if (!active) return;
      if (!canRun(status)) {
        setSetupNotice({
          ...setupNoticeFor(status),
          waiting: false,
        });
      }
    });
    return () => { active = false; };
  }, [initialPrompt, initialAttachments]);

  // Signed in from the panel: a held message goes out.
  const onRetrySetup = useCallback(async () => {
    forgetAgentStatus();
    const status = await agentStatus();
    if (!canRun(status)) {
      setSetupNotice({
        ...setupNoticeFor(status),
        waiting: Boolean(waitingRef.current),
      });
      return;
    }
    setSetupNotice(null);
    const held = waitingRef.current;
    waitingRef.current = null;
    if (held && (held.text || held.attached?.length || held.keptAttachment)) send(held.text, held.attached || [], held.keptAttachment || null);
  }, [send]);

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
      ? { name: target.attachedName, block: target.attachedBlock, images: imagesByUidRef.current.get(target.uid) || [] }
      : null;
    if (!trimmed && !keptAttachment) return;

    const truncated = truncateAgentHistory(itemsRef.current, messagesRef.current, index);
    itemsRef.current = truncated.items;
    setItems(truncated.items);
    messagesRef.current = truncated.messages;
    if (truncated.cutMsgIndex === 0) reopenedRef.current = false;
    else if (!computerRef.current?.sandboxId && truncated.items.some((item) => item.kind === 'tool')) reopenedRef.current = true;
    setSetupNotice(null);
    send(trimmed, [], keptAttachment);
  };

  const stopCurrentRun = () => {
    abortRef.current?.abort();
  };

  const startNewChat = () => {
    if (busyRef.current) {
      // The run loses the chat here (its late results are ignored); what it
      // did so far stays in the chat being left.
      runRef.current = null;
      abortRef.current?.abort();
      abortRef.current = null;
      busyRef.current = false;
      setRunning(false);
      repairMessages();
      saveChat();
    }
    endComputer(computerRef.current);
    computerRef.current = createComputer();
    messagesRef.current = [];
    setItems([]);
    imagesByUidRef.current.clear();
    setAttachments([]);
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
    setSetupNotice(null);
    setIsPublishOpen(false);
    projectIdRef.current = null;
    setSavedProjectId(null);
    onNewChat?.();
  };

  const status = COMPUTER_STATUS[computer];
  const publishPlan = findAgentPublishPlan(files, (file) => isFileDownloadable(file, computer));
  const isPublished = Boolean(loadVercelProject(savedProjectId));
  const buildPublishBundle = () => buildAgentVercelBundle(publishPlan, async (file) => {
    const { blob } = await readFileBytes(file);
    return new Uint8Array(await blob.arrayBuffer());
  });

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
          {publishPlan && (
            <button
              type="button"
              onClick={() => setIsPublishOpen(true)}
              disabled={running}
              aria-label={isPublished ? 'Update the published Vercel deployment' : 'Publish to Vercel'}
              title={isPublished ? 'Update your published Vercel deployment with the latest changes' : 'Publish to Vercel (free .vercel.app address)'}
              className="brand-fill-text inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-transparent bg-brand px-2.5 py-1.5 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-brand-hover disabled:cursor-default disabled:opacity-50"
            >
              <Globe size={13} aria-hidden="true" />
              {isPublished ? 'Update' : 'Publish'}
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="chat-scrollbar min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5">
          {!items.length && !setupNotice && (
            <p className="py-10 text-center text-sm text-slate-600 dark:text-slate-400">
              Ask for anything. The Agent can run code, install packages and work with files on its own Linux computer.
            </p>
          )}
          {chatTurns(items).map((turn, turnIndex, turns) => {
            if (turn.kind === 'user') {
              const { item, index: i } = turn;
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
            return (
              <div key={turn.index} data-agent-turn="" className="flex items-start gap-3">
                <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-200/80 text-slate-700 dark:bg-white/10 dark:text-slate-300" aria-hidden="true">
                  <Bot size={15} />
                </span>
                <div className="flex min-w-0 flex-1 flex-col gap-2 pt-0.5">
                  {turn.parts.map((part, partIndex) => {
                    const { item } = part;
                    // The steps the Agent is on right now: nothing but its
                    // thinking has come after them yet.
                    const live = running && turnIndex === turns.length - 1
                      && turn.parts.slice(partIndex + 1).every((after) => after.kind === 'thinking');
                    if (part.kind === 'steps') return <StepGroup key={part.steps[0].id || part.index} steps={part.steps} live={live} />;
                    // A live step line already shows the Agent is working.
                    if (part.kind === 'thinking' && turn.parts[partIndex - 1]?.kind === 'steps') return null;
                    if (part.kind === 'assistant') {
                      return (
                        <div key={part.index} data-agent-answer="" className="max-w-none text-[15px] leading-relaxed text-slate-950">
                          <Markdown text={item.text} linkAction={fileLinkAction} />
                        </div>
                      );
                    }
                    if (part.kind === 'thinking') {
                      return (
                        <div key={part.index} className="inline-flex items-center gap-2 py-1 text-sm text-slate-600 dark:text-slate-400">
                          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                          Thinking…
                        </div>
                      );
                    }
                    if (part.kind === 'note') return <p key={part.index} className="text-xs text-slate-600 dark:text-slate-400">{item.text}</p>;
                    if (part.kind === 'usage') {
                      return <p key={part.index} title="What this message used: model calls, time, and tokens billed to your Pollen." className="text-[11px] text-slate-500 dark:text-slate-400">{usageLine(item)}</p>;
                    }
                    return (
                      <div key={part.index} role="alert" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-300/30 dark:bg-amber-500/15">
                        <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1"><ErrorText text={item.text} /></span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          {setupNotice?.kind === 'pollinations' && (
            <PollinationsSignIn
              key={setupNotice.machines ? 'machines' : 'sign-in'}
              machines={setupNotice.machines}
              waiting={setupNotice.waiting}
              onSignedIn={onRetrySetup}
            />
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* The composer: one white pill floating over the chat, with New chat
          (+) on the left, attach and send on the right. */}
      <form
        className="px-4 pb-3 pt-2"
        onSubmit={(e) => { e.preventDefault(); send(input, attachments); }}
      >
        {(attachments.length > 0 || attachError || (!running && cooldownSeconds > 0)) && (
          <div className="mx-auto mb-2 flex w-full max-w-3xl flex-wrap items-center gap-2 px-2">
            {attachments.map((attachment, index) => (
              <span
                key={`${attachment.name}-${index}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300/80 bg-surface px-2.5 py-1 text-xs font-medium text-slate-800 shadow-xs dark:border-white/15 dark:bg-white/10"
              >
                {attachment.image
                  ? <img src={attachment.image} alt="" className="h-5 w-5 shrink-0 rounded object-cover" />
                  : <FileText size={13} className="shrink-0 text-slate-500 dark:text-slate-400" aria-hidden="true" />}
                <span className="max-w-56 truncate">{attachment.name}</span>
                <span className="text-slate-500 dark:text-slate-400">({formatSize(attachment.size)})</span>
                <button
                  type="button"
                  onClick={() => setAttachments((list) => list.filter((_, i) => i !== index))}
                  aria-label={`Remove ${attachment.name}`}
                  className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-slate-500 hover:bg-slate-200 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/15"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </span>
            ))}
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
          multiple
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
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!running && cooldownSeconds === 0) send(input, attachments);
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
            disabled={running || attachments.length >= MAX_AGENT_ATTACHMENTS}
            aria-label="Attach files"
            title={`Attach files: documents, PDFs, images, data or code (up to ${MAX_AGENT_ATTACHMENTS})`}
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
              disabled={(!input.trim() && !attachments.length) || cooldownSeconds > 0}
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
            . Private computer, deleted with this chat. AI can make mistakes.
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
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-50'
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
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-50'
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
      {isPublishOpen && publishPlan && (
        <Suspense fallback={null}>
          <VercelPublishDialog
            projectId={savedProjectId}
            projectName={projectName || 'Agent project'}
            publishPlan={publishPlan}
            buildBundle={buildPublishBundle}
            onClose={() => setIsPublishOpen(false)}
          />
        </Suspense>
      )}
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
