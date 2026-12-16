import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import {
  Bell,
  Calendar,
  Check,
  ChevronDown,
  LogOut,
  Menu,
  Settings,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { cn, getInitials } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface AppShellProps {
  children: React.ReactNode;
}

function BrandMark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <span
      className={cn(
        'flex items-center justify-center rounded-lg bg-brand text-white shadow-xs',
        size === 'lg' ? 'h-11 w-11 rounded-xl' : 'h-7 w-7'
      )}
      aria-hidden="true"
    >
      <Check className={cn('stroke-[3]', size === 'lg' ? 'h-6 w-6' : 'h-4 w-4')} />
    </span>
  );
}

function GateCard({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm sm:p-8">
        {children}
      </div>
    </main>
  );
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const {
    user,
    authMode,
    loading,
    devPersona,
    devPersonas,
    selectDevPersona,
    signInWithMicrosoft,
    signOut,
  } = useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Close the drawer whenever the route changes.
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const isEventsActive = location.pathname === '/' || location.pathname.startsWith('/events');
  const isSettingsActive = location.pathname.startsWith('/settings');

  if (loading && !user) {
    return (
      <GateCard>
        <div role="status" aria-live="polite" className="space-y-4">
          <span className="sr-only">Verifying your session…</span>
          <Skeleton className="mx-auto h-11 w-11 rounded-xl" />
          <Skeleton className="mx-auto h-5 w-40" />
          <Skeleton className="mx-auto h-4 w-56" />
        </div>
      </GateCard>
    );
  }

  // Unauthenticated gate for handler portal
  if (!user) {
    return (
      <GateCard>
        <div className="mx-auto w-fit">
          <BrandMark size="lg" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-semibold tracking-tight text-slate-900">EventVote Portal</h1>
          <p className="text-sm text-slate-600">
            Sign in with your corporate Microsoft account to manage events and polls.
          </p>
        </div>
        <Button size="lg" className="w-full" onClick={() => void signInWithMicrosoft(location.pathname)}>
          Sign in with Corporate Microsoft SSO
        </Button>
        {authMode === 'dev' && devPersonas.length > 0 && (
          <div className="space-y-2 border-t border-slate-100 pt-4 text-left">
            <p className="text-xs font-medium text-amber-800">Local development personas</p>
            <div className="grid grid-cols-1 gap-1.5">
              {devPersonas
                .filter((p) => p.role === 'handler')
                .map((p) => (
                  <Button
                    key={p.key}
                    variant="outline"
                    size="sm"
                    className="justify-between"
                    onClick={() => void selectDevPersona(p.key)}
                  >
                    <span>{p.displayName}</span>
                    <span className="text-xs text-slate-600">{p.corporateEmail}</span>
                  </Button>
                ))}
            </div>
          </div>
        )}
      </GateCard>
    );
  }

  // Employees must never access the event management portal
  if (user.role === 'employee') {
    return (
      <GateCard>
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-rose-50 text-rose-600">
          <ShieldAlert className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="text-lg font-semibold text-slate-900">Event Management Access Restricted</h1>
        <p className="text-sm text-slate-600">
          Signed in as <span className="font-medium text-slate-900">{user.displayName}</span>. This portal
          is restricted to authorized event handlers. To vote, open the poll link shared with you via
          WhatsApp or Microsoft Teams.
        </p>
        <div className="flex flex-col gap-2 pt-2">
          {authMode === 'dev' && (
            <Button variant="outline" onClick={() => void selectDevPersona('handler-1')}>
              Switch to Dev Handler (Local Dev)
            </Button>
          )}
          <Button variant="ghost" onClick={signOut}>
            Sign out
          </Button>
        </div>
      </GateCard>
    );
  }

  const navItems = [
    { label: 'Events', to: '/events', icon: Calendar, active: isEventsActive },
    { label: 'Settings', to: '/settings', icon: Settings, active: isSettingsActive },
  ];

  const renderNav = (variant: 'sidebar' | 'drawer') => (
    <nav aria-label="Primary" className="space-y-1">
      {navItems.map((item) => {
        const Icon = item.icon;
        return (
          <Link
            key={item.to}
            to={item.to}
            aria-current={item.active ? 'page' : undefined}
            className={cn(
              'flex items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50',
              variant === 'drawer' ? 'min-h-11' : 'min-h-10',
              item.active
                ? 'bg-brand-soft text-brand-strong'
                : 'text-slate-700 hover:bg-slate-200/50 hover:text-slate-900'
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-dvh flex-col bg-white">
      <a
        href="#main-content"
        className="sr-only z-[70] rounded-md bg-white px-3 py-2 text-sm font-medium text-brand-strong shadow-lg focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-slate-200 bg-white px-3 sm:px-6">
        <div className="flex items-center gap-1.5 sm:gap-3">
          <DialogPrimitive.Root open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <DialogPrimitive.Trigger asChild>
              <button
                type="button"
                className="rounded-lg p-2.5 text-slate-700 hover:bg-slate-100 md:hidden"
                aria-label="Open navigation menu"
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </button>
            </DialogPrimitive.Trigger>
            <DialogPrimitive.Portal>
              <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-slate-900/30 md:hidden" />
              <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 w-64 max-w-[85vw] space-y-4 border-r border-slate-200 bg-sidebar p-4 shadow-xl focus:outline-none md:hidden">
                <div className="flex items-center justify-between">
                  <DialogPrimitive.Title className="text-sm font-semibold text-slate-900">
                    Navigation
                  </DialogPrimitive.Title>
                  <DialogPrimitive.Close
                    aria-label="Close navigation menu"
                    className="rounded-md p-2 text-slate-600 hover:bg-slate-200/60"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </DialogPrimitive.Close>
                </div>
                <DialogPrimitive.Description className="sr-only">
                  Switch between Events and Settings.
                </DialogPrimitive.Description>
                {renderNav('drawer')}
              </DialogPrimitive.Content>
            </DialogPrimitive.Portal>
          </DialogPrimitive.Root>

          <Link to="/events" className="flex items-center gap-2.5 rounded-md" aria-label="EventVote home">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-tight text-slate-900">EventVote</span>
          </Link>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5">
          {authMode === 'dev' && (
            <span className="hidden items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 sm:inline-flex">
              Local Dev Auth
            </span>
          )}
          <Link
            to="/settings"
            className="rounded-lg p-2.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Notification and integration settings"
          >
            <Bell className="h-[18px] w-[18px]" aria-hidden="true" />
          </Link>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-full py-1 pl-1 pr-2 transition-colors hover:bg-slate-100"
                aria-label={`Account menu for ${user.displayName}`}
              >
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200 bg-slate-100 text-xs font-semibold text-slate-700"
                >
                  {getInitials(user.displayName)}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="font-normal">
                <div className="text-sm font-medium text-slate-900">{user.displayName}</div>
                <div className="text-xs text-slate-600">{user.corporateEmail ?? user.subject}</div>
              </DropdownMenuLabel>
              {authMode === 'dev' && devPersonas.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Switch Local Dev Identity</DropdownMenuLabel>
                  {devPersonas.map((p) => (
                    <DropdownMenuItem
                      key={p.key}
                      onSelect={() => void selectDevPersona(p.key)}
                      className={cn(devPersona === p.key && 'bg-brand-soft font-medium text-brand-strong')}
                    >
                      <Users className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{p.displayName}</span>
                    </DropdownMenuItem>
                  ))}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={signOut} className="text-rose-700 focus:text-rose-800">
                <LogOut className="h-4 w-4" aria-hidden="true" />
                <span>Sign out</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-56 shrink-0 border-r border-slate-200/80 bg-sidebar p-3.5 md:block">
          {renderNav('sidebar')}
        </aside>

        <main
          id="main-content"
          tabIndex={-1}
          className="min-w-0 flex-1 bg-white px-4 py-6 focus:outline-none sm:px-8 sm:py-8"
        >
          <div className="mx-auto max-w-5xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
