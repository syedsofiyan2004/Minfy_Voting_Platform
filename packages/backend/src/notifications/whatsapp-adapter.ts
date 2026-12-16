import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { BackendConfig } from '../config.js';
import type { ChannelAdapter, NotificationEnvelope, ProviderSendResult } from './types.js';

interface WhatsAppSecretPayload {
  accessToken: string;
  phoneNumberId?: string;
}

/**
 * Official Meta WhatsApp Cloud API adapter.
 * - Enforces recipient WhatsApp opt-in before sending.
 * - Uses approved WhatsApp message templates only (never unapproved freeform outreach).
 * - Loads credentials from AWS Secrets Manager at runtime (never hardcoded).
 * - Strictly refuses to send live messages in test environments.
 */
export class WhatsAppCloudAdapter implements ChannelAdapter {
  readonly channel = 'whatsapp' as const;
  private readonly secretsClient: SecretsManagerClient;
  private cachedSecret?: { value: WhatsAppSecretPayload; expiresAt: number };

  constructor(private readonly config: BackendConfig) {
    this.secretsClient = new SecretsManagerClient({ region: config.awsRegion });
  }

  async send(envelope: NotificationEnvelope): Promise<ProviderSendResult> {
    if (this.config.appEnv === 'test') {
      throw new Error('WhatsAppCloudAdapter must never execute live sends during tests.');
    }

    if (!envelope.employee.whatsappOptIn) {
      return {
        status: 'skipped_opt_out',
        reason: 'Recipient has not opted in to WhatsApp notifications.',
        retryable: false,
      };
    }

    if (!this.config.whatsappSecretArn) {
      return {
        status: 'failed',
        reason: 'WhatsApp Cloud API secret ARN is not configured.',
        retryable: false,
      };
    }

    let secret: WhatsAppSecretPayload;
    try {
      secret = await this.loadSecret();
    } catch (err) {
      const isParseError = err instanceof SyntaxError;
      return {
        status: 'failed',
        reason: isParseError
          ? 'WhatsApp Cloud API secret is not valid JSON. Populate the Secrets Manager secret out-of-band.'
          : 'Failed to load WhatsApp Cloud API secret from Secrets Manager.',
        retryable: !isParseError,
      };
    }

    const phoneNumberId = secret.phoneNumberId ?? this.config.whatsappPhoneNumberId;
    if (!phoneNumberId || !secret.accessToken) {
      return {
        status: 'failed',
        reason: 'WhatsApp Cloud API credentials are incomplete.',
        retryable: false,
      };
    }

    const endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`;
    const body = {
      messaging_product: 'whatsapp',
      to: envelope.employee.mobileNumber.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: this.config.whatsappTemplateName,
        language: { code: this.config.whatsappTemplateLanguage },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: envelope.eventTitle },
              { type: 'text', text: envelope.pollTitle },
              { type: 'text', text: envelope.voteUrl },
              { type: 'text', text: envelope.pollDeadline },
            ],
          },
        ],
      },
    };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${secret.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return {
        status: 'failed',
        reason: 'WhatsApp Cloud API network error or timeout.',
        retryable: true,
      };
    }

    if (response.status === 401 || response.status === 403) {
      // Drop cached secret so rotated tokens in Secrets Manager are picked up on next attempt
      this.cachedSecret = undefined;
      return {
        status: 'failed',
        reason: `WhatsApp Cloud API authentication failed (${response.status})`,
        retryable: false,
      };
    }

    if (response.status === 429 || response.status >= 500) {
      return {
        status: 'failed',
        reason: `WhatsApp Cloud API transient error (${response.status})`,
        retryable: true,
      };
    }

    if (!response.ok) {
      return {
        status: 'failed',
        reason: `WhatsApp Cloud API rejected request (${response.status})`,
        retryable: false,
      };
    }

    const json = (await response.json()) as { messages?: Array<{ id?: string }> };
    return {
      status: 'sent',
      providerMessageId: json.messages?.[0]?.id,
    };
  }

  private async loadSecret(): Promise<WhatsAppSecretPayload> {
    if (this.cachedSecret && this.cachedSecret.expiresAt > Date.now()) {
      return this.cachedSecret.value;
    }
    const res = await this.secretsClient.send(
      new GetSecretValueCommand({ SecretId: this.config.whatsappSecretArn })
    );
    const parsed = JSON.parse(res.SecretString ?? '{}') as WhatsAppSecretPayload;
    this.cachedSecret = { value: parsed, expiresAt: Date.now() + 5 * 60_000 };
    return parsed;
  }
}
