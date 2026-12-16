import crypto from 'node:crypto';
import {
  SQSClient,
  SendMessageBatchCommand,
  SendMessageCommand,
  type MessageAttributeValue,
} from '@aws-sdk/client-sqs';
import { CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import {
  getEmployeeIdentityKey,
  getEmployeeIdentityKeys,
  type NotificationChannel,
  type NotificationDeliveryRecord,
} from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import type { Repository } from '../storage/repository.js';
import type {
  BatchEnqueueResult,
  ChannelAdapter,
  NotificationEnvelope,
  NotificationFanoutMessage,
  NotificationQueue,
  NotificationQueueMessage,
  ReminderScheduler,
} from './types.js';
import { safeLog } from '../api/security.js';

function buildSqsAttributes(message: NotificationQueueMessage): Record<string, MessageAttributeValue> {
  if (message.messageType === 'delivery') {
    return {
      messageType: { DataType: 'String', StringValue: 'delivery' },
      channel: { DataType: 'String', StringValue: message.envelope.channel },
      kind: { DataType: 'String', StringValue: message.envelope.kind },
    };
  }
  return {
    messageType: { DataType: 'String', StringValue: 'fanout' },
    kind: { DataType: 'String', StringValue: message.kind },
  };
}

export class SqsNotificationQueue implements NotificationQueue {
  private readonly sqs: SQSClient;

  constructor(
    private readonly queueUrl: string,
    region: string,
    sqsClient?: SQSClient
  ) {
    this.sqs = sqsClient ?? new SQSClient({ region });
  }

  async enqueue(message: NotificationQueueMessage): Promise<void> {
    await this.sqs.send(
      new SendMessageCommand({
        QueueUrl: this.queueUrl,
        MessageBody: JSON.stringify(message),
        MessageAttributes: buildSqsAttributes(message),
      })
    );
  }

  async enqueueBatch(messages: NotificationQueueMessage[]): Promise<BatchEnqueueResult> {
    if (messages.length === 0) {
      return { succeeded: 0, failed: [] };
    }

    let succeeded = 0;
    const failed: NotificationQueueMessage[] = [];

    // SQS SendMessageBatch supports up to 10 entries per call
    for (let i = 0; i < messages.length; i += 10) {
      const chunk = messages.slice(i, i + 10);
      const entryById = new Map<string, NotificationQueueMessage>();
      const entries = chunk.map((msg, idx) => {
        const id = `m_${i + idx}`;
        entryById.set(id, msg);
        return {
          Id: id,
          MessageBody: JSON.stringify(msg),
          MessageAttributes: buildSqsAttributes(msg),
        };
      });

      const res = await this.sqs.send(
        new SendMessageBatchCommand({
          QueueUrl: this.queueUrl,
          Entries: entries,
        })
      );

      succeeded += res.Successful?.length ?? 0;
      for (const fail of res.Failed ?? []) {
        const msg = fail.Id ? entryById.get(fail.Id) : undefined;
        if (msg) failed.push(msg);
      }
    }

    return { succeeded, failed };
  }
}

/**
 * Local in-process async queue that processes fanout and delivery messages through
 * the exact same NotificationProcessor (including paginated fan-out, worker-level
 * idempotency, retries on retryable errors, and non-voter re-check).
 */
export class InProcessNotificationQueue implements NotificationQueue {
  private readonly buffer: NotificationQueueMessage[] = [];
  private draining = false;

  constructor(private readonly processor: NotificationProcessor) {}

  async enqueue(message: NotificationQueueMessage): Promise<void> {
    this.buffer.push(message);
    if (!this.draining) {
      await this.drain();
    }
  }

  async enqueueBatch(messages: NotificationQueueMessage[]): Promise<BatchEnqueueResult> {
    this.buffer.push(...messages);
    if (!this.draining) {
      await this.drain();
    }
    return { succeeded: messages.length, failed: [] };
  }

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while (this.buffer.length > 0) {
        const next = this.buffer.shift()!;
        if (next.messageType === 'fanout') {
          await this.processor.processFanout(next, this);
        } else {
          await this.processor.processEnvelopeWithRetries(next.envelope, 2);
        }
      }
    } finally {
      this.draining = false;
    }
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
    private readonly adapters: Record<NotificationChannel, ChannelAdapter>,
    private readonly publicAppUrl = 'http://localhost:5173'
  ) {}

  buildVoteUrl(pollId: string): string {
    return `${this.publicAppUrl.replace(/\/+$/, '')}/vote/${encodeURIComponent(pollId)}`;
  }

  /**
   * Asynchronous, paginated bulk fan-out executed in the worker Lambda (never synchronously in API requests).
   * - Reads one page of event employees via cursor pagination.
   * - Creates idempotent NotificationDeliveryRecord entries.
   * - Re-enqueues any jobs still in 'queued' state to recover from prior partial batch failures.
   * - Enqueues per-recipient delivery messages in SQS batches, then chains the next cursor page.
   */
  async processFanout(
    fanout: NotificationFanoutMessage,
    queue: NotificationQueue
  ): Promise<{ enqueued: number; deduplicated: number; hasMore: boolean }> {
    const [event, poll] = await Promise.all([
      this.repo.getEvent(fanout.eventId),
      this.repo.getPoll(fanout.pollId),
    ]);

    if (!event || !poll || poll.status !== 'active' || event.status !== 'active') {
      return { enqueued: 0, deduplicated: 0, hasMore: false };
    }
    if (Date.now() > Date.parse(poll.deadline) || Date.now() > Date.parse(event.closingTime)) {
      return { enqueued: 0, deduplicated: 0, hasMore: false };
    }

    const page = await this.repo.listEmployeesPage(event.id, {
      limit: fanout.pageSize ?? 25,
      cursor: fanout.cursor,
    });

    let votedKeys: Set<string> | undefined;
    if (fanout.kind === 'reminder') {
      const participations = await this.repo.listVoterParticipations(poll.id);
      votedKeys = new Set<string>();
      for (const p of participations) {
        votedKeys.add(p.identityKey);
        if (p.identityKeys) {
          for (const k of p.identityKeys) votedKeys.add(k);
        }
      }
    }

    const voteUrl = this.buildVoteUrl(poll.id);
    const messagesToEnqueue: NotificationQueueMessage[] = [];
    let deduplicated = 0;

    for (const employee of page.items) {
      if (votedKeys) {
        const empKeys = getEmployeeIdentityKeys(employee);
        if (empKeys.some((k) => votedKeys!.has(k))) {
          continue;
        }
      }

      const stableEmpKey = getEmployeeIdentityKey(employee);
      for (const channel of fanout.channels) {
        const idempotencyKey = `${poll.id}:${fanout.kind}:${fanout.batchId}:${stableEmpKey}:${channel}`;
        const now = new Date().toISOString();
        const job: NotificationDeliveryRecord = {
          id: `ntf_${crypto.randomUUID().slice(0, 12)}`,
          idempotencyKey,
          eventId: event.id,
          pollId: poll.id,
          employeeRecordId: employee.id,
          channel,
          kind: fanout.kind,
          status: 'queued',
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        };

        const { created, record } = await this.repo.createNotificationJobIdempotent(job);
        if (!created && record.status !== 'queued') {
          deduplicated += 1;
          continue;
        }

        messagesToEnqueue.push({
          messageType: 'delivery',
          envelope: {
            jobId: record.id,
            idempotencyKey: record.idempotencyKey,
            eventId: event.id,
            eventTitle: event.title,
            pollId: poll.id,
            pollTitle: poll.title,
            pollDeadline: poll.deadline,
            voteUrl,
            channel,
            kind: fanout.kind,
            employee,
          },
        });
      }
    }

    let enqueued = 0;
    if (messagesToEnqueue.length > 0) {
      const batchResult = await queue.enqueueBatch(messagesToEnqueue);
      enqueued = batchResult.succeeded;
      if (batchResult.failed.length > 0) {
        throw new Error(
          `Partial fan-out enqueue failure: ${batchResult.failed.length} of ${messagesToEnqueue.length} delivery messages failed to enqueue.`
        );
      }
    }

    if (page.nextCursor) {
      await queue.enqueue({
        ...fanout,
        cursor: page.nextCursor,
      });
    }

    safeLog('info', 'notification.fanout_page_processed', {
      pollId: poll.id,
      batchId: fanout.batchId,
      kind: fanout.kind,
      enqueued,
      deduplicated,
      hasMore: Boolean(page.nextCursor),
    });

    return { enqueued, deduplicated, hasMore: Boolean(page.nextCursor) };
  }

  /**
   * Worker-level idempotent delivery processor.
   * Atomically claims the job in DynamoDB (`queued|failed -> sending`) before calling
   * any external provider so duplicate SQS deliveries never send duplicate messages.
   */
  async processEnvelope(
    envelope: NotificationEnvelope
  ): Promise<{ retryable: boolean; skippedDuplicate?: boolean }> {
    const now = new Date().toISOString();

    const claim = await this.repo.claimNotificationJob(envelope.pollId, envelope.jobId, now);
    if (claim === 'already_completed' || claim === 'not_found') {
      return { retryable: false, skippedDuplicate: true };
    }
    if (claim === 'in_flight') {
      return { retryable: true, skippedDuplicate: true };
    }

    // Revalidate event/poll active status, deadlines, employee eligibility, and latest consent at delivery time
    const [event, poll, currentEmployee] = await Promise.all([
      this.repo.getEvent(envelope.eventId),
      this.repo.getPoll(envelope.pollId),
      this.repo.getEmployee(envelope.eventId, envelope.employee.id),
    ]);

    const nowMs = Date.now();
    if (
      !event ||
      !poll ||
      poll.eventId !== event.id ||
      event.status !== 'active' ||
      poll.status !== 'active' ||
      nowMs > Date.parse(event.closingTime) ||
      nowMs > Date.parse(poll.deadline)
    ) {
      await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        status: 'skipped_poll_closed',
        reason: 'Event or poll is closed or past its deadline at delivery time.',
        updatedAt: new Date().toISOString(),
      });
      safeLog('info', 'notification.processed', {
        pollId: envelope.pollId,
        channel: envelope.channel,
        kind: envelope.kind,
        status: 'skipped_poll_closed',
      });
      return { retryable: false };
    }

    if (!currentEmployee) {
      await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        status: 'skipped_not_eligible',
        reason: 'Employee is no longer on the eligible event roster at delivery time.',
        updatedAt: new Date().toISOString(),
      });
      safeLog('info', 'notification.processed', {
        pollId: envelope.pollId,
        channel: envelope.channel,
        kind: envelope.kind,
        status: 'skipped_not_eligible',
      });
      return { retryable: false };
    }

    if (envelope.channel === 'whatsapp' && !currentEmployee.whatsappOptIn) {
      await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        status: 'skipped_opt_out',
        reason: 'Recipient has not opted in to WhatsApp notifications at delivery time.',
        updatedAt: new Date().toISOString(),
      });
      safeLog('info', 'notification.processed', {
        pollId: envelope.pollId,
        channel: envelope.channel,
        kind: envelope.kind,
        status: 'skipped_opt_out',
      });
      return { retryable: false };
    }

    if (envelope.channel === 'teams' && !currentEmployee.teamsAuthorized) {
      await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        status: 'skipped_no_teams_consent',
        reason: 'Recipient is not authorized for Microsoft Teams notifications at delivery time.',
        updatedAt: new Date().toISOString(),
      });
      safeLog('info', 'notification.processed', {
        pollId: envelope.pollId,
        channel: envelope.channel,
        kind: envelope.kind,
        status: 'skipped_no_teams_consent',
      });
      return { retryable: false };
    }

    // For reminders, re-verify at delivery time across ALL verified corporate identity keys
    if (envelope.kind === 'reminder') {
      const empKeys = Array.from(
        new Set([
          ...getEmployeeIdentityKeys(currentEmployee),
          ...getEmployeeIdentityKeys(envelope.employee),
        ])
      );
      const existingVote = await this.repo.findVoterParticipationByKeys(envelope.pollId, empKeys);
      if (existingVote) {
        await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
          status: 'skipped_already_voted',
          reason: 'Employee already voted before reminder delivery.',
          updatedAt: new Date().toISOString(),
        });
        safeLog('info', 'notification.processed', {
          pollId: envelope.pollId,
          channel: envelope.channel,
          kind: envelope.kind,
          status: 'skipped_already_voted',
        });
        return { retryable: false };
      }
    }

    const freshEnvelope: NotificationEnvelope = {
      ...envelope,
      eventTitle: event.title,
      pollTitle: poll.title,
      pollDeadline: poll.deadline,
      employee: currentEmployee,
    };

    const adapter = this.adapters[freshEnvelope.channel];
    let result: Awaited<ReturnType<ChannelAdapter['send']>>;
    try {
      result = await adapter.send(freshEnvelope);
    } catch (err) {
      const errorName = err instanceof Error ? err.name : 'UnknownError';
      await this.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        status: 'failed',
        reason: `Unexpected ${freshEnvelope.channel} adapter error (${errorName}).`,
        updatedAt: new Date().toISOString(),
      });
      safeLog('error', 'notification.adapter_exception', {
        pollId: envelope.pollId,
        channel: envelope.channel,
        kind: envelope.kind,
        errorName,
      });
      return { retryable: true };
    }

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
      const { retryable } = await this.processEnvelope(envelope);
      if (!retryable) {
        return;
      }
    }
  }
}
