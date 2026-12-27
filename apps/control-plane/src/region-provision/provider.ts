/**
 * The calls a region's provisioning run makes of a cloud provider (#4646), behind one interface, shaped
 * by what the provider's API offers: the provider's client implements it in a later PR, the tests' fake
 * implements it now. Nothing here calls a provider, holds a key or costs anything.
 *
 * Only some kinds take labels: a server, its disk, a private network and an object storage service. Those
 * carry the run's label (`RUN_LABEL` = the run's id) and are found by it, together with the name the run
 * gave them. The rest have no label, and are found through what holds them: a bucket and a user by their
 * name inside the object storage service the run made, an access key (which has no name either) by its id
 * under its user. A disk is also listed under the server it is attached to, which is how a disk that is
 * not ours is seen before its server is removed.
 * Firewall rules are not a resource at all: they are a server's whole list, replaced in one call.
 */
export const RUN_LABEL = 'substrat-run';

export type LabelledKind = 'network' | 'server' | 'disk' | 'storage';
export type ChildKind = 'bucket' | 'user' | 'access-key' | 'disk';
export type ResourceKind = LabelledKind | ChildKind;
export const LABELLED_KINDS: readonly LabelledKind[] = ['network', 'server', 'disk', 'storage'];

export interface Resource {
  readonly kind: ResourceKind;
  readonly id: string;
  /** The name it was given; an access key has none (''). */
  readonly name: string;
  /** A labelled kind's labels; `{}` for a kind that takes none. */
  readonly labels: Readonly<Record<string, string>>;
  /** What holds it: a bucket's and a user's storage, a key's user, a disk's server, a server's network. */
  readonly parent?: string;
  /** Object storage's `https://` endpoint, where the region's bucket is reached. */
  readonly endpoint?: string;
  /** Object storage's region, as its S3 requests are signed for. */
  readonly region?: string;
  /** A server's plan, as the provider reports it. */
  readonly plan?: string;
  /** A disk's size in GB. */
  readonly sizeGb?: number;
  /**
   * A server's create only: the disks made with it, by id, as the create's answer names them. The run notes
   * them, and its undo removes them with the server whatever labels a later list shows on them.
   */
  readonly disks?: readonly string[];
  /** A disk read on its own (`diskOf`): `disk` for a plain disk, `backup` for a backup, `other` for a template or a cdrom. */
  readonly usage?: 'disk' | 'backup' | 'other';
  /** A disk read on its own: whether it is encrypted at rest; undefined when the read did not say. */
  readonly encrypted?: boolean;
  /** A disk read on its own: the ids of its backups, which no undo deletes; undefined when the read did not say. */
  readonly backups?: readonly string[];
}

export interface ResourceSpec {
  readonly kind: Exclude<ResourceKind, 'disk'>;
  /** The run's name for it; an access key takes none (''). */
  readonly name: string;
  /** Only a labelled kind takes them. */
  readonly labels?: Readonly<Record<string, string>>;
  readonly parent?: string;
  /** What the provider needs beyond the name: a server's zone, plan, disk and network, a user's access and `bucket`, the one bucket its keys may reach (a client refuses a user without it). */
  readonly config: Readonly<Record<string, string | number>>;
  /**
   * A server's first-boot script (cloud-init `user_data`), opaque here: the node setup writes it, the run only
   * carries it. It may hold a one-time token, so it is never logged or kept in a record, and it is never the
   * region's secret itself. A provider's metadata service may serve it to every process on the server for
   * its whole life, so a token in it must be single-use, short-lived and spent at first boot. Only a server takes it, at most the client's `userDataMaxBytes`; the guard refuses
   * anything else before the provider is asked.
   */
  readonly userData?: string;
}

export interface FirewallRule {
  readonly direction: 'in' | 'out';
  readonly action: 'accept' | 'drop';
  readonly protocol?: 'tcp' | 'udp' | 'icmp';
  /** Accept only from the region's private network, or from one IPv4 address. */
  readonly from?: 'private-network' | { readonly address: string };
  /** Accept only packets sent from this port (a reply from a resolver comes from port 53). */
  readonly sourcePort?: number;
  /** Accept only packets to these local ports (the node's ephemeral range, where a reply is awaited). */
  readonly toPorts?: { readonly start: number; readonly end: number };
}

/** One network interface of a server, as a read shows it. */
export interface ServerInterface {
  readonly type: string;
  /** The network it is on, when the read names one. */
  readonly network?: string;
  /** The address families of its addresses, one entry per address. */
  readonly families: readonly string[];
  /** Its addresses, one entry per address, when the read names them. */
  readonly addresses?: readonly string[];
}

/**
 * What a server's firewall lets back in without a rule: `all` replies (stateful), or only replies to the
 * server's own TCP connections (stateless, so a UDP reply such as DNS or NTP needs its own inbound rule).
 */
export type FirewallReplies = 'all' | 'tcp-only';

/**
 * A price list as the provider states it. `taxIncluded` is the list's own statement; a `month` price is a
 * monthly minimum, an `hour` price is charged by the hour. `hoursPerMonth` is the provider's month, so a
 * monthly figure is the one its bill shows.
 */
export interface PriceList {
  readonly currency: string;
  readonly taxIncluded: boolean;
  readonly hoursPerMonth: number;
  readonly items: Readonly<Record<string, { readonly per: 'hour' | 'month'; readonly amount: string }>>;
}

/**
 * A list as a client answers it. The run reads a name missing from a list as proof it is absent: three such
 * lists settle a step, which then creates again, and an undo revokes the token. So `complete` is true only
 * when the client walked every page the provider has; a client that stopped early (a page cap, a truncated
 * answer, a paging mark it does not know) says false, and a page that failed is a throw. The guard refuses an
 * answer that is not complete, so the run meets it as a failed list, never as an absence.
 */
export interface Listing {
  readonly items: readonly Resource[];
  readonly complete: boolean;
}

/**
 * What a bucket holds, as its own S3 listing shows it: any object (key names only), any upload begun and not
 * finished (its parts are stored and billed until it is aborted), and its versioning state. `off` is only a
 * bucket where versioning was never turned on: once on, old versions and delete markers stay under keys a
 * plain listing does not show, so `suspended` holds them as `enabled` does.
 */
export interface BucketHolds {
  readonly objects: boolean;
  readonly uploads: boolean;
  readonly versioning: 'off' | 'enabled' | 'suspended';
}

/** One page of a provider's list, and the mark that asks for the next; no mark (or an empty one) is the last page. */
export interface Page {
  readonly items: readonly Resource[];
  readonly next?: string;
}

/** The most pages a client walks for one list before it answers what it has, marked not complete. */
export const LIST_PAGES_MAX = 100;

/**
 * The walk every client makes over a provider's pages: on to the next mark until a page names none, an
 * empty page with a mark included. A mark seen before is a throw (the provider is going round), a page
 * that fails is a throw, and more than `maxPages` pages answer what was read, not complete.
 */
export async function walkPages(fetchPage: (mark: string | undefined) => Promise<Page>, maxPages = LIST_PAGES_MAX): Promise<Listing> {
  const items: Resource[] = [];
  const marks = new Set<string>();
  let mark: string | undefined;
  for (let n = 0; n < maxPages; n++) {
    const page = await fetchPage(mark);
    items.push(...page.items);
    if (!page.next) return { items, complete: true };
    if (marks.has(page.next)) throw new ProviderError('repeated-page-mark');
    marks.add(page.next);
    mark = page.next;
  }
  return { items, complete: false };
}

/** Set only by `guardedProvider`: a `CloudProvider` cannot be written by hand, so the run never meets an unguarded client. */
const GUARDED: unique symbol = Symbol('guarded provider');

/**
 * What a provider's client implements. The run is handed it only through `guardedProvider`. Its lists walk
 * pages with `walkPages`, and it passes `providerClientContractSuite` (test/provider-client-contract.ts)
 * over its own wire format before it is wired in.
 */
export interface ProviderClient extends Omit<CloudProvider, 'labelled' | 'lookAlikes' | 'children' | typeof GUARDED> {
  /** The most `user_data` the provider takes for one server, in UTF-8 bytes. */
  readonly userDataMaxBytes: number;
  /** A labelled kind's resources carrying `RUN_LABEL` = `runId`, every page. Where the provider's list cannot filter by label, the client does. */
  labelled(kind: LabelledKind, runId: string): Promise<Listing>;
  /**
   * A labelled kind's resources named as the run names its own (`runNamePrefix`) that do not carry
   * `RUN_LABEL` = `runId`, every page, walked without the provider's label filter, which would hide them.
   */
  lookAlikes(kind: LabelledKind, runId: string): Promise<Listing>;
  /** What one resource holds, every page: a storage's buckets or users, a user's access keys, the disks attached to a server. */
  children(kind: ChildKind, parent: string): Promise<Listing>;
}

/** The provider as the run sees it, made by `guardedProvider`: a list it answers is every page there is. */
export interface CloudProvider {
  readonly [GUARDED]: true;
  /** The provider's name as the fleet registry records it: a label. */
  readonly id: string;
  prices(zone: string): Promise<PriceList>;
  /** A labelled kind's resources carrying `RUN_LABEL` = `runId`, all of them, or a throw. */
  labelled(kind: LabelledKind, runId: string): Promise<readonly Resource[]>;
  /**
   * Resources named as the run names its own but without its label, all of them, or a throw. A look-alike
   * is never the run's: the run does not create beside one, and an undo names it and never removes it.
   */
  lookAlikes(kind: LabelledKind, runId: string): Promise<readonly Resource[]>;
  /** What one resource holds, all of it, or a throw. */
  children(kind: ChildKind, parent: string): Promise<readonly Resource[]>;
  /**
   * An access key's secret is in the answer to its create and nowhere else, ever. A built client aborts
   * its request after `CREATE_TIMEOUT_MS`: a create must not land after a step has settled (`UNCERTAIN_SETTLE`).
   */
  create(spec: ResourceSpec): Promise<Resource & { readonly secret?: string }>;
  /** Replace a server's firewall rules with these, as one list: repeating it changes nothing. */
  setFirewall(serverId: string, rules: readonly FirewallRule[]): Promise<void>;
  /**
   * Whether a read of the server's firewall shows exactly `rules`, in order. The firewall step is done on this
   * read, not on the set's answer. A read shows the rules; when they take effect is the provider's (UpCloud:
   * "Please allow 1-2 minutes for the firewall changes to take effect").
   */
  firewallReads(serverId: string, rules: readonly FirewallRule[]): Promise<boolean>;
  /** A server's network interfaces, read: what the run checks before its firewall goes on. */
  interfacesOf(serverId: string): Promise<readonly ServerInterface[]>;
  /**
   * The ids of every server attached to a private network, whatever their labels, read from the network itself;
   * undefined once the network is gone (404). What an undo reads before it removes the network.
   */
  serversOn(networkId: string): Promise<readonly string[] | undefined>;
  /**
   * Stop a server; resolves once it is stopped. A server already stopped, still stopping, or gone resolves too,
   * so an undo that stopped a server and failed to remove it finishes on its next try. A server's disk is
   * created with the server's labels.
   */
  stopServer(id: string): Promise<void>;
  /**
   * Remove one resource, never forced. A server (stopped first) goes WITHOUT its disks, which stay, detached,
   * until removed by their own call; a disk goes without its backups; a user goes with its keys. A bucket that
   * holds an object is refused (`not-empty`), and so is an object storage service that holds any bucket or
   * user: the undo removes those first, by their own calls. Nothing that holds data is ever deleted with it.
   * A target already gone (a 404 on its own delete) is done, so a retried removal finishes.
   */
  remove(kind: ResourceKind, id: string): Promise<void>;
  /**
   * How many objects a bucket holds, by the id `children('bucket', …)` gave, read from the provider (no storage
   * key needed). `Infinity` when the provider does not say: a count not known is never read as empty. A count
   * and a removal are two calls, so the removal's own refusal (`not-empty`) stays the last word.
   */
  objectCount(bucketId: string): Promise<number>;
  /**
   * What `bucket` in `storage` holds, read with its own S3 listing (signed for the storage's `endpoint` and
   * `region`) under an access key of a user whose policy lists the whole bucket: the run's deploy user, never a
   * node's. The key's secret is used for these reads and kept nowhere. A refusal or an answer not understood throws.
   */
  bucketHolds(storage: Resource, bucket: string, key: { readonly id: string; readonly secret: string }): Promise<BucketHolds>;
  /** Revoke the token the client was made with, or say it can only expire. */
  revokeToken(): Promise<'revoked' | 'expires'>;
  /** The provider account the token belongs to, as the provider names it: the same for every token of one account. */
  account(): Promise<string>;
  /** One storage read by id, right before an undo deletes it: its title, size, attachment and `usage`; undefined once it is gone (404). */
  diskOf(id: string): Promise<Resource | undefined>;
  /** A server, network or object storage read by its id, whatever its labels say; undefined once it is gone (404). */
  readById(kind: 'server' | 'network' | 'storage', id: string): Promise<Resource | undefined>;
  /** A user read by its name under its storage's id, whatever a list shows; undefined once it (or the storage) is gone (404). */
  userOf(storageId: string, name: string): Promise<Resource | undefined>;
  /**
   * What a user's keys reach, read from the provider's policies on it, one entry per policy: a policy that is
   * exactly a reach the run gives reads as its `reachName`; any other reads as the buckets it names ('*' for
   * every bucket). A read, never a guess.
   */
  reachOf(userId: string): Promise<readonly string[]>;
  /**
   * Make a user reach exactly `reach`, converging: what a create already did (a policy made, attached) is
   * found and kept, so repeating it changes nothing. A step is done on the read (`reachOf`) after it.
   */
  grantReach(userId: string, reach: Reach): Promise<void>;
  /**
   * What the provider's server firewall lets back in without a rule. Absent while not known: the plan then
   * says so, since the node firewall ends in an inbound drop.
   */
  readonly firewallReplies?: FirewallReplies;
  /** Where a node's UDP replies come from, configured: with a `tcp-only` firewall, only these are let in. */
  readonly udpReplySources?: UdpReplySources;
  /** The private network range the provider makes the run's network with, configured. */
  readonly privateCidr?: string;
  /** Ranges the provider uses on every server, which the private network must not overlap. */
  readonly reservedRanges?: readonly string[];
}

/**
 * What a user's keys may do, inside one prefix of one bucket. `nodes`: read, write and delete under `prefix`,
 * except `<prefix>/v1/deploy/`, which it may only read. `deploy`: read and write under `<prefix>/v1/deploy/`
 * only, where a deploy puts each version.
 */
export interface Reach {
  readonly bucket: string;
  readonly prefix: string;
  /** `inspect`: the bucket's key names, unfinished uploads and versioning state, and no object: only the user an undo makes to list it. */
  readonly access: 'nodes' | 'deploy' | 'inspect';
}

/** A reach as a read gives it back: the one string the step compares. */
export const reachName = (r: Reach): string => `${r.bucket}/${r.prefix}:${r.access}`;

/** The resolvers (replies from port 53) and NTP servers (from port 123) a node uses, as IPv4 addresses. */
export interface UdpReplySources {
  readonly resolvers: readonly string[];
  readonly ntp: readonly string[];
}

/**
 * A provider's failure, as a short code (`http-409`, `timeout`, `unauthorized`) and nothing else: no
 * provider text, no cause. A provider's own words could hold the token or a secret, and are never kept.
 */
export class ProviderError extends Error {
  override name = 'ProviderError';
  constructor(readonly code: string) {
    super(`the provider answered ${code}`);
  }
}

const SAFE_CODE = /^[a-z0-9-]{1,40}$/;
const codeOf = (error: unknown): string =>
  error instanceof ProviderError && SAFE_CODE.test(error.code) ? error.code : 'failed';

/**
 * The base64 runs that hold `secret` whatever precedes it (a Basic credential is `base64(user:token)`):
 * one per byte alignment, keeping only the characters no neighbouring byte can change.
 */
function base64Forms(secret: string): string[] {
  const forms: string[] = [];
  for (let pad = 0; pad < 3; pad++) {
    let encoded: string;
    try {
      encoded = btoa('x'.repeat(pad) + secret);
    } catch {
      return forms; // not Latin-1: no base64 form of it is sent either
    }
    const bits = 8 * (pad + secret.length);
    forms.push(encoded.slice(Math.ceil((8 * pad) / 6), Math.floor((bits - 6) / 6) + 1));
  }
  return forms;
}

const formsOf = (secret: string): string[] => [secret, ...base64Forms(secret)].filter((s) => s.length >= 8);

const contains = (text: string, forms: readonly string[]): boolean => {
  const lower = text.toLowerCase();
  return forms.some((f) => text.includes(f) || lower.includes(f.toLowerCase()));
};

const redact = (text: string, forms: readonly string[]): string => (contains(text, forms) ? '[redacted]' : text);

const redactDeep = <T>(value: T, forms: readonly string[]): T => {
  if (typeof value === 'string') return redact(value, forms) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, forms)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [redact(k, forms), redactDeep(v, forms)])) as T;
  }
  return value;
};

/**
 * How long a create may take before the run treats it as one that may have happened. Below the settle
 * time, so a create still in flight cannot land after an undo judged its step settled; the client a
 * provider is built with aborts its request at the same time.
 */
export const CREATE_TIMEOUT_MS = 60_000;

/** How long one list, every page of it, may take: a list that hangs must not hold the object's alarm or an undo. */
export const LIST_TIMEOUT_MS = 30_000;

/**
 * Reject with `timeout` after `ms`; the call itself is not cancelled, so a client aborts its own request then.
 * The call is made inside the promise: a client that throws before it returns one still clears the timer.
 */
function timed<T>(call: () => Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ProviderError('timeout')), ms);
  });
  return Promise.race([Promise.resolve().then(call), late]).finally(() => clearTimeout(timer));
}

/**
 * The client as the run sees it, and the only way to make a `CloudProvider`. A list must be complete
 * (`incomplete-list`), name each id once (`repeated-list-id`) and answer within `LIST_TIMEOUT_MS`; a create
 * within `CREATE_TIMEOUT_MS` with an answer carrying an id, its kind and its name (`answer-unknown` otherwise: the step stays uncertain), and `user_data` only on a server and within the client's limit. A failure is a `ProviderError` carrying a code only; an answer that repeats
 * the token anywhere (a value, a key, another case, base64) has that string replaced whole. The run is
 * handed only this, never the token, so nothing it records or logs can hold it.
 */
export function guardedProvider(
  provider: ProviderClient,
  token: string,
  options: { createTimeoutMs?: number; listTimeoutMs?: number } = {},
): CloudProvider {
  const createTimeoutMs = options.createTimeoutMs ?? CREATE_TIMEOUT_MS;
  const listTimeoutMs = options.listTimeoutMs ?? LIST_TIMEOUT_MS;
  const forms = formsOf(token);
  const guard = async <T>(call: () => Promise<T>): Promise<T> => {
    let out: T;
    try {
      out = await call();
    } catch (error) {
      throw new ProviderError(codeOf(error));
    }
    return redactDeep(out, forms);
  };
  const whole = async (list: () => Promise<Listing>): Promise<readonly Resource[]> => {
    const { items, complete } = await timed(list, listTimeoutMs);
    if (complete !== true) throw new ProviderError('incomplete-list');
    if (items.some((r) => typeof r.id !== 'string' || r.id === '')) throw new ProviderError('list-item-without-id');
    if (new Set(items.map((r) => r.id)).size !== items.length) throw new ProviderError('repeated-list-id');
    return items;
  };
  return {
    [GUARDED]: true,
    id: provider.id,
    prices: (zone) => guard(() => provider.prices(zone)),
    labelled: (kind, runId) => guard(() => whole(() => provider.labelled(kind, runId))),
    lookAlikes: (kind, runId) => guard(() => whole(() => provider.lookAlikes(kind, runId))),
    children: (kind, parent) => guard(() => whole(() => provider.children(kind, parent))),
    create: (spec) => guard(() => {
      // user_data stays readable on the server for its whole life (a metadata service): only a one-use,
      // short-lived token spent at first boot may be in it, never the region's secret. Never logged here.
      if (spec.userData !== undefined && spec.kind !== 'server') throw new ProviderError('user-data-not-a-server');
      if (spec.userData !== undefined && new TextEncoder().encode(spec.userData).length > provider.userDataMaxBytes) throw new ProviderError('user-data-too-large');
      return timed(() => provider.create(spec), createTimeoutMs).then((made) => {
        // An answer without a usable id, or naming something else, is an answer not known: as a lost answer,
        // the step is never recorded done on it, and the run looks for what was made by label and name.
        if (!made || typeof made.id !== 'string' || made.id === '' || made.kind !== spec.kind || (spec.name !== '' && made.name !== spec.name)) {
          throw new ProviderError('answer-unknown');
        }
        return made;
      });
    }),
    setFirewall: (serverId, rules) => guard(() => provider.setFirewall(serverId, rules)),
    firewallReads: (serverId, rules) => guard(() => provider.firewallReads(serverId, rules)),
    stopServer: (id) => guard(() => provider.stopServer(id)),
    interfacesOf: (id) => guard(() => provider.interfacesOf(id)),
    serversOn: (id) => guard(() => provider.serversOn(id)),
    account: () => guard(() => provider.account()),
    remove: (kind, id) => guard(() => provider.remove(kind, id)),
    // A count that is not a whole number of objects is no count: read as not known, so nothing is deleted on it.
    objectCount: (bucketId) => guard(() => provider.objectCount(bucketId)).then((n) => (Number.isInteger(n) && n >= 0 ? n : Number.POSITIVE_INFINITY)),
    // The secret goes to the client and nowhere else: a failure is a code, and the answer holds three facts.
    bucketHolds: (storage, bucket, key) => guard(() => provider.bucketHolds(storage, bucket, key)).then((h) => {
      if (typeof h?.objects !== 'boolean' || typeof h.uploads !== 'boolean' || !['off', 'enabled', 'suspended'].includes(h.versioning)) throw new ProviderError('bad-answer');
      return { objects: h.objects, uploads: h.uploads, versioning: h.versioning };
    }),
    revokeToken: () => guard(() => provider.revokeToken()),
    reachOf: (userId) => guard(() => provider.reachOf(userId)),
    diskOf: (id) => guard(() => provider.diskOf(id)),
    readById: (kind, id) => guard(() => provider.readById(kind, id)),
    userOf: (storageId, name) => guard(() => provider.userOf(storageId, name)),
    grantReach: (userId, reach) => guard(() => provider.grantReach(userId, reach)),
    ...(provider.firewallReplies === undefined ? {} : { firewallReplies: provider.firewallReplies }),
    ...(provider.udpReplySources === undefined ? {} : { udpReplySources: provider.udpReplySources }),
    ...(provider.privateCidr === undefined ? {} : { privateCidr: provider.privateCidr }),
    ...(provider.reservedRanges === undefined ? {} : { reservedRanges: provider.reservedRanges }),
  };
}
