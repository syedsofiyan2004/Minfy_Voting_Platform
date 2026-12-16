import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { loadConfig } from '../config.js';
import { createAppContainer, type AppContainer } from '../container.js';
import type { NotificationEnvelope, NotificationQueueMessage } from '../notifications/types.js';
import { safeLog } from '../api/security.js';

let cachedContainer: AppContainer | undefined;

function getContainer(): AppContainer {
  if (!cachedContainer) {
    cachedContainer = createAppContainer(loadConfig());
  }
  return cachedContainer;
}

export async function processSqsEvent(
  event: SQSEvent,
  container: AppContainer
): Promise<SQSBatchResponse> {
  const batchItemFailures: SQSBatchItemFailure[] = [];

  for (const record of event.Records) {
    try {
      const parsed = JSON.parse(record.body) as NotificationQueueMessage | NotificationEnvelope;

      if ('messageType' in parsed && parsed.messageType === 'fanout') {
        await container.notificationProcessor.processFanout(parsed, container.queue);
      } else {
        const envelope =
          'messageType' in parsed && parsed.messageType === 'delivery'
            ? parsed.envelope
            : (parsed as NotificationEnvelope);

        const { retryable } = await container.notificationProcessor.processEnvelope(envelope);
        if (retryable) {
          batchItemFailures.push({ itemIdentifier: record.messageId });
        }
      }
    } catch (err) {
      safeLog('error', 'notification_worker.record_failed', {
        messageId: record.messageId,
        errorName: err instanceof Error ? err.name : 'UnknownError',
      });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
}

/**
 * SQS consumer Lambda with partial batch failure reporting so transient provider errors
 * or partial fan-out enqueue failures are retried by SQS/DLQ without re-sending
 * already-succeeded messages in the same batch.
 */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  return processSqsEvent(event, getContainer());
}
