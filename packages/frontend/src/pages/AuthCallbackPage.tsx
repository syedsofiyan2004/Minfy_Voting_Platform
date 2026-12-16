import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/lib/auth';

export function AuthCallbackPage() {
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
    <div className="min-h-screen bg-[#F6F8FB] flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 text-center space-y-2">
        {error ? (
          <>
            <h1 className="text-base font-semibold text-rose-700">Sign-in failed</h1>
            <p className="text-sm text-slate-600">{error}</p>
          </>
        ) : (
          <p className="text-sm text-slate-600">Completing corporate Microsoft SSO sign-in...</p>
        )}
      </div>
    </div>
  );
}
