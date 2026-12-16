import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bell, Calendar, Check, ChevronDown, LogOut, Menu, Settings, ShieldAlert, Users, X } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { cn, getInitials } from '@/lib/utils';
import { Button } from '@/components/ui/button';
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

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const { user, authMode, devPersona, devPersonas, selectDevPersona, signInWithMicrosoft, signOut } =
    useAuth();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isEventsActive = location.pathname === '/' || location.pathname.startsWith('/events');
  const isSettingsActive = location.pathname.startsWith('/settings');

  // Unauthenticated gate for handler portal
  if (!user) {
    return (
      <div className="min-h-screen bg-[#F6F8FB] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm text-center space-y-5">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[#1D6CF2] text-white">
            <Check className="h-6 w-6 stroke-[2.75]" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">EventVote Portal</h1>
            <p className="text-sm text-slate-500">
              Sign in with your corporate Microsoft account to manage events and polls.
            </p>
          </div>
          <Button size="lg" className="w-full" onClick={() => void signInWithMicrosoft(location.pathname)}>
            Sign in with Corporate Microsoft SSO
          </Button>
          {authMode === 'dev' && devPersonas.length > 0 && (
            <div className="pt-4 border-t border-slate-100 text-left space-y-2">
              <p className="text-xs font-medium text-amber-700">Local development personas</p>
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
                      <span className="text-xs text-slate-400">{p.corporateEmail}</span>
                    </Button>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Employees must never access the event management portal
  if (user.role === 'employee') {
    return (
      <div className="min-h-screen bg-[#F6F8FB] flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm text-center space-y-4">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-rose-50 text-rose-600">
            <ShieldAlert className="h-6 w-6" />
          </div>
          <h1 className="text-lg font-semibold text-slate-900">Event Management Access Restricted</h1>
          <p className="text-sm text-slate-600">
            Signed in as <span className="font-medium text-slate-900">{user.displayName}</span>. This
            portal is restricted to authorized event handlers. To vote, open the poll link shared with
            you via WhatsApp or Microsoft Teams.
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
        </div>
      </div>
    );
  }

  const navItems = [
    { label: 'Events', to: '/events', icon: Calendar, active: isEventsActive },
    { label: 'Settings', to: '/settings', icon: Settings, active: isSettingsActive },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-white">
      {/* Top Bar (Image 1 visual system) */}
      <header className="sticky top-0 z-30 h-14 border-b border-slate-200/90 bg-white px-4 sm:px-6 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="md:hidden rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle navigation"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
          <Link to="/events" className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#1D6CF2] text-white shadow-xs">
              <Check className="h-4 w-4 stroke-[3]" />
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-slate-900">EventVote</span>
          </Link>
        </div>

        <div className="flex items-center gap-2.5">
          {authMode === 'dev' && (
            <span className="hidden sm:inline-flex items-center rounded-full bg-amber-50 border border-amber-200/80 px-2.5 py-0.5 text-[11px] font-medium text-amber-800">
              Local Dev Auth
            </span>
          )}
          <Link
            to="/settings"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Notification settings"
            title="Notification & integration settings"
          >
            <Bell className="h-[18px] w-[18px]" />
          </Link>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex items-center gap-1.5 rounded-full py-1 pl-1 pr-2 hover:bg-slate-100 transition-colors cursor-pointer"
                aria-label="Account menu"
              >
                <span className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 border border-slate-200 text-xs font-semibold text-slate-700">
                  {getInitials(user.displayName)}
                </span>
                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuLabel className="font-normal">
                <div className="text-sm font-medium text-slate-900">{user.displayName}</div>
                <div className="text-xs text-slate-500">{user.corporateEmail ?? user.subject}</div>
              </DropdownMenuLabel>
              {authMode === 'dev' && devPersonas.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Switch Local Dev Identity</DropdownMenuLabel>
                  {devPersonas.map((p) => (
                    <DropdownMenuItem
                      key={p.key}
                      onSelect={() => void selectDevPersona(p.key)}
                      className={cn(devPersona === p.key && 'bg-blue-50 text-[#1D6CF2] font-medium')}
                    >
                      <Users className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{p.displayName}</span>
                    </DropdownMenuItem>
                  ))}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={signOut} className="text-rose-600 focus:text-rose-700">
                <LogOut className="h-4 w-4" />
                <span>Sign out</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        {/* Left Sidebar: strictly event-first (Events & Settings only, matching Image 1) */}
        <aside
          className={cn(
            'w-56 shrink-0 border-r border-slate-200/80 bg-[#F4F7FB] p-3.5 space-y-1',
            'hidden md:block'
          )}
        >
          <nav aria-label="Primary navigation" className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={cn(
                    'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                    item.active
                      ? 'bg-[#E8F1FD] text-[#1D6CF2]'
                      : 'text-slate-600 hover:bg-slate-200/50 hover:text-slate-900'
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 top-14 z-40 md:hidden bg-slate-900/30" onClick={() => setMobileMenuOpen(false)}>
            <aside
              className="w-60 h-full bg-[#F4F7FB] border-r border-slate-200 p-4 space-y-1"
              onClick={(e) => e.stopPropagation()}
            >
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setMobileMenuOpen(false)}
                    className={cn(
                      'flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium',
                      item.active ? 'bg-[#E8F1FD] text-[#1D6CF2]' : 'text-slate-700 hover:bg-slate-200/50'
                    )}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </aside>
          </div>
        )}

        {/* Main Workspace */}
        <main className="flex-1 min-w-0 bg-white px-5 py-7 sm:px-9 sm:py-8">
          <div className="mx-auto max-w-5xl">{children}</div>
        </main>
      </div>
    </div>
  );
}
