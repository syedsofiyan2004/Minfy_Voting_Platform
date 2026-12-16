import crypto from 'node:crypto';
import type { NotificationChannel } from '@eventvote/shared';
import type { ChannelAdapter, NotificationEnvelope, ProviderSendResult } from './types.js';

export interface FakeOutboxEntry {
  envelope: NotificationEnvelope;
  result: ProviderSendResult;
  recordedAt: string;
}

/**
 * Isolated development and test messaging adapter.
 * NEVER sends real messages; enforces the exact same WhatsApp opt-in and Teams
 * authorization / Entra OID preconditions as production adapters.
 */
export class FakeMessagingAdapter implements ChannelAdapter {
  readonly outbox: FakeOutboxEntry[] = [];

  constructor(
    readonly channel: NotificationChannel,
    private readonly options: { teamsAppInstalled?: boolean; failOnceForJobIds?: Set<string> } = {}
  ) {}

  async send(envelope: NotificationEnvelope): Promise<ProviderSendResult> {
    let result: ProviderSendResult;

    if (this.options.failOnceForJobIds?.has(envelope.jobId)) {
      this.options.failOnceForJobIds.delete(envelope.jobId);
      result = {
        status: 'failed',
        reason: 'Simulated transient provider error',
        retryable: true,
      };
      this.outbox.push({ envelope, result, recordedAt: new Date().toISOString() });
      return result;
    }

    if (this.channel === 'whatsapp') {
      if (!envelope.employee.whatsappOptIn) {
        result = {
          status: 'skipped_opt_out',
          reason: 'Recipient has not opted in to WhatsApp template notifications.',
          retryable: false,
        };
      } else {
        result = {
          status: 'delivered',
          providerMessageId: `fake-wa-${crypto.randomUUID().slice(0, 8)}`,
        };
      }
    } else {
      const appInstalled = this.options.teamsAppInstalled ?? true;
      if (!appInstalled || !envelope.employee.teamsAuthorized) {
        result = {
          status: 'skipped_no_teams_consent',
          reason:
            'Teams proactive notifications require tenant app installation and authorization (SSO does not grant Teams messaging permission).',
          retryable: false,
        };
      } else if (!envelope.employee.entraObjectId) {
        result = {
          status: 'skipped_missing_entra_oid',
          reason: 'Verified Microsoft Entra object ID is required for Teams personal notifications.',
          retryable: false,
        };
      } else {
        result = {
          status: 'delivered',
          providerMessageId: `fake-teams-${crypto.randomUUID().slice(0, 8)}`,
        };
      }
    }

    this.outbox.push({ envelope, result, recordedAt: new Date().toISOString() });
    return result;
  }
}
