import { plan, resourceName, stepsOf, stillCosting, type PlannedStep, type ProvisionForm } from './plan.js';
import { ProviderError, RUN_LABEL, type CloudProvider, type Resource, type ResourceKind, type ResourceSpec } from './provider.js';

/**
 * A region's provisioning run (#4646), one step at a time, over the provider interface. Whatever calls
 * `advance` (`RegionRunsDO`'s alarm, `region-runs.ts`) stores the record between steps; the record holds
 * no token and no secret, only names, ids and states.
 *
 * Repeating a step is safe: a step first looks for its resource by its deterministic name AND the run's
 * label, and creates only when it finds none. A create that failed may still have happened (its answer
 * lost) and a list may show a new resource late, so after a failed create the step is `uncertain`: it
 * creates again only once the name has been absent from `lists` lists over `ms`. Never a second one.
 */
export type StepStatus = 'waiting' | 'uncertain' | 'done' | 'refused';

export interface StepRecord {
  readonly key: string;
  readonly status: StepStatus;
  readonly attempts: number;
  readonly id?: string;
  /** A step's outcome beyond an id: the token's, for the last step (`revoked` or `expires`). */
  readonly outcome?: string;
  readonly uncertainSince?: string;
  readonly absentLists?: number;
  /** Creates of this step that failed or were cut off: at `UNCERTAIN_CAP` the step refuses and a person looks. */
  readonly failedCreates?: number;
  readonly error?: string;
}

export interface RunRecord {
  readonly runId: string;
  readonly form: ProvisionForm;
  /** Earlier runs of the same region: what they still cost counts against the ceiling. */
  readonly earlierRunIds: readonly string[];
  readonly steps: readonly StepRecord[];
}

/** Where an access key's secret goes the moment it is made: the region's credential envelope, later. */
export interface KeyVault {
  put(name: string, keyId: string, secret: string): Promise<void>;
  /** The id of the key whose secret is held under `name`, if any. */
  held(name: string): Promise<string | undefined>;
}

export interface RegisterInput {
  readonly regionId: string;
  readonly zone: string;
  readonly baseDomain: string;
  readonly runId: string;
  /** Object storage's endpoint, as its step found it. */
  readonly endpoint: string;
  readonly bucket: string;
  /** The servers, by the names the run gave them: the region's node ids. */
  readonly nodes: readonly string[];
  readonly servers: readonly string[];
}

export interface RunDeps {
  /** The guarded provider (`guardedProvider`): the run never sees the token. */
  readonly provider: CloudProvider;
  readonly vault: KeyVault;
  /**
   * Record the region in the fleet registry; repeating it changes nothing. Answers a reason to refuse
   * when the registry holds something else under the region's id, domain or bucket.
   */
  register(input: RegisterInput): Promise<string | void>;
  now(): Date;
  log(line: Record<string, unknown>): void;
  readonly settle?: { readonly ms: number; readonly lists: number };
  /**
   * Called with the step as `uncertain` just before each create, and awaited: whatever stores the record
   * writes it then, so a run cut off in the middle of a create (a deploy, an evicted object) finds the step
   * uncertain and waits for the name to settle rather than creating a second one.
   */
  beforeCreate?(step: StepRecord): Promise<void>;
}

/** How long a failed create's name must stay absent before the step creates again. */
export const UNCERTAIN_SETTLE = { ms: 120_000, lists: 3 } as const;

/**
 * How many creates of one step may fail, or be cut off, before the step refuses: the run stops and asks a
 * person, rather than paying for a provider that answers nothing.
 */
export const UNCERTAIN_CAP = 3;

export function startRun(runId: string, form: ProvisionForm, earlierRunIds: readonly string[] = []): RunRecord {
  return { runId, form, earlierRunIds, steps: stepsOf(form).map((s) => ({ key: s.key, status: 'waiting', attempts: 0 })) };
}

/** The run's state: `done` when every step is, `refused` when a step refused, else `running`. */
export function runState(record: RunRecord): 'running' | 'done' | 'refused' {
  if (record.steps.some((s) => s.status === 'refused')) return 'refused';
  return record.steps.every((s) => s.status === 'done') ? 'done' : 'running';
}

/** Attempt the first step that is not done, once. A refused run does not move. */
export async function advance(record: RunRecord, deps: RunDeps): Promise<RunRecord> {
  const index = record.steps.findIndex((s) => s.status !== 'done');
  if (index < 0 || record.steps[index]!.status === 'refused') return record;
  return withStep(record, await attempt(record, record.steps[index]!.key, deps));
}

const withStep = (record: RunRecord, step: StepRecord): RunRecord => ({
  ...record,
  steps: record.steps.map((s) => (s.key === step.key ? step : s)),
});

const messageOf = (error: unknown): string =>
  error instanceof ProviderError ? error.message : error instanceof Error ? `${error.name}: ${error.message}` : 'failed';

/** Attempt one step, done or not: a done step attempted again finds what it made and makes nothing. */
export async function attempt(record: RunRecord, key: string, deps: RunDeps): Promise<StepRecord> {
  const planned = stepsOf(record.form).find((s) => s.key === key);
  const current = record.steps.find((s) => s.key === key);
  if (!planned || !current) throw new Error(`no step ${key}`);
  const tried = { ...current, attempts: current.attempts + 1 };
  let next: StepRecord;
  try {
    next = await stepOnce(record, planned, tried, deps);
  } catch (error) {
    next = { ...tried, status: tried.status === 'uncertain' ? 'uncertain' : 'waiting', error: messageOf(error) };
  }
  deps.log({ operation: 'regionProvision', runId: record.runId, step: key, status: next.status, attempts: next.attempts, ...(next.error ? { error: next.error } : {}) });
  return next;
}

async function stepOnce(record: RunRecord, planned: PlannedStep, current: StepRecord, deps: RunDeps): Promise<StepRecord> {
  const { provider } = deps;
  switch (planned.kind) {
    case 'check': {
      const prices = await provider.prices(record.form.zone);
      const earlier = await stillCosting(provider, prices, record.earlierRunIds);
      if ('unpriced' in earlier) return refused(current, `earlier runs hold unpriced items: ${earlier.unpriced.join(', ')}`);
      const priced = plan(record.form, prices, earlier.monthly);
      if ('items' in priced) return refused(current, `unpriced items: ${priced.items.join(', ')}`);
      if (!priced.ok) return refused(current, `${priced.totalMonthly} ${priced.currency} a month, earlier runs included, is above the ceiling of ${priced.ceilingMonthly}`);
      return done(current);
    }
    case 'register': {
      await removeUnheldKeys(record, deps);
      const serverSteps = record.steps.filter((s) => s.key.startsWith('server-'));
      const endpoint = record.steps.find((s) => s.key === 'storage')?.outcome;
      if (!endpoint) return refused(current, 'the object storage answered no endpoint');
      const { regionId, zone, baseDomain } = record.form;
      const refusal = await deps.register({
        regionId, zone, baseDomain, runId: record.runId, endpoint,
        bucket: resourceName(record.runId, 'bucket'),
        nodes: serverSteps.map((s) => resourceName(record.runId, s.key)),
        servers: serverSteps.map((s) => s.id!),
      });
      return refusal ? refused(current, refusal) : done(current);
    }
    case 'revoke':
      return done(current, undefined, await provider.revokeToken());
    case 'access-key':
      return ensureKey(record, planned, current, deps);
    default:
      return ensure(record, planned, planned.kind, current, deps);
  }
}

const done = (s: StepRecord, id?: string, outcome?: string): StepRecord => ({
  key: s.key, status: 'done', attempts: s.attempts, ...(id ? { id } : {}), ...(outcome ? { outcome } : {}),
});
const refused = (s: StepRecord, error: string): StepRecord => ({ key: s.key, status: 'refused', attempts: s.attempts, error });

/** What this run made under this step's name: the name AND the run's exact label. */
async function mine(record: RunRecord, kind: ResourceKind, name: string, deps: RunDeps): Promise<Resource[]> {
  return (await deps.provider.list(kind)).filter((r) => r.name === name && r.labels[RUN_LABEL] === record.runId);
}

/** Absent from enough lists over enough time since the failed create: only then may it be made again. */
function settled(current: StepRecord, deps: RunDeps): boolean {
  const { ms, lists } = deps.settle ?? UNCERTAIN_SETTLE;
  const since = Date.parse(current.uncertainSince ?? '');
  return (current.absentLists ?? 0) >= lists && deps.now().getTime() - since >= ms;
}

const waitAbsent = (current: StepRecord): StepRecord => ({ ...current, absentLists: (current.absentLists ?? 0) + 1 });
const uncertainAfter = (current: StepRecord, deps: RunDeps, error: string): StepRecord => ({
  key: current.key, status: 'uncertain', attempts: current.attempts, uncertainSince: deps.now().toISOString(), absentLists: 0,
  failedCreates: (current.failedCreates ?? 0) + 1, error,
});
const capRefusal = (current: StepRecord): StepRecord | undefined =>
  (current.failedCreates ?? 0) >= UNCERTAIN_CAP
    ? { ...refused(current, `${current.failedCreates} creates of ${current.key} failed or were cut off: a person looks before anything more is made`), failedCreates: current.failedCreates }
    : undefined;
/** A failed create: uncertain, or refused once the cap is reached. */
const uncertain = (current: StepRecord, deps: RunDeps, error: unknown): StepRecord => {
  const next = uncertainAfter(current, deps, messageOf(error));
  return capRefusal(next) ?? next;
};

/** Store the step as uncertain, then create: a create cut off counts as a failed one. */
async function create(current: StepRecord, spec: ResourceSpec, deps: RunDeps): Promise<Resource & { readonly secret?: string }> {
  await deps.beforeCreate?.(uncertainAfter(current, deps, 'a create was in flight'));
  return deps.provider.create(spec);
}

function specOf(record: RunRecord, planned: PlannedStep, kind: ResourceKind) {
  const parentKey = planned.parentKey;
  const parent = parentKey ? record.steps.find((s) => s.key === parentKey)?.id : undefined;
  if (parentKey && !parent) throw new Error(`step ${planned.key} needs ${parentKey} first`);
  return {
    kind,
    name: resourceName(record.runId, planned.key),
    labels: { [RUN_LABEL]: record.runId },
    ...(parent ? { parent } : {}),
    billing: planned.billing,
    config: planned.config,
  };
}

async function ensure(record: RunRecord, planned: PlannedStep, kind: ResourceKind, current: StepRecord, deps: RunDeps): Promise<StepRecord> {
  const spec = specOf(record, planned, kind);
  const [found] = await mine(record, kind, spec.name, deps);
  if (found) return done(current, found.id, found.endpoint);
  if (current.status === 'uncertain') {
    const capped = capRefusal(current);
    if (capped) return capped;
    const waited = waitAbsent(current);
    if (!settled(waited, deps)) return waited;
  }
  try {
    const made = await create(current, spec, deps);
    return done(current, made.id, made.endpoint);
  } catch (error) {
    return uncertain(current, deps, error);
  }
}

/**
 * An access key counts only while its secret is held. A key of this step's name that is not the held one
 * (its secret shown once and lost: a crash, a lost answer, a vault that failed) is removed, and a new one
 * made. Never a key nobody holds.
 */
async function ensureKey(record: RunRecord, planned: PlannedStep, current: StepRecord, deps: RunDeps): Promise<StepRecord> {
  const spec = specOf(record, planned, 'access-key');
  const held = await deps.vault.held(spec.name);
  const keys = await mine(record, 'access-key', spec.name, deps);
  let removed = 0;
  for (const key of keys) {
    if (key.id === held) continue;
    await deps.provider.remove('access-key', key.id);
    removed++;
  }
  if (held && keys.some((k) => k.id === held)) return done(current, held);
  if (current.status === 'uncertain') {
    const capped = capRefusal(current);
    if (capped) return capped;
  }
  if (current.status === 'uncertain' && removed === 0) {
    const waited = waitAbsent(current);
    if (!settled(waited, deps)) return waited;
  }
  let made: Resource & { secret?: string };
  try {
    made = await create(current, spec, deps);
  } catch (error) {
    return uncertain(current, deps, error);
  }
  try {
    if (!made.secret) throw new Error(`the provider answered key ${spec.name} without its secret`);
    await deps.vault.put(spec.name, made.id, made.secret);
  } catch (error) {
    // Its secret is gone: remove the key now. Should that fail too, the next attempt finds it unheld.
    await deps.provider.remove('access-key', made.id).catch(() => undefined);
    throw error;
  }
  return done(current, made.id);
}

/** Before the region is registered: every access key with this run's label is one whose secret is held. */
async function removeUnheldKeys(record: RunRecord, deps: RunDeps): Promise<void> {
  for (const key of await deps.provider.list('access-key')) {
    if (key.labels[RUN_LABEL] !== record.runId) continue;
    if ((await deps.vault.held(key.name)) !== key.id) await deps.provider.remove('access-key', key.id);
  }
}

export class UndoRefused extends Error {
  override name = 'UndoRefused';
}

const UNDO_ORDER: readonly ResourceKind[] = ['firewall', 'server', 'network', 'access-key', 'user', 'bucket', 'storage'];

/**
 * Remove what a run made, found at the provider by the run's EXACT label: never by name or prefix, so a
 * neighbour run and an unlabelled resource are untouched, and it works without the run's record. Refused
 * while the region serves apps. The bucket and its storage stay unless `deleteBucket` is confirmed. The
 * token is revoked last.
 */
export async function undo(
  run: { readonly runId: string; readonly regionId: string },
  deps: { readonly provider: CloudProvider; serves(regionId: string): Promise<boolean>; log(line: Record<string, unknown>): void },
  options: { readonly deleteBucket?: boolean } = {},
): Promise<{ removed: Resource[]; kept: Resource[]; token: 'revoked' | 'expires' }> {
  if (await deps.serves(run.regionId)) {
    throw new UndoRefused(`region ${run.regionId} serves apps: take its placements away before removing it`);
  }
  const removed: Resource[] = [];
  const kept: Resource[] = [];
  for (const kind of UNDO_ORDER) {
    for (const r of await deps.provider.list(kind)) {
      if (r.labels[RUN_LABEL] !== run.runId) continue;
      if (!options.deleteBucket && (kind === 'bucket' || kind === 'storage')) {
        kept.push(r);
        continue;
      }
      await deps.provider.remove(kind, r.id);
      removed.push(r);
    }
  }
  const token = await deps.provider.revokeToken();
  deps.log({ operation: 'regionUndo', runId: run.runId, removed: removed.length, kept: kept.length, token });
  return { removed, kept, token };
}
