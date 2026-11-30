/* Small HTTP helpers shared by the API routes. */
import type http from 'node:http';
import zlib from 'node:zlib';

export class HttpError extends Error {
  /* `extra` is sent with the error, for the app to act on (for example needCode: a second factor is needed). */
  constructor(readonly status: number, message: string, readonly extra?: Record<string, unknown>) {
    super(message);
  }
}

export function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body: unknown) {
  const json = JSON.stringify(body);
  const headers: http.OutgoingHttpHeaders = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  if (json.length > 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
    headers['content-encoding'] = 'gzip';
    res.writeHead(status, headers);
    res.end(zlib.gzipSync(json));
  } else {
    res.writeHead(status, headers);
    res.end(json);
  }
}

export function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > max) {
        reject(new HttpError(413, 'That is too large.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function readBody(req: http.IncomingMessage, max = 5 * 1024 * 1024): Promise<any> {
  const buf = await readRaw(req, max);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw new HttpError(400, 'Invalid JSON.');
  }
}

/* Proxies in front of Mboux (TRUSTED_PROXIES, comma-separated addresses), whose X-Forwarded-For says who connected. */
const trusted = new Set(
  String(process.env.TRUSTED_PROXIES || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean),
);
const bare = (ip: string) => ip.replace(/^::ffff:/i, '');

/* The address of whoever made the request: the socket's, or, behind a trusted proxy, the one it adds to
   X-Forwarded-For (the last entry; anything before it came from the client and can't be believed). */
export function clientIp(req: http.IncomingMessage): string {
  const ip = bare(req.socket.remoteAddress || '');
  if (!trusted.has(ip)) return ip || 'unknown';
  const xff = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return bare(xff[xff.length - 1] || ip);
}

export function tokenOf(req: http.IncomingMessage, url: URL): string | undefined {
  const h = req.headers.authorization;
  if (h && h.startsWith('Bearer ')) return h.slice(7);
  return url.searchParams.get('token') ?? undefined;
}

/* Header-safe file name for downloads. */
export function contentDisposition(kind: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
