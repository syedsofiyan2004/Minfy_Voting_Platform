import crypto from 'node:crypto';
import {
  getEmployeeIdentityKeys,
  scheduleReminderSchema,
  sendReminderSchema,
  type AuthIdentity,
  type DeliverySummary,
  type EmployeeRecord,
  type EventRecord,
  type NotificationChannel,
  type NotificationDeliveryRecord,
  type NotificationStatus,
  type PollRecord,
  type ScheduledReminderRecord,
} from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import { BadRequestError, ConflictError, NotFoundError } from '../api/errors.js';
import type { Repository } from '../storage/repository.js';
import type { EventService } from './event-service.js';
import type {
  NotificationFanoutMessage,
  NotificationQueue,
  NotificationQueueMessage,
  ReminderScheduler,
} from '../notifications/types.js';
import { safeLog } from '../api/security.js';

const DELIVERY_STATUS_RANK: Partial<Record<NotificationStatus, number>> = {
  queued: 1,
  sending: 2,
  sent: 3,
  delivered: 4,
  read: 5,
};

export class NotificationService {
  constructor(
    private readonly repo: Repository,
    private readonly eventService: EventService,
    private readonly queue: NotificationQueue,
    private readonly scheduler: ReminderScheduler,
    private readonly config: BackendConfig
  ) {}

  buildVoteUrl(pollId: string): string {
    return `${this.config.publicAppUrl}/vote/${encodeURIComponent(pollId)}`;
  }

  /**
   * Enqueues a single asynchronous fan-out job so bulk recipient pagination and dispatch
   * happen completely outside the synchronous publishPoll API request.
   */
  async enqueuePollInvites(
    event: EventRecord,
    poll: PollRecord,
    channels: NotificationChannel[],
    batchId = 'publish'
  ): Promise<{ enqueued: number; deduplicated: number; fanoutQueued: boolean }> {
    if (channels.length === 0) {
      return { enqueued: 0, deduplicated: 0, fanoutQueued: false };
    }

    const batchPrefix = `${poll.id}:invite:${batchId}:`;
    const beforeCount = (await this.repo.listNotificationJobs(poll.id)).filter((j) =>
      j.idempotencyKey.startsWith(batchPrefix)
    ).length;

    const fanout: NotificationFanoutMessage = {
      messageType: 'fanout',
      batchId,
      eventId: event.id,
      pollId: poll.id,
      channels,
      kind: 'invite',
    };

    await this.queue.enqueue(fanout);

    const afterCount = (await this.repo.listNotificationJobs(poll.id)).filter((j) =>
      j.idempotencyKey.startsWith(batchPrefix)
    ).length;
    const delta = afterCount - beforeCount;

    return {
      enqueued: delta > 0 ? delta : beforeCount > 0 ? 0 : 1,
      deduplicated: beforeCount > 0 && delta === 0 ? beforeCount : 0,
      fanoutQueued: true,
    };
  }

  async sendManualReminder(
    identity: AuthIdentity,
    eventId: string,
    pollId: string,
    input: unknown
  ): Promise<{ pendingCount: number; enqueued: number; deduplicated: number; fanoutQueued: boolean }> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (
      event.status !== 'active' ||
      Date.now() > Date.parse(event.closingTime) ||
      poll.status !== 'active' ||
      Date.now() > Date.parse(poll.deadline)
    ) {
      throw new ConflictError(
        'Reminders can only be sent for active polls before their deadline.',
        'POLL_NOT_ACTIVE'
      );
    }

    const parsed = sendReminderSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid reminder request.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const pendingEmployees = await this.getPendingEmployees(eventId, pollId);
    if (pendingEmployees.length === 0) {
      return { pendingCount: 0, enqueued: 0, deduplicated: 0, fanoutQueued: false };
    }

    const batchId = `manual_${crypto.randomUUID().slice(0, 8)}`;
    await this.queue.enqueue({
      messageType: 'fanout',
      batchId,
      eventId: event.id,
      pollId: poll.id,
      channels: parsed.data.channels,
      kind: 'reminder',
    });

    const jobs = await this.repo.listNotificationJobs(poll.id);
    const batchPrefix = `${poll.id}:reminder:${batchId}:`;
    const batchJobs = jobs.filter((j) => j.idempotencyKey.startsWith(batchPrefix));

    return {
      pendingCount: pendingEmployees.length,
      enqueued: batchJobs.length > 0 ? batchJobs.length : 1,
      deduplicated: 0,
      fanoutQueued: true,
    };
  }

  async scheduleReminder(
    identity: AuthIdentity,
    eventId: string,
    pollId: string,
    input: unknown
  ): Promise<ScheduledReminderRecord> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (poll.status === 'closed') {
      throw new ConflictError('Cannot schedule reminders for a closed poll.', 'POLL_CLOSED');
    }

    const parsed = scheduleReminderSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid reminder schedule payload.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    if (Date.parse(parsed.data.scheduledAt) > Date.parse(poll.deadline)) {
      throw new BadRequestError(
        'Scheduled reminder time cannot be later than the poll deadline.',
        'REMINDER_AFTER_DEADLINE'
      );
    }

    const reminderId = `rem_${crypto.randomUUID().slice(0, 10)}`;
    const { scheduleName } = await this.scheduler.schedule({
      reminderId,
      eventId,
      pollId,
      scheduledAt: parsed.data.scheduledAt,
      channels: parsed.data.channels,
    });

    const record: ScheduledReminderRecord = {
      id: reminderId,
      eventId,
      pollId,
      scheduledAt: parsed.data.scheduledAt,
      channels: parsed.data.channels,
      status: 'scheduled',
      scheduleName,
      createdBy: identity.subject,
      createdAt: new Date().toISOString(),
    };

    return this.repo.createScheduledReminder(record);
  }

  /**
   * Executed by EventBridge Scheduler Lambda (or triggered in tests) at the scheduled time.
   * Re-checks poll status and enqueues an async reminder fan-out for eligible non-voters.
   */
  async executeScheduledReminder(params: {
    reminderId: string;
    eventId: string;
    pollId: string;
    channels: NotificationChannel[];
  }): Promise<{ enqueued: number; skippedReason?: string }> {
    const [event, poll, reminder] = await Promise.all([
      this.repo.getEvent(params.eventId),
      this.repo.getPoll(params.pollId),
      this.repo.getScheduledReminder(params.pollId, params.reminderId),
    ]);

    if (!event || !poll) {
      return { enqueued: 0, skippedReason: 'EVENT_OR_POLL_MISSING' };
    }
    if (
      poll.status !== 'active' ||
      event.status !== 'active' ||
      Date.now() > Date.parse(poll.deadline) ||
      Date.now() > Date.parse(event.closingTime)
    ) {
      if (reminder && reminder.status === 'scheduled') {
        await this.repo.updateScheduledReminder({
          ...reminder,
          status: 'cancelled',
        });
      }
      return { enqueued: 0, skippedReason: 'POLL_NOT_ACTIVE' };
    }

    const batchId = `sched_${params.reminderId}`;
    await this.queue.enqueue({
      messageType: 'fanout',
      batchId,
      eventId: event.id,
      pollId: poll.id,
      channels: params.channels,
      kind: 'reminder',
    });

    if (reminder) {
      await this.repo.updateScheduledReminder({
        ...reminder,
        status: 'dispatched',
        dispatchedAt: new Date().toISOString(),
      });
    }

    const jobs = await this.repo.listNotificationJobs(poll.id);
    const batchPrefix = `${poll.id}:reminder:${batchId}:`;
    const batchJobs = jobs.filter((j) => j.idempotencyKey.startsWith(batchPrefix));

    return { enqueued: batchJobs.length > 0 ? batchJobs.length : 1 };
  }

  /**
   * Recovery action for partial failures: re-enqueues all 'failed' or stuck 'queued' delivery jobs.
   */
  async retryFailedDeliveries(
    identity: AuthIdentity,
    eventId: string,
    pollId: string
  ): Promise<{ retried: number; failedToEnqueue: number }> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (
      event.status !== 'active' ||
      Date.now() > Date.parse(event.closingTime) ||
      poll.status !== 'active' ||
      Date.now() > Date.parse(poll.deadline)
    ) {
      throw new ConflictError('Cannot retry deliveries for a closed or expired poll.', 'POLL_NOT_ACTIVE');
    }

    const [jobs, employees] = await Promise.all([
      this.repo.listNotificationJobs(pollId),
      this.repo.listEmployees(eventId),
    ]);
    const empById = new Map(employees.map((e) => [e.id, e]));
    const voteUrl = this.buildVoteUrl(poll.id);

    const retryMessages: NotificationQueueMessage[] = [];
    for (const job of jobs) {
      if (job.status !== 'failed' && job.status !== 'queued') continue;
      const employee = empById.get(job.employeeRecordId);
      if (!employee) continue;

      retryMessages.push({
        messageType: 'delivery',
        envelope: {
          jobId: job.id,
          idempotencyKey: job.idempotencyKey,
          eventId: event.id,
          eventTitle: event.title,
          pollId: poll.id,
          pollTitle: poll.title,
          pollDeadline: poll.deadline,
          voteUrl,
          channel: job.channel,
          kind: job.kind,
          employee,
        },
      });
    }

    if (retryMessages.length === 0) {
      return { retried: 0, failedToEnqueue: 0 };
    }

    const result = await this.queue.enqueueBatch(retryMessages);
    return {
      retried: result.succeeded,
      failedToEnqueue: result.failed.length,
    };
  }

  /**
   * Applies a verified Meta WhatsApp delivery-status webhook event to the matching job.
   * Ignores unknown message IDs, deduplicates repeated events, and prevents out-of-order
   * status regression (both by lifecycle rank and provider-reported event timestamp).
   */
  async applyWhatsAppDeliveryStatus(params: {
    providerMessageId: string;
    status: 'sent' | 'delivered' | 'read' | 'failed';
    reason?: string;
    timestamp?: string;
  }): Promise<{ updated: boolean; outcome: 'updated' | 'duplicate' | 'out_of_order' | 'unknown' }> {
    const job = await this.repo.getNotificationJobByProviderMessageId(params.providerMessageId);
    if (!job || job.channel !== 'whatsapp') {
      return { updated: false, outcome: 'unknown' };
    }

    // Exact duplicate of the current status (e.g. Meta webhook retry)
    if (job.status === params.status) {
      return { updated: false, outcome: 'duplicate' };
    }

    // Reject events with a strictly older provider timestamp than an already-applied webhook event
    if (job.providerStatusTimestamp && params.timestamp) {
      const incomingTs = Date.parse(params.timestamp);
      const currentTs = Date.parse(job.providerStatusTimestamp);
      if (Number.isFinite(incomingTs) && Number.isFinite(currentTs) && incomingTs < currentTs) {
        return { updated: false, outcome: 'out_of_order' };
      }
    }

    const currentRank = DELIVERY_STATUS_RANK[job.status] ?? 0;
    const incomingRank = DELIVERY_STATUS_RANK[params.status] ?? 0;

    if (params.status === 'failed') {
      // Never overwrite a confirmed delivered or read message with failed
      if (currentRank >= (DELIVERY_STATUS_RANK.delivered ?? 4)) {
        return { updated: false, outcome: 'out_of_order' };
      }
    } else if (job.status === 'failed') {
      // Never regress a failed delivery back to 'sent' (an earlier Meta lifecycle state)
      if (params.status === 'sent') {
        return { updated: false, outcome: 'out_of_order' };
      }
    } else if (incomingRank <= currentRank) {
      return { updated: false, outcome: 'out_of_order' };
    }

    await this.repo.updateNotificationJob(job.pollId, job.id, {
      status: params.status,
      reason: params.reason ?? job.reason,
      providerStatusTimestamp: params.timestamp ?? job.providerStatusTimestamp,
      updatedAt: params.timestamp ?? new Date().toISOString(),
    });

    safeLog('info', 'whatsapp.webhook_status_applied', {
      pollId: job.pollId,
      jobId: job.id,
      status: params.status,
    });

    return { updated: true, outcome: 'updated' };
  }

  async getDeliverySummary(pollId: string): Promise<DeliverySummary> {
    const jobs = await this.repo.listNotificationJobs(pollId);
    const summary: DeliverySummary = {
      total: jobs.length,
      queued: 0,
      sent: 0,
      delivered: 0,
      read: 0,
      failed: 0,
      skipped: 0,
      byChannel: {
        whatsapp: { queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0 },
        teams: { queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, skipped: 0 },
      },
      byStatus: {},
      skipReasons: {},
    };

    for (const job of jobs) {
      summary.byStatus[job.status] = (summary.byStatus[job.status] ?? 0) + 1;
      const ch = summary.byChannel[job.channel];
      if (job.status === 'queued' || job.status === 'sending') {
        summary.queued += 1;
        ch.queued += 1;
      } else if (job.status === 'sent') {
        summary.sent += 1;
        ch.sent += 1;
      } else if (job.status === 'delivered') {
        summary.delivered += 1;
        ch.delivered += 1;
      } else if (job.status === 'read') {
        summary.delivered += 1;
        summary.read += 1;
        ch.delivered += 1;
        ch.read += 1;
      } else if (job.status === 'failed') {
        summary.failed += 1;
        ch.failed += 1;
      } else {
        summary.skipped += 1;
        ch.skipped += 1;
        summary.skipReasons[job.status] = (summary.skipReasons[job.status] ?? 0) + 1;
      }
    }

    return summary;
  }

  async listDeliveries(
    identity: AuthIdentity,
    eventId: string,
    pollId: string
  ): Promise<NotificationDeliveryRecord[]> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    return this.repo.listNotificationJobs(pollId);
  }

  private async getPendingEmployees(eventId: string, pollId: string): Promise<EmployeeRecord[]> {
    const [employees, participations] = await Promise.all([
      this.repo.listEmployees(eventId),
      this.repo.listVoterParticipations(pollId),
    ]);
    const votedKeys = new Set<string>();
    for (const p of participations) {
      votedKeys.add(p.identityKey);
      if (p.identityKeys) {
        for (const k of p.identityKeys) votedKeys.add(k);
      }
    }

    return employees.filter((emp) => {
      const empKeys = getEmployeeIdentityKeys(emp);
      return !empKeys.some((k) => votedKeys.has(k));
    });
  }
}
