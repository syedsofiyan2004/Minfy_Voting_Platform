import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { AuthIdentity, UserRole } from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import { UnauthorizedError } from '../api/errors.js';

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getCognitoJwks(region: string, userPoolId: string): ReturnType<typeof createRemoteJWKSet> {
  const issuer = `https://cognito-idp.${region}.amazonaws.com/${userPoolId}`;
  let jwks = jwksCache.get(issuer);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`));
    jwksCache.set(issuer, jwks);
  }
  return jwks;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function extractCorporateEmail(payload: JWTPayload): string | undefined {
  const candidates = [
    readNonEmptyString(payload.email),
    readNonEmptyString(payload['preferred_username']),
    readNonEmptyString(payload.upn),
  ];
  for (const candidate of candidates) {
    if (candidate && candidate.includes('@')) {
      return candidate.toLowerCase();
    }
  }
  return undefined;
}

export function mapCognitoClaimsToIdentity(
  payload: JWTPayload,
  config: BackendConfig
): AuthIdentity {
  const sub = readNonEmptyString(payload.sub) ?? '';
  if (!sub) {
    throw new UnauthorizedError('Token is missing subject claim.');
  }

  const rawGroups = payload['cognito:groups'];
  const groups = Array.isArray(rawGroups) ? rawGroups.map(String) : [];

  let role: UserRole = 'employee';
  if (groups.includes(config.cognitoAdminGroup)) {
    role = 'admin';
  } else if (groups.includes(config.cognitoHandlerGroup)) {
    role = 'handler';
  }

  const corporateEmail = extractCorporateEmail(payload);

  const employeeIdClaim =
    readNonEmptyString(payload['custom:employee_id']) ?? readNonEmptyString(payload.employeeid);

  const entraOidClaim =
    readNonEmptyString(payload['custom:entra_oid']) ?? readNonEmptyString(payload.oid);

  const displayName =
    readNonEmptyString(payload.name) ?? corporateEmail ?? sub;

  return {
    subject: sub,
    entraObjectId: entraOidClaim ? entraOidClaim.toLowerCase() : undefined,
    corporateEmail,
    employeeId: employeeIdClaim ? employeeIdClaim.toUpperCase() : undefined,
    displayName,
    role,
    groups,
  };
}

export async function verifyCognitoToken(
  token: string,
  config: BackendConfig
): Promise<AuthIdentity> {
  if (!config.cognitoUserPoolId || !config.cognitoClientId) {
    throw new UnauthorizedError('Cognito authentication is not configured.');
  }

  const issuer = `https://cognito-idp.${config.cognitoRegion}.amazonaws.com/${config.cognitoUserPoolId}`;
  const jwks = getCognitoJwks(config.cognitoRegion, config.cognitoUserPoolId);

  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
    });

    const tokenUse = payload.token_use;
    if (tokenUse !== 'id') {
      throw new UnauthorizedError('Cognito ID token is required for corporate identity verification.');
    }
    if (payload.aud !== config.cognitoClientId) {
      throw new UnauthorizedError('Invalid token audience.');
    }

    return mapCognitoClaimsToIdentity(payload, config);
  } catch (err) {
    if (err instanceof UnauthorizedError) throw err;
    throw new UnauthorizedError('Invalid or expired corporate SSO token.');
  }
}
