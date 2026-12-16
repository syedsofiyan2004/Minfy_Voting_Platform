import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigwv2Authorizers from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import * as apigwv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { resolveEntraFederationConfig } from './entra-config.js';
import { SPA_ROUTING_FUNCTION_CODE } from './spa-routing.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface EventVotingStackProps extends cdk.StackProps {
  /** Deployment stage identifier (e.g. 'staging' | 'production') */
  stage?: 'staging' | 'production';
  /** Microsoft Entra ID Tenant ID for Cognito OIDC federation */
  entraTenantId?: string;
  /** Entra App Registration Client ID (non-secret identifier) */
  entraClientId?: string;
  /**
   * Complete ARN of a pre-provisioned AWS Secrets Manager secret (same account and region)
   * containing the Microsoft Entra ID OIDC client secret as a plain string. Required whenever
   * entraTenantId / entraClientId are set; synthesis fails otherwise.
   */
  entraOidcSecretArn?: string;
  /** Cognito Hosted UI domain prefix (must be globally unique per region) */
  cognitoDomainPrefix?: string;
  /** Approved WhatsApp template name */
  whatsappTemplateName?: string;
  /** Language code of the approved WhatsApp template (e.g. 'en', 'en_US') */
  whatsappTemplateLanguage?: string;
  /** Whether the Microsoft Teams notification app is tenant-installed and authorized */
  teamsAppInstalled?: boolean;
  /** Microsoft Teams catalog / manifest app ID (non-secret identifier) */
  teamsAppId?: string;
  /** Custom domain URL or leave empty to default to CloudFront distribution domain */
  publicAppUrl?: string;
  /** Optional path to self-contained bundled Lambda artifact (defaults to packages/backend/dist-lambda) */
  backendDistPath?: string;
}

export class EventVotingStack extends cdk.Stack {
  readonly table: dynamodb.Table;
  readonly userPool: cognito.UserPool;
  readonly userPoolDomain: cognito.UserPoolDomain;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly httpApi: apigwv2.HttpApi;
  readonly distribution: cloudfront.Distribution;
  readonly notificationQueue: sqs.Queue;
  readonly notificationDlq: sqs.Queue;

  constructor(scope: Construct, id: string, props: EventVotingStackProps = {}) {
    super(scope, id, props);

    const stage = props.stage ?? 'production';
    cdk.Tags.of(this).add('Application', 'EventVote');
    cdk.Tags.of(this).add('Stage', stage);

    const defaultBundledPath = path.resolve(__dirname, '../../backend/dist-lambda');
    const backendDistPath = props.backendDistPath ?? defaultBundledPath;
    if (!fs.existsSync(backendDistPath)) {
      throw new Error(
        `Lambda deployment artifact directory not found at "${backendDistPath}". Run "npm run build -w @eventvote/backend" first so all runtime dependencies are bundled.`
      );
    }

    // 1. DynamoDB Single-Table Storage (encrypted, PITR enabled, atomic conditional writes)
    this.table = new dynamodb.Table(this, 'EventVotingTable', {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // 2. Private S3 Origin + CloudFront Distribution with Origin Access Control (OAC)
    const frontendBucket = new s3.Bucket(this, 'FrontendBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      // Current objects (hashed assets of retained releases) never expire here; old releases are
      // pruned explicitly by scripts/frontend-release.mjs, which leaves recoverable noncurrent versions.
      lifecycleRules: [
        {
          id: 'ExpireNoncurrentFrontendVersions',
          noncurrentVersionExpiration: cdk.Duration.days(90),
          noncurrentVersionsToRetain: 5,
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(7),
        },
        {
          id: 'RemoveExpiredDeleteMarkers',
          expiredObjectDeleteMarker: true,
        },
      ],
    });

    // Release snapshots (releases/<id>/...) are operator-only rollback material, never served publicly.
    frontendBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyCloudFrontReadOfReleaseSnapshots',
        effect: iam.Effect.DENY,
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        actions: ['s3:GetObject'],
        resources: [frontendBucket.arnForObjects('releases/*')],
      })
    );

    const securityHeadersPolicy = new cloudfront.ResponseHeadersPolicy(
      this,
      'FrontendSecurityHeaders',
      {
        securityHeadersBehavior: {
          contentTypeOptions: { override: true },
          frameOptions: {
            frameOption: cloudfront.HeadersFrameOption.DENY,
            override: true,
          },
          referrerPolicy: {
            referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER,
            override: true,
          },
          strictTransportSecurity: {
            accessControlMaxAge: cdk.Duration.days(365),
            includeSubdomains: true,
            override: true,
          },
          xssProtection: { protection: true, modeBlock: true, override: true },
        },
      }
    );

    // SPA routing so /vote/:pollId, /events/:eventId and /auth/callback load index.html without
    // masking API or missing-asset status codes.
    const spaRoutingFunction = new cloudfront.Function(this, 'SpaRoutingFunction', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: 'Serve index.html for extension-less SPA routes on the static site behavior',
      code: cloudfront.FunctionCode.fromInline(SPA_ROUTING_FUNCTION_CODE),
    });

    this.distribution = new cloudfront.Distribution(this, 'FrontendDistribution', {
      defaultRootObject: 'index.html',
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(frontendBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeadersPolicy,
        functionAssociations: [
          { function: spaRoutingFunction, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
        ],
      },
    });

    const resolvedPublicUrl =
      props.publicAppUrl ?? `https://${this.distribution.distributionDomainName}`;

    // 3. Cognito User Pool + Hosted UI Domain + Microsoft Entra ID (OIDC) + handler RBAC groups
    this.userPool = new cognito.UserPool(this, 'EventVotingUserPool', {
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      standardAttributes: {
        email: { required: true, mutable: true },
        fullname: { required: false, mutable: true },
      },
      customAttributes: {
        employee_id: new cognito.StringAttribute({ mutable: true }),
        entra_oid: new cognito.StringAttribute({ mutable: true }),
      },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const sanitizedStackName = cdk.Stack.of(this)
      .stackName.toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .slice(0, 32);
    const domainPrefix =
      props.cognitoDomainPrefix ??
      `${sanitizedStackName}-${this.account.slice(-6)}`.replace(/--+/g, '-');

    this.userPoolDomain = this.userPool.addDomain('CognitoDomain', {
      cognitoDomain: {
        domainPrefix,
      },
    });

    const cognitoDomainHost = `${domainPrefix}.auth.${this.region}.amazoncognito.com`;

    new cognito.CfnUserPoolGroup(this, 'EventHandlersGroup', {
      userPoolId: this.userPool.userPoolId,
      groupName: 'event-handlers',
      description: 'Authorized internal event handlers allowed to manage events and polls.',
    });

    new cognito.CfnUserPoolGroup(this, 'EventAdminsGroup', {
      userPoolId: this.userPool.userPoolId,
      groupName: 'event-admins',
      description: 'Platform administrators with cross-event oversight.',
    });

    const supportedProviders: cognito.UserPoolClientIdentityProvider[] = [];

    const entraFederation = resolveEntraFederationConfig({
      tenantId: props.entraTenantId,
      clientId: props.entraClientId,
      secretArn: props.entraOidcSecretArn,
      stackAccount: this.account,
      stackRegion: this.region,
    });

    const whatsappTemplateLanguage = props.whatsappTemplateLanguage ?? 'en';
    if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(whatsappTemplateLanguage)) {
      throw new Error(
        `whatsappTemplateLanguage "${whatsappTemplateLanguage}" is not a valid WhatsApp template language code (e.g. "en" or "en_US").`
      );
    }

    // The Entra OIDC client secret is always pre-provisioned out-of-band and imported by ARN.
    const entraOidcSecret: secretsmanager.ISecret | undefined = entraFederation
      ? secretsmanager.Secret.fromSecretCompleteArn(
          this,
          'EntraOidcClientSecret',
          entraFederation.secretArn
        )
      : undefined;

    const whatsappSecret = new secretsmanager.Secret(this, 'WhatsAppCloudSecret', {
      description:
        'Meta WhatsApp Cloud API JSON secret: accessToken, phoneNumberId, appSecret, webhookVerifyToken',
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const teamsSecret = new secretsmanager.Secret(this, 'TeamsProactiveSecret', {
      description:
        'Microsoft Teams proactive notification app JSON secret: clientId, clientSecret, tenantId, teamsAppId',
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    let entraProvider: cognito.UserPoolIdentityProviderOidc | undefined;
    if (entraFederation && entraOidcSecret) {
      entraProvider = new cognito.UserPoolIdentityProviderOidc(this, 'MicrosoftEntraIdp', {
        userPool: this.userPool,
        name: 'MicrosoftEntraID',
        clientId: entraFederation.clientId,
        // Resolved by CloudFormation as a {{resolve:secretsmanager:...}} dynamic reference; never in the template.
        clientSecret: entraOidcSecret.secretValue.unsafeUnwrap(),
        issuerUrl: `https://login.microsoftonline.com/${entraFederation.tenantId}/v2.0`,
        scopes: ['openid', 'profile', 'email'],
        attributeRequestMethod: cognito.OidcAttributeRequestMethod.GET,
        attributeMapping: {
          email: cognito.ProviderAttribute.other('email'),
          fullname: cognito.ProviderAttribute.other('name'),
          custom: {
            entra_oid: cognito.ProviderAttribute.other('oid'),
            employee_id: cognito.ProviderAttribute.other('employeeid'),
          },
        },
      });
      supportedProviders.push(cognito.UserPoolClientIdentityProvider.custom(entraProvider.providerName));
    } else {
      supportedProviders.push(cognito.UserPoolClientIdentityProvider.COGNITO);
    }

    const clientReadAttributes = new cognito.ClientAttributes()
      .withStandardAttributes({ email: true, fullname: true })
      .withCustomAttributes('entra_oid', 'employee_id');

    this.userPoolClient = this.userPool.addClient('WebAppClient', {
      generateSecret: false, // SPA Authorization Code + PKCE
      supportedIdentityProviders: supportedProviders,
      authFlows: {
        userSrp: false,
        userPassword: false,
        adminUserPassword: false,
      },
      oAuth: {
        flows: { authorizationCodeGrant: true, implicitCodeGrant: false },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${resolvedPublicUrl}/auth/callback`],
        logoutUrls: [resolvedPublicUrl],
      },
      readAttributes: clientReadAttributes,
      enableTokenRevocation: true,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(7),
      preventUserExistenceErrors: true,
    });

    if (entraProvider) {
      this.userPoolClient.node.addDependency(entraProvider);
    }

    // 4. SQS Notification Queue + Dead-Letter Queue
    this.notificationDlq = new sqs.Queue(this, 'NotificationDlq', {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: cdk.Duration.days(14),
      enforceSSL: true,
    });

    this.notificationQueue = new sqs.Queue(this, 'NotificationQueue', {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      visibilityTimeout: cdk.Duration.seconds(120),
      enforceSSL: true,
      deadLetterQueue: {
        queue: this.notificationDlq,
        maxReceiveCount: 4,
      },
    });

    // 5. EventBridge Scheduler Group & IAM Role for scheduled non-voter reminders
    const reminderScheduleGroup = new scheduler.CfnScheduleGroup(this, 'ReminderScheduleGroup', {
      name: `${cdk.Stack.of(this).stackName.toLowerCase()}-reminders`,
    });

    const reminderSchedulerRole = new iam.Role(this, 'ReminderSchedulerRole', {
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com'),
    });

    // 6. Lambdas (API Handler, Notification Worker, Scheduled Reminder Runner)
    const commonEnv: Record<string, string> = {
      APP_ENV: 'production',
      STORAGE_BACKEND: 'dynamodb',
      DYNAMODB_TABLE_NAME: this.table.tableName,
      AUTH_MODE: 'cognito',
      COGNITO_REGION: this.region,
      COGNITO_USER_POOL_ID: this.userPool.userPoolId,
      COGNITO_CLIENT_ID: this.userPoolClient.userPoolClientId,
      COGNITO_HANDLER_GROUP: 'event-handlers',
      COGNITO_ADMIN_GROUP: 'event-admins',
      MESSAGING_MODE: 'live',
      PUBLIC_APP_URL: resolvedPublicUrl,
      ALLOWED_ORIGINS: resolvedPublicUrl,
      NOTIFICATION_QUEUE_URL: this.notificationQueue.queueUrl,
      REMINDER_SCHEDULE_GROUP: reminderScheduleGroup.name!,
      WHATSAPP_SECRET_ARN: whatsappSecret.secretArn,
      WHATSAPP_TEMPLATE_NAME: props.whatsappTemplateName ?? 'event_poll_invite',
      WHATSAPP_TEMPLATE_LANGUAGE: whatsappTemplateLanguage,
      TEAMS_SECRET_ARN: teamsSecret.secretArn,
      TEAMS_APP_INSTALLED: String(props.teamsAppInstalled ?? false),
      TEAMS_TENANT_ID: entraFederation?.tenantId ?? '',
      TEAMS_APP_ID: props.teamsAppId ?? '',
    };

    const codeAsset = lambda.Code.fromAsset(backendDistPath);

    const reminderLogGroup = new logs.LogGroup(this, 'ReminderHandlerLogGroup', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const reminderFn = new lambda.Function(this, 'ReminderHandlerFn', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handlers/reminder-handler.handler',
      code: codeAsset,
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      logGroup: reminderLogGroup,
      environment: commonEnv,
    });

    reminderFn.grantInvoke(reminderSchedulerRole);
    this.table.grantReadWriteData(reminderFn);
    this.notificationQueue.grantSendMessages(reminderFn);

    const apiLogGroup = new logs.LogGroup(this, 'ApiHandlerLogGroup', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const apiFn = new lambda.Function(this, 'ApiHandlerFn', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handlers/api-handler.handler',
      code: codeAsset,
      timeout: cdk.Duration.seconds(15),
      memorySize: 512,
      logGroup: apiLogGroup,
      environment: {
        ...commonEnv,
        REMINDER_LAMBDA_ARN: reminderFn.functionArn,
        REMINDER_SCHEDULER_ROLE_ARN: reminderSchedulerRole.roleArn,
      },
    });

    this.table.grantReadWriteData(apiFn);
    this.notificationQueue.grantSendMessages(apiFn);
    whatsappSecret.grantRead(apiFn); // Required for Meta webhook HMAC-SHA256 & verify token checks
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['scheduler:CreateSchedule', 'scheduler:DeleteSchedule'],
        resources: [
          `arn:aws:scheduler:${this.region}:${this.account}:schedule/${reminderScheduleGroup.name}/*`,
        ],
      })
    );
    apiFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PassRole'],
        resources: [reminderSchedulerRole.roleArn],
        conditions: {
          StringEquals: {
            'iam:PassedToService': 'scheduler.amazonaws.com',
          },
        },
      })
    );

    const workerLogGroup = new logs.LogGroup(this, 'NotificationWorkerLogGroup', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const workerFn = new lambda.Function(this, 'NotificationWorkerFn', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'handlers/notification-worker.handler',
      code: codeAsset,
      timeout: cdk.Duration.seconds(60),
      memorySize: 256,
      logGroup: workerLogGroup,
      environment: commonEnv,
    });

    this.table.grantReadWriteData(workerFn);
    this.notificationQueue.grantSendMessages(workerFn); // Required for async paginated fan-out batching
    whatsappSecret.grantRead(workerFn);
    teamsSecret.grantRead(workerFn);
    workerFn.addEventSource(
      new lambdaEventSources.SqsEventSource(this.notificationQueue, {
        batchSize: 10,
        reportBatchItemFailures: true,
      })
    );

    // 7. API Gateway HTTP API v2 with Cognito JWT Authorizer + public webhook/health routes
    const jwtAuthorizer = new apigwv2Authorizers.HttpUserPoolAuthorizer(
      'CognitoAuthorizer',
      this.userPool,
      {
        userPoolClients: [this.userPoolClient],
      }
    );

    this.httpApi = new apigwv2.HttpApi(this, 'EventVotingHttpApi', {
      // When publicAppUrl is a custom domain, configure explicit CORS preflight; otherwise
      // CloudFront serves /api/* same-origin (avoiding any CloudFront <-> API Gateway cycle).
      ...(props.publicAppUrl
        ? {
            corsPreflight: {
              allowOrigins: [props.publicAppUrl],
              allowMethods: [
                apigwv2.CorsHttpMethod.GET,
                apigwv2.CorsHttpMethod.POST,
                apigwv2.CorsHttpMethod.PATCH,
                apigwv2.CorsHttpMethod.PUT,
                apigwv2.CorsHttpMethod.DELETE,
                apigwv2.CorsHttpMethod.OPTIONS,
              ],
              allowHeaders: ['Authorization', 'Content-Type'],
            },
          }
        : {}),
    });

    const apiIntegration = new apigwv2Integrations.HttpLambdaIntegration('ApiLambdaIntegration', apiFn);

    this.httpApi.addRoutes({
      path: '/api/health',
      methods: [apigwv2.HttpMethod.GET],
      integration: apiIntegration,
    });

    // Meta WhatsApp delivery-status webhook (authenticated via verify_token / X-Hub-Signature-256)
    this.httpApi.addRoutes({
      path: '/api/webhooks/whatsapp',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: apiIntegration,
    });

    this.httpApi.addRoutes({
      path: '/api/{proxy+}',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.POST,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.PUT,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: apiIntegration,
      authorizer: jwtAuthorizer,
    });

    // Route /api/* through CloudFront to API Gateway so SPA runs same-origin in production
    const apiDomainName = cdk.Fn.select(2, cdk.Fn.split('/', this.httpApi.apiEndpoint));
    this.distribution.addBehavior('/api/*', new origins.HttpOrigin(apiDomainName), {
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: securityHeadersPolicy,
    });

    // 8. CloudWatch Alarms (API errors & Notification DLQ depth)
    new cloudwatch.Alarm(this, 'ApiLambdaErrorsAlarm', {
      metric: apiFn.metricErrors({ period: cdk.Duration.minutes(5) }),
      threshold: 5,
      evaluationPeriods: 1,
      alarmDescription: 'Triggers when API Lambda reports >= 5 errors in 5 minutes.',
    });

    new cloudwatch.Alarm(this, 'NotificationDlqDepthAlarm', {
      metric: this.notificationDlq.metricApproximateNumberOfMessagesVisible({
        period: cdk.Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      alarmDescription: 'Triggers when any notification message lands in the Dead-Letter Queue.',
    });

    // Stack outputs (including production frontend runtime config values)
    new cdk.CfnOutput(this, 'Stage', { value: stage });
    new cdk.CfnOutput(this, 'CloudFrontUrl', { value: resolvedPublicUrl });
    new cdk.CfnOutput(this, 'CloudFrontDistributionId', {
      value: this.distribution.distributionId,
    });
    new cdk.CfnOutput(this, 'ApiEndpoint', { value: this.httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'WhatsAppWebhookUrl', {
      value: `${this.httpApi.apiEndpoint}/api/webhooks/whatsapp`,
    });
    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new cdk.CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'CognitoDomain', { value: cognitoDomainHost });
    new cdk.CfnOutput(this, 'EntraOidcRedirectUri', {
      description: 'Register this Web Redirect URI in the Microsoft Entra ID App Registration',
      value: `https://${cognitoDomainHost}/oauth2/idpresponse`,
    });
    new cdk.CfnOutput(this, 'CognitoCallbackUrl', {
      description: 'SPA callback URL registered on the Cognito App Client',
      value: `${resolvedPublicUrl}/auth/callback`,
    });
    new cdk.CfnOutput(this, 'DynamoTableName', { value: this.table.tableName });
    new cdk.CfnOutput(this, 'FrontendBucketName', { value: frontendBucket.bucketName });
    new cdk.CfnOutput(this, 'EntraFederation', { value: entraFederation ? 'enabled' : 'disabled' });
    if (entraOidcSecret) {
      new cdk.CfnOutput(this, 'EntraOidcSecretArn', { value: entraOidcSecret.secretArn });
    }
    new cdk.CfnOutput(this, 'WhatsAppSecretArn', { value: whatsappSecret.secretArn });
    new cdk.CfnOutput(this, 'TeamsSecretArn', { value: teamsSecret.secretArn });
    new cdk.CfnOutput(this, 'FrontendRuntimeConfig', {
      description: 'Upload this JSON as /config.json to the private FrontendBucket S3 origin',
      value: cdk.Fn.sub(
        '{"authMode":"cognito","cognitoDomain":"${CognitoDomain}","cognitoClientId":"${ClientId}","cognitoRedirectUri":"${PublicUrl}/auth/callback","cognitoIdentityProvider":"${IdentityProvider}","apiBaseUrl":""}',
        {
          CognitoDomain: cognitoDomainHost,
          ClientId: this.userPoolClient.userPoolClientId,
          PublicUrl: resolvedPublicUrl,
          IdentityProvider: entraProvider ? entraProvider.providerName : '',
        }
      ),
    });
  }
}
