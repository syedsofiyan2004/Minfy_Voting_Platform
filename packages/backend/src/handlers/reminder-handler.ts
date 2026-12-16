import type { NotificationChannel } from '@eventvote/shared';
import { loadConfig } from '../config.js';
import { createAppContainer, type AppContainer } from '../container.js';
import { safeLog } from '../api/security.js';

export interface ScheduledReminderEventPayload {
  reminderId: string;
  eventId: string;
  pollId: string;
  channels: NotificationChannel[];
}

let cachedContainer: AppContainer | undefined;

function getContainer(): AppContainer {
  if (!cachedContainer) {
    cachedContainer = createAppContainer(loadConfig());
  }
  return cachedContainer;
}

export async function handler(
  payload: ScheduledReminderEventPayload
): Promise<{ enqueued: number; skippedReason?: string }> {
  const container = getContainer();
  const result = await container.notificationService.executeScheduledReminder(payload);

  safeLog('info', 'reminder_handler.executed', {
    pollId: payload.pollId,
    reminderId: payload.reminderId,
    enqueued: result.enqueued,
    skippedReason: result.skippedReason,
  });

  return result;
}
