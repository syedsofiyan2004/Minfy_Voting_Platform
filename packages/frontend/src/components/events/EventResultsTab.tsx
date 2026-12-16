import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PollRecord, PollResultsReport } from '@eventvote/shared';
import { ArrowRight, Bell, Download } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/badge';
import { ReminderDialog } from '@/components/polls/ReminderDialog';

interface EventResultsTabProps {
  eventId: string;
  polls: PollRecord[];
}

export function EventResultsTab({ eventId, polls }: EventResultsTabProps) {
  const [selectedPollId, setSelectedPollId] = useState<string>(() => polls[0]?.id ?? '');
  const [report, setReport] = useState<PollResultsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [remindOpen, setRemindOpen] = useState(false);

  useEffect(() => {
    if (!selectedPollId && polls[0]) {
      setSelectedPollId(polls[0].id);
    }
  }, [polls, selectedPollId]);

  const loadReport = async (pollId: string) => {
    if (!pollId) return;
    setLoading(true);
    try {
      const { report: next } = await api.getPollResults(eventId, pollId);
      setReport(next);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedPollId) {
      void loadReport(selectedPollId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, selectedPollId]);

  const handleExportCsv = async () => {
    if (!selectedPollId) return;
    const csv = await api.downloadPollResultsCsv(eventId, selectedPollId);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedPollId}-results.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (polls.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-slate-500">
          Create and publish a poll to view aggregate turnout and results here.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <label htmlFor="results-poll-select" className="text-sm font-medium text-slate-600">
            Poll:
          </label>
          <select
            id="results-poll-select"
            className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:border-[#1D6CF2] focus:outline-none"
            value={selectedPollId}
            onChange={(e) => setSelectedPollId(e.target.value)}
          >
            {polls.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title} ({p.status})
              </option>
            ))}
          </select>
        </div>

        {selectedPollId && (
          <Button variant="outline" size="sm" asChild>
            <Link to={`/events/${eventId}/polls/${selectedPollId}/results`}>
              Full results & delivery log
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        )}
      </div>

      {loading || !report ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-slate-500">
            Loading aggregate results...
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="flex-row items-start justify-between space-y-0">
            <div>
              <CardTitle className="text-lg">{report.pollTitle}</CardTitle>
              <CardDescription>
                Aggregate results only. Individual employee selections are never exposed.
              </CardDescription>
            </div>
            <StatusBadge status={report.pollStatus} />
          </CardHeader>

          <CardContent className="space-y-6">
            {/* 4-metric KPI strip matching Image 2 */}
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 rounded-xl border border-slate-100 bg-slate-50/50 py-3">
              <div className="px-4 py-1.5">
                <div className="text-2xl font-bold tabular-nums text-slate-900">
                  {report.eligibleCount}
                </div>
                <div className="text-xs text-slate-500">Eligible voters</div>
              </div>
              <div className="px-4 py-1.5">
                <div className="text-2xl font-bold tabular-nums text-slate-900">
                  {report.ballotCount}
                </div>
                <div className="text-xs text-slate-500">Ballots</div>
              </div>
              <div className="px-4 py-1.5">
                <div className="text-2xl font-bold tabular-nums text-slate-900">
                  {report.turnoutPercent.toFixed(1)}%
                </div>
                <div className="text-xs text-slate-500">Turnout</div>
              </div>
              <div className="px-4 py-1.5">
                <div className="text-2xl font-bold tabular-nums text-slate-900">
                  {report.pendingCount}
                </div>
                <div className="text-xs text-slate-500">Pending</div>
              </div>
            </div>

            {/* Turnout progress bar */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-slate-800">Turnout</span>
                <span className="text-slate-500 tabular-nums">
                  {report.ballotCount} of {report.eligibleCount} ({report.turnoutPercent.toFixed(1)}%)
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#1D6CF2] transition-all"
                  style={{ width: `${Math.min(100, report.turnoutPercent)}%` }}
                />
              </div>
            </div>

            {/* Question breakdown bars */}
            <div className="space-y-5">
              {report.questions.map((q) => {
                const maxCount = Math.max(1, ...q.options.map((o) => o.count));
                return (
                  <div key={q.questionId} className="space-y-3">
                    <h4 className="text-sm font-semibold text-slate-900">
                      {q.prompt}{' '}
                      <span className="font-normal text-slate-500">({q.totalResponses} ballots)</span>
                    </h4>
                    <div className="space-y-2.5">
                      {q.options.map((opt) => (
                        <div key={opt.optionId} className="grid grid-cols-[140px_1fr_44px] items-center gap-3 text-sm">
                          <span className="truncate text-slate-700">{opt.label}</span>
                          <div className="h-3.5 rounded-md bg-slate-100 overflow-hidden">
                            <div
                              className="h-full rounded-md bg-[#1D6CF2] transition-all"
                              style={{ width: `${opt.count > 0 ? Math.max(4, (opt.count / maxCount) * 100) : 0}%` }}
                            />
                          </div>
                          <span className="text-right font-semibold tabular-nums text-slate-900">
                            {opt.count}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-2">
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
          onDispatched={() => void loadReport(report.pollId)}
        />
      )}
    </div>
  );
}
