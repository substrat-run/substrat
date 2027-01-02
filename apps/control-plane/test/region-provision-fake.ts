import { diskName, resourceName, runNamePrefix } from '../src/region-provision/plan.js';
import type { KeyVault, NodeStart } from '../src/region-provision/run.js';
import type { ClientUnderTest, ProviderDouble } from './provider-client-contract.js';
import {
  LABELLED_KINDS, ProviderError, reachName, RUN_LABEL, walkPages,
  type ChildKind, type FirewallRule, type Listing, type LabelledKind, type PriceList, type ProviderClient, type Resource, type ResourceKind, type ResourceSpec, type ServerInterface, type UdpReplySources,
} from '../src/region-provision/provider.js';

type Held = Resource & { visibleAfter: number; state?: 'started' | 'stopped' };

export type StagedFault = 'rate-limited' | 'http-503' | 'lost-answer' | 'hang-after-made';

/**
 * A cloud account in memory, as strict as the provider's API: labels only on servers, their disks, networks
 * and object storage (a bucket and a user have a name only, an access key neither); a server's disk is made
 * with it, carrying its labels; a server is removed only once stopped, and leaves its disks detached; a disk
 * is removed only once detached; a bucket that holds an object is refused (`not-empty`), and object storage that
 * holds any bucket or user is refused (`http-409`), never emptied for you; a user takes its keys; a firewall is a
 * server's whole rule list. Every call made with a revoked token is refused.
 *
 * And the faults a run must survive: an operation that fails once or always (`failOnce`, `failAlways`), a
 * create that happens while its answer is lost (`loseAnswer`), and a list that shows a new resource only
 * after `listLag` more lists. Lists come in pages of `pageSize`, which the client walks to the end
 * (`pagesRead` counts them); with `cutOff`, the provider stops serving after the first page and the
 * client answers what it has, marked not complete. `duplicates` names every create made while one of the same name existed under
 * the same label or parent, visible or not: the tests hold it empty.
 */
export class FakeCloud {
  readonly id = 'example';
  readonly resources: Held[] = [];
  readonly firewalls = new Map<string, readonly FirewallRule[]>();
  readonly duplicates: string[] = [];
  readonly failOnce = new Set<string>();
  readonly failAlways = new Set<string>();
  readonly loseAnswer = new Set<string>();
  /** The provider account each token belongs to; a token not named here is of `account-1`. */
  readonly accountOf = new Map<string, string>();
  /** Tokens of another account altogether: a read by id finds none of this account's items. */
  readonly blind = new Set<string>();
  /** Names whose create is made but answered with no id and no name, once, as an empty `{"network":{}}` would read. */
  readonly emptyAnswer = new Set<string>();
  readonly revoked = new Set<string>();
  /** The scheme the object storage's endpoint is answered with. */
  endpointScheme = 'https';
  /** Ids a server create's answer names among its disks besides the clone (a template the clone came from, say). */
  answerAlso: string[] = [];
  /** A server's clone disk comes without labels, as a provider that drops them would make it: no list shows it as the run's. */
  unlabelledDisks = false;
  /** A server's disk reads not encrypted at rest, as if the provider ignored the request. */
  unencryptedDisks = false;
  /** A server's disk read says nothing of encryption at rest, as an answer without the field would. */
  disksSayNoEncryption = false;
  /** A firewall read shows other rules than were set, as a set the provider did not keep would. */
  firewallReadsOther = false;
  /** Interfaces a server reads with beyond the public and the private one it was made with. */
  extraInterfaces: ServerInterface[] = [];
  /** The resolvers and time servers the fake's client states; undefined states none. */
  udpReplySources?: UdpReplySources = { resolvers: ['192.0.2.53'], ntp: ['192.0.2.123'] };
  /** The network facts the fake's client says of itself, read each time a client is made. */
  privateCidr?: string = '172.16.0.0/22';
  reservedRanges?: readonly string[];
  /** A disk read says nothing of its backups, as an answer without the field would. */
  disksReadWithoutBackups = false;
  listLag = 0;
  pageSize = Number.POSITIVE_INFINITY;
  cutOff = false;
  pagesRead = 0;
  /** What the provider answers when asked to revoke a token: it revokes, says the token can only expire, or fails. */
  revokeAnswer: 'revoked' | 'expires' | 'fails' = 'revoked';
  /** The private address each server was created at, by its id, as its interface read shows it. */
  readonly privateAddress = new Map<string, string>();
  /** Each `user_data` a server was created with, by the server's name, as the provider received it: never in a list. */
  readonly userData = new Map<string, string[]>();
  /** How many objects each bucket holds, by its id: none unless a test puts some there. */
  readonly objects = new Map<string, number>();
  /** Buckets whose object count the provider does not give. */
  readonly countUnknown = new Set<string>();
  /** Buckets an object is written to right after their count is read, as a writer racing the undo would. */
  readonly writeAfterCount = new Set<string>();
  /** What a bucket's own S3 listing shows beyond its count, by bucket name: objects the count misses, an unfinished upload, versioning. */
  readonly listing = new Map<string, { objects?: boolean; uploads?: boolean; versioning?: 'enabled' | 'suspended' }>();
  /** Each access key's secret, by its id, as the provider holds it to check a signed request. */
  readonly secrets = new Map<string, string>();
  /** The buckets each user's keys reach, by user name: the one its create named. */
  readonly reach = new Map<string, string[]>();
  private staged: { match: (operation: string) => boolean; fault: StagedFault }[] = [];
  private lists = 0;
  private seq = 0;

  constructor(private readonly options: { prices: PriceList; echoToken?: boolean }) {}

  /**
   * The next call whose operation `match` accepts meets `fault`, once: refused before anything happens
   * (`rate-limited`, `http-503`), or, for a create, made and then its answer lost (`lost-answer`) or never
   * sent (`hang-after-made`).
   */
  stage(match: (operation: string) => boolean, fault: StagedFault): void {
    this.staged.push({ match, fault });
  }

  private take(operation: string, faults: readonly StagedFault[]): StagedFault | undefined {
    const i = this.staged.findIndex((f) => faults.includes(f.fault) && f.match(operation));
    return i < 0 ? undefined : this.staged.splice(i, 1)[0]!.fault;
  }

  /** The provider's client as made with `token`. */
  as(token: string): ProviderClient {
    const call = <T>(operation: string, run: () => T | Promise<T>): Promise<T> => {
      try {
        if (this.revoked.has(token)) throw new ProviderError('unauthorized');
        if (this.failOnce.delete(operation) || this.failAlways.has(operation)) throw this.refusal(operation, token);
        const before = this.take(operation, ['rate-limited', 'http-503']);
        if (before) throw new ProviderError(before);
        return Promise.resolve(run());
      } catch (error) {
        return Promise.reject(error);
      }
    };
    return {
      id: this.id,
      userDataMaxBytes: 16_384,
      prices: () => call('prices', () => this.options.prices),
      labelled: (kind, runId) => call(`list:${kind}`, () => this.paged(this.labelled(kind, runId, token))),
      lookAlikes: (kind, runId) => call(`list:${kind}`, () => this.paged(this.resources
        .filter((r) => r.kind === kind && r.labels[RUN_LABEL] !== runId && r.name.startsWith(runNamePrefix(runId)) && this.visible(r))
        .map((r) => this.view(r, token)))),
      children: (kind, parent) => call(`list:${kind}`, () => this.paged(this.children(kind, parent))),
      create: (spec) => call(`create:${this.target(spec)}`, () => this.create(spec, token)),
      setFirewall: (serverId, rules) => call(`firewall:${serverId}`, () => this.setFirewall(serverId, rules)),
      firewallReads: (serverId, rules) => call(`list:firewall-${serverId}`, () => {
        if (!this.resources.some((r) => r.kind === 'server' && r.id === serverId)) throw new ProviderError('http-404');
        return !this.firewallReadsOther && JSON.stringify(this.firewalls.get(serverId) ?? []) === JSON.stringify(rules);
      }),
      stopServer: (id) => call(`stop:${id}`, () => this.stop(id)),
      interfacesOf: (id) => call(`list:interfaces-${id}`, () => {
        const server = this.resources.find((r) => r.kind === 'server' && r.id === id);
        if (!server) throw new ProviderError('http-404');
        const address = this.privateAddress.get(id);
        return [{ type: 'public', families: ['IPv4'] }, { type: 'private', network: server.parent!, families: ['IPv4'], ...(address ? { addresses: [address] } : {}) }, ...this.extraInterfaces];
      }),
      account: () => call('read:account', () => this.accountOf.get(token) ?? 'account-1'),
      serversOn: (id) => call(`read:servers-on-${id}`, () =>
        this.resources.some((r) => r.kind === 'network' && r.id === id) ? this.resources.filter((r) => r.kind === 'server' && r.parent === id).map((r) => r.id) : undefined),
      readById: (kind, id) => call(`read:${id}`, () => {
        if (this.blind.has(token)) return undefined;
        const r = this.resources.find((x) => x.kind === kind && x.id === id);
        if (!r) return undefined;
        const { visibleAfter: _v, state: _s, ...shown } = r;
        return shown;
      }),
      userOf: (storageId, name) => call(`read:${storageId}/${name}`, () => {
        if (!this.resources.some((x) => x.kind === 'storage' && x.id === storageId)) return undefined;
        const r = this.resources.find((x) => x.kind === 'user' && x.parent === storageId && x.name === name);
        if (!r) return undefined;
        const { visibleAfter: _v, state: _s, ...shown } = r;
        return shown;
      }),
      remove: (kind, id) => call(`remove:${id}`, () => this.remove(kind, id)),
      objectCount: (bucketId) => call(`count:${bucketId}`, () => {
        if (!this.resources.some((r) => r.kind === 'bucket' && r.id === bucketId)) throw new ProviderError('http-404');
        const n = this.countUnknown.has(bucketId) ? Number.POSITIVE_INFINITY : (this.objects.get(bucketId) ?? 0);
        if (this.writeAfterCount.delete(bucketId)) this.objects.set(bucketId, (this.objects.get(bucketId) ?? 0) + 1);
        return n;
      }),
      bucketHolds: (storage, bucket, key) => call(`list:bucket-${bucket}`, () => {
        if (!storage.endpoint?.startsWith('https://') || !storage.region) throw new ProviderError('no-endpoint');
        // A request signed by a key the storage does not hold, or by a user without the inspect policy (a node's or the deploy user's), is refused.
        const k = this.resources.find((r) => r.kind === 'access-key' && r.id === key.id);
        const user = k && this.resources.find((r) => r.kind === 'user' && r.id === k.parent && r.parent === storage.id);
        if (!user || this.secrets.get(key.id) !== key.secret) throw new ProviderError('s3-refused');
        if (!(this.reach.get(user.name) ?? []).some((r) => r === reachName({ bucket, prefix: 'fleet', access: 'inspect' }))) throw new ProviderError('s3-refused');
        const b = this.resources.find((r) => r.kind === 'bucket' && r.parent === storage.id && r.name === bucket);
        if (!b) throw new ProviderError('http-404');
        const seen = this.listing.get(bucket) ?? {};
        return { objects: (this.objects.get(b.id) ?? 0) > 0 || seen.objects === true, uploads: seen.uploads === true, versioning: seen.versioning ?? 'off' };
      }),
      reachOf: (userId) => call(`list:reach`, () => [...(this.reach.get(this.userName(userId)) ?? [])]),
      grantReach: (userId, reach) => call(`policy:${this.userName(userId)}`, () => {
        const name = this.userName(userId);
        const now = this.reach.get(name);
        if (now && (now.length !== 1 || now[0] !== reachName(reach))) throw new ProviderError('policy-differs');
        this.reach.set(name, [reachName(reach)]);
      }),
      firewallReplies: 'all',
      ...(this.udpReplySources === undefined ? {} : { udpReplySources: this.udpReplySources }),
      ...(this.privateCidr === undefined ? {} : { privateCidr: this.privateCidr }),
      ...(this.reservedRanges === undefined ? {} : { reservedRanges: this.reservedRanges }),
      diskOf: (id) => call(`list:disk-${id}`, () => {
        const d = this.resources.find((r) => r.kind === 'disk' && r.id === id);
        if (!d) return undefined;
        const { visibleAfter: _v, state: _s, ...disk } = d;
        return { ...disk, usage: d.usage ?? 'disk', ...(this.disksReadWithoutBackups ? {} : { backups: d.backups ?? [] }), ...(this.disksSayNoEncryption ? {} : { encrypted: d.encrypted ?? !this.unencryptedDisks }) };
      }),
      revokeToken: () => call('revoke', () => {
        if (this.revokeAnswer === 'fails') throw new ProviderError('http-500');
        if (this.revokeAnswer === 'expires') return 'expires' as const;
        this.revoked.add(token);
        return 'revoked' as const;
      }),
    };
  }

  /** A provider's own failure: with `echoToken`, its raw text repeats the token, as some providers do. */
  private refusal(operation: string, token: string): Error {
    return this.options.echoToken ? new Error(`refused ${operation} for request with ${token}`) : new ProviderError('http-500');
  }

  /** The client's walk over the provider's pages, as every client walks them; `cutOff` lets it read one page only. */
  private paged(all: readonly Resource[]): Promise<Listing> {
    return walkPages(async (mark) => {
      this.pagesRead++;
      const offset = Number(mark ?? 0);
      const end = offset + this.pageSize;
      return { items: all.slice(offset, end), ...(end < all.length ? { next: String(end) } : {}) };
    }, this.cutOff ? 1 : undefined);
  }

  private visible(r: Held): boolean {
    return this.lists > r.visibleAfter;
  }

  private view(r: Held, token: string): Resource {
    const { visibleAfter: _v, state: _s, ...resource } = r;
    if (!this.options.echoToken || !LABELLED_KINDS.includes(r.kind as LabelledKind)) return resource;
    return { ...resource, labels: { ...resource.labels, 'requested-by': token, [token.toUpperCase()]: 'x' } };
  }

  private labelled(kind: LabelledKind, runId: string, token: string): Resource[] {
    this.lists++;
    return this.resources.filter((r) => r.kind === kind && r.labels[RUN_LABEL] === runId && this.visible(r)).map((r) => this.view(r, token));
  }

  private children(kind: ChildKind, parent: string): Resource[] {
    this.lists++;
    if (!this.resources.some((r) => r.id === parent)) throw new ProviderError('http-404');
    return this.resources.filter((r) => r.kind === kind && r.parent === parent && this.visible(r)).map(({ visibleAfter: _v, state: _s, ...r }) => r);
  }

  /** What a fault names a create by: its name, or for an access key (which has none) `key@` and its user's name. */
  private target(spec: ResourceSpec): string {
    return spec.name || `key@${this.resources.find((r) => r.id === spec.parent)?.name ?? spec.parent}`;
  }

  private create(spec: ResourceSpec, token: string): (Resource & { secret?: string }) | Promise<never> {
    const labelled = LABELLED_KINDS.includes(spec.kind as LabelledKind);
    if (spec.parent && !this.resources.some((r) => r.id === spec.parent)) throw new ProviderError('http-404');
    if (spec.kind === 'user' && !spec.config.bucket) throw new ProviderError('no-bucket');
    const labels = labelled ? { ...(spec.labels ?? {}) } : {};
    if (
      spec.name &&
      this.resources.some((r) => r.kind === spec.kind && r.name === spec.name && (labelled ? r.labels[RUN_LABEL] === labels[RUN_LABEL] : r.parent === spec.parent))
    ) {
      this.duplicates.push(spec.name);
    }
    const id = `${spec.kind}-${++this.seq}`;
    const made: Held = {
      kind: spec.kind, id, name: spec.name, labels, visibleAfter: this.lists + this.listLag,
      ...(spec.parent ? { parent: spec.parent } : {}),
      ...(spec.kind === 'storage' ? { endpoint: `${this.endpointScheme}://${spec.name}.storage.example.test`, region: 'region-1' } : {}),
      ...(spec.kind === 'server' ? { plan: String(spec.config.plan), state: 'started' as const } : {}),
    };
    this.resources.push(made);
    if (spec.userData !== undefined) this.userData.set(spec.name, [...(this.userData.get(spec.name) ?? []), spec.userData]);
    if (spec.kind === 'server' && spec.config.privateAddress !== undefined) this.privateAddress.set(id, String(spec.config.privateAddress));
    let disks: string[] | undefined;
    if (spec.kind === 'server') {
      disks = [`disk-${++this.seq}`, ...this.answerAlso];
      this.resources.push({ kind: 'disk', id: disks[0]!, name: diskName(spec.name), labels: this.unlabelledDisks ? {} : { ...labels }, parent: id, sizeGb: Number(spec.config.diskGb), visibleAfter: made.visibleAfter });
    }
    if (spec.kind === 'user') {
      // The user is made; what makes it reach its bucket is a call of its own, which may fail and leave it reaching nothing.
      const failed = this.take(`policy:${spec.name}`, ['rate-limited', 'http-503', 'lost-answer']);
      if (failed) throw new ProviderError(failed === 'lost-answer' ? 'http-502' : failed);
      const now = this.reach.get(spec.name);
      if (!spec.config.bucket || !spec.config.prefix) throw new ProviderError('no-bucket');
      const reach = reachName({ bucket: String(spec.config.bucket), prefix: String(spec.config.prefix), access: spec.config.access === 'deploy' ? 'deploy' : spec.config.access === 'inspect' ? 'inspect' : 'nodes' });
      if (now && !(now.length === 1 && now[0] === reach)) throw new ProviderError('policy-differs');
      this.reach.set(spec.name, [reach]);
    }
    const operation = `create:${this.target(spec)}`;
    const after = this.take(operation, ['lost-answer', 'hang-after-made']);
    if (after === 'hang-after-made') return new Promise<never>(() => undefined);
    if (this.loseAnswer.delete(this.target(spec)) || after === 'lost-answer') throw this.refusal('create (answer lost)', token);
    if (this.emptyAnswer.delete(spec.name)) return { ...this.view(made, token), id: '', name: '' };
    const secret = spec.kind === 'access-key' ? `key-secret-${id}-${crypto.randomUUID()}` : undefined;
    if (secret) this.secrets.set(id, secret);
    return { ...this.view(made, token), ...(disks ? { disks } : {}), ...(secret ? { secret } : {}) };
  }

  private setFirewall(serverId: string, rules: readonly FirewallRule[]): void {
    if (!this.resources.some((r) => r.kind === 'server' && r.id === serverId)) throw new ProviderError('http-404');
    this.firewalls.set(serverId, rules);
  }

  /** As the client answers it (the provider's 409 on a second stop is the client's to read): stopped, already or now; gone is nothing to stop. */
  private stop(id: string): void {
    const server = this.resources.find((r) => r.kind === 'server' && r.id === id);
    if (!server) return;
    server.state = 'stopped';
  }

  private remove(kind: ResourceKind, id: string): void {
    const target = this.resources.find((r) => r.kind === kind && r.id === id);
    if (!target) return; // already gone: done, as the client answers a 404 on its own delete
    if (kind === 'server' && target.state !== 'stopped') throw new ProviderError('http-409');
    if (kind === 'network' && this.resources.some((r) => r.kind === 'server' && r.parent === id)) throw new ProviderError('http-409');
    if (kind === 'disk' && target.parent) throw new ProviderError('http-409');
    if (kind === 'bucket' && (this.objects.get(id) ?? 0) > 0) throw new ProviderError('not-empty');
    if (kind === 'storage' && this.resources.some((r) => r.parent === id && (r.kind === 'bucket' || r.kind === 'user'))) throw new ProviderError('http-409');
    if (kind === 'server') {
      // Its disks stay, detached.
      for (const r of this.resources) if (r.kind === 'disk' && r.parent === id) delete (r as { parent?: string }).parent;
    }
    const gone = new Set([id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const r of this.resources) if (r.parent && gone.has(r.parent) && !gone.has(r.id)) (gone.add(r.id), (grew = true));
    }
    for (let i = this.resources.length - 1; i >= 0; i--) if (gone.has(this.resources[i]!.id)) this.resources.splice(i, 1);
    this.firewalls.delete(id);
  }

  private userName(userId: string): string {
    const user = this.resources.find((r) => r.kind === 'user' && r.id === userId);
    if (!user) throw new ProviderError('http-404');
    return user.name;
  }

  /** Put a resource in the account directly, as another run or a person would have. */
  plant(r: Resource): void {
    this.resources.push({ ...r, visibleAfter: -1, ...(r.kind === 'server' ? { state: 'started' as const } : {}) });
  }

  /** What a run holds of one kind: labelled ones by label, the rest through their run-labelled ancestors. */
  count(kind: ResourceKind, runId: string): number {
    const mine = (r: Held): boolean => {
      if (LABELLED_KINDS.includes(r.kind as LabelledKind)) return r.labels[RUN_LABEL] === runId;
      const parent = this.resources.find((p) => p.id === r.parent);
      return parent ? mine(parent) : false;
    };
    return this.resources.filter((r) => r.kind === kind && mine(r)).length;
  }
}

/** The run's key vault, in memory. `failPut` fails the next put of that name, after the key was made. */
export class FakeVault implements KeyVault {
  readonly keys = new Map<string, { keyId: string; secret: string }>();
  readonly failPut = new Set<string>();
  /** Words a vault's error may carry: with `echoSecret`, the secret itself. */
  echoSecret = false;

  async put(name: string, keyId: string, secret: string): Promise<void> {
    if (this.failPut.delete(name)) throw new Error(this.echoSecret ? `write refused for ${secret}` : 'write refused');
    this.keys.set(name, { keyId, secret });
  }

  async held(name: string): Promise<string | undefined> {
    return this.keys.get(name)?.keyId;
  }
}

/**
 * A price list as the provider's API states one: tax excluded, a 672-hour month, and no private network or
 * object storage (the API lists neither; `PRICES_NOT_IN_THE_API` supplies them).
 */
export const PRICES: PriceList = {
  currency: 'EUR',
  taxIncluded: false,
  hoursPerMonth: 672,
  items: {
    'server:2xCPU-4GB': { per: 'hour', amount: '0.03' },
    'disk-gb': { per: 'hour', amount: '0.0001' },
    ipv4: { per: 'hour', amount: '0.004' },
  },
};

/** A deployment's public key in the shape the registry takes (an Ed25519 JWK's `x`); no private half exists. */
export const DEPLOY_PUBLIC_KEY = 'A'.repeat(42) + 'E';

const WIRE: Record<string, (operation: string) => boolean> = {
  create: (op) => op.startsWith('create:'),
  list: (op) => op.startsWith('list:'),
  remove: (op) => op.startsWith('remove:'),
  stop: (op) => op.startsWith('stop:'),
  firewall: (op) => op.startsWith('firewall:'),
  prices: (op) => op === 'prices',
  revoke: (op) => op === 'revoke',
  policy: (op) => op.startsWith('policy:'),
};

/**
 * The fake as the provider client contract's double: it is the provider and the client at once, so its wire
 * faults are staged on the account, its prices are already in `PriceList`'s units, it writes no log, and it
 * cannot repeat the token on a wire it does not have (its leaky mode, `echoToken`, tests the guard instead).
 */
export function fakeDouble(): ProviderDouble & ClientUnderTest {
  const cloud = new FakeCloud({ prices: PRICES });
  return {
    zone: 'zone-1',
    serverPlan: '2xCPU-4GB',
    client: (token) => cloud.as(token),
    fault: (operation, fault) => cloud.stage(WIRE[operation]!, fault === 'server-error' ? 'http-503' : fault),
    pageSize: (size) => void (cloud.pageSize = size),
    expire: (token) => void cloud.revoked.add(token),
    revokeAnswers: (answer) => void (cloud.revokeAnswer = answer),
    held: (kind, name) => cloud.resources.filter((r) => r.kind === kind && r.name === name).length,
    putObjects: (bucket, count) => {
      for (const r of cloud.resources.filter((x) => x.kind === 'bucket' && x.name === bucket)) {
        if (count === 'unknown') cloud.countUnknown.add(r.id);
        else (cloud.countUnknown.delete(r.id), cloud.objects.set(r.id, count));
      }
    },
    bucketListing: (bucket, state) => void cloud.listing.set(bucket, state),
    userDataOf: (name) => cloud.userData.get(name) ?? [],
    // The buckets a user reaches, as the wire's double tells them: the reach name's bucket.
    reach: (user) => [...new Set((cloud.reach.get(user) ?? []).map((r) => r.split('/')[0]!))],
    expectedPrices: () => PRICES,
    logged: () => [],
    echoToken: () => false,
    // The fake's own walk, over pages served as they are scripted.
    list: (pages) =>
      walkPages(async (mark) => {
        const page = pages[mark ?? ''];
        if (!page || page === 'fails') throw new ProviderError('http-500');
        return page;
      }),
  };
}

/**
 * The node-start steps are not built; this stands them in, answering each the exact done it expects (the bundle's
 * sha256, the node count, the node id), so a test reaches the steps after them.
 */
export const NODE_START_DONE: NodeStart = {
  step: async (kind, record, key) =>
    kind === 'bundle' ? { done: true, sha256: record.form.nodeBundle!.sha256 }
    : kind === 'secrets' ? { done: true, nodes: record.form.nodes }
    : { done: true, node: resourceName(record.runId, key.replace('ready-', 'server-')) },
  // The values the run fills in, as JSON: a test reads back exactly what each server was handed.
  bootData: (params) => JSON.stringify(params),
};
