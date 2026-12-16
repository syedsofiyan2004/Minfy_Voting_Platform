import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from '@/lib/auth';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ToastProvider } from '@/components/ui/toast';
import { EventsPage } from '@/pages/EventsPage';
import { EventDetailPage } from '@/pages/EventDetailPage';
import { PollBuilderPage } from '@/pages/PollBuilderPage';
import { PollResultsPage } from '@/pages/PollResultsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { VotePage } from '@/pages/VotePage';
import { AuthCallbackPage } from '@/pages/AuthCallbackPage';

export function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <ToastProvider>
          <BrowserRouter>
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
          </BrowserRouter>
        </ToastProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
