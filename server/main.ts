// Entry point: `node server/main.ts`. Serves the built site and the family sync API.

import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { ConfigError, loadConfig, type Config } from './config.ts';
import { openStore } from './db.ts';

const DAY = 24 * 60 * 60_000;
const root = fileURLToPath(new URL('..', import.meta.url));

let config: Config;
try {
  config = loadConfig(process.env, root);
} catch (err) {
  if (!(err instanceof ConfigError)) throw err;
  console.error(`Not starting: ${err.message}`);
  process.exit(1);
}

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const store = openStore(config.database);
const app = createApp({
  store,
  version,
  staticDir: config.staticDir,
  trustProxy: config.trustProxy,
  allowedOrigins: config.allowedOrigins,
  limits: {
    ...(config.requestsPerMinute ? { requestsPerMinute: config.requestsPerMinute } : {}),
    ...(config.joinsPerMinute ? { joinsPerMinute: config.joinsPerMinute } : {}),
  },
  log: (line) => console.log(line),
});

function sweep(): void {
  const deleted = app.sweep();
  if (deleted > 0) console.log(`Retention: deleted ${deleted} inactive ${deleted === 1 ? 'family' : 'families'}.`);
}
sweep();
// Unref'd, so that it never keeps a stopping process alive.
setInterval(sweep, DAY).unref();

const server = createServer(app.handler);
// Bounds how long a client can take to send one request, including a body that is being discarded.
server.requestTimeout = 60_000;
server.listen(config.port, config.host, () => {
  const { port } = server.address() as AddressInfo;
  console.log(`Family Passes ${version} listening on http://${config.host}:${port} (data: ${config.database}, site: ${config.staticDir})`);
});

/** Stops taking requests, lets the ones in flight finish, then closes the database; the process ends by itself. */
function shutdown(): void {
  server.close(() => store.close());
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 5000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
