import type { KeyVault } from '../src/region-provision/run.js';
import { RUN_LABEL, type CloudProvider, type PriceList, type Resource, type ResourceKind, type ResourceSpec } from '../src/region-provision/provider.js';

/**
 * A cloud account in memory, with the faults a provisioning run must survive: an operation that fails
 * once (`failOnce`), a create that happens while its answer is lost (`loseAnswer`), and a list that shows
 * a new resource only after `listLag` more lists. `duplicates` names every create made while a resource
 * of the same name and run label already existed, visible or not: the tests hold it empty.
 */
export class FakeCloud implements CloudProvider {
  readonly id = 'example';
  readonly resources: (Resource & { visibleAfter: number })[] = [];
  readonly duplicates: string[] = [];
  readonly failOnce = new Set<string>();
  /** Operations that fail every time: a provider that answers nothing. */
  readonly failAlways = new Set<string>();
  readonly loseAnswer = new Set<string>();
  listLag = 0;
  revoked = false;
  private lists = 0;
  private seq = 0;

  /** The token the client is made with: what an echoing provider repeats. A new client may be made with another. */
  token: string;

  constructor(private readonly options: { prices: PriceList; token: string; echoToken?: boolean }) {
    this.token = options.token;
  }

  private echo(): string {
    return this.options.echoToken ? ` (request made with ${this.token})` : '';
  }

  private trip(operation: string): void {
    if (this.failOnce.delete(operation) || this.failAlways.has(operation)) throw new Error(`refused ${operation}${this.echo()}`);
  }

  private view(r: Resource): Resource {
    const { kind, id, name, labels, parent, billing, endpoint } = r;
    const echoed = this.options.echoToken ? { ...labels, 'requested-by': this.token } : labels;
    return { kind, id, name, labels: echoed, ...(parent ? { parent } : {}), billing, ...(endpoint ? { endpoint } : {}) };
  }

  /** Put a resource in the account directly, as another run or a person would have. */
  plant(r: Resource): void {
    this.resources.push({ ...r, visibleAfter: -1 });
  }

  count(kind: ResourceKind, runId?: string): number {
    return this.resources.filter((r) => r.kind === kind && (runId === undefined || r.labels[RUN_LABEL] === runId)).length;
  }

  async prices(): Promise<PriceList> {
    this.trip('prices');
    return this.options.prices;
  }

  async list(kind: ResourceKind): Promise<readonly Resource[]> {
    this.lists++;
    this.trip(`list:${kind}`);
    return this.resources.filter((r) => r.kind === kind && this.lists > r.visibleAfter).map((r) => this.view(r));
  }

  async create(spec: ResourceSpec): Promise<Resource & { secret?: string }> {
    this.trip(`create:${spec.name}`);
    if (this.resources.some((r) => r.name === spec.name && r.labels[RUN_LABEL] === spec.labels[RUN_LABEL])) {
      this.duplicates.push(spec.name);
    }
    const id = `${spec.kind}-${++this.seq}`;
    const made = {
      kind: spec.kind, id, name: spec.name, labels: spec.labels, ...(spec.parent ? { parent: spec.parent } : {}), billing: spec.billing,
      ...(spec.kind === 'storage' ? { endpoint: `https://${spec.name}.storage.example.test` } : {}),
    };
    this.resources.push({ ...made, visibleAfter: this.lists + this.listLag });
    if (this.loseAnswer.delete(spec.name)) throw new Error(`timed out waiting for the answer${this.echo()}`);
    return { ...this.view(made), ...(spec.kind === 'access-key' ? { secret: `key-secret-${id}` } : {}) };
  }

  async remove(kind: ResourceKind, id: string): Promise<void> {
    this.trip(`remove:${id}`);
    const at = this.resources.findIndex((r) => r.kind === kind && r.id === id);
    if (at < 0) throw new Error(`no ${kind} ${id}${this.echo()}`);
    this.resources.splice(at, 1);
  }

  async revokeToken(): Promise<'revoked'> {
    this.trip('revoke');
    this.revoked = true;
    return 'revoked';
  }
}

/** The region's credential envelope, in memory. `failPut` fails the next put of that name, after the key was made. */
export class FakeVault implements KeyVault {
  readonly keys = new Map<string, { keyId: string; secret: string }>();
  readonly failPut = new Set<string>();

  async put(name: string, keyId: string, secret: string): Promise<void> {
    if (this.failPut.delete(name)) throw new Error('the credential envelope could not be written');
    this.keys.set(name, { keyId, secret });
  }

  async held(name: string): Promise<string | undefined> {
    return this.keys.get(name)?.keyId;
  }
}

/** A price list in the shape the provider states one: tax excluded, a 672-hour month. */
export const PRICES: PriceList = {
  currency: 'EUR',
  taxIncluded: false,
  hoursPerMonth: 672,
  items: {
    'server:2xCPU-4GB': { per: 'hour', amount: '0.03' },
    'disk-gb': { per: 'hour', amount: '0.0001' },
    ipv4: { per: 'hour', amount: '0.004' },
    'private-network': { per: 'hour', amount: '0' },
    'object-storage': { per: 'month', amount: '5' },
  },
};

/** A deployment's public key in the shape the registry takes (an Ed25519 JWK's `x`); no private half exists. */
export const DEPLOY_PUBLIC_KEY = 'A'.repeat(42) + 'E';
