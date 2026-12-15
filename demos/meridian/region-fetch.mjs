// Inject only in Meridian's fleet bundle. The binding enforces the issuer's
// identity and endpoints on every call, including discovery and JWKS reads.
import { env } from 'cloudflare:workers';

export function fetch(input, init) {
  return env.ISSUER.fetch(input, init);
}
