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

export interface NotificationFanoutMessage {
  messageType: 'fanout';
  batchId: string;
  eventId: string;
  pollId: string;
  channels: NotificationChannel[];
  kind: 'invite' | 'reminder';
  cursor?: string;
  pageSize?: number;
}

export interface NotificationDeliveryMessage {
  messageType: 'delivery';
  envelope: NotificationEnvelope;
}

export type NotificationQueueMessage = NotificationFanoutMessage | NotificationDeliveryMessage;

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

export interface BatchEnqueueResult {
  succeeded: number;
  failed: NotificationQueueMessage[];
}

export interface NotificationQueue {
  enqueue(message: NotificationQueueMessage): Promise<void>;
  enqueueBatch(messages: NotificationQueueMessage[]): Promise<BatchEnqueueResult>;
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
