import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PollRecord, PollResultsReport } from '@eventvote/shared';
import { ArrowRight, BarChart3 } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/input';
import { LoadingRegion, Skeleton } from '@/components/ui/skeleton';
import { reachableCounts, ReminderDialog } from '@/components/polls/ReminderDialog';
import { ResultsSummary, usePollCsvExport } from '@/components/polls/ResultsSummary';

interface EventResultsTabProps {
  eventId: string;
  polls: PollRecord[];
  onNavigateTab: (tab: 'polls') => void;
}

export function EventResultsTab({ eventId, polls, onNavigateTab }: EventResultsTabProps) {
  // Draft polls have no ballots yet, so only published and closed polls appear here.
  const resultPolls = useMemo(() => polls.filter((p) => p.status !== 'draft'), [polls]);
  const [selectedPollId, setSelectedPollId] = useState<string>(() => resultPolls[0]?.id ?? '');
  const [report, setReport] = useState<PollResultsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remindOpen, setRemindOpen] = useState(false);
  const exporter = usePollCsvExport(eventId, selectedPollId);

  useEffect(() => {
    if (resultPolls.length > 0 && !resultPolls.some((p) => p.id === selectedPollId)) {
      setSelectedPollId(resultPolls[0]!.id);
    }
  }, [resultPolls, selectedPollId]);

  const loadReport = useCallback(
    async (pollId: string) => {
      if (!pollId) return;
      setError(null);
      try {
        const { report: next } = await api.getPollResults(eventId, pollId);
        setReport(next);
      } catch (err) {
        setReport(null);
        setError(err instanceof ApiClientError ? err.message : 'Unable to load results.');
      }
    },
    [eventId]
  );

  useEffect(() => {
    setReport(null);
    if (selectedPollId) void loadReport(selectedPollId);
  }, [selectedPollId, loadReport]);

  if (resultPolls.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={<BarChart3 className="h-5 w-5" aria-hidden="true" />}
          title="No results yet"
          description="Results appear here once a poll is published. You will see turnout, aggregate counts and pending voters."
          action={
            <Button variant="outline" onClick={() => onNavigateTab('polls')}>
              Go to polls
            </Button>
          }
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <label htmlFor="results-poll-select" className="text-sm font-medium text-slate-700">
            Poll
          </label>
          <NativeSelect
            id="results-poll-select"
            className="min-w-0 sm:w-72"
            value={selectedPollId}
            onChange={(e) => setSelectedPollId(e.target.value)}
          >
            {resultPolls.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.status})
              </option>
            ))}
          </NativeSelect>
        </div>

        {selectedPollId && (
          <Button variant="outline" size="sm" asChild>
            <Link to={`/events/${eventId}/polls/${selectedPollId}/results`}>
              Full results &amp; delivery log
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Button>
        )}
      </div>

      {error ? (
        <Alert
          variant="error"
          title="Results could not be loaded"
          action={
            <Button variant="outline" size="sm" onClick={() => void loadReport(selectedPollId)}>
              Try again
            </Button>
          }
        >
          {error}
        </Alert>
      ) : !report ? (
        <Card>
          <CardContent className="p-5">
            <LoadingRegion label="Loading results" className="space-y-5">
              <Skeleton className="h-6 w-64" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-24 w-full" />
            </LoadingRegion>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div>
              <CardTitle className="text-lg">{report.pollTitle}</CardTitle>
              <CardDescription>
                Aggregate results only. Individual employee selections are never exposed.
              </CardDescription>
            </div>
            <StatusBadge status={report.pollStatus} />
          </CardHeader>
          <CardContent>
            <ResultsSummary
              report={report}
              showHeading={false}
              onRemind={() => setRemindOpen(true)}
              onExport={() => void exporter.run()}
              exporting={exporter.exporting}
            />
          </CardContent>
        </Card>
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
          reachable={reachableCounts(report.pendingVoters)}
          onDispatched={() => void loadReport(report.pollId)}
        />
      )}
    </div>
  );
}
