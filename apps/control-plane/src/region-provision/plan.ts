import { addDecimal, compareDecimal, fleetRegionCredentials, fleetRegionRegistration, mulDecimal, mulDivDecimal, z } from '@substrat-run/contracts';
import { RUN_LABEL, type BillingLine, type CloudProvider, type PriceList, type ResourceKind } from './provider.js';

/** Two workerd nodes in one zone: the cluster needs no vote, so two are enough (#4642). */
export const REGION_NODES_DEFAULT = 2;
/**
 * The default server size, named here and nowhere else. It stays open until the bridge's memory run has
 * been done (#5274), and changes in this one place when it has.
 */
export const REGION_SERVER_PLAN_DEFAULT = '2xCPU-4GB';
export const REGION_DISK_GB_DEFAULT = 50;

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
  })
  .strict();
export type ProvisionForm = z.infer<typeof provisionForm>;

export type StepKind = 'check' | ResourceKind | 'register' | 'revoke';

/** One step of a run, in the order it runs. `name` is the run's and the step's alone. */
export interface PlannedStep {
  readonly key: string;
  readonly kind: StepKind;
  readonly parentKey?: string;
  readonly billing: readonly BillingLine[];
  readonly config: Readonly<Record<string, string | number>>;
}

/** The name a step's resource gets: the same on every try, so a lost answer can be found again. */
export const resourceName = (runId: string, key: string): string => `sr-${runId.toLowerCase()}-${key}`;

export function stepsOf(form: ProvisionForm): PlannedStep[] {
  const nodes = Array.from({ length: form.nodes }, (_, i) => i + 1);
  return [
    { key: 'check', kind: 'check', billing: [], config: {} },
    { key: 'storage', kind: 'storage', billing: [{ item: 'object-storage', quantity: 1 }], config: { zone: form.zone } },
    { key: 'bucket', kind: 'bucket', parentKey: 'storage', billing: [], config: {} },
    { key: 'user-nodes', kind: 'user', parentKey: 'storage', billing: [], config: { access: 'read-write' } },
    { key: 'user-deploy', kind: 'user', parentKey: 'storage', billing: [], config: { access: 'deploy' } },
    { key: 'key-nodes', kind: 'access-key', parentKey: 'user-nodes', billing: [], config: {} },
    { key: 'key-deploy', kind: 'access-key', parentKey: 'user-deploy', billing: [], config: {} },
    { key: 'network', kind: 'network', billing: [{ item: 'private-network', quantity: 1 }], config: { zone: form.zone } },
    ...nodes.map((n): PlannedStep => ({
      key: `server-${n}`,
      kind: 'server',
      parentKey: 'network',
      billing: [
        { item: `server:${form.serverPlan}`, quantity: 1 },
        { item: 'disk-gb', quantity: form.diskGb },
        { item: 'ipv4', quantity: 1 },
      ],
      config: { zone: form.zone, plan: form.serverPlan, diskGb: form.diskGb },
    })),
    ...nodes.map((n): PlannedStep => ({ key: `firewall-${n}`, kind: 'firewall', parentKey: `server-${n}`, billing: [], config: { inbound: 'private-network-only' } })),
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

/** Price billing lines from the list. An item the list does not price is returned, never counted as free. */
export function priceLines(step: string, billing: readonly BillingLine[], prices: PriceList): { lines: PriceLine[]; unpriced: string[] } {
  const lines: PriceLine[] = [];
  const unpriced: string[] = [];
  for (const { item, quantity } of billing) {
    const price = prices.items[item];
    if (!price) {
      unpriced.push(item);
      continue;
    }
    const amount = mulDecimal(String(quantity), price.amount);
    lines.push(
      price.per === 'hour'
        ? { step, item, quantity, hourly: amount, monthly: mulDecimal(String(prices.hoursPerMonth), amount) }
        : { step, item, quantity, hourly: mulDivDecimal(amount, '1', prices.hoursPerMonth), monthly: amount },
    );
  }
  return { lines, unpriced };
}

const sum = (values: readonly string[]): string => values.reduce((a, b) => addDecimal(a, b), '0');

export type Plan =
  | { readonly ok: false; readonly refused: 'unpriced'; readonly items: readonly string[] }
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
    };

/** Form in, ordered steps and price out. Refused above the ceiling, earlier runs' cost included, or on any unpriced item. */
export function plan(form: ProvisionForm, prices: PriceList, earlierMonthly = '0'): Plan {
  const steps = stepsOf(form);
  const priced = steps.map((s) => priceLines(s.key, s.billing, prices));
  const unpriced = [...new Set(priced.flatMap((p) => p.unpriced))];
  if (unpriced.length > 0) return { ok: false, refused: 'unpriced', items: unpriced };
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
  };
}

/**
 * What resources of earlier runs still cost a month, found at the provider by each run's exact label. An
 * item the list does not price makes the answer unknown, never zero.
 */
export async function stillCosting(
  provider: CloudProvider,
  prices: PriceList,
  runIds: readonly string[],
): Promise<{ monthly: string } | { unpriced: readonly string[] }> {
  if (runIds.length === 0) return { monthly: '0' };
  const kinds: ResourceKind[] = ['storage', 'bucket', 'user', 'access-key', 'network', 'server', 'firewall'];
  const lines: PriceLine[] = [];
  const unpriced: string[] = [];
  for (const kind of kinds) {
    for (const r of await provider.list(kind)) {
      const run = r.labels[RUN_LABEL];
      if (run === undefined || !runIds.includes(run)) continue;
      const priced = priceLines(r.name, r.billing, prices);
      lines.push(...priced.lines);
      unpriced.push(...priced.unpriced);
    }
  }
  return unpriced.length > 0 ? { unpriced: [...new Set(unpriced)] } : { monthly: sum(lines.map((l) => l.monthly)) };
}
