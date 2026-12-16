import crypto from 'node:crypto';
import {
  getEmployeeIdentityKey,
  scheduleReminderSchema,
  sendReminderSchema,
  type AuthIdentity,
  type DeliverySummary,
  type EmployeeRecord,
  type EventRecord,
  type NotificationChannel,
  type NotificationDeliveryRecord,
  type PollRecord,
  type ScheduledReminderRecord,
} from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import { BadRequestError, ConflictError, NotFoundError } from '../api/errors.js';
import type { Repository } from '../storage/repository.js';
import type { EventService } from './event-service.js';
import type { NotificationEnvelope, NotificationQueue, ReminderScheduler } from '../notifications/types.js';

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

  async enqueuePollInvites(
    event: EventRecord,
    poll: PollRecord,
    channels: NotificationChannel[],
    batchId = 'publish'
  ): Promise<{ enqueued: number; deduplicated: number }> {
    if (channels.length === 0) {
      return { enqueued: 0, deduplicated: 0 };
    }
    const employees = await this.repo.listEmployees(event.id);
    return this.dispatchToRecipients({
      event,
      poll,
      recipients: employees,
      channels,
      kind: 'invite',
      batchId,
    });
  }

  async sendManualReminder(
    identity: AuthIdentity,
    eventId: string,
    pollId: string,
    input: unknown
  ): Promise<{ pendingCount: number; enqueued: number; deduplicated: number }> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (poll.status !== 'active' || Date.now() > Date.parse(poll.deadline)) {
      throw new ConflictError('Reminders can only be sent for active polls before their deadline.', 'POLL_NOT_ACTIVE');
    }

    const parsed = sendReminderSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid reminder request.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const pendingEmployees = await this.getPendingEmployees(eventId, pollId);
    const batchId = `manual_${crypto.randomUUID().slice(0, 8)}`;

    const { enqueued, deduplicated } = await this.dispatchToRecipients({
      event,
      poll,
      recipients: pendingEmployees,
      channels: parsed.data.channels,
      kind: 'reminder',
      batchId,
    });

    return {
      pendingCount: pendingEmployees.length,
      enqueued,
      deduplicated,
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
   * Re-checks poll status and filters strictly to eligible non-voters.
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
    if (poll.status !== 'active' || event.status === 'closed' || Date.now() > Date.parse(poll.deadline)) {
      if (reminder && reminder.status === 'scheduled') {
        await this.repo.updateScheduledReminder({
          ...reminder,
          status: 'cancelled',
        });
      }
      return { enqueued: 0, skippedReason: 'POLL_NOT_ACTIVE' };
    }

    const pendingEmployees = await this.getPendingEmployees(event.id, poll.id);
    const { enqueued } = await this.dispatchToRecipients({
      event,
      poll,
      recipients: pendingEmployees,
      channels: params.channels,
      kind: 'reminder',
      batchId: `sched_${params.reminderId}`,
    });

    if (reminder) {
      await this.repo.updateScheduledReminder({
        ...reminder,
        status: 'dispatched',
        dispatchedAt: new Date().toISOString(),
      });
    }

    return { enqueued };
  }

  async getDeliverySummary(pollId: string): Promise<DeliverySummary> {
    const jobs = await this.repo.listNotificationJobs(pollId);
    const summary: DeliverySummary = {
      total: jobs.length,
      queued: 0,
      sent: 0,
      delivered: 0,
      failed: 0,
      skipped: 0,
      byChannel: {
        whatsapp: { queued: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 },
        teams: { queued: 0, sent: 0, delivered: 0, failed: 0, skipped: 0 },
      },
    };

    for (const job of jobs) {
      const ch = summary.byChannel[job.channel];
      if (job.status === 'queued') {
        summary.queued += 1;
        ch.queued += 1;
      } else if (job.status === 'sent') {
        summary.sent += 1;
        ch.sent += 1;
      } else if (job.status === 'delivered') {
        summary.delivered += 1;
        ch.delivered += 1;
      } else if (job.status === 'failed') {
        summary.failed += 1;
        ch.failed += 1;
      } else {
        summary.skipped += 1;
        ch.skipped += 1;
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
    const votedKeys = new Set(participations.map((p) => p.identityKey));
    const votedRecordIds = new Set(participations.map((p) => p.employeeRecordId));

    return employees.filter(
      (emp) => !votedKeys.has(getEmployeeIdentityKey(emp)) && !votedRecordIds.has(emp.id)
    );
  }

  private async dispatchToRecipients(params: {
    event: EventRecord;
    poll: PollRecord;
    recipients: EmployeeRecord[];
    channels: NotificationChannel[];
    kind: 'invite' | 'reminder';
    batchId: string;
  }): Promise<{ enqueued: number; deduplicated: number }> {
    const voteUrl = this.buildVoteUrl(params.poll.id);
    let enqueued = 0;
    let deduplicated = 0;

    for (const employee of params.recipients) {
      for (const channel of params.channels) {
        const idempotencyKey = `${params.poll.id}:${params.kind}:${params.batchId}:${employee.id}:${channel}`;
        const now = new Date().toISOString();
        const job: NotificationDeliveryRecord = {
          id: `ntf_${crypto.randomUUID().slice(0, 12)}`,
          idempotencyKey,
          eventId: params.event.id,
          pollId: params.poll.id,
          employeeRecordId: employee.id,
          channel,
          kind: params.kind,
          status: 'queued',
          attempts: 0,
          createdAt: now,
          updatedAt: now,
        };

        const { created, record } = await this.repo.createNotificationJobIdempotent(job);
        if (!created) {
          deduplicated += 1;
          continue;
        }

        const envelope: NotificationEnvelope = {
          jobId: record.id,
          idempotencyKey,
          eventId: params.event.id,
          eventTitle: params.event.title,
          pollId: params.poll.id,
          pollTitle: params.poll.title,
          pollDeadline: params.poll.deadline,
          voteUrl,
          channel,
          kind: params.kind,
          employee,
        };

        await this.queue.enqueue(envelope);
        enqueued += 1;
      }
    }

    return { enqueued, deduplicated };
  }
}
