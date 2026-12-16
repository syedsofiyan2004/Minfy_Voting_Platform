import type { AuthIdentity } from '@eventvote/shared';

/**
 * Isolated local development personas.
 * NEVER active in production (blocked by config fail-closed check and authenticator guard).
 */
export const DEV_PERSONAS: Record<string, AuthIdentity> = {
  'handler-1': {
    subject: 'dev-handler-1',
    entraObjectId: '00000000-0000-4000-8000-000000000101',
    corporateEmail: 'handler.one@example.com',
    employeeId: 'HND-001',
    displayName: 'Jordan Davis (Handler)',
    role: 'handler',
    groups: ['event-handlers'],
  },
  'handler-2': {
    subject: 'dev-handler-2',
    entraObjectId: '00000000-0000-4000-8000-000000000102',
    corporateEmail: 'handler.two@example.com',
    employeeId: 'HND-002',
    displayName: 'Taylor Morgan (Handler 2)',
    role: 'handler',
    groups: ['event-handlers'],
  },
  'emp-a': {
    subject: 'dev-emp-a',
    entraObjectId: '00000000-0000-4000-8000-000000000201',
    corporateEmail: 'employee.a@example.com',
    employeeId: 'EMP-001',
    displayName: 'Example Employee A',
    role: 'employee',
    groups: [],
  },
  'emp-b': {
    subject: 'dev-emp-b',
    entraObjectId: '00000000-0000-4000-8000-000000000202',
    corporateEmail: 'employee.b@example.com',
    employeeId: 'EMP-002',
    displayName: 'Example Employee B',
    role: 'employee',
    groups: [],
  },
  'emp-c': {
    subject: 'dev-emp-c',
    entraObjectId: '00000000-0000-4000-8000-000000000203',
    corporateEmail: 'employee.c@example.com',
    employeeId: 'EMP-003',
    displayName: 'Example Employee C',
    role: 'employee',
    groups: [],
  },
  unlisted: {
    subject: 'dev-emp-unlisted',
    entraObjectId: '00000000-0000-4000-8000-000000000999',
    corporateEmail: 'unlisted.employee@example.com',
    employeeId: 'EMP-999',
    displayName: 'Unlisted Employee',
    role: 'employee',
    groups: [],
  },
};

export function parseDevIdentity(rawHeader: string | undefined): AuthIdentity | undefined {
  if (!rawHeader) return undefined;
  const trimmed = rawHeader.trim();
  if (!trimmed) return undefined;

  if (DEV_PERSONAS[trimmed]) {
    return DEV_PERSONAS[trimmed];
  }

  if (trimmed.startsWith('Bearer dev:')) {
    const key = trimmed.slice('Bearer dev:'.length).trim();
    if (DEV_PERSONAS[key]) return DEV_PERSONAS[key];
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<AuthIdentity>;
      if (parsed.subject && parsed.displayName && parsed.role) {
        return {
          subject: String(parsed.subject),
          displayName: String(parsed.displayName),
          role: parsed.role === 'admin' || parsed.role === 'handler' ? parsed.role : 'employee',
          corporateEmail: parsed.corporateEmail ? String(parsed.corporateEmail).toLowerCase() : undefined,
          employeeId: parsed.employeeId ? String(parsed.employeeId).toUpperCase() : undefined,
          entraObjectId: parsed.entraObjectId ? String(parsed.entraObjectId) : undefined,
          groups: Array.isArray(parsed.groups) ? parsed.groups.map(String) : [],
        };
      }
    } catch {
      return undefined;
    }
  }

  return undefined;
}
