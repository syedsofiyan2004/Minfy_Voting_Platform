import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { AuthIdentity } from '@eventvote/shared';
import {
  api,
  setApiBaseUrl,
  setAuthHeaderProvider,
  type DevPersonaOption,
  type IntegrationStatus,
} from './api';
import {
  getFrontendConfig,
  loadFrontendRuntimeConfig,
  validateCognitoConfig,
  type FrontendRuntimeConfig,
} from './config';

const DEV_USER_STORAGE_KEY = 'eventvote.devPersona';
const COGNITO_TOKEN_STORAGE_KEY = 'eventvote.idToken';
const RETURN_TO_STORAGE_KEY = 'eventvote.returnTo';
const PKCE_VERIFIER_STORAGE_KEY = 'eventvote.pkceVerifier';
const OAUTH_STATE_STORAGE_KEY = 'eventvote.oauthState';
const OAUTH_NONCE_STORAGE_KEY = 'eventvote.oauthNonce';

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
  completeCognitoCallback: (code: string, state: string | null) => Promise<string>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function sanitizeReturnTo(path: string | undefined): string {
  if (!path || !path.startsWith('/') || path.startsWith('//')) {
    return '/events';
  }
  return path;
}

function randomBase64Url(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function generatePkcePair(): Promise<{ verifier: string; challenge: string }> {
  const verifier = randomBase64Url(32);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return { verifier, challenge };
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const base64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    return JSON.parse(atob(padded)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [runtimeConfig, setRuntimeConfig] = useState<FrontendRuntimeConfig>(() =>
    getFrontendConfig()
  );
  const authMode = runtimeConfig.authMode;

  const [user, setUser] = useState<AuthIdentity | null>(null);
  const [integrations, setIntegrations] = useState<IntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [devPersonas, setDevPersonas] = useState<DevPersonaOption[]>([]);
  const [devPersona, setDevPersona] = useState<string | null>(() => {
    if (authMode !== 'dev') return null;
    const stored = sessionStorage.getItem(DEV_USER_STORAGE_KEY);
    if (stored) return stored;
    // First visit to a management route in local dev: default to handler-1 up front (same rule as
    // hydrateSession) so the page's first API call is authenticated instead of racing the provider.
    if (!window.location.pathname.startsWith('/vote/')) {
      sessionStorage.setItem(DEV_USER_STORAGE_KEY, 'handler-1');
      return 'handler-1';
    }
    return null;
  });
  const [cognitoToken, setCognitoToken] = useState<string | null>(() => {
    if (authMode !== 'cognito') return null;
    return sessionStorage.getItem(COGNITO_TOKEN_STORAGE_KEY);
  });

  // Register the auth header provider during render, not in an effect. Child pages run their
  // own effects (and fire their first API calls) before this provider's effects run, so an
  // effect-based registration left the first requests after a hard reload without credentials.
  setAuthHeaderProvider((): Record<string, string> => {
    if (authMode === 'cognito') {
      return cognitoToken ? { Authorization: `Bearer ${cognitoToken}` } : {};
    }
    return devPersona ? { 'X-Dev-User': devPersona } : {};
  });

  const hydrateSession = useCallback(async () => {
    setLoading(true);
    try {
      const cfg = await loadFrontendRuntimeConfig();
      setRuntimeConfig(cfg);
      setApiBaseUrl(cfg.apiBaseUrl);

      if (cfg.authMode === 'dev') {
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
        setCognitoToken(token);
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

  const signInWithMicrosoft = useCallback(
    async (returnTo?: string) => {
      const cfg = await loadFrontendRuntimeConfig();
      const safeTarget = sanitizeReturnTo(
        returnTo ?? window.location.pathname + window.location.search
      );
      sessionStorage.setItem(RETURN_TO_STORAGE_KEY, safeTarget);

      if (cfg.authMode === 'dev') {
        const defaultKey = safeTarget.startsWith('/vote/') ? 'emp-a' : 'handler-1';
        await selectDevPersona(defaultKey);
        return;
      }

      validateCognitoConfig(cfg);

      const { verifier, challenge } = await generatePkcePair();
      const state = randomBase64Url(24);
      const nonce = randomBase64Url(24);
      sessionStorage.setItem(PKCE_VERIFIER_STORAGE_KEY, verifier);
      sessionStorage.setItem(OAUTH_STATE_STORAGE_KEY, state);
      sessionStorage.setItem(OAUTH_NONCE_STORAGE_KEY, nonce);

      const params = new URLSearchParams({
        response_type: 'code',
        client_id: cfg.cognitoClientId,
        redirect_uri: cfg.cognitoRedirectUri,
        scope: 'openid email profile',
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state,
        nonce,
      });
      if (cfg.cognitoIdentityProvider) {
        params.set('identity_provider', cfg.cognitoIdentityProvider);
      }

      window.location.assign(
        `https://${cfg.cognitoDomain}/oauth2/authorize?${params.toString()}`
      );
    },
    [selectDevPersona]
  );

  const completeCognitoCallback = useCallback(
    async (code: string, returnedState: string | null): Promise<string> => {
      const cfg = await loadFrontendRuntimeConfig();
      validateCognitoConfig(cfg);

      const expectedState = sessionStorage.getItem(OAUTH_STATE_STORAGE_KEY);
      const verifier = sessionStorage.getItem(PKCE_VERIFIER_STORAGE_KEY);
      const expectedNonce = sessionStorage.getItem(OAUTH_NONCE_STORAGE_KEY);

      // Clear one-time OAuth artifacts immediately regardless of outcome
      sessionStorage.removeItem(OAUTH_STATE_STORAGE_KEY);
      sessionStorage.removeItem(PKCE_VERIFIER_STORAGE_KEY);
      sessionStorage.removeItem(OAUTH_NONCE_STORAGE_KEY);

      if (!expectedState || !returnedState || returnedState !== expectedState) {
        throw new Error('OAuth state verification failed. Please retry Microsoft SSO sign-in.');
      }

      if (!verifier) {
        throw new Error('Missing PKCE session verifier. Please retry Microsoft SSO sign-in.');
      }

      const tokenRes = await fetch(`https://${cfg.cognitoDomain}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: cfg.cognitoClientId,
          code,
          redirect_uri: cfg.cognitoRedirectUri,
          code_verifier: verifier,
        }),
      });

      if (!tokenRes.ok) {
        throw new Error('Failed to complete Microsoft SSO sign-in.');
      }

      const tokens = (await tokenRes.json()) as { id_token?: string; access_token?: string };
      const idToken = tokens.id_token;
      if (!idToken) {
        throw new Error('Cognito did not return a valid ID token.');
      }

      if (expectedNonce) {
        const claims = decodeJwtPayload(idToken);
        if (!claims || claims.nonce !== expectedNonce) {
          throw new Error('ID token nonce verification failed.');
        }
      }

      sessionStorage.setItem(COGNITO_TOKEN_STORAGE_KEY, idToken);
      setCognitoToken(idToken);
      setAuthHeaderProvider(() => ({ Authorization: `Bearer ${idToken}` }));

      const me = await api.getMe();
      setUser(me.user);
      setIntegrations(me.integrations);

      const returnTo = sanitizeReturnTo(
        sessionStorage.getItem(RETURN_TO_STORAGE_KEY) ?? '/events'
      );
      sessionStorage.removeItem(RETURN_TO_STORAGE_KEY);
      return returnTo;
    },
    []
  );

  const signOut = useCallback(() => {
    sessionStorage.removeItem(DEV_USER_STORAGE_KEY);
    sessionStorage.removeItem(COGNITO_TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(OAUTH_STATE_STORAGE_KEY);
    sessionStorage.removeItem(OAUTH_NONCE_STORAGE_KEY);
    sessionStorage.removeItem(PKCE_VERIFIER_STORAGE_KEY);
    setDevPersona(null);
    setCognitoToken(null);
    setUser(null);
    setAuthHeaderProvider(() => ({}));

    if (runtimeConfig.authMode === 'cognito' && runtimeConfig.cognitoDomain && runtimeConfig.cognitoClientId) {
      const logoutParams = new URLSearchParams({
        client_id: runtimeConfig.cognitoClientId,
        logout_uri: window.location.origin,
      });
      window.location.assign(
        `https://${runtimeConfig.cognitoDomain}/logout?${logoutParams.toString()}`
      );
    }
  }, [runtimeConfig]);

  const value = useMemo<AuthContextValue>(
    () => ({
      authMode,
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
      authMode,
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
