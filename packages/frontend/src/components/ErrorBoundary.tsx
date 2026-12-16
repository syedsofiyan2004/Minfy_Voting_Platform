import React from 'react';
import { Button } from '@/components/ui/button';

interface State {
  failed: boolean;
}

/** Prevents a rendering bug from leaving employees or handlers on a blank screen. */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidCatch(error: Error): void {
    // Deliberately log the message only: component stacks/props could contain business data.
    console.error('UI render error:', error.message);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="flex min-h-dvh items-center justify-center bg-canvas p-4">
        <div className="w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">Something went wrong</h1>
          <p className="text-sm text-slate-600">
            The page could not be displayed. Your data is safe. Reload to try again.
          </p>
          <Button onClick={() => window.location.reload()}>Reload page</Button>
        </div>
      </main>
    );
  }
}
