import { useEffect, useRef } from 'react';
import { TriangleAlert, RotateCcw, X, SquarePen } from 'lucide-react';
import '../styles/app/build-panel.css';
import '../styles/app/chat-transcript.css';
import '../styles/app/clarifying-card.css';
import StarterIdeas from './StarterIdeas';
import ErrorText from './ErrorText';
import ChatTranscript from './ChatTranscript';
import PromptInput from './PromptInput';
import PromptSuggestions from './PromptSuggestions';
import { displayBuildPrompt } from '../lib/buildMessages';

// The pane's width at lg+, shared with its wrapper in App.
export const BUILD_PANE_WIDTH = 'lg:w-(--build-pane-w)';

// Left-hand prompt/chat pane: studio header, starter ideas, chat transcript and
// the fixed bottom input area (prompt). The generation flow and
// all state live in App; this is presentational composition.
export default function BuildPanel({
  projectName = '',
  isChatActive,
  chatMode,
  studioMode = 'app',
  generatedCode,
  showStarterIdeas,
  starterIdeas,
  starterSampleSize,
  onPickStarter,
  versions,
  currentVersionIndex,
  chatContextStartIndex = 0,
  pendingPrompt,
  pendingAttachment = null,
  streamingReply,
  isGenerating,
  generationStatus = null,
  thinkingSince = null,
  error,
  prompt,
  onPromptChange,
  onSubmit,
  onCancelGeneration,
  onChatModeChange,
  onNewChat,
  onRewind,
  onReactToReply,
  onApproveImages,
  onAnswerClarifyingQuestions,
  gallery = null,
  projectId = null,
  chatBottomRef,
  interruptedJob = null,
  onRetryInterruptedJob,
  onDismissInterruptedJob,
  attachment = null,
  attachmentError = null,
  isCapturingScreenshot = false,
  onAttachScreenshot,
  onAttachFile,
  onRemoveAttachment,
  webSearchAvailable = false,
  webSearchProvider = '',
  webSearch = false,
  onWebSearchChange,
  suggestions = null,
  onPickSuggestion,
}) {
  const isClarifying = chatMode === 'build' && versions[currentVersionIndex]?.editMode === 'clarify';
  const hasClarifyingChoices = Boolean(isClarifying && versions[currentVersionIndex]?.clarifyingQuestions?.length);
  const errorRef = useRef(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  return (
    <>
    {/* Fixed-width frame. It (not .build-panel) carries the width because
        .build-panel's `zoom` would scale a fixed width past the wrapper's. */}
    <div
      className={`build-panel-frame h-full w-full ${BUILD_PANE_WIDTH} lg:shrink-0 min-w-0 min-h-0 flex`}
    >
    <div
      className="build-panel h-full w-full min-h-0 overflow-hidden flex flex-col bg-surface z-20 shrink-0 relative @container border-b md:border-b-0 md:border-r border-slate-200/80 dark:border-white/10"
    >
      {/* Studio Panel Header Bar — aligns horizontally with PreviewPane's header */}
      <div className="build-panel-header relative h-14 sm:h-16 shrink-0 flex justify-between gap-2 items-center px-4 sm:px-5 border-b border-slate-200 dark:border-white/10 bg-white dark:bg-[#14161f] shadow-xs z-10">
        {/* The project's name, so the pane says what is being built (the
            Build/Ask switch in the composer already says how). */}
        <h2
          className="build-panel-title min-w-0 truncate text-sm sm:text-base font-semibold tracking-tight text-slate-900 dark:text-white select-none"
          title={projectName || undefined}
        >
          {projectName?.trim() || 'Build'}
        </h2>

        <div className="shrink-0 flex items-center">
          <button
            type="button"
            data-tour="newchat"
            onClick={onNewChat}
            disabled={isGenerating}
            className="new-chat-btn inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-900 dark:text-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
            title="Start a new chat. Your version history is kept."
          >
            <SquarePen size={15} aria-hidden="true" />
            New chat
          </button>
        </div>
      </div>

      <div className="build-panel-scroll flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 py-4 sm:py-5 flex flex-col relative z-1 chat-scrollbar">
        <div className={`build-panel-stage w-full max-w-xl mx-auto space-y-4 animate-fade-in ${isChatActive ? 'mt-auto' : 'mt-4 sm:mt-8 mb-auto'}`}>

          {/* Empty-state intro: the brand blips carry the mark, and the
              product's own mechanism is the headline. No card here — the
              composer below is the single surface on this screen. */}
          {!isChatActive && (
            <div className="hero-intro relative space-y-3">
              <span className="hero-blips" aria-hidden="true">
                <span className="hero-blip hero-blip-cyan" />
                <span className="hero-blip hero-blip-brand" />
                <span className="hero-blip hero-blip-coral" />
              </span>

              <h2 className="text-3xl sm:text-4xl font-black tracking-tight text-slate-950 dark:text-white leading-[1.08]">
                {chatMode === 'ask' ? (
                  <>Ask anything.<br />Build nothing.</>
                ) : studioMode === 'website' ? (
                  <>Prompt in.<br />Website out.</>
                ) : studioMode === 'game' ? (
                  <>Prompt in.<br />Game out.</>
                ) : (
                  <>Prompt in.<br />App out.</>
                )}
              </h2>

              <p className="text-slate-700 dark:text-white/80 text-sm font-medium leading-relaxed max-w-[44ch]">
                {chatMode === 'ask'
                  ? 'Get a straight answer about your app, or anything else.'
                  : studioMode === 'website'
                    ? "Describe the website you want in plain words. We'll build a working version in seconds — then click any element in the preview to edit it."
                    : studioMode === 'game'
                      ? "Describe the game you want in plain words. We'll build a playable version in seconds — controls, score, and all."
                      : "Describe the app you want in plain words. We'll build a working version in seconds — interactive, and it saves your data."}
              </p>
            </div>
          )}

          {/* Starter Prompts */}
          {showStarterIdeas && (
            <StarterIdeas
              ideas={starterIdeas}
              sampleSize={starterSampleSize}
              onPick={(starter) => onPickStarter(starter.prompt)}
            />
          )}

          {(versions.length > 0 || pendingPrompt) && (
            <>
              {interruptedJob && (
                <div role="alert" className="build-alert build-alert-warn select-text animate-fade-in">
                  <TriangleAlert size={16} className="build-alert-icon" aria-hidden="true" />
                  <div className="flex-1 min-w-0">
                    <p className="build-alert-title">Build interrupted</p>
                    <p className="build-alert-body truncate" title={displayBuildPrompt(interruptedJob)}>
                      &ldquo;{displayBuildPrompt(interruptedJob)}&rdquo;
                    </p>
                    <button type="button" onClick={onRetryInterruptedJob} className="build-alert-action">
                      <RotateCcw size={12} aria-hidden="true" />
                      Retry build
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={onDismissInterruptedJob}
                    className="build-alert-dismiss"
                    aria-label="Dismiss"
                    title="Dismiss"
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
              <ChatTranscript
                versions={versions}
                currentVersionIndex={currentVersionIndex}
                startIndex={chatContextStartIndex}
                pendingPrompt={pendingPrompt}
                pendingAttachment={pendingAttachment}
                streamingReply={streamingReply}
                isGenerating={isGenerating}
                generationStatus={generationStatus}
                thinkingSince={thinkingSince}
                chatMode={chatMode}
                studioMode={studioMode}
                chatBottomRef={chatBottomRef}
                onRewind={onRewind}
                onReactToReply={onReactToReply}
                onApproveImages={chatMode === 'build' ? onApproveImages : undefined}
                onAnswerClarifyingQuestions={chatMode === 'build' ? onAnswerClarifyingQuestions : undefined}
                gallery={gallery}
                projectId={projectId}
              />
            </>
          )}

          {error && (
            <div ref={errorRef} role="alert" className="build-alert build-alert-error select-text animate-fade-in">
              <TriangleAlert size={16} className="build-alert-icon" aria-hidden="true" />
              <div className="flex-1 min-w-0">
                <p className="build-alert-body build-alert-body-strong"><ErrorText text={error} /></p>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Fixed Bottom Input Area */}
      <div className="build-panel-composer shrink-0 px-3 sm:px-4 pt-1 pb-3 sm:pb-4 relative z-1">
        {/* Next-step ideas for Build mode only: they are build requests. */}
        {chatMode === 'build' && !isGenerating && onPickSuggestion && (
          <PromptSuggestions suggestions={suggestions} onPick={onPickSuggestion} />
        )}
        <PromptInput
          prompt={prompt}
          onPromptChange={onPromptChange}
          onSubmit={onSubmit}
          onCancelGeneration={onCancelGeneration}
          isGenerating={isGenerating}
          isChatActive={isChatActive}
          hasCode={Boolean(generatedCode)}
          chatMode={chatMode}
          onChatModeChange={onChatModeChange}
          isClarifying={isClarifying}
          hasClarifyingChoices={hasClarifyingChoices}
          studioMode={studioMode}
          attachment={attachment}
          attachmentError={attachmentError}
          isCapturingScreenshot={isCapturingScreenshot}
          onAttachScreenshot={onAttachScreenshot}
          onAttachFile={onAttachFile}
          onRemoveAttachment={onRemoveAttachment}
          webSearchAvailable={webSearchAvailable}
          webSearchProvider={webSearchProvider}
          webSearch={webSearch}
          onWebSearchChange={onWebSearchChange}
          voiceInput
        />
        {/* Said once, before the first build: afterwards the preview beside
            the chat shows exactly what the AI did. */}
        {!isChatActive && (
          <p className="mt-1.5 text-center text-[11px] leading-tight text-slate-500 dark:text-slate-400">
            AI can make mistakes. Check the preview before you publish.
          </p>
        )}
      </div>
    </div>
    </div>
    </>
  );
}
