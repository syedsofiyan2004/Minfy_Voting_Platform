#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { EventVotingStack } from '../lib/event-voting-stack.js';

const app = new cdk.App();

const rawStage = (process.env.STAGE ?? app.node.tryGetContext('stage') ?? 'production').toLowerCase();
const stage: 'staging' | 'production' = rawStage === 'staging' ? 'staging' : 'production';
const stackName =
  process.env.STACK_NAME ??
  (stage === 'staging' ? 'EventVotingPlatformStagingStack' : 'EventVotingPlatformStack');

new EventVotingStack(app, stackName, {
  stage,
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? 'ap-south-1',
  },
  entraTenantId: process.env.ENTRA_TENANT_ID,
  entraClientId: process.env.ENTRA_CLIENT_ID,
  cognitoDomainPrefix: process.env.COGNITO_DOMAIN_PREFIX,
  whatsappTemplateName: process.env.WHATSAPP_TEMPLATE_NAME ?? 'event_poll_invite',
  teamsAppInstalled: process.env.TEAMS_APP_INSTALLED === 'true',
  teamsAppId: process.env.TEAMS_APP_ID,
  publicAppUrl: process.env.PUBLIC_APP_URL,
});
