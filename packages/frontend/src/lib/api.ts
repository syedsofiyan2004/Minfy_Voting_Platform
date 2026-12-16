import type {
  AuthIdentity,
  BallotAnswer,
  CsvImportPreviewResult,
  EmployeeRecord,
  EventRecord,
  NotificationChannel,
  NotificationDeliveryRecord,
  PollQuestion,
  PollRecord,
  PollResultsReport,
  PublishChannelSelection,
  ScheduledReminderRecord,
  VoterPollView,
} from '@eventvote/shared';

export interface IntegrationStatus {
  authMode: 'dev' | 'cognito';
  messagingMode: 'fake' | 'live';
  whatsappConfigured: boolean;
  whatsappTemplateName: string;
  teamsAppInstalled: boolean;
  teamsConfigured: boolean;
  publicAppUrl: string;
}

export interface DevPersonaOption {
  key: string;
  displayName: string;
  role: 'employee' | 'handler' | 'admin';
  corporateEmail?: string;
  employeeId?: string;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

export function setApiBaseUrl(url: string): void {
  apiBaseUrl = url.replace(/\/+$/, '');
}

type AuthHeaderProvider = () => Record<string, string>;
let authHeaderProvider: AuthHeaderProvider = () => ({});

export function setAuthHeaderProvider(provider: AuthHeaderProvider): void {
  authHeaderProvider = provider;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...authHeaderProvider(),
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(init.headers as Record<string, string> | undefined),
  };

  const response = await fetch(`${apiBaseUrl}${path}`, {
    ...init,
    headers,
  });

  if (!response.ok) {
    let code = 'HTTP_ERROR';
    let message = `Request failed (${response.status})`;
    let details: unknown;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (payload.error) {
        code = payload.error.code ?? code;
        message = payload.error.message ?? message;
        details = payload.error.details;
      }
    } catch {
      // Ignore non-JSON error bodies
    }
    throw new ApiClientError(response.status, code, message, details);
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }
  return (await response.text()) as unknown as T;
}

export const api = {
  getMe: () => request<{ user: AuthIdentity; integrations: IntegrationStatus }>('/api/me'),
  getDevPersonas: () => request<{ personas: DevPersonaOption[] }>('/api/dev/personas'),

  // Events
  listEvents: () => request<{ events: EventRecord[] }>('/api/events'),
  getEvent: (eventId: string) => request<{ event: EventRecord }>(`/api/events/${encodeURIComponent(eventId)}`),
  createEvent: (payload: {
    title: string;
    description: string;
    eventDate: string;
    closingTime: string;
    assignedHandlerIds?: string[];
  }) => request<{ event: EventRecord }>('/api/events', { method: 'POST', body: JSON.stringify(payload) }),
  updateEvent: (
    eventId: string,
    payload: Partial<{
      title: string;
      description: string;
      eventDate: string;
      closingTime: string;
      status: 'draft' | 'active' | 'closed';
      assignedHandlerIds: string[];
    }>
  ) =>
    request<{ event: EventRecord }>(`/api/events/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteEvent: (eventId: string) =>
    request<{ deleted: boolean }>(`/api/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' }),

  // Employees
  listEmployees: (eventId: string) =>
    request<{ employees: EmployeeRecord[] }>(`/api/events/${encodeURIComponent(eventId)}/employees`),
  previewEmployeeCsv: (
    eventId: string,
    payload: { csvText: string; defaultCountryCode: string; replaceExisting: boolean }
  ) =>
    request<{ preview: CsvImportPreviewResult }>(
      `/api/events/${encodeURIComponent(eventId)}/employees/import-preview`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  importEmployeeCsv: (
    eventId: string,
    payload: { csvText: string; defaultCountryCode: string; replaceExisting: boolean }
  ) =>
    request<{ importedCount: number; skippedCount: number; employees: EmployeeRecord[] }>(
      `/api/events/${encodeURIComponent(eventId)}/employees/import`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  addEmployee: (
    eventId: string,
    payload: {
      employeeName: string;
      mobileNumber: string;
      corporateEmail?: string;
      employeeId?: string;
      entraObjectId?: string;
      whatsappOptIn: boolean;
      teamsAuthorized: boolean;
    }
  ) =>
    request<{ employee: EmployeeRecord }>(`/api/events/${encodeURIComponent(eventId)}/employees`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateEmployee: (
    eventId: string,
    empId: string,
    payload: Partial<{
      employeeName: string;
      mobileNumber: string;
      corporateEmail: string;
      employeeId: string;
      entraObjectId: string;
      whatsappOptIn: boolean;
      teamsAuthorized: boolean;
    }>
  ) =>
    request<{ employee: EmployeeRecord }>(
      `/api/events/${encodeURIComponent(eventId)}/employees/${encodeURIComponent(empId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  deleteEmployee: (eventId: string, empId: string) =>
    request<{ deleted: boolean }>(
      `/api/events/${encodeURIComponent(eventId)}/employees/${encodeURIComponent(empId)}`,
      { method: 'DELETE' }
    ),

  // Polls
  listPolls: (eventId: string) =>
    request<{ polls: PollRecord[] }>(`/api/events/${encodeURIComponent(eventId)}/polls`),
  getPoll: (eventId: string, pollId: string) =>
    request<{ poll: PollRecord; voteUrl: string }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}`
    ),
  createPoll: (
    eventId: string,
    payload: {
      title: string;
      description?: string;
      deadline: string;
      questions: PollQuestion[];
    }
  ) =>
    request<{ poll: PollRecord }>(`/api/events/${encodeURIComponent(eventId)}/polls`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePoll: (
    eventId: string,
    pollId: string,
    payload: Partial<{
      title: string;
      description?: string;
      deadline: string;
      questions: PollQuestion[];
    }>
  ) =>
    request<{ poll: PollRecord }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),
  publishPoll: (
    eventId: string,
    pollId: string,
    payload: { channels: PublishChannelSelection; scheduledReminderAt?: string }
  ) =>
    request<{ poll: PollRecord; voteUrl: string; notificationsEnqueued: number }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/publish`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  closePoll: (eventId: string, pollId: string) =>
    request<{ poll: PollRecord }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/close`,
      { method: 'POST' }
    ),
  deleteDraftPoll: (eventId: string, pollId: string) =>
    request<{ deleted: boolean }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}`,
      { method: 'DELETE' }
    ),

  // Results, Export & Reminders
  getPollResults: (eventId: string, pollId: string) =>
    request<{ report: PollResultsReport }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/results`
    ),
  downloadPollResultsCsv: async (eventId: string, pollId: string): Promise<string> =>
    request<string>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/results.csv`
    ),
  sendReminder: (eventId: string, pollId: string, channels: NotificationChannel[]) =>
    request<{ pendingCount: number; enqueued: number; deduplicated: number }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/reminders`,
      { method: 'POST', body: JSON.stringify({ channels }) }
    ),
  scheduleReminder: (
    eventId: string,
    pollId: string,
    payload: { scheduledAt: string; channels: NotificationChannel[] }
  ) =>
    request<{ reminder: ScheduledReminderRecord }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/reminders/schedule`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  listDeliveries: (eventId: string, pollId: string) =>
    request<{ deliveries: NotificationDeliveryRecord[] }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/deliveries`
    ),
  retryFailedDeliveries: (eventId: string, pollId: string) =>
    request<{ retried: number; failedToEnqueue: number }>(
      `/api/events/${encodeURIComponent(eventId)}/polls/${encodeURIComponent(pollId)}/deliveries/retry`,
      { method: 'POST' }
    ),

  // Voter endpoints
  getVoterPoll: (pollId: string) =>
    request<VoterPollView>(`/api/vote/${encodeURIComponent(pollId)}`),
  submitBallot: (pollId: string, answers: BallotAnswer[]) =>
    request<{ pollId: string; votedAt: string; status: 'recorded' }>(
      `/api/vote/${encodeURIComponent(pollId)}`,
      { method: 'POST', body: JSON.stringify({ answers }) }
    ),
};
