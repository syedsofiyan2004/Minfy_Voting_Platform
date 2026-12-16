import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
  type QueryCommandInput,
} from '@aws-sdk/lib-dynamodb';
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

export interface DynamoDbRepositoryOptions {
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  docClient?: DynamoDBDocumentClient;
}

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
 * Single-table DynamoDB repository using atomic TransactWriteItems for vote submission
 * (enforcing event/poll deadlines, eligibility, and multi-key corporate identity locks)
 * and conditional writes for idempotent notification dispatch and worker claims.
 *
 * Key layout:
 * - Event:              PK = EVENT#<eventId>,       SK = META,                 GSI1PK = EVENTS,                GSI1SK = <eventDate>#<eventId>
 * - Employee:           PK = EVENT#<eventId>,       SK = EMP#<empRecordId>
 * - Poll:               PK = POLL#<pollId>,         SK = META,                 GSI1PK = EVENT#<eventId>#POLLS, GSI1SK = <createdAt>#<pollId>
 * - Voter record:       PK = POLL#<pollId>,         SK = VOTER#<primaryKey>    (NO ballot choices stored)
 * - Voter lock (alias): PK = POLL#<pollId>,         SK = VOTER_LOCK#<idKey>    (one per verified corporate identity key)
 * - Anonymous ballot:   PK = POLL#<pollId>,         SK = BALLOT#<randomUuid>   (NO voter identity stored)
 * - Notification lock:  PK = NOTIF_IDEM#<key>,      SK = META                  (attribute_not_exists deduplication)
 * - Notification job:   PK = POLL#<pollId>,         SK = NOTIF#<jobId>,        GSI1PK = PROVIDER_MSG#<msgId> (once sent)
 * - Reminder schedule:  PK = POLL#<pollId>,         SK = REMINDER#<reminderId>
 */
export class DynamoDbRepository implements Repository {
  private readonly docClient: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(tableName: string, region: string, options: DynamoDbRepositoryOptions = {}) {
    if (options.docClient) {
      this.docClient = options.docClient;
    } else {
      const clientConfig: DynamoDBClientConfig = { region };
      if (options.endpoint) {
        clientConfig.endpoint = options.endpoint;
      }
      if (options.credentials) {
        clientConfig.credentials = options.credentials;
      }
      const client = new DynamoDBClient(clientConfig);
      this.docClient = DynamoDBDocumentClient.from(client, {
        marshallOptions: { removeUndefinedValues: true },
      });
    }
    this.tableName = tableName;
  }

  async createEvent(event: EventRecord): Promise<EventRecord> {
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `EVENT#${event.id}`,
          SK: 'META',
          GSI1PK: 'EVENTS',
          GSI1SK: `${event.eventDate}#${event.id}`,
          entityType: 'EVENT',
          ...event,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      })
    );
    return event;
  }

  async getEvent(eventId: string): Promise<EventRecord | undefined> {
    const res = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `EVENT#${eventId}`, SK: 'META' },
      })
    );
    if (!res.Item) return undefined;
    const [employees, polls] = await Promise.all([
      this.listEmployees(eventId),
      this.listPollsByEvent(eventId),
    ]);
    return this.stripKeys<EventRecord>({
      ...res.Item,
      employeeCount: employees.length,
      pollCount: polls.length,
    });
  }

  async listEvents(): Promise<EventRecord[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': 'EVENTS' },
      ScanIndexForward: false,
    });
    const items = rawItems.map((item) => this.stripKeys<EventRecord>(item));
    return Promise.all(
      items.map(async (event) => {
        const [employees, polls] = await Promise.all([
          this.listEmployees(event.id),
          this.listPollsByEvent(event.id),
        ]);
        return { ...event, employeeCount: employees.length, pollCount: polls.length };
      })
    );
  }

  async updateEvent(event: EventRecord): Promise<EventRecord> {
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `EVENT#${event.id}`,
          SK: 'META',
          GSI1PK: 'EVENTS',
          GSI1SK: `${event.eventDate}#${event.id}`,
          entityType: 'EVENT',
          ...event,
        },
      })
    );
    return event;
  }

  async deleteEvent(eventId: string): Promise<void> {
    await this.docClient.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `EVENT#${eventId}`, SK: 'META' },
      })
    );
  }

  async listEmployees(eventId: string): Promise<EmployeeRecord[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `EVENT#${eventId}`,
        ':sk': 'EMP#',
      },
    });
    return rawItems
      .map((item) => this.stripKeys<EmployeeRecord>(item))
      .sort((a, b) => a.employeeName.localeCompare(b.employeeName));
  }

  async listEmployeesPage(
    eventId: string,
    options: { limit?: number; cursor?: string } = {}
  ): Promise<PageResult<EmployeeRecord>> {
    const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
    const exclusiveStartKey = options.cursor ? decodeCursor(options.cursor) : undefined;

    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': `EVENT#${eventId}`,
          ':sk': 'EMP#',
        },
        Limit: limit,
        ExclusiveStartKey: exclusiveStartKey,
      })
    );

    const items = (res.Items ?? []).map((item) => this.stripKeys<EmployeeRecord>(item));
    const nextCursor = res.LastEvaluatedKey ? encodeCursor(res.LastEvaluatedKey) : undefined;
    return { items, nextCursor };
  }

  async getEmployee(eventId: string, employeeRecordId: string): Promise<EmployeeRecord | undefined> {
    const res = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `EVENT#${eventId}`, SK: `EMP#${employeeRecordId}` },
      })
    );
    return res.Item ? this.stripKeys<EmployeeRecord>(res.Item) : undefined;
  }

  async putEmployee(employee: EmployeeRecord): Promise<EmployeeRecord> {
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `EVENT#${employee.eventId}`,
          SK: `EMP#${employee.id}`,
          entityType: 'EMPLOYEE',
          ...employee,
        },
      })
    );
    return employee;
  }

  async deleteEmployee(eventId: string, employeeRecordId: string): Promise<void> {
    await this.docClient.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `EVENT#${eventId}`, SK: `EMP#${employeeRecordId}` },
      })
    );
  }

  async replaceEmployees(eventId: string, employees: EmployeeRecord[]): Promise<EmployeeRecord[]> {
    const existing = await this.listEmployees(eventId);
    const incomingIds = new Set(employees.map((e) => e.id));

    const deleteRequests = existing
      .filter((e) => !incomingIds.has(e.id))
      .map((e) => ({
        DeleteRequest: { Key: { PK: `EVENT#${eventId}`, SK: `EMP#${e.id}` } },
      }));
    const putRequests = employees.map((e) => ({
      PutRequest: {
        Item: {
          PK: `EVENT#${eventId}`,
          SK: `EMP#${e.id}`,
          entityType: 'EMPLOYEE',
          ...e,
        },
      },
    }));

    const allRequests = [...deleteRequests, ...putRequests];
    for (let i = 0; i < allRequests.length; i += 25) {
      let remaining = allRequests.slice(i, i + 25);
      let retries = 0;
      while (remaining.length > 0 && retries < 5) {
        const res = await this.docClient.send(
          new BatchWriteCommand({
            RequestItems: {
              [this.tableName]: remaining,
            },
          })
        );
        const unprocessed = res.UnprocessedItems?.[this.tableName];
        if (!unprocessed || unprocessed.length === 0) {
          break;
        }
        remaining = unprocessed as typeof remaining;
        retries += 1;
      }
    }

    return this.listEmployees(eventId);
  }

  async createPoll(poll: PollRecord): Promise<PollRecord> {
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `POLL#${poll.id}`,
          SK: 'META',
          GSI1PK: `EVENT#${poll.eventId}#POLLS`,
          GSI1SK: `${poll.createdAt}#${poll.id}`,
          entityType: 'POLL',
          ...poll,
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      })
    );
    return poll;
  }

  async getPoll(pollId: string): Promise<PollRecord | undefined> {
    const res = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: 'META' },
      })
    );
    return res.Item ? this.stripKeys<PollRecord>(res.Item) : undefined;
  }

  async listPollsByEvent(eventId: string): Promise<PollRecord[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: { ':pk': `EVENT#${eventId}#POLLS` },
      ScanIndexForward: false,
    });
    return rawItems.map((item) => this.stripKeys<PollRecord>(item));
  }

  async updatePoll(poll: PollRecord): Promise<PollRecord> {
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `POLL#${poll.id}`,
          SK: 'META',
          GSI1PK: `EVENT#${poll.eventId}#POLLS`,
          GSI1SK: `${poll.createdAt}#${poll.id}`,
          entityType: 'POLL',
          ...poll,
        },
      })
    );
    return poll;
  }

  async deletePoll(pollId: string): Promise<void> {
    await this.docClient.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: 'META' },
      })
    );
  }

  /**
   * Atomic DynamoDB transaction guaranteeing:
   * 0. Event exists, is active, and closingTime >= nowIso.
   * 1. Poll exists, belongs to event, is active, and deadline >= nowIso (plus atomic submissionCount increment).
   * 2. Employee roster record still exists AND was not concurrently modified (updatedAt and authoritative identity fields match).
   * 3. Canonical VoterParticipation record does not exist.
   * 4..N. One VoterLock per verified corporate identity key (oid/email/empid) does not exist.
   * Last. Anonymous ballot written separately with zero voter PII.
   */
  async submitBallotAtomic(input: AtomicBallotWriteInput): Promise<VoterParticipation> {
    const lockKeys = Array.from(new Set([input.identityKey, ...input.identityKeys]));
    const participation: VoterParticipation = {
      pollId: input.pollId,
      eventId: input.eventId,
      employeeRecordId: input.employeeRecordId,
      identityKey: input.identityKey,
      identityKeys: lockKeys,
      votedAt: input.ballot.submittedAt,
    };

    const eventCheckIdx = 0;
    const pollUpdateIdx = 1;
    const employeeCheckIdx = 2;
    const voterRecordIdx = 3;
    const lockStartIdx = 4;
    const lockEndIdx = lockStartIdx + lockKeys.length - 1;

    const empConditions = ['attribute_exists(PK)', 'updatedAt = :empUpdatedAt'];
    const empValues: Record<string, unknown> = {
      ':empUpdatedAt': input.expectedEmployeeUpdatedAt,
    };
    if (input.expectedEmployeeIdentity.entraObjectId) {
      empConditions.push('entraObjectId = :empOid');
      empValues[':empOid'] = input.expectedEmployeeIdentity.entraObjectId;
    } else {
      empConditions.push('attribute_not_exists(entraObjectId)');
    }
    if (input.expectedEmployeeIdentity.corporateEmail) {
      empConditions.push('corporateEmail = :empEmail');
      empValues[':empEmail'] = input.expectedEmployeeIdentity.corporateEmail;
    } else {
      empConditions.push('attribute_not_exists(corporateEmail)');
    }
    if (input.expectedEmployeeIdentity.employeeId) {
      empConditions.push('employeeId = :empId');
      empValues[':empId'] = input.expectedEmployeeIdentity.employeeId;
    } else {
      empConditions.push('attribute_not_exists(employeeId)');
    }

    const transactItems: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> = [
      {
        ConditionCheck: {
          TableName: this.tableName,
          Key: { PK: `EVENT#${input.eventId}`, SK: 'META' },
          ConditionExpression: 'attribute_exists(PK) AND #status = :active AND closingTime >= :now',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':active': 'active',
            ':now': input.nowIso,
          },
        },
      },
      {
        Update: {
          TableName: this.tableName,
          Key: { PK: `POLL#${input.pollId}`, SK: 'META' },
          UpdateExpression: 'ADD submissionCount :inc SET updatedAt = :now',
          ConditionExpression:
            'attribute_exists(PK) AND #status = :active AND deadline >= :now AND eventId = :eventId',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':inc': 1,
            ':active': 'active',
            ':now': input.nowIso,
            ':eventId': input.eventId,
          },
        },
      },
      {
        ConditionCheck: {
          TableName: this.tableName,
          Key: { PK: `EVENT#${input.eventId}`, SK: `EMP#${input.employeeRecordId}` },
          ConditionExpression: empConditions.join(' AND '),
          ExpressionAttributeValues: empValues,
        },
      },
      {
        Put: {
          TableName: this.tableName,
          Item: {
            PK: `POLL#${input.pollId}`,
            SK: `VOTER#${input.identityKey}`,
            entityType: 'VOTER_PARTICIPATION',
            ...participation,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
      ...lockKeys.map((key) => ({
        Put: {
          TableName: this.tableName,
          Item: {
            PK: `POLL#${input.pollId}`,
            SK: `VOTER_LOCK#${key}`,
            entityType: 'VOTER_LOCK',
            pollId: input.pollId,
            eventId: input.eventId,
            primaryIdentityKey: input.identityKey,
            votedAt: input.ballot.submittedAt,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      })),
      {
        Put: {
          TableName: this.tableName,
          Item: {
            PK: `POLL#${input.pollId}`,
            SK: `BALLOT#${input.ballot.id}`,
            entityType: 'BALLOT',
            ...input.ballot,
          },
          ConditionExpression: 'attribute_not_exists(PK)',
        },
      },
    ];

    try {
      await this.docClient.send(
        new TransactWriteCommand({
          TransactItems: transactItems,
        })
      );
      return participation;
    } catch (err) {
      const txErr = err as {
        name?: string;
        CancellationReasons?: Array<{ Code?: string; Message?: string }>;
      };
      if (txErr.name === 'TransactionCanceledException') {
        const reasons = txErr.CancellationReasons ?? [];
        const failedIndices = reasons
          .map((r, idx) => (r.Code && r.Code !== 'None' ? idx : -1))
          .filter((idx) => idx >= 0);

        if (failedIndices.some((i) => i >= voterRecordIdx && i <= lockEndIdx)) {
          throw new ConflictError('You have already submitted a vote for this poll.', 'ALREADY_VOTED');
        }
        if (failedIndices.includes(employeeCheckIdx)) {
          const currentEmp = await this.getEmployee(input.eventId, input.employeeRecordId);
          if (!currentEmp) {
            throw new ForbiddenError(
              'Your corporate identity is not on the eligible employee list for this event.',
              'NOT_ELIGIBLE'
            );
          }
          const stillMatchesIdentity =
            (Boolean(input.expectedEmployeeIdentity.entraObjectId) &&
              currentEmp.entraObjectId === input.expectedEmployeeIdentity.entraObjectId) ||
            (Boolean(input.expectedEmployeeIdentity.corporateEmail) &&
              currentEmp.corporateEmail === input.expectedEmployeeIdentity.corporateEmail) ||
            (Boolean(input.expectedEmployeeIdentity.employeeId) &&
              currentEmp.employeeId === input.expectedEmployeeIdentity.employeeId);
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
        if (failedIndices.includes(eventCheckIdx)) {
          throw new ConflictError(
            'This event is closed or past its closing time.',
            'EVENT_CLOSED'
          );
        }
        if (failedIndices.includes(pollUpdateIdx)) {
          throw new ConflictError(
            'This poll is closed or past its voting deadline.',
            'POLL_CLOSED'
          );
        }
        throw new ConflictError('You have already submitted a vote for this poll.', 'ALREADY_VOTED');
      }
      throw err;
    }
  }

  async getVoterParticipation(
    pollId: string,
    identityKey: string
  ): Promise<VoterParticipation | undefined> {
    const res = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: `VOTER#${identityKey}` },
      })
    );
    return res.Item ? this.stripKeys<VoterParticipation>(res.Item) : undefined;
  }

  async findVoterParticipationByKeys(
    pollId: string,
    identityKeys: string[]
  ): Promise<VoterParticipation | undefined> {
    for (const key of identityKeys) {
      const lockRes = await this.docClient.send(
        new GetCommand({
          TableName: this.tableName,
          Key: { PK: `POLL#${pollId}`, SK: `VOTER_LOCK#${key}` },
        })
      );
      if (lockRes.Item) {
        const primaryKey = String(lockRes.Item.primaryIdentityKey ?? key);
        const canonical = await this.getVoterParticipation(pollId, primaryKey);
        if (canonical) return canonical;
        return {
          pollId,
          eventId: String(lockRes.Item.eventId ?? ''),
          employeeRecordId: '',
          identityKey: primaryKey,
          identityKeys: [primaryKey, key],
          votedAt: String(lockRes.Item.votedAt ?? ''),
        };
      }

      // Backward compatibility for any legacy VOTER#<key> item written without VOTER_LOCK#
      const direct = await this.getVoterParticipation(pollId, key);
      if (direct) return direct;
    }
    return undefined;
  }

  async listVoterParticipations(pollId: string): Promise<VoterParticipation[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `POLL#${pollId}`,
        ':sk': 'VOTER#',
      },
    });
    return rawItems.map((item) => this.stripKeys<VoterParticipation>(item));
  }

  async listAnonymousBallots(pollId: string): Promise<AnonymousBallot[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `POLL#${pollId}`,
        ':sk': 'BALLOT#',
      },
    });
    return rawItems.map((item) => this.stripKeys<AnonymousBallot>(item));
  }

  async createNotificationJobIdempotent(
    job: NotificationDeliveryRecord
  ): Promise<{ created: boolean; record: NotificationDeliveryRecord }> {
    try {
      await this.docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  PK: `NOTIF_IDEM#${job.idempotencyKey}`,
                  SK: 'META',
                  jobId: job.id,
                  pollId: job.pollId,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  PK: `POLL#${job.pollId}`,
                  SK: `NOTIF#${job.id}`,
                  entityType: 'NOTIFICATION',
                  ...job,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
          ],
        })
      );
      return { created: true, record: job };
    } catch (err) {
      const errorName = (err as { name?: string }).name;
      if (errorName === 'TransactionCanceledException') {
        const idemRes = await this.docClient.send(
          new GetCommand({
            TableName: this.tableName,
            Key: { PK: `NOTIF_IDEM#${job.idempotencyKey}`, SK: 'META' },
          })
        );
        const existingJobId = idemRes.Item?.jobId ? String(idemRes.Item.jobId) : undefined;
        if (existingJobId) {
          const existing = await this.getNotificationJob(job.pollId, existingJobId);
          if (existing) return { created: false, record: existing };
        }
        const existingJobs = await this.listNotificationJobs(job.pollId);
        const match = existingJobs.find((j) => j.idempotencyKey === job.idempotencyKey) ?? job;
        return { created: false, record: match };
      }
      throw err;
    }
  }

  async getNotificationJob(
    pollId: string,
    jobId: string
  ): Promise<NotificationDeliveryRecord | undefined> {
    const res = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: `NOTIF#${jobId}` },
      })
    );
    return res.Item ? this.stripKeys<NotificationDeliveryRecord>(res.Item) : undefined;
  }

  async getNotificationJobByProviderMessageId(
    providerMessageId: string
  ): Promise<NotificationDeliveryRecord | undefined> {
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: {
          ':pk': `PROVIDER_MSG#${providerMessageId}`,
        },
        Limit: 1,
      })
    );
    const first = res.Items?.[0];
    return first ? this.stripKeys<NotificationDeliveryRecord>(first) : undefined;
  }

  async claimNotificationJob(
    pollId: string,
    jobId: string,
    nowIso: string,
    staleBeforeIso = new Date(Date.parse(nowIso) - 5 * 60_000).toISOString()
  ): Promise<ClaimNotificationJobResult> {
    try {
      await this.docClient.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: `POLL#${pollId}`, SK: `NOTIF#${jobId}` },
          UpdateExpression:
            'SET #status = :sending, updatedAt = :now, attempts = if_not_exists(attempts, :zero) + :one',
          ConditionExpression:
            'attribute_exists(PK) AND (#status = :queued OR #status = :failed OR (#status = :sending AND updatedAt < :staleBefore))',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':sending': 'sending',
            ':queued': 'queued',
            ':failed': 'failed',
            ':now': nowIso,
            ':staleBefore': staleBeforeIso,
            ':zero': 0,
            ':one': 1,
          },
        })
      );
      return 'claimed';
    } catch (err) {
      const errorName = (err as { name?: string }).name;
      if (errorName === 'ConditionalCheckFailedException') {
        const existing = await this.getNotificationJob(pollId, jobId);
        if (!existing) return 'not_found';
        if (existing.status === 'sending') return 'in_flight';
        if (TERMINAL_NOTIFICATION_STATUSES.has(existing.status)) return 'already_completed';
        return 'in_flight';
      }
      throw err;
    }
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
    const sets: string[] = [];
    const names: Record<string, string> = {};
    const values: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) {
        sets.push(`#${k} = :${k}`);
        names[`#${k}`] = k;
        values[`:${k}`] = v;
      }
    }
    if (patch.providerMessageId) {
      sets.push('GSI1PK = :gsi1pk', 'GSI1SK = :gsi1sk');
      values[':gsi1pk'] = `PROVIDER_MSG#${patch.providerMessageId}`;
      values[':gsi1sk'] = 'META';
    }
    if (sets.length === 0) return;

    await this.docClient.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: `NOTIF#${jobId}` },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: Object.keys(names).length > 0 ? names : undefined,
        ExpressionAttributeValues: values,
      })
    );
  }

  async listNotificationJobs(pollId: string): Promise<NotificationDeliveryRecord[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `POLL#${pollId}`,
        ':sk': 'NOTIF#',
      },
    });
    return rawItems.map((item) => this.stripKeys<NotificationDeliveryRecord>(item));
  }

  async createScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord> {
    await this.docClient.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          PK: `POLL#${reminder.pollId}`,
          SK: `REMINDER#${reminder.id}`,
          entityType: 'REMINDER',
          ...reminder,
        },
      })
    );
    return reminder;
  }

  async getScheduledReminder(
    pollId: string,
    reminderId: string
  ): Promise<ScheduledReminderRecord | undefined> {
    const res = await this.docClient.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: `REMINDER#${reminderId}` },
      })
    );
    return res.Item ? this.stripKeys<ScheduledReminderRecord>(res.Item) : undefined;
  }

  async listScheduledReminders(pollId: string): Promise<ScheduledReminderRecord[]> {
    const rawItems = await this.queryAll({
      TableName: this.tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `POLL#${pollId}`,
        ':sk': 'REMINDER#',
      },
    });
    return rawItems.map((item) => this.stripKeys<ScheduledReminderRecord>(item));
  }

  async updateScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord> {
    return this.createScheduledReminder(reminder);
  }

  private async queryAll(input: QueryCommandInput): Promise<Record<string, unknown>[]> {
    const results: Record<string, unknown>[] = [];
    let lastKey: Record<string, unknown> | undefined;
    do {
      const res = await this.docClient.send(
        new QueryCommand({
          ...input,
          ExclusiveStartKey: lastKey,
        })
      );
      if (res.Items) {
        results.push(...(res.Items as Record<string, unknown>[]));
      }
      lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (lastKey);
    return results;
  }

  private stripKeys<T>(item: Record<string, unknown>): T {
    const { PK: _pk, SK: _sk, GSI1PK: _g1, GSI1SK: _g2, entityType: _et, ...rest } = item;
    return rest as T;
  }
}

function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
