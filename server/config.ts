// Turns the environment into the server's configuration. Pure, so the rules can be tested.

import { join, resolve } from 'node:path';

export interface Config {
  port: number;
  host: string;
  /** Directory of the built app. */
  staticDir: string;
  /** Path of the SQLite file, or `:memory:`. */
  database: string;
  /** Whether to believe the proxy's headers about the client's address. */
  trustProxy: boolean;
  /** Other origins whose pages may call the API. */
  allowedOrigins: string[];
}

export const DATABASE_FILE = 'family-passes.db';

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

function port(value: string | undefined): number {
  if (!value) return 8080;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n > 65535) throw new ConfigError(`PORT must be a number from 0 to 65535, not "${value}".`);
  return n;
}

function origins(value: string | undefined): string[] {
  return (value ?? '').split(/[\s,]+/).filter(Boolean).map((o) => {
    const origin = URL.canParse(o) ? new URL(o).origin : 'null';
    if (origin === 'null') throw new ConfigError(`ALLOWED_ORIGINS has "${o}", which is not an origin such as https://example.com.`);
    return origin;
  });
}

/** `root` is the repository root; relative STATIC_DIR and DATA_DIR are taken from there, not the working directory. */
export function loadConfig(env: Env, root: string): Config {
  const onRailway = Boolean(env.RAILWAY_ENVIRONMENT || env.RAILWAY_PROJECT_ID);
  const dataDir = env.DATA_DIR || env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!dataDir && onRailway) {
    throw new ConfigError(
      'No volume is attached. On Railway the container disk is wiped on every deploy, which would delete ' +
        'every family. Attach a volume to this service (RAILWAY_VOLUME_MOUNT_PATH is then set), or set DATA_DIR.',
    );
  }
  const trust = env.TRUST_PROXY?.trim().toLowerCase();
  return {
    port: port(env.PORT),
    host: env.HOST || '0.0.0.0',
    staticDir: resolve(root, env.STATIC_DIR || 'dist'),
    database: dataDir === ':memory:' ? dataDir : join(resolve(root, dataDir || 'data'), DATABASE_FILE),
    trustProxy: trust ? trust === '1' || trust === 'true' : onRailway,
    allowedOrigins: origins(env.ALLOWED_ORIGINS),
  };
}
