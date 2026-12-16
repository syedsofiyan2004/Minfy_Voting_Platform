import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { EventRecord, PollRecord } from '@eventvote/shared';
import {
  BarChart3,
  Copy,
  ExternalLink,
  ListChecks,
  Lock,
  MoreHorizontal,
  Pencil,
  Send,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface EventPollsTabProps {
  event: EventRecord;
  polls: PollRecord[];
  onRefresh: () => void;
}

type PendingAction = { kind: 'close' | 'delete'; poll: PollRecord } | null;

export function EventPollsTab({ event, polls, onRefresh }: EventPollsTabProps) {
  const navigate = useNavigate();
  const toast = useToast();
  const [pending, setPending] = useState<PendingAction>(null);

  const copyVoteLink = async (poll: PollRecord) => {
    const link = `${window.location.origin}/vote/${poll.id}`;
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: 'Voting link copied', description: poll.title });
    } catch {
      toast({ title: 'Could not copy automatically', description: link, variant: 'error' });
    }
  };

  const runPending = async () => {
    if (!pending) return;
    if (pending.kind === 'close') {
      await api.closePoll(event.id, pending.poll.id);
      toast({ title: 'Poll closed', description: pending.poll.title });
    } else {
      await api.deleteDraftPoll(event.id, pending.poll.id);
      toast({ title: 'Draft deleted', description: pending.poll.title });
    }
    onRefresh();
  };

  const pollLink = (poll: PollRecord) =>
    poll.status === 'draft'
      ? `/events/${event.id}/polls/${poll.id}/edit`
      : `/events/${event.id}/polls/${poll.id}/results`;

  const renderActions = (poll: PollRecord) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label={`Actions for ${poll.title}`}>
          <MoreHorizontal className="h-4 w-4 text-slate-600" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {poll.status !== 'draft' && (
          <DropdownMenuItem onSelect={() => navigate(`/events/${event.id}/polls/${poll.id}/results`)}>
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            <span>View results</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => navigate(`/events/${event.id}/polls/${poll.id}/edit`)}>
          <Pencil className="h-4 w-4" aria-hidden="true" />
          <span>{poll.status === 'draft' ? 'Edit & publish' : 'Settings & preview'}</span>
        </DropdownMenuItem>
        {poll.status !== 'draft' && (
          <>
            <DropdownMenuItem onSelect={() => void copyVoteLink(poll)}>
              <Copy className="h-4 w-4" aria-hidden="true" />
              <span>Copy voting link</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => window.open(`/vote/${poll.id}`, '_blank', 'noopener')}>
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
              <span>Open voting page</span>
            </DropdownMenuItem>
          </>
        )}
        {poll.status === 'active' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => navigate(`/events/${event.id}/polls/${poll.id}/results?remind=1`)}
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>Remind pending voters</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => setPending({ kind: 'close', poll })}
              className="text-rose-700"
            >
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>Close poll</span>
            </DropdownMenuItem>
          </>
        )}
        {poll.status === 'draft' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => setPending({ kind: 'delete', poll })}
              className="text-rose-700"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Delete draft</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const createPollButton =
    event.status !== 'closed' ? (
      <Button onClick={() => navigate(`/events/${event.id}/polls/new`)}>Create poll</Button>
    ) : null;

  return (
    <Card>
      <CardHeader className="gap-3 pb-4 sm:flex-row sm:items-start sm:justify-between sm:space-y-0">
        <div>
          <CardTitle>Polls</CardTitle>
          <CardDescription className="mt-1">Create and manage voting polls for this event.</CardDescription>
        </div>
        {polls.length > 0 && createPollButton}
      </CardHeader>

      <CardContent className="space-y-3">
        {polls.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50/50">
            <EmptyState
              icon={<ListChecks className="h-5 w-5" aria-hidden="true" />}
              title="No polls yet"
              description={
                event.status === 'closed'
                  ? 'This event is closed, so new polls cannot be created.'
                  : 'Ask one question or several, then choose how employees are notified.'
              }
              action={createPollButton}
            />
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-slate-200">
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Polls in this event</caption>
                <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-medium">Poll</th>
                    <th scope="col" className="px-4 py-3 font-medium">Status</th>
                    <th scope="col" className="px-4 py-3 font-medium">Submissions</th>
                    <th scope="col" className="px-4 py-3 font-medium">Deadline</th>
                    <th scope="col" className="px-4 py-3 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {polls.map((poll) => (
                    <tr key={poll.id} className="transition-colors hover:bg-slate-50/60">
                      <th scope="row" className="px-4 py-3.5 font-medium text-slate-900">
                        <Link to={pollLink(poll)} className="rounded transition-colors hover:text-brand-strong">
                          {poll.title}
                        </Link>
                      </th>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={poll.status} />
                      </td>
                      <td className="px-4 py-3.5 tabular-nums text-slate-700">
                        {poll.submissionCount} / {event.employeeCount}
                      </td>
                      <td className="px-4 py-3.5 text-slate-700">{formatDateTime(poll.deadline)}</td>
                      <td className="px-4 py-3.5 text-right">{renderActions(poll)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="divide-y divide-slate-100 md:hidden">
              {polls.map((poll) => (
                <li key={poll.id} className="flex items-start justify-between gap-3 p-4">
                  <div className="min-w-0 space-y-1.5">
                    <Link
                      to={pollLink(poll)}
                      className="block truncate text-[15px] font-semibold text-slate-900 hover:text-brand-strong"
                    >
                      {poll.title}
                    </Link>
                    <p className="text-xs text-slate-600">
                      {poll.submissionCount} / {event.employeeCount} voted · closes{' '}
                      {formatDateTime(poll.deadline)}
                    </p>
                    <StatusBadge status={poll.status} />
                  </div>
                  {renderActions(poll)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={pending?.kind === 'close'}
        onOpenChange={(o) => !o && setPending(null)}
        title={`Close “${pending?.poll.title ?? ''}”?`}
        description="Employees will no longer be able to vote. Results stay available. This cannot be undone."
        confirmLabel="Close poll"
        variant="destructive"
        onConfirm={runPending}
      />
      <ConfirmDialog
        open={pending?.kind === 'delete'}
        onOpenChange={(o) => !o && setPending(null)}
        title={`Delete draft “${pending?.poll.title ?? ''}”?`}
        description="This permanently removes the draft poll. Published polls cannot be deleted."
        confirmLabel="Delete draft"
        variant="destructive"
        onConfirm={runPending}
      />
    </Card>
  );
}
