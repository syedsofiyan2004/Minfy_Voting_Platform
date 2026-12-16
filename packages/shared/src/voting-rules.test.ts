import { describe, expect, it } from 'vitest';
import {
  canHandlerAccessEvent,
  checkPublishedPollEditAllowed,
  matchEmployeeIdentity,
  validateBallotSubmission,
  validatePollDeadline,
} from './voting-rules.js';
import type { EmployeeRecord, EventRecord, PollRecord } from './types.js';

const baseEvent: EventRecord = {
  id: 'evt-1',
  title: 'Annual Town Hall',
  description: 'Company wide event',
  eventDate: '2026-12-20T09:00:00.000Z',
  closingTime: '2026-12-20T18:00:00.000Z',
  status: 'active',
  ownerId: 'handler-1',
  assignedHandlerIds: ['handler-2'],
  employeeCount: 2,
  pollCount: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const empA: EmployeeRecord = {
  id: 'emp-rec-a',
  eventId: 'evt-1',
  employeeName: 'Employee A',
  mobileNumber: '+12025550101',
  corporateEmail: 'employee.a@example.com',
  employeeId: 'EMP-001',
  entraObjectId: 'oid-a',
  whatsappOptIn: true,
  teamsAuthorized: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const empB: EmployeeRecord = {
  id: 'emp-rec-b',
  eventId: 'evt-1',
  employeeName: 'Employee B',
  mobileNumber: '+12025550102',
  corporateEmail: 'employee.b@example.com',
  employeeId: 'EMP-002',
  whatsappOptIn: false,
  teamsAuthorized: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const basePoll: PollRecord = {
  id: 'poll-1',
  eventId: 'evt-1',
  title: 'Employee of the Year',
  status: 'active',
  deadline: '2026-12-20T17:00:00.000Z',
  publishChannels: ['whatsapp'],
  submissionCount: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  questions: [
    {
      id: 'q1',
      prompt: 'Who should win?',
      type: 'single_choice',
      allowNominationNote: true,
      options: [
        {
          id: 'o1',
          label: 'Employee A',
          linkedEmployeeRecordId: 'emp-rec-a',
          linkedEmployeeId: 'EMP-001',
          linkedCorporateEmail: 'employee.a@example.com',
        },
        {
          id: 'o2',
          label: 'Employee B',
          linkedEmployeeRecordId: 'emp-rec-b',
          linkedEmployeeId: 'EMP-002',
          linkedCorporateEmail: 'employee.b@example.com',
        },
      ],
    },
  ],
};

describe('matchEmployeeIdentity', () => {
  it('matches by authoritative corporate identity only (never name/phone)', () => {
    expect(matchEmployeeIdentity({ corporateEmail: 'EMPLOYEE.A@example.com' }, [empA, empB])?.id).toBe('emp-rec-a');
    expect(matchEmployeeIdentity({ employeeId: 'emp-002' }, [empA, empB])?.id).toBe('emp-rec-b');
    expect(matchEmployeeIdentity({ entraObjectId: 'OID-A' }, [empA, empB])?.id).toBe('emp-rec-a');
    expect(matchEmployeeIdentity({}, [empA, empB])).toBeUndefined();
    expect(matchEmployeeIdentity({ corporateEmail: 'unlisted@example.com' }, [empA, empB])).toBeUndefined();
  });

  it('refuses to match a roster row when Entra OID or employee ID contradicts the token', () => {
    expect(
      matchEmployeeIdentity(
        { entraObjectId: 'oid-different', corporateEmail: 'employee.a@example.com' },
        [empA, empB]
      )
    ).toBeUndefined();
    expect(
      matchEmployeeIdentity(
        { corporateEmail: 'employee.b@example.com', employeeId: 'EMP-999' },
        [empA, empB]
      )
    ).toBeUndefined();
  });
});

describe('validateBallotSubmission', () => {
  it('prevents self-voting on linked employee options', () => {
    const res = validateBallotSubmission({
      event: baseEvent,
      poll: basePoll,
      employee: empA,
      answers: [{ questionId: 'q1', selectedOptionIds: ['o1'] }],
      now: new Date('2026-12-19T12:00:00.000Z'),
    });
    expect(res.valid).toBe(false);
    expect(res.code).toBe('SELF_VOTE_FORBIDDEN');
  });

  it('allows voting for another candidate before deadline', () => {
    const res = validateBallotSubmission({
      event: baseEvent,
      poll: basePoll,
      employee: empA,
      answers: [{ questionId: 'q1', selectedOptionIds: ['o2'], nominationNote: 'Great teamwork!' }],
      now: new Date('2026-12-19T12:00:00.000Z'),
    });
    expect(res.valid).toBe(true);
  });

  it('rejects submissions past poll deadline or on closed polls', () => {
    const pastDeadline = validateBallotSubmission({
      event: baseEvent,
      poll: basePoll,
      employee: empA,
      answers: [{ questionId: 'q1', selectedOptionIds: ['o2'] }],
      now: new Date('2026-12-20T17:01:00.000Z'),
    });
    expect(pastDeadline.valid).toBe(false);
    expect(pastDeadline.code).toBe('DEADLINE_PASSED');

    const closedPoll = validateBallotSubmission({
      event: baseEvent,
      poll: { ...basePoll, status: 'closed' },
      employee: empA,
      answers: [{ questionId: 'q1', selectedOptionIds: ['o2'] }],
      now: new Date('2026-12-19T12:00:00.000Z'),
    });
    expect(closedPoll.valid).toBe(false);
    expect(closedPoll.code).toBe('POLL_CLOSED');
  });
});

describe('poll immutability and deadline rules', () => {
  it('enforces poll deadline <= event closing time', () => {
    expect(validatePollDeadline('2026-12-20T17:00:00.000Z', baseEvent.closingTime).valid).toBe(true);
    expect(validatePollDeadline('2026-12-20T19:00:00.000Z', baseEvent.closingTime).valid).toBe(false);
  });

  it('blocks question edits on published polls while allowing deadline updates', () => {
    expect(
      checkPublishedPollEditAllowed(basePoll, { deadline: '2026-12-20T17:30:00.000Z' }).allowed
    ).toBe(true);

    expect(
      checkPublishedPollEditAllowed(basePoll, {
        questions: [{ ...basePoll.questions[0]!, prompt: 'Changed question?' }],
      }).allowed
    ).toBe(false);
  });

  it('enforces handler ownership and assignment RBAC', () => {
    expect(
      canHandlerAccessEvent(
        { subject: 'handler-1', displayName: 'H1', role: 'handler', groups: ['event-handlers'] },
        baseEvent
      )
    ).toBe(true);
    expect(
      canHandlerAccessEvent(
        { subject: 'handler-2', displayName: 'H2', role: 'handler', groups: ['event-handlers'] },
        baseEvent
      )
    ).toBe(true);
    expect(
      canHandlerAccessEvent(
        { subject: 'handler-other', displayName: 'H3', role: 'handler', groups: ['event-handlers'] },
        baseEvent
      )
    ).toBe(false);
    expect(
      canHandlerAccessEvent(
        { subject: 'HANDLER-2', displayName: 'H2', role: 'handler', groups: ['event-handlers'] },
        baseEvent
      )
    ).toBe(true);
    expect(
      canHandlerAccessEvent(
        {
          subject: 'sub-99',
          corporateEmail: 'Handler.Two@Example.com',
          displayName: 'H2',
          role: 'handler',
          groups: ['event-handlers'],
        },
        { ...baseEvent, assignedHandlerIds: ['handler.two@example.com'] }
      )
    ).toBe(true);
    expect(
      canHandlerAccessEvent(
        { subject: 'emp-1', displayName: 'Emp', role: 'employee', groups: [] },
        baseEvent
      )
    ).toBe(false);
  });
});
