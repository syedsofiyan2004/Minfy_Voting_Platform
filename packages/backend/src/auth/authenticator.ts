import type { AuthIdentity } from '@eventvote/shared';
import type { BackendConfig } from '../config.js';
import { ForbiddenError, UnauthorizedError } from '../api/errors.js';
import { verifyCognitoToken } from './cognito.js';
import { parseDevIdentity } from './dev-auth.js';

function getHeader(
  headers: Record<string, string | undefined>,
  name: string
): string | undefined {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value;
  }
  return undefined;
}

export async function authenticateRequest(
  headers: Record<string, string | undefined>,
  config: BackendConfig
): Promise<AuthIdentity> {
  const authHeader = getHeader(headers, 'authorization');

  // Production ALWAYS fails closed to Cognito JWT verification.
  if (config.appEnv === 'production' || config.authMode === 'cognito') {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Corporate SSO Bearer token is required.');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedError('Corporate SSO Bearer token is required.');
    }
    return verifyCognitoToken(token, config);
  }

  // Isolated local dev / test mode ONLY
  const devHeader = getHeader(headers, 'x-dev-user');
  const devIdentity = parseDevIdentity(devHeader) ?? parseDevIdentity(authHeader);
  if (!devIdentity) {
    throw new UnauthorizedError(
      'Sign in required. In local development mode, select a dev identity or pass X-Dev-User.'
    );
  }

  return devIdentity;
}

export function requireHandlerRole(identity: AuthIdentity): void {
  if (identity.role !== 'handler' && identity.role !== 'admin') {
    throw new ForbiddenError(
      'Only authorized event handlers can access the event management portal.',
      'HANDLER_ROLE_REQUIRED'
    );
  }
}
