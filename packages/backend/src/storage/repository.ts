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
  identityKey: string;
  ballot: AnonymousBallot;
}

export interface Repository {
  // Events
  createEvent(event: EventRecord): Promise<EventRecord>;
  getEvent(eventId: string): Promise<EventRecord | undefined>;
  listEvents(): Promise<EventRecord[]>;
  updateEvent(event: EventRecord): Promise<EventRecord>;
  deleteEvent(eventId: string): Promise<void>;

  // Employees
  listEmployees(eventId: string): Promise<EmployeeRecord[]>;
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

  // Atomic Voting (participation lock strictly separated from anonymous ballot)
  submitBallotAtomic(input: AtomicBallotWriteInput): Promise<VoterParticipation>;
  getVoterParticipation(pollId: string, identityKey: string): Promise<VoterParticipation | undefined>;
  listVoterParticipations(pollId: string): Promise<VoterParticipation[]>;
  listAnonymousBallots(pollId: string): Promise<AnonymousBallot[]>;

  // Notification delivery & deduplication
  createNotificationJobIdempotent(
    job: NotificationDeliveryRecord
  ): Promise<{ created: boolean; record: NotificationDeliveryRecord }>;
  updateNotificationJob(
    pollId: string,
    jobId: string,
    patch: Partial<Pick<NotificationDeliveryRecord, 'status' | 'attempts' | 'providerMessageId' | 'reason' | 'updatedAt'>>
  ): Promise<void>;
  listNotificationJobs(pollId: string): Promise<NotificationDeliveryRecord[]>;

  // Scheduled reminders
  createScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord>;
  getScheduledReminder(pollId: string, reminderId: string): Promise<ScheduledReminderRecord | undefined>;
  listScheduledReminders(pollId: string): Promise<ScheduledReminderRecord[]>;
  updateScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord>;
}
