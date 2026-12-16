import type { SQSBatchItemFailure, SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { loadConfig } from '../config.js';
import { createAppContainer, type AppContainer } from '../container.js';
import type { NotificationEnvelope } from '../notifications/types.js';
import { safeLog } from '../api/security.js';

let cachedContainer: AppContainer | undefined;

function getContainer(): AppContainer {
  if (!cachedContainer) {
    cachedContainer = createAppContainer(loadConfig());
  }
  return cachedContainer;
}

/**
 * SQS consumer Lambda with partial batch failure reporting so transient provider errors
 * are retried by SQS/DLQ without re-sending already-succeeded messages in the same batch.
 */
export async function handler(event: SQSEvent): Promise<SQSBatchResponse> {
  const container = getContainer();
  const batchItemFailures: SQSBatchItemFailure[] = [];

  for (const record of event.Records) {
    try {
      const envelope = JSON.parse(record.body) as NotificationEnvelope;
      const attempt = Number(record.attributes.ApproximateReceiveCount ?? '1');
      await container.repo.updateNotificationJob(envelope.pollId, envelope.jobId, {
        attempts: attempt,
        updatedAt: new Date().toISOString(),
      });

      const { retryable } = await container.notificationProcessor.processEnvelope(envelope);
      if (retryable) {
        batchItemFailures.push({ itemIdentifier: record.messageId });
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
