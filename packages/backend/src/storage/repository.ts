import type {
  AnonymousBallot,
  EmployeeRecord,
  EventRecord,
  NotificationDeliveryRecord,
  PollRecord,
  ScheduledReminderRecord,
  VoterParticipation,
} from '@eventvote/shared';

export interface AtomicBallotWriteInput {
  pollId: string;
  eventId: string;
  employeeRecordId: string;
  /** Observed updatedAt timestamp of the matched employee record to guard against concurrent roster edits */
  expectedEmployeeUpdatedAt: string;
  /** Observed authoritative corporate identity fields of the matched employee record */
  expectedEmployeeIdentity: {
    entraObjectId?: string;
    corporateEmail?: string;
    employeeId?: string;
  };
  /** Primary canonical verified identity key (prefers Entra OID -> email -> employeeId) */
  identityKey: string;
  /** All verified corporate identity keys to lock atomically against duplicate voting */
  identityKeys: string[];
  /** Canonical UTC ISO-8601 timestamp enforced against poll.deadline and event.closingTime */
  nowIso: string;
  ballot: AnonymousBallot;
}

export interface PageResult<T> {
  items: T[];
  nextCursor?: string;
}

export type ClaimNotificationJobResult = 'claimed' | 'already_completed' | 'in_flight' | 'not_found';

export interface Repository {
  // Events
  createEvent(event: EventRecord): Promise<EventRecord>;
  getEvent(eventId: string): Promise<EventRecord | undefined>;
  listEvents(): Promise<EventRecord[]>;
  updateEvent(event: EventRecord): Promise<EventRecord>;
  deleteEvent(eventId: string): Promise<void>;

  // Employees
  listEmployees(eventId: string): Promise<EmployeeRecord[]>;
  listEmployeesPage(
    eventId: string,
    options?: { limit?: number; cursor?: string }
  ): Promise<PageResult<EmployeeRecord>>;
  getEmployee(eventId: string, employeeRecordId: string): Promise<EmployeeRecord | undefined>;
  putEmployee(employee: EmployeeRecord): Promise<EmployeeRecord>;
  deleteEmployee(eventId: string, employeeRecordId: string): Promise<void>;
  replaceEmployees(eventId: string, employees: EmployeeRecord[]): Promise<EmployeeRecord[]>;

  // Polls
  createPoll(poll: PollRecord): Promise<PollRecord>;
  getPoll(pollId: string): Promise<PollRecord | undefined>;
  listPollsByEvent(eventId: string): Promise<PollRecord[]>;
  updatePoll(poll: PollRecord): Promise<PollRecord>;
  deletePoll(pollId: string): Promise<void>;

  // Atomic Voting (participation locks strictly separated from anonymous ballot)
  submitBallotAtomic(input: AtomicBallotWriteInput): Promise<VoterParticipation>;
  getVoterParticipation(pollId: string, identityKey: string): Promise<VoterParticipation | undefined>;
  findVoterParticipationByKeys(
    pollId: string,
    identityKeys: string[]
  ): Promise<VoterParticipation | undefined>;
  listVoterParticipations(pollId: string): Promise<VoterParticipation[]>;
  listAnonymousBallots(pollId: string): Promise<AnonymousBallot[]>;

  // Notification delivery, worker-level idempotency & provider status tracking
  createNotificationJobIdempotent(
    job: NotificationDeliveryRecord
  ): Promise<{ created: boolean; record: NotificationDeliveryRecord }>;
  getNotificationJob(pollId: string, jobId: string): Promise<NotificationDeliveryRecord | undefined>;
  getNotificationJobByProviderMessageId(
    providerMessageId: string
  ): Promise<NotificationDeliveryRecord | undefined>;
  claimNotificationJob(
    pollId: string,
    jobId: string,
    nowIso: string,
    staleBeforeIso?: string
  ): Promise<ClaimNotificationJobResult>;
  updateNotificationJob(
    pollId: string,
    jobId: string,
    patch: Partial<
      Pick<
        NotificationDeliveryRecord,
        'status' | 'attempts' | 'providerMessageId' | 'providerStatusTimestamp' | 'reason' | 'updatedAt'
      >
    >
  ): Promise<void>;
  listNotificationJobs(pollId: string): Promise<NotificationDeliveryRecord[]>;

  // Scheduled reminders
  createScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord>;
  getScheduledReminder(pollId: string, reminderId: string): Promise<ScheduledReminderRecord | undefined>;
  listScheduledReminders(pollId: string): Promise<ScheduledReminderRecord[]>;
  updateScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord>;
}
