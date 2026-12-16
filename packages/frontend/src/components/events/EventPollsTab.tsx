import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { EventRecord, PollRecord } from '@eventvote/shared';
import { BarChart3, Copy, ExternalLink, Lock, MoreHorizontal, Pencil, Send, Trash2 } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/badge';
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

export function EventPollsTab({ event, polls, onRefresh }: EventPollsTabProps) {
  const navigate = useNavigate();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const copyVoteLink = async (pollId: string) => {
    const link = `${window.location.origin}/vote/${pollId}`;
    await navigator.clipboard?.writeText(link).catch(() => undefined);
    setCopiedId(pollId);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleClosePoll = async (pollId: string) => {
    setError(null);
    try {
      await api.closePoll(event.id, pollId);
      onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to close poll.');
    }
  };

  const handleDeleteDraft = async (pollId: string) => {
    setError(null);
    try {
      await api.deleteDraftPoll(event.id, pollId);
      onRefresh();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to delete poll.');
    }
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
        <div>
          <CardTitle>Polls</CardTitle>
          <CardDescription>Create and manage voting polls for this event.</CardDescription>
        </div>
        {event.status !== 'closed' && (
          <Button onClick={() => navigate(`/events/${event.id}/polls/new`)}>Create poll</Button>
        )}
      </CardHeader>

      <CardContent className="space-y-3">
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border border-slate-200/90">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50/80 border-b border-slate-200 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Poll</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Submissions</th>
                <th className="px-4 py-3">Deadline</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {polls.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                    No polls created for this event yet.
                  </td>
                </tr>
              ) : (
                polls.map((poll) => (
                  <tr key={poll.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-4 py-3.5 font-medium text-slate-900">
                      <Link
                        to={
                          poll.status === 'draft'
                            ? `/events/${event.id}/polls/${poll.id}/edit`
                            : `/events/${event.id}/polls/${poll.id}/results`
                        }
                        className="hover:text-[#1D6CF2] transition-colors"
                      >
                        {poll.title}
                      </Link>
                      {copiedId === poll.id && (
                        <span className="ml-2 text-xs font-normal text-emerald-600">Link copied!</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5">
                      <StatusBadge status={poll.status} />
                    </td>
                    <td className="px-4 py-3.5 tabular-nums text-slate-700">
                      {poll.submissionCount} / {event.employeeCount}
                    </td>
                    <td className="px-4 py-3.5 text-slate-600">{formatDateTime(poll.deadline)}</td>
                    <td className="px-4 py-3.5 text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="icon" aria-label={`Actions for ${poll.title}`}>
                            <MoreHorizontal className="h-4 w-4 text-slate-600" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => navigate(`/events/${event.id}/polls/${poll.id}/results`)}
                          >
                            <BarChart3 className="h-4 w-4" />
                            <span>View results</span>
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => navigate(`/events/${event.id}/polls/${poll.id}/edit`)}
                          >
                            <Pencil className="h-4 w-4" />
                            <span>{poll.status === 'draft' ? 'Edit & publish' : 'Settings & preview'}</span>
                          </DropdownMenuItem>
                          {poll.status !== 'draft' && (
                            <>
                              <DropdownMenuItem onSelect={() => void copyVoteLink(poll.id)}>
                                <Copy className="h-4 w-4" />
                                <span>Copy voting link</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => window.open(`/vote/${poll.id}`, '_blank')}>
                                <ExternalLink className="h-4 w-4" />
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
                                <Send className="h-4 w-4" />
                                <span>Remind pending voters</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => void handleClosePoll(poll.id)}
                                className="text-rose-600"
                              >
                                <Lock className="h-4 w-4" />
                                <span>Close poll</span>
                              </DropdownMenuItem>
                            </>
                          )}
                          {poll.status === 'draft' && (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() => void handleDeleteDraft(poll.id)}
                                className="text-rose-600"
                              >
                                <Trash2 className="h-4 w-4" />
                                <span>Delete draft</span>
                              </DropdownMenuItem>
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
