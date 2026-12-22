import { createRemoteJWKSet } from 'jose';
import type { Discovery } from './discovery.js';

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** The issuer's signing keys, one cached set per `jwks_uri` for the life of the isolate. */
export function jwksFor(d: Discovery): ReturnType<typeof createRemoteJWKSet> {
  let j = jwksCache.get(d.jwks_uri);
  if (!j) {
    j = createRemoteJWKSet(new URL(d.jwks_uri));
    jwksCache.set(d.jwks_uri, j);
  }
  return j;
}
