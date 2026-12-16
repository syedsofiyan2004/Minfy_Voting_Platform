import React, { useEffect, useState } from 'react';
import type { NotificationChannel, PollResultsReport } from '@eventvote/shared';
import { api, ApiClientError } from '@/lib/api';
import { fromLocalDateTimeInputValue, pluralize, toLocalDateTimeInputValue } from '@/lib/utils';
import { validateReminderSchedule } from '@/lib/validation';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ChoiceGroup } from '@/components/ui/choice-group';
import { Field } from '@/components/ui/field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

type PendingVoter = PollResultsReport['pendingVoters'][number];

/** How many pending voters each channel can actually reach (opt-in / Teams readiness). */
export function reachableCounts(pendingVoters: PendingVoter[]): { whatsapp: number; teams: number } {
  return {
    whatsapp: pendingVoters.filter((v) => v.whatsappOptIn).length,
    teams: pendingVoters.filter((v) => v.teamsAuthorized && v.hasEntraObjectId).length,
  };
}

interface ReminderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventId: string;
  pollId: string;
  pollTitle: string;
  pollDeadline: string;
  pendingCount: number;
  reachable?: { whatsapp: number; teams: number };
  onDispatched: () => void;
}

function defaultScheduleValue(pollDeadline: string): string {
  const oneHourAhead = Math.min(Date.now() + 3600_000, Date.parse(pollDeadline) - 60_000);
  return toLocalDateTimeInputValue(new Date(Math.max(Date.now() + 60_000, oneHourAhead)).toISOString());
}

export function ReminderDialog({
  open,
  onOpenChange,
  eventId,
  pollId,
  pollTitle,
  pollDeadline,
  pendingCount,
  reachable,
  onDispatched,
}: ReminderDialogProps) {
  const [mode, setMode] = useState<'now' | 'schedule'>('now');
  const [useWhatsApp, setUseWhatsApp] = useState(true);
  const [useTeams, setUseTeams] = useState(true);
  const [scheduledAt, setScheduledAt] = useState(() => defaultScheduleValue(pollDeadline));
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Fresh state each time the dialog opens so a previous result is never shown again.
  useEffect(() => {
    if (!open) return;
    setMode('now');
    setUseWhatsApp(true);
    setUseTeams(true);
    setScheduledAt(defaultScheduleValue(pollDeadline));
    setScheduleError(null);
    setMessage(null);
    setError(null);
    setBusy(false);
  }, [open, pollDeadline]);

  const selectedChannels: NotificationChannel[] = [
    ...(useWhatsApp ? (['whatsapp'] as const) : []),
    ...(useTeams ? (['teams'] as const) : []),
  ];

  const done = message !== null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setScheduleError(null);

    if (selectedChannels.length === 0) {
      setError('Select at least one notification channel.');
      return;
    }
    if (mode === 'schedule') {
      const problem = validateReminderSchedule({ scheduledAt, pollDeadline });
      if (problem) {
        setScheduleError(problem);
        return;
      }
    }

    setBusy(true);
    try {
      if (mode === 'now') {
        const res = await api.sendReminder(eventId, pollId, selectedChannels);
        setMessage(
          `Reminder queued for ${pluralize(res.pendingCount, 'pending voter')} (${pluralize(res.enqueued, 'notification')} created).`
        );
      } else {
        await api.scheduleReminder(eventId, pollId, {
          scheduledAt: fromLocalDateTimeInputValue(scheduledAt),
          channels: selectedChannels,
        });
        setMessage('Reminder scheduled. Eligible non-voters are re-checked right before it sends.');
      }
      onDispatched();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to send reminder.');
    } finally {
      setBusy(false);
    }
  };

  const channelCard = (
    id: string,
    label: string,
    detail: string,
    checked: boolean,
    onChange: (v: boolean) => void,
    reach?: number
  ) => (
    <label
      htmlFor={id}
      className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 hover:bg-slate-50 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/60"
    >
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 h-4 w-4 shrink-0 accent-brand"
        checked={checked}
        disabled={busy || done}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2 text-sm font-medium text-slate-900">
          {label}
          {reach !== undefined && (
            <span className="text-xs font-normal text-slate-600">
              reaches {reach} of {pendingCount}
            </span>
          )}
        </span>
        <span className="block text-xs text-slate-600">{detail}</span>
      </span>
    </label>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remind pending voters</DialogTitle>
          <DialogDescription>
            <strong className="font-medium text-slate-900">{pollTitle}</strong> has {pendingCount} eligible{' '}
            {pendingCount === 1 ? 'employee' : 'employees'} who have not voted. Employees who already voted are
            never reminded.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {error && <Alert variant="error">{error}</Alert>}
          {message && <Alert variant="success">{message}</Alert>}

          <ChoiceGroup
            legend="When to send"
            name="reminder-mode"
            value={mode}
            onChange={setMode}
            disabled={busy || done}
            options={[
              { value: 'now', label: 'Send now' },
              { value: 'schedule', label: 'Schedule' },
            ]}
          />

          {mode === 'schedule' && (
            <Field
              label="Reminder time"
              required
              error={scheduleError}
              hint="Must be in the future and before the poll deadline."
            >
              {(c) => (
                <Input
                  {...c}
                  type="datetime-local"
                  disabled={busy || done}
                  max={toLocalDateTimeInputValue(pollDeadline)}
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              )}
            </Field>
          )}

          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium text-slate-700">Channels</legend>
            {channelCard(
              'rem-whatsapp',
              'WhatsApp',
              'Approved template with the poll link, only to opted-in employees.',
              useWhatsApp,
              setUseWhatsApp,
              reachable?.whatsapp
            )}
            {channelCard(
              'rem-teams',
              'Microsoft Teams',
              'Needs the Teams app installed and a verified Entra object ID.',
              useTeams,
              setUseTeams,
              reachable?.teams
            )}
          </fieldset>

          <DialogFooter>
            {done ? (
              <Button type="button" onClick={() => onOpenChange(false)}>
                Done
              </Button>
            ) : (
              <>
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                  Cancel
                </Button>
                <Button type="submit" loading={busy} disabled={pendingCount === 0}>
                  {busy
                    ? 'Processing…'
                    : mode === 'now'
                      ? `Send to ${pluralize(pendingCount, 'pending voter')}`
                      : 'Schedule reminder'}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
