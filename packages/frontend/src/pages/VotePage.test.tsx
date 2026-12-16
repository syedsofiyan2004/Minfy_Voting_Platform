import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MobileVoteCard } from '@/components/polls/MobileVoteCard';
import type { PollQuestion } from '@eventvote/shared';

const sampleQuestions: PollQuestion[] = [
  {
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
  },
];

describe('MobileVoteCard', () => {
  it('renders nominee descriptions, disables self-voting option, and submits selected candidate cleanly', () => {
    const onSubmit = vi.fn();
    function Wrapper() {
      const [answers, setAnswers] = React.useState<
        Record<string, { selectedOptionIds: string[]; nominationNote: string }>
      >({});
      return (
        <MobileVoteCard
          eventTitle="Annual Town Hall"
          pollTitle="Employee of the Year"
          deadline="2026-12-20T18:00:00.000Z"
          questions={sampleQuestions}
          answers={answers}
          onChangeAnswer={(qId, next) => setAnswers((prev) => ({ ...prev, [qId]: next }))}
          selfOptionIds={['opt-a']}
          onSubmit={onSubmit}
        />
      );
    }

    render(<Wrapper />);

    const selfButton = screen.getByRole('button', { name: /Employee A/i });
    expect(selfButton).toBeDisabled();
    expect(screen.getByText(/self-vote disabled/i)).toBeInTheDocument();
    expect(screen.getByText('Led zero-downtime platform rollout')).toBeInTheDocument();

    const submitButton = screen.getByRole('button', { name: /Submit vote/i });
    expect(submitButton).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /Employee B/i }));
    expect(submitButton).toBeEnabled();

    fireEvent.click(submitButton);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
