import type {
  AnonymousBallot,
  EmployeeRecord,
  EventRecord,
  NotificationDeliveryRecord,
  PollRecord,
  ScheduledReminderRecord,
  VoterParticipation,
} from '@eventvote/shared';
import { ConflictError, ForbiddenError } from '../api/errors.js';
import type {
  AtomicBallotWriteInput,
  ClaimNotificationJobResult,
  PageResult,
  Repository,
} from './repository.js';

const TERMINAL_NOTIFICATION_STATUSES = new Set([
  'sent',
  'delivered',
  'read',
  'skipped_opt_out',
  'skipped_no_teams_consent',
  'skipped_missing_entra_oid',
  'skipped_already_voted',
  'skipped_not_eligible',
  'skipped_poll_closed',
]);

/**
 * Deterministic in-memory repository for isolated local development and integration testing.
 * Mirrors the exact DynamoDB atomic conditional-write semantics for ballots, deadlines,
 * eligibility, multi-key corporate identity locks, pagination, and worker-level idempotency.
 */
export class MemoryRepository implements Repository {
  private readonly events = new Map<string, EventRecord>();
  private readonly employeesByEvent = new Map<string, Map<string, EmployeeRecord>>();
  private readonly polls = new Map<string, PollRecord>();
  private readonly participationByPoll = new Map<string, Map<string, VoterParticipation>>();
  private readonly voterLocksByPoll = new Map<string, Map<string, string>>(); // key -> primaryIdentityKey
  private readonly ballotsByPoll = new Map<string, AnonymousBallot[]>();
  private readonly notificationsByPoll = new Map<string, Map<string, NotificationDeliveryRecord>>();
  private readonly notificationIdempotencyIndex = new Map<string, NotificationDeliveryRecord>();
  private readonly notificationByProviderMessageId = new Map<string, { pollId: string; jobId: string }>();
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
        this.voterLocksByPoll.delete(pollId);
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

  async listEmployeesPage(
    eventId: string,
    options: { limit?: number; cursor?: string } = {}
  ): Promise<PageResult<EmployeeRecord>> {
    const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
    const map = this.employeesByEvent.get(eventId);
    if (!map) return { items: [] };
    const sorted = [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
    const startIdx = options.cursor ? Number(options.cursor) : 0;
    const safeStart = Number.isFinite(startIdx) && startIdx >= 0 ? startIdx : 0;
    const slice = sorted.slice(safeStart, safeStart + limit).map((e) => structuredClone(e));
    const nextCursor = safeStart + limit < sorted.length ? String(safeStart + limit) : undefined;
    return { items: slice, nextCursor };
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
    this.voterLocksByPoll.delete(pollId);
    this.ballotsByPoll.delete(pollId);
    this.notificationsByPoll.delete(pollId);
    this.remindersByPoll.delete(pollId);
  }

  /**
   * Synchronous single-turn atomic check-and-write mirroring DynamoDB TransactWriteItems:
   * verifies event active & closingTime, poll active & deadline, employee existence,
   * and multi-key corporate identity locks atomically before committing.
   */
  async submitBallotAtomic(input: AtomicBallotWriteInput): Promise<VoterParticipation> {
    const event = this.events.get(input.eventId);
    if (!event || event.status !== 'active' || event.closingTime < input.nowIso) {
      throw new ConflictError('This event is closed or past its closing time.', 'EVENT_CLOSED');
    }

    const poll = this.polls.get(input.pollId);
    if (!poll || poll.eventId !== input.eventId || poll.status !== 'active' || poll.deadline < input.nowIso) {
      throw new ConflictError('This poll is closed or past its voting deadline.', 'POLL_CLOSED');
    }

    const emp = this.employeesByEvent.get(input.eventId)?.get(input.employeeRecordId);
    if (!emp) {
      throw new ForbiddenError(
        'Your corporate identity is not on the eligible employee list for this event.',
        'NOT_ELIGIBLE'
      );
    }

    const identityMatchesExact =
      emp.updatedAt === input.expectedEmployeeUpdatedAt &&
      (emp.entraObjectId ?? undefined) === (input.expectedEmployeeIdentity.entraObjectId ?? undefined) &&
      (emp.corporateEmail ?? undefined) === (input.expectedEmployeeIdentity.corporateEmail ?? undefined) &&
      (emp.employeeId ?? undefined) === (input.expectedEmployeeIdentity.employeeId ?? undefined);

    if (!identityMatchesExact) {
      const stillMatchesIdentity =
        (Boolean(input.expectedEmployeeIdentity.entraObjectId) &&
          emp.entraObjectId === input.expectedEmployeeIdentity.entraObjectId) ||
        (Boolean(input.expectedEmployeeIdentity.corporateEmail) &&
          emp.corporateEmail === input.expectedEmployeeIdentity.corporateEmail) ||
        (Boolean(input.expectedEmployeeIdentity.employeeId) &&
          emp.employeeId === input.expectedEmployeeIdentity.employeeId);
      if (!stillMatchesIdentity) {
        throw new ForbiddenError(
          'Your corporate identity is no longer matched on the eligible employee list for this event.',
          'NOT_ELIGIBLE'
        );
      }
      throw new ConflictError(
        'The event employee roster was modified while your vote was being submitted. Please retry.',
        'ROSTER_MODIFIED'
      );
    }

    let participations = this.participationByPoll.get(input.pollId);
    if (!participations) {
      participations = new Map();
      this.participationByPoll.set(input.pollId, participations);
    }

    let locks = this.voterLocksByPoll.get(input.pollId);
    if (!locks) {
      locks = new Map();
      this.voterLocksByPoll.set(input.pollId, locks);
    }

    const allKeys = Array.from(new Set([input.identityKey, ...input.identityKeys]));
    if (participations.has(input.identityKey) || allKeys.some((k) => locks!.has(k))) {
      throw new ConflictError('You have already submitted a vote for this poll.', 'ALREADY_VOTED');
    }

    const participation: VoterParticipation = {
      pollId: input.pollId,
      eventId: input.eventId,
      employeeRecordId: input.employeeRecordId,
      identityKey: input.identityKey,
      identityKeys: allKeys,
      votedAt: input.ballot.submittedAt,
    };

    // Atomic commit: canonical participation + all corporate identity locks + separate anonymous ballot + counter
    participations.set(input.identityKey, participation);
    for (const k of allKeys) {
      locks.set(k, input.identityKey);
    }

    let ballots = this.ballotsByPoll.get(input.pollId);
    if (!ballots) {
      ballots = [];
      this.ballotsByPoll.set(input.pollId, ballots);
    }
    ballots.push(structuredClone(input.ballot));

    poll.submissionCount = participations.size;
    poll.updatedAt = input.nowIso;

    return structuredClone(participation);
  }

  async getVoterParticipation(
    pollId: string,
    identityKey: string
  ): Promise<VoterParticipation | undefined> {
    const p = this.participationByPoll.get(pollId)?.get(identityKey);
    return p ? structuredClone(p) : undefined;
  }

  async findVoterParticipationByKeys(
    pollId: string,
    identityKeys: string[]
  ): Promise<VoterParticipation | undefined> {
    const locks = this.voterLocksByPoll.get(pollId);
    const participations = this.participationByPoll.get(pollId);
    for (const key of identityKeys) {
      const primaryKey = locks?.get(key);
      if (primaryKey) {
        const record = participations?.get(primaryKey);
        if (record) return structuredClone(record);
      }
      const direct = participations?.get(key);
      if (direct) return structuredClone(direct);
    }
    return undefined;
  }

  async listVoterParticipations(pollId: string): Promise<VoterParticipation[]> {
    const records = this.participationByPoll.get(pollId);
    if (!records) return [];
    return [...records.values()].map((p) => structuredClone(p));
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

  async getNotificationJob(
    pollId: string,
    jobId: string
  ): Promise<NotificationDeliveryRecord | undefined> {
    const job = this.notificationsByPoll.get(pollId)?.get(jobId);
    return job ? structuredClone(job) : undefined;
  }

  async getNotificationJobByProviderMessageId(
    providerMessageId: string
  ): Promise<NotificationDeliveryRecord | undefined> {
    const ref = this.notificationByProviderMessageId.get(providerMessageId);
    if (!ref) return undefined;
    return this.getNotificationJob(ref.pollId, ref.jobId);
  }

  async claimNotificationJob(
    pollId: string,
    jobId: string,
    nowIso: string,
    staleBeforeIso = new Date(Date.parse(nowIso) - 5 * 60_000).toISOString()
  ): Promise<ClaimNotificationJobResult> {
    const existing = this.notificationsByPoll.get(pollId)?.get(jobId);
    if (!existing) return 'not_found';

    const canClaim =
      existing.status === 'queued' ||
      existing.status === 'failed' ||
      (existing.status === 'sending' && existing.updatedAt < staleBeforeIso);

    if (!canClaim) {
      if (existing.status === 'sending') return 'in_flight';
      if (TERMINAL_NOTIFICATION_STATUSES.has(existing.status)) return 'already_completed';
      return 'in_flight';
    }

    existing.status = 'sending';
    existing.updatedAt = nowIso;
    existing.attempts = (existing.attempts ?? 0) + 1;
    return 'claimed';
  }

  async updateNotificationJob(
    pollId: string,
    jobId: string,
    patch: Partial<
      Pick<
        NotificationDeliveryRecord,
        'status' | 'attempts' | 'providerMessageId' | 'providerStatusTimestamp' | 'reason' | 'updatedAt'
      >
    >
  ): Promise<void> {
    const existing = this.notificationsByPoll.get(pollId)?.get(jobId);
    if (!existing) return;
    Object.assign(existing, patch);
    if (patch.providerMessageId) {
      this.notificationByProviderMessageId.set(patch.providerMessageId, { pollId, jobId });
    }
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
