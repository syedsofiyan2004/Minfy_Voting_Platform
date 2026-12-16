#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { EventVotingStack } from '../lib/event-voting-stack.js';

const app = new cdk.App();

const rawStage = (process.env.STAGE ?? app.node.tryGetContext('stage') ?? 'production').toLowerCase();
const stage: 'staging' | 'production' = rawStage === 'staging' ? 'staging' : 'production';
const stackName =
  process.env.STACK_NAME ??
  (stage === 'staging' ? 'EventVotingPlatformStagingStack' : 'EventVotingPlatformStack');

function optionalEnv(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || (trimmed.startsWith('<') && trimmed.endsWith('>'))) {
    return undefined;
  }
  return trimmed;
}

new EventVotingStack(app, stackName, {
  stage,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'ap-south-1',
  },
  entraTenantId: optionalEnv(process.env.ENTRA_TENANT_ID),
  entraClientId: optionalEnv(process.env.ENTRA_CLIENT_ID),
  entraOidcSecretArn: optionalEnv(process.env.ENTRA_OIDC_SECRET_ARN),
  cognitoDomainPrefix: optionalEnv(process.env.COGNITO_DOMAIN_PREFIX),
  whatsappTemplateName: optionalEnv(process.env.WHATSAPP_TEMPLATE_NAME) ?? 'event_poll_invite',
  whatsappTemplateLanguage: optionalEnv(process.env.WHATSAPP_TEMPLATE_LANGUAGE) ?? 'en',
  teamsAppInstalled: process.env.TEAMS_APP_INSTALLED === 'true',
  teamsAppId: optionalEnv(process.env.TEAMS_APP_ID),
  publicAppUrl: optionalEnv(process.env.PUBLIC_APP_URL),
});
