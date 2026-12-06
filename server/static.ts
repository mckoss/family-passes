// Serves the built site: the landing page at / and the app under /app/ (see the vite configs).

import { createReadStream, type Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const TEXT = '; charset=utf-8';
const TYPES: Record<string, string> = {
  '.html': `text/html${TEXT}`,
  '.js': `text/javascript${TEXT}`,
  '.mjs': `text/javascript${TEXT}`,
  '.css': `text/css${TEXT}`,
  '.json': `application/json${TEXT}`,
  '.map': `application/json${TEXT}`,
  '.webmanifest': `application/manifest+json${TEXT}`,
  '.txt': `text/plain${TEXT}`,
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  // Sent as the file it is, with no Content-Encoding: the OCR engine unpacks its language data itself.
  '.gz': 'application/gzip',
};

const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.map', '.webmanifest', '.txt', '.svg']);

/**
 * What the landing page and the app need and no more. The OCR engine runs WebAssembly in a worker,
 * and the scanner shows camera streams and blob/data images. Scripts must be files: an inline
 * <script> in either page would be blocked.
 * mckoss.com serves the shared analytics loader (mk.js), which loads the Umami tracker from
 * stats.mckoss.com and sends the visit count there.
 */
export const CONTENT_SECURITY_POLICY = [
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
].join('; ');

type Encoding = 'br' | 'gzip';

const compressors: Record<Encoding, (raw: Buffer) => Promise<Buffer>> = {
  // Best compression takes seconds on the multi-megabyte OCR scripts, so those get a quicker setting.
  br: (raw) =>
    promisify(brotliCompress)(raw, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: raw.length > 1 << 20 ? 5 : constants.BROTLI_MAX_QUALITY,
        [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    }),
  gzip: (raw) => promisify(gzip)(raw),
};

/** The best encoding the client's Accept-Encoding header allows, if any. */
export function pickEncoding(header: string | undefined): Encoding | null {
  const accepted = new Set<string>();
  for (const part of (header ?? '').toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map((s) => s.trim());
    const q = params.find((p) => p.startsWith('q='));
    if (q === undefined || Number(q.slice(2)) > 0) accepted.add(name);
  }
  return accepted.has('br') ? 'br' : accepted.has('gzip') ? 'gzip' : null;
}

/**
 * The decoded form of a request path, or null if it is not one this server will look up: it can't
 * be decoded, or has a NUL, a backslash, a `.` or `..` segment, or an empty segment (`//`, which
 * would also turn a redirect into one to another host).
 */
export function safePath(raw: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || /[\0\\]/.test(path)) return null;
  const segments = path.split('/').slice(1);
  const bad = (s: string, i: number) => s === '.' || s === '..' || (s === '' && i < segments.length - 1);
  return segments.some(bad) ? null : path;
}

/** Files with a content hash in their name never change; everything else is checked on each use. */
function cacheControl(path: string): string {
  return path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
}

function plain(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': TYPES['.txt'], 'Cache-Control': 'no-store', ...headers }).end(`${message}\n`);
}

const statOrNull = (path: string): Promise<Stats | null> => stat(path).catch(() => null);

/** A handler for everything that is not the API. `target` is the request's path and query, as sent. */
export function createStatic(root: string): (req: IncomingMessage, res: ServerResponse, target: string) => Promise<void> {
  // Compressed bodies by encoding and file, remade when the file changes. The build is a fixed set
  // of files, so this does not grow.
  const cache = new Map<string, { mtimeMs: number; body: Promise<Buffer> }>();

  function compressed(file: string, mtimeMs: number, encoding: Encoding): Promise<Buffer> {
    const key = `${encoding} ${file}`;
    const hit = cache.get(key);
    if (hit?.mtimeMs === mtimeMs) return hit.body;
    const body = readFile(file).then(compressors[encoding]);
    cache.set(key, { mtimeMs, body });
    body.catch(() => cache.delete(key));
    return body;
  }

  async function serve(req: IncomingMessage, res: ServerResponse, target: string): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const q = target.indexOf('?');
    const raw = q < 0 ? target : target.slice(0, q);
    const path = safePath(raw);
    if (path === null) return plain(res, 400, 'Bad request');

    let file = join(root, path);
    let info = await statOrNull(file);
    if (info?.isDirectory()) {
      if (!path.endsWith('/')) {
        return plain(res, 308, 'Moved', { Location: `${raw}/${q < 0 ? '' : target.slice(q)}` });
      }
      file = join(file, 'index.html');
      info = await statOrNull(file);
    }
    if (!info?.isFile()) {
      const built = (await statOrNull(root))?.isDirectory();
      return plain(res, 404, built ? 'Not found' : 'Not found: the app has not been built. Run `npm run build`.');
    }

    const ext = extname(file).toLowerCase();
    const etag = `W/"${info.size.toString(36)}-${Math.floor(info.mtimeMs).toString(36)}"`;
    res.setHeader('Content-Type', TYPES[ext] ?? 'application/octet-stream');
    res.setHeader('Cache-Control', cacheControl(path));
    res.setHeader('ETag', etag);
    if (ext === '.html') res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    if (COMPRESSIBLE.has(ext)) res.setHeader('Vary', 'Accept-Encoding');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304).end();
      return;
    }

    const encoding = COMPRESSIBLE.has(ext) ? pickEncoding(req.headers['accept-encoding']) : null;
    if (encoding) {
      const body = await compressed(file, info.mtimeMs, encoding);
      res.writeHead(200, { 'Content-Encoding': encoding, 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    } else {
      res.writeHead(200, { 'Content-Length': info.size });
      if (req.method === 'HEAD') res.end();
      else await pipeline(createReadStream(file), res);
    }
  }

  return async (req, res, target) => {
    try {
      await serve(req, res, target);
    } catch (err) {
      // Usually the client going away mid-file; nothing more can be sent on this response then.
      if (res.headersSent) res.destroy();
      else {
        console.error(err);
        plain(res, 500, 'Server error');
      }
    }
  };
}
