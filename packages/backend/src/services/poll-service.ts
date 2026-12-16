import crypto from 'node:crypto';
import {
  checkPublishedPollEditAllowed,
  createPollSchema,
  expandChannelSelection,
  publishPollSchema,
  updatePollSchema,
  validatePollDeadline,
  type AuthIdentity,
  type PollRecord,
} from '@eventvote/shared';
import { BadRequestError, ConflictError, NotFoundError } from '../api/errors.js';
import type { Repository } from '../storage/repository.js';
import type { EventService } from './event-service.js';
import type { NotificationService } from './notification-service.js';

export class PollService {
  constructor(
    private readonly repo: Repository,
    private readonly eventService: EventService,
    private readonly notificationService: NotificationService
  ) {}

  async listPolls(identity: AuthIdentity, eventId: string): Promise<PollRecord[]> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    return this.repo.listPollsByEvent(eventId);
  }

  async getPoll(identity: AuthIdentity, eventId: string, pollId: string): Promise<PollRecord> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    return poll;
  }

  async createPoll(identity: AuthIdentity, eventId: string, input: unknown): Promise<PollRecord> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    if (event.status === 'closed') {
      throw new ConflictError('Cannot create polls inside a closed event.', 'EVENT_CLOSED');
    }

    const parsed = createPollSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid poll payload.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const deadlineCheck = validatePollDeadline(parsed.data.deadline, event.closingTime);
    if (!deadlineCheck.valid) {
      throw new BadRequestError(deadlineCheck.message!, 'DEADLINE_EXCEEDS_EVENT');
    }

    const now = new Date().toISOString();
    const poll: PollRecord = {
      id: `poll_${crypto.randomUUID().slice(0, 12)}`,
      eventId,
      title: parsed.data.title,
      description: parsed.data.description,
      status: 'draft',
      deadline: new Date(parsed.data.deadline).toISOString(),
      questions: parsed.data.questions,
      publishChannels: [],
      submissionCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    return this.repo.createPoll(poll);
  }

  async updatePoll(
    identity: AuthIdentity,
    eventId: string,
    pollId: string,
    input: unknown
  ): Promise<PollRecord> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    const existing = await this.repo.getPoll(pollId);
    if (!existing || existing.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }

    const parsed = updatePollSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid poll update payload.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const editGuard = checkPublishedPollEditAllowed(existing, parsed.data);
    if (!editGuard.allowed) {
      throw new ConflictError(editGuard.message!, 'PUBLISHED_POLL_IMMUTABLE');
    }

    const nextDeadline = parsed.data.deadline
      ? new Date(parsed.data.deadline).toISOString()
      : existing.deadline;
    const deadlineCheck = validatePollDeadline(nextDeadline, event.closingTime);
    if (!deadlineCheck.valid) {
      throw new BadRequestError(deadlineCheck.message!, 'DEADLINE_EXCEEDS_EVENT');
    }

    const updated: PollRecord = {
      ...existing,
      title: parsed.data.title ?? existing.title,
      description:
        parsed.data.description !== undefined ? parsed.data.description : existing.description,
      deadline: nextDeadline,
      questions: parsed.data.questions ?? existing.questions,
      updatedAt: new Date().toISOString(),
    };

    return this.repo.updatePoll(updated);
  }

  async publishPoll(
    identity: AuthIdentity,
    eventId: string,
    pollId: string,
    input: unknown
  ): Promise<{
    poll: PollRecord;
    voteUrl: string;
    notificationsEnqueued: number;
  }> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    if (event.status === 'closed') {
      throw new ConflictError('Cannot publish a poll in a closed event.', 'EVENT_CLOSED');
    }

    const existing = await this.repo.getPoll(pollId);
    if (!existing || existing.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (existing.status === 'closed') {
      throw new ConflictError('Closed polls cannot be re-published.', 'POLL_CLOSED');
    }

    const parsed = publishPollSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new BadRequestError('Invalid publish configuration.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const deadlineCheck = validatePollDeadline(existing.deadline, event.closingTime);
    if (!deadlineCheck.valid) {
      throw new BadRequestError(deadlineCheck.message!, 'DEADLINE_EXCEEDS_EVENT');
    }

    // Activate parent event if it is still in draft
    let activeEvent = event;
    if (event.status === 'draft') {
      activeEvent = await this.repo.updateEvent({
        ...event,
        status: 'active',
        updatedAt: new Date().toISOString(),
      });
    }

    const channels = expandChannelSelection(parsed.data.channels);
    const now = new Date().toISOString();
    const publishedPoll = await this.repo.updatePoll({
      ...existing,
      status: 'active',
      publishChannels: [...new Set([...existing.publishChannels, ...channels])],
      publishedAt: existing.publishedAt ?? now,
      updatedAt: now,
    });

    const { enqueued } = await this.notificationService.enqueuePollInvites(
      activeEvent,
      publishedPoll,
      channels,
      'publish'
    );

    if (parsed.data.scheduledReminderAt && channels.length > 0) {
      await this.notificationService.scheduleReminder(identity, eventId, pollId, {
        scheduledAt: parsed.data.scheduledReminderAt,
        channels,
      });
    }

    return {
      poll: publishedPoll,
      voteUrl: this.notificationService.buildVoteUrl(publishedPoll.id),
      notificationsEnqueued: enqueued,
    };
  }

  async closePoll(identity: AuthIdentity, eventId: string, pollId: string): Promise<PollRecord> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const existing = await this.repo.getPoll(pollId);
    if (!existing || existing.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (existing.status === 'closed') {
      return existing;
    }

    const now = new Date().toISOString();
    return this.repo.updatePoll({
      ...existing,
      status: 'closed',
      closedAt: now,
      updatedAt: now,
    });
  }

  async deleteDraftPoll(identity: AuthIdentity, eventId: string, pollId: string): Promise<void> {
    await this.eventService.getAuthorizedEvent(identity, eventId);
    const existing = await this.repo.getPoll(pollId);
    if (!existing || existing.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }
    if (existing.status !== 'draft') {
      throw new ConflictError('Only draft polls can be deleted.', 'POLL_NOT_DRAFT');
    }
    await this.repo.deletePoll(pollId);
  }
}
