import crypto from 'node:crypto';
import {
  canHandlerAccessEvent,
  createEventSchema,
  updateEventSchema,
  type AuthIdentity,
  type EventRecord,
} from '@eventvote/shared';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../api/errors.js';
import { requireHandlerRole } from '../auth/authenticator.js';
import type { Repository } from '../storage/repository.js';

export class EventService {
  constructor(private readonly repo: Repository) {}

  async listAuthorizedEvents(identity: AuthIdentity): Promise<EventRecord[]> {
    requireHandlerRole(identity);
    const all = await this.repo.listEvents();
    return all.filter((event) => canHandlerAccessEvent(identity, event));
  }

  async getAuthorizedEvent(identity: AuthIdentity, eventId: string): Promise<EventRecord> {
    requireHandlerRole(identity);
    const event = await this.repo.getEvent(eventId);
    if (!event) {
      throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
    }
    if (!canHandlerAccessEvent(identity, event)) {
      throw new ForbiddenError(
        'You are not authorized to access or manage this event.',
        'EVENT_ACCESS_DENIED'
      );
    }
    return event;
  }

  async createEvent(identity: AuthIdentity, input: unknown): Promise<EventRecord> {
    requireHandlerRole(identity);
    const parsed = createEventSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid event payload.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const { title, description, eventDate, closingTime, assignedHandlerIds = [] } = parsed.data;
    if (Date.parse(closingTime) < Date.parse(eventDate)) {
      throw new BadRequestError(
        'Event closing time cannot be earlier than the event date.',
        'INVALID_CLOSING_TIME'
      );
    }

    const now = new Date().toISOString();
    const record: EventRecord = {
      id: `evt_${crypto.randomUUID().slice(0, 12)}`,
      title,
      description,
      eventDate: new Date(eventDate).toISOString(),
      closingTime: new Date(closingTime).toISOString(),
      status: 'draft',
      ownerId: identity.subject,
      ownerName: identity.displayName,
      assignedHandlerIds: [...new Set(assignedHandlerIds.map((s) => s.toLowerCase()))],
      employeeCount: 0,
      pollCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    return this.repo.createEvent(record);
  }

  async updateEvent(identity: AuthIdentity, eventId: string, input: unknown): Promise<EventRecord> {
    const existing = await this.getAuthorizedEvent(identity, eventId);
    const parsed = updateEventSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid event update payload.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const data = parsed.data;
    const nextEventDate = data.eventDate ? new Date(data.eventDate).toISOString() : existing.eventDate;
    const nextClosingTime = data.closingTime
      ? new Date(data.closingTime).toISOString()
      : existing.closingTime;

    if (Date.parse(nextClosingTime) < Date.parse(nextEventDate)) {
      throw new BadRequestError(
        'Event closing time cannot be earlier than the event date.',
        'INVALID_CLOSING_TIME'
      );
    }

    // Ensure no poll deadline exceeds the updated event closing time
    if (data.closingTime && Date.parse(data.closingTime) < Date.parse(existing.closingTime)) {
      const polls = await this.repo.listPollsByEvent(eventId);
      const violating = polls.find((p) => Date.parse(p.deadline) > Date.parse(nextClosingTime));
      if (violating) {
        throw new ConflictError(
          `Cannot move event closing time earlier than poll "${violating.title}" deadline.`,
          'POLL_DEADLINE_CONFLICT'
        );
      }
    }

    // If closing the event, automatically close any active polls belonging to it
    if (data.status === 'closed' && existing.status !== 'closed') {
      const polls = await this.repo.listPollsByEvent(eventId);
      const closedAt = new Date().toISOString();
      await Promise.all(
        polls
          .filter((p) => p.status === 'active')
          .map((p) =>
            this.repo.updatePoll({
              ...p,
              status: 'closed',
              closedAt,
              updatedAt: closedAt,
            })
          )
      );
    }

    const updated: EventRecord = {
      ...existing,
      title: data.title ?? existing.title,
      description: data.description ?? existing.description,
      eventDate: nextEventDate,
      closingTime: nextClosingTime,
      status: data.status ?? existing.status,
      assignedHandlerIds: data.assignedHandlerIds
        ? [...new Set(data.assignedHandlerIds.map((s) => s.toLowerCase()))]
        : existing.assignedHandlerIds,
      updatedAt: new Date().toISOString(),
    };

    return this.repo.updateEvent(updated);
  }

  async deleteEvent(identity: AuthIdentity, eventId: string): Promise<void> {
    const existing = await this.getAuthorizedEvent(identity, eventId);
    if (existing.status !== 'draft') {
      throw new ConflictError('Only draft events can be deleted. Close active events instead.', 'EVENT_NOT_DRAFT');
    }
    await this.repo.deleteEvent(eventId);
  }
}
