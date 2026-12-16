import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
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
import { ConflictError } from '../api/errors.js';
import type { AtomicBallotWriteInput, Repository } from './repository.js';

/**
 * Single-table DynamoDB repository using atomic TransactWriteItems for vote submission
 * and conditional writes for idempotent notification dispatch.
 *
 * Key layout:
 * - Event:             PK = EVENT#<eventId>, SK = META, GSI1PK = EVENTS, GSI1SK = <eventDate>#<eventId>
 * - Employee:          PK = EVENT#<eventId>, SK = EMP#<employeeRecordId>
 * - Poll:              PK = POLL#<pollId>,   SK = META, GSI1PK = EVENT#<eventId>#POLLS, GSI1SK = <createdAt>#<pollId>
 * - Voter lock:        PK = POLL#<pollId>,   SK = VOTER#<identityKey>   (NO ballot choices stored)
 * - Anonymous ballot:  PK = POLL#<pollId>,   SK = BALLOT#<randomUuid>   (NO voter identity stored)
 * - Notification lock: PK = NOTIF_IDEM#<key>,SK = META                  (attribute_not_exists deduplication)
 * - Notification job:  PK = POLL#<pollId>,   SK = NOTIF#<jobId>
 * - Reminder schedule: PK = POLL#<pollId>,   SK = REMINDER#<reminderId>
 */
export class DynamoDbRepository implements Repository {
  private readonly docClient: DynamoDBDocumentClient;
  private readonly tableName: string;

  constructor(tableName: string, region: string) {
    const client = new DynamoDBClient({ region });
    this.docClient = DynamoDBDocumentClient.from(client, {
      marshallOptions: { removeUndefinedValues: true },
    });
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
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': 'EVENTS' },
        ScanIndexForward: false,
      })
    );
    const items = (res.Items ?? []).map((item) => this.stripKeys<EventRecord>(item));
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
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': `EVENT#${eventId}`,
          ':sk': 'EMP#',
        },
      })
    );
    return (res.Items ?? [])
      .map((item) => this.stripKeys<EmployeeRecord>(item))
      .sort((a, b) => a.employeeName.localeCompare(b.employeeName));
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
    const deleteRequests = existing.map((e) => ({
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
      await this.docClient.send(
        new BatchWriteCommand({
          RequestItems: {
            [this.tableName]: allRequests.slice(i, i + 25),
          },
        })
      );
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
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': `EVENT#${eventId}#POLLS` },
        ScanIndexForward: false,
      })
    );
    return (res.Items ?? []).map((item) => this.stripKeys<PollRecord>(item));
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
   * 1. Exactly one ballot per employee identity per poll (ConditionExpression: attribute_not_exists(PK)).
   * 2. Strict separation between voter participation lock and anonymous ballot record.
   * 3. Atomic increment of submissionCount on the poll metadata record.
   */
  async submitBallotAtomic(input: AtomicBallotWriteInput): Promise<VoterParticipation> {
    const participation: VoterParticipation = {
      pollId: input.pollId,
      eventId: input.eventId,
      employeeRecordId: input.employeeRecordId,
      identityKey: input.identityKey,
      votedAt: input.ballot.submittedAt,
    };

    try {
      await this.docClient.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  PK: `POLL#${input.pollId}`,
                  SK: `VOTER#${input.identityKey}`,
                  entityType: 'VOTER_LOCK',
                  ...participation,
                },
                ConditionExpression: 'attribute_not_exists(PK)',
              },
            },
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
            {
              Update: {
                TableName: this.tableName,
                Key: { PK: `POLL#${input.pollId}`, SK: 'META' },
                UpdateExpression: 'ADD submissionCount :inc SET updatedAt = :now',
                ConditionExpression: '#status = :active',
                ExpressionAttributeNames: { '#status': 'status' },
                ExpressionAttributeValues: {
                  ':inc': 1,
                  ':active': 'active',
                  ':now': input.ballot.submittedAt,
                },
              },
            },
          ],
        })
      );
      return participation;
    } catch (err) {
      const errorName = (err as { name?: string }).name;
      if (errorName === 'TransactionCanceledException') {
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

  async listVoterParticipations(pollId: string): Promise<VoterParticipation[]> {
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': `POLL#${pollId}`,
          ':sk': 'VOTER#',
        },
      })
    );
    return (res.Items ?? []).map((item) => this.stripKeys<VoterParticipation>(item));
  }

  async listAnonymousBallots(pollId: string): Promise<AnonymousBallot[]> {
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': `POLL#${pollId}`,
          ':sk': 'BALLOT#',
        },
      })
    );
    return (res.Items ?? []).map((item) => this.stripKeys<AnonymousBallot>(item));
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
              },
            },
          ],
        })
      );
      return { created: true, record: job };
    } catch (err) {
      const errorName = (err as { name?: string }).name;
      if (errorName === 'TransactionCanceledException') {
        const existingJobs = await this.listNotificationJobs(job.pollId);
        const match = existingJobs.find((j) => j.idempotencyKey === job.idempotencyKey) ?? job;
        return { created: false, record: match };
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
        'status' | 'attempts' | 'providerMessageId' | 'reason' | 'updatedAt'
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
    if (sets.length === 0) return;

    await this.docClient.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { PK: `POLL#${pollId}`, SK: `NOTIF#${jobId}` },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ExpressionAttributeNames: names,
        ExpressionAttributeValues: values,
      })
    );
  }

  async listNotificationJobs(pollId: string): Promise<NotificationDeliveryRecord[]> {
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': `POLL#${pollId}`,
          ':sk': 'NOTIF#',
        },
      })
    );
    return (res.Items ?? []).map((item) => this.stripKeys<NotificationDeliveryRecord>(item));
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
    const res = await this.docClient.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
        ExpressionAttributeValues: {
          ':pk': `POLL#${pollId}`,
          ':sk': 'REMINDER#',
        },
      })
    );
    return (res.Items ?? []).map((item) => this.stripKeys<ScheduledReminderRecord>(item));
  }

  async updateScheduledReminder(reminder: ScheduledReminderRecord): Promise<ScheduledReminderRecord> {
    return this.createScheduledReminder(reminder);
  }

  private stripKeys<T>(item: Record<string, unknown>): T {
    const { PK: _pk, SK: _sk, GSI1PK: _g1, GSI1SK: _g2, entityType: _et, ...rest } = item;
    return rest as T;
  }
}
