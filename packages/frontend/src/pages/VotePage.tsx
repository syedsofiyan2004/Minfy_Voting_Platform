import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { VoterPollView } from '@eventvote/shared';
import { Check, CheckCircle2, Clock, Lock, LogOut, ShieldAlert } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { buildAnswersPayload, MobileVoteCard } from '@/components/polls/MobileVoteCard';

export function VotePage() {
  const { pollId = '' } = useParams();
  const {
    user,
    authMode,
    loading: authLoading,
    devPersona,
    devPersonas,
    signInWithMicrosoft,
    selectDevPersona,
    signOut,
  } = useAuth();

  const [view, setView] = useState<VoterPollView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<{ votedAt: string } | null>(null);
  const [answers, setAnswers] = useState<
    Record<string, { selectedOptionIds: string[]; nominationNote: string }>
  >({});

  const loadPoll = useCallback(async () => {
    if (!user || !pollId) return;
    setLoading(true);
    setError(null);
    setSubmitError(null);
    setReceipt(null);
    setAnswers({});
    try {
      const data = await api.getVoterPoll(pollId);
      setView(data);
    } catch (err) {
      setView(null);
      setError(err instanceof ApiClientError ? err.message : 'Unable to load this poll.');
    } finally {
      setLoading(false);
    }
  }, [pollId, user]);

  useEffect(() => {
    if (user) {
      void loadPoll();
    }
  }, [loadPoll, user]);

  const handleSubmitVote = async () => {
    if (!view) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const payload = buildAnswersPayload(
        view.poll.questions,
        answers,
        view.eligibility.selfTargetQuestionIds
      );
      const res = await api.submitBallot(pollId, payload);
      setReceipt({ votedAt: res.votedAt });
    } catch (err) {
      setSubmitError(err instanceof ApiClientError ? err.message : 'Unable to submit your vote.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8FB] flex flex-col justify-between px-4 py-8">
      <div className="w-full max-w-[420px] mx-auto space-y-5">
        {/* Minimal brand header (no management portal links) */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-[#1D6CF2] text-white">
              <Check className="h-3.5 w-3.5 stroke-[3]" />
            </span>
            <span className="text-sm font-semibold text-slate-900">EventVote</span>
          </div>

          {user && (
            <button
              type="button"
              onClick={signOut}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign out</span>
            </button>
          )}
        </div>

        {/* Isolated local dev voter identity switcher (never rendered in production) */}
        {authMode === 'dev' && devPersonas.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/90 p-3 space-y-2">
            <p className="text-[11px] font-medium text-amber-900">
              Local Dev Auth — test voter identity:
            </p>
            <div className="flex flex-wrap gap-1.5">
              {devPersonas
                .filter((p) => p.role === 'employee')
                .map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => void selectDevPersona(p.key)}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium border cursor-pointer ${
                      devPersona === p.key
                        ? 'bg-[#1D6CF2] text-white border-[#1D6CF2]'
                        : 'bg-white text-slate-700 border-amber-200 hover:bg-amber-100/50'
                    }`}
                  >
                    {p.displayName}
                  </button>
                ))}
            </div>
          </div>
        )}

        {/* 1. Sign-in gate */}
        {authLoading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Verifying corporate session...
          </div>
        ) : !user ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-7 shadow-xs text-center space-y-5">
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">
                Sign in to vote
              </h1>
              <p className="text-sm text-slate-500">
                Use your corporate Microsoft account so we can verify your eligibility and ensure one
                ballot per employee. You will return directly to this poll.
              </p>
            </div>
            <Button
              size="lg"
              className="w-full"
              onClick={() => void signInWithMicrosoft(`/vote/${pollId}`)}
            >
              Sign in with Corporate Microsoft SSO
            </Button>
          </div>
        ) : loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Loading poll...
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-7 text-center space-y-3">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <ShieldAlert className="h-5 w-5" />
            </div>
            <h1 className="text-base font-semibold text-slate-900">Poll unavailable</h1>
            <p className="text-sm text-slate-600">{error}</p>
          </div>
        ) : receipt || view?.eligibility.alreadyVoted ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-7 text-center space-y-3 shadow-xs">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h1 className="text-lg font-semibold text-slate-900">Vote recorded</h1>
            <p className="text-sm text-slate-600">
              Thank you, <span className="font-medium text-slate-900">{view?.eligibility.employeeName ?? user.displayName}</span>.
              Your ballot for <span className="font-medium text-slate-900">{view?.poll.title}</span> has
              been securely recorded and separated from your identity.
            </p>
            {(receipt?.votedAt ?? view?.eligibility.votedAt) && (
              <p className="text-xs text-slate-400">
                Recorded on {formatDateTime((receipt?.votedAt ?? view?.eligibility.votedAt)!)}
              </p>
            )}
          </div>
        ) : view && !view.eligibility.eligible ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-7 text-center space-y-3 shadow-xs">
            <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-600">
              {view.eligibility.reason === 'DEADLINE_PASSED' ? (
                <Clock className="h-5 w-5" />
              ) : view.eligibility.reason === 'NOT_ON_LIST' ? (
                <ShieldAlert className="h-5 w-5 text-rose-600" />
              ) : (
                <Lock className="h-5 w-5" />
              )}
            </div>
            <h1 className="text-base font-semibold text-slate-900">
              {view.eligibility.reason === 'NOT_ON_LIST'
                ? 'Not eligible for this event'
                : view.eligibility.reason === 'DEADLINE_PASSED'
                  ? 'Voting deadline passed'
                  : view.eligibility.reason === 'POLL_NOT_PUBLISHED'
                    ? 'Poll not yet open'
                    : 'Voting is closed'}
            </h1>
            <p className="text-sm text-slate-600">
              {view.eligibility.reason === 'NOT_ON_LIST'
                ? `Your corporate account (${user.corporateEmail ?? user.employeeId ?? user.displayName}) is not on the eligible employee list for ${view.poll.eventTitle}.`
                : view.eligibility.reason === 'DEADLINE_PASSED'
                  ? `Voting for "${view.poll.title}" closed on ${formatDateTime(view.poll.deadline)}.`
                  : view.eligibility.reason === 'POLL_NOT_PUBLISHED'
                    ? 'This poll has not been published by the event handler yet.'
                    : `"${view.poll.title}" is closed and no longer accepts votes.`}
            </p>
          </div>
        ) : view ? (
          <div className="space-y-3">
            <MobileVoteCard
              eventTitle={view.poll.eventTitle}
              pollTitle={view.poll.title}
              pollDescription={view.poll.description}
              deadline={view.poll.deadline}
              questions={view.poll.questions}
              answers={answers}
              onChangeAnswer={(qId, next) =>
                setAnswers((prev) => ({ ...prev, [qId]: next }))
              }
              selfOptionIds={view.eligibility.selfOptionIds}
              selfTargetQuestionIds={view.eligibility.selfTargetQuestionIds}
              onSubmit={() => void handleSubmitVote()}
              submitting={submitting}
              error={submitError}
            />
            <p className="text-center text-[11px] text-slate-400">
              Signed in as {user.corporateEmail ?? user.displayName} · One anonymous ballot per employee
            </p>
          </div>
        ) : null}
      </div>

      <footer className="mt-8 text-center text-[11px] text-slate-400">
        Internal Employee Voting · Secured with Corporate SSO
      </footer>
    </div>
  );
}
