import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { loadConfig } from '../config.js';
import { createAppContainer, type AppContainer } from '../container.js';
import { handleApiRequest } from '../api/router.js';

let cachedContainer: AppContainer | undefined;

function getContainer(): AppContainer {
  if (!cachedContainer) {
    cachedContainer = createAppContainer(loadConfig());
  }
  return cachedContainer;
}

export async function handler(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const container = getContainer();
  const body =
    event.body && event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;

  const response = await handleApiRequest(
    {
      method: event.requestContext.http.method,
      path: event.rawPath,
      query: event.queryStringParameters ?? undefined,
      headers: event.headers ?? {},
      body,
    },
    container
  );

  return {
    statusCode: response.statusCode,
    headers: response.headers,
    body: response.body,
  };
}
