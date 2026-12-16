import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { normalizeEmail, normalizeEmployeeId, type EmployeeRecord } from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import type { ChannelAdapter, NotificationEnvelope, ProviderSendResult } from './types.js';

export interface TeamsSecretPayload {
  clientId: string;
  clientSecret: string;
  tenantId?: string;
  teamsAppId?: string;
  botServiceUrl?: string;
}

export interface TeamsAdapterOptions {
  fetchImpl?: typeof fetch;
  secretLoader?: () => Promise<TeamsSecretPayload>;
  onResolvedEntraObjectId?: (employee: EmployeeRecord, entraObjectId: string) => Promise<void>;
}

interface GraphUser {
  id?: string;
  mail?: string;
  userPrincipalName?: string;
  employeeId?: string;
}

/**
 * Microsoft Teams proactive personal notification adapter.
 *
 * Security & consent invariants:
 * - Does NOT assume Microsoft Entra SSO login grants Teams messaging permission.
 * - Requires the Teams notification app to be installed and tenant-authorized.
 * - Resolves and verifies the recipient's Microsoft Entra object ID via Microsoft Graph
 *   using authoritative corporate email or employee ID when not yet cached on the roster.
 * - Verifies the Teams app is installed for the user before sending an activity notification.
 * - Loads credentials from AWS Secrets Manager at runtime (never hardcoded).
 * - Strictly refuses to execute live network calls in test environments.
 */
export class TeamsProactiveAdapter implements ChannelAdapter {
  readonly channel = 'teams' as const;
  private readonly secretsClient: SecretsManagerClient;
  private readonly fetchImpl: typeof fetch;
  private readonly customSecretLoader?: () => Promise<TeamsSecretPayload>;
  private readonly onResolvedEntraObjectId?: (
    employee: EmployeeRecord,
    entraObjectId: string
  ) => Promise<void>;
  private cachedSecret?: { value: TeamsSecretPayload; expiresAt: number };
  private cachedToken?: { accessToken: string; expiresAt: number };

  constructor(
    private readonly config: BackendConfig,
    options: TeamsAdapterOptions = {}
  ) {
    this.secretsClient = new SecretsManagerClient({ region: config.awsRegion });
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.customSecretLoader = options.secretLoader;
    this.onResolvedEntraObjectId = options.onResolvedEntraObjectId;
  }

  async send(envelope: NotificationEnvelope): Promise<ProviderSendResult> {
    if (this.config.appEnv === 'test' && this.fetchImpl === fetch) {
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

    if (!this.config.teamsSecretArn && !this.customSecretLoader) {
      return {
        status: 'failed',
        reason: 'Teams notification secret ARN is not configured.',
        retryable: false,
      };
    }

    let secret: TeamsSecretPayload;
    try {
      secret = await this.loadSecret();
    } catch (err) {
      const isParseError = err instanceof SyntaxError;
      return {
        status: 'failed',
        reason: isParseError
          ? 'Teams proactive notification secret is not valid JSON. Populate the Secrets Manager secret out-of-band.'
          : 'Failed to load Teams proactive notification secret from Secrets Manager.',
        retryable: !isParseError,
      };
    }

    const tenantId = secret.tenantId ?? this.config.teamsTenantId;
    const teamsAppId = secret.teamsAppId ?? this.config.teamsAppId;
    if (!secret.clientId || !secret.clientSecret || !tenantId || !teamsAppId) {
      return {
        status: 'failed',
        reason: 'Teams app credentials, teamsAppId, or tenant configuration are incomplete.',
        retryable: false,
      };
    }

    const tokenResult = await this.acquireGraphToken(tenantId, secret.clientId, secret.clientSecret);
    if (!tokenResult.accessToken) {
      return {
        status: 'failed',
        reason: tokenResult.errorReason ?? 'Failed to acquire Teams Graph token.',
        retryable: tokenResult.retryable,
      };
    }
    const accessToken = tokenResult.accessToken;

    // Resolve verified Microsoft Entra Object ID via Graph if missing on the roster record
    let entraObjectId = envelope.employee.entraObjectId?.trim();
    if (!entraObjectId) {
      const resolved = await this.resolveEntraObjectId(accessToken, envelope.employee);
      if (resolved.retryable) {
        return {
          status: 'failed',
          reason: resolved.reason ?? 'Transient error resolving corporate identity in Microsoft Graph.',
          retryable: true,
        };
      }
      if (!resolved.entraObjectId) {
        return {
          status: 'skipped_missing_entra_oid',
          reason:
            resolved.reason ??
            'Verified Microsoft Entra object ID could not be resolved for Teams personal notification.',
          retryable: false,
        };
      }
      entraObjectId = resolved.entraObjectId;
      if (this.onResolvedEntraObjectId) {
        await this.onResolvedEntraObjectId(envelope.employee, entraObjectId);
      }
    }

    // Confirm the Teams notification app is installed for the recipient before sending
    const appCheck = await this.verifyTeamsAppInstalledForUser(accessToken, entraObjectId, teamsAppId);
    if (appCheck.retryable) {
      return {
        status: 'failed',
        reason: appCheck.reason ?? 'Transient error verifying Teams app installation.',
        retryable: true,
      };
    }
    if (!appCheck.installed) {
      return {
        status: 'skipped_no_teams_consent',
        reason:
          appCheck.reason ??
          'Configured Microsoft Teams notification app is not installed for this employee.',
        retryable: false,
      };
    }

    // Send Teams activity feed notification via Microsoft Graph using verified Entra OID
    let notifyRes: Response;
    try {
      notifyRes = await this.fetchImpl(
        `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(entraObjectId)}/teamwork/sendActivityNotification`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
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
              { name: 'teamsAppId', value: teamsAppId },
            ],
          }),
        }
      );
    } catch {
      return {
        status: 'failed',
        reason: 'Teams Graph network error or timeout while sending activity notification.',
        retryable: true,
      };
    }

    if (notifyRes.status === 401) {
      this.cachedToken = undefined;
      return {
        status: 'failed',
        reason: 'Teams Graph token was rejected (401); retrying with a fresh token.',
        retryable: true,
      };
    }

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

  private async acquireGraphToken(
    tenantId: string,
    clientId: string,
    clientSecret: string
  ): Promise<{ accessToken?: string; errorReason?: string; retryable?: boolean }> {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now() + 30_000) {
      return { accessToken: this.cachedToken.accessToken };
    }

    let tokenRes: Response;
    try {
      tokenRes = await this.fetchImpl(
        `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: clientId,
            client_secret: clientSecret,
            scope: 'https://graph.microsoft.com/.default',
          }),
        }
      );
    } catch {
      return {
        errorReason: 'Network error while acquiring Teams Graph token.',
        retryable: true,
      };
    }

    if (tokenRes.status === 401) {
      this.cachedSecret = undefined;
    }

    if (!tokenRes.ok) {
      return {
        errorReason: `Failed to acquire Teams Graph token (${tokenRes.status})`,
        retryable: tokenRes.status >= 500 || tokenRes.status === 429,
      };
    }

    const tokenJson = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
    if (!tokenJson.access_token) {
      return { errorReason: 'Empty access token from Entra ID.', retryable: false };
    }

    const ttlMs = Math.max(60, (tokenJson.expires_in ?? 300) - 60) * 1000;
    this.cachedToken = {
      accessToken: tokenJson.access_token,
      expiresAt: Date.now() + ttlMs,
    };
    return { accessToken: tokenJson.access_token };
  }

  private async resolveEntraObjectId(
    accessToken: string,
    employee: EmployeeRecord
  ): Promise<{ entraObjectId?: string; reason?: string; retryable?: boolean }> {
    const email = normalizeEmail(employee.corporateEmail);
    const empId = normalizeEmployeeId(employee.employeeId);

    if (!email && !empId) {
      return {
        reason: 'Employee record has neither corporateEmail nor employeeId for Entra resolution.',
      };
    }

    if (email) {
      const res = await this.fetchImpl(
        `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(email)}?$select=id,mail,userPrincipalName,employeeId`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );

      if (res.status === 429 || res.status >= 500) {
        return { retryable: true, reason: `Graph user lookup transient error (${res.status})` };
      }

      if (res.ok) {
        const user = (await res.json()) as GraphUser;
        const matchedMail = normalizeEmail(user.mail) === email || normalizeEmail(user.userPrincipalName) === email;
        if (user.id && matchedMail) {
          return { entraObjectId: user.id };
        }
      }
    }

    if (empId) {
      const escaped = empId.replace(/'/g, "''");
      const filter = encodeURIComponent(`employeeId eq '${escaped}'`);
      const res = await this.fetchImpl(
        `https://graph.microsoft.com/v1.0/users?$filter=${filter}&$select=id,mail,userPrincipalName,employeeId`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        }
      );

      if (res.status === 429 || res.status >= 500) {
        return { retryable: true, reason: `Graph employeeId lookup transient error (${res.status})` };
      }

      if (res.ok) {
        const json = (await res.json()) as { value?: GraphUser[] };
        const users = json.value ?? [];
        // Require unambiguous single corporate match
        if (users.length === 1 && users[0]?.id && normalizeEmployeeId(users[0].employeeId) === empId) {
          return { entraObjectId: users[0].id };
        }
      }
    }

    return {
      reason: 'Could not unambiguously resolve Microsoft Entra object ID from corporate directory.',
    };
  }

  private async verifyTeamsAppInstalledForUser(
    accessToken: string,
    entraObjectId: string,
    teamsAppId: string
  ): Promise<{ installed: boolean; reason?: string; retryable?: boolean }> {
    const escaped = teamsAppId.replace(/'/g, "''");
    const filter = encodeURIComponent(`teamsApp/externalId eq '${escaped}' or teamsApp/id eq '${escaped}'`);
    const res = await this.fetchImpl(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(entraObjectId)}/teamwork/installedApps?$expand=teamsApp&$filter=${filter}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );

    if (res.status === 429 || res.status >= 500) {
      return {
        installed: false,
        retryable: true,
        reason: `Graph installedApps transient error (${res.status})`,
      };
    }

    if (!res.ok) {
      return {
        installed: false,
        reason: `Teams app installation could not be verified (${res.status}).`,
      };
    }

    const json = (await res.json()) as { value?: Array<{ id?: string }> };
    return {
      installed: Boolean(json.value && json.value.length > 0),
    };
  }

  private async loadSecret(): Promise<TeamsSecretPayload> {
    if (this.customSecretLoader) {
      return this.customSecretLoader();
    }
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
