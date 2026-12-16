import React, { useEffect, useRef, useState } from 'react';
import type { EventRecord } from '@eventvote/shared';
import { api, ApiClientError } from '@/lib/api';
import { fromLocalDateTimeInputValue, toLocalDateTimeInputValue } from '@/lib/utils';
import { parseHandlerList, validateEventForm, type EventFormErrors } from '@/lib/validation';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/alert';
import { Field } from '@/components/ui/field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Textarea } from '@/components/ui/input';

interface CreateEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (event: EventRecord) => void;
}

function defaultDates() {
  const week = Date.now() + 7 * 24 * 60 * 60 * 1000;
  return {
    eventDate: toLocalDateTimeInputValue(new Date(week).toISOString()),
    closingTime: toLocalDateTimeInputValue(new Date(week + 8 * 3600_000).toISOString()),
  };
}

export function CreateEventDialog({ open, onOpenChange, onCreated }: CreateEventDialogProps) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [eventDate, setEventDate] = useState(() => defaultDates().eventDate);
  const [closingTime, setClosingTime] = useState(() => defaultDates().closingTime);
  const [coHandlers, setCoHandlers] = useState('');
  const [errors, setErrors] = useState<EventFormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Start every session from a clean form with fresh default dates.
  useEffect(() => {
    if (!open) return;
    const d = defaultDates();
    setTitle('');
    setDescription('');
    setEventDate(d.eventDate);
    setClosingTime(d.closingTime);
    setCoHandlers('');
    setErrors({});
    setFormError(null);
  }, [open]);

  const focusFirstInvalid = () => {
    requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const found = validateEventForm({ title, description, eventDate, closingTime, coHandlers });
    setErrors(found);
    if (Object.keys(found).length > 0) {
      focusFirstInvalid();
      return;
    }

    setSubmitting(true);
    try {
      const assignedHandlerIds = parseHandlerList(coHandlers);
      const { event } = await api.createEvent({
        title: title.trim(),
        description: description.trim(),
        eventDate: fromLocalDateTimeInputValue(eventDate),
        closingTime: fromLocalDateTimeInputValue(closingTime),
        assignedHandlerIds: assignedHandlerIds.length > 0 ? assignedHandlerIds : undefined,
      });
      onOpenChange(false);
      onCreated(event);
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : 'Failed to create event.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (submitting ? undefined : onOpenChange(next))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create event</DialogTitle>
          <DialogDescription>
            An event holds one employee list and any number of polls. You can upload employees right after
            creating it.
          </DialogDescription>
        </DialogHeader>

        <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-4">
          {formError && <Alert variant="error">{formError}</Alert>}

          <Field label="Event title" required error={errors.title}>
            {(c) => (
              <Input
                {...c}
                autoFocus
                maxLength={140}
                placeholder="e.g. Annual Town Hall"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </Field>

          <Field
            label="Description"
            optional
            error={errors.description}
            aside={`${description.length}/2000`}
          >
            {(c) => (
              <Textarea
                {...c}
                rows={3}
                placeholder="Short context for event handlers and voting polls"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label="Event date" required error={errors.eventDate}>
              {(c) => (
                <Input
                  {...c}
                  type="datetime-local"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                />
              )}
            </Field>
            <Field
              label="Closing time"
              required
              error={errors.closingTime}
              hint="Polls cannot stay open past this."
            >
              {(c) => (
                <Input
                  {...c}
                  type="datetime-local"
                  value={closingTime}
                  min={eventDate || undefined}
                  onChange={(e) => setClosingTime(e.target.value)}
                />
              )}
            </Field>
          </div>

          <details className="group rounded-lg border border-slate-200 px-3.5 py-2.5" open={Boolean(errors.coHandlers)}>
            <summary className="cursor-pointer select-none text-sm font-medium text-slate-700">
              Co-handlers <span className="font-normal text-slate-600">(optional)</span>
            </summary>
            <Field
              className="pt-3"
              label="Co-handler emails"
              error={errors.coHandlers}
              hint="Comma-separated corporate emails. Co-handlers can manage this event."
            >
              {(c) => (
                <Input
                  {...c}
                  type="text"
                  inputMode="email"
                  placeholder="handler.two@example.com, handler.three@example.com"
                  value={coHandlers}
                  onChange={(e) => setCoHandlers(e.target.value)}
                />
              )}
            </Field>
          </details>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
              Cancel
            </Button>
            <Button type="submit" loading={submitting}>
              {submitting ? 'Creating…' : 'Create event'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
