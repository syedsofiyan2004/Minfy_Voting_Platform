import React, { useState } from 'react';
import type { BallotAnswer, PollQuestion } from '@eventvote/shared';
import { Calendar, Lock } from 'lucide-react';
import { cn, formatCompactDeadline, formatRelativeTime } from '@/lib/utils';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';

type AnswerState = Record<string, { selectedOptionIds: string[]; nominationNote: string }>;

interface MobileVoteCardProps {
  eventTitle: string;
  pollTitle: string;
  pollDescription?: string;
  deadline: string;
  questions: PollQuestion[];
  answers: AnswerState;
  onChangeAnswer: (
    questionId: string,
    next: { selectedOptionIds: string[]; nominationNote: string }
  ) => void;
  selfOptionIds?: string[];
  selfTargetQuestionIds?: string[];
  onSubmit?: () => void;
  submitting?: boolean;
  previewMode?: boolean;
  error?: string | null;
}

/**
 * Mobile-first voting card matching Reference Image 2 (right phone frame).
 * Reused in both the live /vote/:pollId route and the Poll Builder preview modal.
 *
 * Accessibility: each question is a fieldset with native radios/checkboxes (correct roles,
 * arrow-key navigation and screen-reader state for free). Validation is explained inline
 * instead of silently disabling the submit button.
 */
export function MobileVoteCard({
  eventTitle,
  pollTitle,
  pollDescription,
  deadline,
  questions,
  answers,
  onChangeAnswer,
  selfOptionIds = [],
  selfTargetQuestionIds = [],
  onSubmit,
  submitting = false,
  previewMode = false,
  error,
}: MobileVoteCardProps) {
  const [attempted, setAttempted] = useState(false);
  const selfOptionSet = new Set(selfOptionIds);
  const selfTargetSet = new Set(selfTargetQuestionIds);

  const answerFor = (qId: string) => answers[qId] ?? { selectedOptionIds: [], nominationNote: '' };
  const isAnswered = (q: PollQuestion) =>
    selfTargetSet.has(q.id) || answerFor(q.id).selectedOptionIds.length > 0;
  const votable = questions.filter((q) => !selfTargetSet.has(q.id));
  const answeredCount = votable.filter(isAnswered).length;
  const allAnswered = questions.every(isAnswered);

  const toggleOption = (question: PollQuestion, optionId: string) => {
    if (selfOptionSet.has(optionId) || selfTargetSet.has(question.id)) return;
    const current = answerFor(question.id);

    if (question.type === 'multiple_choice') {
      const exists = current.selectedOptionIds.includes(optionId);
      if (!exists && question.maxSelections && current.selectedOptionIds.length >= question.maxSelections) {
        return;
      }
      const nextIds = exists
        ? current.selectedOptionIds.filter((id) => id !== optionId)
        : [...current.selectedOptionIds, optionId];
      onChangeAnswer(question.id, { ...current, selectedOptionIds: nextIds });
    } else {
      onChangeAnswer(question.id, { ...current, selectedOptionIds: [optionId] });
    }
  };

  const handleSubmit = () => {
    if (previewMode) return;
    if (!allAnswered) {
      setAttempted(true);
      const first = questions.find((q) => !isAnswered(q));
      if (first) {
        const el = document.getElementById(`q-${first.id}`);
        el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
      }
      return;
    }
    onSubmit?.();
  };

  const relative = formatRelativeTime(deadline);
  const TitleTag = previewMode ? 'p' : 'h1';

  return (
    <div className="mx-auto w-full max-w-[420px]">
      <div className="mb-4 text-center">
        <TitleTag className="text-xl font-semibold tracking-tight text-slate-900">{eventTitle}</TitleTag>
        {pollTitle && (questions.length > 1 || pollDescription) && (
          <p className="mt-0.5 text-sm text-slate-600">{pollTitle}</p>
        )}
        {pollDescription && <p className="mt-1 text-sm text-slate-600">{pollDescription}</p>}
      </div>

      <div className="space-y-6 rounded-2xl border border-slate-200 bg-white p-5 pb-0 shadow-xs">
        {error && <Alert variant="error">{error}</Alert>}

        {questions.map((question, idx) => {
          const current = answerFor(question.id);
          const isMultiple = question.type === 'multiple_choice';
          const isTargetedSelf = selfTargetSet.has(question.id);
          const missing = attempted && !isAnswered(question);
          const selectedCount = current.selectedOptionIds.length;
          const atMax = Boolean(isMultiple && question.maxSelections && selectedCount >= question.maxSelections);
          const errId = `q-${question.id}-err`;
          const noteId = `q-${question.id}-note`;

          return (
            <fieldset
              key={question.id}
              id={`q-${question.id}`}
              aria-describedby={missing ? errId : undefined}
              className={cn('min-w-0 space-y-3', idx > 0 && 'border-t border-slate-100 pt-5')}
            >
              <legend className="w-full p-0">
                <h2 className="text-[17px] font-semibold leading-snug text-slate-900">
                  {question.prompt || 'Untitled question'}
                </h2>
                {isMultiple && (
                  <span className="mt-0.5 block text-sm font-normal text-slate-600">
                    {question.maxSelections
                      ? `Choose up to ${question.maxSelections} (${selectedCount} selected)`
                      : 'Choose one or more'}
                  </span>
                )}
              </legend>

              {isTargetedSelf ? (
                <p className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900">
                  This question is about you, so you can’t answer it. It will be skipped.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {question.options.map((option) => {
                    const selected = current.selectedOptionIds.includes(option.id);
                    const isSelf = selfOptionSet.has(option.id);
                    const limited = !selected && atMax;
                    const disabled = isSelf || limited;
                    const inputId = `opt-${question.id}-${option.id}`;

                    return (
                      <label
                        key={option.id}
                        htmlFor={inputId}
                        className={cn(
                          'relative flex min-h-[3.25rem] items-start gap-3 rounded-xl border px-3.5 py-3 text-left text-base transition-colors sm:text-sm',
                          'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/60 has-[:focus-visible]:ring-offset-1',
                          disabled
                            ? 'cursor-not-allowed border-slate-200 bg-slate-50 text-slate-500'
                            : selected
                              ? 'cursor-pointer border-brand bg-brand-soft/60 font-medium text-slate-900'
                              : 'cursor-pointer border-slate-300 bg-white text-slate-900 hover:border-slate-400 hover:bg-slate-50/60 active:bg-slate-100/70'
                        )}
                      >
                        <input
                          id={inputId}
                          type={isMultiple ? 'checkbox' : 'radio'}
                          name={`q-${question.id}`}
                          className={cn(
                            'mt-0.5 h-5 w-5 shrink-0 accent-brand sm:h-4 sm:w-4',
                            disabled && 'opacity-60'
                          )}
                          checked={selected}
                          disabled={disabled}
                          onChange={() => toggleOption(question, option.id)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block break-words">{option.label || 'Untitled option'}</span>
                          {isSelf && (
                            <span className="mt-0.5 block text-xs font-medium text-slate-600">
                              You (self-vote disabled)
                            </span>
                          )}
                          {option.description && (
                            <span className="mt-0.5 block text-sm font-normal leading-snug text-slate-600 sm:text-xs">
                              {option.description}
                            </span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                  {atMax && (
                    <p className="text-xs text-slate-600" role="status">
                      Maximum reached. Deselect an option to choose a different one.
                    </p>
                  )}
                </div>
              )}

              {missing && (
                <p id={errId} role="alert" className="text-sm font-medium text-rose-700">
                  Choose {isMultiple ? 'at least one option' : 'an option'} to continue.
                </p>
              )}

              {question.allowNominationNote && !isTargetedSelf && (
                <div className="space-y-1 pt-1">
                  <label htmlFor={noteId} className="text-sm font-medium text-slate-700">
                    Reason <span className="font-normal text-slate-600">(optional, kept anonymous)</span>
                  </label>
                  <Textarea
                    id={noteId}
                    rows={2}
                    maxLength={500}
                    placeholder="Add a brief reason for your choice..."
                    value={current.nominationNote}
                    onChange={(e) =>
                      onChangeAnswer(question.id, { ...current, nominationNote: e.target.value })
                    }
                  />
                  <p className="text-right text-xs text-slate-600">{current.nominationNote.length}/500</p>
                </div>
              )}
            </fieldset>
          );
        })}

        {/* Sticky so the primary action stays in thumb reach on long ballots. */}
        <div
          className={cn(
            'sticky bottom-0 -mx-5 space-y-3 rounded-b-2xl border-t border-slate-100 bg-white/95 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4 backdrop-blur'
          )}
        >
          <div className="flex items-start gap-2 text-sm text-slate-700">
            <Calendar className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <span>
              Voting closes {formatCompactDeadline(deadline)}
              {relative && <span className="text-slate-600"> ({relative})</span>}
            </span>
          </div>

          {votable.length > 1 && (
            <p className="text-xs text-slate-600" aria-live="polite">
              {answeredCount} of {votable.length} questions answered
            </p>
          )}

          <Button
            type="button"
            size="lg"
            className="w-full"
            disabled={previewMode}
            loading={submitting}
            onClick={handleSubmit}
          >
            {previewMode ? 'Submit vote (preview)' : submitting ? 'Submitting…' : 'Submit vote'}
          </Button>

          <p className="flex items-center justify-center gap-1.5 text-xs text-slate-600">
            <Lock className="h-3 w-3" aria-hidden="true" />
            Your vote is final once submitted and stays anonymous.
          </p>
        </div>
      </div>
    </div>
  );
}

export function buildAnswersPayload(
  questions: PollQuestion[],
  state: AnswerState,
  selfTargetQuestionIds: string[] = []
): BallotAnswer[] {
  const selfSet = new Set(selfTargetQuestionIds);
  const payload: BallotAnswer[] = [];
  for (const q of questions) {
    if (selfSet.has(q.id)) continue;
    const entry = state[q.id];
    if (!entry) continue;
    payload.push({
      questionId: q.id,
      selectedOptionIds: entry.selectedOptionIds,
      nominationNote:
        q.allowNominationNote && entry.nominationNote.trim()
          ? entry.nominationNote.trim()
          : undefined,
    });
  }
  return payload;
}
