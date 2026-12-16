import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { EmployeeRecord, EventRecord, PollRecord } from '@eventvote/shared';
import { ArrowLeft, Calendar, Users } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { cn, formatShortDate } from '@/lib/utils';
import { AppShell } from '@/components/layout/AppShell';
import { StatusBadge } from '@/components/ui/badge';
import { EventOverviewTab } from '@/components/events/EventOverviewTab';
import { EventEmployeesTab } from '@/components/events/EventEmployeesTab';
import { EventPollsTab } from '@/components/events/EventPollsTab';
import { EventResultsTab } from '@/components/events/EventResultsTab';

type TabKey = 'overview' | 'employees' | 'polls' | 'results';

export function EventDetailPage() {
  const { eventId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = (searchParams.get('tab') as TabKey) || 'polls';

  const [event, setEvent] = useState<EventRecord | null>(null);
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [polls, setPolls] = useState<PollRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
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
      setError(err instanceof ApiClientError ? err.message : 'Unable to load event details.');
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const setTab = (tab: TabKey) => {
    setSearchParams({ tab }, { replace: true });
  };

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'overview', label: 'Overview' },
    { key: 'employees', label: 'Employees' },
    { key: 'polls', label: 'Polls' },
    { key: 'results', label: 'Results' },
  ];

  return (
    <AppShell>
      {loading ? (
        <div className="py-16 text-center text-sm text-slate-500">Loading event...</div>
      ) : error || !event ? (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700 space-y-3">
          <p>{error ?? 'Event not found.'}</p>
          <Link to="/events" className="inline-flex items-center gap-1 font-medium text-[#1D6CF2]">
            <ArrowLeft className="h-4 w-4" />
            Back to Events
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Header matching Reference Image 1 (right screen) */}
          <div className="space-y-2.5">
            <Link
              to="/events"
              className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Events</span>
            </Link>

            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              {event.title}
            </h1>

            <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <Calendar className="h-4 w-4 text-slate-400" />
                {formatShortDate(event.eventDate)}
              </span>
              <span className="text-slate-300">|</span>
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-4 w-4 text-slate-400" />
                {employees.length} employees
              </span>
              <span className="text-slate-300">|</span>
              <StatusBadge status={event.status} />
            </div>
          </div>

          {/* Horizontal underline tabs matching Image 1 */}
          <div className="border-b border-slate-200">
            <nav className="-mb-px flex gap-6 overflow-x-auto" aria-label="Event tabs">
              {tabs.map((tab) => {
                const selected = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setTab(tab.key)}
                    className={cn(
                      'whitespace-nowrap border-b-2 pb-3 text-sm font-medium transition-colors cursor-pointer',
                      selected
                        ? 'border-[#1D6CF2] text-[#1D6CF2]'
                        : 'border-transparent text-slate-600 hover:text-slate-900'
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Tab content */}
          {activeTab === 'overview' && (
            <EventOverviewTab
              event={{ ...event, employeeCount: employees.length, pollCount: polls.length }}
              onUpdated={(updated) => setEvent(updated)}
              onNavigateTab={(t) => setTab(t)}
            />
          )}
          {activeTab === 'employees' && (
            <EventEmployeesTab
              eventId={event.id}
              employees={employees}
              onChanged={() => void loadAll()}
            />
          )}
          {activeTab === 'polls' && (
            <EventPollsTab
              event={{ ...event, employeeCount: employees.length, pollCount: polls.length }}
              polls={polls}
              onRefresh={() => void loadAll()}
            />
          )}
          {activeTab === 'results' && <EventResultsTab eventId={event.id} polls={polls} />}
        </div>
      )}
    </AppShell>
  );
}
