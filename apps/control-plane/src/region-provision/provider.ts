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
  /** A server's plan, as the provider reports it. */
  readonly plan?: string;
  /** A disk's size in GB. */
  readonly sizeGb?: number;
}

export interface ResourceSpec {
  readonly kind: Exclude<ResourceKind, 'disk'>;
  /** The run's name for it; an access key takes none (''). */
  readonly name: string;
  /** Only a labelled kind takes them. */
  readonly labels?: Readonly<Record<string, string>>;
  readonly parent?: string;
  /** What the provider needs beyond the name: a server's zone, plan, disk and network, a user's access. */
  readonly config: Readonly<Record<string, string | number>>;
}

export interface FirewallRule {
  readonly direction: 'in' | 'out';
  readonly action: 'accept' | 'drop';
  readonly protocol?: 'tcp' | 'udp' | 'icmp';
  /** Accept only from the region's private network. */
  readonly from?: 'private-network';
}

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

/** What a provider's client implements. The run is handed it only through `guardedProvider`. */
export interface ProviderClient extends Omit<CloudProvider, 'labelled' | 'children'> {
  /** A labelled kind's resources carrying `RUN_LABEL` = `runId`, every page. Where the provider's list cannot filter by label, the client does. */
  labelled(kind: LabelledKind, runId: string): Promise<Listing>;
  /** What one resource holds, every page: a storage's buckets or users, a user's access keys, the disks attached to a server. */
  children(kind: ChildKind, parent: string): Promise<Listing>;
}

/** The provider as the run sees it, made by `guardedProvider`: a list it answers is every page there is. */
export interface CloudProvider {
  /** The provider's name as the fleet registry records it: a label. */
  readonly id: string;
  prices(zone: string): Promise<PriceList>;
  /** A labelled kind's resources carrying `RUN_LABEL` = `runId`, all of them, or a throw. */
  labelled(kind: LabelledKind, runId: string): Promise<readonly Resource[]>;
  /** What one resource holds, all of it, or a throw. */
  children(kind: ChildKind, parent: string): Promise<readonly Resource[]>;
  /**
   * An access key's secret is in the answer to its create and nowhere else, ever. A built client aborts
   * its request after `CREATE_TIMEOUT_MS`: a create must not land after a step has settled (`UNCERTAIN_SETTLE`).
   */
  create(spec: ResourceSpec): Promise<Resource & { readonly secret?: string }>;
  /** Replace a server's firewall rules with these, as one list: repeating it changes nothing. */
  setFirewall(serverId: string, rules: readonly FirewallRule[]): Promise<void>;
  /** Stop a server; resolves once it is stopped. A server's disk is created with the server's labels. */
  stopServer(id: string): Promise<void>;
  /**
   * Remove one resource. A server (stopped first) goes WITHOUT its disks, which stay, detached, until
   * removed by their own call; a disk goes with its backups; an object storage service goes with its
   * buckets, users and keys; a user goes with its keys.
   */
  remove(kind: ResourceKind, id: string): Promise<void>;
  /** Revoke the token the client was made with, or say it can only expire. */
  revokeToken(): Promise<'revoked' | 'expires'>;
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
 * The client as the run sees it. A list not marked complete is refused (`incomplete-list`). A failure is a `ProviderError` carrying a code only; an answer that
 * repeats the token anywhere (a value, a key, another case, base64) has that string replaced whole. The
 * run is handed only this, never the token, so nothing it records or logs can hold it.
 */
/**
 * How long a create may take before the run treats it as one that may have happened. Below the settle
 * time, so a create still in flight cannot land after an undo judged its step settled; the client a
 * provider is built with aborts its request at the same time.
 */
export const CREATE_TIMEOUT_MS = 60_000;

export function guardedProvider(provider: ProviderClient, token: string, options: { createTimeoutMs?: number } = {}): CloudProvider {
  const createTimeoutMs = options.createTimeoutMs ?? CREATE_TIMEOUT_MS;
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
  const whole = async (listing: Promise<Listing>): Promise<readonly Resource[]> => {
    const { items, complete } = await listing;
    if (complete !== true) throw new ProviderError('incomplete-list');
    return items;
  };
  return {
    id: provider.id,
    prices: (zone) => guard(() => provider.prices(zone)),
    labelled: (kind, runId) => guard(() => whole(provider.labelled(kind, runId))),
    children: (kind, parent) => guard(() => whole(provider.children(kind, parent))),
    create: (spec) => guard(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProviderError('timeout')), createTimeoutMs);
      });
      // A client that throws before it returns a promise still clears the timer.
      return Promise.race([Promise.resolve().then(() => provider.create(spec)), late]).finally(() => clearTimeout(timer));
    }),
    setFirewall: (serverId, rules) => guard(() => provider.setFirewall(serverId, rules)),
    stopServer: (id) => guard(() => provider.stopServer(id)),
    remove: (kind, id) => guard(() => provider.remove(kind, id)),
    revokeToken: () => guard(() => provider.revokeToken()),
  };
}
