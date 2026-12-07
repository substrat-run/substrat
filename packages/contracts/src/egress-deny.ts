/**
 * The platform's egress deny list (broker RFC §8.1, Track D, #3476): the hosts no app may call, held
 * for every app and every version, a version with no declared surface included. It is the first rule
 * the gate judges (`judgeEgress`'s `platformDeny`), before the app's declared hosts and the tenant's
 * policy, so nothing an app declares and nothing a tenant allows can reach these.
 *
 * What is on it is what no public service lives at:
 * - the machine itself and the names reserved for private networks, the same suffixes a public read
 *   refuses (`publicReadRefusal`, D-86);
 * - the instance metadata services of the clouds, by name and by their fixed link-local addresses,
 *   since they hand out the credentials of whatever runs beside them;
 * - the platform's own domains, passed in by the deployment that holds them: an app reaches the
 *   platform through its own bindings, never as a stranger on the internet, as a public read never
 *   does (D-86).
 *
 * Hosts use the outbound grammar the gate matches with (`matchesOutboundHost`): an exact name, or
 * `*.example.com` for any name under it and never the apex, so each private suffix is listed both
 * ways where its apex is a name too. An address is matched as the URL spells its hostname, an IPv6
 * one in brackets.
 *
 * It denies names, not addresses. Every address literal is refused by a rule in the gate itself
 * (`judgeEgress`'s `isEgressAddressLiteral`), as a public read refuses one, since a list of strings
 * cannot hold it. A name that resolves to a private address still gets past both: that is DNS's
 * answer, which the gate never sees.
 *
 * Imports nothing, so a gate can bundle it without the rest of contracts
 * (`@substrat-run/contracts/egress-deny`). The gate is fed it: `defineEgressGate` given no list
 * builds this one from the platform's domains its deployment names (`SUBSTRAT_PLATFORM_DOMAINS`).
 * The gate itself is still bound nowhere.
 */

/** The private-network suffixes, as wildcards: what a public read refuses as a private name (D-86). */
const PRIVATE_NAMES: readonly string[] = [
  'localhost',
  '*.localhost',
  '*.local',
  '*.internal',
  '*.intranet',
  '*.home.arpa',
  '*.lan',
  '*.corp',
  '*.private',
];

/**
 * The cloud instance metadata services that a private suffix does not already cover: the single-label
 * names some clouds resolve, and the fixed addresses they answer on (link-local and the carrier-grade
 * one), in IPv4 and IPv6.
 */
const METADATA_SERVICES: readonly string[] = [
  'metadata',
  'instance-data',
  '169.254.169.254',
  '169.254.170.2',
  '169.254.169.123',
  '100.100.100.200',
  '[fd00:ec2::254]',
  '[fd00:ec2::23]',
];

/** The hosts no app may call, whatever the deployment: private names and metadata services. */
export const PLATFORM_EGRESS_DENY: readonly string[] = [...PRIVATE_NAMES, ...METADATA_SERVICES];

/**
 * The deny list a gate is given: {@link PLATFORM_EGRESS_DENY}, then each of the platform's own base
 * domains and every name under it. A domain is trimmed and lowercased, a leading `*.` or `.` and a
 * trailing dot are dropped (so `.example.net` or `*.example.net` still denies the domain rather than
 * making an entry that matches nothing), and an empty one (a trailing comma in a configured list) is
 * skipped. What is left is written as a URL writes its hostname, so an internationalized domain
 * configured in Unicode is denied in the ASCII (punycode) form the gate judges; one no URL can
 * carry names no host a call can reach, and is skipped.
 */
export function platformEgressDeny(platformDomains: readonly string[]): string[] {
  const own = platformDomains.flatMap((raw) => {
    const d = raw.trim().toLowerCase().replace(/^\*?\./, '').replace(/\.$/, '');
    if (d.length === 0) return [];
    try {
      return [new URL(`http://${d}`).hostname.replace(/\.$/, '')];
    } catch {
      return [];
    }
  });
  return [...PLATFORM_EGRESS_DENY, ...own.flatMap((d) => [d, `*.${d}`])];
}
