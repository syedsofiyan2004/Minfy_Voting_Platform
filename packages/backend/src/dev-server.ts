import http from 'node:http';
import { loadConfig } from './config.js';
import { createAppContainer } from './container.js';
import { handleApiRequest } from './api/router.js';
import { seedDevData } from './seed.js';

async function main() {
  const config = loadConfig();
  const container = createAppContainer(config);

  if (config.appEnv === 'development' && config.storageBackend === 'memory') {
    await seedDevData(container);
  }

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : undefined;
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    const headers: Record<string, string | undefined> = {};
    for (const [key, value] of Object.entries(req.headers)) {
      headers[key] = Array.isArray(value) ? value.join(', ') : value;
    }

    const query: Record<string, string | undefined> = {};
    for (const [k, v] of url.searchParams.entries()) {
      query[k] = v;
    }

    const result = await handleApiRequest(
      {
        method: req.method ?? 'GET',
        path: url.pathname,
        query,
        headers,
        body,
      },
      container
    );

    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
  });

  server.listen(config.port, () => {
    console.info(
      `EventVote API listening on http://localhost:${config.port} (env=${config.appEnv}, auth=${config.authMode}, messaging=${config.messagingMode})`
    );
  });
}

main().catch((err) => {
  console.error('Failed to start backend server:', err);
  process.exit(1);
});
