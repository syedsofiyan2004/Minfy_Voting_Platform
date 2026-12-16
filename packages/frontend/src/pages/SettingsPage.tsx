import React from 'react';
import { CheckCircle2, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { AppShell } from '@/components/layout/AppShell';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

export function SettingsPage() {
  const { integrations } = useAuth();

  return (
    <AppShell>
      <div className="max-w-3xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Settings</h1>
          <p className="mt-1 text-sm text-slate-500">
            Authentication, notification channel readiness, and production security prerequisites.
          </p>
        </div>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Corporate Authentication (Microsoft Entra ID via Cognito)</CardTitle>
              <Badge variant={integrations?.authMode === 'cognito' ? 'active' : 'warning'}>
                {integrations?.authMode === 'cognito' ? 'Cognito SSO' : 'Local Dev Mode'}
              </Badge>
            </div>
            <CardDescription>
              Event handlers require the <code>event-handlers</code> group. Employees access only{' '}
              <code>/vote/:pollId</code> and are matched by corporate email, employee ID, or verified
              Entra Object ID.
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-slate-600 flex items-start gap-2.5">
            <ShieldCheck className="h-4 w-4 text-[#1D6CF2] mt-0.5 shrink-0" />
            <span>
              Production fails closed if Cognito User Pool ID, App Client ID, DynamoDB storage, or live
              messaging configuration is missing.
            </span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>WhatsApp Cloud API</CardTitle>
              <Badge variant={integrations?.whatsappConfigured ? 'active' : 'draft'}>
                {integrations?.whatsappConfigured ? 'Live configured' : 'Fake dev adapter'}
              </Badge>
            </div>
            <CardDescription>
              Official Meta WhatsApp Cloud API using approved message templates and explicit recipient
              opt-in.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-slate-600">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>
                Approved template: <code>{integrations?.whatsappTemplateName ?? 'event_poll_invite'}</code>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <TriangleAlert className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                Employees without <code>whatsappOptIn = true</code> are skipped with{' '}
                <code>skipped_opt_out</code>.
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>Microsoft Teams Proactive App</CardTitle>
              <Badge variant={integrations?.teamsConfigured ? 'active' : 'draft'}>
                {integrations?.teamsConfigured ? 'Live configured' : 'Fake dev adapter'}
              </Badge>
            </div>
            <CardDescription>
              Personal proactive notifications via installed &amp; tenant-authorized Teams app.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-slate-600">
            <div className="flex items-center gap-2">
              <TriangleAlert className="h-4 w-4 text-amber-600 shrink-0" />
              <span>
                Corporate SSO login does <strong>not</strong> grant Teams proactive messaging permission.
                Tenant admin authorization and a verified Microsoft Entra Object ID are required per
                recipient.
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
