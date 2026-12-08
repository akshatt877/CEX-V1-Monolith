import http from 'node:http';

let healthServer: http.Server | null = null;

function railwayRuntime(): boolean {
  return Boolean(
    process.env.RAILWAY_ENVIRONMENT ||
      process.env.RAILWAY_PROJECT_ID ||
      process.env.RAILWAY_SERVICE_ID,
  );
}

export function startHealthServer(): void {
  if (healthServer || process.env.CEX_HEALTH_SERVER === '0') return;
  if (process.env.NODE_ENV === 'test' || !railwayRuntime()) return;

  const port = Number(process.env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(
      '[HEALTH] Railway did not provide a valid PORT, so the /health check cannot pass.',
    );
    return;
  }

  const server = http.createServer((request, response) => {
    const path = request.url?.split('?')[0];
    if (path === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({ status: 'healthy', timestamp: new Date().toISOString() }),
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });

  server.on('error', (error) => {
    console.error('[HEALTH] Failed to listen:', error);
  });

  healthServer = server;
  server.listen(port, '0.0.0.0', () => {
    console.log(`[HEALTH] Listening on http://0.0.0.0:${port}/health`);
  });
}

export async function stopHealthServer(): Promise<void> {
  const server = healthServer;
  healthServer = null;
  if (!server) return;

  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}
