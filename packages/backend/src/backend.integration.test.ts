import { describe, expect, it } from 'vitest';
import { mapCognitoClaimsToIdentity } from './auth/cognito.js';
import { loadConfig } from './config.js';
import { createAppContainer } from './container.js';
import { handleApiRequest } from './api/router.js';
import { FakeMessagingAdapter } from './notifications/fake-adapter.js';
import { TeamsProactiveAdapter } from './notifications/teams-adapter.js';
import { parseWhatsAppWebhookSecretString } from './notifications/whatsapp-webhook.js';

function createTestEnv() {
  const config = loadConfig({
    APP_ENV: 'test',
    AUTH_MODE: 'dev',
    STORAGE_BACKEND: 'memory',
    MESSAGING_MODE: 'fake',
    PUBLIC_APP_URL: 'https://events.example.com',
    ALLOWED_ORIGINS: 'https://events.example.com',
  });
  const waAdapter = new FakeMessagingAdapter('whatsapp');
  const teamsAdapter = new FakeMessagingAdapter('teams', { teamsAppInstalled: true });
  const container = createAppContainer(config, {
    whatsappAdapter: waAdapter,
    teamsAdapter,
  });

  async function request(
    method: string,
    path: string,
    options: { user?: string; body?: unknown } = {}
  ) {
    const res = await handleApiRequest(
      {
        method,
        path,
        headers: options.user ? { 'x-dev-user': options.user } : {},
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      },
      container
    );
    const json =
      res.headers['Content-Type']?.includes('application/json') && res.body
        ? JSON.parse(res.body)
        : undefined;
    return { ...res, json };
  }

  return { container, waAdapter, teamsAdapter, request };
}

describe('Configuration fail-closed guards', () => {
  it('fails closed in production when dev auth, fake messaging, or missing Cognito config is used', () => {
    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_MODE: 'dev',
        STORAGE_BACKEND: 'dynamodb',
        MESSAGING_MODE: 'live',
      })
    ).toThrow(/PRODUCTION_FAIL_CLOSED/);

    expect(() =>
      loadConfig({
        APP_ENV: 'production',
        AUTH_MODE: 'cognito',
        COGNITO_USER_POOL_ID: 'ap-south-1_abc123',
        COGNITO_CLIENT_ID: 'client123',
        STORAGE_BACKEND: 'dynamodb',
        DYNAMODB_TABLE_NAME: 'votes-prod',
        MESSAGING_MODE: 'fake',
      })
    ).toThrow(/PRODUCTION_FAIL_CLOSED/);
  });

  it('forbids live messaging in test environment', () => {
    expect(() =>
      loadConfig({
        APP_ENV: 'test',
        MESSAGING_MODE: 'live',
      })
    ).toThrow(/Live messaging is forbidden in test environment/);
  });
});

describe('Event Voting Platform end-to-end backend security & workflow', () => {
  const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const futureDeadline = new Date(Date.now() + 6 * 24 * 60 * 60 * 1000).toISOString();
  const beyondClosing = new Date(Date.now() + 9 * 24 * 60 * 60 * 1000).toISOString();

  it('enforces handler authorization, event ownership, and employee portal isolation', async () => {
    const { request } = createTestEnv();

    // Unauthenticated rejected
    const unauth = await request('GET', '/api/events');
    expect(unauth.statusCode).toBe(401);

    // Regular employee blocked from management portal
    const empAttempt = await request('GET', '/api/events', { user: 'emp-a' });
    expect(empAttempt.statusCode).toBe(403);
    expect(empAttempt.json.error.code).toBe('HANDLER_ROLE_REQUIRED');

    // Handler 1 creates an event
    const created = await request('POST', '/api/events', {
      user: 'handler-1',
      body: {
        title: 'Leadership Awards',
        description: 'Annual peer awards',
        eventDate: futureDate,
        closingTime: futureDate,
      },
    });
    expect(created.statusCode).toBe(201);
    const eventId = created.json.event.id as string;

    // Handler 2 (not owner, not assigned) cannot see or modify Handler 1's event
    const h2List = await request('GET', '/api/events', { user: 'handler-2' });
    expect(h2List.statusCode).toBe(200);
    expect(h2List.json.events).toHaveLength(0);

    const h2Get = await request('GET', `/api/events/${eventId}`, { user: 'handler-2' });
    expect(h2Get.statusCode).toBe(403);
    expect(h2Get.json.error.code).toBe('EVENT_ACCESS_DENIED');

    const h2Patch = await request('PATCH', `/api/events/${eventId}`, {
      user: 'handler-2',
      body: { title: 'Hijacked Title' },
    });
    expect(h2Patch.statusCode).toBe(403);

    // Handler 1 assigns Handler 2 -> now Handler 2 can access
    const assign = await request('PATCH', `/api/events/${eventId}`, {
      user: 'handler-1',
      body: { assignedHandlerIds: ['handler.two@example.com'] },
    });
    expect(assign.statusCode).toBe(200);

    const h2GetAfter = await request('GET', `/api/events/${eventId}`, { user: 'handler-2' });
    expect(h2GetAfter.statusCode).toBe(200);
    expect(h2GetAfter.json.event.id).toBe(eventId);
  });

  it('imports CSV, enforces poll deadline & immutability, handles voting edge cases, and sends privacy-safe results & reminders', async () => {
    const { request, waAdapter, teamsAdapter, container } = createTestEnv();

    // 1. Create event
    const evtRes = await request('POST', '/api/events', {
      user: 'handler-1',
      body: {
        title: 'Annual Town Hall',
        description: 'Company voting event',
        eventDate: futureDate,
        closingTime: futureDate,
      },
    });
    const eventId = evtRes.json.event.id as string;

    // 2. Preview & import CSV (with phone normalization, duplicate detection, and opt-in flags)
    const csvText = [
      'employee_name,mobile_number,corporate_email,employee_id,entra_object_id,whatsapp_opt_in,teams_authorized',
      'Example Employee A,+1 (202) 555-0101,employee.a@example.com,EMP-001,00000000-0000-4000-8000-000000000201,true,true',
      'Example Employee B,202-555-0102,employee.b@example.com,EMP-002,00000000-0000-4000-8000-000000000202,true,false',
      'Example Employee C,+12025550103,employee.c@example.com,EMP-003,,false,true',
      'Duplicate Email,+12025550199,employee.a@example.com,EMP-099,,true,true',
    ].join('\n');

    const previewRes = await request('POST', `/api/events/${eventId}/employees/import-preview`, {
      user: 'handler-1',
      body: { csvText, defaultCountryCode: '+1' },
    });
    expect(previewRes.statusCode).toBe(200);
    expect(previewRes.json.preview.validCount).toBe(3);
    expect(previewRes.json.preview.duplicateCount).toBe(1);

    const importRes = await request('POST', `/api/events/${eventId}/employees/import`, {
      user: 'handler-1',
      body: { csvText, defaultCountryCode: '+1' },
    });
    expect(importRes.statusCode).toBe(200);
    expect(importRes.json.importedCount).toBe(3);

    const employees = importRes.json.employees as Array<{ id: string; employeeId: string; corporateEmail: string; employeeName: string }>;
    const empA = employees.find((e) => e.employeeId === 'EMP-001')!;
    const empB = employees.find((e) => e.employeeId === 'EMP-002')!;
    const empC = employees.find((e) => e.employeeId === 'EMP-003')!;

    // 3. Reject poll deadline later than event closing time
    const badDeadlinePoll = await request('POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Invalid Deadline Poll',
        deadline: beyondClosing,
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
    expect(badDeadlinePoll.statusCode).toBe(400);
    expect(badDeadlinePoll.json.error.code).toBe('DEADLINE_EXCEEDS_EVENT');

    // 4. Create valid poll with linked employee options + nomination notes
    const pollRes = await request('POST', `/api/events/${eventId}/polls`, {
      user: 'handler-1',
      body: {
        title: 'Employee of the Year',
        deadline: futureDeadline,
        questions: [
          {
            id: 'q-eoy',
            prompt: 'Who should receive the Employee of the Year award?',
            type: 'single_choice',
            allowNominationNote: true,
            options: [
              {
                id: 'opt-a',
                label: empA.employeeName,
                linkedEmployeeRecordId: empA.id,
                linkedEmployeeId: empA.employeeId,
                linkedCorporateEmail: empA.corporateEmail,
              },
              {
                id: 'opt-b',
                label: empB.employeeName,
                linkedEmployeeRecordId: empB.id,
                linkedEmployeeId: empB.employeeId,
                linkedCorporateEmail: empB.corporateEmail,
              },
              {
                id: 'opt-c',
                label: empC.employeeName,
                linkedEmployeeRecordId: empC.id,
                linkedEmployeeId: empC.employeeId,
                linkedCorporateEmail: empC.corporateEmail,
              },
            ],
          },
        ],
      },
    });
    expect(pollRes.statusCode).toBe(201);
    const pollId = pollRes.json.poll.id as string;

    // Draft poll cannot be voted on by employees
    const draftView = await request('GET', `/api/vote/${pollId}`, { user: 'emp-a' });
    expect(draftView.statusCode).toBe(200);
    expect(draftView.json.eligibility.eligible).toBe(false);
    expect(draftView.json.eligibility.reason).toBe('POLL_NOT_PUBLISHED');
    expect(draftView.json.poll.questions).toHaveLength(0);

    // 5. Publish poll to BOTH WhatsApp and Teams
    const pubRes = await request('POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'both' },
    });
    expect(pubRes.statusCode).toBe(200);
    expect(pubRes.json.voteUrl).toBe(`https://events.example.com/vote/${pollId}`);
    expect(pubRes.json.notificationsEnqueued).toBe(6); // 3 employees x 2 channels

    // Verify both channels sent the exact same poll link and respected opt-in / Teams consent / Entra OID
    const waLinks = new Set(waAdapter.outbox.map((e) => e.envelope.voteUrl));
    const teamsLinks = new Set(teamsAdapter.outbox.map((e) => e.envelope.voteUrl));
    expect(waLinks).toEqual(new Set([`https://events.example.com/vote/${pollId}`]));
    expect(teamsLinks).toEqual(new Set([`https://events.example.com/vote/${pollId}`]));

    // Employee C had whatsappOptIn=false -> skipped_opt_out before calling WhatsApp adapter
    const deliveriesRes = await request('GET', `/api/events/${eventId}/polls/${pollId}/deliveries`, {
      user: 'handler-1',
    });
    expect(deliveriesRes.statusCode).toBe(200);
    const deliveries = deliveriesRes.json.deliveries as Array<{
      employeeRecordId: string;
      channel: string;
      status: string;
    }>;
    expect(waAdapter.outbox.find((e) => e.envelope.employee.employeeId === 'EMP-003')).toBeUndefined();
    expect(
      deliveries.find((d) => d.employeeRecordId === empC.id && d.channel === 'whatsapp')?.status
    ).toBe('skipped_opt_out');
    // Employee B had teamsAuthorized=false -> skipped_no_teams_consent before calling Teams adapter
    expect(teamsAdapter.outbox.find((e) => e.envelope.employee.employeeId === 'EMP-002')).toBeUndefined();
    expect(
      deliveries.find((d) => d.employeeRecordId === empB.id && d.channel === 'teams')?.status
    ).toBe('skipped_no_teams_consent');
    // Employee C had missing entraObjectId -> skipped_missing_entra_oid
    expect(
      teamsAdapter.outbox.find((e) => e.envelope.employee.employeeId === 'EMP-003')?.result.status
    ).toBe('skipped_missing_entra_oid');
    // Employee A had opt-in + teamsAuthorized + entraObjectId -> delivered on both
    expect(
      waAdapter.outbox.find((e) => e.envelope.employee.employeeId === 'EMP-001')?.result.status
    ).toBe('delivered');
    expect(
      teamsAdapter.outbox.find((e) => e.envelope.employee.employeeId === 'EMP-001')?.result.status
    ).toBe('delivered');

    // Duplicate publish call is deduplicated (0 duplicate invites enqueued)
    const dupPub = await request('POST', `/api/events/${eventId}/polls/${pollId}/publish`, {
      user: 'handler-1',
      body: { channels: 'both' },
    });
    expect(dupPub.statusCode).toBe(200);
    expect(dupPub.json.notificationsEnqueued).toBe(0);

    // 6. Published poll immutability: block question edits
    const mutateRes = await request('PATCH', `/api/events/${eventId}/polls/${pollId}`, {
      user: 'handler-1',
      body: {
        questions: [
          {
            id: 'q-eoy',
            prompt: 'Tampered question?',
            type: 'single_choice',
            allowNominationNote: false,
            options: [
              { id: 'opt-a', label: 'A' },
              { id: 'opt-b', label: 'B' },
            ],
          },
        ],
      },
    });
    expect(mutateRes.statusCode).toBe(409);
    expect(mutateRes.json.error.code).toBe('PUBLISHED_POLL_IMMUTABLE');

    // 7. Unlisted employee (forwarded link) is rejected
    const unlistedView = await request('GET', `/api/vote/${pollId}`, { user: 'unlisted' });
    expect(unlistedView.statusCode).toBe(200);
    expect(unlistedView.json.eligibility.eligible).toBe(false);
    expect(unlistedView.json.eligibility.reason).toBe('NOT_ON_LIST');

    const unlistedVote = await request('POST', `/api/vote/${pollId}`, {
      user: 'unlisted',
      body: { answers: [{ questionId: 'q-eoy', selectedOptionIds: ['opt-a'] }] },
    });
    expect(unlistedVote.statusCode).toBe(403);
    expect(unlistedVote.json.error.code).toBe('NOT_ELIGIBLE');

    // 8. Self-voting is strictly blocked
    const selfVoteView = await request('GET', `/api/vote/${pollId}`, { user: 'emp-a' });
    expect(selfVoteView.json.eligibility.selfOptionIds).toEqual(['opt-a']);

    const selfVote = await request('POST', `/api/vote/${pollId}`, {
      user: 'emp-a',
      body: { answers: [{ questionId: 'q-eoy', selectedOptionIds: ['opt-a'] }] },
    });
    expect(selfVote.statusCode).toBe(403);
    expect(selfVote.json.error.code).toBe('SELF_VOTE_FORBIDDEN');

    // 9. Concurrent duplicate vote submissions: 10 parallel requests from Employee A -> strictly 1 succeeds, 9 get 409
    const concurrentResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        request('POST', `/api/vote/${pollId}`, {
          user: 'emp-a',
          body: {
            answers: [
              {
                questionId: 'q-eoy',
                selectedOptionIds: ['opt-b'],
                nominationNote: 'Outstanding leadership',
              },
            ],
          },
        })
      )
    );
    const createdVotes = concurrentResults.filter((r) => r.statusCode === 201);
    const duplicateVotes = concurrentResults.filter(
      (r) => r.statusCode === 409 && r.json.error.code === 'ALREADY_VOTED'
    );
    expect(createdVotes).toHaveLength(1);
    expect(duplicateVotes).toHaveLength(9);

    // 10. Forwarded link opened by eligible Employee B works as Employee B (cannot reuse Employee A's identity)
    const empBVote = await request('POST', `/api/vote/${pollId}`, {
      user: 'emp-b',
      body: { answers: [{ questionId: 'q-eoy', selectedOptionIds: ['opt-a'] }] },
    });
    expect(empBVote.statusCode).toBe(201);

    // 11. Manual reminder sends ONLY to eligible non-voter (Employee C), never Employee A or B
    waAdapter.outbox.length = 0;
    teamsAdapter.outbox.length = 0;

    const remindRes = await request('POST', `/api/events/${eventId}/polls/${pollId}/reminders`, {
      user: 'handler-1',
      body: { channels: ['whatsapp', 'teams'] },
    });
    expect(remindRes.statusCode).toBe(200);
    expect(remindRes.json.pendingCount).toBe(1);
    expect(remindRes.json.enqueued).toBe(2); // only Employee C x 2 channels
    expect(waAdapter.outbox.every((e) => e.envelope.employee.employeeId === 'EMP-003')).toBe(true);
    expect(teamsAdapter.outbox.every((e) => e.envelope.employee.employeeId === 'EMP-003')).toBe(true);

    // 12. Scheduled reminder dispatches only to non-voters when executed
    const schedTime = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    const schedRes = await request('POST', `/api/events/${eventId}/polls/${pollId}/reminders/schedule`, {
      user: 'handler-1',
      body: { scheduledAt: schedTime, channels: ['whatsapp'] },
    });
    expect(schedRes.statusCode).toBe(201);
    const reminderId = schedRes.json.reminder.id as string;

    waAdapter.outbox.length = 0;
    const execRes = await container.notificationService.executeScheduledReminder({
      reminderId,
      eventId,
      pollId,
      channels: ['whatsapp'],
    });
    expect(execRes.enqueued).toBe(1); // still only Employee C
    // Employee C has whatsappOptIn=false, so processor skips before invoking WhatsApp adapter
    expect(waAdapter.outbox).toHaveLength(0);
    const schedDeliveries = await container.repo.listNotificationJobs(pollId);
    const schedJob = schedDeliveries.find((j) =>
      j.idempotencyKey.includes(`:reminder:sched_${reminderId}:`)
    );
    expect(schedJob?.employeeRecordId).toBe(empC.id);
    expect(schedJob?.status).toBe('skipped_opt_out');

    // 13. Results report & CSV export: aggregate counts only, zero voter-to-choice exposure
    const resultsRes = await request('GET', `/api/events/${eventId}/polls/${pollId}/results`, {
      user: 'handler-1',
    });
    expect(resultsRes.statusCode).toBe(200);
    const report = resultsRes.json.report;
    expect(report.eligibleCount).toBe(3);
    expect(report.ballotCount).toBe(2);
    expect(report.pendingCount).toBe(1);
    expect(report.pendingVoters).toHaveLength(1);
    expect(report.pendingVoters[0].employeeId).toBe('EMP-003');

    // Verify stored ballots contain zero voter identifiers and coarsened UTC-minute timestamps
    const storedBallots = await container.repo.listAnonymousBallots(pollId);
    expect(JSON.stringify(storedBallots)).not.toContain('employee.a@example.com');
    expect(JSON.stringify(storedBallots)).not.toContain('EMP-001');
    expect(JSON.stringify(storedBallots)).not.toContain(empA.id);
    for (const b of storedBallots) {
      expect(b.submittedAt).toMatch(/T\d{2}:\d{2}:00\.000Z$/);
    }

    const csvRes = await request('GET', `/api/events/${eventId}/polls/${pollId}/results.csv`, {
      user: 'handler-1',
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['Content-Type']).toContain('text/csv');
    expect(csvRes.body).toContain('Example Employee A,1,50.0');
    expect(csvRes.body).toContain('Example Employee B,1,50.0');
    expect(csvRes.body).not.toContain('employee.a@example.com');

    // 14. Close poll -> Employee C can no longer vote
    const closeRes = await request('POST', `/api/events/${eventId}/polls/${pollId}/close`, {
      user: 'handler-1',
    });
    expect(closeRes.statusCode).toBe(200);
    expect(closeRes.json.poll.status).toBe('closed');

    const closedVote = await request('POST', `/api/vote/${pollId}`, {
      user: 'emp-c',
      body: { answers: [{ questionId: 'q-eoy', selectedOptionIds: ['opt-a'] }] },
    });
    expect(closedVote.statusCode).toBe(409);
    expect(closedVote.json.error.code).toBe('POLL_CLOSED');
  });
});

describe('Cognito/Entra claim mapping and adapter failure resilience', () => {
  const baseConfig = loadConfig({
    APP_ENV: 'test',
    AUTH_MODE: 'dev',
    STORAGE_BACKEND: 'memory',
    MESSAGING_MODE: 'fake',
    TEAMS_APP_INSTALLED: 'true',
  });

  it('maps Cognito/Entra ID token claims cleanly with normalized identifiers and group roles', () => {
    const handler = mapCognitoClaimsToIdentity(
      {
        sub: 'cognito-sub-1',
        email: '  Handler.One@Corp.Example  ',
        name: 'Handler One',
        'custom:entra_oid': '  AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE  ',
        'custom:employee_id': '  emp-101  ',
        'cognito:groups': ['event-handlers'],
      },
      baseConfig
    );
    expect(handler.role).toBe('handler');
    expect(handler.corporateEmail).toBe('handler.one@corp.example');
    expect(handler.entraObjectId).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(handler.employeeId).toBe('EMP-101');

    const fallbackEmployee = mapCognitoClaimsToIdentity(
      {
        sub: 'cognito-sub-2',
        preferred_username: 'Emp.Two@Corp.Example',
        oid: '11111111-2222-3333-4444-555555555555',
        employeeid: 'emp-202',
      },
      baseConfig
    );
    expect(fallbackEmployee.role).toBe('employee');
    expect(fallbackEmployee.corporateEmail).toBe('emp.two@corp.example');
    expect(fallbackEmployee.entraObjectId).toBe('11111111-2222-3333-4444-555555555555');
    expect(fallbackEmployee.employeeId).toBe('EMP-202');
  });

  it('marks Teams notification as non-retryable failed when secret JSON is invalid', async () => {
    const adapter = new TeamsProactiveAdapter(baseConfig, {
      fetchImpl: async () => new Response('{}', { status: 200 }),
      secretLoader: async () => {
        throw new SyntaxError('Unexpected token');
      },
    });
    const res = await adapter.send({
      jobId: 'ntf_1',
      idempotencyKey: 'k1',
      eventId: 'evt_1',
      eventTitle: 'Town Hall',
      pollId: 'poll_1',
      pollTitle: 'Awards',
      pollDeadline: new Date(Date.now() + 3600_000).toISOString(),
      voteUrl: 'https://events.example.com/vote/poll_1',
      channel: 'teams',
      kind: 'invite',
      employee: {
        id: 'emp_1',
        eventId: 'evt_1',
        employeeName: 'Emp One',
        mobileNumber: '+12025550101',
        corporateEmail: 'emp.one@example.com',
        entraObjectId: '11111111-2222-3333-4444-555555555555',
        whatsappOptIn: false,
        teamsAuthorized: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    });
    expect(res.status).toBe('failed');
    expect(res.retryable).toBe(false);
    expect(res.reason).toContain('not valid JSON');
  });

  it('treats an unpopulated or malformed WhatsApp secret as unconfigured so the webhook fails closed', () => {
    expect(parseWhatsAppWebhookSecretString('h7#Kx9!placeholder-random-string')).toEqual({});
    expect(parseWhatsAppWebhookSecretString('["not","an","object"]')).toEqual({});
    expect(parseWhatsAppWebhookSecretString(undefined)).toEqual({ appSecret: undefined, webhookVerifyToken: undefined });
    expect(parseWhatsAppWebhookSecretString('{"appSecret":"","webhookVerifyToken":42}')).toEqual({ appSecret: undefined, webhookVerifyToken: undefined });
    expect(parseWhatsAppWebhookSecretString('{"appSecret":"app-secret-value","webhookVerifyToken":"verify-value","accessToken":"x"}')).toEqual({
      appSecret: 'app-secret-value',
      webhookVerifyToken: 'verify-value',
    });
  });
});
