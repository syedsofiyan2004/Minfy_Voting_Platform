import type { PollQuestion } from '@eventvote/shared';
import { normalizePhoneNumber } from '@eventvote/shared';

/**
 * Client-side validation that mirrors (never replaces) the server-side Zod schemas and
 * business rules in @eventvote/shared. Its only job is fast, specific feedback.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

function validDate(value: string): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/* ------------------------------ Events ------------------------------ */

export function parseHandlerList(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export interface EventFormInput {
  title: string;
  description: string;
  eventDate: string; // datetime-local value
  closingTime: string; // datetime-local value
  coHandlers: string;
}

export type EventFormErrors = Partial<
  Record<'title' | 'description' | 'eventDate' | 'closingTime' | 'coHandlers', string>
>;

export function validateEventForm(input: EventFormInput): EventFormErrors {
  const errors: EventFormErrors = {};
  const title = input.title.trim();
  if (title.length < 2) errors.title = 'Enter an event title (at least 2 characters).';
  else if (title.length > 140) errors.title = 'Event title must be 140 characters or fewer.';

  if (input.description.trim().length > 2000) {
    errors.description = 'Description must be 2000 characters or fewer.';
  }

  const eventMs = validDate(input.eventDate);
  const closeMs = validDate(input.closingTime);
  if (eventMs === null) errors.eventDate = 'Choose the event date and time.';
  if (closeMs === null) errors.closingTime = 'Choose when the event closes.';
  else if (eventMs !== null && closeMs < eventMs) {
    errors.closingTime = 'Closing time cannot be earlier than the event date.';
  }

  const handlers = parseHandlerList(input.coHandlers);
  if (handlers.length > 25) errors.coHandlers = 'You can assign at most 25 co-handlers.';
  else {
    const bad = handlers.find((h) => !isValidEmail(h));
    if (bad) errors.coHandlers = `“${bad}” is not a valid email address.`;
  }
  return errors;
}

/* ----------------------------- Employees ---------------------------- */

export const MAX_CSV_BYTES = 2_000_000;

export function isValidCountryCode(value: string): boolean {
  return /^\+[1-9]\d{0,3}$/.test(value.trim());
}

export function validateCsvFile(file: { name: string; size: number }): string | null {
  if (!/\.csv$/i.test(file.name)) return 'Please choose a .csv file.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_CSV_BYTES) return 'This file is larger than 2 MB. Split it into smaller files.';
  return null;
}

export interface EmployeeFormInput {
  employeeName: string;
  mobileNumber: string;
  corporateEmail: string;
  employeeId: string;
}

export type EmployeeFormErrors = Partial<
  Record<'employeeName' | 'mobileNumber' | 'corporateEmail' | 'employeeId', string>
>;

export function validateEmployeeForm(input: EmployeeFormInput): {
  errors: EmployeeFormErrors;
  normalizedMobile: string;
} {
  const errors: EmployeeFormErrors = {};
  if (!input.employeeName.trim()) errors.employeeName = 'Enter the employee’s full name.';
  else if (input.employeeName.trim().length > 120) errors.employeeName = 'Name must be 120 characters or fewer.';

  // Same normalisation (and +1 default for bare 10-digit numbers) the server applies.
  const phone = normalizePhoneNumber(input.mobileNumber);
  if (!phone.valid) errors.mobileNumber = phone.error ?? 'Enter a valid mobile number, e.g. +12025550101.';

  const email = input.corporateEmail.trim();
  const empId = input.employeeId.trim();
  if (email && !isValidEmail(email)) errors.corporateEmail = 'Enter a valid corporate email address.';
  if (!email && !empId) {
    errors.corporateEmail = 'Provide a corporate email or an employee ID so votes match a verified identity.';
  }
  if (empId.length > 64) errors.employeeId = 'Employee ID must be 64 characters or fewer.';
  return { errors, normalizedMobile: phone.valid ? phone.normalized : input.mobileNumber.trim() };
}

/* ------------------------------- Polls ------------------------------ */

export interface PollDraftInput {
  title: string;
  /** datetime-local value */
  deadline: string;
  eventClosingTime: string; // ISO
  questions: PollQuestion[];
  /** datetime-local value, only relevant when notifying */
  scheduledReminderAt?: string;
  /** True when the user is publishing (stricter: deadline must be in the future). */
  forPublish: boolean;
  now?: number;
}

export interface QuestionErrors {
  prompt?: string;
  options?: string;
  optionLabels: Record<string, string>;
}

export interface PollDraftErrors {
  title?: string;
  deadline?: string;
  reminder?: string;
  questions: Record<string, QuestionErrors>;
}

export function hasPollErrors(errors: PollDraftErrors): boolean {
  return (
    Boolean(errors.title || errors.deadline || errors.reminder) ||
    Object.values(errors.questions).some(
      (q) => q.prompt || q.options || Object.keys(q.optionLabels).length > 0
    )
  );
}

export function validatePollDraft(input: PollDraftInput): PollDraftErrors {
  const now = input.now ?? Date.now();
  const errors: PollDraftErrors = { questions: {} };

  if (input.title.trim().length > 160) errors.title = 'Poll title must be 160 characters or fewer.';

  const deadlineMs = validDate(input.deadline);
  const closeMs = validDate(input.eventClosingTime);
  if (deadlineMs === null) errors.deadline = 'Choose when voting closes.';
  else {
    if (closeMs !== null && deadlineMs > closeMs) {
      errors.deadline = 'Voting cannot close after the event closing time.';
    } else if (input.forPublish && deadlineMs <= now) {
      errors.deadline = 'The voting deadline must be in the future.';
    }
  }

  if (input.scheduledReminderAt) {
    const remMs = validDate(input.scheduledReminderAt);
    if (remMs === null) errors.reminder = 'Enter a valid reminder time.';
    else if (remMs <= now) errors.reminder = 'The reminder must be scheduled in the future.';
    else if (deadlineMs !== null && remMs > deadlineMs) {
      errors.reminder = 'The reminder must be before the voting deadline.';
    }
  }

  for (const question of input.questions) {
    const q: QuestionErrors = { optionLabels: {} };
    const prompt = question.prompt.trim();
    if (prompt.length < 2) q.prompt = 'Enter the question voters will see.';
    else if (prompt.length > 400) q.prompt = 'Questions must be 400 characters or fewer.';

    if (question.type !== 'yes_no') {
      const seen = new Map<string, string>();
      let filled = 0;
      for (const option of question.options) {
        const label = option.label.trim();
        if (!label) {
          q.optionLabels[option.id] = 'Enter an option or remove this row.';
          continue;
        }
        filled += 1;
        if (label.length > 180) q.optionLabels[option.id] = 'Options must be 180 characters or fewer.';
        const key = option.linkedEmployeeRecordId ?? `label:${label.toLowerCase()}`;
        if (seen.has(key)) q.optionLabels[option.id] = 'This option is a duplicate.';
        seen.set(key, option.id);
      }
      if (filled < 2) q.options = 'Add at least two options.';
      else if (question.options.length > 50) q.options = 'A question can have at most 50 options.';
    }

    if (q.prompt || q.options || Object.keys(q.optionLabels).length > 0) {
      errors.questions[question.id] = q;
    }
  }

  return errors;
}

/* ------------------------------ Reminders --------------------------- */

export function validateReminderSchedule(input: {
  scheduledAt: string; // datetime-local
  pollDeadline: string; // ISO
  now?: number;
}): string | null {
  const now = input.now ?? Date.now();
  const at = validDate(input.scheduledAt);
  if (at === null) return 'Choose when to send the reminder.';
  if (at <= now) return 'Choose a time in the future.';
  const deadline = validDate(input.pollDeadline);
  if (deadline !== null && at > deadline) return 'The reminder must be before the poll deadline.';
  return null;
}
