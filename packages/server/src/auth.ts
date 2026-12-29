import type { Principal } from './index.js';

type Verify = (secret: string, request: Request) => Principal | null | Promise<Principal | null>;

/**
 * `Authorization: Bearer <token>`. You supply `verify`, so the token can be a JWT,
 * an opaque session id, an OAuth access token: whatever your app uses.
 */
export function bearerAuth(verify: Verify) {
  return async (request: Request): Promise<Principal | null> => {
    const header = request.headers.get('authorization');
    const match = header?.match(/^Bearer\s+(.+)$/i);
    return match?.[1] ? verify(match[1], request) : null;
  };
}

/** A static or database-backed API key in a header (default `x-api-key`). */
export function apiKeyAuth(verify: Verify, headerName = 'x-api-key') {
  return async (request: Request): Promise<Principal | null> => {
    const key = request.headers.get(headerName);
    return key ? verify(key, request) : null;
  };
}
