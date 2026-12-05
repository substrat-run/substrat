import { z } from 'zod';

/**
 * One declared outbound destination (#303, D-46): a lowercase hostname the vertical's
 * worker may `fetch()` directly, or a `*.`-prefixed wildcard matching any subdomain depth
 * (`*.googleapis.com` matches `oauth2.googleapis.com` and `a.b.googleapis.com`, never the
 * apex `googleapis.com` — declare the apex separately if it is called). Hostname only:
 * no scheme, no port, no path, no embedded wildcards. IDNs are declared in punycode,
 * because that is the hostname the runtime sees.
 */
export const outboundHost = z
  .string()
  .max(253)
  .regex(
    /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])?$/,
    'a lowercase hostname (api.example.com) or a *.-prefixed wildcard (*.example.com)',
  );
export type OutboundHost = z.infer<typeof outboundHost>;

// The matcher lives in a module that imports nothing (#3476 M3), so the egress gate can be bundled
// without zod; re-exported here, unchanged, for every caller that reads it from this path.
export { matchesOutboundHost } from './outbound-match.js';
