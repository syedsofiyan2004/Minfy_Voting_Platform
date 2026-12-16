import React, { useState } from 'react';
import type { NotificationChannel } from '@eventvote/shared';
import { Bell, CalendarClock } from 'lucide-react';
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
import { Input, Label } from '@/components/ui/input';

interface ReminderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventId: string;
  pollId: string;
  pollTitle: string;
  pollDeadline: string;
  pendingCount: number;
  onDispatched: () => void;
}

export function ReminderDialog({
  open,
  onOpenChange,
  eventId,
  pollId,
  pollTitle,
  pollDeadline,
  pendingCount,
  onDispatched,
}: ReminderDialogProps) {
  const [mode, setMode] = useState<'now' | 'schedule'>('now');
  const [useWhatsApp, setUseWhatsApp] = useState(true);
  const [useTeams, setUseTeams] = useState(true);
  const [scheduledAt, setScheduledAt] = useState(() => {
    const oneHourAhead = Math.min(Date.now() + 3600_000, Date.parse(pollDeadline) - 60_000);
    return toLocalDateTimeInputValue(new Date(Math.max(Date.now() + 60_000, oneHourAhead)).toISOString());
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedChannels: NotificationChannel[] = [
    ...(useWhatsApp ? (['whatsapp'] as const) : []),
    ...(useTeams ? (['teams'] as const) : []),
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedChannels.length === 0) {
      setError('Select at least one notification channel.');
      return;
    }

    setBusy(true);
    setError(null);
    setMessage(null);

    try {
      if (mode === 'now') {
        const res = await api.sendReminder(eventId, pollId, selectedChannels);
        setMessage(
          `Reminder queued for ${res.pendingCount} pending non-voter(s) (${res.enqueued} notification jobs created).`
        );
      } else {
        await api.scheduleReminder(eventId, pollId, {
          scheduledAt: fromLocalDateTimeInputValue(scheduledAt),
          channels: selectedChannels,
        });
        setMessage('Scheduled reminder saved. Eligible non-voters will be re-checked at dispatch time.');
      }
      onDispatched();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to send reminder.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remind pending voters</DialogTitle>
          <DialogDescription>
            Send a reminder for <strong>{pollTitle}</strong> to the {pendingCount} eligible employee(s)
            who have not voted yet. Employees who already voted are never reminded.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </div>
          )}
          {message && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
              {message}
            </div>
          )}

          {/* Mode toggle */}
          <div className="grid grid-cols-2 rounded-lg border border-slate-200 p-1 bg-slate-50">
            <button
              type="button"
              onClick={() => setMode('now')}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-sm font-medium transition-colors cursor-pointer ${
                mode === 'now' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <Bell className="h-3.5 w-3.5" />
              Send now
            </button>
            <button
              type="button"
              onClick={() => setMode('schedule')}
              className={`flex items-center justify-center gap-1.5 rounded-md py-1.5 text-sm font-medium transition-colors cursor-pointer ${
                mode === 'schedule' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              Schedule reminder
            </button>
          </div>

          {mode === 'schedule' && (
            <div className="space-y-1.5">
              <Label htmlFor="rem-time">Reminder time (must be before poll deadline)</Label>
              <Input
                id="rem-time"
                type="datetime-local"
                required
                max={toLocalDateTimeInputValue(pollDeadline)}
                value={scheduledAt}
                onChange={(e) => setScheduledAt(e.target.value)}
              />
            </div>
          )}

          <div className="space-y-2">
            <Label>Channels</Label>
            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={useWhatsApp}
                onChange={(e) => setUseWhatsApp(e.target.checked)}
              />
              <div>
                <div className="text-sm font-medium text-slate-900">WhatsApp Cloud API</div>
                <div className="text-xs text-slate-500">
                  Sends approved template with poll link only to opted-in recipients.
                </div>
              </div>
            </label>

            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={useTeams}
                onChange={(e) => setUseTeams(e.target.checked)}
              />
              <div>
                <div className="text-sm font-medium text-slate-900">Microsoft Teams App</div>
                <div className="text-xs text-slate-500">
                  Requires tenant-installed Teams notification app and verified Entra object ID.
                </div>
              </div>
            </label>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Close
            </Button>
            <Button type="submit" disabled={busy || pendingCount === 0}>
              {busy
                ? 'Processing...'
                : mode === 'now'
                  ? `Send to ${pendingCount} pending voter(s)`
                  : 'Schedule reminder'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
