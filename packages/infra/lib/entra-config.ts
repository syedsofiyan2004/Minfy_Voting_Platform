import * as cdk from 'aws-cdk-lib';

const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Complete Secrets Manager ARN, including the 6-character suffix Secrets Manager appends to the name.
const SECRET_COMPLETE_ARN_PATTERN =
  /^arn:(aws|aws-cn|aws-us-gov):secretsmanager:([a-z]{2}(?:-[a-z]+)+-\d):(\d{12}):secret:([A-Za-z0-9/_+=.@-]+)-([A-Za-z0-9]{6})$/;

export interface EntraFederationInput {
  tenantId?: string;
  clientId?: string;
  secretArn?: string;
  stackAccount: string;
  stackRegion: string;
}

export interface EntraFederationConfig {
  tenantId: string;
  clientId: string;
  secretArn: string;
}

/**
 * Validates Microsoft Entra ID OIDC federation inputs at synth time.
 *
 * Returns `undefined` when federation is not configured at all. Throws when federation is
 * partially configured or any value is malformed, so Cognito is never wired to a missing,
 * placeholder, cross-account or cross-region client secret.
 */
export function resolveEntraFederationConfig(
  input: EntraFederationInput
): EntraFederationConfig | undefined {
  const tenantId = input.tenantId?.trim() || undefined;
  const clientId = input.clientId?.trim() || undefined;
  const secretArn = input.secretArn?.trim() || undefined;

  if (!tenantId && !clientId && !secretArn) {
    return undefined;
  }

  const missing = [
    !tenantId && 'entraTenantId (ENTRA_TENANT_ID)',
    !clientId && 'entraClientId (ENTRA_CLIENT_ID)',
    !secretArn && 'entraOidcSecretArn (ENTRA_OIDC_SECRET_ARN)',
  ].filter(Boolean);
  if (missing.length > 0 || !tenantId || !clientId || !secretArn) {
    throw new Error(
      `Microsoft Entra ID OIDC federation requires entraTenantId, entraClientId and entraOidcSecretArn together. Missing: ${missing.join(', ')}. Pre-provision the Entra client secret in AWS Secrets Manager before enabling federation.`
    );
  }

  if (!GUID_PATTERN.test(tenantId)) {
    throw new Error(
      'entraTenantId must be the Microsoft Entra directory (tenant) ID GUID; Cognito validates the ID token issuer against https://login.microsoftonline.com/<tenant-guid>/v2.0.'
    );
  }
  if (!GUID_PATTERN.test(clientId)) {
    throw new Error('entraClientId must be the Microsoft Entra App Registration application (client) ID GUID.');
  }

  if (!cdk.Token.isUnresolved(secretArn)) {
    const match = SECRET_COMPLETE_ARN_PATTERN.exec(secretArn);
    if (!match) {
      throw new Error(
        'entraOidcSecretArn must be a complete AWS Secrets Manager secret ARN (arn:aws:secretsmanager:<region>:<account>:secret:<name>-<6-char suffix>), not a secret name, partial ARN or placeholder.'
      );
    }
    const [, , secretRegion, secretAccount] = match;
    if (!cdk.Token.isUnresolved(input.stackRegion) && secretRegion !== input.stackRegion) {
      throw new Error(
        `entraOidcSecretArn is in region ${secretRegion} but the stack deploys to ${input.stackRegion}. Create the Entra client secret in the stack region.`
      );
    }
    if (!cdk.Token.isUnresolved(input.stackAccount) && secretAccount !== input.stackAccount) {
      throw new Error(
        `entraOidcSecretArn belongs to account ${secretAccount} but the stack deploys to account ${input.stackAccount}. Cross-account Entra client secrets are not supported.`
      );
    }
  }

  return { tenantId, clientId, secretArn };
}
