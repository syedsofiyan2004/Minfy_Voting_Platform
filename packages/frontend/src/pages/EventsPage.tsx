import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { EventRecord, EventStatus } from '@eventvote/shared';
import { ArrowUpDown, ExternalLink, Lock, MoreHorizontal, Search, Trash2 } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatShortDate } from '@/lib/utils';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CreateEventDialog } from '@/components/events/CreateEventDialog';

type SortKey = 'title' | 'eventDate' | 'employeeCount' | 'pollCount' | 'status';

export function EventsPage() {
  const navigate = useNavigate();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | EventStatus>('all');
  const [sortKey, setSortKey] = useState<SortKey>('eventDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [createOpen, setCreateOpen] = useState(false);

  const loadEvents = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { events: list } = await api.listEvents();
      setEvents(list);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load events.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = events.filter((e) => {
      if (statusFilter !== 'all' && e.status !== statusFilter) return false;
      if (q && !e.title.toLowerCase().includes(q) && !e.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'title') cmp = a.title.localeCompare(b.title);
      else if (sortKey === 'eventDate') cmp = Date.parse(a.eventDate) - Date.parse(b.eventDate);
      else if (sortKey === 'employeeCount') cmp = a.employeeCount - b.employeeCount;
      else if (sortKey === 'pollCount') cmp = a.pollCount - b.pollCount;
      else if (sortKey === 'status') cmp = a.status.localeCompare(b.status);
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [events, search, statusFilter, sortKey, sortDir]);

  const handleCloseEvent = async (eventId: string) => {
    await api.updateEvent(eventId, { status: 'closed' });
    void loadEvents();
  };

  const handleDeleteDraft = async (eventId: string) => {
    await api.deleteEvent(eventId);
    void loadEvents();
  };

  return (
    <AppShell>
      <div className="space-y-6">
        {/* Header matching Reference Image 1 */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Events</h1>
            <p className="mt-1 text-sm text-slate-500">
              Manage employee events and their voting polls.
            </p>
          </div>
          <Button onClick={() => setCreateOpen(true)}>Create event</Button>
        </div>

        {/* Search & status filter row */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              placeholder="Search events..."
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            aria-label="Filter by status"
            className="h-9 sm:w-44 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 focus:border-[#1D6CF2] focus:outline-none"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | EventStatus)}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="closed">Closed</option>
          </select>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        {/* Events Table Card matching Reference Image 1 */}
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50/70 border-b border-slate-200 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('title')}
                      className="inline-flex items-center gap-1 hover:text-slate-800 cursor-pointer"
                    >
                      Event
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('eventDate')}
                      className="inline-flex items-center gap-1 hover:text-slate-800 cursor-pointer"
                    >
                      Event date
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('employeeCount')}
                      className="inline-flex items-center gap-1 hover:text-slate-800 cursor-pointer"
                    >
                      Employees
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('pollCount')}
                      className="inline-flex items-center gap-1 hover:text-slate-800 cursor-pointer"
                    >
                      Polls
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('status')}
                      className="inline-flex items-center gap-1 hover:text-slate-800 cursor-pointer"
                    >
                      Status
                      <ArrowUpDown className="h-3 w-3" />
                    </button>
                  </th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-slate-500">
                      Loading events...
                    </td>
                  </tr>
                ) : filteredEvents.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-slate-500">
                      No events found. Create an event to get started.
                    </td>
                  </tr>
                ) : (
                  filteredEvents.map((event) => (
                    <tr key={event.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="px-5 py-4 font-semibold text-slate-900">
                        <Link
                          to={`/events/${event.id}`}
                          className="hover:text-[#1D6CF2] transition-colors"
                        >
                          {event.title}
                        </Link>
                      </td>
                      <td className="px-5 py-4 text-slate-600">{formatShortDate(event.eventDate)}</td>
                      <td className="px-5 py-4 tabular-nums text-slate-700">{event.employeeCount}</td>
                      <td className="px-5 py-4 tabular-nums text-slate-700">{event.pollCount}</td>
                      <td className="px-5 py-4">
                        <StatusBadge status={event.status} />
                      </td>
                      <td className="px-5 py-4 text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="outline"
                              size="icon"
                              aria-label={`Actions for ${event.title}`}
                            >
                              <MoreHorizontal className="h-4 w-4 text-slate-600" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => navigate(`/events/${event.id}`)}>
                              <ExternalLink className="h-4 w-4" />
                              <span>Open event</span>
                            </DropdownMenuItem>
                            {event.status !== 'closed' && (
                              <DropdownMenuItem
                                onSelect={() => navigate(`/events/${event.id}/polls/new`)}
                              >
                                <span>Create poll</span>
                              </DropdownMenuItem>
                            )}
                            {event.status === 'active' && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() => void handleCloseEvent(event.id)}
                                  className="text-rose-600"
                                >
                                  <Lock className="h-4 w-4" />
                                  <span>Close event</span>
                                </DropdownMenuItem>
                              </>
                            )}
                            {event.status === 'draft' && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onSelect={() => void handleDeleteDraft(event.id)}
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
        </Card>
      </div>

      <CreateEventDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(created) => {
          navigate(`/events/${created.id}`);
        }}
      />
    </AppShell>
  );
}
