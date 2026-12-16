import React from 'react';
import type { BallotAnswer, PollQuestion } from '@eventvote/shared';
import { Calendar, Check } from 'lucide-react';
import { cn, formatCompactDeadline } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';

interface MobileVoteCardProps {
  eventTitle: string;
  pollTitle: string;
  pollDescription?: string;
  deadline: string;
  questions: PollQuestion[];
  answers: Record<string, { selectedOptionIds: string[]; nominationNote: string }>;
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
  const selfOptionSet = new Set(selfOptionIds);
  const selfTargetSet = new Set(selfTargetQuestionIds);

  const toggleOption = (question: PollQuestion, optionId: string) => {
    if (selfOptionSet.has(optionId) || selfTargetSet.has(question.id)) return;
    const current = answers[question.id] ?? { selectedOptionIds: [], nominationNote: '' };

    if (question.type === 'multiple_choice') {
      const exists = current.selectedOptionIds.includes(optionId);
      const nextIds = exists
        ? current.selectedOptionIds.filter((id) => id !== optionId)
        : [...current.selectedOptionIds, optionId];
      onChangeAnswer(question.id, { ...current, selectedOptionIds: nextIds });
    } else {
      onChangeAnswer(question.id, { ...current, selectedOptionIds: [optionId] });
    }
  };

  const canSubmit = questions.every((q) => {
    if (selfTargetSet.has(q.id)) return true;
    const ans = answers[q.id];
    return ans && ans.selectedOptionIds.length > 0;
  });

  return (
    <div className="w-full max-w-[400px] mx-auto">
      <div className="text-center mb-4">
        <p className="text-lg font-semibold tracking-tight text-slate-900">{eventTitle}</p>
        {pollTitle && questions.length > 1 && (
          <p className="text-sm text-slate-500 mt-0.5">{pollTitle}</p>
        )}
        {pollDescription && <p className="text-xs text-slate-500 mt-1">{pollDescription}</p>}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-6">
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {questions.map((question, idx) => {
          const current = answers[question.id] ?? { selectedOptionIds: [], nominationNote: '' };
          const isMultiple = question.type === 'multiple_choice';
          const isTargetedSelf = selfTargetSet.has(question.id);

          return (
            <div
              key={question.id}
              className={cn('space-y-3', idx > 0 && 'pt-5 border-t border-slate-100')}
            >
              <div>
                <h2 className="text-[17px] font-semibold leading-snug text-slate-900">
                  {question.prompt || 'Untitled question'}
                </h2>
                {isMultiple && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    Select one or more options
                    {question.maxSelections ? ` (max ${question.maxSelections})` : ''}
                  </p>
                )}
              </div>

              {isTargetedSelf ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                  This question explicitly targets you. Self-voting is disabled for this question.
                </div>
              ) : (
                <div className="space-y-2.5" role={isMultiple ? 'group' : 'radiogroup'}>
                  {question.options.map((option) => {
                    const selected = current.selectedOptionIds.includes(option.id);
                    const isSelf = selfOptionSet.has(option.id);

                    return (
                      <button
                        key={option.id}
                        type="button"
                        disabled={isSelf}
                        onClick={() => toggleOption(question, option.id)}
                        className={cn(
                          'w-full flex items-start gap-3 rounded-xl border px-3.5 py-3 text-left text-sm transition-all cursor-pointer',
                          isSelf
                            ? 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed'
                            : selected
                              ? 'border-[#1D6CF2] bg-[#E8F1FD]/60 text-slate-900 font-medium'
                              : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50/60'
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border transition-colors',
                            isMultiple ? 'rounded' : 'rounded-full',
                            selected
                              ? 'border-[#1D6CF2] bg-[#1D6CF2] text-white'
                              : 'border-slate-300 bg-white'
                          )}
                        >
                          {selected && <Check className="h-3 w-3 stroke-[3]" />}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="flex items-center justify-between gap-2">
                            <span className="truncate">{option.label || 'Untitled option'}</span>
                            {isSelf && (
                              <span className="shrink-0 text-[11px] font-normal text-slate-400">
                                You (self-vote disabled)
                              </span>
                            )}
                          </span>
                          {option.description && (
                            <span className="mt-0.5 block text-xs font-normal leading-snug text-slate-500">
                              {option.description}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {question.allowNominationNote && !isTargetedSelf && (
                <div className="pt-1 space-y-1">
                  <label className="text-xs font-medium text-slate-500">
                    Optional nomination note (kept anonymous)
                  </label>
                  <Textarea
                    rows={2}
                    maxLength={500}
                    placeholder="Add a brief reason for your selection..."
                    value={current.nominationNote}
                    onChange={(e) =>
                      onChangeAnswer(question.id, { ...current, nominationNote: e.target.value })
                    }
                  />
                </div>
              )}
            </div>
          );
        })}

        <div className="pt-1 space-y-3">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <Calendar className="h-3.5 w-3.5 text-slate-400" />
            <span>Voting closes {formatCompactDeadline(deadline)}</span>
          </div>

          <Button
            size="lg"
            className="w-full"
            disabled={previewMode || submitting || !canSubmit}
            onClick={onSubmit}
          >
            {previewMode ? 'Submit vote (Preview)' : submitting ? 'Submitting...' : 'Submit vote'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function buildAnswersPayload(
  questions: PollQuestion[],
  state: Record<string, { selectedOptionIds: string[]; nominationNote: string }>,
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
