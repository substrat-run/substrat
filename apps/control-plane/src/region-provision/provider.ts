/**
 * The few calls a region's provisioning run makes of a cloud provider (#4646), behind one interface:
 * the provider's client implements it in a later PR, the tests' fake implements it now. Nothing here
 * calls a provider, holds a key or costs anything.
 *
 * Every resource a run creates carries the run's label (`RUN_LABEL` = the run's id) and a name derived
 * from the run and the step alone, so a run that lost the answer to a create can still find what it made,
 * and an undo can find everything it made without trusting its own record.
 */
export const RUN_LABEL = 'substrat-run';

export type ResourceKind = 'storage' | 'bucket' | 'user' | 'access-key' | 'network' | 'server' | 'firewall';

/** What a resource is billed as while it exists: price-list items and their quantities. */
export interface BillingLine {
  readonly item: string;
  readonly quantity: number;
}

export interface Resource {
  readonly kind: ResourceKind;
  readonly id: string;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  /** The resource it belongs to: a bucket's storage, a user's storage, a key's user, a firewall's server. */
  readonly parent?: string;
  readonly billing: readonly BillingLine[];
  /** Object storage's `https://` endpoint, where the region's bucket is reached. */
  readonly endpoint?: string;
}

export interface ResourceSpec {
  readonly kind: ResourceKind;
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly parent?: string;
  readonly billing: readonly BillingLine[];
  /** What the provider needs beyond the name: a server's zone, plan, disk and network, a user's access. */
  readonly config: Readonly<Record<string, string | number>>;
}

/**
 * A provider's price list as it states it. `taxIncluded` is the list's own statement; a `month` price is a
 * monthly minimum (object storage), an `hour` price is charged by the hour. `hoursPerMonth` is the
 * provider's month, so a monthly figure is the one its bill shows.
 */
export interface PriceList {
  readonly currency: string;
  readonly taxIncluded: boolean;
  readonly hoursPerMonth: number;
  readonly items: Readonly<Record<string, { readonly per: 'hour' | 'month'; readonly amount: string }>>;
}

export interface CloudProvider {
  /** The provider's name as the fleet registry records it: a label. */
  readonly id: string;
  prices(zone: string): Promise<PriceList>;
  list(kind: ResourceKind): Promise<readonly Resource[]>;
  /** An access key's secret is in the answer to its create and nowhere else, ever. */
  create(spec: ResourceSpec): Promise<Resource & { readonly secret?: string }>;
  remove(kind: ResourceKind, id: string): Promise<void>;
  /** Revoke the token the client was made with, or say it can only expire. */
  revokeToken(): Promise<'revoked' | 'expires'>;
}

/** A provider's failure, its message cleaned of the token. It carries no cause: a cause could hold the token. */
export class ProviderError extends Error {
  override name = 'ProviderError';
}

const redact = (text: string, secrets: readonly string[]): string =>
  secrets.reduce((out, secret) => (secret ? out.split(secret).join('[redacted]') : out), text);

const redactDeep = <T>(value: T, secrets: readonly string[]): T => {
  if (typeof value === 'string') return redact(value, secrets) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, secrets)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, secrets)])) as T;
  }
  return value;
};

/**
 * The provider as the run sees it: the token it was made with appears in no error and no answer, even
 * when the provider echoes it back. The run is handed only this, never the token, so nothing it records
 * or logs can hold it.
 */
export function guardedProvider(provider: CloudProvider, token: string): CloudProvider {
  const secrets = [token];
  const guard = async <T>(call: () => Promise<T>): Promise<T> => {
    let out: T;
    try {
      out = await call();
    } catch (error) {
      throw new ProviderError(redact(error instanceof Error ? error.message : String(error), secrets));
    }
    return redactDeep(out, secrets);
  };
  return {
    id: provider.id,
    prices: (zone) => guard(() => provider.prices(zone)),
    list: (kind) => guard(() => provider.list(kind)),
    create: (spec) => guard(() => provider.create(spec)),
    remove: (kind, id) => guard(() => provider.remove(kind, id)),
    revokeToken: () => guard(() => provider.revokeToken()),
  };
}
