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

/**
 * Does a destination hostname match the vertical's declared outbound surface? One
 * implementation for every seam that answers the question — the egress worker enforcing
 * (apps/vertical-egress), the CLI predicting, a console rendering — so "allowed" cannot
 * mean different things at different layers. Exact entries match exactly; `*.` entries
 * match any subdomain depth but never the apex. Case-insensitive on the hostname side
 * (DNS is), strict on the declared side (the schema only admits lowercase).
 */
export function matchesOutboundHost(hostname: string, declared: readonly string[]): boolean {
  const h = hostname.toLowerCase();
  // `*.example.com` → suffix `.example.com`: the retained dot is the label boundary, so
  // the apex and any `evil-example.com` lookalike never match.
  return declared.some((d) => (d.startsWith('*.') ? h.endsWith(d.slice(1)) : h === d));
}
