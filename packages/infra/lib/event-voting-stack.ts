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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface EventVotingStackProps extends cdk.StackProps {
  /** Microsoft Entra ID Tenant ID for Cognito OIDC federation */
  entraTenantId?: string;
  /** Entra App Registration Client ID (non-secret identifier) */
  entraClientId?: string;
  /** Approved WhatsApp template name */
  whatsappTemplateName?: string;
  /** Whether the Microsoft Teams notification app is tenant-installed and authorized */
  teamsAppInstalled?: boolean;
  /** Custom domain URL or leave empty to default to CloudFront distribution domain */
  publicAppUrl?: string;
  /** Optional path to compiled backend Lambda code (defaults to packages/backend/dist) */
  backendDistPath?: string;
}

export class EventVotingStack extends cdk.Stack {
  readonly table: dynamodb.Table;
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly httpApi: apigwv2.HttpApi;
  readonly distribution: cloudfront.Distribution;
  readonly notificationQueue: sqs.Queue;
  readonly notificationDlq: sqs.Queue;

  constructor(scope: Construct, id: string, props: EventVotingStackProps = {}) {
    super(scope, id, props);

    const backendDistPath =
      props.backendDistPath ?? path.resolve(__dirname, '../../backend/dist');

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
    });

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

    this.distribution = new cloudfront.Distribution(this, 'FrontendDistribution', {
      defaultRootObject: 'index.html',
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(frontendBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeadersPolicy,
      },
      // SPA fallback so /vote/:pollId and /events/:eventId load index.html securely
      errorResponses: [
        {
          httpStatus: 403,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
          ttl: cdk.Duration.seconds(0),
        },
        {
          httpStatus: 404,
          responseHttpStatus: 200,
          responsePagePath: '/index.html',
          ttl: cdk.Duration.seconds(0),
        },
      ],
    });

    const resolvedPublicUrl =
      props.publicAppUrl ?? `https://${this.distribution.distributionDomainName}`;

    // 3. Cognito User Pool federated with Microsoft Entra ID (OIDC) + handler RBAC groups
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

    // Secrets Manager placeholders (populated out-of-band by IT/Security; never hardcoded)
    const entraOidcSecret = new secretsmanager.Secret(this, 'EntraOidcClientSecret', {
      description: 'Microsoft Entra ID OIDC client secret for Cognito federation (populate post-deploy)',
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const whatsappSecret = new secretsmanager.Secret(this, 'WhatsAppCloudSecret', {
      description: 'Meta WhatsApp Cloud API accessToken and phoneNumberId JSON secret',
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const teamsSecret = new secretsmanager.Secret(this, 'TeamsProactiveSecret', {
      description: 'Microsoft Teams proactive notification app credentials JSON secret',
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    if (props.entraTenantId && props.entraClientId) {
      const entraProvider = new cognito.UserPoolIdentityProviderOidc(this, 'MicrosoftEntraIdp', {
        userPool: this.userPool,
        name: 'MicrosoftEntraID',
        clientId: props.entraClientId,
        clientSecret: entraOidcSecret.secretValue.unsafeUnwrap(),
        issuerUrl: `https://login.microsoftonline.com/${props.entraTenantId}/v2.0`,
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

    this.userPoolClient = this.userPool.addClient('WebAppClient', {
      generateSecret: false, // SPA Authorization Code + PKCE
      supportedIdentityProviders: supportedProviders,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: [`${resolvedPublicUrl}/auth/callback`],
        logoutUrls: [resolvedPublicUrl],
      },
      preventUserExistenceErrors: true,
    });

    // 4. SQS Notification Queue + Dead-Letter Queue
    this.notificationDlq = new sqs.Queue(this, 'NotificationDlq', {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      retentionPeriod: cdk.Duration.days(14),
      enforceSSL: true,
    });

    this.notificationQueue = new sqs.Queue(this, 'NotificationQueue', {
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      visibilityTimeout: cdk.Duration.seconds(60),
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
      WHATSAPP_TEMPLATE_LANGUAGE: 'en',
      TEAMS_SECRET_ARN: teamsSecret.secretArn,
      TEAMS_APP_INSTALLED: String(props.teamsAppInstalled ?? false),
      TEAMS_TENANT_ID: props.entraTenantId ?? '',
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
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      logGroup: workerLogGroup,
      environment: commonEnv,
    });

    this.table.grantReadWriteData(workerFn);
    whatsappSecret.grantRead(workerFn);
    teamsSecret.grantRead(workerFn);
    workerFn.addEventSource(
      new lambdaEventSources.SqsEventSource(this.notificationQueue, {
        batchSize: 10,
        reportBatchItemFailures: true,
      })
    );

    // 7. API Gateway HTTP API v2 with Cognito JWT Authorizer
    const jwtAuthorizer = new apigwv2Authorizers.HttpUserPoolAuthorizer(
      'CognitoAuthorizer',
      this.userPool,
      {
        userPoolClients: [this.userPoolClient],
      }
    );

    this.httpApi = new apigwv2.HttpApi(this, 'EventVotingHttpApi', {
      corsPreflight: {
        allowOrigins: [resolvedPublicUrl],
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
    });

    const apiIntegration = new apigwv2Integrations.HttpLambdaIntegration('ApiLambdaIntegration', apiFn);

    this.httpApi.addRoutes({
      path: '/api/health',
      methods: [apigwv2.HttpMethod.GET],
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

    // Stack outputs
    new cdk.CfnOutput(this, 'CloudFrontUrl', { value: resolvedPublicUrl });
    new cdk.CfnOutput(this, 'ApiEndpoint', { value: this.httpApi.apiEndpoint });
    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new cdk.CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'DynamoTableName', { value: this.table.tableName });
    new cdk.CfnOutput(this, 'FrontendBucketName', { value: frontendBucket.bucketName });
  }
}
