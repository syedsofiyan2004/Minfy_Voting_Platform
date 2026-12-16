import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { getEmployeeIdentityKey, type NotificationChannel } from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import type { Repository } from '../storage/repository.js';
import type {
  ChannelAdapter,
  NotificationEnvelope,
  NotificationQueue,
  ReminderScheduler,
} from './types.js';
import { safeLog } from '../api/security.js';

export class SqsNotificationQueue implements NotificationQueue {
  private readonly sqs: SQSClient;

  constructor(
    private readonly queueUrl: string,
    region: string
  ) {
    this.sqs = new SQSClient({ region });
  }

  async enqueue(envelope: NotificationEnvelope): Promise<void> {
    await this.sqs.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: JSON.stringify(envelope),
        MessageAttributes: {
          channel: { DataType: 'String', StringValue: envelope.channel },
          kind: { DataType: 'String', StringValue: envelope.kind },
        },
      })
    );
  }
}

/**
 * Local in-process async queue that processes envelopes through the exact same
 * NotificationProcessor (including retry on retryable errors and non-voter re-check).
 */
export class InProcessNotificationQueue implements NotificationQueue {
  private pending: Promise<void> = Promise.resolve();

  constructor(private readonly processor: NotificationProcessor) {}

  async enqueue(envelope: NotificationEnvelope): Promise<void> {
    this.pending = this.pending.then(async () => {
      await this.processor.processEnvelopeWithRetries(envelope, 2);
    });
    await this.pending;
  }
}

export class EventBridgeReminderScheduler implements ReminderScheduler {
  private readonly client: SchedulerClient;

  constructor(private readonly config: BackendConfig) {
    this.client = new SchedulerClient({ region: config.awsRegion });
  }

  async schedule(params: {
    reminderId: string;
    eventId: string;
    pollId: string;
    scheduledAt: string;
    channels: NotificationChannel[];
  }): Promise<{ scheduleName: string }> {
    const scheduleName = `poll-rem-${params.pollId.slice(0, 8)}-${params.reminderId.slice(0, 8)}`;

    if (!this.config.reminderLambdaArn || !this.config.reminderSchedulerRoleArn) {
      return { scheduleName };
    }

    // EventBridge Scheduler one-time expression: at(yyyy-mm-ddThh:mm:ss)
    const iso = new Date(params.scheduledAt).toISOString().replace(/\.\d{3}Z$/, '');

    await this.client.send(
      new CreateScheduleCommand({
        Name: scheduleName,
        GroupName: this.config.reminderScheduleGroup,
        ScheduleExpression: `at(${iso})`,
        ScheduleExpressionTimezone: 'UTC',
        FlexibleTimeWindow: { Mode: 'OFF' },
        ActionAfterCompletion: 'DELETE',
        Target: {
          Arn: this.config.reminderLambdaArn,
          RoleArn: this.config.reminderSchedulerRoleArn,
          Input: JSON.stringify({
            reminderId: params.reminderId,
            eventId: params.eventId,
            pollId: params.pollId,
            channels: params.channels,
          }),
        },
      })
    );

    return { scheduleName };
  }
}

export class LocalReminderScheduler implements ReminderScheduler {
  async schedule(params: {
    reminderId: string;
    eventId: string;
    pollId: string;
    scheduledAt: string;
    channels: NotificationChannel[];
  }): Promise<{ scheduleName: string }> {
    return {
      scheduleName: `local-rem-${params.pollId.slice(0, 8)}-${params.reminderId.slice(0, 8)}`,
    };
  }
}

export class NotificationProcessor {
  constructor(
    private readonly repo: Repository,
    private readonly adapters: Record<NotificationChannel, ChannelAdapter>
  ) {}

  async processEnvelope(envelope: NotificationEnvelope): Promise<{ retryable: boolean }> {
    const now = new Date().toISOString();

    // For reminders, re-verify at delivery time that the recipient still has NOT voted
    if (envelope.kind === 'reminder') {
      const identityKey = getEmployeeIdentityKey(envelope.employee);
      const existingVote = await this.repo.getVoterParticipation(envelope.pollId, identityKey);
      if (existingVote) {
        await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
          status: 'skipped_already_voted',
          reason: 'Employee already voted before reminder delivery.',
          updatedAt: now,
        });
        return { retryable: false };
      }
    }

    const adapter = this.adapters[envelope.channel];
    const result = await adapter.send(envelope);

    await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
      status: result.status,
      providerMessageId: result.providerMessageId,
      reason: result.reason,
      updatedAt: new Date().toISOString(),
    });

    safeLog('info', 'notification.processed', {
      pollId: envelope.pollId,
      channel: envelope.channel,
      kind: envelope.kind,
      status: result.status,
    });

    return { retryable: Boolean(result.retryable) };
  }

  async processEnvelopeWithRetries(envelope: NotificationEnvelope, maxRetries = 2): Promise<void> {
    let attempts = 0;
    while (attempts <= maxRetries) {
      attempts += 1;
      await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        attempts,
        updatedAt: new Date().toISOString(),
      });
      const { retryable } = await this.processEnvelope(envelope);
      if (!retryable) {
        return;
      }
    }
  }
}
