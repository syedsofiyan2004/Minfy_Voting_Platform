import type {
  AnonymousBallot,
  EmployeeRecord,
  EventRecord,
  NotificationDeliveryRecord,
  PollRecord,
  ScheduledReminderRecord,
  VoterParticipation,
} from '@eventvote/shared';
import { ConflictError } from '../api/errors.js';
import type { AtomicBallotWriteInput, Repository } from './repository.js';

/**
 * Deterministic in-memory repository for isolated local development and integration testing.
 * Mirrors the exact DynamoDB atomic conditional-write semantics for ballots and notification deduplication.
 */
export class MemoryRepository implements Repository {
  private readonly events = new Map<string, EventRecord>();
  private readonly employeesByEvent = new Map<string, Map<string, EmployeeRecord>>();
  private readonly polls = new Map<string, PollRecord>();
  private readonly participationByPoll = new Map<string, Map<string, VoterParticipation>>();
  private readonly ballotsByPoll = new Map<string, AnonymousBallot[]>();
  private readonly notificationsByPoll = new Map<string, Map<string, NotificationDeliveryRecord>>();
  private readonly notificationIdempotencyIndex = new Map<string, NotificationDeliveryRecord>();
  private readonly remindersByPoll = new Map<string, Map<string, ScheduledReminderRecord>>();

  async createEvent(event: EventRecord): Promise<EventRecord> {
    this.events.set(event.id, structuredClone(event));
    return structuredClone(event);
  }

  async getEvent(eventId: string): Promise<EventRecord | undefined> {
    const event = this.events.get(eventId);
    if (!event) return undefined;
    return this.withEventCounts(event);
  }

  async listEvents(): Promise<EventRecord[]> {
    const list: EventRecord[] = [];
    for (const event of this.events.values()) {
      list.push(this.withEventCounts(event));
    }
    return list.sort((a, b) => Date.parse(b.eventDate) - Date.parse(a.eventDate));
  }

  async updateEvent(event: EventRecord): Promise<EventRecord> {
    this.events.set(event.id, structuredClone(event));
    return this.withEventCounts(event);
  }

  async deleteEvent(eventId: string): Promise<void> {
    this.events.delete(eventId);
    this.employeesByEvent.delete(eventId);
    for (const [pollId, poll] of this.polls.entries()) {
      if (poll.eventId === eventId) {
        this.polls.delete(pollId);
        this.participationByPoll.delete(pollId);
        this.ballotsByPoll.delete(pollId);
        this.notificationsByPoll.delete(pollId);
        this.remindersByPoll.delete(pollId);
      }
    }
  }

  async listEmployees(eventId: string): Promise<EmployeeRecord[]> {
    const map = this.employeesByEvent.get(eventId);
    if (!map) return [];
    return [...map.values()]
      .map((e) => structuredClone(e))
      .sort((a, b) => a.employeeName.localeCompare(b.employeeName));
  }

  async getEmployee(eventId: string, employeeRecordId: string): Promise<EmployeeRecord | undefined> {
    const emp = this.employeesByEvent.get(eventId)?.get(employeeRecordId);
    return emp ? structuredClone(emp) : undefined;
  }

  async putEmployee(employee: EmployeeRecord): Promise<EmployeeRecord> {
    let map = this.employeesByEvent.get(employee.eventId);
    if (!map) {
      map = new Map();
      this.employeesByEvent.set(employee.eventId, map);
    }
    map.set(employee.id, structuredClone(employee));
    return structuredClone(employee);
  }

  async deleteEmployee(eventId: string, employeeRecordId: string): Promise<void> {
    this.employeesByEvent.get(eventId)?.delete(employeeRecordId);
  }

  async replaceEmployees(eventId: string, employees: EmployeeRecord[]): Promise<EmployeeRecord[]> {
    const map = new Map<string, EmployeeRecord>();
    for (const emp of employees) {
      map.set(emp.id, structuredClone(emp));
    }
    this.employeesByEvent.set(eventId, map);
    return this.listEmployees(eventId);
  }

  async createPoll(poll: PollRecord): Promise<PollRecord> {
    this.polls.set(poll.id, structuredClone(poll));
    return structuredClone(poll);
  }

  async getPoll(pollId: string): Promise<PollRecord | undefined> {
    const poll = this.polls.get(pollId);
    if (!poll) return undefined;
    const count = this.participationByPoll.get(pollId)?.size ?? poll.submissionCount;
    return { ...structuredClone(poll), submissionCount: count };
  }

  async listPollsByEvent(eventId: string): Promise<PollRecord[]> {
    const result: PollRecord[] = [];
    for (const poll of this.polls.values()) {
      if (poll.eventId === eventId) {
        const count = this.participationByPoll.get(poll.id)?.size ?? poll.submissionCount;
        result.push({ ...structuredClone(poll), submissionCount: count });
      }
    }
    return result.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async updatePoll(poll: PollRecord): Promise<PollRecord> {
    this.polls.set(poll.id, structuredClone(poll));
    return this.getPoll(poll.id) as Promise<PollRecord>;
  }

  async deletePoll(pollId: string): Promise<void> {
    this.polls.delete(pollId);
    this.participationByPoll.delete(pollId);
    this.ballotsByPoll.delete(pollId);
    this.notificationsByPoll.delete(pollId);
    this.remindersByPoll.delete(pollId);
  }

  /**
   * Synchronous single-turn atomic check-and-write simulating DynamoDB TransactWriteItems
   * with ConditionExpression `attribute_not_exists(PK)`.
   */
  async submitBallotAtomic(input: AtomicBallotWriteInput): Promise<VoterParticipation> {
    let locks = this.participationByPoll.get(input.pollId);
    if (!locks) {
      locks = new Map();
      this.participationByPoll.set(input.pollId, locks);
    }

    if (locks.has(input.identityKey)) {
      throw new ConflictError('You have already submitted a vote for this poll.', 'ALREADY_VOTED');
    }

    const participation: VoterParticipation = {
      pollId: input.pollId,
      eventId: input.eventId,
      employeeRecordId: input.employeeRecordId,
      identityKey: input.identityKey,
      votedAt: input.ballot.submittedAt,
    };

    // Atomic commit: lock + separate anonymous ballot + counter update
    locks.set(input.identityKey, participation);

    let ballots = this.ballotsByPoll.get(input.pollId);
    if (!ballots) {
      ballots = [];
      this.ballotsByPoll.set(input.pollId, ballots);
    }
    ballots.push(structuredClone(input.ballot));

    const poll = this.polls.get(input.pollId);
    if (poll) {
      poll.submissionCount = locks.size;
    }

    return structuredClone(participation);
  }

  async getVoterParticipation(
    pollId: string,
    identityKey: string
  ): Promise<VoterParticipation | undefined> {
    const p = this.participationByPoll.get(pollId)?.get(identityKey);
    return p ? structuredClone(p) : undefined;
  }

  async listVoterParticipations(pollId: string): Promise<VoterParticipation[]> {
    const locks = this.participationByPoll.get(pollId);
    if (!locks) return [];
    return [...locks.values()].map((p) => structuredClone(p));
  }

  async listAnonymousBallots(pollId: string): Promise<AnonymousBallot[]> {
    const ballots = this.ballotsByPoll.get(pollId);
    if (!ballots) return [];
    return ballots.map((b) => structuredClone(b));
  }

  async createNotificationJobIdempotent(
    job: NotificationDeliveryRecord
  ): Promise<{ created: boolean; record: NotificationDeliveryRecord }> {
    const existing = this.notificationIdempotencyIndex.get(job.idempotencyKey);
    if (existing) {
      return { created: false, record: structuredClone(existing) };
    }

    const clone = structuredClone(job);
    this.notificationIdempotencyIndex.set(job.idempotencyKey, clone);

    let byPoll = this.notificationsByPoll.get(job.pollId);
    if (!byPoll) {
      byPoll = new Map();
      this.notificationsByPoll.set(job.pollId, byPoll);
    }
    byPoll.set(job.id, clone);
    return { created: true, record: structuredClone(clone) };
  }

  async updateNotificationJob(
    pollId: string,
    jobId: string,
    patch: Partial<
      Pick<
        NotificationDeliveryRecord,
        'status' | 'attempts' | 'providerMessageId' | 'reason' | 'updatedAt'
      >
    >
  ): Promise<void> {
    const existing = this.notificationsByPoll.get(pollId)?.get(jobId);
    if (!existing) return;
    Object.assign(existing, patch);
  }

  async listNotificationJobs(pollId: string): Promise<NotificationDeliveryRecord[]> {
    const map = this.notificationsByPoll.get(pollId);
    if (!map) return [];
    return [...map.values()]
      .map((r) => structuredClone(r))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async createScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord> {
    let map = this.remindersByPoll.get(reminder.pollId);
    if (!map) {
      map = new Map();
      this.remindersByPoll.set(reminder.pollId, map);
    }
    map.set(reminder.id, structuredClone(reminder));
    return structuredClone(reminder);
  }

  async getScheduledReminder(
    pollId: string,
    reminderId: string
  ): Promise<ScheduledReminderRecord | undefined> {
    const r = this.remindersByPoll.get(pollId)?.get(reminderId);
    return r ? structuredClone(r) : undefined;
  }

  async listScheduledReminders(pollId: string): Promise<ScheduledReminderRecord[]> {
    const map = this.remindersByPoll.get(pollId);
    if (!map) return [];
    return [...map.values()]
      .map((r) => structuredClone(r))
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  }

  async updateScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord> {
    let map = this.remindersByPoll.get(reminder.pollId);
    if (!map) {
      map = new Map();
      this.remindersByPoll.set(reminder.pollId, map);
    }
    map.set(reminder.id, structuredClone(reminder));
    return structuredClone(reminder);
  }

  private withEventCounts(event: EventRecord): EventRecord {
    const employeeCount = this.employeesByEvent.get(event.id)?.size ?? 0;
    let pollCount = 0;
    for (const poll of this.polls.values()) {
      if (poll.eventId === event.id) pollCount += 1;
    }
    return {
      ...structuredClone(event),
      employeeCount,
      pollCount,
    };
  }
}
