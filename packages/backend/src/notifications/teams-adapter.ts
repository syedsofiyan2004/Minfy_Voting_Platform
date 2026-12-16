import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { BackendConfig } from '../config.js';
import type { ChannelAdapter, NotificationEnvelope, ProviderSendResult } from './types.js';

interface TeamsSecretPayload {
  clientId: string;
  clientSecret: string;
  tenantId?: string;
  teamsAppId: string;
  botServiceUrl?: string;
}

/**
 * Microsoft Teams proactive personal notification adapter.
 *
 * Security & consent invariants:
 * - Does NOT assume Microsoft Entra SSO login grants Teams messaging permission.
 * - Requires the Teams notification app to be installed and tenant-authorized.
 * - Requires a verified Microsoft Entra object ID (`entraObjectId`) for the recipient.
 * - Loads credentials from AWS Secrets Manager at runtime (never hardcoded).
 * - Strictly refuses to send live messages in test environments.
 */
export class TeamsProactiveAdapter implements ChannelAdapter {
  readonly channel = 'teams' as const;
  private readonly secretsClient: SecretsManagerClient;
  private cachedSecret?: { value: TeamsSecretPayload; expiresAt: number };

  constructor(private readonly config: BackendConfig) {
    this.secretsClient = new SecretsManagerClient({ region: config.awsRegion });
  }

  async send(envelope: NotificationEnvelope): Promise<ProviderSendResult> {
    if (this.config.appEnv === 'test') {
      throw new Error('TeamsProactiveAdapter must never execute live sends during tests.');
    }

    if (!this.config.teamsAppInstalled || !envelope.employee.teamsAuthorized) {
      return {
        status: 'skipped_no_teams_consent',
        reason:
          'Teams proactive notifications require tenant app installation and authorization. SSO login alone does not grant Teams messaging permission.',
        retryable: false,
      };
    }

    if (!envelope.employee.entraObjectId) {
      return {
        status: 'skipped_missing_entra_oid',
        reason: 'Verified Microsoft Entra object ID is required for Teams personal notifications.',
        retryable: false,
      };
    }

    if (!this.config.teamsSecretArn) {
      return {
        status: 'failed',
        reason: 'Teams notification secret ARN is not configured.',
        retryable: false,
      };
    }

    const secret = await this.loadSecret();
    const tenantId = secret.tenantId ?? this.config.teamsTenantId;
    if (!secret.clientId || !secret.clientSecret || !tenantId || !secret.teamsAppId) {
      return {
        status: 'failed',
        reason: 'Teams app credentials or tenant configuration are incomplete.',
        retryable: false,
      };
    }

    // Acquire Microsoft Graph app-only token (requires TeamsActivity.Send / installed app permission)
    const tokenRes = await fetch(
      `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: secret.clientId,
          client_secret: secret.clientSecret,
          scope: 'https://graph.microsoft.com/.default',
        }),
      }
    );

    if (!tokenRes.ok) {
      return {
        status: 'failed',
        reason: `Failed to acquire Teams Graph token (${tokenRes.status})`,
        retryable: tokenRes.status >= 500 || tokenRes.status === 429,
      };
    }

    const tokenJson = (await tokenRes.json()) as { access_token?: string };
    if (!tokenJson.access_token) {
      return { status: 'failed', reason: 'Empty access token from Entra ID.', retryable: false };
    }

    // Send Teams activity feed notification via Microsoft Graph using verified Entra OID
    const notifyRes = await fetch(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(envelope.employee.entraObjectId)}/teamwork/sendActivityNotification`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenJson.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          topic: {
            source: 'text',
            value: envelope.eventTitle,
            webUrl: envelope.voteUrl,
          },
          activityType: envelope.kind === 'reminder' ? 'pollReminder' : 'pollPublished',
          previewText: {
            content:
              envelope.kind === 'reminder'
                ? `Reminder: Vote in "${envelope.pollTitle}" before ${envelope.pollDeadline}`
                : `New poll "${envelope.pollTitle}" is open for voting.`,
          },
          templateParameters: [
            { name: 'pollTitle', value: envelope.pollTitle },
            { name: 'voteUrl', value: envelope.voteUrl },
          ],
        }),
      }
    );

    if (notifyRes.status === 429 || notifyRes.status >= 500) {
      return {
        status: 'failed',
        reason: `Teams Graph transient error (${notifyRes.status})`,
        retryable: true,
      };
    }

    if (!notifyRes.ok) {
      return {
        status: 'failed',
        reason: `Teams Graph rejected notification (${notifyRes.status})`,
        retryable: false,
      };
    }

    return {
      status: 'sent',
      providerMessageId: notifyRes.headers.get('request-id') ?? undefined,
    };
  }

  private async loadSecret(): Promise<TeamsSecretPayload> {
    if (this.cachedSecret && this.cachedSecret.expiresAt > Date.now()) {
      return this.cachedSecret.value;
    }
    const res = await this.secretsClient.send(
      new GetSecretValueCommand({ SecretId: this.config.teamsSecretArn })
    );
    const parsed = JSON.parse(res.SecretString ?? '{}') as TeamsSecretPayload;
    this.cachedSecret = { value: parsed, expiresAt: Date.now() + 5 * 60_000 };
    return parsed;
  }
}
