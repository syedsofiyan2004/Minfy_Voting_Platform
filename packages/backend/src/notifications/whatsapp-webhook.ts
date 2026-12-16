import crypto from 'node:crypto';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { BackendConfig } from '../config.js';

export interface WhatsAppWebhookSecrets {
  appSecret?: string;
  webhookVerifyToken?: string;
}

export interface WhatsAppStatusEvent {
  providerMessageId: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  reason?: string;
  timestamp?: string;
}

export function verifyMetaWebhookSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  appSecret: string
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith('sha256=')) return false;

  const providedHex = trimmed.slice('sha256='.length);
  if (!/^[a-fA-F0-9]{64}$/.test(providedHex)) return false;

  const expectedHex = crypto
    .createHmac('sha256', appSecret)
    .update(rawBody, 'utf8')
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export function verifyMetaChallengeToken(
  providedToken: string | undefined,
  expectedToken: string | undefined
): boolean {
  if (!providedToken || !expectedToken) return false;
  const a = Buffer.from(providedToken, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

interface RawMetaWebhookPayload {
  object?: string;
  entry?: Array<{
    changes?: Array<{
      field?: string;
      value?: {
        statuses?: Array<{
          id?: string;
          status?: string;
          timestamp?: string;
          errors?: Array<{ code?: number; title?: string; message?: string }>;
        }>;
      };
    }>;
  }>;
}

export function extractWhatsAppStatusEvents(payload: unknown): WhatsAppStatusEvent[] {
  const data = payload as RawMetaWebhookPayload | null;
  if (!data || !Array.isArray(data.entry)) return [];

  const events: WhatsAppStatusEvent[] = [];
  for (const entry of data.entry) {
    for (const change of entry.changes ?? []) {
      const statuses = change.value?.statuses ?? [];
      for (const st of statuses) {
        if (!st.id) continue;
        if (
          st.status !== 'sent' &&
          st.status !== 'delivered' &&
          st.status !== 'read' &&
          st.status !== 'failed'
        ) {
          continue;
        }

        let reason: string | undefined;
        if (st.errors && st.errors.length > 0) {
          const first = st.errors[0]!;
          const parts = [
            first.code !== undefined ? `code=${first.code}` : undefined,
            first.title,
            first.message,
          ].filter(Boolean);
          reason = parts.join(': ') || undefined;
        }

        let timestamp: string | undefined;
        if (st.timestamp && /^\d+$/.test(st.timestamp)) {
          timestamp = new Date(Number(st.timestamp) * 1000).toISOString();
        }

        events.push({
          providerMessageId: st.id,
          status: st.status,
          reason,
          timestamp,
        });
      }
    }
  }
  return events
    .map((ev, idx) => ({ ev, idx, ts: ev.timestamp ? Date.parse(ev.timestamp) : Number.NaN }))
    .sort((a, b) => {
      if (Number.isFinite(a.ts) && Number.isFinite(b.ts) && a.ts !== b.ts) {
        return a.ts - b.ts;
      }
      return a.idx - b.idx;
    })
    .map((item) => item.ev);
}

/**
 * Parses the WhatsApp Secrets Manager value. An unpopulated secret (the random placeholder CDK
 * generates) or malformed JSON yields no webhook secrets, so the webhook fails closed with 403/503
 * instead of an unhandled 500.
 */
export function parseWhatsAppWebhookSecretString(secretString: string | undefined): WhatsAppWebhookSecrets {
  let parsed: unknown;
  try {
    parsed = JSON.parse(secretString ?? '{}');
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const { appSecret, webhookVerifyToken } = parsed as Record<string, unknown>;
  return {
    appSecret: typeof appSecret === 'string' && appSecret ? appSecret : undefined,
    webhookVerifyToken: typeof webhookVerifyToken === 'string' && webhookVerifyToken ? webhookVerifyToken : undefined,
  };
}

export class WhatsAppWebhookSecretProvider {
  private readonly secretsClient: SecretsManagerClient;
  private cached?: { value: WhatsAppWebhookSecrets; expiresAt: number };

  constructor(private readonly config: BackendConfig) {
    this.secretsClient = new SecretsManagerClient({ region: config.awsRegion });
  }

  async getSecrets(): Promise<WhatsAppWebhookSecrets> {
    if (this.config.whatsappAppSecret || this.config.whatsappWebhookVerifyToken) {
      return {
        appSecret: this.config.whatsappAppSecret,
        webhookVerifyToken: this.config.whatsappWebhookVerifyToken,
      };
    }

    if (!this.config.whatsappSecretArn) {
      return {};
    }

    if (this.cached && this.cached.expiresAt > Date.now()) {
      return this.cached.value;
    }

    const res = await this.secretsClient.send(
      new GetSecretValueCommand({ SecretId: this.config.whatsappSecretArn })
    );
    const value = parseWhatsAppWebhookSecretString(res.SecretString);
    this.cached = { value, expiresAt: Date.now() + 5 * 60_000 };
    return value;
  }
}
