import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { EventRecord, EventStatus } from '@eventvote/shared';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarPlus,
  ExternalLink,
  Lock,
  MoreHorizontal,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatShortDate, pluralize } from '@/lib/utils';
import { useDocumentTitle } from '@/lib/hooks';
import { AppShell } from '@/components/layout/AppShell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input, NativeSelect } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { LoadingRegion, TableSkeleton } from '@/components/ui/skeleton';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CreateEventDialog } from '@/components/events/CreateEventDialog';

type SortKey = 'title' | 'eventDate' | 'employeeCount' | 'pollCount' | 'status';
type PendingAction = { kind: 'close' | 'delete'; event: EventRecord } | null;

function SortableHeader({
  label,
  sortKey,
  activeKey,
  dir,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  activeKey: SortKey;
  dir: 'asc' | 'desc';
  onSort: (key: SortKey) => void;
}) {
  const active = sortKey === activeKey;
  const Icon = !active ? ArrowUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      className="px-5 py-3 font-medium"
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className="inline-flex items-center gap-1 rounded hover:text-slate-900"
      >
        {label}
        <Icon className={active ? 'h-3 w-3 text-brand-strong' : 'h-3 w-3'} aria-hidden="true" />
      </button>
    </th>
  );
}

function EventActionsMenu({
  event,
  onClose,
  onDelete,
}: {
  event: EventRecord;
  onClose: (e: EventRecord) => void;
  onDelete: (e: EventRecord) => void;
}) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label={`Actions for ${event.title}`}>
          <MoreHorizontal className="h-4 w-4 text-slate-600" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => navigate(`/events/${event.id}`)}>
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          <span>Open event</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate(`/events/${event.id}?tab=employees`)}>
          <Upload className="h-4 w-4" aria-hidden="true" />
          <span>Manage employees</span>
        </DropdownMenuItem>
        {event.status !== 'closed' && (
          <DropdownMenuItem onSelect={() => navigate(`/events/${event.id}/polls/new`)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Create poll</span>
          </DropdownMenuItem>
        )}
        {event.status === 'active' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onClose(event)} className="text-rose-700">
              <Lock className="h-4 w-4" aria-hidden="true" />
              <span>Close event</span>
            </DropdownMenuItem>
          </>
        )}
        {event.status === 'draft' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onDelete(event)} className="text-rose-700">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span>Delete draft</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function EventsPage() {
  useDocumentTitle('Events');
  const navigate = useNavigate();
  const toast = useToast();
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | EventStatus>('all');
  const [sortKey, setSortKey] = useState<SortKey>('eventDate');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [createOpen, setCreateOpen] = useState(false);
  const [pending, setPending] = useState<PendingAction>(null);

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

  const filtersActive = search.trim() !== '' || statusFilter !== 'all';

  const runPending = async () => {
    if (!pending) return;
    const { kind, event } = pending;
    if (kind === 'close') {
      await api.updateEvent(event.id, { status: 'closed' });
      toast({ title: 'Event closed', description: `“${event.title}” and its active polls are now closed.` });
    } else {
      await api.deleteEvent(event.id);
      toast({ title: 'Draft deleted', description: `“${event.title}” was removed.` });
    }
    void loadEvents();
  };

  const emptyState = filtersActive ? (
    <EmptyState
      icon={<Search className="h-5 w-5" aria-hidden="true" />}
      title="No events match your filters"
      description="Try a different search term or status."
      action={
        <Button
          variant="outline"
          onClick={() => {
            setSearch('');
            setStatusFilter('all');
          }}
        >
          Clear filters
        </Button>
      }
    />
  ) : (
    <EmptyState
      icon={<CalendarPlus className="h-5 w-5" aria-hidden="true" />}
      title="Create your first event"
      description="An event holds one employee list and any number of polls. Start by giving it a name and closing time."
      action={<Button onClick={() => setCreateOpen(true)}>Create event</Button>}
    />
  );

  return (
    <AppShell>
      <div className="space-y-6">
        <PageHeader
          title="Events"
          description="Manage employee events and their voting polls."
          actions={<Button onClick={() => setCreateOpen(true)}>Create event</Button>}
        />

        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            />
            <Input
              type="search"
              aria-label="Search events"
              placeholder="Search events..."
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <NativeSelect
            aria-label="Filter by status"
            className="sm:w-44"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | EventStatus)}
          >
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="draft">Draft</option>
            <option value="closed">Closed</option>
          </NativeSelect>
        </div>

        {error && (
          <Alert
            variant="error"
            title="Events could not be loaded"
            action={
              <Button variant="outline" size="sm" onClick={() => void loadEvents()}>
                Try again
              </Button>
            }
          >
            {error}
          </Alert>
        )}

        <Card className="overflow-hidden">
          {loading ? (
            <LoadingRegion label="Loading events">
              <TableSkeleton rows={4} cols={5} />
            </LoadingRegion>
          ) : error ? (
            <EmptyState title="Nothing to show yet" description="Resolve the error above and try again." />
          ) : filteredEvents.length === 0 ? (
            emptyState
          ) : (
            <>
              {/* Desktop / tablet table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">
                    Events, {pluralize(filteredEvents.length, 'result')}. Sorted by {sortKey} {sortDir}ending.
                  </caption>
                  <thead className="border-b border-slate-200 bg-slate-50 text-xs text-slate-600">
                    <tr>
                      <SortableHeader label="Event" sortKey="title" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                      <SortableHeader label="Event date" sortKey="eventDate" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                      <SortableHeader label="Employees" sortKey="employeeCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                      <SortableHeader label="Polls" sortKey="pollCount" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                      <SortableHeader label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={toggleSort} />
                      <th scope="col" className="px-5 py-3 text-right font-medium">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredEvents.map((event) => (
                      <tr
                        key={event.id}
                        className="cursor-pointer transition-colors hover:bg-slate-50/80"
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('a,button,[role="menuitem"]')) return;
                          navigate(`/events/${event.id}`);
                        }}
                      >
                        <th scope="row" className="px-5 py-4 font-semibold text-slate-900">
                          <Link
                            to={`/events/${event.id}`}
                            className="rounded transition-colors hover:text-brand-strong"
                          >
                            {event.title}
                          </Link>
                        </th>
                        <td className="px-5 py-4 text-slate-700">{formatShortDate(event.eventDate)}</td>
                        <td className="px-5 py-4 tabular-nums text-slate-700">{event.employeeCount}</td>
                        <td className="px-5 py-4 tabular-nums text-slate-700">{event.pollCount}</td>
                        <td className="px-5 py-4">
                          <StatusBadge status={event.status} />
                        </td>
                        <td className="px-5 py-4 text-right">
                          <EventActionsMenu
                            event={event}
                            onClose={(ev) => setPending({ kind: 'close', event: ev })}
                            onDelete={(ev) => setPending({ kind: 'delete', event: ev })}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile card list */}
              <ul className="divide-y divide-slate-100 md:hidden">
                {filteredEvents.map((event) => (
                  <li key={event.id} className="flex items-start justify-between gap-3 p-4">
                    <div className="min-w-0 space-y-1.5">
                      <Link
                        to={`/events/${event.id}`}
                        className="block truncate py-1 text-[15px] font-semibold text-slate-900 hover:text-brand-strong"
                      >
                        {event.title}
                      </Link>
                      <p className="text-xs text-slate-600">
                        {formatShortDate(event.eventDate)} · {pluralize(event.employeeCount, 'employee')} ·{' '}
                        {pluralize(event.pollCount, 'poll')}
                      </p>
                      <StatusBadge status={event.status} />
                    </div>
                    <EventActionsMenu
                      event={event}
                      onClose={(ev) => setPending({ kind: 'close', event: ev })}
                      onDelete={(ev) => setPending({ kind: 'delete', event: ev })}
                    />
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        {!loading && !error && events.length > 0 && (
          <p className="text-xs text-slate-600" aria-live="polite">
            Showing {filteredEvents.length} of {pluralize(events.length, 'event')}
          </p>
        )}
      </div>

      <CreateEventDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(created) => {
          toast({ title: 'Event created', description: 'Next, add the employees who can vote.' });
          navigate(`/events/${created.id}?tab=employees`);
        }}
      />

      <ConfirmDialog
        open={pending?.kind === 'close'}
        onOpenChange={(o) => !o && setPending(null)}
        title={`Close “${pending?.event.title ?? ''}”?`}
        description="Closing the event immediately closes all of its active polls. Employees will no longer be able to vote and this cannot be undone."
        confirmLabel="Close event"
        variant="destructive"
        onConfirm={runPending}
      />
      <ConfirmDialog
        open={pending?.kind === 'delete'}
        onOpenChange={(o) => !o && setPending(null)}
        title={`Delete draft “${pending?.event.title ?? ''}”?`}
        description="This permanently removes the draft event, its employee list and any draft polls."
        confirmLabel="Delete draft"
        variant="destructive"
        onConfirm={runPending}
      />
    </AppShell>
  );
}
