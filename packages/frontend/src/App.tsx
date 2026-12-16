import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/lib/auth';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ToastProvider } from '@/components/ui/toast';

const EventsPage = lazy(() =>
  import('@/pages/EventsPage').then((m) => ({ default: m.EventsPage }))
);
const EventDetailPage = lazy(() =>
  import('@/pages/EventDetailPage').then((m) => ({ default: m.EventDetailPage }))
);
const PollBuilderPage = lazy(() =>
  import('@/pages/PollBuilderPage').then((m) => ({ default: m.PollBuilderPage }))
);
const PollResultsPage = lazy(() =>
  import('@/pages/PollResultsPage').then((m) => ({ default: m.PollResultsPage }))
);
const SettingsPage = lazy(() =>
  import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage }))
);
const VotePage = lazy(() =>
  import('@/pages/VotePage').then((m) => ({ default: m.VotePage }))
);
const AuthCallbackPage = lazy(() =>
  import('@/pages/AuthCallbackPage').then((m) => ({ default: m.AuthCallbackPage }))
);

function RouteLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-dvh items-center justify-center bg-canvas p-6 text-sm text-slate-600"
    >
      Loading…
    </div>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ToastProvider>
          <BrowserRouter>
            <Suspense fallback={<RouteLoadingFallback />}>
              <Routes>
                <Route path="/" element={<Navigate to="/events" replace />} />
                <Route path="/events" element={<EventsPage />} />
                <Route path="/events/:eventId" element={<EventDetailPage />} />
                <Route path="/events/:eventId/polls/new" element={<PollBuilderPage />} />
                <Route path="/events/:eventId/polls/:pollId/edit" element={<PollBuilderPage />} />
                <Route path="/events/:eventId/polls/:pollId/results" element={<PollResultsPage />} />
                <Route path="/settings" element={<SettingsPage />} />

                {/* Standalone employee voting route (no management portal navigation) */}
                <Route path="/vote/:pollId" element={<VotePage />} />
                <Route path="/auth/callback" element={<AuthCallbackPage />} />

                <Route path="*" element={<Navigate to="/events" replace />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </ToastProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
