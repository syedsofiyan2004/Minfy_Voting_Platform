export interface FrontendRuntimeConfig {
  authMode: 'dev' | 'cognito';
  cognitoDomain: string;
  cognitoClientId: string;
  cognitoRedirectUri: string;
  cognitoIdentityProvider: string;
  apiBaseUrl: string;
}

function getBuildTimeConfig(): FrontendRuntimeConfig {
  const defaultOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const rawAuthMode = import.meta.env.VITE_AUTH_MODE;
  const authMode: 'dev' | 'cognito' =
    rawAuthMode === 'cognito' || (import.meta.env.PROD && rawAuthMode !== 'dev')
      ? 'cognito'
      : 'dev';

  return {
    authMode,
    cognitoDomain: (import.meta.env.VITE_COGNITO_DOMAIN ?? '').trim(),
    cognitoClientId: (import.meta.env.VITE_COGNITO_CLIENT_ID ?? '').trim(),
    cognitoRedirectUri: (
      import.meta.env.VITE_COGNITO_REDIRECT_URI ?? `${defaultOrigin}/auth/callback`
    ).trim(),
    cognitoIdentityProvider: (
      import.meta.env.VITE_COGNITO_IDENTITY_PROVIDER ?? 'MicrosoftEntraID'
    ).trim(),
    apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, ''),
  };
}

let cachedConfig: FrontendRuntimeConfig = getBuildTimeConfig();
let loadedRuntimeConfig = false;

export function getFrontendConfig(): FrontendRuntimeConfig {
  return cachedConfig;
}

/**
 * Loads optional production runtime configuration from `/config.json` served from the
 * private S3/CloudFront origin (populated from CDK outputs), falling back to VITE_* env vars.
 * Production builds fail closed if authMode is not 'cognito' or Cognito identifiers are missing.
 */
export async function loadFrontendRuntimeConfig(): Promise<FrontendRuntimeConfig> {
  if (loadedRuntimeConfig) {
    return cachedConfig;
  }
  loadedRuntimeConfig = true;

  const base = getBuildTimeConfig();
  try {
    const res = await fetch('/config.json', { cache: 'no-store' });
    const contentType = res.headers.get('content-type') ?? '';
    if (res.ok && contentType.includes('application/json')) {
      const runtime = (await res.json()) as Partial<FrontendRuntimeConfig>;
      cachedConfig = {
        authMode: runtime.authMode === 'cognito' || runtime.authMode === 'dev' ? runtime.authMode : base.authMode,
        cognitoDomain: (runtime.cognitoDomain ?? base.cognitoDomain).trim(),
        cognitoClientId: (runtime.cognitoClientId ?? base.cognitoClientId).trim(),
        cognitoRedirectUri: (runtime.cognitoRedirectUri ?? base.cognitoRedirectUri).trim(),
        cognitoIdentityProvider: (
          runtime.cognitoIdentityProvider !== undefined
            ? runtime.cognitoIdentityProvider
            : base.cognitoIdentityProvider
        ).trim(),
        apiBaseUrl: (runtime.apiBaseUrl ?? base.apiBaseUrl).trim().replace(/\/+$/, ''),
      };
    }
  } catch {
    // Local dev or test environments without /config.json use build-time config
  }

  return cachedConfig;
}

export function validateCognitoConfig(cfg: FrontendRuntimeConfig): void {
  if (cfg.authMode !== 'cognito') return;
  if (!cfg.cognitoDomain || !cfg.cognitoClientId) {
    throw new Error(
      'Production Microsoft SSO is not configured: missing cognitoDomain or cognitoClientId in /config.json or VITE_COGNITO_*.'
    );
  }
}
