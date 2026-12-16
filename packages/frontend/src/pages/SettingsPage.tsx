import React from 'react';
import { CheckCircle2, ShieldCheck, TriangleAlert } from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { useDocumentTitle } from '@/lib/hooks';
import { AppShell } from '@/components/layout/AppShell';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { PageHeader } from '@/components/ui/page-header';

export function SettingsPage() {
  useDocumentTitle('Settings');
  const { integrations } = useAuth();

  return (
    <AppShell>
      <div className="max-w-3xl space-y-6">
        <PageHeader
          title="Settings"
          description="Authentication, notification channel readiness and production security prerequisites."
        />

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Corporate authentication (Microsoft Entra ID via Cognito)</CardTitle>
              <Badge variant={integrations?.authMode === 'cognito' ? 'active' : 'warning'}>
                {integrations?.authMode === 'cognito' ? 'Cognito SSO' : 'Local dev mode'}
              </Badge>
            </div>
            <CardDescription>
              Event handlers require the <code>event-handlers</code> group. Employees access only{' '}
              <code>/vote/:pollId</code> and are matched by corporate email, employee ID or verified Entra
              Object ID.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex items-start gap-2.5 text-sm text-slate-700">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
            <span>
              Production fails closed if the Cognito User Pool ID, App Client ID, DynamoDB storage or live
              messaging configuration is missing.
            </span>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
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
          <CardContent className="space-y-2 text-sm text-slate-700">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
              <span>
                Approved template: <code>{integrations?.whatsappTemplateName ?? 'event_poll_invite'}</code>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <TriangleAlert className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
              <span>
                Employees without <code>whatsappOptIn = true</code> are skipped with{' '}
                <code>skipped_opt_out</code>.
              </span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>Microsoft Teams proactive app</CardTitle>
              <Badge variant={integrations?.teamsConfigured ? 'active' : 'draft'}>
                {integrations?.teamsConfigured ? 'Live configured' : 'Fake dev adapter'}
              </Badge>
            </div>
            <CardDescription>
              Personal proactive notifications via an installed and tenant-authorized Teams app.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-slate-700">
            <div className="flex items-start gap-2">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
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
