// Moved verbatim from outbound-host.ts (#3476 M3), which re-exports it: this module imports
// nothing, so the egress gate (`./egress-gate`) bundles without zod.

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
