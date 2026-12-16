import React, { useRef, useState } from 'react';
import type { EventRecord, PollRecord } from '@eventvote/shared';
import { Calendar, CheckCircle2, Circle, Clock, Lock, Users } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '@/lib/api';
import {
  cn,
  formatDateTime,
  fromLocalDateTimeInputValue,
  pluralize,
  toLocalDateTimeInputValue,
} from '@/lib/utils';
import { parseHandlerList, validateEventForm, type EventFormErrors } from '@/lib/validation';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Field } from '@/components/ui/field';
import { Input, Textarea } from '@/components/ui/input';
import { StatusBadge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast';

type TabTarget = 'employees' | 'polls' | 'results';

interface EventOverviewTabProps {
  event: EventRecord;
  polls: PollRecord[];
  onUpdated: (event: EventRecord) => void;
  onNavigateTab: (tab: TabTarget) => void;
}

function SetupChecklist({
  event,
  polls,
  onNavigateTab,
}: {
  event: EventRecord;
  polls: PollRecord[];
  onNavigateTab: (tab: TabTarget) => void;
}) {
  const navigate = useNavigate();
  const published = polls.some((p) => p.status !== 'draft');
  const steps = [
    {
      done: event.employeeCount > 0,
      title: 'Add employees',
      detail:
        event.employeeCount > 0
          ? `${pluralize(event.employeeCount, 'employee')} can vote.`
          : 'Import a CSV roster once. Voters are matched by corporate identity.',
      action: (
        <Button size="sm" variant={event.employeeCount > 0 ? 'outline' : 'default'} onClick={() => onNavigateTab('employees')}>
          {event.employeeCount > 0 ? 'Manage' : 'Import employees'}
        </Button>
      ),
    },
    {
      done: polls.length > 0,
      title: 'Create a poll',
      detail:
        polls.length > 0
          ? `${pluralize(polls.length, 'poll')} created.`
          : 'Write your question, add options and set a deadline.',
      action: (
        <Button
          size="sm"
          variant={polls.length > 0 || event.employeeCount === 0 ? 'outline' : 'default'}
          onClick={() => navigate(`/events/${event.id}/polls/new`)}
        >
          {polls.length > 0 ? 'Add another' : 'Create poll'}
        </Button>
      ),
    },
    {
      done: published,
      title: 'Publish and notify',
      detail: published
        ? 'At least one poll is live or finished.'
        : 'Choose WhatsApp, Teams or both, then publish to send the link.',
      action: (
        <Button size="sm" variant="outline" disabled={polls.length === 0} onClick={() => onNavigateTab('polls')}>
          View polls
        </Button>
      ),
    },
  ];

  if (steps.every((s) => s.done)) return null;
  const doneCount = steps.filter((s) => s.done).length;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle>Get this event ready</CardTitle>
        <CardDescription>
          {doneCount} of {steps.length} steps complete
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ol className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {steps.map((step, idx) => (
            <li key={step.title} className="flex flex-wrap items-center gap-3 px-4 py-3">
              {step.done ? (
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" aria-label="Completed" />
              ) : (
                <Circle className="h-5 w-5 shrink-0 text-slate-400" aria-label="Not completed" />
              )}
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium text-slate-900">
                  {idx + 1}. {step.title}
                </p>
                <p className="text-xs text-slate-600">{step.detail}</p>
              </div>
              {step.action}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

export function EventOverviewTab({ event, polls, onUpdated, onNavigateTab }: EventOverviewTabProps) {
  const toast = useToast();
  const formRef = useRef<HTMLFormElement>(null);
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(event.title);
  const [description, setDescription] = useState(event.description);
  const [eventDate, setEventDate] = useState(toLocalDateTimeInputValue(event.eventDate));
  const [closingTime, setClosingTime] = useState(toLocalDateTimeInputValue(event.closingTime));
  const [assignedHandlers, setAssignedHandlers] = useState(event.assignedHandlerIds.join(', '));
  const [errors, setErrors] = useState<EventFormErrors>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);

  const startEditing = () => {
    setTitle(event.title);
    setDescription(event.description);
    setEventDate(toLocalDateTimeInputValue(event.eventDate));
    setClosingTime(toLocalDateTimeInputValue(event.closingTime));
    setAssignedHandlers(event.assignedHandlerIds.join(', '));
    setErrors({});
    setError(null);
    setEditing(true);
  };

  const handleActivate = async () => {
    setError(null);
    setBusy(true);
    try {
      const { event: updated } = await api.updateEvent(event.id, { status: 'active' });
      onUpdated(updated);
      toast({ title: 'Event activated' });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update event status.');
    } finally {
      setBusy(false);
    }
  };

  const handleClose = async () => {
    const { event: updated } = await api.updateEvent(event.id, { status: 'closed' });
    onUpdated(updated);
    toast({ title: 'Event closed', description: 'All active polls were closed with it.' });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const found = validateEventForm({
      title,
      description,
      eventDate,
      closingTime,
      coHandlers: assignedHandlers,
    });
    // Mirror the server rule: closing time cannot move before an existing poll deadline.
    if (!found.closingTime) {
      const newClose = Date.parse(closingTime);
      if (newClose < Date.parse(event.closingTime)) {
        const violating = polls.find((p) => Date.parse(p.deadline) > newClose);
        if (violating) {
          found.closingTime = `Poll “${violating.title}” closes ${formatDateTime(violating.deadline)}. Closing time cannot be earlier.`;
        }
      }
    }
    setErrors(found);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      );
      return;
    }

    setBusy(true);
    try {
      const { event: updated } = await api.updateEvent(event.id, {
        title: title.trim(),
        description: description.trim(),
        eventDate: fromLocalDateTimeInputValue(eventDate),
        closingTime: fromLocalDateTimeInputValue(closingTime),
        assignedHandlerIds: parseHandlerList(assignedHandlers),
      });
      onUpdated(updated);
      setEditing(false);
      toast({ title: 'Event details saved' });
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to save changes.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {error && <Alert variant="error">{error}</Alert>}

      <SetupChecklist event={event} polls={polls} onNavigateTab={onNavigateTab} />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card className="flex items-center justify-between gap-3 p-4">
          <div>
            <p className="text-xs font-medium text-slate-600">Eligible employees</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{event.employeeCount}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onNavigateTab('employees')}>
            Manage
          </Button>
        </Card>

        <Card className="flex items-center justify-between gap-3 p-4">
          <div>
            <p className="text-xs font-medium text-slate-600">Event polls</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{event.pollCount}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => onNavigateTab('polls')}>
            View polls
          </Button>
        </Card>

        <Card className="flex items-center justify-between gap-3 p-4">
          <div>
            <p className="text-xs font-medium text-slate-600">Event status</p>
            <div className="mt-2">
              <StatusBadge status={event.status} />
            </div>
          </div>
          {event.status === 'draft' && (
            <Button size="sm" loading={busy} onClick={() => void handleActivate()}>
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Activate
            </Button>
          )}
          {event.status === 'active' && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirmClose(true)}>
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Close event
            </Button>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div>
            <CardTitle>Event details</CardTitle>
            <CardDescription>
              Polls inherit this employee list and cannot stay open past the closing time.
            </CardDescription>
          </div>
          {!editing && event.status !== 'closed' && (
            <Button variant="outline" size="sm" onClick={startEditing}>
              Edit details
            </Button>
          )}
        </CardHeader>

        <CardContent>
          {editing ? (
            <form ref={formRef} onSubmit={handleSave} noValidate className="space-y-4">
              <Field label="Event title" required error={errors.title}>
                {(c) => <Input {...c} maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} />}
              </Field>
              <Field label="Description" optional error={errors.description} aside={`${description.length}/2000`}>
                {(c) => (
                  <Textarea {...c} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
                )}
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Event date" required error={errors.eventDate}>
                  {(c) => (
                    <Input {...c} type="datetime-local" value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
                  )}
                </Field>
                <Field label="Closing time" required error={errors.closingTime}>
                  {(c) => (
                    <Input
                      {...c}
                      type="datetime-local"
                      value={closingTime}
                      onChange={(e) => setClosingTime(e.target.value)}
                    />
                  )}
                </Field>
              </div>
              <Field
                label="Co-handler emails"
                optional
                error={errors.coHandlers}
                hint="Comma-separated corporate emails."
              >
                {(c) => (
                  <Input
                    {...c}
                    value={assignedHandlers}
                    onChange={(e) => setAssignedHandlers(e.target.value)}
                  />
                )}
              </Field>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button type="button" variant="outline" onClick={() => setEditing(false)} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" loading={busy}>
                  {busy ? 'Saving…' : 'Save changes'}
                </Button>
              </div>
            </form>
          ) : (
            <dl className="grid grid-cols-1 gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-slate-600">Description</dt>
                <dd className="mt-1 text-slate-900">{event.description || 'No description provided.'}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-600">Owner &amp; co-handlers</dt>
                <dd className="mt-1 flex items-start gap-1.5 text-slate-900">
                  <Users className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                  <span className="min-w-0 break-words">
                    {event.ownerName ?? event.ownerId}
                    {event.assignedHandlerIds.length > 0 ? ` (+ ${event.assignedHandlerIds.join(', ')})` : ''}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-600">Event date</dt>
                <dd className="mt-1 flex items-center gap-1.5 text-slate-900">
                  <Calendar className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>{formatDateTime(event.eventDate)}</span>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-600">Closing time (poll ceiling)</dt>
                <dd className={cn('mt-1 flex items-center gap-1.5 text-slate-900')}>
                  <Clock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                  <span>{formatDateTime(event.closingTime)}</span>
                </dd>
              </div>
            </dl>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        title="Close this event?"
        description="Closing the event immediately closes all of its active polls. Employees will no longer be able to vote and this cannot be undone."
        confirmLabel="Close event"
        variant="destructive"
        onConfirm={handleClose}
      />
    </div>
  );
}
