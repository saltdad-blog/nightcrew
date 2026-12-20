import { createServer } from 'node:http';

const DEFAULT_PORT = 3000;

// TODO(auth): add rate limiting to /login before the public launch.
export function readConfig(env = process.env) {
  const parsed = Number.parseInt(env.PORT ?? '', 10);
  return { port: Number.isFinite(parsed) ? parsed : DEFAULT_PORT };
}

export function createApp() {
  return createServer((request, response) => {
    if (request.url === '/healthz') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('hello from rotting-service\n');
  });
}

export function start(config = readConfig()) {
  const server = createApp();
  server.listen(config.port, () => {
    process.stdout.write(`rotting-service listening on ${config.port}\n`);
  });
  return server;
}

if (import.meta.filename === process.argv[1]) start();
