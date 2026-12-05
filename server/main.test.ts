import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('..', import.meta.url));

/** Runs the real entry point until it exits; `ready` is called with each chunk of its output so far. */
function run(env: Record<string, string>, ready?: (output: string, stop: () => void) => void) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(RAILWAY_|DATA_DIR$|STATIC_DIR$|TRUST_PROXY$|ALLOWED_ORIGINS$)/.test(name)));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/main.ts'], { cwd: root, env: { ...inherited, ...env } });
  let output = '';
  const collect = (chunk: Buffer) => {
    output += chunk;
    ready?.(output, () => child.kill('SIGTERM'));
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  return new Promise<{ code: number | null; signal: string | null; output: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal, output }));
  });
}

describe('node server/main.ts', () => {
  it('starts, answers the health check and stops cleanly on SIGTERM', async () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    let health: unknown;
    let asked = false;
    const done = await run({ PORT: '0', HOST: '127.0.0.1', DATA_DIR: ':memory:' }, (output, stop) => {
      const port = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1];
      if (!port || asked) return;
      asked = true;
      fetch(`http://127.0.0.1:${port}/api/health`)
        .then((res) => res.json())
        .then((body) => (health = body))
        .finally(stop);
    });
    expect(health).toEqual({ ok: true, version });
    // It ended by itself after closing, rather than being killed by the signal.
    expect(done).toMatchObject({ code: 0, signal: null });
    expect(done.output).toMatch(/GET \/api\/health 200/);
    expect(done.output).not.toMatch(/Warning/);
  }, 20_000);

  it('refuses to start on Railway without a volume', async () => {
    const done = await run({ PORT: '0', RAILWAY_ENVIRONMENT: 'production' });
    expect(done.code).toBe(1);
    expect(done.output).toMatch(/Not starting: No volume is attached/);
    expect(done.output).not.toMatch(/listening/);
  }, 20_000);
});
