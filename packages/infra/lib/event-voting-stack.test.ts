import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { EventVotingStack } from './event-voting-stack.js';

describe('EventVotingStack CDK synthesis', () => {
  it('synthesizes secure AWS architecture with bundled Lambdas, Cognito domain + Entra OIDC, DynamoDB PITR, private S3/CloudFront + /api/* routing, WhatsApp webhook routes, SQS+DLQ, EventBridge Scheduler, and CloudWatch alarms', () => {
    const app = new cdk.App();
    const stack = new EventVotingStack(app, 'TestEventVotingStack', {
      env: { account: '123456789012', region: 'ap-south-1' },
      entraTenantId: '11111111-1111-1111-1111-111111111111',
      entraClientId: '22222222-2222-2222-2222-222222222222',
      cognitoDomainPrefix: 'eventvote-test-auth',
      teamsAppId: '33333333-3333-3333-3333-333333333333',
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

    // CloudFront with Origin Access Control, SPA fallback, and /api/* behavior
    template.resourceCountIs('AWS::CloudFront::Distribution', 1);
    template.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
    template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/api/*',
            ViewerProtocolPolicy: 'redirect-to-https',
          }),
        ]),
      }),
    });

    // Cognito + Hosted UI Domain + Entra OIDC provider + event-handlers group
    template.resourceCountIs('AWS::Cognito::UserPool', 1);
    template.hasResourceProperties('AWS::Cognito::UserPoolDomain', {
      Domain: 'eventvote-test-auth',
    });
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderName: 'MicrosoftEntraID',
      ProviderType: 'OIDC',
    });
    template.hasResourceProperties('AWS::Cognito::UserPoolGroup', {
      GroupName: 'event-handlers',
    });

    // API Gateway HTTP API + JWT Authorizer + public WhatsApp webhook routes
    template.resourceCountIs('AWS::ApiGatewayV2::Api', 1);
    template.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'POST /api/webhooks/whatsapp',
      AuthorizationType: 'NONE',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      RouteKey: 'GET /api/webhooks/whatsapp',
      AuthorizationType: 'NONE',
    });

    // SQS Notification Queue + DLQ
    template.resourceCountIs('AWS::SQS::Queue', 2);

    // EventBridge Scheduler Group
    template.resourceCountIs('AWS::Scheduler::ScheduleGroup', 1);

    // Secrets Manager secrets (Entra, WhatsApp, Teams)
    template.resourceCountIs('AWS::SecretsManager::Secret', 3);

    // CloudWatch alarms
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2);

    // Production Lambdas must run with APP_ENV=production, AUTH_MODE=cognito, TEAMS_APP_ID
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          APP_ENV: 'production',
          AUTH_MODE: 'cognito',
          MESSAGING_MODE: 'live',
          STORAGE_BACKEND: 'dynamodb',
          TEAMS_APP_ID: '33333333-3333-3333-3333-333333333333',
        }),
      },
    });

    // Frontend runtime config, Cognito domain, Entra redirect URI, CloudFront ID & Secrets Manager outputs
    template.hasOutput('Stage', {});
    template.hasOutput('CloudFrontDistributionId', {});
    template.hasOutput('CognitoDomain', {});
    template.hasOutput('EntraOidcRedirectUri', {
      Value: 'https://eventvote-test-auth.auth.ap-south-1.amazoncognito.com/oauth2/idpresponse',
    });
    template.hasOutput('CognitoCallbackUrl', {});
    template.hasOutput('FrontendRuntimeConfig', {});
    template.hasOutput('WhatsAppWebhookUrl', {});
    template.hasOutput('EntraOidcSecretArn', {});
    template.hasOutput('WhatsAppSecretArn', {});
    template.hasOutput('TeamsSecretArn', {});

    // iam:PassRole must be restricted to EventBridge Scheduler service principal
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'iam:PassRole',
            Effect: 'Allow',
            Condition: {
              StringEquals: {
                'iam:PassedToService': 'scheduler.amazonaws.com',
              },
            },
          }),
        ]),
      },
    });
  });

  it('imports pre-provisioned Entra OIDC secret ARN without creating a placeholder secret and rejects partial Entra config', () => {
    const app = new cdk.App();
    const stack = new EventVotingStack(app, 'TestPreProvisionedEntraStack', {
      stage: 'staging',
      env: { account: '123456789012', region: 'ap-south-1' },
      entraTenantId: '11111111-1111-1111-1111-111111111111',
      entraClientId: '22222222-2222-2222-2222-222222222222',
      entraOidcSecretArn:
        'arn:aws:secretsmanager:ap-south-1:123456789012:secret:eventvote/staging/entra-oidc-AbCdEf',
      cognitoDomainPrefix: 'eventvote-staging-auth',
    });

    const template = Template.fromStack(stack);
    // Only WhatsApp + Teams secrets are created by the stack when Entra secret is imported
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);

    expect(
      () =>
        new EventVotingStack(app, 'TestHalfEntraStack', {
          env: { account: '123456789012', region: 'ap-south-1' },
          entraTenantId: '11111111-1111-1111-1111-111111111111',
        })
    ).toThrow(/Both entraTenantId and entraClientId/);
  });
});
