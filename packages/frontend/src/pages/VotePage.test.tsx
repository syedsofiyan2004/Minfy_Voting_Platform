import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MobileVoteCard, buildAnswersPayload } from '@/components/polls/MobileVoteCard';
import type { PollQuestion } from '@eventvote/shared';

const single: PollQuestion = {
  id: 'q1',
  prompt: 'Who should receive the Employee of the Year award?',
  type: 'single_choice',
  allowNominationNote: true,
  options: [
    {
      id: 'opt-a',
      label: 'Employee A',
      description: 'Mentored new engineers across teams',
      linkedEmployeeRecordId: 'emp-a',
    },
    {
      id: 'opt-b',
      label: 'Employee B',
      description: 'Led zero-downtime platform rollout',
      linkedEmployeeRecordId: 'emp-b',
    },
    { id: 'opt-c', label: 'Employee C', linkedEmployeeRecordId: 'emp-c' },
  ],
};

const multi: PollQuestion = {
  id: 'q2',
  prompt: 'Pick your favourite lunch options',
  type: 'multiple_choice',
  maxSelections: 2,
  allowNominationNote: false,
  options: [
    { id: 'm1', label: 'Pizza' },
    { id: 'm2', label: 'Salad' },
    { id: 'm3', label: 'Sushi' },
  ],
};

type Answers = Record<string, { selectedOptionIds: string[]; nominationNote: string }>;

function renderCard(
  questions: PollQuestion[],
  props: Partial<React.ComponentProps<typeof MobileVoteCard>> = {}
) {
  const onSubmit = vi.fn();
  function Wrapper() {
    const [answers, setAnswers] = React.useState<Answers>({});
    return (
      <MobileVoteCard
        eventTitle="Annual Town Hall"
        pollTitle="Employee of the Year"
        deadline="2026-12-20T18:00:00.000Z"
        questions={questions}
        answers={answers}
        onChangeAnswer={(qId, next) => setAnswers((prev) => ({ ...prev, [qId]: next }))}
        onSubmit={onSubmit}
        {...props}
      />
    );
  }
  render(<Wrapper />);
  return { onSubmit };
}

describe('MobileVoteCard', () => {
  it('renders nominee descriptions, disables the self option, and submits a selected candidate', () => {
    const { onSubmit } = renderCard([single], { selfOptionIds: ['opt-a'] });

    expect(screen.getByRole('heading', { level: 1, name: 'Annual Town Hall' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Employee A/i })).toBeDisabled();
    expect(screen.getByText(/self-vote disabled/i)).toBeInTheDocument();
    expect(screen.getByText('Led zero-downtime platform rollout')).toBeInTheDocument();
    expect(screen.getByText(/final once submitted/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Employee B/i }));
    expect(screen.getByRole('radio', { name: /Employee B/i })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: /Submit vote/i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('explains what is missing instead of submitting an incomplete ballot', () => {
    const { onSubmit } = renderCard([single]);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Submit vote/i }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/choose an option/i);

    // The error clears once the question is answered.
    fireEvent.click(screen.getByRole('radio', { name: /Employee C/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('enforces maxSelections for multiple-choice questions', () => {
    renderCard([multi]);

    fireEvent.click(screen.getByRole('checkbox', { name: /Pizza/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Salad/i }));

    expect(screen.getByRole('checkbox', { name: /Sushi/i })).toBeDisabled();
    expect(screen.getByText(/maximum reached/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /Pizza/i }));
    expect(screen.getByRole('checkbox', { name: /Sushi/i })).toBeEnabled();
  });

  it('skips questions that target the voter and does not require an answer', () => {
    const { onSubmit } = renderCard([single, multi], { selfTargetQuestionIds: ['q1'] });

    expect(screen.getByText(/can’t answer it/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Sushi/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit vote/i }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('never submits from preview mode', () => {
    const { onSubmit } = renderCard([single], { previewMode: true });
    const button = screen.getByRole('button', { name: /preview/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('buildAnswersPayload', () => {
  it('omits self-targeted questions and trims optional notes', () => {
    const payload = buildAnswersPayload(
      [single, multi],
      {
        q1: { selectedOptionIds: ['opt-b'], nominationNote: '  great  ' },
        q2: { selectedOptionIds: ['m1'], nominationNote: 'ignored' },
      },
      []
    );
    expect(payload).toEqual([
      { questionId: 'q1', selectedOptionIds: ['opt-b'], nominationNote: 'great' },
      { questionId: 'q2', selectedOptionIds: ['m1'], nominationNote: undefined },
    ]);

    expect(
      buildAnswersPayload([single, multi], { q2: { selectedOptionIds: ['m1'], nominationNote: '' } }, ['q1'])
    ).toHaveLength(1);
  });
});
