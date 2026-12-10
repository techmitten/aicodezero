import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  OTHER_OPTION_LABEL,
  formatClarifyingAnswers,
  hasRecommendedTag,
  stripRecommendedTag,
} from '../lib/clarifyingQuestions';

const OTHER_CHOICE = '__other__';
const OPTION_SPLIT_RE = /^([^:]{2,48}):\s+(.+)$/;

/**
 * Split an option like "Warm & editorial: cream backgrounds, serif headings"
 * into a scannable title and secondary description for display.
 */
function splitOptionLabel(label) {
  const match = OPTION_SPLIT_RE.exec(label);
  if (!match || match[1].includes('://')) {
    return { title: label, description: '' };
  }
  return { title: match[1].trim(), description: match[2].trim() };
}

export default function ClarifyingQuestionsCard({ questions, onSubmit }) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selections, setSelections] = useState({});
  const [otherTexts, setOtherTexts] = useState({});
  const otherInputRefs = useRef({});
  const pendingFocusOtherRef = useRef(null);

  const safeIndex = Array.isArray(questions) && questions.length > 0
    ? Math.min(currentIndex, questions.length - 1)
    : 0;
  const currentSelected = selections[safeIndex];

  useEffect(() => {
    if (pendingFocusOtherRef.current === safeIndex && currentSelected === OTHER_CHOICE) {
      pendingFocusOtherRef.current = null;
      otherInputRefs.current[safeIndex]?.focus();
    }
  }, [safeIndex, currentSelected]);

  if (!Array.isArray(questions) || questions.length === 0) return null;

  const isFirst = safeIndex === 0;
  const isLast = safeIndex === questions.length - 1;

  // A question with no choices (a business address, a phone number) is
  // answered by typing; its text lives with the "Other" answers.
  const isTypedOnly = (qIdx) => !questions[qIdx]?.options?.length;
  const getAnswer = (qIdx) => {
    if (isTypedOnly(qIdx)) return (otherTexts[qIdx] || '').trim();
    const picked = selections[qIdx];
    if (picked === OTHER_CHOICE) return (otherTexts[qIdx] || '').trim();
    if (typeof picked === 'number') return questions[qIdx]?.options?.[picked] || '';
    return '';
  };

  // Optional questions may be left blank: they count as done (skipped).
  const isDone = (qIdx) => Boolean(getAnswer(qIdx)) || Boolean(questions[qIdx]?.optional);
  const currentAnswer = getAnswer(safeIndex);
  const currentDone = isDone(safeIndex);
  const allAnswered = questions.every((_q, idx) => isDone(idx));
  const skipping = !currentAnswer && Boolean(questions[safeIndex]?.optional);

  const handleSelectOption = (choice) => {
    if (choice === OTHER_CHOICE) {
      pendingFocusOtherRef.current = safeIndex;
    }
    setSelections((prev) => ({ ...prev, [safeIndex]: choice }));
  };

  const handleBack = () => {
    if (!isFirst) setCurrentIndex((idx) => Math.max(0, idx - 1));
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!isLast) {
      if (!currentDone) return;
      setCurrentIndex((idx) => Math.min(questions.length - 1, idx + 1));
      return;
    }
    if (!allAnswered || !onSubmit) return;
    const answers = questions.map((_q, idx) => getAnswer(idx));
    // Second argument: only the answers the user typed, for the content check.
    const typed = questions.map((_q, idx) => (selections[idx] === OTHER_CHOICE || isTypedOnly(idx) ? getAnswer(idx) : '')).filter(Boolean).join('\n');
    onSubmit(formatClarifyingAnswers(questions, answers), typed);
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label="Clarifying questions"
      className="animate-fade-in"
    >
      <div className="clarify-card">
        {questions.length > 1 && (
          <div
            className="clarify-progress"
            style={{ gridTemplateColumns: `repeat(${questions.length}, minmax(0, 1fr))` }}
            role="tablist"
            aria-label="Question progress"
          >
            {questions.map((_q, idx) => {
              const answered = Boolean(getAnswer(idx));
              const isCurrent = idx === safeIndex;
              const canJump = idx < safeIndex || isDone(idx);
              const state = isCurrent ? 'current' : answered ? 'done' : 'todo';
              return (
                <button
                  key={idx}
                  type="button"
                  disabled={!canJump && !isCurrent}
                  onClick={() => setCurrentIndex(idx)}
                  aria-label={`Question ${idx + 1}${answered ? ' (answered)' : ''}`}
                  aria-current={isCurrent ? 'step' : undefined}
                  data-state={state}
                  className="clarify-progress-seg"
                />
              );
            })}
          </div>
        )}

        <div className="clarify-body">
          {/* Stack all question panels in the same grid cell so the card keeps
              the tallest question's height across steps without jumping. */}
          <div className="clarify-panels">
            {questions.map((item, qIdx) => {
              const isCurrent = qIdx === safeIndex;
              const selected = selections[qIdx];
              const isOtherSelected = selected === OTHER_CHOICE;
              const groupLabelId = `clarify-q-${qIdx}`;

              return (
                <div
                  key={qIdx}
                  data-active={isCurrent ? 'true' : 'false'}
                  aria-hidden={isCurrent ? undefined : true}
                  inert={isCurrent ? undefined : true}
                  className="clarify-panel"
                >
                  <div className="clarify-header">
                    {questions.length > 1 && (
                      <p className="clarify-step-label">
                        Question {qIdx + 1} of {questions.length}
                      </p>
                    )}
                    <p id={groupLabelId} className="clarify-question">
                      {item.question}
                      {item.optional && <span className="clarify-optional-tag">Optional</span>}
                    </p>
                  </div>

                  {isTypedOnly(qIdx) ? (
                    <div className="clarify-options">
                      <div className="clarify-option clarify-option-other clarify-option-typed">
                        <input
                          type="text"
                          value={otherTexts[qIdx] || ''}
                          onChange={(e) => setOtherTexts((prev) => ({ ...prev, [qIdx]: e.target.value }))}
                          placeholder={item.optional ? 'Type your answer, or skip…' : 'Type your answer…'}
                          aria-labelledby={groupLabelId}
                          className="clarify-other-inline-input"
                        />
                      </div>
                    </div>
                  ) : (
                  <div
                    role="radiogroup"
                    aria-labelledby={groupLabelId}
                    className="clarify-options"
                  >
                    {(item.options || []).map((option, optIdx) => {
                      const isSelected = selected === optIdx;
                      const isRecommended = hasRecommendedTag(option);
                      const label = isRecommended ? stripRecommendedTag(option) : option;
                      const { title, description } = splitOptionLabel(label);
                      return (
                        <button
                          key={`${optIdx}-${option}`}
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => handleSelectOption(optIdx)}
                          className="clarify-option"
                        >
                          <span className="clarify-radio" aria-hidden="true" />
                          <span className="clarify-option-content min-w-0">
                            <span className="clarify-option-header">
                              <span className="clarify-option-title">{title}</span>
                              {isRecommended && (
                                <span className="clarify-rec-badge">Recommended</span>
                              )}
                            </span>
                            {description && (
                              <span className="clarify-option-desc">{description}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}

                    {isOtherSelected ? (
                      <div
                        role="radio"
                        aria-checked={true}
                        onClick={() => otherInputRefs.current[qIdx]?.focus()}
                        className="clarify-option clarify-option-other"
                      >
                        <span className="clarify-radio" aria-hidden="true" />
                        <input
                          ref={(el) => { otherInputRefs.current[qIdx] = el; }}
                          type="text"
                          value={otherTexts[qIdx] || ''}
                          onChange={(e) => setOtherTexts((prev) => ({ ...prev, [qIdx]: e.target.value }))}
                          placeholder="Other — type your answer..."
                          aria-label={`Custom answer for question ${qIdx + 1}`}
                          className="clarify-other-inline-input"
                        />
                      </div>
                    ) : (
                      <button
                        type="button"
                        role="radio"
                        aria-checked={false}
                        onClick={() => handleSelectOption(OTHER_CHOICE)}
                        className="clarify-option clarify-option-other"
                      >
                        <span className="clarify-radio" aria-hidden="true" />
                        <span className="clarify-option-title">{OTHER_OPTION_LABEL}</span>
                      </button>
                    )}
                  </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="clarify-footer">
          {!isFirst ? (
            <button
              type="button"
              onClick={handleBack}
              className="clarify-back-btn"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>Back</span>
            </button>
          ) : (
            <span />
          )}

          <button
            type="submit"
            disabled={isLast ? !allAnswered : !currentDone}
            className="clarify-next-btn"
          >
            <span>{skipping ? (isLast ? 'Skip & continue' : 'Skip') : (isLast ? 'Continue' : 'Next')}</span>
            <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
    </form>
  );
}