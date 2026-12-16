import React, { useCallback, useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { EmployeeRecord, EventRecord, PollRecord } from '@eventvote/shared';
import { Calendar, Users } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatShortDate, pluralize } from '@/lib/utils';
import { useDocumentTitle } from '@/lib/hooks';
import { AppShell } from '@/components/layout/AppShell';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/badge';
import { BackLink, PageHeader } from '@/components/ui/page-header';
import { PageSkeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EventOverviewTab } from '@/components/events/EventOverviewTab';
import { EventEmployeesTab } from '@/components/events/EventEmployeesTab';
import { EventPollsTab } from '@/components/events/EventPollsTab';
import { EventResultsTab } from '@/components/events/EventResultsTab';

type TabKey = 'overview' | 'employees' | 'polls' | 'results';
const TAB_KEYS: TabKey[] = ['overview', 'employees', 'polls', 'results'];

function isTabKey(value: string | null): value is TabKey {
  return value !== null && (TAB_KEYS as string[]).includes(value);
}

export function EventDetailPage() {
  const { eventId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get('tab');

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [polls, setPolls] = useState<PollRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useDocumentTitle(event?.title ?? 'Event');

  /**
   * `silent` refreshes keep the current screen mounted so open dialogs and form state
   * survive mutations (import, toggles, status changes).
   */
  const loadAll = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      if (!eventId) return;
      if (!opts.silent) setLoading(true);
      setError(null);
      try {
        const [evtRes, empRes, pollRes] = await Promise.all([
          api.getEvent(eventId),
          api.listEmployees(eventId),
          api.listPolls(eventId),
        ]);
        setEvent(evtRes.event);
        setEmployees(empRes.employees);
        setPolls(pollRes.polls);
      } catch (err) {
        if (!opts.silent) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load event details.');
        }
      } finally {
        setLoading(false);
      }
    },
    [eventId]
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // New events (nothing set up yet) land on the Overview checklist; everyone else on Polls.
  const defaultTab: TabKey = employees.length === 0 && polls.length === 0 ? 'overview' : 'polls';
  const activeTab: TabKey = isTabKey(requestedTab) ? requestedTab : defaultTab;

  const setTab = (tab: string) => {
    if (isTabKey(tab)) setSearchParams({ tab }, { replace: true });
  };

  const tabs: Array<{ key: TabKey; label: string; count?: number }> = [
    { key: 'overview', label: 'Overview' },
    { key: 'employees', label: 'Employees', count: employees.length },
    { key: 'polls', label: 'Polls', count: polls.length },
    { key: 'results', label: 'Results' },
  ];

  return (
    <AppShell>
      {loading ? (
        <PageSkeleton label="Loading event" />
      ) : error || !event ? (
        <div className="space-y-4">
          <BackLink to="/events">Events</BackLink>
          <Alert
            variant="error"
            title="Event could not be loaded"
            action={
              <Button variant="outline" size="sm" onClick={() => void loadAll()}>
                Try again
              </Button>
            }
          >
            {error ?? 'Event not found.'}
          </Alert>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-3">
            <BackLink to="/events">Events</BackLink>
            <PageHeader
              title={event.title}
              meta={
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-sm text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    {formatShortDate(event.eventDate)}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    |
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-4 w-4 text-slate-500" aria-hidden="true" />
                    {pluralize(employees.length, 'employee')}
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    |
                  </span>
                  <StatusBadge status={event.status} />
                </div>
              }
            />
          </div>

          <Tabs value={activeTab} onValueChange={setTab}>
            <TabsList aria-label="Event sections">
              {tabs.map((tab) => (
                <TabsTrigger key={tab.key} value={tab.key}>
                  {tab.label}
                  {tab.count !== undefined && (
                    <span
                      className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-slate-700"
                      aria-label={`${tab.count} ${tab.label.toLowerCase()}`}
                    >
                      {tab.count}
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="overview">
              <EventOverviewTab
                event={{ ...event, employeeCount: employees.length, pollCount: polls.length }}
                polls={polls}
                onUpdated={(updated) => {
                  setEvent(updated);
                  void loadAll({ silent: true });
                }}
                onNavigateTab={(t) => setTab(t)}
              />
            </TabsContent>
            <TabsContent value="employees">
              <EventEmployeesTab
                eventId={event.id}
                employees={employees}
                onChanged={() => void loadAll({ silent: true })}
              />
            </TabsContent>
            <TabsContent value="polls">
              <EventPollsTab
                event={{ ...event, employeeCount: employees.length, pollCount: polls.length }}
                polls={polls}
                onRefresh={() => void loadAll({ silent: true })}
              />
            </TabsContent>
            <TabsContent value="results">
              <EventResultsTab eventId={event.id} polls={polls} onNavigateTab={(t) => setTab(t)} />
            </TabsContent>
          </Tabs>
        </div>
      )}
    </AppShell>
  );
}
