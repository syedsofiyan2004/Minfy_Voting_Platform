import React, { useState } from 'react';
import type { EventRecord } from '@eventvote/shared';
import { Calendar, CheckCircle2, Clock, Lock, Users } from 'lucide-react';
import { api, ApiClientError } from '@/lib/api';
import { formatDateTime, fromLocalDateTimeInputValue, toLocalDateTimeInputValue } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input, Label, Textarea } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';

interface EventOverviewTabProps {
  event: EventRecord;
  onUpdated: (event: EventRecord) => void;
  onNavigateTab: (tab: 'employees' | 'polls' | 'results') => void;
}

export function EventOverviewTab({ event, onUpdated, onNavigateTab }: EventOverviewTabProps) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(event.title);
  const [description, setDescription] = useState(event.description);
  const [eventDate, setEventDate] = useState(toLocalDateTimeInputValue(event.eventDate));
  const [closingTime, setClosingTime] = useState(toLocalDateTimeInputValue(event.closingTime));
  const [assignedHandlers, setAssignedHandlers] = useState(event.assignedHandlerIds.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStatusChange = async (status: 'draft' | 'active' | 'closed') => {
    setError(null);
    setBusy(true);
    try {
      const { event: updated } = await api.updateEvent(event.id, { status });
      onUpdated(updated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update event status.');
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { event: updated } = await api.updateEvent(event.id, {
        title: title.trim(),
        description: description.trim(),
        eventDate: fromLocalDateTimeInputValue(eventDate),
        closingTime: fromLocalDateTimeInputValue(closingTime),
        assignedHandlerIds: assignedHandlers
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      });
      onUpdated(updated);
      setEditing(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to save changes.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* Quick summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Eligible Employees</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">
              {event.employeeCount}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onNavigateTab('employees')}>
            Manage
          </Button>
        </Card>

        <Card className="p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Event Polls</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">
              {event.pollCount}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onNavigateTab('polls')}>
            View polls
          </Button>
        </Card>

        <Card className="p-4 flex items-center justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">Lifecycle Status</p>
            <div className="mt-2">
              <StatusBadge status={event.status} />
            </div>
          </div>
          <div className="flex gap-1.5">
            {event.status === 'draft' && (
              <Button size="sm" disabled={busy} onClick={() => void handleStatusChange('active')}>
                <CheckCircle2 className="h-3.5 w-3.5" />
                Activate
              </Button>
            )}
            {event.status === 'active' && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void handleStatusChange('closed')}
              >
                <Lock className="h-3.5 w-3.5" />
                Close event
              </Button>
            )}
          </div>
        </Card>
      </div>

      {/* Event Details Card */}
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <div>
            <CardTitle>Event details</CardTitle>
            <CardDescription>
              All polls under this event inherit the employee roster and cannot close after the event
              closing time.
            </CardDescription>
          </div>
          {!editing && event.status !== 'closed' && (
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              Edit details
            </Button>
          )}
        </CardHeader>

        <CardContent>
          {editing ? (
            <form onSubmit={handleSave} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="edit-title">Event title</Label>
                <Input id="edit-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-desc">Description</Label>
                <Textarea
                  id="edit-desc"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-date">Event date</Label>
                  <Input
                    id="edit-date"
                    type="datetime-local"
                    required
                    value={eventDate}
                    onChange={(e) => setEventDate(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-close">Closing time</Label>
                  <Input
                    id="edit-close"
                    type="datetime-local"
                    required
                    value={closingTime}
                    onChange={(e) => setClosingTime(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-handlers">Assigned co-handlers (comma-separated emails)</Label>
                <Input
                  id="edit-handlers"
                  value={assignedHandlers}
                  onChange={(e) => setAssignedHandlers(e.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={busy}>
                  {busy ? 'Saving...' : 'Save changes'}
                </Button>
              </div>
            </form>
          ) : (
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs font-medium text-slate-500">Description</dt>
                <dd className="mt-1 text-slate-800">{event.description || 'No description provided.'}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Owner & assigned handlers</dt>
                <dd className="mt-1 text-slate-800 flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-slate-400" />
                  <span>
                    {event.ownerName ?? event.ownerId}
                    {event.assignedHandlerIds.length > 0
                      ? ` (+ ${event.assignedHandlerIds.join(', ')})`
                      : ''}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Event date</dt>
                <dd className="mt-1 text-slate-800 flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5 text-slate-400" />
                  <span>{formatDateTime(event.eventDate)}</span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Closing time (poll ceiling)</dt>
                <dd className="mt-1 text-slate-800 flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-slate-400" />
                  <span>{formatDateTime(event.closingTime)}</span>
                </dd>
              </div>
            </dl>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
