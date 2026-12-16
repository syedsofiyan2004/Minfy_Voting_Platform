import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { AuthIdentity } from '@eventvote/shared';
import { api, setAuthHeaderProvider, type DevPersonaOption, type IntegrationStatus } from './api';

const AUTH_MODE = (import.meta.env.VITE_AUTH_MODE ?? 'dev') as 'dev' | 'cognito';
const COGNITO_DOMAIN = import.meta.env.VITE_COGNITO_DOMAIN ?? '';
const COGNITO_CLIENT_ID = import.meta.env.VITE_COGNITO_CLIENT_ID ?? '';
const COGNITO_REDIRECT_URI =
  import.meta.env.VITE_COGNITO_REDIRECT_URI ?? `${window.location.origin}/auth/callback`;

const DEV_USER_STORAGE_KEY = 'eventvote.devPersona';
const COGNITO_TOKEN_STORAGE_KEY = 'eventvote.idToken';
const RETURN_TO_STORAGE_KEY = 'eventvote.returnTo';
const PKCE_VERIFIER_STORAGE_KEY = 'eventvote.pkceVerifier';

interface AuthContextValue {
  authMode: 'dev' | 'cognito';
  user: AuthIdentity | null;
  integrations: IntegrationStatus | null;
  loading: boolean;
  devPersona: string | null;
  devPersonas: DevPersonaOption[];
  signInWithMicrosoft: (returnTo?: string) => Promise<void>;
  selectDevPersona: (personaKey: string) => Promise<void>;
  signOut: () => void;
  completeCognitoCallback: (code: string) => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function sanitizeReturnTo(path: string | undefined): string {
  if (!path || !path.startsWith('/') || path.startsWith('//')) {
    return '/events';
  }
  return path;
}

async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { verifier, challenge };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthIdentity | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [devPersonas, setDevPersonas] = useState<DevPersonaOption[]>([]);
  const [devPersona, setDevPersona] = useState<string | null>(() => {
    if (AUTH_MODE !== 'dev') return null;
    return sessionStorage.getItem(DEV_USER_STORAGE_KEY);
  });
  const [cognitoToken, setCognitoToken] = useState<string | null>(() => {
    if (AUTH_MODE !== 'cognito') return null;
    return sessionStorage.getItem(COGNITO_TOKEN_STORAGE_KEY);
  });

  // Register the auth header provider during render, not in an effect. Child pages run their
  // own effects (and fire their first API calls) before this provider's effects run, so an
  // effect-based registration left the first requests after a hard reload without credentials.
  setAuthHeaderProvider((): Record<string, string> => {
    if (AUTH_MODE === 'cognito') {
      return cognitoToken ? { Authorization: `Bearer ${cognitoToken}` } : {};
    }
    return devPersona ? { 'X-Dev-User': devPersona } : {};
  });

  const hydrateSession = useCallback(async () => {
    setLoading(true);
    try {
      if (AUTH_MODE === 'dev') {
        const { personas } = await api.getDevPersonas().catch(() => ({ personas: [] }));
        setDevPersonas(personas);

        const activeKey = sessionStorage.getItem(DEV_USER_STORAGE_KEY);
        if (!activeKey) {
          // On management routes, auto-select handler-1 in local dev; on /vote/*, let user sign in explicitly
          if (!window.location.pathname.startsWith('/vote/')) {
            sessionStorage.setItem(DEV_USER_STORAGE_KEY, 'handler-1');
            setDevPersona('handler-1');
            setAuthHeaderProvider(() => ({ 'X-Dev-User': 'handler-1' }));
            const me = await api.getMe();
            setUser(me.user);
            setIntegrations(me.integrations);
            return;
          }
          setUser(null);
          return;
        }
        setAuthHeaderProvider(() => ({ 'X-Dev-User': activeKey }));
        const me = await api.getMe();
        setUser(me.user);
        setIntegrations(me.integrations);
      } else {
        const token = sessionStorage.getItem(COGNITO_TOKEN_STORAGE_KEY);
        if (!token) {
          setUser(null);
          return;
        }
        setAuthHeaderProvider(() => ({ Authorization: `Bearer ${token}` }));
        const me = await api.getMe();
        setUser(me.user);
        setIntegrations(me.integrations);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void hydrateSession();
  }, [hydrateSession]);

  const selectDevPersona = useCallback(async (personaKey: string) => {
    sessionStorage.setItem(DEV_USER_STORAGE_KEY, personaKey);
    setDevPersona(personaKey);
    setAuthHeaderProvider(() => ({ 'X-Dev-User': personaKey }));
    setLoading(true);
    try {
      const me = await api.getMe();
      setUser(me.user);
      setIntegrations(me.integrations);
    } finally {
      setLoading(false);
    }
  }, []);

  const signInWithMicrosoft = useCallback(async (returnTo?: string) => {
    const safeTarget = sanitizeReturnTo(returnTo ?? window.location.pathname + window.location.search);
    sessionStorage.setItem(RETURN_TO_STORAGE_KEY, safeTarget);

    if (AUTH_MODE === 'dev') {
      const defaultKey = safeTarget.startsWith('/vote/') ? 'emp-a' : 'handler-1';
      await selectDevPersona(defaultKey);
      return;
    }

    const { verifier, challenge } = await generatePkcePair();
    sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, verifier);

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: COGNITO_CLIENT_ID,
      redirect_uri: COGNITO_REDIRECT_URI,
      scope: 'openid email profile',
      code_challenge_method: 'S256',
      code_challenge: challenge,
      identity_provider: 'MicrosoftEntraID',
    });

    window.location.assign(`https://${COGNITO_DOMAIN}/oauth2/authorize?${params.toString()}`);
  }, [selectDevPersona]);

  const completeCognitoCallback = useCallback(async (code: string): Promise<string> => {
    const verifier = sessionStorage.getItem(PKCE_VERIFIER_STORAGE_KEY) ?? '';
    const tokenRes = await fetch(`https://${COGNITO_DOMAIN}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: COGNITO_CLIENT_ID,
        code,
        redirect_uri: COGNITO_REDIRECT_URI,
        code_verifier: verifier,
      }),
    });

    if (!tokenRes.ok) {
      throw new Error('Failed to complete Microsoft SSO sign-in.');
    }

    const tokens = (await tokenRes.json()) as { id_token?: string; access_token?: string };
    const token = tokens.id_token ?? tokens.access_token;
    if (!token) {
      throw new Error('Cognito did not return a valid session token.');
    }

    sessionStorage.setItem(COGNITO_TOKEN_STORAGE_KEY, token);
    sessionStorage.removeItem(PKCE_VERIFIER_STORAGE_KEY);
    setCognitoToken(token);
    setAuthHeaderProvider(() => ({ Authorization: `Bearer ${token}` }));

    const me = await api.getMe();
    setUser(me.user);
    setIntegrations(me.integrations);

    const returnTo = sanitizeReturnTo(sessionStorage.getItem(RETURN_TO_STORAGE_KEY) ?? '/events');
    sessionStorage.removeItem(RETURN_TO_STORAGE_KEY);
    return returnTo;
  }, []);

  const signOut = useCallback(() => {
    sessionStorage.removeItem(DEV_USER_STORAGE_KEY);
    sessionStorage.removeItem(COGNITO_TOKEN_STORAGE_KEY);
    setDevPersona(null);
    setCognitoToken(null);
    setUser(null);
    setAuthHeaderProvider(() => ({}));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      authMode: AUTH_MODE,
      user,
      integrations,
      loading,
      devPersona,
      devPersonas,
      signInWithMicrosoft,
      selectDevPersona,
      signOut,
      completeCognitoCallback,
    }),
    [
      user,
      integrations,
      loading,
      devPersona,
      devPersonas,
      signInWithMicrosoft,
      selectDevPersona,
      signOut,
      completeCognitoCallback,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
