import { addDecimal, compareDecimal, fleetRegionCredentials, fleetRegionRegistration, mulDecimal, mulDivDecimal, z } from '@substrat-run/contracts';
import { RUN_LABEL, type CloudProvider, type FirewallRule, type PriceList, type ResourceKind } from './provider.js';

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
  })
  .strict();
export type ProvisionForm = z.infer<typeof provisionForm>;

/** What a resource is billed as while it exists: price-list items and their quantities. */
export interface BillingLine {
  readonly item: string;
  readonly quantity: number;
}

export type StepKind = 'check' | Exclude<ResourceKind, 'disk'> | 'firewall' | 'register' | 'revoke';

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
export const resourceName = (runId: string, key: string): string => `sr-${runId.toLowerCase()}-${key}`;
/** The name the provider gives a server's disk, from the server's: it carries the server's labels too. */
export const diskName = (serverName: string): string => `${serverName}-disk`;
/** Whether a name is one this run gave: its prefix carries the run's id. */
export const namedByRun = (runId: string, name: string): boolean => name.startsWith(`sr-${runId.toLowerCase()}-`);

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
    { key: 'user-nodes', kind: 'user', parentKey: 'storage', billing: [], config: { access: 'read-write' } },
    { key: 'user-deploy', kind: 'user', parentKey: 'storage', billing: [], config: { access: 'deploy' } },
    { key: 'key-nodes', kind: 'access-key', parentKey: 'user-nodes', billing: [], config: {} },
    { key: 'key-deploy', kind: 'access-key', parentKey: 'user-deploy', billing: [], config: {} },
    { key: 'network', kind: 'network', billing: [{ item: 'private-network', quantity: 1 }], config: { zone: form.zone } },
    ...nodes.map((n): PlannedStep => ({
      key: `server-${n}`,
      kind: 'server',
      parentKey: 'network',
      billing: serverBilling(form.serverPlan, form.diskGb),
      config: { zone: form.zone, plan: form.serverPlan, diskGb: form.diskGb },
    })),
    ...nodes.map((n): PlannedStep => ({ key: `firewall-${n}`, kind: 'firewall', parentKey: `server-${n}`, billing: [], config: {} })),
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

/**
 * Form in, ordered steps and price out. Refused while another run of the region is live (one at a time,
 * so two runs cannot each pass the ceiling), on any unpriced item, and above the ceiling with what
 * earlier stopped runs still cost included.
 */
export function plan(form: ProvisionForm, prices: PriceList, earlierMonthly = '0', liveRuns: readonly string[] = []): Plan {
  if (liveRuns.length > 0) return { ok: false, refused: 'live-run', runs: liveRuns };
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
      ...(await mine('server')).map((r) => ({ name: r.name, billing: [{ item: `server:${r.plan ?? run.form.serverPlan}`, quantity: 1 }, { item: 'ipv4', quantity: 1 }] })),
      ...(await mine('disk')).map((r) => ({ name: r.name, billing: [{ item: 'disk-gb', quantity: r.sizeGb ?? run.form.diskGb }] })),
      ...(await mine('network')).map((r) => ({ name: r.name, billing: [{ item: 'private-network', quantity: 1 }] })),
      ...(await mine('storage')).map((r) => ({ name: r.name, billing: [{ item: 'object-storage', quantity: 1 }] })),
    ];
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
