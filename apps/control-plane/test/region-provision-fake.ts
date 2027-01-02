import { diskName } from '../src/region-provision/plan.js';
import type { KeyVault } from '../src/region-provision/run.js';
import {
  LABELLED_KINDS, ProviderError, RUN_LABEL,
  type ChildKind, type FirewallRule, type Listing, type LabelledKind, type PriceList, type ProviderClient, type Resource, type ResourceKind, type ResourceSpec,
} from '../src/region-provision/provider.js';

type Held = Resource & { visibleAfter: number; state?: 'started' | 'stopped' };

/**
 * A cloud account in memory, as strict as the provider's API: labels only on servers, their disks, networks
 * and object storage (a bucket and a user have a name only, an access key neither); a server's disk is made
 * with it, carrying its labels; a server is removed only once stopped, and leaves its disks detached; a disk
 * is removed only once detached; removing object storage takes its buckets, users and keys, and a user its
 * keys; a firewall is a server's whole rule list. Every call made with a revoked token is refused.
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
  readonly revoked = new Set<string>();
  listLag = 0;
  pageSize = Number.POSITIVE_INFINITY;
  cutOff = false;
  pagesRead = 0;
  private lists = 0;
  private seq = 0;

  constructor(private readonly options: { prices: PriceList; echoToken?: boolean }) {}

  /** The provider's client as made with `token`. */
  as(token: string): ProviderClient {
    const call = <T>(operation: string, run: () => T): Promise<T> => {
      try {
        if (this.revoked.has(token)) throw new ProviderError('unauthorized');
        if (this.failOnce.delete(operation) || this.failAlways.has(operation)) throw this.refusal(operation, token);
        return Promise.resolve(run());
      } catch (error) {
        return Promise.reject(error);
      }
    };
    return {
      id: this.id,
      prices: () => call('prices', () => this.options.prices),
      labelled: (kind, runId) => call(`list:${kind}`, () => this.paged(this.labelled(kind, runId, token))),
      children: (kind, parent) => call(`list:${kind}`, () => this.paged(this.children(kind, parent))),
      create: (spec) => call(`create:${this.target(spec)}`, () => this.create(spec, token)),
      setFirewall: (serverId, rules) => call(`firewall:${serverId}`, () => this.setFirewall(serverId, rules)),
      stopServer: (id) => call(`stop:${id}`, () => this.stop(id)),
      remove: (kind, id) => call(`remove:${id}`, () => this.remove(kind, id)),
      revokeToken: () => call('revoke', () => (this.revoked.add(token), 'revoked' as const)),
    };
  }

  /** A provider's own failure: with `echoToken`, its raw text repeats the token, as some providers do. */
  private refusal(operation: string, token: string): Error {
    return this.options.echoToken ? new Error(`refused ${operation} for request with ${token}`) : new ProviderError('http-500');
  }

  /** The client's walk over the provider's pages: every page, or what it got, marked not complete. */
  private paged(all: readonly Resource[]): Listing {
    const items: Resource[] = [];
    for (let offset = 0; offset === 0 || offset < all.length; offset += this.pageSize) {
      if (offset > 0 && this.cutOff) return { items, complete: false };
      this.pagesRead++;
      items.push(...all.slice(offset, offset + this.pageSize));
    }
    return { items, complete: true };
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

  private create(spec: ResourceSpec, token: string): Resource & { secret?: string } {
    const labelled = LABELLED_KINDS.includes(spec.kind as LabelledKind);
    if (spec.parent && !this.resources.some((r) => r.id === spec.parent)) throw new ProviderError('http-404');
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
      ...(spec.kind === 'storage' ? { endpoint: `https://${spec.name}.storage.example.test` } : {}),
      ...(spec.kind === 'server' ? { plan: String(spec.config.plan), state: 'started' as const } : {}),
    };
    this.resources.push(made);
    if (spec.kind === 'server') {
      this.resources.push({ kind: 'disk', id: `disk-${++this.seq}`, name: diskName(spec.name), labels: { ...labels }, parent: id, sizeGb: Number(spec.config.diskGb), visibleAfter: made.visibleAfter });
    }
    if (this.loseAnswer.delete(this.target(spec))) throw this.refusal('create (answer lost)', token);
    return { ...this.view(made, token), ...(spec.kind === 'access-key' ? { secret: `key-secret-${id}-${crypto.randomUUID()}` } : {}) };
  }

  private setFirewall(serverId: string, rules: readonly FirewallRule[]): void {
    if (!this.resources.some((r) => r.kind === 'server' && r.id === serverId)) throw new ProviderError('http-404');
    this.firewalls.set(serverId, rules);
  }

  private stop(id: string): void {
    const server = this.resources.find((r) => r.kind === 'server' && r.id === id);
    if (!server) throw new ProviderError('http-404');
    server.state = 'stopped';
  }

  private remove(kind: ResourceKind, id: string): void {
    const target = this.resources.find((r) => r.kind === kind && r.id === id);
    if (!target) throw new ProviderError('http-404');
    if (kind === 'server' && target.state !== 'stopped') throw new ProviderError('http-409');
    if (kind === 'network' && this.resources.some((r) => r.kind === 'server' && r.parent === id)) throw new ProviderError('http-409');
    if (kind === 'disk' && target.parent) throw new ProviderError('http-409');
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
