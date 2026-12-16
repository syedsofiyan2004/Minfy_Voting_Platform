import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { PollResultsReport } from '@eventvote/shared';
import { Copy, ExternalLink, Lock, Search } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatDateTime, formatRelativeTime } from '@/lib/utils';
import { useDocumentTitle } from '@/lib/hooks';
import { AppShell } from '@/components/layout/AppShell';
import { Alert } from '@/components/ui/alert';
import { Badge, StatusBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { BackLink, Breadcrumbs, PageHeader } from '@/components/ui/page-header';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/components/ui/toast';
import { reachableCounts, ReminderDialog } from '@/components/polls/ReminderDialog';
import { ResultsSummary, usePollCsvExport } from '@/components/polls/ResultsSummary';

const PENDING_PREVIEW = 8;

export function PollResultsPage() {
  const { eventId = '', pollId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const toast = useToast();
  const [report, setReport] = useState<PollResultsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [remindOpen, setRemindOpen] = useState(() => searchParams.get('remind') === '1');
  const [confirmClose, setConfirmClose] = useState(false);
  const [pendingSearch, setPendingSearch] = useState('');
  const [showAllPending, setShowAllPending] = useState(false);
  const exporter = usePollCsvExport(eventId, pollId);

  useDocumentTitle(report ? `Results · ${report.pollTitle}` : 'Poll results');

  const loadReport = useCallback(async () => {
    if (!eventId || !pollId) return;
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
    setLoading(true);
    void loadReport();
  }, [loadReport]);

  const voteLink = `${window.location.origin}/vote/${pollId}`;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(voteLink);
      toast({ title: 'Voting link copied' });
    } catch {
      toast({ title: 'Could not copy automatically', description: voteLink, variant: 'error' });
    }
  };

  const handleClosePoll = async () => {
    await api.closePoll(eventId, pollId);
    toast({ title: 'Poll closed', description: 'Employees can no longer vote.' });
    await loadReport();
  };

  const pendingVoters = useMemo(() => report?.pendingVoters ?? [], [report?.pendingVoters]);
  const filteredPending = useMemo(() => {
    const q = pendingSearch.trim().toLowerCase();
    if (!q) return pendingVoters;
    return pendingVoters.filter(
      (v) =>
        v.employeeName.toLowerCase().includes(q) ||
        (v.corporateEmail ?? '').toLowerCase().includes(q) ||
        (v.employeeId ?? '').toLowerCase().includes(q)
    );
  }, [pendingVoters, pendingSearch]);
  const visiblePending =
    showAllPending || pendingSearch ? filteredPending : filteredPending.slice(0, PENDING_PREVIEW);

  const channelRows = report
    ? ([
        ['WhatsApp', report.deliverySummary.byChannel.whatsapp],
        ['Microsoft Teams', report.deliverySummary.byChannel.teams],
      ] as const)
    : [];

  return (
    <AppShell>
      {loading ? (
        <LoadingRegion label="Loading poll results" className="space-y-6">
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-80 w-full" />
        </LoadingRegion>
      ) : error || !report ? (
        <div className="space-y-4">
          <BackLink to={`/events/${eventId}?tab=polls`}>Back to event</BackLink>
          <Alert
            variant="error"
            title="Results could not be loaded"
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setLoading(true);
                  void loadReport();
                }}
              >
                Try again
              </Button>
            }
          >
            {error ?? 'Results not available.'}
          </Alert>
        </div>
      ) : (
        <div className="max-w-3xl space-y-6">
          <div className="space-y-3">
            <Breadcrumbs
              items={[
                { label: 'Events', to: '/events' },
                { label: report.eventTitle, to: `/events/${eventId}?tab=polls` },
                { label: 'Poll results' },
              ]}
            />
            <PageHeader
              title={
                <span className="flex flex-wrap items-center gap-3">
                  Poll results
                  <StatusBadge status={report.pollStatus} />
                </span>
              }
              description={
                <>
                  {report.pollTitle} ·{' '}
                  {report.pollStatus === 'active' ? 'closes' : 'closed'} {formatDateTime(report.deadline)}
                  {report.pollStatus === 'active' && (
                    <span className="text-slate-600"> ({formatRelativeTime(report.deadline)})</span>
                  )}
                </>
              }
              actions={
                <>
                  <Button variant="outline" size="sm" onClick={() => void handleCopyLink()}>
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy vote link
                  </Button>
                  <Button variant="outline" size="sm" asChild>
                    <a href={`/vote/${pollId}`} target="_blank" rel="noreferrer noopener">
                      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      Voting page
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </Button>
                  {report.pollStatus === 'active' && (
                    <Button variant="outline" size="sm" onClick={() => setConfirmClose(true)}>
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      Close poll
                    </Button>
                  )}
                </>
              }
            />
          </div>

          <Card>
            <CardContent className="p-4 sm:p-6">
              <ResultsSummary
                report={report}
                onRemind={() => setRemindOpen(true)}
                onExport={() => void exporter.run()}
                exporting={exporter.exporting}
              />
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle as="h3" className="text-sm">
                  Notification delivery
                </CardTitle>
                <CardDescription className="text-xs">
                  Queue status across WhatsApp and Microsoft Teams.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <caption className="sr-only">Delivery counts by channel</caption>
                    <thead className="text-slate-600">
                      <tr className="border-b border-slate-100">
                        <th scope="col" className="py-1.5 pr-2 font-medium">Channel</th>
                        <th scope="col" className="px-1.5 py-1.5 text-right font-medium">Sent</th>
                        <th scope="col" className="px-1.5 py-1.5 text-right font-medium">Delivered</th>
                        <th scope="col" className="px-1.5 py-1.5 text-right font-medium">Skipped</th>
                        <th scope="col" className="py-1.5 pl-1.5 text-right font-medium">Failed</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums text-slate-800">
                      {channelRows.map(([name, s]) => (
                        <tr key={name} className="border-b border-slate-50 last:border-0">
                          <th scope="row" className="py-2 pr-2 font-medium text-slate-700">{name}</th>
                          <td className="px-1.5 py-2 text-right">{s.sent + s.queued}</td>
                          <td className="px-1.5 py-2 text-right">
                            {s.delivered}
                            {s.read > 0 && <span className="text-slate-600"> ({s.read} read)</span>}
                          </td>
                          <td className="px-1.5 py-2 text-right">{s.skipped}</td>
                          <td className="py-2 pl-1.5 text-right">{s.failed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[11px] text-slate-600">“Sent” includes messages still queued.</p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle as="h3" className="text-sm">
                  Scheduled reminders
                </CardTitle>
                <CardDescription className="text-xs">
                  Non-voters are re-verified right before dispatch.
                </CardDescription>
              </CardHeader>
              <CardContent className="text-xs">
                {report.scheduledReminders.length === 0 ? (
                  <p className="text-slate-600">No scheduled reminders for this poll.</p>
                ) : (
                  <ul className="space-y-2">
                    {report.scheduledReminders.map((rem) => (
                      <li key={rem.id} className="flex items-center justify-between gap-2">
                        <span className="text-slate-800">
                          {formatDateTime(rem.scheduledAt)} ({rem.channels.join(', ')})
                        </span>
                        <Badge variant={rem.status === 'dispatched' ? 'active' : 'info'}>{rem.status}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="gap-1 pb-3">
              <CardTitle as="h3" className="text-sm">
                Pending voters ({pendingVoters.length})
              </CardTitle>
              <CardDescription className="text-xs">
                Eligible employees who have not voted yet. This list is used for reminders only and is never
                linked to ballots.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {pendingVoters.length === 0 ? (
                <p className="text-sm text-emerald-800">All eligible employees have voted.</p>
              ) : (
                <>
                  {pendingVoters.length > PENDING_PREVIEW && (
                    <div className="relative sm:max-w-xs">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
                        aria-hidden="true"
                      />
                      <Input
                        type="search"
                        aria-label="Search pending voters"
                        placeholder="Search pending voters"
                        className="pl-9"
                        value={pendingSearch}
                        onChange={(e) => setPendingSearch(e.target.value)}
                      />
                    </div>
                  )}
                  <ul className="divide-y divide-slate-100 text-sm">
                    {visiblePending.map((voter) => {
                      const teamsReady = voter.teamsAuthorized && voter.hasEntraObjectId;
                      return (
                        <li
                          key={voter.employeeRecordId}
                          className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-900">{voter.employeeName}</p>
                            <p className="truncate text-xs text-slate-600">
                              {voter.corporateEmail ?? voter.employeeId}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Badge variant={voter.whatsappOptIn ? 'active' : 'draft'}>
                              WhatsApp {voter.whatsappOptIn ? 'opt-in' : 'no opt-in'}
                            </Badge>
                            <Badge variant={teamsReady ? 'active' : 'draft'}>
                              Teams {teamsReady ? 'ready' : 'unavailable'}
                            </Badge>
                          </div>
                        </li>
                      );
                    })}
                    {visiblePending.length === 0 && (
                      <li className="py-4 text-center text-slate-600">No pending voters match your search.</li>
                    )}
                  </ul>
                  {!pendingSearch && filteredPending.length > PENDING_PREVIEW && (
                    <Button variant="ghost" size="sm" onClick={() => setShowAllPending((v) => !v)}>
                      {showAllPending
                        ? 'Show fewer'
                        : `Show all ${filteredPending.length} pending voters`}
                    </Button>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {report && (
        <>
          <ReminderDialog
            open={remindOpen}
            onOpenChange={setRemindOpen}
            eventId={eventId}
            pollId={report.pollId}
            pollTitle={report.pollTitle}
            pollDeadline={report.deadline}
            pendingCount={report.pendingCount}
            reachable={reachableCounts(report.pendingVoters)}
            onDispatched={() => void loadReport()}
          />
          <ConfirmDialog
            open={confirmClose}
            onOpenChange={setConfirmClose}
            title="Close this poll?"
            description="Employees will no longer be able to vote. Results stay available. This cannot be undone."
            confirmLabel="Close poll"
            variant="destructive"
            onConfirm={handleClosePoll}
          />
        </>
      )}
    </AppShell>
  );
}
