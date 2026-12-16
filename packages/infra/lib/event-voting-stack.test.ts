import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, it } from 'vitest';
import { EventVotingStack } from './event-voting-stack.js';

describe('EventVotingStack CDK synthesis', () => {
  it('synthesizes secure AWS architecture with DynamoDB PITR, S3 private origin, Cognito, SQS+DLQ, EventBridge Scheduler, and CloudWatch alarms', () => {
    const app = new cdk.App();
    const stack = new EventVotingStack(app, 'TestEventVotingStack', {
      env: { account: '123456789012', region: 'ap-south-1' },
      entraTenantId: '11111111-1111-1111-1111-111111111111',
      entraClientId: '22222222-2222-2222-2222-222222222222',
    });

    const template = Template.fromStack(stack);

    // DynamoDB with PAY_PER_REQUEST & PITR
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      BillingMode: 'PAY_PER_REQUEST',
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
    });

    // Private S3 bucket with all public access blocked
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
    });

    // CloudFront with Origin Access Control & SPA fallback
    template.resourceCountIs('AWS::CloudFront::Distribution', 1);
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);

    // Cognito + Entra OIDC provider + event-handlers group
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'MicrosoftEntraID',
      ProviderType: 'OIDC',
    });
    template.hasResourceProperties('AWS::Cognito::UserPoolGroup', {
      GroupName: 'event-handlers',
    });

    // API Gateway HTTP API + JWT Authorizer
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);

    // SQS Notification Queue + DLQ
    template.resourceCountIs('AWS::SQS::Queue', 2);

    // EventBridge Scheduler Group
    template.resourceCountIs('AWS::Scheduler::ScheduleGroup', 1);

    // Secrets Manager secrets (Entra, WhatsApp, Teams)
    template.resourceCountIs('AWS::SecretsManager::Secret', 3);

    // CloudWatch alarms
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2);

    // Production Lambdas must run with APP_ENV=production and AUTH_MODE=cognito
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          APP_ENV: 'production',
          AUTH_MODE: 'cognito',
          MESSAGING_MODE: 'live',
          STORAGE_BACKEND: 'dynamodb',
        }),
      },
    });
  });
});
