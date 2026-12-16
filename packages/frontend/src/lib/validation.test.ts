import { describe, expect, it } from 'vitest';
import type { PollQuestion } from '@eventvote/shared';
import {
  hasPollErrors,
  isValidCountryCode,
  isValidEmail,
  parseHandlerList,
  validateCsvFile,
  validateEmployeeForm,
  validateEventForm,
  validatePollDraft,
  validateReminderSchedule,
} from './validation';
import { formatRelativeTime, pluralize } from './utils';

const NOW = Date.parse('2026-12-16T10:00:00.000Z');

describe('event form validation', () => {
  const valid = {
    title: 'Annual Town Hall',
    description: '',
    eventDate: '2026-12-20T10:00',
    closingTime: '2026-12-22T10:00',
    coHandlers: '',
  };

  it('accepts a valid form', () => {
    expect(validateEventForm(valid)).toEqual({});
  });

  it('mirrors the server rule that closing time cannot precede the event date', () => {
    const errors = validateEventForm({ ...valid, closingTime: '2026-12-19T10:00' });
    expect(errors.closingTime).toMatch(/earlier than the event date/i);
  });

  it('requires a title and dates', () => {
    const errors = validateEventForm({ ...valid, title: ' ', eventDate: '', closingTime: '' });
    expect(Object.keys(errors).sort()).toEqual(['closingTime', 'eventDate', 'title']);
  });

  it('validates co-handler emails and parses mixed separators', () => {
    expect(parseHandlerList('A@x.com; b@x.com,\nC@x.com')).toEqual(['a@x.com', 'b@x.com', 'c@x.com']);
    expect(validateEventForm({ ...valid, coHandlers: 'ok@x.com, nope' }).coHandlers).toMatch(/nope/);
  });
});

describe('employee and CSV validation', () => {
  it('validates emails', () => {
    expect(isValidEmail('a.b@corp.example')).toBe(true);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail('has space@corp.example')).toBe(false);
  });

  it('validates country codes the way the CSV import endpoint does', () => {
    expect(isValidCountryCode('+1')).toBe(true);
    expect(isValidCountryCode(' +91 ')).toBe(true);
    expect(isValidCountryCode('91')).toBe(false);
    expect(isValidCountryCode('+0')).toBe(false);
    expect(isValidCountryCode('+12345')).toBe(false);
  });

  it('rejects wrong, empty and oversized CSV files', () => {
    expect(validateCsvFile({ name: 'roster.csv', size: 1200 })).toBeNull();
    expect(validateCsvFile({ name: 'roster.xlsx', size: 1200 })).toMatch(/\.csv/);
    expect(validateCsvFile({ name: 'roster.csv', size: 0 })).toMatch(/empty/);
    expect(validateCsvFile({ name: 'roster.csv', size: 2_000_001 })).toMatch(/2 MB/);
  });

  it('requires a name, a valid phone and one identity field', () => {
    const ok = validateEmployeeForm({
      employeeName: 'Asha Rao',
      mobileNumber: '+12025550101',
      corporateEmail: 'asha@corp.example',
      employeeId: '',
    });
    expect(ok.errors).toEqual({});
    expect(ok.normalizedMobile).toBe('+12025550101');

    const bad = validateEmployeeForm({
      employeeName: '',
      mobileNumber: 'abc',
      corporateEmail: '',
      employeeId: '',
    });
    expect(bad.errors.employeeName).toBeDefined();
    expect(bad.errors.mobileNumber).toBeDefined();
    expect(bad.errors.corporateEmail).toMatch(/email or an employee ID/i);
  });
});

describe('poll draft validation', () => {
  const question = (overrides: Partial<PollQuestion> = {}): PollQuestion => ({
    id: 'q1',
    prompt: 'Who wins?',
    type: 'single_choice',
    allowNominationNote: false,
    options: [
      { id: 'a', label: 'Alice' },
      { id: 'b', label: 'Bob' },
    ],
    ...overrides,
  });

  const base = {
    title: '',
    deadline: '2026-12-18T10:00:00.000Z',
    eventClosingTime: '2026-12-22T10:00:00.000Z',
    questions: [question()],
    forPublish: true,
    now: NOW,
  };

  it('accepts a complete poll', () => {
    expect(hasPollErrors(validatePollDraft(base))).toBe(false);
  });

  it('enforces deadline <= event closing time and future deadline on publish', () => {
    expect(validatePollDraft({ ...base, deadline: '2026-12-23T10:00:00.000Z' }).deadline).toMatch(
      /after the event closing time/i
    );
    expect(validatePollDraft({ ...base, deadline: '2026-12-15T10:00:00.000Z' }).deadline).toMatch(/future/i);
    // Drafts may keep a past deadline until they are published.
    expect(
      validatePollDraft({ ...base, deadline: '2026-12-15T10:00:00.000Z', forPublish: false }).deadline
    ).toBeUndefined();
  });

  it('requires two filled, unique options per choice question', () => {
    const errors = validatePollDraft({
      ...base,
      questions: [question({ options: [{ id: 'a', label: 'Alice' }, { id: 'b', label: ' ' }] })],
    });
    expect(errors.questions.q1?.options).toMatch(/at least two/i);
    expect(errors.questions.q1?.optionLabels.b).toBeDefined();

    const dupes = validatePollDraft({
      ...base,
      questions: [question({ options: [{ id: 'a', label: 'Alice' }, { id: 'b', label: 'alice' }] })],
    });
    expect(dupes.questions.q1?.optionLabels.b).toMatch(/duplicate/i);
  });

  it('does not require options for yes/no questions', () => {
    const errors = validatePollDraft({ ...base, questions: [question({ type: 'yes_no', options: [] })] });
    expect(hasPollErrors(errors)).toBe(false);
  });

  it('keeps reminders in the future and before the deadline', () => {
    expect(validatePollDraft({ ...base, scheduledReminderAt: '2026-12-16T09:00:00.000Z' }).reminder).toMatch(
      /future/i
    );
    expect(validatePollDraft({ ...base, scheduledReminderAt: '2026-12-19T10:00:00.000Z' }).reminder).toMatch(
      /before the voting deadline/i
    );
    expect(validatePollDraft({ ...base, scheduledReminderAt: '2026-12-17T10:00:00.000Z' }).reminder).toBeUndefined();
  });

  it('validates a standalone reminder schedule', () => {
    const deadline = '2026-12-18T10:00:00.000Z';
    expect(validateReminderSchedule({ scheduledAt: '', pollDeadline: deadline, now: NOW })).toMatch(/choose/i);
    expect(
      validateReminderSchedule({ scheduledAt: '2026-12-17T10:00:00.000Z', pollDeadline: deadline, now: NOW })
    ).toBeNull();
    expect(
      validateReminderSchedule({ scheduledAt: '2026-12-19T10:00:00.000Z', pollDeadline: deadline, now: NOW })
    ).toMatch(/before the poll deadline/i);
  });
});

describe('formatting helpers', () => {
  it('formats relative times in both directions', () => {
    expect(formatRelativeTime('2026-12-16T12:00:00.000Z', NOW)).toBe('in 2 hours');
    expect(formatRelativeTime('2026-12-14T10:00:00.000Z', NOW)).toBe('2 days ago');
    expect(formatRelativeTime('not a date', NOW)).toBe('');
  });

  it('pluralizes', () => {
    expect(pluralize(1, 'employee')).toBe('1 employee');
    expect(pluralize(3, 'employee')).toBe('3 employees');
    expect(pluralize(2, 'person', 'people')).toBe('2 people');
  });
});
