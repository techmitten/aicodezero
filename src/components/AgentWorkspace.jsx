import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp, Bot, ChevronRight, Cpu, Download, ExternalLink, File, FilePen, FileText, FolderOpen, Loader2, LockKeyhole, LogIn, Paperclip, Plus,
  RefreshCw, Square, Terminal, TriangleAlert, X,
} from 'lucide-react';
import Markdown from './Markdown';
import { ConfirmedLink } from './ExternalLinkConfirm';
import { useExternalConfirm } from '../hooks/useExternalConfirm';
import { AgentError, agentStatus, createComputer, downloadOutputFile, endComputer, listOutputFiles, runAgent } from '../lib/agent';
import { pollinationsCheckLogin, pollinationsStartLogin } from '../lib/pollinations';
import { POLLINATIONS_EARNINGS } from '../lib/pollinationsApp';
import { checkContent } from '../lib/moderation';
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

const SIGN_IN_POLL_MS = 3000;

// The Pollinations sign-in, shown when the Agent can't run on the saved one:
// none, expired, or without the Machines permission (`machines`). The same
// sign-in as Settings → Extensions → Pollinations, so it replaces that one.
function PollinationsSignIn({ machines, waiting, onSignedIn }) {
  const { ask, dialog } = useExternalConfirm();
  // idle | starting | waiting | checking
  const [step, setStep] = useState('idle');
  const [code, setCode] = useState(null);
  const [error, setError] = useState('');
  const [needsMachines, setNeedsMachines] = useState(machines);
  const timer = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const poll = async () => {
    const result = await pollinationsCheckLogin();
    if (!mounted.current) return;
    if (result.pending) {
      timer.current = setTimeout(poll, SIGN_IN_POLL_MS);
      return;
    }
    setCode(null);
    if (!result.signedIn) {
      setError(result.error || 'The sign-in didn’t finish. Try again.');
      setStep('idle');
      return;
    }
    setStep('checking');
    const status = await agentStatus();
    if (!mounted.current) return;
    if (status.signedIn && status.machines !== false) {
      onSignedIn();
      return;
    }
    setNeedsMachines(Boolean(status.signedIn));
    setError(status.signedIn
      ? 'Machines wasn’t ticked, so the Agent can’t use a computer. Sign in again and tick “Machines”.'
      : status.error || 'The sign-in didn’t finish. Try again.');
    setStep('idle');
  };

  const start = async () => {
    setError('');
    setStep('starting');
    const result = await pollinationsStartLogin();
    if (!mounted.current) return;
    if (result.error) {
      setError(result.error);
      setStep('idle');
      return;
    }
    setCode(result);
    setStep('waiting');
    try { window.open(result.verificationUrl, '_blank', 'noopener,noreferrer'); } catch { /* blocked */ }
    timer.current = setTimeout(poll, SIGN_IN_POLL_MS);
  };

  const cancel = () => {
    clearTimeout(timer.current);
    setCode(null);
    setStep('idle');
  };

  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-white/70 px-3 py-3 text-sm text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-200">
      {dialog}
      <div className="flex items-start gap-2">
        <LogIn size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p>
            {needsMachines
              ? 'Your Pollinations sign-in doesn’t allow Linux computers. Sign in again and tick “Machines” on the Pollinations page.'
              : 'The Agent runs on your own Pollinations account. Sign in, and tick “Machines” on the Pollinations page so it can use a Linux computer.'}
            {waiting && ' Your message is sent once you’re signed in.'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Its replies and computer time are paid from your Pollen, within the budget you set there.
            {POLLINATIONS_EARNINGS && ' Using Pollinations through AI Code Zero costs 25% more than using it directly; the extra supports AI Code Zero.'}
          </p>
        </div>
      </div>
      {step === 'waiting' && code ? (
        <div className="space-y-1.5 pl-6 text-xs">
          <p>
            Approve AI Code Zero on the Pollinations page that opened. If no page opened,{' '}
            <ConfirmedLink href={code.verificationUrl} site="Pollinations" why="To approve AI Code Zero on your Pollinations account." className="inline-flex items-center gap-1 font-semibold underline">
              open it here<ExternalLink size={11} aria-hidden="true" />
            </ConfirmedLink>.
          </p>
          <p>If Pollinations asks for a code, enter: <span className="select-all font-mono text-sm font-bold tracking-wider">{code.userCode}</span></p>
          <p role="status" className="text-slate-500 dark:text-slate-400">Waiting for you to approve…</p>
          <button type="button" onClick={cancel} className="cursor-pointer font-semibold underline">Cancel</button>
        </div>
      ) : (
        <div className="pl-6">
          <button
            type="button"
            onClick={() => ask({ site: 'Pollinations', url: 'https://enter.pollinations.ai', why: 'To sign in to your Pollinations account and approve AI Code Zero. Pollinations hosts the sign-in, so AI Code Zero never sees your password.' }, start)}
            disabled={step !== 'idle'}
            className="cursor-pointer rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 disabled:cursor-default disabled:opacity-60 dark:bg-white dark:text-slate-900"
          >
            {step === 'starting' ? 'Starting…' : step === 'checking' ? 'Checking…' : 'Sign in with Pollinations'}
          </button>
        </div>
      )}
      {error && <p role="alert" className="pl-6 text-xs text-red-600 dark:text-red-400">{error}</p>}
    </div>
  );
}

const TOOL_LABEL = {
  run_command: { Icon: Terminal, verb: 'Ran', running: 'Running' },
  read_file: { Icon: FileText, verb: 'Read', running: 'Reading' },
  write_file: { Icon: FilePen, verb: 'Wrote', running: 'Writing' },
};

const formatSize = (bytes) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);
// The server's download limit (MAX_DOWNLOAD_BYTES in agentApi.js).
const MAX_DOWNLOAD_BYTES = 70_000;

// The computer's outputs folder: every file the agent saved for the user.
function FilesPanel({ files, computer, loading, error, downloading, onRefresh, onDownload, onClose, className = '' }) {
  return (
    <aside className={`flex-col border-slate-200 bg-slate-50/95 dark:border-white/10 dark:bg-slate-950/95 lg:bg-transparent lg:dark:bg-transparent ${className}`} aria-label="Files">
      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
        <FolderOpen size={15} className="text-slate-500 dark:text-slate-400" aria-hidden="true" />
        <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">Files</h2>
        <button
          type="button"
          onClick={onRefresh}
          disabled={computer !== 'on' || loading}
          aria-label="Refresh files"
          title="Refresh"
          className="ml-auto inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200/70 disabled:cursor-default disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10"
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
        {error && <p role="alert" className="m-2 rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:bg-amber-500/15 dark:text-amber-100">{error}</p>}
        {!files.length ? (
          <p className="px-2 py-6 text-center text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            {computer === 'ended'
              ? 'The computer was deleted, and its files with it.'
              : 'Files the Agent makes for you appear here. Download them before the chat ends: the computer and its files are deleted then.'}
          </p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {files.map((file) => {
              const tooBig = file.size > MAX_DOWNLOAD_BYTES;
              return (
                <li key={file.path}>
                  <button
                    type="button"
                    onClick={() => onDownload(file)}
                    disabled={tooBig || downloading === file.path || computer !== 'on'}
                    title={tooBig ? `Too large to download (limit ${formatSize(MAX_DOWNLOAD_BYTES)}). Ask the Agent to compress or split it.` : `Download ${file.path}`}
                    className="group flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-200/60 disabled:cursor-default dark:hover:bg-white/10"
                  >
                    <File size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-[13px] text-slate-700 dark:text-slate-200">{file.path}</span>
                    <span className={`shrink-0 text-[11px] ${tooBig ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>{formatSize(file.size)}</span>
                    {downloading === file.path
                      ? <Loader2 size={13} className="shrink-0 animate-spin text-slate-400" aria-hidden="true" />
                      : <Download size={13} className={`shrink-0 ${tooBig ? 'text-slate-300 dark:text-slate-600' : 'text-slate-400 group-hover:text-slate-700 dark:group-hover:text-slate-100'}`} aria-hidden="true" />}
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

const toolSubject = (name, args) => (name === 'run_command' ? String(args.command || '') : String(args.path || ''));

const COMPUTER_STATUS = {
  off: { label: 'Computer starts when needed', tone: 'text-slate-500 dark:text-slate-400' },
  on: { label: 'Computer running', tone: 'text-emerald-600 dark:text-emerald-400' },
  ended: { label: 'Computer deleted', tone: 'text-slate-500 dark:text-slate-400' },
};

function ToolStep({ step }) {
  const [open, setOpen] = useState(false);
  const { Icon, verb, running } = TOOL_LABEL[step.name] || { Icon: Cpu, verb: 'Used', running: 'Using' };
  const r = step.result || {};
  const failed = Boolean(r.error) || (step.name === 'run_command' && r.exitCode != null && r.exitCode !== 0);
  const detail = step.name === 'run_command'
    ? [r.stdout, r.stderr && `stderr:\n${r.stderr}`].filter(Boolean).join('\n') || (r.error ? '' : '(no output)')
    : step.name === 'read_file' ? r.content
      : step.name === 'write_file' ? String(step.args.content || '')
        : '';
  return (
    <div className="rounded-xl border border-slate-200 bg-white/70 text-[13px] dark:border-white/10 dark:bg-white/5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        disabled={step.status === 'running' || !(detail || r.error)}
        className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left disabled:cursor-default"
        aria-expanded={open}
      >
        {step.status === 'running'
          ? <Loader2 size={14} className="shrink-0 animate-spin text-slate-400" aria-hidden="true" />
          : <Icon size={14} className={`shrink-0 ${failed ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`} aria-hidden="true" />}
        <span className="shrink-0 font-semibold text-slate-700 dark:text-slate-200">{step.status === 'running' ? running : verb}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-slate-600 dark:text-slate-300">{toolSubject(step.name, step.args)}</code>
        {step.name === 'run_command' && r.exitCode != null && (
          <span className={`shrink-0 font-mono text-[11px] ${failed ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'}`}>exit {r.exitCode}</span>
        )}
        {(detail || r.error) && step.status !== 'running' && (
          <ChevronRight size={14} className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        )}
      </button>
      {open && (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words border-t border-slate-200 px-3 py-2 font-mono text-[12px] text-slate-700 dark:border-white/10 dark:text-slate-300">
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
  // This chat's computer ({ sandboxId }); a new object for each new chat.
  const computerRef = useRef(null);
  computerRef.current ??= createComputer();
  const [items, setItems] = useState(() => (saved?.items?.length
    ? [...saved.items, { kind: 'note', text: 'Reopened. The earlier computer and its files were deleted when this chat ended; a new computer starts when needed.' }]
    : []));
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [computer, setComputer] = useState('off');
  // The Pollinations sign-in panel: null, or { machines, waiting (a message
  // is held for it) } while it's shown.
  const [signIn, setSignIn] = useState(null);
  const messagesRef = useRef(Array.isArray(saved?.messages) ? saved.messages : []);
  const reopenedRef = useRef(Boolean(saved?.messages?.length));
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
  const [files, setFiles] = useState([]);
  const [filesOpen, setFilesOpen] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState('');
  const [downloading, setDownloading] = useState('');
  const refreshTimerRef = useRef(null);

  // Reads the outputs folder. Free: it never starts the computer or adds time.
  const refreshFiles = useCallback(async () => {
    const chat = computerRef.current;
    setFilesLoading(true);
    try {
      const result = await listOutputFiles(chat);
      if (computerRef.current !== chat) return;
      // Unused for 10 minutes, the computer is deleted by its lease running out.
      if (result.running === false) setComputer((state) => (state === 'on' ? 'ended' : state));
      setFiles(result.files || []);
      setFilesError(result.more ? 'Only the first 300 files are shown.' : '');
    } catch (err) {
      if (computerRef.current === chat) setFilesError(err.message);
    } finally {
      setFilesLoading(false);
    }
  }, []);
  // After agent steps, once things settle.
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(refreshFiles, 700);
  }, [refreshFiles]);
  useEffect(() => () => clearTimeout(refreshTimerRef.current), []);

  const downloadFile = async (file) => {
    setDownloading(file.path);
    setFilesError('');
    try {
      const { name, blob } = await downloadOutputFile(computerRef.current, file.path);
      await saveFile(blob, name);
    } catch (err) {
      if (err instanceof AgentError && err.ended) {
        setComputer('ended');
        setFiles([]);
      }
      setFilesError(err.message);
    } finally {
      setDownloading('');
    }
  };

  // The computer goes with the chat: delete it when this workspace closes
  // or the tab does.
  useEffect(() => {
    const onHide = () => endComputer(computerRef.current);
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      abortRef.current?.abort();
      endComputer(computerRef.current);
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [items]);

  const addItem = (item) => setItems((list) => [...list, item]);

  const send = useCallback(async (raw) => {
    const text = String(raw || '').trim();
    if (!text || busyRef.current) return;
    busyRef.current = true;
    setInput('');
    setRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const status = await agentStatus();
      if (!status.signedIn || status.machines === false) {
        // Sent again once the sign-in panel reports success.
        waitingRef.current = text;
        setSignIn({ machines: Boolean(status.signedIn), waiting: true });
        return;
      }
      waitingRef.current = '';
      setSignIn(null);
      addItem({ kind: 'user', text });
      const check = await checkContent({ text, signal: controller.signal });
      if (!check.allowed) {
        addItem({ kind: 'error', text: check.message });
        return;
      }
      const content = reopenedRef.current ? `${REOPENED_NOTE}\n\n${text}` : text;
      reopenedRef.current = false;
      const conversation = [...messagesRef.current, { role: 'user', content }];
      messagesRef.current = conversation;
      addItem({ kind: 'thinking' });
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
      setTimeout(() => {
        const toSave = forSaving(itemsRef.current);
        if (!onSave || !toSave.some((item) => item.kind === 'user')) return;
        projectIdRef.current = onSave(projectIdRef.current, { items: toSave, messages: messagesRef.current });
      }, 0);
    }
  }, [scheduleRefresh, onSave]);

  // The first message comes from the home page's composer.
  const sentInitial = useRef(false);
  useEffect(() => {
    if (sentInitial.current || !initialPrompt) return;
    sentInitial.current = true;
    send(initialPrompt);
  }, [initialPrompt, send]);

  // Signed in from the panel: a held message goes out.
  const onSignedIn = () => {
    setSignIn(null);
    const held = waitingRef.current;
    waitingRef.current = '';
    if (held) send(held);
  };

  const startNewChat = () => {
    abortRef.current?.abort();
    endComputer(computerRef.current);
    computerRef.current = createComputer();
    messagesRef.current = [];
    setItems([]);
    setComputer('off');
    clearTimeout(refreshTimerRef.current);
    setFiles([]);
    setFilesError('');
    waitingRef.current = '';
    setSignIn(null);
    onNewChat?.();
  };

  const status = COMPUTER_STATUS[computer];

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-2.5 dark:border-white/10">
        <Bot size={18} className="text-slate-600 dark:text-slate-300" aria-hidden="true" />
        <h1 className="text-sm font-bold text-slate-800 dark:text-slate-100">Agent</h1>
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${status.tone}`}>
          <Cpu size={13} aria-hidden="true" />
          {status.label}
        </span>
        <button
          type="button"
          onClick={() => setFilesOpen(true)}
          aria-label={`Files (${files.length})`}
          className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:hidden dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
        >
          <FolderOpen size={13} aria-hidden="true" />
          Files{files.length ? ` (${files.length})` : ''}
        </button>
        <button
          type="button"
          onClick={startNewChat}
          disabled={!items.length && !running}
          className="inline-flex lg:ml-auto cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-default disabled:opacity-50 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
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
            <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              Ask for anything. The Agent can run code, install packages and work with files on its own Linux computer.
            </p>
          )}
          {items.map((item, i) => {
            if (item.kind === 'user') {
              return (
                <div key={i} className="ml-auto max-w-[85%] whitespace-pre-wrap rounded-2xl bg-slate-900 px-4 py-2.5 text-sm text-white dark:bg-white dark:text-slate-900">
                  {item.text}
                </div>
              );
            }
            if (item.kind === 'assistant') {
              return <div key={i} className="max-w-none text-sm text-slate-800 dark:text-slate-100"><Markdown text={item.text} /></div>;
            }
            if (item.kind === 'tool') return <ToolStep key={item.id || i} step={item} />;
            if (item.kind === 'thinking') {
              return (
                <div key={i} className="inline-flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  Thinking…
                </div>
              );
            }
            if (item.kind === 'note') return <p key={i} className="text-xs text-slate-500 dark:text-slate-400">{item.text}</p>;
            return (
              <div key={i} role="alert" className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-300/30 dark:bg-amber-500/15 dark:text-amber-100">
                <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1">{item.text}</span>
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
        onSubmit={(e) => { e.preventDefault(); send(input); }}
      >
        <div className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-[2rem] bg-white p-2 shadow-[0_10px_40px_-8px_rgba(30,41,90,0.18),0_2px_8px_rgba(30,41,90,0.06)] ring-1 ring-slate-900/[0.04] dark:bg-slate-900 dark:ring-white/10">
          <button
            type="button"
            onClick={startNewChat}
            disabled={!items.length && !running}
            aria-label="New chat"
            title="New chat"
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-slate-100 text-slate-800 transition-colors hover:bg-slate-200 disabled:cursor-default dark:bg-white/10 dark:text-slate-100 dark:hover:bg-white/15"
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
                send(input);
              }
            }}
            rows={1}
            placeholder={running ? 'The Agent is working…' : 'Message the Agent...'}
            aria-label="Message the Agent"
            className="max-h-48 min-h-11 flex-1 resize-none bg-transparent px-3 py-[0.7rem] text-[15px] leading-6 text-slate-900 outline-none placeholder:text-slate-500 dark:text-slate-100 dark:placeholder:text-slate-400"
          />
          <button
            type="button"
            aria-label="Attach a file"
            title="Attach a file"
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-slate-800 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
          >
            <Paperclip size={20} strokeWidth={2} aria-hidden="true" />
          </button>
          {running ? (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              aria-label="Stop"
              title="Stop"
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0f1b33] text-white transition-colors hover:bg-[#1c2b4a] dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200"
            >
              <Square size={14} fill="currentColor" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              aria-label="Send"
              title="Send"
              className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#0f1b33] text-white transition-colors hover:bg-[#1c2b4a] disabled:cursor-default dark:bg-white dark:text-slate-900 dark:hover:bg-slate-200"
            >
              <ArrowUp size={20} strokeWidth={2.5} aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="mx-auto mt-2.5 flex max-w-3xl items-center justify-center gap-1.5 text-center text-xs text-slate-500 dark:text-slate-400">
          <LockKeyhole size={12} className="shrink-0" aria-hidden="true" />
          Runs on your Pollen. The computer is private to you and deleted when this chat ends. Download anything you want to keep.
        </p>
      </form>
      </div>

      <FilesPanel
        files={files}
        computer={computer}
        loading={filesLoading}
        error={filesError}
        downloading={downloading}
        onRefresh={refreshFiles}
        onDownload={downloadFile}
        onClose={() => setFilesOpen(false)}
        className={`${filesOpen ? 'flex' : 'hidden'} absolute inset-0 z-20 lg:static lg:z-auto lg:flex lg:w-72 lg:shrink-0 lg:border-l`}
      />
      </div>
    </div>
  );
}
