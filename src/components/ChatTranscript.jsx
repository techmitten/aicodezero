import { Check, Copy, Loader2, RotateCcw, SmilePlus } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { REACTION_EMOJIS, splitReaction } from '../lib/reactions';
import useGalleryThumbnails from '../hooks/useGalleryThumbnails';

// The conversation: the person's prompts are tinted bubbles on the right, the
// app's replies are unboxed text on the left, so the answer gets the column's
// full width. Each message ends in a footer row that carries its speaker's
// small mark (the avatar picked in onboarding, or the AI Code Zero mark), the
// version a reply produced, and the message actions. The actions show on
// hover or keyboard focus, and always on the latest message and on touch
// screens (chat-transcript.css). `chatBottomRef` anchors the
// auto-scroll-to-bottom effect in App.

// The avatar picked in onboarding. The profile is read on mount: the workspace (and
// this transcript) unmounts while onboarding is replayed, so a new choice shows.
function UserMark() {
  const [{ name, avatar }] = useState(loadProfile);
  return (
    <span className={`chat-mark chat-mark-user ${avatar ? 'has-profile' : ''}`} title={name || undefined} aria-hidden="true">
      <ProfileAvatar avatar={avatar} size={12} />
    </span>
  );
}

function BotMark() {
  return (
    <span className="chat-mark chat-mark-bot" aria-hidden="true">
      <img src="/android-chrome-192x192.png" alt="" />
    </span>
  );
}

// One small text-less key in a message footer.
function ActionKey({ label, onClick, expanded, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="chat-action-key"
      aria-label={label}
      title={label}
      aria-expanded={expanded}
    >
      {children}
    </button>
  );
}

// Copies the message as written (a reply keeps its Markdown). The tick shows
// for a moment so the click has visible feedback; if the clipboard is blocked
// the tooltip says so, and the text stays selectable as a fallback.
function CopyKey({ text }) {
  const [state, setState] = useState(null);
  useEffect(() => {
    if (!state) return undefined;
    const timer = setTimeout(() => setState(null), 2000);
    return () => clearTimeout(timer);
  }, [state]);
  if (!text) return null;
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
    <ActionKey label={label} onClick={copy}>
      {state === 'copied' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </ActionKey>
  );
}

// Rewind takes the project back to how it was after this turn (App asks to
// confirm), so it sits with the result: on the reply, or on the prompt when a
// turn has no reply.
function RewindKey({ onRewind, versionNumber }) {
  if (!onRewind) return null;
  return (
    <ActionKey label={`Rewind project to version ${versionNumber}`} onClick={onRewind}>
      <RotateCcw size={14} aria-hidden="true" />
    </ActionKey>
  );
}

// Opens the emoji palette for reacting to a reply. Picking the emoji already
// chosen takes the reaction back. Closes on a pick, Escape or a click outside.
function ReactKey({ current, onReact }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => { if (!ref.current?.contains(event.target)) setOpen(false); };
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      ref.current?.querySelector('.chat-action-key')?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    ref.current?.querySelector('.chat-react-option')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
  if (!onReact) return null;
  return (
    <span className="chat-react" ref={ref}>
      <ActionKey label={current ? 'Change your reaction' : 'React to this reply'} onClick={() => setOpen((value) => !value)} expanded={open}>
        <SmilePlus size={14} aria-hidden="true" />
      </ActionKey>
      {open && (
        <span className="chat-react-picker" role="group" aria-label="Reactions">
          {REACTION_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className={`chat-react-option ${emoji === current ? 'is-current' : ''}`}
              aria-pressed={emoji === current}
              aria-label={emoji === current ? `Remove your ${emoji} reaction` : `React with ${emoji}`}
              onClick={() => { onReact(emoji); setOpen(false); }}
            >
              {emoji}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

// The AI's reaction, tagged onto the corner of the person's prompt bubble.
function PromptRow({ children, className = '', copyText, onRewind, versionNumber, isLatest = false, reaction = null }) {
  return (
    <div className={`chat-msg chat-msg-user ${isLatest ? 'is-latest' : ''}`}>
      <div className={`chat-bubble-wrap ${reaction ? 'has-reaction' : ''}`}>
        <div className={`chat-bubble chat-bubble-user ${className}`}>
          {children}
        </div>
        {reaction && (
          <span key={reaction} className="chat-reaction chat-reaction-ai" role="img" aria-label={`AI Code Zero reacted with ${reaction}`} title={`AI Code Zero reacted with ${reaction}`}>
            {reaction}
          </span>
        )}
      </div>
      <div className="chat-msg-footer">
        <span className="chat-actions">
          <RewindKey onRewind={onRewind} versionNumber={versionNumber} />
          <CopyKey text={copyText} />
        </span>
        <UserMark />
      </div>
    </div>
  );
}

// `versionNumber` is left out while a reply streams or a status line shows:
// no version exists yet, and the footer then carries only the mark.
// The person's own reaction sits under the reply; clicking it takes it back.
function ReplyRow({ className = '', copyText, versionNumber, onRewind, isLatest = false, reaction = null, onReact, children }) {
  return (
    <div className={`chat-msg chat-msg-bot ${isLatest ? 'is-latest' : ''}`}>
      <div className={`chat-reply ${className}`}>
        {children}
      </div>
      {reaction && (onReact ? (
        <button
          key={reaction}
          type="button"
          className="chat-reaction chat-reaction-user"
          onClick={() => onReact(reaction)}
          aria-label={`You reacted with ${reaction}. Remove reaction`}
          title="You reacted. Click to remove."
        >
          {reaction}
        </button>
      ) : (
        <span key={reaction} className="chat-reaction chat-reaction-user" role="img" aria-label={`You reacted with ${reaction}`}>
          {reaction}
        </span>
      ))}
      {versionNumber && (
        <div className="chat-msg-footer">
          <BotMark />
          <span className="chat-version" title={`This reply produced version ${versionNumber}`}>v{versionNumber}</span>
          <span className="chat-actions">
            <ReactKey current={reaction} onReact={onReact} />
            <CopyKey text={copyText} />
            <RewindKey onRewind={onRewind} versionNumber={versionNumber} />
          </span>
        </div>
      )}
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
    <ul className="flex flex-wrap gap-2" aria-label="Matched images">
      {shown.map((image) => (
        <li key={image.hash} className="w-28 overflow-hidden rounded-lg border border-slate-200 dark:border-white/10 bg-white/70 dark:bg-white/5">
          <div className="flex aspect-4/3 items-center justify-center bg-slate-100 dark:bg-white/5">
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
    <div className="animate-fade-in">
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
    <div className="animate-fade-in">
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
  // (versionIndex, emoji): the person reacts to a reply, or takes it back.
  onReactToReply,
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
  // The streaming reply without its reaction tag; the reaction already shows
  // on the pending prompt.
  const { reaction: streamingReaction, text: shownStreamingReply } = splitReaction(streamingReply);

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
    <div className="chat-log select-text space-y-6 pb-1" role="log" aria-label="Build conversation">
      {startIndex > 0 && (
        <div
          className="flex items-center gap-3 pt-1"
          role="separator"
          aria-label="New chat started"
          title="Earlier messages remain in version history — restore a version to bring them back."
        >
          <div className="h-px flex-1 bg-slate-300/80 dark:bg-white/10" />
          <span className="text-(length:--chat-label-text) font-medium text-slate-500 dark:text-white/50 whitespace-nowrap">
            New chat
          </span>
          <div className="h-px flex-1 bg-slate-300/80 dark:bg-white/10" />
        </div>
      )}
      {versions.slice(startIndex, currentVersionIndex + 1).map((ver, idx) => {
        const versionIndex = startIndex + idx;
        const versionNumber = versionIndex + 1;
        const canRewind = onRewind && !isGenerating && versionIndex < currentVersionIndex;
        const isLatest = versionIndex === currentVersionIndex && !pendingPrompt;
        const showClarifyingForm = Boolean(
          onAnswerClarifyingQuestions
          && ver.clarifyingQuestions?.length
          && versionIndex === currentVersionIndex
          && !isGenerating
          && !pendingPrompt
        );
        return (
          <div key={ver.id} className="space-y-3">
            <PromptRow
              copyText={displayBuildPrompt(ver)}
              versionNumber={versionNumber}
              onRewind={canRewind && !ver.reply ? () => onRewind(versionIndex) : undefined}
              isLatest={isLatest && !ver.reply}
              reaction={ver.aiReaction}
            >
              {displayBuildPrompt(ver)}
            </PromptRow>
            {ver.reply && (
              <ReplyRow
                copyText={displayBuildReply(ver)}
                versionNumber={versionNumber}
                onRewind={canRewind ? () => onRewind(versionIndex) : undefined}
                isLatest={isLatest}
                reaction={ver.userReaction}
                onReact={onReactToReply && !isGenerating ? (emoji) => onReactToReply(versionIndex, emoji) : undefined}
              >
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
        <div className="space-y-3">
          {pendingAttachment && (
            <div className="flex justify-end">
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
          <PromptRow className="animate-fade-in" copyText={pendingPrompt} reaction={streamingReaction}>{pendingPrompt}</PromptRow>
          {shownStreamingReply && (
            <ReplyRow className="animate-fade-in">
              <Markdown text={shownStreamingReply} />
            </ReplyRow>
          )}
          {/* One live status line for the whole turn. The reply usually
              finishes streaming long before the work does, so it stays under
              the reply to explain the pauses after the edits. */}
          {isGenerating && (!shownStreamingReply || (chatMode !== 'ask' && (thinkingSince || generationStatus))) && (
            <p key={thinkingSince ? 'thinking' : generationStatus} role="status" className="chat-status-line animate-fade-in">
              <Loader2 className="animate-spin shrink-0" size={14} aria-hidden="true" />
              {thinkingSince ? (
                <span>Thinking… <span className="chat-status-elapsed"><ThinkingElapsed since={thinkingSince} /></span></span>
              ) : (
                <span>{chatMode === 'ask' ? 'Thinking…' : generationStatus || `Building ${STUDIO_MODES[studioMode]?.article || 'app'}…`}</span>
              )}
            </p>
          )}
        </div>
      )}
      <div ref={chatBottomRef} />
    </div>
  );
}
