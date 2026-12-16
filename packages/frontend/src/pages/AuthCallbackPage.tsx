import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/lib/auth';
import { useDocumentTitle } from '@/lib/hooks';
import { Button } from '@/components/ui/button';

export function AuthCallbackPage() {
  useDocumentTitle('Signing in');
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { completeCognitoCallback } = useAuth();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const code = searchParams.get('code');
    const state = searchParams.get('state');
    const authError = searchParams.get('error_description') ?? searchParams.get('error');
    if (authError) {
      setError(authError);
      return;
    }
    if (!code) {
      navigate('/events', { replace: true });
      return;
    }

    completeCognitoCallback(code, state)
      .then((returnTo) => navigate(returnTo, { replace: true }))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : 'Unable to complete sign-in.');
      });
  }, [completeCognitoCallback, navigate, searchParams]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 bg-white p-6 text-center">
        {error ? (
          <div role="alert" className="space-y-3">
            <h1 className="text-base font-semibold text-rose-700">Sign-in failed</h1>
            <p className="text-sm text-slate-700">{error}</p>
            <Button variant="outline" onClick={() => navigate('/events', { replace: true })}>
              Back to sign in
            </Button>
          </div>
        ) : (
          <p role="status" className="text-sm text-slate-700">
            Completing corporate Microsoft SSO sign-in…
          </p>
        )}
      </div>
    </main>
  );
}
