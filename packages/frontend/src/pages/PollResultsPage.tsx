import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { PollResultsReport } from '@eventvote/shared';
import { ArrowLeft, Bell, Copy, Download, ExternalLink, Lock, MessageSquare } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { ReminderDialog } from '@/components/polls/ReminderDialog';

export function PollResultsPage() {
  const { eventId = '', pollId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const [report, setReport] = useState<PollResultsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [remindOpen, setRemindOpen] = useState(() => searchParams.get('remind') === '1');

  const loadReport = useCallback(async () => {
    if (!eventId || !pollId) return;
    setLoading(true);
    setError(null);
    try {
      const { report: next } = await api.getPollResults(eventId, pollId);
      setReport(next);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load poll results.');
    } finally {
      setLoading(false);
    }
  }, [eventId, pollId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const voteLink = `${window.location.origin}/vote/${pollId}`;

  const handleCopyLink = async () => {
    await navigator.clipboard?.writeText(voteLink).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleExportCsv = async () => {
    const csv = await api.downloadPollResultsCsv(eventId, pollId);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pollId}-results.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleClosePoll = async () => {
    await api.closePoll(eventId, pollId);
    void loadReport();
  };

  return (
    <AppShell>
      {loading ? (
        <div className="py-16 text-center text-sm text-slate-500">Loading poll results...</div>
      ) : error || !report ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {error ?? 'Results not available.'}
        </div>
      ) : (
        <div className="max-w-3xl space-y-6">
          {/* Header matching Reference Image 2 middle panel */}
          <div className="space-y-2">
            <Link
              to={`/events/${eventId}?tab=polls`}
              className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>{report.eventTitle}</span>
            </Link>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">Poll results</h1>
                <StatusBadge status={report.pollStatus} />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void handleCopyLink()}>
                  <Copy className="h-3.5 w-3.5" />
                  {copied ? 'Copied link' : 'Copy vote link'}
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <a href={`/vote/${pollId}`} target="_blank" rel="noreferrer">
                    <ExternalLink className="h-3.5 w-3.5" />
                    Voting page
                  </a>
                </Button>
                {report.pollStatus === 'active' && (
                  <Button variant="outline" size="sm" onClick={() => void handleClosePoll()}>
                    <Lock className="h-3.5 w-3.5" />
                    Close poll
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* Main Results Card matching Reference Image 2 */}
          <Card>
            <CardContent className="p-6 space-y-6">
              <div>
                <h2 className="text-lg font-semibold text-slate-900">
                  {report.questions.length === 1 ? report.questions[0]!.prompt : report.pollTitle}
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Deadline: {formatDateTime(report.deadline)} · Aggregate results only (individual choices
                  are hidden).
                </p>
              </div>

              {/* 4-column KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 sm:gap-0 sm:divide-x divide-slate-200 py-1">
                <div className="sm:pr-5">
                  <div className="text-2xl sm:text-3xl font-bold tabular-nums text-slate-900">
                    {report.eligibleCount}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">Eligible voters</div>
                </div>
                <div className="sm:px-5">
                  <div className="text-2xl sm:text-3xl font-bold tabular-nums text-slate-900">
                    {report.ballotCount}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">Ballots</div>
                </div>
                <div className="sm:px-5">
                  <div className="text-2xl sm:text-3xl font-bold tabular-nums text-slate-900">
                    {report.turnoutPercent.toFixed(1)}%
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">Turnout</div>
                </div>
                <div className="sm:pl-5">
                  <div className="text-2xl sm:text-3xl font-bold tabular-nums text-slate-900">
                    {report.pendingCount}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">Pending</div>
                </div>
              </div>

              {/* Turnout Progress Bar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-semibold text-slate-800">Turnout</span>
                  <span className="text-slate-500 tabular-nums">
                    {report.ballotCount} of {report.eligibleCount} ({report.turnoutPercent.toFixed(1)}%)
                  </span>
                </div>
                <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#1D6CF2] transition-all"
                    style={{ width: `${Math.min(100, report.turnoutPercent)}%` }}
                  />
                </div>
              </div>

              {/* Question option bars */}
              <div className="space-y-6 pt-2 border-t border-slate-100">
                {report.questions.map((question) => {
                  const maxVotes = Math.max(1, ...question.options.map((o) => o.count));
                  return (
                    <div key={question.questionId} className="space-y-3.5">
                      <h3 className="text-base font-semibold text-slate-900">
                        {report.questions.length > 1
                          ? `${question.prompt} (${question.totalResponses} ballots)`
                          : `Results (${report.ballotCount} ballots)`}
                      </h3>

                      <div className="space-y-3">
                        {question.options.map((opt) => (
                          <div
                            key={opt.optionId}
                            className="grid grid-cols-[130px_1fr_42px] sm:grid-cols-[170px_1fr_48px] items-center gap-3 text-sm"
                          >
                            <span className="truncate text-slate-700 font-medium">{opt.label}</span>
                            <div className="h-4 rounded-md bg-slate-100 overflow-hidden">
                              <div
                                className="h-full rounded-md bg-[#1D6CF2] transition-all"
                                style={{
                                  width: `${opt.count > 0 ? Math.max(4, (opt.count / maxVotes) * 100) : 0}%`,
                                }}
                              />
                            </div>
                            <span className="text-right font-semibold tabular-nums text-slate-900">
                              {opt.count}
                            </span>
                          </div>
                        ))}
                      </div>

                      {question.nominationNotes.length > 0 && (
                        <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50/70 p-4 space-y-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                            <MessageSquare className="h-3.5 w-3.5" />
                            Anonymous nomination notes ({question.nominationNotes.length})
                          </div>
                          <ul className="space-y-1.5 text-sm text-slate-700">
                            {question.nominationNotes.map((note, idx) => (
                              <li key={idx} className="rounded-lg bg-white border border-slate-100 px-3 py-2">
                                “{note}”
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Action buttons matching Reference Image 2 */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                {report.pollStatus === 'active' && (
                  <Button onClick={() => setRemindOpen(true)} disabled={report.pendingCount === 0}>
                    <Bell className="h-4 w-4" />
                    Remind pending voters
                  </Button>
                )}
                <Button variant="outline" onClick={() => void handleExportCsv()}>
                  <Download className="h-4 w-4" />
                  Export CSV
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Delivery status & Scheduled reminders summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Notification delivery tracking</CardTitle>
                <CardDescription className="text-xs">
                  Async queue statuses across WhatsApp and Microsoft Teams.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                <div className="flex justify-between gap-2 py-1 border-b border-slate-100">
                  <span className="text-slate-600">WhatsApp</span>
                  <span className="tabular-nums text-slate-800 text-right">
                    {report.deliverySummary.byChannel.whatsapp.delivered} delivered
                    {report.deliverySummary.byChannel.whatsapp.read > 0
                      ? ` (${report.deliverySummary.byChannel.whatsapp.read} read)`
                      : ''}
                    {report.deliverySummary.byChannel.whatsapp.sent > 0
                      ? ` · ${report.deliverySummary.byChannel.whatsapp.sent} sent`
                      : ''}
                    {report.deliverySummary.byChannel.whatsapp.queued > 0
                      ? ` · ${report.deliverySummary.byChannel.whatsapp.queued} queued`
                      : ''}{' '}
                    · {report.deliverySummary.byChannel.whatsapp.skipped} skipped ·{' '}
                    {report.deliverySummary.byChannel.whatsapp.failed} failed
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-1">
                  <span className="text-slate-600">Microsoft Teams</span>
                  <span className="tabular-nums text-slate-800 text-right">
                    {report.deliverySummary.byChannel.teams.delivered} delivered
                    {report.deliverySummary.byChannel.teams.sent > 0
                      ? ` · ${report.deliverySummary.byChannel.teams.sent} sent`
                      : ''}
                    {report.deliverySummary.byChannel.teams.queued > 0
                      ? ` · ${report.deliverySummary.byChannel.teams.queued} queued`
                      : ''}{' '}
                    · {report.deliverySummary.byChannel.teams.skipped} skipped ·{' '}
                    {report.deliverySummary.byChannel.teams.failed} failed
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm">Scheduled reminders</CardTitle>
                <CardDescription className="text-xs">
                  Non-voters are re-verified right before dispatch.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-xs">
                {report.scheduledReminders.length === 0 ? (
                  <p className="text-slate-500">No scheduled reminders for this poll.</p>
                ) : (
                  <ul className="space-y-1.5">
                    {report.scheduledReminders.map((rem) => (
                      <li key={rem.id} className="flex items-center justify-between">
                        <span className="text-slate-700">
                          {formatDateTime(rem.scheduledAt)} ({rem.channels.join(', ')})
                        </span>
                        <Badge variant={rem.status === 'dispatched' ? 'active' : 'info'}>
                          {rem.status}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Pending non-voters list (for reminders only — never linked to ballots) */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                Pending voters ({report.pendingVoters.length})
              </CardTitle>
              <CardDescription className="text-xs">
                Eligible employees who have not yet submitted a ballot.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {report.pendingVoters.length === 0 ? (
                <p className="text-sm text-emerald-700">All eligible employees have voted.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-sm">
                  {report.pendingVoters.map((voter) => (
                    <div key={voter.employeeRecordId} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900">{voter.employeeName}</div>
                        <div className="text-xs text-slate-500">
                          {voter.corporateEmail ?? voter.employeeId}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Badge variant={voter.whatsappOptIn ? 'active' : 'draft'}>
                          WA {voter.whatsappOptIn ? 'opt-in' : 'no opt-in'}
                        </Badge>
                        <Badge
                          variant={voter.teamsAuthorized && voter.hasEntraObjectId ? 'active' : 'draft'}
                        >
                          Teams {voter.teamsAuthorized && voter.hasEntraObjectId ? 'ready' : 'unavailable'}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {report && (
        <ReminderDialog
          open={remindOpen}
          onOpenChange={setRemindOpen}
          eventId={eventId}
          pollId={report.pollId}
          pollTitle={report.pollTitle}
          pollDeadline={report.deadline}
          pendingCount={report.pendingCount}
          onDispatched={() => void loadReport()}
        />
      )}
    </AppShell>
  );
}
