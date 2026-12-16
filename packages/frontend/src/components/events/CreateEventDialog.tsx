import React, { useState } from 'react';
import type { EventRecord } from '@eventvote/shared';
import { api, ApiClientError } from '@/lib/api';
import { fromLocalDateTimeInputValue, toLocalDateTimeInputValue } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';

interface CreateEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (event: EventRecord) => void;
}

export function CreateEventDialog({ open, onOpenChange, onCreated }: CreateEventDialogProps) {
  const defaultEventIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const defaultClosingIso = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000 + 8 * 3600_000).toISOString();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [eventDate, setEventDate] = useState(() => toLocalDateTimeInputValue(defaultEventIso));
  const [closingTime, setClosingTime] = useState(() => toLocalDateTimeInputValue(defaultClosingIso));
  const [assignedHandlers, setAssignedHandlers] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const assignedHandlerIds = assignedHandlers
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);

      const { event } = await api.createEvent({
        title: title.trim(),
        description: description.trim(),
        eventDate: fromLocalDateTimeInputValue(eventDate),
        closingTime: fromLocalDateTimeInputValue(closingTime),
        assignedHandlerIds: assignedHandlerIds.length > 0 ? assignedHandlerIds : undefined,
      });

      setTitle('');
      setDescription('');
      setAssignedHandlers('');
      onCreated(event);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to create event.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create event</DialogTitle>
          <DialogDescription>
            Create a dated internal event. Upload the eligible employee list once, then publish one or
            more polls under this event.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="event-title">Event title *</Label>
            <Input
              id="event-title"
              required
              placeholder="e.g. Annual Town Hall"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="event-desc">Description</Label>
            <Textarea
              id="event-desc"
              placeholder="Short context for event handlers and voting polls"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="event-date">Event date *</Label>
              <Input
                id="event-date"
                type="datetime-local"
                required
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="event-closing">Event closing time *</Label>
              <Input
                id="event-closing"
                type="datetime-local"
                required
                value={closingTime}
                onChange={(e) => setClosingTime(e.target.value)}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="event-handlers">Assigned co-handlers (optional)</Label>
            <Input
              id="event-handlers"
              placeholder="Comma-separated corporate emails (e.g. handler.two@example.com)"
              value={assignedHandlers}
              onChange={(e) => setAssignedHandlers(e.target.value)}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Creating...' : 'Create event'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
