import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config.ts';

const ROOT = '/srv/repo';

describe('loadConfig', () => {
  it('has defaults for running locally', () => {
    expect(loadConfig({}, ROOT)).toEqual({
      port: 8080,
      host: '0.0.0.0',
      staticDir: '/srv/repo/dist',
      database: '/srv/repo/data/family-passes.db',
      trustProxy: false,
      allowedOrigins: [],
      requestsPerMinute: undefined,
      joinsPerMinute: undefined,
    });
  });

  it('reads the port, host and directories', () => {
    const config = loadConfig({ PORT: '3000', HOST: '127.0.0.1', STATIC_DIR: '/srv/site', DATA_DIR: '/var/lib/passes' }, ROOT);
    expect(config).toMatchObject({ port: 3000, host: '127.0.0.1', staticDir: '/srv/site', database: '/var/lib/passes/family-passes.db' });
    expect(loadConfig({ PORT: '0' }, ROOT).port).toBe(0);
  });

  it('takes relative directories from the repository root, not the working directory', () => {
    const config = loadConfig({ STATIC_DIR: 'dist-e2e', DATA_DIR: 'tmp/db' }, ROOT);
    expect(config.staticDir).toBe('/srv/repo/dist-e2e');
    expect(config.database).toBe('/srv/repo/tmp/db/family-passes.db');
  });

  it('refuses a port that is not one', () => {
    for (const PORT of ['http', '-1', '65536', '80.5', ' 80']) expect(() => loadConfig({ PORT }, ROOT)).toThrow(ConfigError);
  });

  it('keeps the database in memory when asked', () => {
    expect(loadConfig({ DATA_DIR: ':memory:' }, ROOT).database).toBe(':memory:');
    expect(loadConfig({ DATA_DIR: ':memory:', RAILWAY_ENVIRONMENT: 'production' }, ROOT).database).toBe(':memory:');
  });

  it('puts the database on the Railway volume', () => {
    const env = { RAILWAY_ENVIRONMENT: 'production', RAILWAY_PROJECT_ID: 'abc', RAILWAY_VOLUME_MOUNT_PATH: '/data' };
    expect(loadConfig(env, ROOT).database).toBe('/data/family-passes.db');
    expect(loadConfig({ ...env, DATA_DIR: '/elsewhere' }, ROOT).database).toBe('/elsewhere/family-passes.db');
  });

  it('refuses to start on Railway without a volume or DATA_DIR', () => {
    for (const env of [{ RAILWAY_ENVIRONMENT: 'production' }, { RAILWAY_PROJECT_ID: 'abc' }, { RAILWAY_PROJECT_ID: 'abc', DATA_DIR: '', RAILWAY_VOLUME_MOUNT_PATH: '' }]) {
      expect(() => loadConfig(env, ROOT)).toThrow(ConfigError);
      expect(() => loadConfig(env, ROOT)).toThrow(/volume/i);
    }
    expect(() => loadConfig({ RAILWAY_PROJECT_ID: 'abc', DATA_DIR: '/data' }, ROOT)).not.toThrow();
  });

  it('trusts the proxy on Railway, or when told to', () => {
    const railway = { RAILWAY_ENVIRONMENT: 'production', RAILWAY_VOLUME_MOUNT_PATH: '/data' };
    expect(loadConfig(railway, ROOT).trustProxy).toBe(true);
    expect(loadConfig({ ...railway, TRUST_PROXY: '0' }, ROOT).trustProxy).toBe(false);
    expect(loadConfig({ ...railway, TRUST_PROXY: 'false' }, ROOT).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: '1' }, ROOT).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: 'true' }, ROOT).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: '' }, ROOT).trustProxy).toBe(false);
  });

  it('reads the list of allowed origins', () => {
    const config = loadConfig({ ALLOWED_ORIGINS: 'https://a.example, http://localhost:5173/ HTTPS://B.example' }, ROOT);
    expect(config.allowedOrigins).toEqual(['https://a.example', 'http://localhost:5173', 'https://b.example']);
    expect(() => loadConfig({ ALLOWED_ORIGINS: 'a.example' }, ROOT)).toThrow(ConfigError);
  });

  it('takes rate limits from the environment, and refuses ones that are not counts', () => {
    const config = loadConfig({ RATE_LIMIT_REQUESTS: '5000', RATE_LIMIT_JOINS: '300' }, ROOT);
    expect([config.requestsPerMinute, config.joinsPerMinute]).toEqual([5000, 300]);
    expect(() => loadConfig({ RATE_LIMIT_REQUESTS: '0' }, ROOT)).toThrow(ConfigError);
    expect(() => loadConfig({ RATE_LIMIT_JOINS: 'lots' }, ROOT)).toThrow(ConfigError);
  });
});
