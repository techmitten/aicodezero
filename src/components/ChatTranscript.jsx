import { Brain, Check, Copy, Loader2, RotateCcw } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import Markdown from './Markdown';
import ImageLightbox from './ImageLightbox';
import ThinkingElapsed from './ThinkingElapsed';
import ProfileAvatar from './ProfileAvatar';
import ClarifyingQuestionsCard from './ClarifyingQuestionsCard';
import { displayBuildPrompt, displayBuildReply } from '../lib/buildMessages';
import { STUDIO_MODES } from '../lib/constants';
import { loadReviewPhotoUrls } from '../lib/reviewPhotos';
import { loadProfile } from '../lib/profile';
import { imageApprovalText } from '../lib/galleryImages';
import useGalleryThumbnails from '../hooks/useGalleryThumbnails';

// Prompt/reply bubbles as a two-sided conversation: the person's turn on the
// right behind a neutral avatar, the app's reply on the left behind the
// AI Code Zero mark. `chatBottomRef` anchors the auto-scroll-to-bottom effect in
// App.
//
// This replaced an earlier "star path" treatment (a hairline meridian with one
// node + mono vN tick per version). The version each reply produced is still
// worth knowing, so it moved to the avatar's tooltip rather than disappearing
// -- the status header above the log carries the live "vN of N" readout.

const BUBBLE_MAX = 'max-w-[calc(100%-3.25rem)]';

// The avatar picked in onboarding. Read on mount: the workspace (and this
// transcript) unmounts while onboarding is replayed, so a new choice shows.
function UserAvatar() {
  const [{ name, avatar }] = useState(loadProfile);
  return (
    <span className={`chat-avatar chat-avatar-user ${avatar ? 'has-profile' : ''}`} title={name || undefined} aria-hidden="true">
      <ProfileAvatar avatar={avatar} />
    </span>
  );
}

function BotAvatar({ title }) {
  return (
    <span className="chat-avatar chat-avatar-bot" title={title} aria-hidden="true">
      <img src="/android-chrome-192x192.png" alt="" />
    </span>
  );
}

// Colours for the copy key on each bubble: the user's bubble is solid indigo
// (dark slate in dark mode), so its key is a light tint rather than the slate
// used on the pale reply bubble.
const COPY_TONES = {
  // Dark theme turns the person's bubble white (chat-transcript.css), so the
  // icon flips to black there.
  user: 'text-white/70 hover:text-white hover:bg-white/15 dark:text-black/60 dark:hover:text-black dark:hover:bg-black/10',
  bot: 'text-slate-500 hover:text-slate-900 hover:bg-slate-900/5 dark:text-white/55 dark:hover:text-white dark:hover:bg-white/10',
};

// Copies the message as written (a reply keeps its Markdown). The tick shows
// for a moment so the click has visible feedback; if the clipboard is blocked
// the tooltip says so, and the bubble text stays selectable as a fallback.
// It sits in the bubble's bottom-right corner; the negative margins pull it
// into the padding so it doesn't add a full line under short messages.
// `children` are other actions shown to its left, in the same tone.
function CopyMessageButton({ text, tone, children }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!state) return undefined;
    const timer = setTimeout(() => setState(null), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  if (!text && !children) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  const label = state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy. Select the text and copy it yourself.' : 'Copy message';
  return (
    <div className="flex justify-end gap-0.5 -mr-2.5 -mb-2 mt-1">
      {children}
      {text && <button
        type="button"
        onClick={copy}
        className={`chat-copy-btn inline-flex items-center justify-center p-1 rounded-md transition-colors cursor-pointer ${COPY_TONES[tone]}`}
        aria-label={label}
        title={label}
      >
        {state === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>}
    </div>
  );
}

function PromptRow({ children, className = '', onRewind, copyText }) {
  return (
    <div className="flex items-start justify-end gap-2.5">
      <div
        className={`${BUBBLE_MAX} chat-bubble chat-bubble-user rounded-2xl px-4 py-3 text-(length:--chat-prompt-text) font-medium ${className}`}
      >
        {children}
        <CopyMessageButton text={copyText} tone="user">
          {onRewind && (
            <button
              type="button"
              onClick={onRewind}
              className={`chat-rewind-btn inline-flex items-center justify-center p-1 rounded-md transition-colors cursor-pointer ${COPY_TONES.user}`}
              aria-label="Rewind project to this message"
              title="Rewind project to this message"
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          )}
        </CopyMessageButton>
      </div>
      <UserAvatar />
    </div>
  );
}

function ReplyRow({ title, className = '', copyText, children }) {
  return (
    <div className="flex items-start justify-start gap-2.5">
      <BotAvatar title={title} />
      <div
        className={`${BUBBLE_MAX} chat-bubble chat-bubble-bot rounded-2xl px-4 py-3 text-(length:--chat-text) leading-relaxed ${className}`}
      >
        {children}
        <CopyMessageButton text={copyText} tone="bot" />
      </div>
    </div>
  );
}

// The pictures an image confirmation matched, so the user sees what they are
// approving, not just names. Images since removed from My images are left out.
function ImageConfirmThumbs({ matches, images, urls }) {
  const shown = [...new Set(matches.map((match) => match.image).filter(Boolean))]
    .map((name) => images.find((image) => image.name === name))
    .filter(Boolean);
  if (!shown.length) return null;
  return (
    <ul className="pl-13 flex flex-wrap gap-2" aria-label="Matched images">
      {shown.map((image) => (
        <li key={image.hash} className="w-28 overflow-hidden rounded-lg border border-slate-200 dark:border-white/10 bg-white/70 dark:bg-white/5">
          <div className="flex aspect-[4/3] items-center justify-center bg-slate-100 dark:bg-white/5">
            {urls[image.hash]
              ? <img src={urls[image.hash]} alt={image.note || image.name} className="h-full w-full object-cover" />
              : <span className="px-2 text-center text-[10px] text-slate-500">Loading…</span>}
          </div>
          <p className="truncate px-2 py-1 text-[11px] font-medium text-slate-700 dark:text-white/80" title={image.name}>{image.name}</p>
        </li>
      ))}
    </ul>
  );
}

// Shown under the AI's image confirmation (llm.js matchGalleryImages) while it
// is the latest message: approving sends "Yes, use …" as the next request,
// which starts the build. Typing another image's name instead corrects it.
function ImageConfirmOffer({ matches, onApprove }) {
  const several = new Set(matches.map((match) => match.image)).size > 1;
  return (
    <div className="pl-13 animate-fade-in">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onApprove(imageApprovalText(matches))}
          className="brand-fill-text inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-1.5 bg-brand text-white text-(length:--chat-label-text) font-semibold hover:bg-brand-hover transition-colors"
        >
          <Check size={14} aria-hidden="true" />
          {several ? 'Yes, use them' : 'Yes, use it'}
        </button>
        <span className="text-(length:--chat-label-text) text-slate-500 dark:text-white/50">or type which image to use instead</span>
      </div>
    </div>
  );
}

// The screenshot each problem in a review report cites, as proof of the
// claim. Code review was removed, but reports saved by older versions still
// show their evidence. Photos missing from storage (a project restored from a backup) are
// left out.
function ReviewEvidence({ problems, projectId }) {
  const [urls, setUrls] = useState({});
  const [open, setOpen] = useState(null);
  const hashes = [...new Set(problems.map((item) => item.photo).filter(Boolean))];
  const key = hashes.join(',');
  useEffect(() => {
    let cancelled = false;
    let loaded = {};
    loadReviewPhotoUrls(projectId, key ? key.split(',') : [])
      .then((result) => {
        loaded = result;
        if (cancelled) Object.values(result).forEach((url) => URL.revokeObjectURL(url));
        else setUrls(result);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      Object.values(loaded).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [projectId, key]);
  const shown = problems.map((item, i) => ({ ...item, number: i + 1 })).filter((item) => urls[item.photo]);
  if (!shown.length) return null;
  return (
    <div className="pl-13 animate-fade-in">
      <p className="text-(length:--chat-label-text) font-semibold text-slate-600 dark:text-white/70 mb-1.5">Screenshot evidence</p>
      <div className="grid grid-cols-2 gap-2">
        {shown.map((item) => (
          <button
            key={item.number}
            type="button"
            onClick={() => setOpen(item)}
            title={item.seenIn ? `Open full size: ${item.seenIn}` : 'Open full size'}
            className="text-left rounded-lg border border-slate-200 dark:border-white/10 bg-white/70 dark:bg-white/5 p-1.5 cursor-zoom-in hover:border-brand transition-colors"
          >
            <img
              src={urls[item.photo]}
              alt={`Screenshot showing problem ${item.number}: ${item.title}`}
              className="w-full h-24 object-cover object-top rounded"
            />
            <span className="block mt-1 text-(length:--chat-label-text) leading-snug text-slate-700 dark:text-white/80 line-clamp-2">
              {item.number}. {item.title}
            </span>
          </button>
        ))}
      </div>
      {open && (
        <ImageLightbox
          src={urls[open.photo]}
          alt={`Screenshot showing problem ${open.number}: ${open.title}`}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

export default function ChatTranscript({
  versions,
  currentVersionIndex,
  startIndex = 0,
  pendingPrompt,
  pendingAttachment = null,
  streamingReply,
  isGenerating,
  generationStatus = null,
  thinkingSince = null,
  chatMode,
  studioMode = 'app',
  chatBottomRef,
  onRewind,
  onApproveImages,
  onAnswerClarifyingQuestions,
  // The project's My images ({ images, bytesVersion }), for the thumbnails
  // under image confirmations.
  gallery = null,
  projectId = null,
}) {
  const [isAttachmentOpen, setIsAttachmentOpen] = useState(false);
  // Thumbnails only for the images some confirmation matched.
  const galleryList = gallery?.images;
  const confirmedImages = useMemo(() => {
    const names = new Set(versions.flatMap((v) => v.imageConfirm?.matches?.map((match) => match.image) || []));
    return names.size ? (galleryList || []).filter((image) => names.has(image.name)) : [];
  }, [versions, galleryList]);
  const thumbnailUrls = useGalleryThumbnails(confirmedImages, gallery?.bytesVersion);

  // Opening a saved project mounts a long transcript whose height keeps
  // changing for a moment (markdown, fonts, fade-ins), so a single scroll to
  // the bottom lands short and the pane reads from the top. Pin to the bottom
  // while the log settles, and stop as soon as the user takes over.
  useLayoutEffect(() => {
    const bottom = chatBottomRef?.current;
    const scroller = bottom?.closest('.build-panel-scroll');
    if (!scroller) return undefined;
    const pin = () => { scroller.scrollTop = scroller.scrollHeight; };
    pin();
    const observer = new ResizeObserver(pin);
    observer.observe(bottom.parentElement);
    const stop = () => observer.disconnect();
    const timer = setTimeout(stop, 1500);
    const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
    events.forEach((name) => scroller.addEventListener(name, stop, { once: true, passive: true }));
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      events.forEach((name) => scroller.removeEventListener(name, stop));
    };
    // Mount only: later messages are handled by the scroll effect in App.jsx.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="chat-log select-text space-y-4 pb-1" role="log" aria-label="Build conversation">
      {startIndex > 0 && (
        <div
          className="flex items-center gap-3 pt-1"
          role="separator"
          aria-label="New chat started"
          title="Earlier messages remain in version history — restore a version to bring them back."
        >
          <div className="h-px flex-1 bg-slate-300/80 dark:bg-white/10" />
          <span className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400 dark:text-white/40 whitespace-nowrap">
            New chat
          </span>
          <div className="h-px flex-1 bg-slate-300/80 dark:bg-white/10" />
        </div>
      )}
      {versions.slice(startIndex, currentVersionIndex + 1).map((ver, idx) => {
        const versionIndex = startIndex + idx;
        const versionNumber = versionIndex + 1;
        const canRewind = onRewind && !isGenerating && versionIndex < currentVersionIndex;
        const showClarifyingForm = Boolean(
          onAnswerClarifyingQuestions
          && ver.clarifyingQuestions?.length
          && versionIndex === currentVersionIndex
          && !isGenerating
          && !pendingPrompt
        );
        return (
          <div key={ver.id} className="space-y-2.5">
            <PromptRow onRewind={canRewind ? () => onRewind(versionIndex) : undefined} copyText={displayBuildPrompt(ver)}>{displayBuildPrompt(ver)}</PromptRow>
            {ver.reply && (
              <ReplyRow title={`Version ${versionNumber}`} copyText={displayBuildReply(ver)}>
                {showClarifyingForm ? (
                  <p className="font-medium">
                    {ver.clarifyingQuestions.length === 1
                      ? 'Before I build, one quick question:'
                      : 'Before I build, a few quick questions:'}
                  </p>
                ) : (
                  <Markdown text={displayBuildReply(ver)} />
                )}
              </ReplyRow>
            )}
            {showClarifyingForm && (
              <ClarifyingQuestionsCard
                key={ver.id}
                questions={ver.clarifyingQuestions}
                onSubmit={onAnswerClarifyingQuestions}
              />
            )}
            {ver.editMode === 'review' && ver.qualityReview?.problems?.some((item) => item.photo) && (
              <ReviewEvidence problems={ver.qualityReview.problems} projectId={projectId} />
            )}
            {ver.imageConfirm && <ImageConfirmThumbs matches={ver.imageConfirm.matches} images={confirmedImages} urls={thumbnailUrls} />}
            {onApproveImages && ver.imageConfirm?.allMatched && versionIndex === currentVersionIndex && !isGenerating && !pendingPrompt && (
              <ImageConfirmOffer matches={ver.imageConfirm.matches} onApprove={onApproveImages} />
            )}
          </div>
        );
      })}
      {pendingPrompt && (
        <div className="space-y-2.5">
          {pendingAttachment && (
            <div className="flex justify-end pr-13">
              <button
                type="button"
                onClick={() => setIsAttachmentOpen(true)}
                aria-label="View attached image full size"
                title="View full size"
                className="block cursor-zoom-in"
              >
                <img
                  src={pendingAttachment.dataUrl}
                  alt={pendingAttachment.name || 'Attached image'}
                  className="w-16 h-16 rounded-xl object-cover border border-slate-300 dark:border-white/15 shadow-xs animate-fade-in"
                />
              </button>
              {isAttachmentOpen && (
                <ImageLightbox
                  src={pendingAttachment.dataUrl}
                  alt={pendingAttachment.name || 'Attached image'}
                  onClose={() => setIsAttachmentOpen(false)}
                />
              )}
            </div>
          )}
          <PromptRow className="animate-fade-in" copyText={pendingPrompt}>{pendingPrompt}</PromptRow>
          {streamingReply ? (
            <ReplyRow className="animate-fade-in">
              <Markdown text={streamingReply} />
            </ReplyRow>
          ) : isGenerating && thinkingSince ? (
            <ReplyRow className="animate-fade-in flex items-center gap-2.5">
              <Brain className="animate-pulse text-indigo-600 dark:text-white" size={14} />
              <span role="status" className="text-(length:--chat-label-text) font-bold">
                Thinking… <span className="font-semibold text-slate-500 dark:text-white/60"><ThinkingElapsed since={thinkingSince} /></span>
              </span>
            </ReplyRow>
          ) : isGenerating ? (
            <ReplyRow className="animate-fade-in flex items-center gap-2.5">
              <Loader2 className="animate-spin text-indigo-600 dark:text-white" size={14} />
              <span className="text-(length:--chat-label-text) font-bold">
                {chatMode === 'ask' ? 'Thinking...' : generationStatus || `Building ${STUDIO_MODES[studioMode]?.article || 'app'}...`}
              </span>
            </ReplyRow>
          ) : null}
          {/* The reply above usually finishes long before the work does; keep a
              live progress line so the pauses after the edits are explained. */}
          {isGenerating && streamingReply && thinkingSince && chatMode !== 'ask' ? (
            <div
              role="status"
              className="flex items-center gap-2 pl-1 text-(length:--chat-label-text) font-semibold text-slate-500 dark:text-white/60 animate-fade-in"
            >
              <Brain className="animate-pulse shrink-0" size={12} />
              <span>Thinking… <ThinkingElapsed since={thinkingSince} /></span>
            </div>
          ) : isGenerating && streamingReply && generationStatus && chatMode !== 'ask' && (
            <div
              key={generationStatus}
              role="status"
              className="flex items-center gap-2 pl-1 text-(length:--chat-label-text) font-semibold text-slate-500 dark:text-white/60 animate-fade-in"
            >
              <Loader2 className="animate-spin shrink-0" size={12} />
              <span>{generationStatus}</span>
            </div>
          )}
        </div>
      )}
      <div ref={chatBottomRef} />
    </div>
  );
}
