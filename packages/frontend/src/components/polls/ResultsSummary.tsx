import React, { useState } from 'react';
import type { PollResultsReport } from '@eventvote/shared';
import { Bell, Download, MessageSquare } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { downloadTextFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { ProgressBar } from '@/components/ui/progress';
import { useToast } from '@/components/ui/toast';

/** CSV export with busy state and visible failure feedback. */
export function usePollCsvExport(eventId: string, pollId: string) {
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const run = async () => {
    setExporting(true);
    try {
      const csv = await api.downloadPollResultsCsv(eventId, pollId);
      downloadTextFile(`${pollId}-results.csv`, csv);
      toast({ title: 'Results exported', description: 'Aggregate counts only, no individual choices.' });
    } catch (err) {
      toast({
        title: 'Export failed',
        description: err instanceof ApiClientError ? err.message : 'Please try again.',
        variant: 'error',
      });
    } finally {
      setExporting(false);
    }
  };
  return { exporting, run };
}

function Kpi({ value, label }: { value: React.ReactNode; label: string }) {
  return (
    <div className="flex flex-col px-4 first:pl-0 last:pr-0 max-sm:px-0">
      <dt className="order-2 mt-0.5 text-xs text-slate-600">{label}</dt>
      <dd className="order-1 text-2xl font-bold tabular-nums text-slate-900 sm:text-3xl">{value}</dd>
    </div>
  );
}

interface ResultsSummaryProps {
  report: PollResultsReport;
  onRemind: () => void;
  onExport: () => void;
  exporting: boolean;
  /** Show the poll question as heading (full page) or omit (tab already shows the poll title). */
  showHeading?: boolean;
}

export function ResultsSummary({ report, onRemind, onExport, exporting, showHeading = true }: ResultsSummaryProps) {
  const singleQuestion = report.questions.length === 1;
  return (
    <div className="space-y-6">
      {showHeading && (
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {singleQuestion ? report.questions[0]!.prompt : report.pollTitle}
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            Aggregate results only. Individual choices are never shown.
          </p>
        </div>
      )}

      <dl className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4 sm:gap-0 sm:divide-x sm:divide-slate-200">
        <Kpi value={report.eligibleCount} label="Eligible voters" />
        <Kpi value={report.ballotCount} label="Ballots" />
        <Kpi value={`${report.turnoutPercent.toFixed(1)}%`} label="Turnout" />
        <Kpi value={report.pendingCount} label="Pending" />
      </dl>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="font-semibold text-slate-800">Turnout</span>
          <span className="tabular-nums text-slate-600">
            {report.ballotCount} of {report.eligibleCount} ({report.turnoutPercent.toFixed(1)}%)
          </span>
        </div>
        <ProgressBar value={report.turnoutPercent} label="Turnout" className="h-3" />
      </div>

      <div className="space-y-7 border-t border-slate-100 pt-5">
        {report.questions.map((question) => {
          const denominator = Math.max(1, question.totalResponses);
          const maxVotes = Math.max(1, ...question.options.map((o) => o.count));
          return (
            <section key={question.questionId} className="space-y-3.5" aria-label={question.prompt}>
              <h3 className="text-base font-semibold text-slate-900">
                {singleQuestion
                  ? `Results (${report.ballotCount} ballots)`
                  : `${question.prompt} (${question.totalResponses} ballots)`}
              </h3>

              <ul className="space-y-3">
                {question.options.map((opt) => {
                  const pct = Math.round((opt.count / denominator) * 100);
                  return (
                    <li
                      key={opt.optionId}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 text-sm sm:grid-cols-[minmax(0,11rem)_1fr_5rem] sm:gap-y-0"
                    >
                      <span className="truncate font-medium text-slate-800" title={opt.label}>
                        {opt.label}
                      </span>
                      <span className="text-right font-semibold tabular-nums text-slate-900 sm:order-3">
                        {opt.count}
                        <span className="ml-1 text-xs font-normal text-slate-600">({pct}%)</span>
                      </span>
                      <div
                        aria-hidden="true"
                        className="col-span-2 h-4 overflow-hidden rounded-md bg-slate-100 sm:col-span-1 sm:order-2"
                      >
                        <div
                          className="h-full rounded-md bg-brand transition-[width] duration-300"
                          style={{
                            width: `${opt.count > 0 ? Math.max(4, (opt.count / maxVotes) * 100) : 0}%`,
                          }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>

              {question.nominationNotes.length > 0 && (
                <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50/70 p-4">
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    Anonymous nomination notes ({question.nominationNotes.length})
                  </p>
                  <ul className="space-y-1.5 text-sm text-slate-800">
                    {question.nominationNotes.map((note, idx) => (
                      <li key={idx} className="rounded-lg border border-slate-100 bg-white px-3 py-2">
                        “{note}”
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          );
        })}
      </div>

      <div className="flex flex-col gap-2.5 pt-1 sm:flex-row sm:flex-wrap sm:items-center">
        {report.pollStatus === 'active' && (
          <Button onClick={onRemind} disabled={report.pendingCount === 0}>
            <Bell className="h-4 w-4" aria-hidden="true" />
            Remind pending voters
          </Button>
        )}
        <Button variant="outline" onClick={onExport} loading={exporting}>
          {!exporting && <Download className="h-4 w-4" aria-hidden="true" />}
          Export CSV
        </Button>
        {report.pollStatus === 'active' && report.pendingCount === 0 && (
          <span className="text-xs text-slate-600">Everyone eligible has voted.</span>
        )}
      </div>
    </div>
  );
}
