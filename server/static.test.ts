import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { openStore } from './db.ts';
import { CONTENT_SECURITY_POLICY, pickEncoding, safePath } from './static.ts';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const SCRIPT = `console.log(${JSON.stringify('family passes '.repeat(400))});\n`;
const LANGUAGE_DATA = gzipSync('pretend language data');

/** The shape of a build: the landing page at the root and the app in app/. */
const SITE: Record<string, string | Buffer> = {
  'index.html': '<!doctype html><title>Family Passes</title><p>Landing page</p>\n',
  'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>\n',
  'assets/landing-Cq1x9a.css': 'body { margin: 0 }\n',
  'app/index.html': '<!doctype html><title>Family Passes app</title><p>The app</p>\n',
  'app/sw.js': 'self.skipWaiting();\n',
  'app/workbox-2ff6bd68.js': '// workbox\n',
  'app/manifest.webmanifest': '{"name":"Family Passes"}\n',
  'app/assets/index-MqjcOZ23.js': SCRIPT,
  'app/assets/data-9f8e7d.json': '{"a":1}\n',
  'app/icons/pwa-192.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  'app/icons/photo.webp': Buffer.from('RIFF'),
  'app/ocr/eng.traineddata.gz': LANGUAGE_DATA,
  'app/ocr/core.wasm': Buffer.from([0x00, 0x61, 0x73, 0x6d]),
  'app/notes.txt': 'notes\n',
  'app/unknown.bin': 'bytes\n',
};

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

let dir: string;
let port: number;
let stop: () => Promise<void>;

/** A request with the path exactly as given: fetch would tidy away the `..` these tests need to send. */
function get(path: string, headers: Record<string, string> = {}, method = 'GET', onPort = port): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: onPort, path, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function serve(staticDir: string): Promise<{ port: number; stop: () => Promise<void> }> {
  const store = openStore(':memory:');
  const server = createServer(createApp({ store, staticDir, version: '1.2.3' }).handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      store.close();
    },
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'family-passes-site-'));
  for (const [name, content] of Object.entries(SITE)) {
    const file = join(dir, 'site', name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  // Next to the site, where no request should reach.
  writeFileSync(join(dir, 'package.json'), '{"secret":true}\n');
  ({ port, stop } = await serve(join(dir, 'site')));
});

afterAll(async () => {
  await stop();
  rmSync(dir, { recursive: true, force: true });
});

describe('pages', () => {
  it('serves the landing page at / and the app at /app/', async () => {
    const landing = await get('/');
    expect(landing.status).toBe(200);
    expect(landing.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(landing.body.toString()).toBe(SITE['index.html']);
    expect((await get('/index.html')).body.toString()).toBe(SITE['index.html']);

    const app = await get('/app/');
    expect(app.status).toBe(200);
    expect(app.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(app.body.toString()).toBe(SITE['app/index.html']);
    expect((await get('/app/?source=pwa')).body.toString()).toBe(SITE['app/index.html']);
  });

  it('redirects a directory without its slash, keeping the query', async () => {
    const bare = await get('/app');
    expect(bare.status).toBe(308);
    expect(bare.headers.location).toBe('/app/');
    expect((await get('/app?source=pwa&x=1')).headers.location).toBe('/app/?source=pwa&x=1');
    expect((await get('/app/icons')).headers.location).toBe('/app/icons/');
    // A directory with no index.html is not listed.
    expect((await get('/app/icons/')).status).toBe(404);
  });

  it('never redirects to another host', async () => {
    for (const path of ['//app', '//example.com', '/%2Fapp', '/\\app', '//app/..']) {
      const res = await get(path);
      expect([path, res.status]).toEqual([path, 400]);
      expect(res.headers.location).toBeUndefined();
    }
  });

  it('answers a plain 404 for anything that is not a file, with or without an extension', async () => {
    for (const path of ['/missing', '/app/missing', '/app/join', '/app/assets/missing.js', '/missing.html', '/index.html/', '/app/sw.js/x']) {
      const res = await get(path);
      expect([path, res.status]).toEqual([path, 404]);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.body.toString()).toBe('Not found\n');
    }
  });

  it('sends the security headers, and the content security policy with pages', async () => {
    for (const path of ['/', '/app/', '/app/index.html']) {
      const { headers } = await get(path);
      expect(headers['x-content-type-options']).toBe('nosniff');
      expect(headers['referrer-policy']).toBe('no-referrer');
      expect(headers['content-security-policy']).toBe(CONTENT_SECURITY_POLICY);
    }
    const script = await get('/app/assets/index-MqjcOZ23.js');
    expect(script.headers['x-content-type-options']).toBe('nosniff');
    expect(script.headers['referrer-policy']).toBe('no-referrer');
    expect(script.headers['content-security-policy']).toBeUndefined();
    expect((await get('/missing')).headers['x-content-type-options']).toBe('nosniff');

    // What the app needs: WebAssembly in a worker for OCR, camera streams, blob and data images.
    for (const directive of [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval' https://mckoss.com https://stats.mckoss.com",
      "worker-src 'self' blob:",
      "img-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      "connect-src 'self' https://stats.mckoss.com",
      "media-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ]) {
      expect(CONTENT_SECURITY_POLICY.split('; ')).toContain(directive);
    }
  });
});

describe('content types', () => {
  it('match the file', async () => {
    const expected: Record<string, string> = {
      '/favicon.svg': 'image/svg+xml',
      '/assets/landing-Cq1x9a.css': 'text/css; charset=utf-8',
      '/app/sw.js': 'text/javascript; charset=utf-8',
      '/app/manifest.webmanifest': 'application/manifest+json; charset=utf-8',
      '/app/assets/data-9f8e7d.json': 'application/json; charset=utf-8',
      '/app/icons/pwa-192.png': 'image/png',
      '/app/icons/photo.webp': 'image/webp',
      '/app/ocr/eng.traineddata.gz': 'application/gzip',
      '/app/ocr/core.wasm': 'application/wasm',
      '/app/notes.txt': 'text/plain; charset=utf-8',
      '/app/unknown.bin': 'application/octet-stream',
    };
    for (const [path, type] of Object.entries(expected)) {
      const res = await get(path);
      expect([path, res.status, res.headers['content-type']]).toEqual([path, 200, type]);
    }
  });

  it('sends a .gz file as it is, not as a compressed response', async () => {
    const res = await get('/app/ocr/eng.traineddata.gz', { 'accept-encoding': 'gzip, br' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['content-length']).toBe(String(LANGUAGE_DATA.length));
    expect(res.body.equals(LANGUAGE_DATA)).toBe(true);
  });
});

describe('caching', () => {
  it('lets hashed files under assets/ be kept for good', async () => {
    for (const path of ['/assets/landing-Cq1x9a.css', '/app/assets/index-MqjcOZ23.js', '/app/assets/data-9f8e7d.json']) {
      expect([path, (await get(path)).headers['cache-control']]).toEqual([path, IMMUTABLE]);
    }
  });

  it('has everything else checked on each use', async () => {
    const paths = ['/', '/index.html', '/app/', '/app/index.html', '/app/sw.js', '/app/workbox-2ff6bd68.js', '/app/manifest.webmanifest', '/favicon.svg', '/app/icons/pwa-192.png', '/app/ocr/eng.traineddata.gz', '/app/ocr/core.wasm'];
    for (const path of paths) {
      const { headers } = await get(path);
      expect([path, headers['cache-control']]).toEqual([path, 'no-cache']);
      expect(headers.etag).toMatch(/^W\/"[0-9a-z]+-[0-9a-z]+"$/);
    }
  });

  it('answers 304 when the copy the client has is current', async () => {
    const first = await get('/app/sw.js');
    const again = await get('/app/sw.js', { 'if-none-match': String(first.headers.etag) });
    expect(again.status).toBe(304);
    expect(again.body).toHaveLength(0);
    expect(again.headers['cache-control']).toBe('no-cache');

    const file = join(dir, 'site', 'app', 'sw.js');
    writeFileSync(file, 'self.skipWaiting(); // changed\n');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    const changed = await get('/app/sw.js', { 'if-none-match': String(first.headers.etag) });
    expect(changed.status).toBe(200);
    expect(changed.headers.etag).not.toBe(first.headers.etag);
    expect(changed.body.toString()).toContain('changed');
  });
});

describe('paths', () => {
  it('cannot reach outside the site', async () => {
    const attempts = [
      '/../package.json',
      '/app/../../package.json',
      '/%2e%2e/package.json',
      '/%2E%2E%2Fpackage.json',
      '/..%2fpackage.json',
      '/app/%2e%2e/%2e%2e/package.json',
      '/..\\package.json',
      '/%2e%2e%5cpackage.json',
      '/./index.html',
      '/app/./index.html',
      '/index.html%00.png',
      '/%00',
      '/%zz',
      '/%c0%ae%c0%ae/package.json',
    ];
    for (const path of attempts) {
      const res = await get(path);
      expect([path, res.status]).toEqual([path, 400]);
      expect(res.body.toString()).not.toContain('secret');
    }
    // Sanity: the file is really there, one level up.
    expect((await get('/package.json')).status).toBe(404);
  });

  it('are decoded', async () => {
    expect((await get('/app/%6Eotes.txt')).body.toString()).toBe('notes\n');
    expect((await get('/app/notes%2Etxt')).status).toBe(200);
  });

  it('are checked by safePath', () => {
    expect(safePath('/')).toBe('/');
    expect(safePath('/app/')).toBe('/app/');
    expect(safePath('/app/assets/a%20b.js')).toBe('/app/assets/a b.js');
    expect(safePath('/a..b/...')).toBe('/a..b/...');
    for (const path of ['', 'app', '/..', '/.', '/a/../b', '/a//b', '//', '/a%2F..%2Fb', '/a\\b', '/a%00', '/%']) {
      expect([path, safePath(path)]).toEqual([path, null]);
    }
  });
});

describe('methods', () => {
  it('HEAD gets the headers without the body', async () => {
    const full = await get('/app/sw.js');
    const head = await get('/app/sw.js', {}, 'HEAD');
    expect(head.status).toBe(200);
    expect(head.body).toHaveLength(0);
    expect(head.headers['content-length']).toBe(String(full.body.length));
    expect(head.headers['content-type']).toBe(full.headers['content-type']);
    expect(head.headers.etag).toBe(full.headers.etag);

    const compressed = await get('/app/assets/index-MqjcOZ23.js', { 'accept-encoding': 'br' }, 'HEAD');
    expect(compressed.body).toHaveLength(0);
    expect(compressed.headers['content-encoding']).toBe('br');
    expect(Number(compressed.headers['content-length'])).toBeLessThan(SCRIPT.length);
    expect((await get('/app', {}, 'HEAD')).status).toBe(308);
    expect((await get('/missing', {}, 'HEAD')).status).toBe(404);
  });

  it('anything else is refused', async () => {
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await get('/app/', {}, method);
      expect([method, res.status]).toEqual([method, 405]);
      expect(res.headers.allow).toBe('GET, HEAD');
    }
  });
});

describe('compression', () => {
  it('uses brotli or gzip when the client accepts it', async () => {
    const path = '/app/assets/index-MqjcOZ23.js';
    const plain = await get(path);
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.headers.vary).toBe('Accept-Encoding');
    expect(plain.body.toString()).toBe(SCRIPT);

    const br = await get(path, { 'accept-encoding': 'gzip, deflate, br' });
    expect(br.headers['content-encoding']).toBe('br');
    expect(br.headers.vary).toBe('Accept-Encoding');
    expect(br.headers['content-length']).toBe(String(br.body.length));
    expect(br.body.length).toBeLessThan(SCRIPT.length / 10);
    expect(brotliDecompressSync(br.body).toString()).toBe(SCRIPT);
    expect(br.headers['cache-control']).toBe(IMMUTABLE);

    const gz = await get(path, { 'accept-encoding': 'gzip, br;q=0' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(gz.body).toString()).toBe(SCRIPT);

    // The second answer comes from the cache and is the same.
    expect((await get(path, { 'accept-encoding': 'br' })).body.equals(br.body)).toBe(true);
  });

  it('applies to pages, and follows the file when it changes', async () => {
    const page = await get('/', { 'accept-encoding': 'br' });
    expect(page.headers['content-encoding']).toBe('br');
    expect(brotliDecompressSync(page.body).toString()).toBe(SITE['index.html']);

    const file = join(dir, 'site', 'app', 'notes.txt');
    expect(gunzipSync((await get('/app/notes.txt', { 'accept-encoding': 'gzip' })).body).toString()).toBe('notes\n');
    writeFileSync(file, 'new notes\n');
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(gunzipSync((await get('/app/notes.txt', { 'accept-encoding': 'gzip' })).body).toString()).toBe('new notes\n');
  });

  it('leaves images and other binary files alone', async () => {
    for (const path of ['/app/icons/pwa-192.png', '/app/ocr/core.wasm', '/app/icons/photo.webp']) {
      const res = await get(path, { 'accept-encoding': 'br, gzip' });
      expect([path, res.headers['content-encoding'], res.headers.vary]).toEqual([path, undefined, undefined]);
    }
  });

  it('reads Accept-Encoding', () => {
    expect(pickEncoding(undefined)).toBeNull();
    expect(pickEncoding('')).toBeNull();
    expect(pickEncoding('identity')).toBeNull();
    expect(pickEncoding('gzip')).toBe('gzip');
    expect(pickEncoding('GZIP, deflate')).toBe('gzip');
    expect(pickEncoding('gzip, deflate, br, zstd')).toBe('br');
    expect(pickEncoding('br;q=0, gzip;q=0.5')).toBe('gzip');
    expect(pickEncoding('br; q=0.0, gzip; q=0')).toBeNull();
  });
});

describe('without a build', () => {
  it('says so on every page, while the API still works', async () => {
    const unbuilt = await serve(join(dir, 'no-such-directory'));
    try {
      for (const path of ['/', '/app/', '/app/assets/index.js']) {
        const res = await get(path, {}, 'GET', unbuilt.port);
        expect([path, res.status]).toEqual([path, 404]);
        expect(res.body.toString()).toMatch(/has not been built/);
      }
      const health = await get('/api/health', {}, 'GET', unbuilt.port);
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body.toString())).toEqual({ ok: true, version: '1.2.3' });
    } finally {
      await unbuilt.stop();
    }
  });

  it('keeps /api paths out of the site', async () => {
    const res = await get('/api/index.html');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toBe('application/json');
    expect(JSON.parse(res.body.toString()).error.code).toBe('not_found');
  });
});
