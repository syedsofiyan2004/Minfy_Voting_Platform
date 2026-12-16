import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { describe, expect, it } from 'vitest';
import { EventVotingStack, type EventVotingStackProps } from './event-voting-stack.js';
import { SPA_ROUTING_FUNCTION_CODE } from './spa-routing.js';

const ENTRA_SECRET_ARN =
  'arn:aws:secretsmanager:ap-south-1:123456789012:secret:eventvote/staging/entra-oidc-AbCdEf';
const TEST_ENV = { account: '123456789012', region: 'ap-south-1' };

describe('EventVotingStack CDK synthesis', () => {
  it('synthesizes secure AWS architecture with bundled Lambdas, Cognito domain + Entra OIDC, DynamoDB PITR, private S3/CloudFront + /api/* routing, WhatsApp webhook routes, SQS+DLQ, EventBridge Scheduler, and CloudWatch alarms', () => {
    const app = new cdk.App();
    const stack = new EventVotingStack(app, 'TestEventVotingStack', {
      env: { account: '123456789012', region: 'ap-south-1' },
      entraTenantId: '11111111-1111-1111-1111-111111111111',
      entraClientId: '22222222-2222-2222-2222-222222222222',
      entraOidcSecretArn: ENTRA_SECRET_ARN,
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

    // Frontend bucket keeps previous releases recoverable: versioned, noncurrent versions expire after 90 days
    template.hasResourceProperties('AWS::S3::Bucket', {
      VersioningConfiguration: { Status: 'Enabled' },
      LifecycleConfiguration: {
        Rules: Match.arrayWith([
          Match.objectLike({
            Id: 'ExpireNoncurrentFrontendVersions',
            Status: 'Enabled',
            NoncurrentVersionExpiration: { NoncurrentDays: 90, NewerNoncurrentVersions: 5 },
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
          }),
          Match.objectLike({ Id: 'RemoveExpiredDeleteMarkers', ExpiredObjectDeleteMarker: true }),
        ]),
      },
    });
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'DenyCloudFrontReadOfReleaseSnapshots',
            Effect: 'Deny',
            Action: 's3:GetObject',
            Principal: { Service: 'cloudfront.amazonaws.com' },
          }),
        ]),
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

    // SPA routing via a viewer-request function on the default behavior only; no distribution-wide
    // custom error responses, so /api/* 403/404 responses reach clients unchanged
    const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0] as {
      Properties: { DistributionConfig: Record<string, unknown> & { CacheBehaviors: Array<Record<string, unknown>>; DefaultCacheBehavior: Record<string, unknown> } };
    };
    expect(distribution.Properties.DistributionConfig.CustomErrorResponses).toBeUndefined();
    expect(distribution.Properties.DistributionConfig.DefaultCacheBehavior.FunctionAssociations).toEqual([
      expect.objectContaining({ EventType: 'viewer-request' }),
    ]);
    const apiBehavior = distribution.Properties.DistributionConfig.CacheBehaviors.find((b) => b.PathPattern === '/api/*');
    expect(apiBehavior?.FunctionAssociations).toBeUndefined();
    template.hasResourceProperties('AWS::CloudFront::Function', {
      FunctionConfig: Match.objectLike({ Runtime: 'cloudfront-js-2.0' }),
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

    // Only WhatsApp + Teams secrets are created; the Entra secret is imported by ARN, never generated
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
    template.hasResourceProperties('AWS::Cognito::UserPoolIdentityProvider', {
      ProviderDetails: Match.objectLike({
        client_id: '22222222-2222-2222-2222-222222222222',
        client_secret: Match.stringLikeRegexp(
          `^\\{\\{resolve:secretsmanager:${ENTRA_SECRET_ARN}:SecretString:::\\}\\}$`
        ),
        oidc_issuer: 'https://login.microsoftonline.com/11111111-1111-1111-1111-111111111111/v2.0',
      }),
    });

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
    template.hasOutput('EntraOidcSecretArn', { Value: ENTRA_SECRET_ARN });
    template.hasOutput('EntraFederation', { Value: 'enabled' });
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

  it('synthesizes without Entra federation using Cognito-only sign-in and no placeholder Entra secret', () => {
    const app = new cdk.App();
    const stack = new EventVotingStack(app, 'TestNoEntraStack', {
      stage: 'staging',
      env: TEST_ENV,
      cognitoDomainPrefix: 'eventvote-staging-auth',
      whatsappTemplateLanguage: 'en_US',
    });

    const template = Template.fromStack(stack);
    template.resourceCountIs('AWS::Cognito::UserPoolIdentityProvider', 0);
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
    template.hasOutput('EntraFederation', { Value: 'disabled' });
    expect(Object.keys(template.findOutputs('EntraOidcSecretArn'))).toHaveLength(0);
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({ WHATSAPP_TEMPLATE_LANGUAGE: 'en_US', TEAMS_TENANT_ID: '' }),
      },
    });
  });

  describe('SPA routing CloudFront Function', () => {
    const handler = new Function(`${SPA_ROUTING_FUNCTION_CODE}; return handler;`)() as (event: {
      request: { uri: string };
    }) => { uri: string };
    const route = (uri: string) => handler({ request: { uri } }).uri;

    it.each(['/events', '/events/evt_0485bd87-071', '/vote/poll_89742d16-103', '/auth/callback', '/events/'])(
      'serves index.html for client route %s',
      (uri) => {
        expect(route(uri)).toBe('/index.html');
      }
    );

    it.each(['/', '/index.html', '/config.json', '/favicon.svg', '/assets/index-AbC123.js', '/releases/current.json'])(
      'leaves file path %s unchanged',
      (uri) => {
        expect(route(uri)).toBe(uri);
      }
    );
  });

  describe('Entra OIDC secret validation (fail closed at synth time)', () => {
    const validEntra: EventVotingStackProps = {
      env: TEST_ENV,
      entraTenantId: '11111111-1111-1111-1111-111111111111',
      entraClientId: '22222222-2222-2222-2222-222222222222',
      entraOidcSecretArn: ENTRA_SECRET_ARN,
    };
    let counter = 0;
    const synth = (overrides: Partial<EventVotingStackProps>) =>
      new EventVotingStack(new cdk.App(), `TestEntraValidation${counter++}`, {
        ...validEntra,
        ...overrides,
      });

    it('accepts a complete, same-account, same-region secret ARN', () => {
      expect(() => synth({})).not.toThrow();
    });

    it.each([
      ['tenant ID only', { entraClientId: undefined, entraOidcSecretArn: undefined }, /Missing: entraClientId.*entraOidcSecretArn/],
      ['client ID only', { entraTenantId: undefined, entraOidcSecretArn: undefined }, /Missing: entraTenantId.*entraOidcSecretArn/],
      ['tenant and client without a secret ARN', { entraOidcSecretArn: undefined }, /Missing: entraOidcSecretArn/],
      ['a secret ARN without tenant and client', { entraTenantId: undefined, entraClientId: undefined }, /Missing: entraTenantId.*entraClientId/],
      ['a non-GUID tenant ID', { entraTenantId: 'contoso.onmicrosoft.com' }, /entraTenantId must be the Microsoft Entra directory \(tenant\) ID GUID/],
      ['a non-GUID client ID', { entraClientId: 'eventvote-app' }, /entraClientId must be/],
      ['a secret name instead of an ARN', { entraOidcSecretArn: 'eventvote/staging/entra-oidc' }, /complete AWS Secrets Manager secret ARN/],
      ['a partial ARN without the 6-character suffix', { entraOidcSecretArn: 'arn:aws:secretsmanager:ap-south-1:123456789012:secret:eventvote/staging/entra-oidc' }, /complete AWS Secrets Manager secret ARN/],
      ['a placeholder ARN', { entraOidcSecretArn: '<AWS_SECRETS_MANAGER_ENTRA_OIDC_SECRET_ARN>' }, /complete AWS Secrets Manager secret ARN/],
      ['a secret in another region', { entraOidcSecretArn: 'arn:aws:secretsmanager:us-east-1:123456789012:secret:eventvote/entra-oidc-AbCdEf' }, /region us-east-1 but the stack deploys to ap-south-1/],
      ['a secret in another account', { entraOidcSecretArn: 'arn:aws:secretsmanager:ap-south-1:999999999999:secret:eventvote/entra-oidc-AbCdEf' }, /account 999999999999 but the stack deploys to account 123456789012/],
    ])('rejects %s', (_label, overrides, expected) => {
      expect(() => synth(overrides as Partial<EventVotingStackProps>)).toThrow(expected);
    });

    it('rejects an invalid WhatsApp template language code', () => {
      expect(() => synth({ whatsappTemplateLanguage: 'English' })).toThrow(/not a valid WhatsApp template language code/);
    });
  });
});
