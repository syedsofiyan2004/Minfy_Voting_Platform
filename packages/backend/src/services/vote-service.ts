import crypto from 'node:crypto';
import {
  exportPollResultsCsv,
  findSelfRestrictedItems,
  getAllParticipationLockKeys,
  getEmployeeIdentityKeys,
  matchEmployeeIdentity,
  submitBallotSchema,
  validateBallotSubmission,
  type AnonymousBallot,
  type AuthIdentity,
  type PollQuestion,
  type PollResultsReport,
  type QuestionResultSummary,
  type VoterPollView,
} from '@eventvote/shared';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../api/errors.js';
import type { Repository } from '../storage/repository.js';
import type { EventService } from './event-service.js';
import type { NotificationService } from './notification-service.js';
import { safeLog } from '../api/security.js';

function sanitizeQuestionsForVoter(questions: PollQuestion[]): PollQuestion[] {
  return questions.map((q) => ({
    id: q.id,
    prompt: q.prompt,
    type: q.type,
    allowNominationNote: q.allowNominationNote,
    maxSelections: q.maxSelections,
    options: q.options.map((opt) => ({
      id: opt.id,
      label: opt.label,
      description: opt.description,
    })),
  }));
}

export class VoteService {
  constructor(
    private readonly repo: Repository,
    private readonly eventService: EventService,
    private readonly notificationService: NotificationService
  ) {}

  async getVoterPollView(identity: AuthIdentity, pollId: string, now = new Date()): Promise<VoterPollView> {
    const poll = await this.repo.getPoll(pollId);
    if (!poll) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }

    const event = await this.repo.getEvent(poll.eventId);
    if (!event) {
      throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
    }

    const employees = await this.repo.listEmployees(event.id);
    const matchedEmployee = matchEmployeeIdentity(identity, employees);

    let alreadyVoted = false;
    let votedAt: string | undefined;
    let selfOptionIds: string[] = [];
    let selfTargetQuestionIds: string[] = [];

    if (matchedEmployee) {
      const lockKeys = getAllParticipationLockKeys(identity, matchedEmployee);
      const participation = await this.repo.findVoterParticipationByKeys(poll.id, lockKeys);
      if (participation) {
        alreadyVoted = true;
        votedAt = participation.votedAt;
      }
      const restricted = findSelfRestrictedItems(poll, matchedEmployee, identity);
      selfOptionIds = restricted.selfOptionIds;
      selfTargetQuestionIds = restricted.selfTargetQuestionIds;
    }

    let eligible = Boolean(matchedEmployee);
    let reason: VoterPollView['eligibility']['reason'];

    if (!matchedEmployee) {
      eligible = false;
      reason = 'NOT_ON_LIST';
    } else if (poll.status === 'draft') {
      eligible = false;
      reason = 'POLL_NOT_PUBLISHED';
    } else if (event.status === 'closed' || now.getTime() > Date.parse(event.closingTime)) {
      eligible = false;
      reason = 'EVENT_CLOSED';
    } else if (poll.status === 'closed') {
      eligible = false;
      reason = 'POLL_CLOSED';
    } else if (now.getTime() > Date.parse(poll.deadline)) {
      eligible = false;
      reason = 'DEADLINE_PASSED';
    }

    // Only expose poll questions and nominee information to eligible employees who can still vote
    const canViewQuestions = eligible && !alreadyVoted;

    return {
      poll: {
        id: poll.id,
        eventId: poll.eventId,
        eventTitle: event.title,
        eventClosingTime: event.closingTime,
        title: matchedEmployee ? poll.title : 'Restricted Event Poll',
        description: matchedEmployee && canViewQuestions ? poll.description : undefined,
        status: poll.status,
        deadline: poll.deadline,
        questions: canViewQuestions ? sanitizeQuestionsForVoter(poll.questions) : [],
      },
      eligibility: {
        eligible,
        reason,
        employeeRecordId: matchedEmployee?.id,
        employeeName: matchedEmployee?.employeeName,
        alreadyVoted,
        votedAt,
        selfOptionIds: canViewQuestions ? selfOptionIds : [],
        selfTargetQuestionIds: canViewQuestions ? selfTargetQuestionIds : [],
      },
    };
  }

  async submitBallot(
    identity: AuthIdentity,
    pollId: string,
    input: unknown,
    now = new Date()
  ): Promise<{ pollId: string; votedAt: string; status: 'recorded' }> {
    const poll = await this.repo.getPoll(pollId);
    if (!poll) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }

    const event = await this.repo.getEvent(poll.eventId);
    if (!event) {
      throw new NotFoundError('Event not found.', 'EVENT_NOT_FOUND');
    }

    const employees = await this.repo.listEmployees(event.id);
    const employee = matchEmployeeIdentity(identity, employees);
    if (!employee) {
      throw new ForbiddenError(
        'Your corporate identity is not on the eligible employee list for this event.',
        'NOT_ELIGIBLE'
      );
    }

    const parsed = submitBallotSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestError('Invalid ballot selections.', 'VALIDATION_ERROR', parsed.error.flatten());
    }

    const validation = validateBallotSubmission({
      event,
      poll,
      employee,
      identity,
      answers: parsed.data.answers,
      now,
    });

    if (!validation.valid) {
      if (validation.code === 'SELF_VOTE_FORBIDDEN') {
        throw new ForbiddenError(validation.message!, validation.code);
      }
      if (
        validation.code === 'POLL_CLOSED' ||
        validation.code === 'DEADLINE_PASSED' ||
        validation.code === 'EVENT_CLOSED' ||
        validation.code === 'POLL_NOT_PUBLISHED'
      ) {
        throw new ConflictError(validation.message!, validation.code);
      }
      throw new BadRequestError(validation.message!, validation.code ?? 'INVALID_ANSWERS');
    }

    const lockKeys = getAllParticipationLockKeys(identity, employee);
    if (lockKeys.length === 0) {
      throw new ForbiddenError(
        'A verified corporate identity (Entra OID, corporate email, or employee ID) is required to vote.',
        'MISSING_CORPORATE_IDENTITY'
      );
    }

    const submittedAt = now.toISOString();
    // Coarsen the anonymous ballot timestamp to the UTC minute so exact millisecond timestamps
    // cannot correlate anonymous BALLOT# records with VOTER# participation records in storage.
    const coarsenedBallotTimestamp = new Date(
      Math.floor(now.getTime() / 60_000) * 60_000
    ).toISOString();

    // Anonymous ballot strictly excludes ALL voter identity fields
    const ballot: AnonymousBallot = {
      id: `bal_${crypto.randomUUID()}`,
      pollId: poll.id,
      eventId: event.id,
      answers: parsed.data.answers.map((ans) => ({
        questionId: ans.questionId,
        selectedOptionIds: [...ans.selectedOptionIds],
        nominationNote: ans.nominationNote?.trim() ? ans.nominationNote.trim() : undefined,
      })),
      submittedAt: coarsenedBallotTimestamp,
    };

    const participation = await this.repo.submitBallotAtomic({
      pollId: poll.id,
      eventId: event.id,
      employeeRecordId: employee.id,
      expectedEmployeeUpdatedAt: employee.updatedAt,
      expectedEmployeeIdentity: {
        entraObjectId: employee.entraObjectId,
        corporateEmail: employee.corporateEmail,
        employeeId: employee.employeeId,
      },
      identityKey: lockKeys[0]!,
      identityKeys: lockKeys,
      nowIso: submittedAt,
      ballot,
    });

    safeLog('info', 'vote.recorded', {
      pollId: poll.id,
      eventId: event.id,
    });

    return {
      pollId: poll.id,
      votedAt: participation.votedAt,
      status: 'recorded',
    };
  }

  /**
   * Privacy-preserving results report:
   * Returns strictly aggregate option counts, turnout, and pending non-voter list.
   * Individual voter selections are never exposed.
   */
  async getPollResults(
    identity: AuthIdentity,
    eventId: string,
    pollId: string
  ): Promise<PollResultsReport> {
    const event = await this.eventService.getAuthorizedEvent(identity, eventId);
    const poll = await this.repo.getPoll(pollId);
    if (!poll || poll.eventId !== eventId) {
      throw new NotFoundError('Poll not found.', 'POLL_NOT_FOUND');
    }

    const [employees, participations, ballots, deliverySummary, scheduledReminders] =
      await Promise.all([
        this.repo.listEmployees(eventId),
        this.repo.listVoterParticipations(pollId),
        this.repo.listAnonymousBallots(pollId),
        this.notificationService.getDeliverySummary(pollId),
        this.repo.listScheduledReminders(pollId),
      ]);

    const votedKeys = new Set<string>();
    for (const p of participations) {
      votedKeys.add(p.identityKey);
      if (p.identityKeys) {
        for (const k of p.identityKeys) votedKeys.add(k);
      }
    }

    const pendingVoters = employees
      .filter((emp) => {
        const empKeys = getEmployeeIdentityKeys(emp);
        return !empKeys.some((k) => votedKeys.has(k));
      })
      .map((emp) => ({
        employeeRecordId: emp.id,
        employeeName: emp.employeeName,
        corporateEmail: emp.corporateEmail,
        employeeId: emp.employeeId,
        mobileNumber: emp.mobileNumber,
        whatsappOptIn: emp.whatsappOptIn,
        teamsAuthorized: emp.teamsAuthorized,
        hasEntraObjectId: Boolean(emp.entraObjectId),
      }));

    const eligibleCount = employees.length;
    const ballotCount = ballots.length;
    const pendingCount = Math.max(0, pendingVoters.length);
    const turnoutPercent = eligibleCount > 0 ? Math.round((ballotCount / eligibleCount) * 1000) / 10 : 0;

    const questions: QuestionResultSummary[] = poll.questions.map((question) => {
      const counts = new Map<string, number>();
      for (const opt of question.options) {
        counts.set(opt.id, 0);
      }

      const notes: string[] = [];
      let totalResponses = 0;

      for (const ballot of ballots) {
        const answer = ballot.answers.find((a) => a.questionId === question.id);
        if (!answer) continue;
        totalResponses += 1;
        for (const optId of answer.selectedOptionIds) {
          counts.set(optId, (counts.get(optId) ?? 0) + 1);
        }
        if (answer.nominationNote) {
          notes.push(answer.nominationNote);
        }
      }

      // Sort notes alphabetically so submission order cannot correlate with vote timestamps
      notes.sort((a, b) => a.localeCompare(b));

      const denom = Math.max(1, totalResponses);

      return {
        questionId: question.id,
        prompt: question.prompt,
        type: question.type,
        totalResponses,
        options: question.options.map((opt) => {
          const count = counts.get(opt.id) ?? 0;
          return {
            optionId: opt.id,
            label: opt.label,
            count,
            percentage: totalResponses > 0 ? Math.round((count / denom) * 1000) / 10 : 0,
          };
        }),
        nominationNotes: notes,
      };
    });

    return {
      pollId: poll.id,
      eventId: event.id,
      eventTitle: event.title,
      pollTitle: poll.title,
      pollStatus: poll.status,
      deadline: poll.deadline,
      eligibleCount,
      ballotCount,
      turnoutPercent,
      pendingCount,
      questions,
      pendingVoters,
      deliverySummary,
      scheduledReminders,
    };
  }

  async exportPollResultsCsv(
    identity: AuthIdentity,
    eventId: string,
    pollId: string
  ): Promise<{ filename: string; csv: string }> {
    const report = await this.getPollResults(identity, eventId, pollId);
    const safeTitle = report.pollTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return {
      filename: `${safeTitle || pollId}-results.csv`,
      csv: exportPollResultsCsv(report),
    };
  }
}
