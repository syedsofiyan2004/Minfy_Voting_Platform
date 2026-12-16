import crypto from 'node:crypto';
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

describe('DynamoDB-compatible storage & hardened security integration tests', () => {
  const ddbServer = new DynamoDbLocalServer();
  let endpoint = '';

  beforeAll(async () => {
    endpoint = await ddbServer.start();
  });

  afterAll(async () => {
    await ddbServer.stop();
  });

  function createDynamoContainer(opts?: {
    tableName?: string;
    queue?: NotificationQueue;
    whatsappAppSecret?: string;
    whatsappWebhookVerifyToken?: string;
  }) {
    const tableName = opts?.tableName ?? `eventvote-test-${crypto.randomUUID().slice(0, 8)}`;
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
    const { container, repo } = createDynamoContainer();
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
    const empBId = (empBRes.json.employee as { id: string }).id;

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
    const { container } = createDynamoContainer();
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
    const { container } = createDynamoContainer();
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

    const { container, wa } = createDynamoContainer({ queue: spyQueue });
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
    const { container, repo } = createDynamoContainer({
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
    const { config } = createDynamoContainer();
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
});
