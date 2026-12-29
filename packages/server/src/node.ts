import type { IncomingMessage, ServerResponse } from 'node:http';

type Handler = (request: Request) => Promise<Response>;

const MAX_BODY_BYTES = 1_000_000;

class BodyTooLargeError extends Error {
  constructor() {
    super('Request body too large');
  }
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  // Body parsers (express.json) may have consumed the stream already.
  const parsed = (req as IncomingMessage & { body?: unknown }).body;
  if (Buffer.isBuffer(parsed)) return parsed;
  if (typeof parsed === 'string') return Buffer.from(parsed);
  if (parsed !== undefined && req.readableEnded) return Buffer.from(JSON.stringify(parsed));

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new BodyTooLargeError();
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * Adapts the Web handler to Node's http server and Express.
 *
 * Express: mount it BEFORE `express.json()`, or mount it on a path the JSON parser skips.
 * Webhook signatures are computed over the exact raw bytes, and a JSON parser destroys them.
 *
 *   app.use('/payments', toNodeListener(handler));
 */
export function toNodeListener(handler: Handler) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const protocol = (req.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http';
      const host = req.headers.host ?? 'localhost';
      // originalUrl keeps the mount prefix when used with app.use('/payments', ...)
      const path = (req as IncomingMessage & { originalUrl?: string }).originalUrl ?? req.url ?? '/';
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
        else if (value !== undefined) headers.set(key, value);
      }
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const init: RequestInit = { method: req.method ?? 'GET', headers };
      if (hasBody) init.body = new Uint8Array(await readBody(req));

      const response = await handler(new Request(`${protocol}://${host}${path}`, init));
      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      const tooLarge = error instanceof BodyTooLargeError;
      res.statusCode = tooLarge ? 413 : 500;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify(
          tooLarge
            ? { error: { code: 'payload_too_large', message: 'Request body too large' } }
            : { error: { code: 'internal_error', message: 'Internal error' } },
        ),
      );
    }
  };
}
