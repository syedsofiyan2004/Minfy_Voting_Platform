import type {
  AuthIdentity,
  BallotAnswer,
  EmployeeRecord,
  EventRecord,
  PollOption,
  PollQuestion,
  PollRecord,
} from './types.js';

export function normalizeEmail(email: string | undefined): string | undefined {
  if (!email) return undefined;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeEmployeeId(employeeId: string | undefined): string | undefined {
  if (!employeeId) return undefined;
  const trimmed = employeeId.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeEntraObjectId(oid: string | undefined): string | undefined {
  if (!oid) return undefined;
  const trimmed = oid.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Matches an authenticated corporate identity to an event's employee roster.
 * Authoritative corporate identities ONLY: Entra Object ID, corporate email, or employee ID.
 * NEVER matches on display name or phone number alone.
 * Refuses to match a roster row when both the SSO token and the roster row carry
 * an Entra Object ID (or employee ID) that contradicts the other.
 */
export function matchEmployeeIdentity(
  identity: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>,
  employees: EmployeeRecord[]
): EmployeeRecord | undefined {
  const oid = normalizeEntraObjectId(identity.entraObjectId);
  const email = normalizeEmail(identity.corporateEmail);
  const empId = normalizeEmployeeId(identity.employeeId);

  if (!oid && !email && !empId) {
    return undefined;
  }

  const hasConflictingOid = (e: EmployeeRecord): boolean => {
    const empOid = normalizeEntraObjectId(e.entraObjectId);
    return Boolean(oid && empOid && oid !== empOid);
  };

  if (oid) {
    const byOid = employees.find((e) => normalizeEntraObjectId(e.entraObjectId) === oid);
    if (byOid) return byOid;
  }

  if (email) {
    const byEmail = employees.find((e) => {
      if (normalizeEmail(e.corporateEmail) !== email) return false;
      if (hasConflictingOid(e)) return false;
      const rowEmpId = normalizeEmployeeId(e.employeeId);
      if (empId && rowEmpId && empId !== rowEmpId) return false;
      return true;
    });
    if (byEmail) return byEmail;
  }

  if (empId) {
    const byEmpId = employees.find((e) => {
      if (normalizeEmployeeId(e.employeeId) !== empId) return false;
      if (hasConflictingOid(e)) return false;
      return true;
    });
    if (byEmpId) return byEmpId;
  }

  return undefined;
}

/**
 * All stable corporate identity keys present on an authenticated identity.
 * Authoritative corporate identifiers ONLY (Entra OID, corporate email, employee ID).
 */
export function getVerifiedIdentityKeys(
  identity: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>
): string[] {
  const keys: string[] = [];
  const oid = normalizeEntraObjectId(identity.entraObjectId);
  const email = normalizeEmail(identity.corporateEmail);
  const empId = normalizeEmployeeId(identity.employeeId);
  if (oid) keys.push(`oid:${oid}`);
  if (email) keys.push(`email:${email}`);
  if (empId) keys.push(`empid:${empId}`);
  return keys;
}

/**
 * All stable corporate identity keys present on an event roster employee record.
 * Never returns mutable record IDs (`emp_...`) so roster replacements cannot break locks.
 */
export function getEmployeeIdentityKeys(
  employee: Pick<EmployeeRecord, 'entraObjectId' | 'corporateEmail' | 'employeeId'>
): string[] {
  const keys: string[] = [];
  const oid = normalizeEntraObjectId(employee.entraObjectId);
  const email = normalizeEmail(employee.corporateEmail);
  const empId = normalizeEmployeeId(employee.employeeId);
  if (oid) keys.push(`oid:${oid}`);
  if (email) keys.push(`email:${email}`);
  if (empId) keys.push(`empid:${empId}`);
  return keys;
}

/**
 * Deduplicated union of all verified corporate identity keys across the SSO token
 * and the matched roster row, ordered by stability (Entra OID -> corporate email -> employee ID).
 */
export function getAllParticipationLockKeys(
  identity: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>,
  employee?: Pick<EmployeeRecord, 'entraObjectId' | 'corporateEmail' | 'employeeId'>
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const add = (key: string) => {
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push(key);
    }
  };
  for (const k of getVerifiedIdentityKeys(identity)) add(k);
  if (employee) {
    for (const k of getEmployeeIdentityKeys(employee)) add(k);
  }
  return ordered;
}

/**
 * Canonical, stable participation lock key derived from the matched employee record
 * (prefers immutable Entra OID, then corporate email, then employee ID).
 */
export function getEmployeeIdentityKey(employee: EmployeeRecord): string {
  const keys = getEmployeeIdentityKeys(employee);
  if (keys.length > 0) return keys[0]!;
  return `rec:${employee.id}`;
}

export function isOptionLinkedToEmployee(
  option: PollOption,
  employee: EmployeeRecord,
  identity?: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>
): boolean {
  if (option.linkedEmployeeRecordId && option.linkedEmployeeRecordId === employee.id) {
    return true;
  }
  const optOid = normalizeEntraObjectId(option.linkedEntraObjectId);
  const empOid = normalizeEntraObjectId(employee.entraObjectId);
  const idOid = normalizeEntraObjectId(identity?.entraObjectId);
  if (optOid && ((empOid && optOid === empOid) || (idOid && optOid === idOid))) {
    return true;
  }
  const optEmpId = normalizeEmployeeId(option.linkedEmployeeId);
  const empId = normalizeEmployeeId(employee.employeeId);
  const idEmpId = normalizeEmployeeId(identity?.employeeId);
  if (optEmpId && ((empId && optEmpId === empId) || (idEmpId && optEmpId === idEmpId))) {
    return true;
  }
  const optEmail = normalizeEmail(option.linkedCorporateEmail);
  const empEmail = normalizeEmail(employee.corporateEmail);
  const idEmail = normalizeEmail(identity?.corporateEmail);
  if (optEmail && ((empEmail && optEmail === empEmail) || (idEmail && optEmail === idEmail))) {
    return true;
  }
  return false;
}

export function isQuestionTargetingEmployee(
  question: PollQuestion,
  employee: EmployeeRecord,
  identity?: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>
): boolean {
  if (question.targetEmployeeRecordId && question.targetEmployeeRecordId === employee.id) {
    return true;
  }
  const targetOid = normalizeEntraObjectId(question.targetEntraObjectId);
  const empOid = normalizeEntraObjectId(employee.entraObjectId);
  const idOid = normalizeEntraObjectId(identity?.entraObjectId);
  if (targetOid && ((empOid && targetOid === empOid) || (idOid && targetOid === idOid))) {
    return true;
  }
  const targetEmpId = normalizeEmployeeId(question.targetEmployeeId);
  const empId = normalizeEmployeeId(employee.employeeId);
  const idEmpId = normalizeEmployeeId(identity?.employeeId);
  if (targetEmpId && ((empId && targetEmpId === empId) || (idEmpId && targetEmpId === idEmpId))) {
    return true;
  }
  const targetEmail = normalizeEmail(question.targetCorporateEmail);
  const empEmail = normalizeEmail(employee.corporateEmail);
  const idEmail = normalizeEmail(identity?.corporateEmail);
  if (targetEmail && ((empEmail && targetEmail === empEmail) || (idEmail && targetEmail === idEmail))) {
    return true;
  }
  return false;
}

export function findSelfRestrictedItems(
  poll: PollRecord,
  employee: EmployeeRecord,
  identity?: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>
): { selfOptionIds: string[]; selfTargetQuestionIds: string[] } {
  const selfOptionIds: string[] = [];
  const selfTargetQuestionIds: string[] = [];

  for (const question of poll.questions) {
    if (isQuestionTargetingEmployee(question, employee, identity)) {
      selfTargetQuestionIds.push(question.id);
    }
    for (const option of question.options) {
      if (isOptionLinkedToEmployee(option, employee, identity)) {
        selfOptionIds.push(option.id);
      }
    }
  }

  return { selfOptionIds, selfTargetQuestionIds };
}

export interface BallotValidationResult {
  valid: boolean;
  code?:
    | 'EVENT_CLOSED'
    | 'POLL_NOT_PUBLISHED'
    | 'POLL_CLOSED'
    | 'DEADLINE_PASSED'
    | 'INVALID_ANSWERS'
    | 'SELF_VOTE_FORBIDDEN';
  message?: string;
}

export function validateBallotSubmission(params: {
  event: EventRecord;
  poll: PollRecord;
  employee: EmployeeRecord;
  identity?: Pick<AuthIdentity, 'entraObjectId' | 'corporateEmail' | 'employeeId'>;
  answers: BallotAnswer[];
  now?: Date;
}): BallotValidationResult {
  const { event, poll, employee, identity, answers, now = new Date() } = params;

  if (event.status === 'closed' || now.getTime() > Date.parse(event.closingTime)) {
    return {
      valid: false,
      code: 'EVENT_CLOSED',
      message: 'This event has closed and no longer accepts votes.',
    };
  }

  if (poll.status === 'draft') {
    return {
      valid: false,
      code: 'POLL_NOT_PUBLISHED',
      message: 'This poll has not been published yet.',
    };
  }

  if (poll.status === 'closed') {
    return {
      valid: false,
      code: 'POLL_CLOSED',
      message: 'This poll is closed.',
    };
  }

  if (now.getTime() > Date.parse(poll.deadline)) {
    return {
      valid: false,
      code: 'DEADLINE_PASSED',
      message: 'The voting deadline for this poll has passed.',
    };
  }

  const answerMap = new Map<string, BallotAnswer>();
  for (const ans of answers) {
    if (answerMap.has(ans.questionId)) {
      return {
        valid: false,
        code: 'INVALID_ANSWERS',
        message: `Duplicate answer submitted for question ${ans.questionId}.`,
      };
    }
    answerMap.set(ans.questionId, ans);
  }

  for (const question of poll.questions) {
    const targetedSelf = isQuestionTargetingEmployee(question, employee, identity);
    const ans = answerMap.get(question.id);

    if (targetedSelf) {
      if (ans && ans.selectedOptionIds.length > 0) {
        return {
          valid: false,
          code: 'SELF_VOTE_FORBIDDEN',
          message: 'Self-voting is not allowed on a question explicitly targeting you.',
        };
      }
      continue;
    }

    if (!ans) {
      return {
        valid: false,
        code: 'INVALID_ANSWERS',
        message: `Missing answer for question: "${question.prompt}".`,
      };
    }

    const uniqueSelected = new Set(ans.selectedOptionIds);
    if (uniqueSelected.size !== ans.selectedOptionIds.length) {
      return {
        valid: false,
        code: 'INVALID_ANSWERS',
        message: 'Duplicate options selected in the same question.',
      };
    }

    if ((question.type === 'yes_no' || question.type === 'single_choice') && ans.selectedOptionIds.length !== 1) {
      return {
        valid: false,
        code: 'INVALID_ANSWERS',
        message: `Question "${question.prompt}" requires exactly one selection.`,
      };
    }

    if (question.type === 'multiple_choice') {
      if (ans.selectedOptionIds.length < 1) {
        return {
          valid: false,
          code: 'INVALID_ANSWERS',
          message: `Question "${question.prompt}" requires at least one selection.`,
        };
      }
      if (question.maxSelections && ans.selectedOptionIds.length > question.maxSelections) {
        return {
          valid: false,
          code: 'INVALID_ANSWERS',
          message: `Question "${question.prompt}" allows at most ${question.maxSelections} selections.`,
        };
      }
    }

    const optionById = new Map(question.options.map((o) => [o.id, o]));
    for (const optionId of ans.selectedOptionIds) {
      const option = optionById.get(optionId);
      if (!option) {
        return {
          valid: false,
          code: 'INVALID_ANSWERS',
          message: `Invalid option "${optionId}" for question "${question.prompt}".`,
        };
      }
      if (isOptionLinkedToEmployee(option, employee, identity)) {
        return {
          valid: false,
          code: 'SELF_VOTE_FORBIDDEN',
          message: 'You cannot vote for yourself.',
        };
      }
    }

    if (ans.nominationNote && !question.allowNominationNote) {
      return {
        valid: false,
        code: 'INVALID_ANSWERS',
        message: `Nomination notes are not enabled for question "${question.prompt}".`,
      };
    }
  }

  // Reject unknown question IDs
  const validQuestionIds = new Set(poll.questions.map((q) => q.id));
  for (const questionId of answerMap.keys()) {
    if (!validQuestionIds.has(questionId)) {
      return {
        valid: false,
        code: 'INVALID_ANSWERS',
        message: `Unknown question ID: ${questionId}`,
      };
    }
  }

  return { valid: true };
}

export function validatePollDeadline(
  pollDeadline: string,
  eventClosingTime: string
): { valid: boolean; message?: string } {
  const pollMs = Date.parse(pollDeadline);
  const eventMs = Date.parse(eventClosingTime);
  if (Number.isNaN(pollMs) || Number.isNaN(eventMs)) {
    return { valid: false, message: 'Invalid deadline or event closing time.' };
  }
  if (pollMs > eventMs) {
    return {
      valid: false,
      message: 'Poll deadline cannot be later than the event closing time.',
    };
  }
  return { valid: true };
}

/**
 * Prevents edits to published or closed polls that would invalidate existing ballots.
 */
export function checkPublishedPollEditAllowed(
  existing: PollRecord,
  patch: { title?: string; description?: string; deadline?: string; questions?: PollQuestion[] }
): { allowed: boolean; message?: string } {
  if (existing.status === 'draft') {
    return { allowed: true };
  }

  if (existing.status === 'closed') {
    return {
      allowed: false,
      message: 'Closed polls cannot be modified.',
    };
  }

  // Active (published) poll: block any structural question/option changes
  if (patch.questions !== undefined) {
    const existingSerialized = JSON.stringify(existing.questions);
    const nextSerialized = JSON.stringify(patch.questions);
    if (existingSerialized !== nextSerialized) {
      return {
        allowed: false,
        message:
          'Questions, question types, and options cannot be edited after a poll is published because doing so would invalidate submitted ballots.',
      };
    }
  }

  return { allowed: true };
}

export function canHandlerAccessEvent(identity: AuthIdentity, event: EventRecord): boolean {
  if (identity.role === 'admin') return true;
  if (identity.role !== 'handler') return false;
  if (event.ownerId === identity.subject) return true;

  const assigned = new Set(event.assignedHandlerIds.map((s) => s.trim().toLowerCase()));
  if (assigned.has(identity.subject.trim().toLowerCase())) return true;
  const email = normalizeEmail(identity.corporateEmail);
  if (email && assigned.has(email)) return true;
  const oid = normalizeEntraObjectId(identity.entraObjectId);
  if (oid && assigned.has(oid)) return true;
  return false;
}
