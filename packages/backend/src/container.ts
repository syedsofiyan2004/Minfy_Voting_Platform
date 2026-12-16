import type { BackendConfig } from './config.js';
import { DynamoDbRepository } from './storage/dynamodb-repository.js';
import { MemoryRepository } from './storage/memory-repository.js';
import type { Repository } from './storage/repository.js';
import { FakeMessagingAdapter } from './notifications/fake-adapter.js';
import { WhatsAppCloudAdapter } from './notifications/whatsapp-adapter.js';
import { TeamsProactiveAdapter } from './notifications/teams-adapter.js';
import {
  EventBridgeReminderScheduler,
  InProcessNotificationQueue,
  LocalReminderScheduler,
  NotificationProcessor,
  SqsNotificationQueue,
} from './notifications/dispatcher.js';
import type { ChannelAdapter, NotificationQueue, ReminderScheduler } from './notifications/types.js';
import { EventService } from './services/event-service.js';
import { EmployeeService } from './services/employee-service.js';
import { NotificationService } from './services/notification-service.js';
import { PollService } from './services/poll-service.js';
import { VoteService } from './services/vote-service.js';

export interface AppContainer {
  config: BackendConfig;
  repo: Repository;
  eventService: EventService;
  employeeService: EmployeeService;
  pollService: PollService;
  voteService: VoteService;
  notificationService: NotificationService;
  notificationProcessor: NotificationProcessor;
  adapters: {
    whatsapp: ChannelAdapter;
    teams: ChannelAdapter;
  };
}

export function createAppContainer(
  config: BackendConfig,
  overrides: {
    repo?: Repository;
    whatsappAdapter?: ChannelAdapter;
    teamsAdapter?: ChannelAdapter;
    queue?: NotificationQueue;
    scheduler?: ReminderScheduler;
  } = {}
): AppContainer {
  const repo: Repository =
    overrides.repo ??
    (config.storageBackend === 'dynamodb'
      ? new DynamoDbRepository(config.dynamoTableName, config.awsRegion)
      : new MemoryRepository());

  const whatsappAdapter: ChannelAdapter =
    overrides.whatsappAdapter ??
    (config.messagingMode === 'live'
      ? new WhatsAppCloudAdapter(config)
      : new FakeMessagingAdapter('whatsapp'));

  const teamsAdapter: ChannelAdapter =
    overrides.teamsAdapter ??
    (config.messagingMode === 'live'
      ? new TeamsProactiveAdapter(config)
      : new FakeMessagingAdapter('teams', { teamsAppInstalled: true }));

  const adapters = { whatsapp: whatsappAdapter, teams: teamsAdapter };
  const notificationProcessor = new NotificationProcessor(repo, adapters);

  const queue: NotificationQueue =
    overrides.queue ??
    (config.messagingMode === 'live' && config.notificationQueueUrl
      ? new SqsNotificationQueue(config.notificationQueueUrl, config.awsRegion)
      : new InProcessNotificationQueue(notificationProcessor));

  const scheduler: ReminderScheduler =
    overrides.scheduler ??
    (config.messagingMode === 'live' && config.reminderLambdaArn && config.reminderSchedulerRoleArn
      ? new EventBridgeReminderScheduler(config)
      : new LocalReminderScheduler());

  const eventService = new EventService(repo);
  const employeeService = new EmployeeService(repo, eventService);
  const notificationService = new NotificationService(repo, eventService, queue, scheduler, config);
  const pollService = new PollService(repo, eventService, notificationService);
  const voteService = new VoteService(repo, eventService, notificationService);

  return {
    config,
    repo,
    eventService,
    employeeService,
    pollService,
    voteService,
    notificationService,
    notificationProcessor,
    adapters,
  };
}
