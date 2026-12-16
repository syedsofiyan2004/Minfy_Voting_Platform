import type { EmployeeRecord, NotificationChannel, NotificationStatus } from '@eventvote/shared';

export interface NotificationEnvelope {
  jobId: string;
  idempotencyKey: string;
  eventId: string;
  eventTitle: string;
  pollId: string;
  pollTitle: string;
  pollDeadline: string;
  voteUrl: string;
  channel: NotificationChannel;
  kind: 'invite' | 'reminder';
  employee: EmployeeRecord;
}

export interface ProviderSendResult {
  status: NotificationStatus;
  providerMessageId?: string;
  reason?: string;
  retryable?: boolean;
}

export interface ChannelAdapter {
  readonly channel: NotificationChannel;
  send(envelope: NotificationEnvelope): Promise<ProviderSendResult>;
}

export interface NotificationQueue {
  enqueue(envelope: NotificationEnvelope): Promise<void>;
}

export interface ReminderScheduler {
  schedule(params: {
    reminderId: string;
    eventId: string;
    pollId: string;
    scheduledAt: string;
    channels: NotificationChannel[];
  }): Promise<{ scheduleName: string }>;
}
