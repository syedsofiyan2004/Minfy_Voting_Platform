import crypto from 'node:crypto';
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { createAppContainer, type AppContainer } from './container.js';
import { handleApiRequest } from './api/router.js';
import { DynamoDbRepository } from './storage/dynamodb-repository.js';
import { DynamoDbLocalServer } from './test/dynamodb-local-server.js';
import { FakeMessagingAdapter } from './notifications/fake-adapter.js';
import { TeamsProactiveAdapter } from './notifications/teams-adapter.js';
import { processSqsEvent } from './handlers/notification-worker.js';
import type {
  BatchEnqueueResult,
  NotificationQueue,
  NotificationQueueMessage,
} from './notifications/types.js';
import type { SQSEvent } from 'aws-lambda';

const EXTERNAL_DYNAMODB_ENDPOINT = process.env.DYNAMODB_LOCAL_ENDPOINT?.trim();

describe('DynamoDB-compatible storage & hardened security integration tests', () => {
  const ddbServer = EXTERNAL_DYNAMODB_ENDPOINT ? undefined : new DynamoDbLocalServer();
  let endpoint = EXTERNAL_DYNAMODB_ENDPOINT ?? '';
  let adminClient: DynamoDBClient | undefined;
  const createdTables: string[] = [];

  beforeAll(async () => {
    if (ddbServer) {
      endpoint = await ddbServer.start();
    } else {
      adminClient = new DynamoDBClient({
        region: 'us-east-1',
        endpoint,
        credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
      });
    }
  });

  afterAll(async () => {
    if (adminClient) {
      for (const tableName of createdTables) {
        await adminClient.send(new DeleteTableCommand({ TableName: tableName })).catch(() => undefined);
      }
      adminClient.destroy();
    }
    if (ddbServer) {
      await ddbServer.stop();
    }
  });

  async function ensureRealDynamoTable(tableName: string): Promise<void> {
    if (!adminClient) return;
    await adminClient.send(
      new CreateTableCommand({
        TableName: tableName,
        BillingMode: 'PAY_PER_REQUEST',
        AttributeDefinitions: [
          { AttributeName: 'PK', AttributeType: 'S' },
          { AttributeName: 'SK', AttributeType: 'S' },
          { AttributeName: 'GSI1PK', AttributeType: 'S' },
          { AttributeName: 'GSI1SK', AttributeType: 'S' },
        ],
        KeySchema: [
          { AttributeName: 'PK', KeyType: 'HASH' },
          { AttributeName: 'SK', KeyType: 'RANGE' },
        ],
        GlobalSecondaryIndexes: [
          {
            IndexName: 'GSI1',
            KeySchema: [
              { AttributeName: 'GSI1PK', KeyType: 'HASH' },
              { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          },
        ],
      })
    );
    createdTables.push(tableName);
  }

  async function createDynamoContainer(opts?: {
    tableName?: string;
    queue?: NotificationQueue;
    whatsappAppSecret?: string;
    whatsappWebhookVerifyToken?: string;
  }) {
    const tableName = opts?.tableName ?? `eventvote-test-${crypto.randomUUID().slice(0, 8)}`;
    await ensureRealDynamoTable(tableName);
    const config = loadConfig({
      APP_ENV: 'test',
      AUTH_MODE: 'dev',
      STORAGE_BACKEND: 'dynamodb',
      DYNAMODB_TABLE_NAME: tableName,
      DYNAMODB_ENDPOINT: endpoint,
      MESSAGING_MODE: 'fake',
      PUBLIC_APP_URL: 'https://vote.example.com',
      ALLOWED_ORIGINS: 'https://vote.example.com',
      WHATSAPP_APP_SECRET: opts?.whatsappAppSecret,
      WHATSAPP_WEBHOOK_VERIFY_TOKEN: opts?.whatsappWebhookVerifyToken,
    });

    const repo = new DynamoDbRepository(tableName, 'us-east-1', {
      endpoint,
      credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
    });

    const wa = new FakeMessagingAdapter('whatsapp');
    const teams = new FakeMessagingAdapter('teams', { teamsAppInstalled: true });

    const container = createAppContainer(config, {
      repo,
      whatsappAdapter: wa,
      teamsAdapter: teams,
      queue: opts?.queue,
    });

    return { container, repo, wa, teams, config };
  }

  async function apiCall(
    container: AppContainer,
    method: string,
    path: string,
    opts: {
      user?: string;
      body?: unknown;
      rawBody?: string;
      headers?: Record<string, string>;
      query?: Record<string, string>;
    } = {}
  ) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.user) headers['X-Dev-User'] = opts.user;
    const res = await handleApiRequest(
      {
        method,
        path,
        query: opts.query,
        headers,
        body: opts.rawBody ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      },
      container
    );
    let json: unknown;
    try {
      json = res.body ? JSON.parse(res.body) : undefined;
    } catch {
      json = res.body;
    }
    return { status: res.statusCode, json: json as Record<string, unknown>, text: res.body };
  }

  it('enforces atomic DynamoDB transactions for concurrent votes, deadlines, and eligibility', async () => {
    const { container, repo } = await createDynamoContainer();
    const inFuture = new Date(Date.now() + 3600_000).toISOString();
    const pollDeadline = new Date(Date.now() + 1800_000).toISOString();

    const evRes = await apiCall(container, 'POST', '/api/events', {
      user: 'handler-1',
      body: { title: 'DDB Atomic Event', description: '', eventDate: inFuture, closingTime: inFuture },
    });
    const eventId = (evRes.json.event as { id: string }).id;

    const empARes = await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
      user: 'handler-1',
      body: {
        employeeName: 'Example Employee A',
        mobileNumber: '+12025550101',
        corporateEmail: 'employee.a@example.com',
        employeeId: 'EMP-001',
        entraObjectId: '00000000-0000-4000-8000-000000000201',
        whatsappOptIn: true,
        teamsAuthorized: true,
      },
    });
    const empAId = (empARes.json.employee as { id: string }).id;

    const empBRes = await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
      user: 'handler-1',
      body: {
        employeeName: 'Example Employee B',
        mobileNumber: '+12025550102',
        corporateEmail: 'employee.b@example.com',
        employeeId: 'EMP-002',
        entraObjectId: '00000000-0000-4000-8000-000000000202',
        whatsappOptIn: true,
        teamsAuthorized: true,
      },
    });
    const empB = empBRes.json.employee as {
      id: string;
      updatedAt: string;
      corporateEmail: string;
      employeeId: string;
      entraObjectId: string;
    };
    const empBId = empB.id;

    const pollRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Best Team Award',
        deadline: pollDeadline,
        questions: [
          {
            id: 'q1',
            prompt: 'Choose winner',
            type: 'single_choice',
            allowNominationNote: false,
            options: [
              { id: 'o1', label: 'Alpha', description: 'Delivered core platform rewrite' },
              { id: 'o2', label: 'Beta', description: 'Reduced incident MTTR by 40%' },
            ],
          },
        ],
      },
    });
    const pollId = (pollRes.json.poll as { id: string }).id;

    await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'none' },
    });

    // 1. Concurrent vote race: 8 parallel submissions for emp-a -> 1 x 201, 7 x 409
    const race = await Promise.all(
      Array.from({ length: 8 }, () =>
        apiCall(container, 'POST', `/api/vote/${pollId}`, {
          user: 'emp-a',
          body: { answers: [{ questionId: 'q1', selectedOptionIds: ['o1'] }] },
        })
      )
    );
    expect(race.filter((r) => r.status === 201)).toHaveLength(1);
    expect(race.filter((r) => r.status === 409)).toHaveLength(7);

    // 2. Direct DynamoDB transaction enforces poll deadline atomically (even if service pre-check bypassed)
    const afterDeadline = new Date(Date.parse(pollDeadline) + 60_000).toISOString();
    await expect(
      repo.submitBallotAtomic({
        pollId,
        eventId,
        employeeRecordId: empBId,
        expectedEmployeeUpdatedAt: empB.updatedAt,
        expectedEmployeeIdentity: {
          entraObjectId: empB.entraObjectId,
          corporateEmail: empB.corporateEmail,
          employeeId: empB.employeeId,
        },
        identityKey: 'oid:00000000-0000-4000-8000-000000000202',
        identityKeys: ['oid:00000000-0000-4000-8000-000000000202'],
        nowIso: afterDeadline,
        ballot: {
          id: 'bal_late',
          pollId,
          eventId,
          answers: [{ questionId: 'q1', selectedOptionIds: ['o2'] }],
          submittedAt: afterDeadline,
        },
      })
    ).rejects.toMatchObject({ code: 'POLL_CLOSED' });

    // 3. Direct DynamoDB transaction enforces employee eligibility atomically (deleted employee rejected)
    await repo.deleteEmployee(eventId, empBId);
    await expect(
      repo.submitBallotAtomic({
        pollId,
        eventId,
        employeeRecordId: empBId,
        expectedEmployeeUpdatedAt: empB.updatedAt,
        expectedEmployeeIdentity: {
          entraObjectId: empB.entraObjectId,
          corporateEmail: empB.corporateEmail,
          employeeId: empB.employeeId,
        },
        identityKey: 'oid:00000000-0000-4000-8000-000000000202',
        identityKeys: ['oid:00000000-0000-4000-8000-000000000202'],
        nowIso: new Date().toISOString(),
        ballot: {
          id: 'bal_deleted_emp',
          pollId,
          eventId,
          answers: [{ questionId: 'q1', selectedOptionIds: ['o2'] }],
          submittedAt: new Date().toISOString(),
        },
      })
    ).rejects.toMatchObject({ code: 'NOT_ELIGIBLE' });

    // Only the single valid ballot from empA exists
    expect(empAId).toBeTruthy();
    const ballots = await repo.listAnonymousBallots(pollId);
    expect(ballots).toHaveLength(1);
    const updatedPoll = await repo.getPoll(pollId);
    expect(updatedPoll?.submissionCount).toBe(1);
  });

  it('preserves participation locks across roster edits and full CSV replacements', async () => {
    const { container } = await createDynamoContainer();
    const inFuture = new Date(Date.now() + 7200_000).toISOString();

    const evRes = await apiCall(container, 'POST', '/api/events', {
      user: 'handler-1',
      body: { title: 'Roster Edit Event', description: '', eventDate: inFuture, closingTime: inFuture },
    });
    const eventId = (evRes.json.event as { id: string }).id;

    // Initially roster ONLY has corporateEmail (no entraObjectId, no employeeId)
    const empRes = await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
      user: 'handler-1',
      body: {
        employeeName: 'Example Employee A',
        mobileNumber: '+12025550101',
        corporateEmail: 'employee.a@example.com',
        whatsappOptIn: true,
        teamsAuthorized: false,
      },
    });
    const empRecordId = (empRes.json.employee as { id: string }).id;

    const pollRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Annual Choice',
        deadline: inFuture,
        questions: [
          {
            id: 'q1',
            prompt: 'Approve?',
            type: 'yes_no',
            allowNominationNote: false,
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' },
            ],
          },
        ],
      },
    });
    const pollId = (pollRes.json.poll as { id: string }).id;

    await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'none' },
    });

    // Employee A votes (SSO identity has oid + email + employeeId)
    const firstVote = await apiCall(container, 'POST', `/api/vote/${pollId}`, {
      user: 'emp-a',
      body: { answers: [{ questionId: 'q1', selectedOptionIds: ['yes'] }] },
    });
    expect(firstVote.status).toBe(201);

    // Handler edits Employee A's roster record to add Entra OID and employeeId
    const editRes = await apiCall(container, 'PATCH', `/api/events/${eventId}/employees/${empRecordId}`, {
      user: 'handler-1',
      body: {
        entraObjectId: '00000000-0000-4000-8000-000000000201',
        employeeId: 'EMP-001',
      },
    });
    expect(editRes.status).toBe(200);

    // Handler replaces the entire CSV roster
    const replaceCsv = [
      'employee_name,mobile_number,corporate_email,employee_id,entra_object_id,whatsapp_opt_in,teams_authorized',
      'Example Employee A,+12025550101,employee.a@example.com,EMP-001,00000000-0000-4000-8000-000000000201,true,true',
      'Example Employee B,+12025550102,employee.b@example.com,EMP-002,00000000-0000-4000-8000-000000000202,true,true',
    ].join('\n');

    const importRes = await apiCall(container, 'POST', `/api/events/${eventId}/employees/import`, {
      user: 'handler-1',
      body: { csvText: replaceCsv, replaceExisting: true },
    });
    expect(importRes.status).toBe(200);

    // Employee A MUST STILL be blocked from voting a second time
    const secondVote = await apiCall(container, 'POST', `/api/vote/${pollId}`, {
      user: 'emp-a',
      body: { answers: [{ questionId: 'q1', selectedOptionIds: ['no'] }] },
    });
    expect(secondVote.status).toBe(409);

    // And Employee A MUST NOT reappear as a pending voter in results
    const resultsRes = await apiCall(container, 'GET', `/api/events/${eventId}/polls/${pollId}/results`, {
      user: 'handler-1',
    });
    const report = resultsRes.json.report as {
      ballotCount: number;
      pendingVoters: Array<{ corporateEmail?: string }>;
    };
    expect(report.ballotCount).toBe(1);
    expect(report.pendingVoters.map((p) => p.corporateEmail)).toEqual(['employee.b@example.com']);
  });

  it('prevents ineligible employees from receiving poll questions or nominee details, while showing nominee descriptions to eligible voters', async () => {
    const { container } = await createDynamoContainer();
    const inFuture = new Date(Date.now() + 7200_000).toISOString();

    const evRes = await apiCall(container, 'POST', '/api/events', {
      user: 'handler-1',
      body: { title: 'Confidential Awards', description: '', eventDate: inFuture, closingTime: inFuture },
    });
    const eventId = (evRes.json.event as { id: string }).id;

    const empA = await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
      user: 'handler-1',
      body: {
        employeeName: 'Example Employee A',
        mobileNumber: '+12025550101',
        corporateEmail: 'employee.a@example.com',
        employeeId: 'EMP-001',
      },
    });
    const empAId = (empA.json.employee as { id: string }).id;

    const pollRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Secret Nominees',
        description: 'Internal executive award details',
        deadline: inFuture,
        questions: [
          {
            id: 'q1',
            prompt: 'Who should win the confidential award?',
            type: 'single_choice',
            allowNominationNote: false,
            options: [
              {
                id: 'opt-1',
                label: 'Example Employee A',
                description: 'Led zero-downtime migration',
                linkedEmployeeRecordId: empAId,
                linkedCorporateEmail: 'employee.a@example.com',
              },
              {
                id: 'opt-2',
                label: 'Secret Nominee B',
                description: 'Built internal security scanner',
                linkedCorporateEmail: 'secret.b@example.com',
              },
            ],
          },
        ],
      },
    });
    const pollId = (pollRes.json.poll as { id: string }).id;

    await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'none' },
    });

    // Unlisted employee must NOT receive questions, nominee names, or poll description
    const unlistedView = await apiCall(container, 'GET', `/api/vote/${pollId}`, {
      user: 'unlisted',
    });
    expect(unlistedView.status).toBe(200);
    expect((unlistedView.json.eligibility as { eligible: boolean; reason: string }).eligible).toBe(false);
    expect((unlistedView.json.eligibility as { reason: string }).reason).toBe('NOT_ON_LIST');
    const unlistedPoll = unlistedView.json.poll as { questions: unknown[]; description?: string; title: string };
    expect(unlistedPoll.questions).toEqual([]);
    expect(unlistedPoll.description).toBeUndefined();
    expect(unlistedView.text).not.toContain('Secret Nominee B');
    expect(unlistedView.text).not.toContain('Built internal security scanner');

    // Eligible employee DOES receive questions and nominee descriptions, WITHOUT colleagues' linked emails
    const eligibleView = await apiCall(container, 'GET', `/api/vote/${pollId}`, {
      user: 'emp-a',
    });
    expect(eligibleView.status).toBe(200);
    const eligiblePoll = eligibleView.json.poll as {
      questions: Array<{ options: Array<{ id: string; label: string; description?: string; linkedCorporateEmail?: string }> }>;
    };
    expect(eligiblePoll.questions).toHaveLength(1);
    expect(eligiblePoll.questions[0]!.options[1]!.description).toBe('Built internal security scanner');
    expect(eligiblePoll.questions[0]!.options[1]!.linkedCorporateEmail).toBeUndefined();
    expect((eligibleView.json.eligibility as { selfOptionIds: string[] }).selfOptionIds).toEqual(['opt-1']);
  });

  it('moves bulk invitation fan-out outside publishPoll, paginates DynamoDB employees, enforces worker-level idempotency, and recovers partial failures', async () => {
    const capturedMessages: NotificationQueueMessage[] = [];
    let failOnceOnBatch = true;

    const spyQueue: NotificationQueue = {
      async enqueue(msg) {
        capturedMessages.push(msg);
      },
      async enqueueBatch(msgs): Promise<BatchEnqueueResult> {
        if (failOnceOnBatch) {
          failOnceOnBatch = false;
          // Simulate partial batch failure: first item succeeds, rest fail
          capturedMessages.push(msgs[0]!);
          return { succeeded: 1, failed: msgs.slice(1) };
        }
        capturedMessages.push(...msgs);
        return { succeeded: msgs.length, failed: [] };
      },
    };

    const { container, wa } = await createDynamoContainer({ queue: spyQueue });
    const inFuture = new Date(Date.now() + 7200_000).toISOString();

    const evRes = await apiCall(container, 'POST', '/api/events', {
      user: 'handler-1',
      body: { title: 'Async Fanout Event', description: '', eventDate: inFuture, closingTime: inFuture },
    });
    const eventId = (evRes.json.event as { id: string }).id;

    // Add 5 employees
    for (let i = 1; i <= 5; i++) {
      await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
        user: 'handler-1',
        body: {
          employeeName: `Bulk Employee ${i}`,
          mobileNumber: `+1202555011${i}`,
          corporateEmail: `bulk${i}@example.com`,
          employeeId: `BLK-00${i}`,
          whatsappOptIn: true,
          teamsAuthorized: false,
        },
      });
    }

    const pollRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Bulk Poll',
        deadline: inFuture,
        questions: [
          {
            id: 'q1',
            prompt: 'Pick one',
            type: 'yes_no',
            allowNominationNote: false,
            options: [
              { id: 'y', label: 'Yes' },
              { id: 'n', label: 'No' },
            ],
          },
        ],
      },
    });
    const pollId = (pollRes.json.poll as { id: string }).id;

    // 1. Synchronous publishPoll enqueues ONLY ONE fanout message (O(1))
    const pubRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'whatsapp' },
    });
    expect(pubRes.status).toBe(200);
    expect(capturedMessages).toHaveLength(1);
    expect(capturedMessages[0]!.messageType).toBe('fanout');

    // 2. Process fan-out with pageSize=2 -> first attempt hits simulated partial batch failure
    const initialFanout = capturedMessages.shift()!;
    if (initialFanout.messageType !== 'fanout') throw new Error('expected fanout');
    initialFanout.pageSize = 2;

    const firstWorkerAttempt = await processSqsEvent(
      {
        Records: [
          {
            messageId: 'msg-fanout-1',
            body: JSON.stringify(initialFanout),
            attributes: { ApproximateReceiveCount: '1' },
          },
        ],
      } as unknown as SQSEvent,
      container
    );
    // Partial failure is reported back to SQS via batchItemFailures
    expect(firstWorkerAttempt.batchItemFailures).toEqual([{ itemIdentifier: 'msg-fanout-1' }]);

    // 3. Retry the fan-out page and drain all chained cursor pages + delivery messages
    capturedMessages.push(initialFanout);
    const deliveriesSeen: NotificationQueueMessage[] = [];
    while (capturedMessages.length > 0) {
      const next = capturedMessages.shift()!;
      if (next.messageType === 'delivery') deliveriesSeen.push(next);
      const res = await processSqsEvent(
        {
          Records: [
            {
              messageId: `msg-${Math.random()}`,
              body: JSON.stringify(next),
              attributes: { ApproximateReceiveCount: '1' },
            },
          ],
        } as unknown as SQSEvent,
        container
      );
      expect(res.batchItemFailures).toHaveLength(0);
    }

    // All 5 employees received exactly 1 WhatsApp invite (no duplicates despite partial failure retry!)
    expect(wa.outbox).toHaveLength(5);

    // 4. Worker-level idempotency: re-delivering an already-sent SQS message does NOT send again
    const dupDelivery = deliveriesSeen[0]!;
    const dupRes = await processSqsEvent(
      {
        Records: [
          {
            messageId: 'msg-dup-1',
            body: JSON.stringify(dupDelivery),
            attributes: { ApproximateReceiveCount: '2' },
          },
        ],
      } as unknown as SQSEvent,
      container
    );
    expect(dupRes.batchItemFailures).toHaveLength(0);
    expect(wa.outbox).toHaveLength(5);
  });

  it('verifies WhatsApp webhook challenge & HMAC-SHA256 signature and updates delivery status via DynamoDB GSI1', async () => {
    const appSecret = 'test-meta-app-secret-value';
    const verifyToken = 'test-meta-verify-token';
    const { container, repo } = await createDynamoContainer({
      whatsappAppSecret: appSecret,
      whatsappWebhookVerifyToken: verifyToken,
    });

    // 1. Webhook challenge verification (GET)
    const badVerify = await apiCall(container, 'GET', '/api/webhooks/whatsapp', {
      query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': '12345' },
    });
    expect(badVerify.status).toBe(403);

    const goodVerify = await apiCall(container, 'GET', '/api/webhooks/whatsapp', {
      query: { 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': 'challenge-ok' },
    });
    expect(goodVerify.status).toBe(200);
    expect(goodVerify.text).toBe('challenge-ok');

    // Seed a sent WhatsApp job with a providerMessageId
    await repo.createNotificationJobIdempotent({
      id: 'ntf_wa_1',
      idempotencyKey: 'poll_1:invite:publish:emp_1:whatsapp',
      eventId: 'evt_1',
      pollId: 'poll_1',
      employeeRecordId: 'emp_1',
      channel: 'whatsapp',
      kind: 'invite',
      status: 'queued',
      attempts: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    await repo.updateNotificationJob('poll_1', 'ntf_wa_1', {
      status: 'sent',
      providerMessageId: 'wamid.HBgM12345',
      updatedAt: new Date().toISOString(),
    });

    const deliveredPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  {
                    id: 'wamid.HBgM12345',
                    status: 'delivered',
                    timestamp: '1765800000',
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    // 2. Reject invalid signature
    const badSig = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: deliveredPayload,
      headers: { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) },
    });
    expect(badSig.status).toBe(401);

    // 3. Accept valid HMAC-SHA256 signature and update DynamoDB record
    const validSig =
      'sha256=' + crypto.createHmac('sha256', appSecret).update(deliveredPayload, 'utf8').digest('hex');
    const okRes = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: deliveredPayload,
      headers: { 'X-Hub-Signature-256': validSig },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.json).toMatchObject({ received: 1, updated: 1 });

    const updatedJob = await repo.getNotificationJob('poll_1', 'ntf_wa_1');
    expect(updatedJob?.status).toBe('delivered');

    // 4. Out-of-order 'sent' webhook does NOT regress 'delivered'
    const stalePayload = deliveredPayload.replace('"delivered"', '"sent"');
    const staleSig =
      'sha256=' + crypto.createHmac('sha256', appSecret).update(stalePayload, 'utf8').digest('hex');
    const staleRes = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: stalePayload,
      headers: { 'X-Hub-Signature-256': staleSig },
    });
    expect(staleRes.status).toBe(200);
    expect(staleRes.json).toMatchObject({ received: 1, updated: 0 });
    expect((await repo.getNotificationJob('poll_1', 'ntf_wa_1'))?.status).toBe('delivered');
  });

  it('resolves corporate Entra OID via Microsoft Graph and verifies Teams app installation before sending', async () => {
    const { config } = await createDynamoContainer();
    let resolvedPersisted: string | undefined;
    let appInstalledForUser = true;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('/oauth2/v2.0/token')) {
        return new Response(JSON.stringify({ access_token: 'graph-token', expires_in: 3600 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/v1.0/users/employee.a%40example.com')) {
        return new Response(
          JSON.stringify({
            id: 'resolved-oid-1234',
            mail: 'employee.a@example.com',
            employeeId: 'EMP-001',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/teamwork/installedApps')) {
        return new Response(
          JSON.stringify({ value: appInstalledForUser ? [{ id: 'inst-1' }] : [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/teamwork/sendActivityNotification')) {
        return new Response(null, { status: 204, headers: { 'request-id': 'teams-req-99' } });
      }
      return new Response('not found', { status: 404 });
    };

    const adapter = new TeamsProactiveAdapter(
      { ...config, teamsAppInstalled: true, teamsTenantId: 'tenant-1', teamsAppId: 'teams-app-1' },
      {
        fetchImpl: mockFetch,
        secretLoader: async () => ({
          clientId: 'cid',
          clientSecret: 'csec',
          tenantId: 'tenant-1',
          teamsAppId: 'teams-app-1',
        }),
        onResolvedEntraObjectId: async (_emp, oid) => {
          resolvedPersisted = oid;
        },
      }
    );

    const envelope = {
      jobId: 'ntf_t1',
      idempotencyKey: 'k1',
      eventId: 'evt_1',
      eventTitle: 'Town Hall',
      pollId: 'poll_1',
      pollTitle: 'Award',
      pollDeadline: new Date(Date.now() + 3600_000).toISOString(),
      voteUrl: 'https://vote.example.com/vote/poll_1',
      channel: 'teams' as const,
      kind: 'invite' as const,
      employee: {
        id: 'emp_1',
        eventId: 'evt_1',
        employeeName: 'Employee A',
        mobileNumber: '+12025550101',
        corporateEmail: 'employee.a@example.com',
        employeeId: 'EMP-001',
        whatsappOptIn: false,
        teamsAuthorized: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    };

    // 1. Resolves missing Entra OID via Graph, persists it, checks installed app, and sends
    const res1 = await adapter.send(envelope);
    expect(res1.status).toBe('sent');
    expect(res1.providerMessageId).toBe('teams-req-99');
    expect(resolvedPersisted).toBe('resolved-oid-1234');

    // 2. When Teams app is NOT installed for the user, skips with skipped_no_teams_consent
    appInstalledForUser = false;
    const res2 = await adapter.send({
      ...envelope,
      employee: { ...envelope.employee, entraObjectId: 'resolved-oid-1234' },
    });
    expect(res2.status).toBe('skipped_no_teams_consent');
  });

  it('revalidates employee eligibility, consent, and poll deadlines before notification delivery', async () => {
    const capturedMessages: NotificationQueueMessage[] = [];
    const spyQueue: NotificationQueue = {
      async enqueue(msg) {
        capturedMessages.push(msg);
      },
      async enqueueBatch(msgs): Promise<BatchEnqueueResult> {
        capturedMessages.push(...msgs);
        return { succeeded: msgs.length, failed: [] };
      },
    };

    const { container, repo, wa, teams } = await createDynamoContainer({ queue: spyQueue });
    const inFuture = new Date(Date.now() + 7200_000).toISOString();

    const evRes = await apiCall(container, 'POST', '/api/events', {
      user: 'handler-1',
      body: { title: 'Revalidation Event', description: '', eventDate: inFuture, closingTime: inFuture },
    });
    const eventId = (evRes.json.event as { id: string }).id;
    await apiCall(container, 'PATCH', `/api/events/${eventId}`, {
      user: 'handler-1',
      body: { status: 'active' },
    });

    // Add 4 employees initially opted in to both WhatsApp and Teams
    const empIds: string[] = [];
    for (let i = 1; i <= 4; i++) {
      const r = await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
        user: 'handler-1',
        body: {
          employeeName: `Employee ${i}`,
          mobileNumber: `+1202555020${i}`,
          corporateEmail: `reval${i}@example.com`,
          employeeId: `EMP-R${i}`,
          entraObjectId: `oid-reval-${i}`,
          whatsappOptIn: true,
          teamsAuthorized: true,
        },
      });
      empIds.push((r.json.employee as { id: string }).id);
    }

    const pollRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Revalidation Poll',
        deadline: inFuture,
        questions: [
          {
            id: 'q1',
            prompt: 'Approve?',
            type: 'yes_no',
            allowNominationNote: false,
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' },
            ],
          },
        ],
      },
    });
    const pollId = (pollRes.json.poll as { id: string }).id;

    // Publish with both WhatsApp & Teams -> enqueues fanout message
    await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'both' },
    });

    // Process fanout page to generate per-recipient delivery envelopes (8 total: 4 WA + 4 Teams)
    const fanoutMsg = capturedMessages.shift()!;
    await container.notificationProcessor.processFanout(
      fanoutMsg as Extract<NotificationQueueMessage, { messageType: 'fanout' }>,
      spyQueue
    );
    expect(capturedMessages).toHaveLength(8);

    // Mutate state AFTER enqueue and BEFORE worker delivery:
    // 1) Employee 1 removed from roster
    await apiCall(container, 'DELETE', `/api/events/${eventId}/employees/${empIds[0]}`, {
      user: 'handler-1',
    });
    // 2) Employee 2 revokes WhatsApp opt-in
    await apiCall(container, 'PATCH', `/api/events/${eventId}/employees/${empIds[1]}`, {
      user: 'handler-1',
      body: { whatsappOptIn: false },
    });
    // 3) Employee 3 revokes Teams authorization
    await apiCall(container, 'PATCH', `/api/events/${eventId}/employees/${empIds[2]}`, {
      user: 'handler-1',
      body: { teamsAuthorized: false },
    });

    // Deliver all messages for Employees 1, 2, 3 (keep Employee 4's messages for after poll close)
    const emp4Messages: NotificationQueueMessage[] = [];
    for (const msg of capturedMessages) {
      if (msg.messageType === 'delivery' && msg.envelope.employee.id === empIds[3]) {
        emp4Messages.push(msg);
        continue;
      }
      if (msg.messageType === 'delivery') {
        const res = await container.notificationProcessor.processEnvelope(msg.envelope);
        expect(res.retryable).toBe(false);
      }
    }

    // Close the poll BEFORE Employee 4's queued messages are processed
    await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/close`, {
      user: 'handler-1',
    });
    for (const msg of emp4Messages) {
      if (msg.messageType === 'delivery') {
        const res = await container.notificationProcessor.processEnvelope(msg.envelope);
        expect(res.retryable).toBe(false);
      }
    }

    // Verify only valid consented deliveries were actually sent:
    // - Emp 1: 0 sent (both skipped_not_eligible)
    // - Emp 2: WA skipped_opt_out, Teams delivered (1 Teams)
    // - Emp 3: WA delivered (1 WA), Teams skipped_no_teams_consent
    // - Emp 4: 0 sent (both skipped_poll_closed)
    expect(wa.outbox).toHaveLength(1);
    expect(wa.outbox[0]?.envelope.employee.id).toBe(empIds[2]);
    expect(teams.outbox).toHaveLength(1);
    expect(teams.outbox[0]?.envelope.employee.id).toBe(empIds[1]);

    const summary = await container.notificationService.getDeliverySummary(pollId);
    expect(summary.total).toBe(8);
    expect(summary.delivered).toBe(2);
    expect(summary.skipped).toBe(6);
    expect(summary.skipReasons).toEqual({
      skipped_not_eligible: 2,
      skipped_opt_out: 1,
      skipped_no_teams_consent: 1,
      skipped_poll_closed: 2,
    });
    expect((await repo.listNotificationJobs(pollId)).length).toBe(8);
  });

  it('rejects atomic vote transactions when the matched employee roster record is concurrently modified or reassigned', async () => {
    const { container, repo } = await createDynamoContainer();
    const inFuture = new Date(Date.now() + 7200_000).toISOString();

    const evRes = await apiCall(container, 'POST', '/api/events', {
      user: 'handler-1',
      body: { title: 'Concurrent Roster Event', description: '', eventDate: inFuture, closingTime: inFuture },
    });
    const eventId = (evRes.json.event as { id: string }).id;
    await apiCall(container, 'PATCH', `/api/events/${eventId}`, {
      user: 'handler-1',
      body: { status: 'active' },
    });

    const empRes = await apiCall(container, 'POST', `/api/events/${eventId}/employees`, {
      user: 'handler-1',
      body: {
        employeeName: 'Employee A',
        mobileNumber: '+12025550301',
        corporateEmail: 'employee.a@example.com',
        employeeId: 'EMP-001',
        entraObjectId: 'oid-emp-a',
      },
    });
    const emp = empRes.json.employee as {
      id: string;
      updatedAt: string;
      corporateEmail: string;
      employeeId: string;
      entraObjectId: string;
    };

    const pollRes = await apiCall(container, 'POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Concurrent Roster Poll',
        deadline: inFuture,
        questions: [
          {
            id: 'q1',
            prompt: 'Approve?',
            type: 'yes_no',
            allowNominationNote: false,
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' },
            ],
          },
        ],
      },
    });
    const pollId = (pollRes.json.poll as { id: string }).id;
    await apiCall(container, 'POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'none' },
    });

    // 1. Simulate concurrent metadata edit between eligibility check and TransactWriteItems -> 409 ROSTER_MODIFIED
    await apiCall(container, 'PATCH', `/api/events/${eventId}/employees/${emp.id}`, {
      user: 'handler-1',
      body: { employeeName: 'Employee A Updated' },
    });

    await expect(
      repo.submitBallotAtomic({
        pollId,
        eventId,
        employeeRecordId: emp.id,
        expectedEmployeeUpdatedAt: emp.updatedAt, // stale timestamp!
        expectedEmployeeIdentity: {
          entraObjectId: emp.entraObjectId,
          corporateEmail: emp.corporateEmail,
          employeeId: emp.employeeId,
        },
        identityKey: 'oid:oid-emp-a',
        identityKeys: ['oid:oid-emp-a', 'email:employee.a@example.com', 'empid:EMP-001'],
        nowIso: new Date().toISOString(),
        ballot: {
          id: 'bal_stale_1',
          pollId,
          eventId,
          answers: [{ questionId: 'q1', selectedOptionIds: ['yes'] }],
          submittedAt: new Date().toISOString(),
        },
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ROSTER_MODIFIED' });

    // 2. Simulate concurrent identity reassignment to another employee -> 403 NOT_ELIGIBLE
    await apiCall(container, 'PATCH', `/api/events/${eventId}/employees/${emp.id}`, {
      user: 'handler-1',
      body: {
        corporateEmail: 'someone.else@example.com',
        employeeId: 'EMP-999',
        entraObjectId: 'oid-other',
      },
    });

    await expect(
      repo.submitBallotAtomic({
        pollId,
        eventId,
        employeeRecordId: emp.id,
        expectedEmployeeUpdatedAt: emp.updatedAt,
        expectedEmployeeIdentity: {
          entraObjectId: emp.entraObjectId,
          corporateEmail: emp.corporateEmail,
          employeeId: emp.employeeId,
        },
        identityKey: 'oid:oid-emp-a',
        identityKeys: ['oid:oid-emp-a', 'email:employee.a@example.com', 'empid:EMP-001'],
        nowIso: new Date().toISOString(),
        ballot: {
          id: 'bal_stale_2',
          pollId,
          eventId,
          answers: [{ questionId: 'q1', selectedOptionIds: ['yes'] }],
          submittedAt: new Date().toISOString(),
        },
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'NOT_ELIGIBLE' });

    // Zero ballots should have been recorded
    expect(await repo.listAnonymousBallots(pollId)).toHaveLength(0);
  });

  it('handles duplicate, out-of-order, and multi-event WhatsApp status webhooks and reports read/skip breakdowns', async () => {
    const appSecret = 'test-meta-app-secret-2';
    const { container, repo } = await createDynamoContainer({ whatsappAppSecret: appSecret });

    const sign = (body: string) =>
      'sha256=' + crypto.createHmac('sha256', appSecret).update(body, 'utf8').digest('hex');

    // Seed two sent WhatsApp jobs
    for (const [jobId, wamid] of [
      ['ntf_wa_a', 'wamid.ORDER_A'],
      ['ntf_wa_b', 'wamid.ORDER_B'],
    ] as const) {
      await repo.createNotificationJobIdempotent({
        id: jobId,
        idempotencyKey: `poll_wh:invite:publish:${jobId}:whatsapp`,
        eventId: 'evt_wh',
        pollId: 'poll_wh',
        employeeRecordId: 'emp_wh',
        channel: 'whatsapp',
        kind: 'invite',
        status: 'queued',
        attempts: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      await repo.updateNotificationJob('poll_wh', jobId, {
        status: 'sent',
        providerMessageId: wamid,
        updatedAt: new Date().toISOString(),
      });
    }

    // 1. Single webhook containing out-of-order batch (read@200 before delivered@100) + unknown message ID
    const batchPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: 'wamid.ORDER_A', status: 'read', timestamp: '1765800200' },
                  { id: 'wamid.ORDER_A', status: 'delivered', timestamp: '1765800100' },
                  { id: 'wamid.UNKNOWN', status: 'delivered', timestamp: '1765800150' },
                ],
              },
            },
          ],
        },
      ],
    });
    const batchRes = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: batchPayload,
      headers: { 'X-Hub-Signature-256': sign(batchPayload) },
    });
    expect(batchRes.status).toBe(200);
    // Sorted by timestamp: delivered@100 (updated) -> read@200 (updated); unknown@150 (unknown)
    expect(batchRes.json).toEqual({
      received: 3,
      updated: 2,
      duplicates: 0,
      outOfOrder: 0,
      unknown: 1,
    });
    expect((await repo.getNotificationJob('poll_wh', 'ntf_wa_a'))?.status).toBe('read');

    // 2. Duplicate 'read' webhook & out-of-order 'failed' after 'read'
    const dupAndStale = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: 'wamid.ORDER_A', status: 'read', timestamp: '1765800200' },
                  { id: 'wamid.ORDER_A', status: 'failed', timestamp: '1765800250' },
                ],
              },
            },
          ],
        },
      ],
    });
    const dupRes = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: dupAndStale,
      headers: { 'X-Hub-Signature-256': sign(dupAndStale) },
    });
    expect(dupRes.status).toBe(200);
    expect(dupRes.json).toEqual({
      received: 2,
      updated: 0,
      duplicates: 1,
      outOfOrder: 1,
      unknown: 0,
    });
    expect((await repo.getNotificationJob('poll_wh', 'ntf_wa_a'))?.status).toBe('read');

    // 3. Job B transitions to 'failed', then receives duplicate 'failed' and out-of-order 'sent'
    const failPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  {
                    id: 'wamid.ORDER_B',
                    status: 'failed',
                    timestamp: '1765800300',
                    errors: [{ code: 131026, title: 'Message undeliverable' }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const failRes = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: failPayload,
      headers: { 'X-Hub-Signature-256': sign(failPayload) },
    });
    expect(failRes.status).toBe(200);
    expect(failRes.json).toMatchObject({ received: 1, updated: 1 });

    const dupFailAndStaleSent = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: 'wamid.ORDER_B', status: 'failed', timestamp: '1765800300' },
                  { id: 'wamid.ORDER_B', status: 'sent', timestamp: '1765800050' },
                ],
              },
            },
          ],
        },
      ],
    });
    const failDupRes = await apiCall(container, 'POST', '/api/webhooks/whatsapp', {
      rawBody: dupFailAndStaleSent,
      headers: { 'X-Hub-Signature-256': sign(dupFailAndStaleSent) },
    });
    expect(failDupRes.status).toBe(200);
    expect(failDupRes.json).toEqual({
      received: 2,
      updated: 0,
      duplicates: 1,
      outOfOrder: 1,
      unknown: 0,
    });
    expect((await repo.getNotificationJob('poll_wh', 'ntf_wa_b'))?.status).toBe('failed');

    // 4. Verify rich delivery summary reports read, delivered, failed, and byStatus
    const summary = await container.notificationService.getDeliverySummary('poll_wh');
    expect(summary.total).toBe(2);
    expect(summary.delivered).toBe(1);
    expect(summary.read).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.byChannel.whatsapp.read).toBe(1);
    expect(summary.byStatus).toEqual({ read: 1, failed: 1 });
  });
});
