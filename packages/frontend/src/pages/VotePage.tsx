import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { VoterPollView } from '@eventvote/shared';
import { Check, CheckCircle2, Clock, Lock, LogOut, ShieldAlert } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn, formatDateTime } from '@/lib/utils';
import { useDocumentTitle } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { buildAnswersPayload, MobileVoteCard } from '@/components/polls/MobileVoteCard';

function StatusCard({
  icon,
  tone = 'neutral',
  title,
  children,
  action,
  headingRef,
}: {
  icon: React.ReactNode;
  tone?: 'neutral' | 'success' | 'danger';
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs sm:p-7">
      <div
        className={cn(
          'mx-auto flex h-11 w-11 items-center justify-center rounded-full',
          tone === 'success' && 'bg-emerald-50 text-emerald-600',
          tone === 'danger' && 'bg-rose-50 text-rose-600',
          tone === 'neutral' && 'bg-slate-100 text-slate-600'
        )}
      >
        {icon}
      </div>
      <h1 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-slate-900 focus:outline-none">
        {title}
      </h1>
      {children && <div className="text-sm leading-relaxed text-slate-700">{children}</div>}
      {action}
    </div>
  );
}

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
  const outcomeHeading = useRef<HTMLHeadingElement>(null);

  useDocumentTitle(view?.poll.eventTitle ? `Vote · ${view.poll.eventTitle}` : 'Vote');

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

  // Move focus to the outcome heading so screen-reader users hear the result of submitting.
  useEffect(() => {
    if (receipt) {
      window.scrollTo({ top: 0 });
      outcomeHeading.current?.focus();
    }
  }, [receipt]);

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
      if (err instanceof ApiClientError && err.status === 409) {
        // Poll closed or deadline passed while the form was open: show the accurate state.
        void loadPoll();
        return;
      }
      setSubmitError(err instanceof ApiClientError ? err.message : 'Unable to submit your vote. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const eligibility = view?.eligibility;
  const reason = eligibility?.reason;

  return (
    <div className="flex min-h-dvh flex-col justify-between bg-canvas px-4 pb-6 pt-6 sm:py-8">
      <main className="mx-auto w-full max-w-[420px] space-y-5">
        {/* Minimal brand header (no management portal links) */}
        <header className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="flex h-6 w-6 items-center justify-center rounded-md bg-brand text-white"
            >
              <Check className="h-3.5 w-3.5 stroke-[3]" />
            </span>
            <span className="text-sm font-semibold text-slate-900">EventVote</span>
          </div>

          {user && (
            <button
              type="button"
              onClick={signOut}
              className="inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-sm text-slate-700 hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" />
              <span>Sign out</span>
            </button>
          )}
        </header>

        {/* Isolated local dev voter identity switcher (never rendered in production) */}
        {authMode === 'dev' && devPersonas.length > 0 && (
          <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/90 p-3">
            <p className="text-xs font-medium text-amber-900">Local Dev Auth. Test voter identity:</p>
            <div className="flex flex-wrap gap-1.5">
              {devPersonas
                .filter((p) => p.role === 'employee')
                .map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    aria-pressed={devPersona === p.key}
                    onClick={() => void selectDevPersona(p.key)}
                    className={cn(
                      'min-h-9 rounded-md border px-2.5 py-1 text-xs font-medium',
                      devPersona === p.key
                        ? 'border-brand bg-brand text-white'
                        : 'border-amber-300 bg-white text-slate-800 hover:bg-amber-100/60'
                    )}
                  >
                    {p.displayName}
                  </button>
                ))}
            </div>
          </div>
        )}

        {authLoading || (user && loading && !view) ? (
          <LoadingRegion
            label={authLoading ? 'Verifying your corporate session' : 'Loading poll'}
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xs"
          >
            <Skeleton className="mx-auto h-6 w-48" />
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-12 w-full" />
          </LoadingRegion>
        ) : !user ? (
          <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs sm:p-7">
            <div className="space-y-1.5">
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">Sign in to vote</h1>
              <p className="text-sm text-slate-700">
                Use your corporate Microsoft account so we can verify your eligibility and ensure one ballot
                per employee. You will return directly to this poll.
              </p>
            </div>
            <Button size="lg" className="w-full" onClick={() => void signInWithMicrosoft(`/vote/${pollId}`)}>
              Sign in with Corporate Microsoft SSO
            </Button>
          </div>
        ) : error ? (
          <StatusCard
            tone="danger"
            icon={<ShieldAlert className="h-5 w-5" aria-hidden="true" />}
            title="Poll unavailable"
            action={
              <Button variant="outline" onClick={() => void loadPoll()}>
                Try again
              </Button>
            }
          >
            <p>{error}</p>
          </StatusCard>
        ) : receipt || eligibility?.alreadyVoted ? (
          <StatusCard
            tone="success"
            icon={<CheckCircle2 className="h-6 w-6" aria-hidden="true" />}
            title={receipt ? 'Vote recorded' : 'You have already voted'}
            headingRef={outcomeHeading}
          >
            <p role="status">
              {receipt ? 'Thank you' : 'Thanks'},{' '}
              <span className="font-medium text-slate-900">{eligibility?.employeeName ?? user.displayName}</span>.
              Your ballot for <span className="font-medium text-slate-900">{view?.poll.title}</span>{' '}
              {receipt ? 'has been securely recorded' : 'was recorded'} and kept separate from your identity.
              You do not need to do anything else.
            </p>
            {(receipt?.votedAt ?? eligibility?.votedAt) && (
              <p className="mt-2 text-xs text-slate-600">
                Recorded on {formatDateTime((receipt?.votedAt ?? eligibility?.votedAt)!)}
              </p>
            )}
          </StatusCard>
        ) : view && eligibility && !eligibility.eligible ? (
          <StatusCard
            tone={reason === 'NOT_ON_LIST' ? 'danger' : 'neutral'}
            icon={
              reason === 'DEADLINE_PASSED' ? (
                <Clock className="h-5 w-5" aria-hidden="true" />
              ) : reason === 'NOT_ON_LIST' ? (
                <ShieldAlert className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Lock className="h-5 w-5" aria-hidden="true" />
              )
            }
            title={
              reason === 'NOT_ON_LIST'
                ? 'Not eligible for this event'
                : reason === 'DEADLINE_PASSED'
                  ? 'Voting deadline passed'
                  : reason === 'POLL_NOT_PUBLISHED'
                    ? 'Poll not yet open'
                    : 'Voting is closed'
            }
          >
            <p>
              {reason === 'NOT_ON_LIST'
                ? `Your corporate account (${user.corporateEmail ?? user.employeeId ?? user.displayName}) is not on the eligible employee list for ${view.poll.eventTitle}. If you think this is a mistake, contact the event organiser.`
                : reason === 'DEADLINE_PASSED'
                  ? `Voting for “${view.poll.title}” closed on ${formatDateTime(view.poll.deadline)}.`
                  : reason === 'POLL_NOT_PUBLISHED'
                    ? 'This poll has not been published by the event handler yet. Please check back later.'
                    : `“${view.poll.title}” is closed and no longer accepts votes.`}
            </p>
          </StatusCard>
        ) : view ? (
          <div className="space-y-3">
            <MobileVoteCard
              eventTitle={view.poll.eventTitle}
              pollTitle={view.poll.title}
              pollDescription={view.poll.description}
              deadline={view.poll.deadline}
              questions={view.poll.questions}
              answers={answers}
              onChangeAnswer={(qId, next) => setAnswers((prev) => ({ ...prev, [qId]: next }))}
              selfOptionIds={view.eligibility.selfOptionIds}
              selfTargetQuestionIds={view.eligibility.selfTargetQuestionIds}
              onSubmit={() => void handleSubmitVote()}
              submitting={submitting}
              error={submitError}
            />
            <p className="text-center text-xs text-slate-600">
              Signed in as {user.corporateEmail ?? user.displayName}
            </p>
          </div>
        ) : null}
      </main>

      <footer className="mt-8 text-center text-xs text-slate-600">
        Internal Employee Voting · Secured with Corporate SSO
      </footer>
    </div>
  );
}
