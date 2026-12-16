export type EventStatus = 'draft' | 'active' | 'closed';
export type PollStatus = 'draft' | 'active' | 'closed';
export type QuestionType = 'yes_no' | 'single_choice' | 'multiple_choice';
export type NotificationChannel = 'whatsapp' | 'teams';
export type PublishChannelSelection = 'none' | 'whatsapp' | 'teams' | 'both';
export type UserRole = 'employee' | 'handler' | 'admin';

export interface AuthIdentity {
  subject: string;
  entraObjectId?: string;
  corporateEmail?: string;
  employeeId?: string;
  displayName: string;
  role: UserRole;
  groups: string[];
}

export interface EventRecord {
  id: string;
  title: string;
  description: string;
  eventDate: string; // ISO date or datetime
  closingTime: string; // ISO datetime
  status: EventStatus;
  ownerId: string;
  ownerName?: string;
  assignedHandlerIds: string[];
  employeeCount: number;
  pollCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EmployeeRecord {
  id: string;
  eventId: string;
  employeeName: string;
  mobileNumber: string; // E.164 normalized
  corporateEmail?: string; // lowercase normalized
  employeeId?: string; // uppercase/trimmed normalized
  entraObjectId?: string; // verified Entra OID for Teams proactive messages
  whatsappOptIn: boolean;
  teamsAuthorized: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PollOption {
  id: string;
  label: string;
  /** Optional handler-provided nominee or option description visible to voters */
  description?: string;
  linkedEmployeeRecordId?: string;
  linkedEmployeeId?: string;
  linkedCorporateEmail?: string;
  linkedEntraObjectId?: string;
}

export interface PollQuestion {
  id: string;
  prompt: string;
  type: QuestionType;
  options: PollOption[];
  allowNominationNote: boolean;
  maxSelections?: number;
  /** Optional target employee for Yes/No questions explicitly about an employee */
  targetEmployeeRecordId?: string;
  targetEmployeeId?: string;
  targetCorporateEmail?: string;
  targetEntraObjectId?: string;
}

export interface PollRecord {
  id: string;
  eventId: string;
  title: string;
  description?: string;
  status: PollStatus;
  deadline: string; // ISO datetime <= event.closingTime
  questions: PollQuestion[];
  publishChannels: NotificationChannel[];
  submissionCount: number;
  publishedAt?: string;
  closedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface BallotAnswer {
  questionId: string;
  selectedOptionIds: string[];
  nominationNote?: string;
}

/**
 * Stored WITHOUT any voter identity fields so individual choices can never be
 * reconstructed or exposed in handler reports.
 */
export interface AnonymousBallot {
  id: string;
  pollId: string;
  eventId: string;
  answers: BallotAnswer[];
  submittedAt: string;
}

/**
 * Atomic participation lock stored separately from AnonymousBallot.
 * Contains ZERO selection data.
 */
export interface VoterParticipation {
  pollId: string;
  eventId: string;
  employeeRecordId: string;
  identityKey: string;
  /** All verified corporate identity keys locked by this participation */
  identityKeys?: string[];
  votedAt: string;
}

export interface QuestionOptionResult {
  optionId: string;
  label: string;
  count: number;
  percentage: number;
}

export interface QuestionResultSummary {
  questionId: string;
  prompt: string;
  type: QuestionType;
  totalResponses: number;
  options: QuestionOptionResult[];
  /** Unlinked, voter-anonymized nomination notes */
  nominationNotes: string[];
}

export interface PendingVoterSummary {
  employeeRecordId: string;
  employeeName: string;
  corporateEmail?: string;
  employeeId?: string;
  mobileNumber: string;
  whatsappOptIn: boolean;
  teamsAuthorized: boolean;
  hasEntraObjectId: boolean;
}

export type NotificationStatus =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'skipped_opt_out'
  | 'skipped_no_teams_consent'
  | 'skipped_missing_entra_oid'
  | 'skipped_already_voted'
  | 'skipped_not_eligible'
  | 'skipped_poll_closed';

export interface NotificationDeliveryRecord {
  id: string;
  idempotencyKey: string;
  eventId: string;
  pollId: string;
  employeeRecordId: string;
  channel: NotificationChannel;
  kind: 'invite' | 'reminder';
  status: NotificationStatus;
  attempts: number;
  providerMessageId?: string;
  /** Provider-reported event timestamp (ISO-8601) used to reject out-of-order status webhooks */
  providerStatusTimestamp?: string;
  reason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelDeliverySummary {
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
}

export interface DeliverySummary {
  total: number;
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
  byChannel: Record<NotificationChannel, ChannelDeliverySummary>;
  byStatus: Partial<Record<NotificationStatus, number>>;
  skipReasons: Partial<Record<NotificationStatus, number>>;
}

export interface ScheduledReminderRecord {
  id: string;
  eventId: string;
  pollId: string;
  scheduledAt: string;
  channels: NotificationChannel[];
  status: 'scheduled' | 'dispatched' | 'cancelled';
  scheduleName?: string;
  createdBy: string;
  createdAt: string;
  dispatchedAt?: string;
}

export interface PollResultsReport {
  pollId: string;
  eventId: string;
  eventTitle: string;
  pollTitle: string;
  pollStatus: PollStatus;
  deadline: string;
  eligibleCount: number;
  ballotCount: number;
  turnoutPercent: number;
  pendingCount: number;
  questions: QuestionResultSummary[];
  pendingVoters: PendingVoterSummary[];
  deliverySummary: DeliverySummary;
  scheduledReminders: ScheduledReminderRecord[];
}

export interface VoterPollView {
  poll: {
    id: string;
    eventId: string;
    eventTitle: string;
    eventClosingTime: string;
    title: string;
    description?: string;
    status: PollStatus;
    deadline: string;
    questions: PollQuestion[];
  };
  eligibility: {
    eligible: boolean;
    reason?: 'NOT_ON_LIST' | 'POLL_CLOSED' | 'DEADLINE_PASSED' | 'EVENT_CLOSED' | 'POLL_NOT_PUBLISHED';
    employeeRecordId?: string;
    employeeName?: string;
    alreadyVoted: boolean;
    votedAt?: string;
    /** Option IDs disabled for this voter due to self-vote prevention */
    selfOptionIds: string[];
    /** Question IDs where the voter is the explicit Yes/No target */
    selfTargetQuestionIds: string[];
  };
}

export interface CsvImportRowIssue {
  field: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface CsvImportPreviewRow {
  rowNumber: number;
  raw: Record<string, string>;
  normalized?: {
    employeeName: string;
    mobileNumber: string;
    corporateEmail?: string;
    employeeId?: string;
    entraObjectId?: string;
    whatsappOptIn: boolean;
    teamsAuthorized: boolean;
  };
  status: 'valid' | 'duplicate' | 'invalid';
  issues: CsvImportRowIssue[];
}

export interface CsvImportPreviewResult {
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  rows: CsvImportPreviewRow[];
}
