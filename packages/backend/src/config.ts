export type AppEnv = 'development' | 'test' | 'production';
export type StorageBackend = 'memory' | 'dynamodb';
export type AuthMode = 'dev' | 'cognito';
export type MessagingMode = 'fake' | 'live';

export interface BackendConfig {
  appEnv: AppEnv;
  port: number;
  publicAppUrl: string;
  allowedOrigins: string[];
  storageBackend: StorageBackend;
  dynamoTableName: string;
  dynamoEndpoint?: string;
  awsRegion: string;
  authMode: AuthMode;
  cognitoUserPoolId: string;
  cognitoClientId: string;
  cognitoRegion: string;
  cognitoHandlerGroup: string;
  cognitoAdminGroup: string;
  messagingMode: MessagingMode;
  notificationQueueUrl?: string;
  reminderSchedulerRoleArn?: string;
  reminderLambdaArn?: string;
  reminderScheduleGroup: string;
  whatsappSecretArn?: string;
  whatsappPhoneNumberId?: string;
  whatsappTemplateName: string;
  whatsappTemplateLanguage: string;
  whatsappWebhookVerifyToken?: string;
  whatsappAppSecret?: string;
  teamsSecretArn?: string;
  teamsAppInstalled: boolean;
  teamsTenantId?: string;
  teamsAppId?: string;
}

function isPlaceholder(value: string | undefined): boolean {
  if (!value || !value.trim()) return true;
  const trimmed = value.trim();
  return trimmed.startsWith('<') && trimmed.endsWith('>');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BackendConfig {
  const rawAppEnv = (env.APP_ENV ?? (env.NODE_ENV === 'production' ? 'production' : env.NODE_ENV === 'test' ? 'test' : 'development')).toLowerCase();
  const appEnv: AppEnv =
    rawAppEnv === 'production' || rawAppEnv === 'prod'
      ? 'production'
      : rawAppEnv === 'test'
        ? 'test'
        : 'development';

  const storageBackend: StorageBackend =
    env.STORAGE_BACKEND === 'dynamodb' ? 'dynamodb' : 'memory';

  const authMode: AuthMode = env.AUTH_MODE === 'cognito' ? 'cognito' : 'dev';
  const messagingMode: MessagingMode = env.MESSAGING_MODE === 'live' ? 'live' : 'fake';

  const awsRegion = env.AWS_REGION ?? env.COGNITO_REGION ?? 'ap-south-1';

  const config: BackendConfig = {
    appEnv,
    port: Number(env.PORT ?? 3001),
    publicAppUrl: (env.PUBLIC_APP_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    storageBackend,
    dynamoTableName: env.DYNAMODB_TABLE_NAME ?? 'event-voting-platform',
    dynamoEndpoint: isPlaceholder(env.DYNAMODB_ENDPOINT) ? undefined : env.DYNAMODB_ENDPOINT,
    awsRegion,
    authMode,
    cognitoUserPoolId: env.COGNITO_USER_POOL_ID ?? '',
    cognitoClientId: env.COGNITO_CLIENT_ID ?? '',
    cognitoRegion: env.COGNITO_REGION ?? awsRegion,
    cognitoHandlerGroup: env.COGNITO_HANDLER_GROUP ?? 'event-handlers',
    cognitoAdminGroup: env.COGNITO_ADMIN_GROUP ?? 'event-admins',
    messagingMode,
    notificationQueueUrl: isPlaceholder(env.NOTIFICATION_QUEUE_URL) ? undefined : env.NOTIFICATION_QUEUE_URL,
    reminderSchedulerRoleArn: isPlaceholder(env.REMINDER_SCHEDULER_ROLE_ARN)
      ? undefined
      : env.REMINDER_SCHEDULER_ROLE_ARN,
    reminderLambdaArn: isPlaceholder(env.REMINDER_LAMBDA_ARN) ? undefined : env.REMINDER_LAMBDA_ARN,
    reminderScheduleGroup: env.REMINDER_SCHEDULE_GROUP ?? 'event-voting-reminders',
    whatsappSecretArn: isPlaceholder(env.WHATSAPP_SECRET_ARN) ? undefined : env.WHATSAPP_SECRET_ARN,
    whatsappPhoneNumberId: isPlaceholder(env.WHATSAPP_PHONE_NUMBER_ID)
      ? undefined
      : env.WHATSAPP_PHONE_NUMBER_ID,
    whatsappTemplateName: env.WHATSAPP_TEMPLATE_NAME ?? 'event_poll_invite',
    whatsappTemplateLanguage: env.WHATSAPP_TEMPLATE_LANGUAGE ?? 'en',
    whatsappWebhookVerifyToken: isPlaceholder(env.WHATSAPP_WEBHOOK_VERIFY_TOKEN)
      ? undefined
      : env.WHATSAPP_WEBHOOK_VERIFY_TOKEN,
    whatsappAppSecret: isPlaceholder(env.WHATSAPP_APP_SECRET) ? undefined : env.WHATSAPP_APP_SECRET,
    teamsSecretArn: isPlaceholder(env.TEAMS_SECRET_ARN) ? undefined : env.TEAMS_SECRET_ARN,
    teamsAppInstalled: env.TEAMS_APP_INSTALLED === 'true',
    teamsTenantId: isPlaceholder(env.TEAMS_TENANT_ID) ? undefined : env.TEAMS_TENANT_ID,
    teamsAppId: isPlaceholder(env.TEAMS_APP_ID) ? undefined : env.TEAMS_APP_ID,
  };

  validateProductionFailClosed(config);
  return config;
}

/**
 * Fail-closed guard: production must never run with dev auth, memory storage, or fake messaging.
 */
export function validateProductionFailClosed(config: BackendConfig): void {
  if (config.appEnv === 'test' && config.messagingMode === 'live') {
    throw new Error('SECURITY_CONFIG_ERROR: Live messaging is forbidden in test environment.');
  }

  if (config.appEnv !== 'production') {
    return;
  }

  const errors: string[] = [];

  if (config.authMode !== 'cognito') {
    errors.push('AUTH_MODE must be "cognito" in production (dev auth is disabled).');
  }
  if (isPlaceholder(config.cognitoUserPoolId)) {
    errors.push('COGNITO_USER_POOL_ID must be configured in production.');
  }
  if (isPlaceholder(config.cognitoClientId)) {
    errors.push('COGNITO_CLIENT_ID must be configured in production.');
  }
  if (config.storageBackend !== 'dynamodb') {
    errors.push('STORAGE_BACKEND must be "dynamodb" in production.');
  }
  if (isPlaceholder(config.dynamoTableName)) {
    errors.push('DYNAMODB_TABLE_NAME must be configured in production.');
  }
  if (config.messagingMode !== 'live') {
    errors.push('MESSAGING_MODE must be "live" in production (fake adapters are disabled).');
  }

  if (errors.length > 0) {
    throw new Error(`PRODUCTION_FAIL_CLOSED: ${errors.join(' ')}`);
  }
}
