import { authenticateRequest } from '../auth/authenticator.js';
import { DEV_PERSONAS } from '../auth/dev-auth.js';
import type { AppContainer } from '../container.js';
import {
  extractWhatsAppStatusEvents,
  verifyMetaChallengeToken,
  verifyMetaWebhookSignature,
} from '../notifications/whatsapp-webhook.js';
import {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from './errors.js';
import { buildSecurityHeaders, safeLog } from './security.js';

export interface HttpRequest {
  method: string;
  path: string;
  query?: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  body?: string;
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

function parseJsonBody(raw: string | undefined): unknown {
  if (!raw || !raw.trim()) return {};
  if (raw.length > 2_500_000) {
    throw new BadRequestError('Request payload exceeds maximum allowed size.', 'PAYLOAD_TOO_LARGE');
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new BadRequestError('Request body must be valid JSON.', 'INVALID_JSON');
  }
}

function jsonResponse(
  statusCode: number,
  data: unknown,
  baseHeaders: Record<string, string>
): HttpResponse {
  return {
    statusCode,
    headers: {
      ...baseHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(data),
  };
}

export async function handleApiRequest(
  req: HttpRequest,
  container: AppContainer
): Promise<HttpResponse> {
  const origin = Object.entries(req.headers).find(([k]) => k.toLowerCase() === 'origin')?.[1];
  const baseHeaders = buildSecurityHeaders(origin, container.config);
  const method = req.method.toUpperCase();
  const path = req.path.replace(/\/+$/, '') || '/';

  if (method === 'OPTIONS') {
    return { statusCode: 204, headers: baseHeaders, body: '' };
  }

  try {
    // Public health & runtime readiness metadata (zero secrets or PII)
    if (method === 'GET' && path === '/api/health') {
      return jsonResponse(
        200,
        {
          status: 'ok',
          environment: container.config.appEnv,
          authMode: container.config.authMode,
          messagingMode: container.config.messagingMode,
          storageBackend: container.config.storageBackend,
        },
        baseHeaders
      );
    }

    // Isolated local dev persona catalog (strictly disabled in production)
    if (method === 'GET' && path === '/api/dev/personas') {
      if (container.config.appEnv === 'production' || container.config.authMode !== 'dev') {
        throw new NotFoundError('Route not found.');
      }
      return jsonResponse(
        200,
        {
          personas: Object.entries(DEV_PERSONAS).map(([key, p]) => ({
            key,
            displayName: p.displayName,
            role: p.role,
            corporateEmail: p.corporateEmail,
            employeeId: p.employeeId,
          })),
        },
        baseHeaders
      );
    }

    // Public Meta WhatsApp Cloud API delivery-status webhook (verified via token / HMAC-SHA256)
    if (path === '/api/webhooks/whatsapp') {
      if (method === 'GET') {
        const mode = req.query?.['hub.mode'];
        const token = req.query?.['hub.verify_token'];
        const challenge = req.query?.['hub.challenge'] ?? '';
        const secrets = await container.whatsappWebhookSecrets.getSecrets();
        if (mode !== 'subscribe' || !verifyMetaChallengeToken(token, secrets.webhookVerifyToken)) {
          throw new ForbiddenError('WhatsApp webhook verification failed.', 'WEBHOOK_VERIFY_FAILED');
        }
        return {
          statusCode: 200,
          headers: {
            ...baseHeaders,
            'Content-Type': 'text/plain; charset=utf-8',
          },
          body: challenge,
        };
      }

      if (method === 'POST') {
        const secrets = await container.whatsappWebhookSecrets.getSecrets();
        if (!secrets.appSecret) {
          throw new AppError(
            503,
            'WEBHOOK_SECRET_NOT_CONFIGURED',
            'WhatsApp webhook signature secret is not configured.'
          );
        }
        const sigHeader = Object.entries(req.headers).find(
          ([k]) => k.toLowerCase() === 'x-hub-signature-256'
        )?.[1];
        const rawBody = req.body ?? '';
        if (!verifyMetaWebhookSignature(rawBody, sigHeader, secrets.appSecret)) {
          throw new UnauthorizedError('Invalid WhatsApp webhook signature.', 'INVALID_WEBHOOK_SIGNATURE');
        }

        const payload = parseJsonBody(rawBody);
        const events = extractWhatsAppStatusEvents(payload);
        let updated = 0;
        let duplicates = 0;
        let outOfOrder = 0;
        let unknown = 0;
        for (const ev of events) {
          const res = await container.notificationService.applyWhatsAppDeliveryStatus(ev);
          if (res.outcome === 'updated') updated += 1;
          else if (res.outcome === 'duplicate') duplicates += 1;
          else if (res.outcome === 'out_of_order') outOfOrder += 1;
          else unknown += 1;
        }
        return jsonResponse(
          200,
          { received: events.length, updated, duplicates, outOfOrder, unknown },
          baseHeaders
        );
      }
    }

    // All other routes require authenticated corporate identity
    const identity = await authenticateRequest(req.headers, container.config);

    if (method === 'GET' && path === '/api/me') {
      return jsonResponse(
        200,
        {
          user: identity,
          integrations: {
            authMode: container.config.authMode,
            messagingMode: container.config.messagingMode,
            whatsappConfigured: Boolean(
              container.config.messagingMode === 'live' &&
                container.config.whatsappSecretArn &&
                container.config.whatsappPhoneNumberId
            ),
            whatsappTemplateName: container.config.whatsappTemplateName,
            teamsAppInstalled: container.config.teamsAppInstalled,
            teamsConfigured: Boolean(
              container.config.messagingMode === 'live' &&
                container.config.teamsSecretArn &&
                container.config.teamsAppInstalled
            ),
            publicAppUrl: container.config.publicAppUrl,
          },
        },
        baseHeaders
      );
    }

    // === Voting routes (accessible to authenticated employees) ===
    const voteMatch = path.match(/^\/api\/vote\/([^/]+)$/);
    if (voteMatch) {
      const pollId = decodeURIComponent(voteMatch[1]!);
      if (method === 'GET') {
        const view = await container.voteService.getVoterPollView(identity, pollId);
        return jsonResponse(200, view, baseHeaders);
      }
      if (method === 'POST') {
        const body = parseJsonBody(req.body);
        const receipt = await container.voteService.submitBallot(identity, pollId, body);
        return jsonResponse(201, receipt, baseHeaders);
      }
    }

    // === Event management routes (strictly authorized handlers only) ===
    if (path === '/api/events') {
      if (method === 'GET') {
        const events = await container.eventService.listAuthorizedEvents(identity);
        return jsonResponse(200, { events }, baseHeaders);
      }
      if (method === 'POST') {
        const body = parseJsonBody(req.body);
        const event = await container.eventService.createEvent(identity, body);
        return jsonResponse(201, { event }, baseHeaders);
      }
    }

    const eventMatch = path.match(/^\/api\/events\/([^/]+)$/);
    if (eventMatch) {
      const eventId = decodeURIComponent(eventMatch[1]!);
      if (method === 'GET') {
        const event = await container.eventService.getAuthorizedEvent(identity, eventId);
        return jsonResponse(200, { event }, baseHeaders);
      }
      if (method === 'PATCH' || method === 'PUT') {
        const body = parseJsonBody(req.body);
        const event = await container.eventService.updateEvent(identity, eventId, body);
        return jsonResponse(200, { event }, baseHeaders);
      }
      if (method === 'DELETE') {
        await container.eventService.deleteEvent(identity, eventId);
        return jsonResponse(200, { deleted: true }, baseHeaders);
      }
    }

    // === Event Employee roster & CSV import routes ===
    const empListMatch = path.match(/^\/api\/events\/([^/]+)\/employees$/);
    if (empListMatch) {
      const eventId = decodeURIComponent(empListMatch[1]!);
      if (method === 'GET') {
        const employees = await container.employeeService.listEmployees(identity, eventId);
        return jsonResponse(200, { employees }, baseHeaders);
      }
      if (method === 'POST') {
        const body = parseJsonBody(req.body);
        const employee = await container.employeeService.addEmployee(identity, eventId, body);
        return jsonResponse(201, { employee }, baseHeaders);
      }
    }

    const csvPreviewMatch = path.match(/^\/api\/events\/([^/]+)\/employees\/import-preview$/);
    if (csvPreviewMatch && method === 'POST') {
      const eventId = decodeURIComponent(csvPreviewMatch[1]!);
      const body = parseJsonBody(req.body);
      const preview = await container.employeeService.previewCsv(identity, eventId, body);
      return jsonResponse(200, { preview }, baseHeaders);
    }

    const csvCommitMatch = path.match(/^\/api\/events\/([^/]+)\/employees\/import$/);
    if (csvCommitMatch && method === 'POST') {
      const eventId = decodeURIComponent(csvCommitMatch[1]!);
      const body = parseJsonBody(req.body);
      const result = await container.employeeService.importCsv(identity, eventId, body);
      return jsonResponse(200, result, baseHeaders);
    }

    const empItemMatch = path.match(/^\/api\/events\/([^/]+)\/employees\/([^/]+)$/);
    if (empItemMatch) {
      const eventId = decodeURIComponent(empItemMatch[1]!);
      const empId = decodeURIComponent(empItemMatch[2]!);
      if (method === 'PATCH' || method === 'PUT') {
        const body = parseJsonBody(req.body);
        const employee = await container.employeeService.updateEmployee(identity, eventId, empId, body);
        return jsonResponse(200, { employee }, baseHeaders);
      }
      if (method === 'DELETE') {
        await container.employeeService.deleteEmployee(identity, eventId, empId);
        return jsonResponse(200, { deleted: true }, baseHeaders);
      }
    }

    // === Event Polls routes ===
    const pollsListMatch = path.match(/^\/api\/events\/([^/]+)\/polls$/);
    if (pollsListMatch) {
      const eventId = decodeURIComponent(pollsListMatch[1]!);
      if (method === 'GET') {
        const polls = await container.pollService.listPolls(identity, eventId);
        return jsonResponse(200, { polls }, baseHeaders);
      }
      if (method === 'POST') {
        const body = parseJsonBody(req.body);
        const poll = await container.pollService.createPoll(identity, eventId, body);
        return jsonResponse(201, { poll }, baseHeaders);
      }
    }

    const pollItemMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)$/);
    if (pollItemMatch) {
      const eventId = decodeURIComponent(pollItemMatch[1]!);
      const pollId = decodeURIComponent(pollItemMatch[2]!);
      if (method === 'GET') {
        const poll = await container.pollService.getPoll(identity, eventId, pollId);
        return jsonResponse(200, { poll, voteUrl: container.notificationService.buildVoteUrl(poll.id) }, baseHeaders);
      }
      if (method === 'PATCH' || method === 'PUT') {
        const body = parseJsonBody(req.body);
        const poll = await container.pollService.updatePoll(identity, eventId, pollId, body);
        return jsonResponse(200, { poll }, baseHeaders);
      }
      if (method === 'DELETE') {
        await container.pollService.deleteDraftPoll(identity, eventId, pollId);
        return jsonResponse(200, { deleted: true }, baseHeaders);
      }
    }

    const publishMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/publish$/);
    if (publishMatch && method === 'POST') {
      const eventId = decodeURIComponent(publishMatch[1]!);
      const pollId = decodeURIComponent(publishMatch[2]!);
      const body = parseJsonBody(req.body);
      const result = await container.pollService.publishPoll(identity, eventId, pollId, body);
      return jsonResponse(200, result, baseHeaders);
    }

    const closeMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/close$/);
    if (closeMatch && method === 'POST') {
      const eventId = decodeURIComponent(closeMatch[1]!);
      const pollId = decodeURIComponent(closeMatch[2]!);
      const poll = await container.pollService.closePoll(identity, eventId, pollId);
      return jsonResponse(200, { poll }, baseHeaders);
    }

    // === Results, CSV Export, Reminders, Delivery status ===
    const resultsMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/results$/);
    if (resultsMatch && method === 'GET') {
      const eventId = decodeURIComponent(resultsMatch[1]!);
      const pollId = decodeURIComponent(resultsMatch[2]!);
      const report = await container.voteService.getPollResults(identity, eventId, pollId);
      return jsonResponse(200, { report }, baseHeaders);
    }

    const exportMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/results\.csv$/);
    if (exportMatch && method === 'GET') {
      const eventId = decodeURIComponent(exportMatch[1]!);
      const pollId = decodeURIComponent(exportMatch[2]!);
      const { filename, csv } = await container.voteService.exportPollResultsCsv(identity, eventId, pollId);
      return {
        statusCode: 200,
        headers: {
          ...baseHeaders,
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
        body: csv,
      };
    }

    const remindMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/reminders$/);
    if (remindMatch && method === 'POST') {
      const eventId = decodeURIComponent(remindMatch[1]!);
      const pollId = decodeURIComponent(remindMatch[2]!);
      const body = parseJsonBody(req.body);
      const result = await container.notificationService.sendManualReminder(identity, eventId, pollId, body);
      return jsonResponse(200, result, baseHeaders);
    }

    const scheduleRemindMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/reminders\/schedule$/);
    if (scheduleRemindMatch && method === 'POST') {
      const eventId = decodeURIComponent(scheduleRemindMatch[1]!);
      const pollId = decodeURIComponent(scheduleRemindMatch[2]!);
      const body = parseJsonBody(req.body);
      const reminder = await container.notificationService.scheduleReminder(identity, eventId, pollId, body);
      return jsonResponse(201, { reminder }, baseHeaders);
    }

    const deliveriesMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/deliveries$/);
    if (deliveriesMatch && method === 'GET') {
      const eventId = decodeURIComponent(deliveriesMatch[1]!);
      const pollId = decodeURIComponent(deliveriesMatch[2]!);
      const deliveries = await container.notificationService.listDeliveries(identity, eventId, pollId);
      return jsonResponse(200, { deliveries }, baseHeaders);
    }

    const retryDeliveriesMatch = path.match(/^\/api\/events\/([^/]+)\/polls\/([^/]+)\/deliveries\/retry$/);
    if (retryDeliveriesMatch && method === 'POST') {
      const eventId = decodeURIComponent(retryDeliveriesMatch[1]!);
      const pollId = decodeURIComponent(retryDeliveriesMatch[2]!);
      const result = await container.notificationService.retryFailedDeliveries(identity, eventId, pollId);
      return jsonResponse(200, result, baseHeaders);
    }

    throw new NotFoundError(`No route matches ${method} ${path}.`);
  } catch (err) {
    if (err instanceof AppError) {
      return jsonResponse(
        err.statusCode,
        {
          error: {
            code: err.code,
            message: err.message,
            details: err.details,
          },
        },
        baseHeaders
      );
    }

    safeLog('error', 'api.unhandled_error', {
      path,
      method,
      errorName: err instanceof Error ? err.name : 'UnknownError',
    });

    return jsonResponse(
      500,
      {
        error: {
          code: 'INTERNAL_SERVER_ERROR',
          message: 'An unexpected error occurred.',
        },
      },
      baseHeaders
    );
  }
}
