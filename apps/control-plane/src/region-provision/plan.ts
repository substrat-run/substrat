import { addDecimal, compareDecimal, fleetRegionCredentials, fleetRegionRegistration, mulDecimal, mulDivDecimal, z } from '@substrat-run/contracts';
import { RUN_LABEL, type CloudProvider, type FirewallReplies, type FirewallRule, type PriceList, type Resource, type ResourceKind, type ServerInterface, type UdpReplySources } from './provider.js';
import { NODE_BUNDLE_SHA256, NODE_BUNDLE_SHA256_WORDS, NODE_BUNDLE_VERSION, NODE_BUNDLE_VERSION_WORDS } from './node-bundle.js';

/** Two workerd nodes in one zone: the cluster needs no vote, so two are enough (#4642). */
export const REGION_NODES_DEFAULT = 2;
/**
 * The default server size, named here and nowhere else. It stays open until the bridge's memory run has
 * been done (#5274), and changes in this one place when it has.
 */
export const REGION_SERVER_PLAN_DEFAULT = '2xCPU-4GB';
export const REGION_DISK_GB_DEFAULT = 50;

/**
 * The items the provider's price API does not list, read by hand from its public pricing page: a private
 * network is free, and managed object storage bills its first 250 GiB increment as a monthly minimum. A
 * price list that names one of these wins over this table. Read again, and the date moved, when they change.
 */
export const PRICES_NOT_IN_THE_API = {
  source: "the provider's public pricing page",
  readOn: '2026-12-25',
  items: {
    'private-network': { per: 'hour', amount: '0' },
    'object-storage': { per: 'month', amount: '5' },
  },
} as const satisfies { source: string; readOn: string; items: PriceList['items'] };

/**
 * What the price API's figures are held to before anything is made: prices read by hand from the same
 * public pricing page, in EUR a month, tax excluded. A listed price more than `factor` times above or
 * below its entry here, or zero, is not a price this platform knows, and the run stops: it is how a
 * unit read wrong (units for cents, a month for an hour) shows, which the ceiling cannot see once the
 * figure reads low. A server plan with no entry is not known either. The page sells its 2-CPU 4-GB
 * machines at 15 to 26 a month by tier; the dearest is held, and which tier the API's `2xCPU-4GB` is
 * stays open until the first real call. Read again, and the date moved, when they change.
 */
export const PRICE_REFERENCE = {
  source: "the provider's public pricing page",
  readOn: '2026-12-25',
  currency: 'EUR',
  factor: '3',
  monthly: {
    'server:2xCPU-4GB': '26',
    ipv4: '3.47',
  } as Readonly<Record<string, string>>,
} as const;

/** A listed price that is not believed, with both figures a month: `reference` is absent when none was read. */
export interface PriceDoubt {
  readonly item: string;
  readonly listed: string;
  readonly reference?: string;
}

/** The plan's checked items whose listed price is zero, has no reference, or is more than the factor from it. */
export function priceDoubts(form: Pick<ProvisionForm, 'serverPlan'>, prices: PriceList, reference = PRICE_REFERENCE): PriceDoubt[] {
  const doubts: PriceDoubt[] = [];
  for (const item of [`server:${form.serverPlan}`, 'ipv4']) {
    const { lines } = priceLines('check', [{ item, quantity: 1 }], prices);
    if (lines.length === 0) continue; // unpriced: the plan refuses it in its own words
    const listed = lines[0]!.monthly;
    const known = prices.currency === reference.currency ? reference.monthly[item] : undefined;
    if (
      known === undefined ||
      compareDecimal(listed, '0') <= 0 ||
      compareDecimal(mulDecimal(listed, reference.factor), known) < 0 ||
      compareDecimal(listed, mulDecimal(known, reference.factor)) > 0
    ) {
      doubts.push({ item, listed, ...(known === undefined ? {} : { reference: known }) });
    }
  }
  return doubts;
}

/** A price doubt as a person reads it: both figures, the reference's date, and that nothing was made. */
export function doubtsInWords(doubts: readonly PriceDoubt[], currency: string, reference = PRICE_REFERENCE): string {
  const each = doubts.map((d) =>
    d.reference === undefined
      ? `${d.item} reads ${d.listed} ${currency} a month and has no price read by hand in ${reference.currency} to check it against`
      : `${d.item} reads ${d.listed} ${currency} a month against ${d.reference} ${reference.currency} read by hand on ${reference.readOn}`,
  );
  return `the price list is not believed: ${each.join('; ')} (more than ${reference.factor} times apart, or zero, is not known); nothing was made`;
}

export const completePrices = (list: PriceList): PriceList => ({ ...list, items: { ...PRICES_NOT_IN_THE_API.items, ...list.items } });

const shape = fleetRegionRegistration.shape;

/** What a staff member types. The token is not here: it goes to the provider's client and nowhere else. */
export const provisionForm = z
  .object({
    regionId: shape.id,
    zone: shape.zone,
    baseDomain: shape.baseDomain,
    nodes: z.number().int().min(2).max(8).default(REGION_NODES_DEFAULT),
    serverPlan: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/).default(REGION_SERVER_PLAN_DEFAULT),
    diskGb: z.number().int().min(10).max(2048).default(REGION_DISK_GB_DEFAULT),
    /** The most the region may cost a month, in the price list's currency, as the list states tax. */
    ceilingMonthly: z.string().regex(/^\d{1,9}(\.\d{1,2})?$/),
    /** The public half of the key the platform signs a region's releases with: the region's deployment. */
    deployPublicKey: fleetRegionCredentials.shape.publicKey,
    /**
     * The node bundle each server boots: its version and the sha256 of its object under `<prefix>/v1/deploy/`.
     * Optional in the shape, so a run stored before it existed still reads; the plan refuses without it
     * (`nodeBundleRefusals`). The trusted build that signs the bundle is what fills it; a person typing it is
     * the interim.
     */
    nodeBundle: z.object({ version: z.string(), sha256: z.string() }).strict().optional(),
  })
  .strict();
export type ProvisionForm = z.infer<typeof provisionForm>;

/** What a resource is billed as while it exists: price-list items and their quantities. */
export interface BillingLine {
  readonly item: string;
  readonly quantity: number;
}

/** The steps that start the nodes and confirm them; they make no provider item, so they cost nothing in the plan. */
export type NodeStartKind = 'bundle' | 'secrets' | 'ready';

export type StepKind = 'check' | Exclude<ResourceKind, 'disk'> | 'firewall' | NodeStartKind | 'register' | 'revoke';

/** One step of a run, in the order it runs. */
export interface PlannedStep {
  readonly key: string;
  readonly kind: StepKind;
  /** The step whose resource holds this one's (a bucket's storage, a key's user), or a firewall's server. */
  readonly parentKey?: string;
  readonly billing: readonly BillingLine[];
  readonly config: Readonly<Record<string, string | number>>;
}

/** The name a step's resource gets: the same on every try, so a lost answer can be found again. */
/** What every name a run gives begins with. A resource named so without the run's label is a look-alike: never the run's. */
export const runNamePrefix = (runId: string): string => `sr-${runId.toLowerCase()}-`;
export const resourceName = (runId: string, key: string): string => `${runNamePrefix(runId)}${key}`;
/** The name the provider gives a server's disk, from the server's: it carries the server's labels too. */
export const diskName = (serverName: string): string => `${serverName}-disk`;
/**
 * The prefix in the run's bucket that everything of the region lives under: the nodes' bucket address is
 * `s3://<bucket>/<prefix>`, and both users' policies reach inside it only.
 */
export const REGION_BUCKET_PREFIX = 'fleet';
/** Where the deploy puts each version (`<fleetPrefix>/deploy/...`): registered as the region's fleet prefix. */
export const REGION_FLEET_PREFIX = `${REGION_BUCKET_PREFIX}/v1`;

/** Whether a name is one this run gave: its prefix carries the run's id. */
export const namedByRun = (runId: string, name: string): boolean => name.startsWith(`sr-${runId.toLowerCase()}-`);

/**
 * At most this many utility interfaces: UpCloud's servers documentation says "All servers have a utility IP
 * address that cannot be removed". The node firewall applies to it and ends in an inbound drop.
 */
export const UTILITY_INTERFACES_MAX = 1;

/**
 * Undefined when a server's interfaces are what the run asked for: exactly one public IPv4 address, one
 * interface on the run's private network, and at most the utility one every server has. Otherwise what was
 * read, in words.
 */
/** How far into the private range the first node's address lies: the first addresses are the gateway's and the provider's. */
export const PRIVATE_ADDRESS_OFFSET = 10;

/**
 * Server `n`'s (1-based) private address: the range's first address plus `PRIVATE_ADDRESS_OFFSET` plus `n`, the same
 * on every attempt and every read, so nothing about it is stored. Undefined when the range does not hold it below
 * its last address.
 */
export function privateAddressOf(cidr: string, n: number): string | undefined {
  const range = cidrBounds(cidr);
  if (!range || !Number.isInteger(n) || n < 1) return undefined;
  const at = range.first + PRIVATE_ADDRESS_OFFSET + n;
  if (at >= range.last) return undefined;
  return [24, 16, 8, 0].map((shift) => Math.floor(at / 2 ** shift) % 256).join('.');
}

export function interfacesInWords(found: readonly ServerInterface[], networkId: string, privateAddress?: string): string | undefined {
  const of = (type: string) => found.filter((i) => i.type === type);
  const ipv4Only = (i: ServerInterface) => i.families.length > 0 && i.families.every((f) => f === 'IPv4');
  const [pub, priv, util] = [of('public'), of('private'), of('utility')];
  const fits = pub.length === 1 && pub[0]!.families.length === 1 && ipv4Only(pub[0]!)
    && priv.length === 1 && priv[0]!.network === networkId && ipv4Only(priv[0]!)
    && (privateAddress === undefined || (priv[0]!.addresses?.length === 1 && priv[0]!.addresses[0] === privateAddress))
    && util.length <= UTILITY_INTERFACES_MAX && util.every(ipv4Only)
    && pub.length + priv.length + util.length === found.length;
  if (fits) return undefined;
  const read = found.map((i) => `${i.type || 'no type'}${i.network ? ` on ${i.network}` : ''} (${i.addresses?.join(', ') || i.families.join(', ') || 'no address'})`).join('; ') || 'none';
  return `the server's interfaces read ${read}: the run asks for exactly one public IPv4 address, one on the run's private network ${networkId}${privateAddress ? ` at ${privateAddress}` : ''} and at most the one utility address every server has, so a person looks`;
}

/** A node's firewall: everything from the private network, nothing else in. Opening a port is not this PR's. */
export const NODE_FIREWALL: readonly FirewallRule[] = [
  { direction: 'in', action: 'accept', from: 'private-network' },
  { direction: 'out', action: 'accept' },
  { direction: 'in', action: 'drop' },
];

const serverBilling = (plan: string, diskGb: number): BillingLine[] => [
  { item: `server:${plan}`, quantity: 1 },
  { item: 'disk-gb', quantity: diskGb },
  { item: 'ipv4', quantity: 1 },
];

export function stepsOf(form: ProvisionForm): PlannedStep[] {
  const nodes = Array.from({ length: form.nodes }, (_, i) => i + 1);
  return [
    { key: 'check', kind: 'check', billing: [], config: {} },
    { key: 'storage', kind: 'storage', billing: [{ item: 'object-storage', quantity: 1 }], config: { zone: form.zone } },
    { key: 'bucket', kind: 'bucket', parentKey: 'storage', billing: [], config: {} },
    { key: 'user-nodes', kind: 'user', parentKey: 'storage', billing: [], config: { access: 'nodes' } },
    { key: 'user-deploy', kind: 'user', parentKey: 'storage', billing: [], config: { access: 'deploy' } },
    { key: 'key-nodes', kind: 'access-key', parentKey: 'user-nodes', billing: [], config: {} },
    { key: 'key-deploy', kind: 'access-key', parentKey: 'user-deploy', billing: [], config: {} },
    // The node bundle goes into the bucket with the deploy key, before any server: a node boots from it.
    { key: 'bundle', kind: 'bundle', parentKey: 'key-deploy', billing: [], config: {} },
    { key: 'network', kind: 'network', billing: [{ item: 'private-network', quantity: 1 }], config: { zone: form.zone } },
    ...nodes.map((n): PlannedStep => ({
      key: `server-${n}`,
      kind: 'server',
      parentKey: 'network',
      billing: serverBilling(form.serverPlan, form.diskGb),
      config: { zone: form.zone, plan: form.serverPlan, diskGb: form.diskGb },
    })),
    ...nodes.map((n): PlannedStep => ({ key: `firewall-${n}`, kind: 'firewall', parentKey: `server-${n}`, billing: [], config: {} })),
    // The nodes' secrets once every firewall is set and read back, then each node confirmed ready, then register.
    { key: 'secrets', kind: 'secrets', billing: [], config: {} },
    ...nodes.map((n): PlannedStep => ({ key: `ready-${n}`, kind: 'ready', parentKey: `server-${n}`, billing: [], config: {} })),
    { key: 'register', kind: 'register', billing: [], config: {} },
    { key: 'revoke', kind: 'revoke', billing: [], config: {} },
  ];
}

export interface PriceLine {
  readonly step: string;
  readonly item: string;
  readonly quantity: number;
  readonly hourly: string;
  readonly monthly: string;
}

/** The precision the money helpers keep: a rate finer than this would be rounded before it is multiplied. */
const EXACT_RATE = /^\d{1,12}(\.\d{1,6})?$/;

/**
 * Price billing lines from the list. An item the list does not price is returned, never counted as free; so
 * is one whose rate has more than six decimals, which the money helpers would round before multiplying.
 */
export function priceLines(step: string, billing: readonly BillingLine[], prices: PriceList): { lines: PriceLine[]; unpriced: string[] } {
  const list = completePrices(prices);
  const lines: PriceLine[] = [];
  const unpriced: string[] = [];
  for (const { item, quantity } of billing) {
    const price = list.items[item];
    if (!price || !EXACT_RATE.test(price.amount)) {
      unpriced.push(item);
      continue;
    }
    const amount = mulDecimal(String(quantity), price.amount);
    lines.push(
      price.per === 'hour'
        ? { step, item, quantity, hourly: amount, monthly: mulDecimal(String(list.hoursPerMonth), amount) }
        : { step, item, quantity, hourly: mulDivDecimal(amount, '1', list.hoursPerMonth), monthly: amount },
    );
  }
  return { lines, unpriced };
}

const sum = (values: readonly string[]): string => values.reduce((a, b) => addDecimal(a, b), '0');

export type Plan =
  | { readonly ok: false; readonly refused: 'unpriced'; readonly items: readonly string[] }
  | { readonly ok: false; readonly refused: 'live-run'; readonly runs: readonly string[] }
  | { readonly ok: false; readonly refused: 'price-doubt'; readonly doubts: readonly PriceDoubt[]; readonly currency: string }
  | { readonly ok: false; readonly refused: 'network'; readonly reasons: readonly string[] }
  | { readonly ok: false; readonly refused: 'node-bundle'; readonly reasons: readonly string[] }
  | {
      readonly ok: boolean;
      readonly refused?: 'over-ceiling';
      readonly steps: readonly PlannedStep[];
      readonly lines: readonly PriceLine[];
      readonly currency: string;
      readonly taxIncluded: boolean;
      readonly hourly: string;
      readonly monthly: string;
      /** What earlier stopped runs of this region still cost a month: counted against the ceiling too. */
      readonly earlierMonthly: string;
      readonly totalMonthly: string;
      readonly ceilingMonthly: string;
      /** What the plan cannot know before anything runs, in words: shown with it, so a person confirms knowing. */
      readonly unknown?: readonly string[];
      /** What the plan does that a person should know before confirming, in words. */
      readonly notes: readonly string[];
    };

/** What the provider says of itself that the plan cannot check: absent means not known. */
export interface ProviderFacts {
  readonly firewallReplies?: FirewallReplies;
  readonly udpReplySources?: UdpReplySources;
  /** The run's private network range, as CIDR, when the provider makes the network with one it is given. */
  readonly privateCidr?: string;
  /** Ranges the private network must not overlap: the provider's own networks on every server. */
  readonly reservedRanges?: readonly string[];
}

/** The private IPv4 ranges (RFC 1918): a node's private network lies wholly inside one of them. */
export const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'] as const;

/** A CIDR's first and last address as numbers; undefined when it is not one IPv4 CIDR with its host bits clear. */
export function cidrBounds(cidr: string): { readonly first: number; readonly last: number } | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr);
  if (!m) return undefined;
  const octets = m.slice(1, 5).map(Number);
  const bits = Number(m[5]);
  if (octets.some((o) => o > 255) || bits > 32) return undefined;
  const first = octets.reduce((a, o) => a * 256 + o, 0);
  const size = 2 ** (32 - bits);
  if (first % size !== 0) return undefined;
  return { first, last: first + size - 1 };
}

/** A node keeps time only from the provider's time servers: its first boot names them, and refuses to start without one. */
export const NO_TIME_SERVER =
  "the provider states no time server: a node's clock would drift past the 30 s the cluster allows. This provider cannot make a region until it states one; undo this run.";

/** Why the provider's network facts refuse a plan, in words: nothing when they hold. */
export function networkRefusals(facts: ProviderFacts): string[] {
  const out: string[] = [];
  if (facts.firewallReplies === 'tcp-only' && !hasUdpSources(facts.udpReplySources)) out.push(UDP_REPLIES_DROPPED);
  if (facts.privateCidr !== undefined) {
    const range = cidrBounds(facts.privateCidr);
    if (!range) out.push(`the private network range ${facts.privateCidr} is not one IPv4 range in CIDR form with its host bits clear`);
    else {
      const inside = PRIVATE_RANGES.some((r) => { const p = cidrBounds(r)!; return range.first >= p.first && range.last <= p.last; });
      if (!inside) out.push(`the private network range ${facts.privateCidr} does not lie inside ${PRIVATE_RANGES.join(', ')}`);
      for (const reserved of facts.reservedRanges ?? []) {
        const r = cidrBounds(reserved);
        if (!r || (range.first <= r.last && r.first <= range.last)) out.push(`the private network range ${facts.privateCidr} overlaps ${reserved}, which the provider's own network on every server uses`);
      }
    }
  }
  return out;
}

/** A provider's facts, as the plan and the firewall step read them. */
export const factsOf = (p: Pick<CloudProvider, 'firewallReplies' | 'udpReplySources' | 'privateCidr' | 'reservedRanges'>): ProviderFacts => ({
  ...(p.firewallReplies === undefined ? {} : { firewallReplies: p.firewallReplies }),
  ...(p.udpReplySources === undefined ? {} : { udpReplySources: p.udpReplySources }),
  ...(p.privateCidr === undefined ? {} : { privateCidr: p.privateCidr }),
  ...(p.reservedRanges === undefined ? {} : { reservedRanges: p.reservedRanges }),
});

export const FIREWALL_UNKNOWN =
  "whether the provider's firewall lets replies to a node's own outbound calls back in is not known: the node firewall ends in an inbound drop, so a node may be cut off from DNS, packages and the control link";
export const UDP_REPLIES_DROPPED =
  "the provider's firewall lets in replies to a node's own TCP connections only, and no resolver and NTP address is configured: the node firewall would drop DNS and NTP replies, so a node could not resolve names and its clock would drift past the 30 s the cluster allows";

/**
 * Said with every plan, since every server's disk is asked for encrypted and read back so before its firewall
 * goes on. upcloud.com/docs/products/block-storage/encryption-at-rest/: "Storage performance may be reduced by
 * approximately 10-20%", "Encryption cannot be enabled after creation", "offered free of charge".
 */
export const ENCRYPTED_AT_REST =
  "each server's disk is made encrypted at rest and read back so before its firewall goes on: free of charge, its storage up to about 10-20% slower, and it cannot be turned on later, only by a new encrypted copy";

/**
 * Said with every plan. developers.upcloud.com/1.3/8-servers/: "New servers are automatically started", and the
 * create takes `firewall: on` but no rules; rules go on after (11-firewall: "Please allow 1-2 minutes for the
 * firewall changes to take effect"). What an "on" firewall with no rules lets in is not documented.
 */
export const FIREWALL_WINDOW =
  "each server is created with no password or key, and with boot data holding public values only; that boot data loads the node's own firewall before anything of the node listens. Once the server has started, the firewall step sets the provider's rules and reads them back (they take effect 1-2 minutes after); from its first boot until then, whatever the stock image itself listens on may be reachable on its public and utility addresses. The region is registered, and a node handed a key, only after every server's rules have read back";

/**
 * A rule the operator keeps by hand. Each node reports the list of what its build runs (for example `schedules`), and the region reports
 * what every node runs. Nothing stops a node from joining with, or going back to, a build that runs less than the region has reported.
 */
export const BUILD_NEVER_LESS =
  "each node is known to the region by the name this run gives it, the one the registration writes for the region's nodes, and reports the list of what its build runs (for example schedules). Nothing stops a node from joining with, or going back to, a build that runs less than the region has reported. If a release that needs it is served, that node will not run that part. To go back, first move the releases that need it off the region";

const hasUdpSources = (s: UdpReplySources | undefined): s is UdpReplySources => !!s && s.resolvers.length > 0 && s.ntp.length > 0;

/**
 * What the plan cannot promise about a node's network, in words. Only a provider that says nothing of its
 * firewall leaves it unknown; a `tcp-only` one without UDP sources is refused (`networkRefusals`).
 */
export function firewallUnknowns(facts: ProviderFacts): string[] {
  return facts.firewallReplies === undefined ? [FIREWALL_UNKNOWN] : [];
}

/**
 * The local ports a node's outgoing UDP queries are sent from: Linux's default `ip_local_port_range`. The
 * node setup keeps that default; a reply to a query from any other port is dropped.
 */
export const NODE_EPHEMERAL_PORTS = { start: 32768, end: 60999 } as const;

/**
 * A node's firewall for this provider. A stateful one: `NODE_FIREWALL`. A `tcp-only` one also needs the UDP
 * replies a node waits for, each from its own address and source port only, and only to the node's ephemeral
 * ports, so a packet forged from port 53 or 123 reaches no listening port: the configured resolvers (53) and
 * NTP servers (123). Nothing else comes in from outside the private network, ICMP included.
 */
export function nodeFirewall(facts: ProviderFacts): readonly FirewallRule[] {
  if (facts.firewallReplies !== 'tcp-only' || !hasUdpSources(facts.udpReplySources)) return NODE_FIREWALL;
  const { resolvers, ntp } = facts.udpReplySources;
  const udp = (address: string, sourcePort: number): FirewallRule => ({ direction: 'in', action: 'accept', protocol: 'udp', from: { address }, sourcePort, toPorts: NODE_EPHEMERAL_PORTS });
  const [privateIn, ...rest] = NODE_FIREWALL;
  return [privateIn!, ...resolvers.map((a) => udp(a, 53)), ...ntp.map((a) => udp(a, 123)), ...rest];
}

/**
 * What the form lacks for a node to boot: the node bundle's version and sha256, as the node checks them.
 * Each server's first boot downloads that bundle and refuses any other bytes, so a run without it would
 * make servers that never become ready.
 */
export function nodeBundleRefusals(form: ProvisionForm): string[] {
  const b = form.nodeBundle;
  if (!b) return ['the form names no node bundle (its version and sha256): the servers would have nothing to boot'];
  const out: string[] = [];
  if (!NODE_BUNDLE_SHA256.test(b.sha256)) out.push(NODE_BUNDLE_SHA256_WORDS);
  if (!NODE_BUNDLE_VERSION.test(b.version)) out.push(NODE_BUNDLE_VERSION_WORDS);
  return out;
}

/**
 * Form in, ordered steps and price out. Refused while another run of the region is live (one at a time,
 * so two runs cannot each pass the ceiling), on any unpriced item, on a price `PRICE_REFERENCE` does not believe, and above the ceiling with what
 * earlier stopped runs still cost included.
 */
export function plan(form: ProvisionForm, prices: PriceList, earlierMonthly = '0', liveRuns: readonly string[] = [], facts: ProviderFacts = {}): Plan {
  if (liveRuns.length > 0) return { ok: false, refused: 'live-run', runs: liveRuns };
  const steps = stepsOf(form);
  const priced = steps.map((s) => priceLines(s.key, s.billing, prices));
  const unpriced = [...new Set(priced.flatMap((p) => p.unpriced))];
  if (unpriced.length > 0) return { ok: false, refused: 'unpriced', items: unpriced };
  const doubts = priceDoubts(form, prices);
  if (doubts.length > 0) return { ok: false, refused: 'price-doubt', doubts, currency: prices.currency };
  const reasons = networkRefusals(facts);
  if (facts.privateCidr !== undefined && cidrBounds(facts.privateCidr) && privateAddressOf(facts.privateCidr, form.nodes) === undefined) {
    reasons.push(`the private network range ${facts.privateCidr} holds too few addresses for ${form.nodes} nodes, each at its own address from the ${PRIVATE_ADDRESS_OFFSET + 1}th on`);
  }
  if (reasons.length > 0) return { ok: false, refused: 'network', reasons };
  const bundle = nodeBundleRefusals(form);
  if (bundle.length > 0) return { ok: false, refused: 'node-bundle', reasons: bundle };
  const lines = priced.flatMap((p) => p.lines);
  const monthly = sum(lines.map((l) => l.monthly));
  const totalMonthly = addDecimal(monthly, earlierMonthly);
  const over = compareDecimal(totalMonthly, form.ceilingMonthly) > 0;
  return {
    ok: !over,
    ...(over ? { refused: 'over-ceiling' as const } : {}),
    steps,
    lines,
    currency: prices.currency,
    taxIncluded: prices.taxIncluded,
    hourly: sum(lines.map((l) => l.hourly)),
    monthly,
    earlierMonthly,
    totalMonthly,
    ceilingMonthly: form.ceilingMonthly,
    ...(firewallUnknowns(facts).length === 0 ? {} : { unknown: firewallUnknowns(facts) }),
    notes: [ENCRYPTED_AT_REST, FIREWALL_WINDOW, BUILD_NEVER_LESS],
  };
}

/** An earlier run of the region, as its record holds it. */
export interface EarlierRun {
  readonly runId: string;
  readonly form: ProvisionForm;
  /** Its steps that may have made something no list shows yet (`stepOpen` when the plan was made): their cost is reserved. */
  readonly open?: readonly string[];
}

/**
 * What earlier runs still cost a month, from what the provider still holds that carries each run's label
 * AND a name the run gave: a server by its plan (or the run's), each disk by its size (attached or not),
 * a network, an object storage service. The kinds without a label cost nothing of their own. A step of the
 * run still open may have made something no list shows yet, and may also have made up to `UNCERTAIN_CAP`
 * copies under its name that a list does show: it counts the larger of its planned cost and everything
 * listed under its names together, so a hidden machine is never priced as nothing and two listed copies
 * never as one. An item the list does not price makes the answer unknown, never zero.
 */
/** What a resource is billed as while it exists: a server by its plan (the run's when not reported) and its IPv4, a disk by its size. */
export function billingOf(r: Resource, form: Pick<ProvisionForm, 'serverPlan' | 'diskGb'>): BillingLine[] {
  switch (r.kind) {
    case 'server': return [{ item: `server:${r.plan ?? form.serverPlan}`, quantity: 1 }, { item: 'ipv4', quantity: 1 }];
    case 'disk': return [{ item: 'disk-gb', quantity: r.sizeGb ?? form.diskGb }];
    case 'network': return [{ item: 'private-network', quantity: 1 }];
    case 'storage': return [{ item: 'object-storage', quantity: 1 }];
    default: return [];
  }
}

/**
 * What an undo leaves, in plain words with what it costs a month: each billed resource by name, the sum,
 * or that the sum is not known (prices unread or an item unpriced), never zero for want of a price.
 */
/** What one resource costs a month, when it is billed and every line of it is priced. */
export function monthlyOf(r: Resource, prices: PriceList | undefined, form: Pick<ProvisionForm, 'serverPlan' | 'diskGb'>): string | undefined {
  const billing = billingOf(r, form);
  if (!prices || billing.length === 0) return undefined;
  const p = priceLines(r.name, billing, prices);
  return p.unpriced.length > 0 ? undefined : sum(p.lines.map((l) => l.monthly));
}

export function leftInWords(
  left: readonly Resource[], prices: PriceList | undefined, form: Pick<ProvisionForm, 'serverPlan' | 'diskGb'>,
  /** Why something was kept, by its id: said beside its name. */
  reasons: ReadonlyMap<string, string> = new Map(),
): { words: string; monthly?: string; currency?: string } {
  // A kept backup has no price the run reads: it is named as one that may still cost money, and no sum is
  // given while one is kept, so the sum never reads low.
  const backups = left.filter((r) => r.kind === 'disk' && r.usage === 'backup');
  const rest = leftPriced(left.filter((r) => !backups.includes(r)), prices, form, reasons);
  if (backups.length === 0) return rest;
  const kept = `Kept backups, which may still cost money (their price is not read): ${backups.map((b) => b.name || b.id).join(', ')}.`;
  return alsoLeft(rest, kept);
}

/** The words for an undo that leaves nothing billed: written here alone, and only compared through {@link alsoLeft}. */
const NOTHING_BILLED = 'Nothing billed is left.';

/**
 * What is left with more said after it, and no sum: "nothing billed" never stands beside words that say something
 * may still cost money, and a sum is dropped because what is added is not in it.
 */
export function alsoLeft(left: { words: string }, more: string): { words: string } {
  return { words: left.words === NOTHING_BILLED ? more : `${left.words} ${more}` };
}

function leftPriced(
  left: readonly Resource[], prices: PriceList | undefined, form: Pick<ProvisionForm, 'serverPlan' | 'diskGb'>, reasons: ReadonlyMap<string, string>,
): { words: string; monthly?: string; currency?: string } {
  const billed = left.filter((r) => billingOf(r, form).length > 0);
  if (billed.length === 0) return { words: NOTHING_BILLED };
  const named = billed.map((r) => `${r.kind} ${r.name || r.id}${r.kind === 'server' ? ` (${r.plan ?? form.serverPlan})` : r.kind === 'disk' ? ` (${r.sizeGb ?? form.diskGb} GB)` : ''}${reasons.has(r.id) ? ` (${reasons.get(r.id)})` : ''}`).join(', ');
  if (!prices) return { words: `Left: ${named}. What it costs a month is not known: the price list could not be read.` };
  const priced = billed.map((r) => priceLines(r.name, billingOf(r, form), prices));
  const unpriced = [...new Set(priced.flatMap((p) => p.unpriced))];
  if (unpriced.length > 0) return { words: `Left: ${named}. What it costs a month is not known: the price list does not price ${unpriced.join(', ')}.` };
  const monthly = sum(priced.flatMap((p) => p.lines).map((l) => l.monthly));
  return { words: `Left: ${named}, ${monthly} ${prices.currency} a month${prices.taxIncluded ? '' : ' excl. tax'} until removed.`, monthly, currency: prices.currency };
}

export async function stillCosting(
  provider: CloudProvider,
  prices: PriceList,
  runs: readonly EarlierRun[],
): Promise<{ monthly: string } | { unpriced: readonly string[] }> {
  const lines: PriceLine[] = [];
  const unpriced: string[] = [];
  const priced = (step: string, billing: readonly BillingLine[]) => {
    const p = priceLines(step, billing, prices);
    unpriced.push(...p.unpriced);
    return p.lines;
  };
  type Listed = { name: string; billing: BillingLine[] };
  for (const run of runs) {
    const mine = async (kind: 'server' | 'disk' | 'network' | 'storage') =>
      (await provider.labelled(kind, run.runId)).filter((r) => r.labels[RUN_LABEL] === run.runId && namedByRun(run.runId, r.name));
    const listed: Listed[] = [
      ...(await mine('server')), ...(await mine('disk')), ...(await mine('network')), ...(await mine('storage')),
    ].map((r) => ({ name: r.name, billing: billingOf(r, run.form) }));
    const open = new Set(run.open ?? []);
    const claimed = new Set<Listed>();
    for (const step of stepsOf(run.form).filter((s) => open.has(s.key) && s.billing.length > 0)) {
      const name = resourceName(run.runId, step.key);
      const names = new Set([name, ...(step.kind === 'server' ? [diskName(name)] : [])]);
      const copies = listed.filter((l) => names.has(l.name));
      copies.forEach((c) => claimed.add(c));
      const planned = priced(name, step.billing);
      const found = copies.flatMap((c) => priced(c.name, c.billing));
      // Never lower than what may be running: the plan for what no list shows yet, every listed copy when more.
      lines.push(...(compareDecimal(sum(found.map((l) => l.monthly)), sum(planned.map((l) => l.monthly))) > 0 ? found : planned));
    }
    for (const item of listed) if (!claimed.has(item)) lines.push(...priced(item.name, item.billing));
  }
  return unpriced.length > 0 ? { unpriced: [...new Set(unpriced)] } : { monthly: sum(lines.map((l) => l.monthly)) };
}
