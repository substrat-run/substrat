import { NODE_FIREWALL, plan, resourceName, stepsOf, stillCosting, type EarlierRun, type PlannedStep, type ProvisionForm } from './plan.js';
import { LABELLED_KINDS, ProviderError, RUN_LABEL, type CloudProvider, type LabelledKind, type Resource, type ResourceKind, type ResourceSpec } from './provider.js';

/**
 * A region's provisioning run (#4646), one step at a time, over the provider interface. The record holds
 * no token and no secret, only names, ids, states and our own words for what went wrong: never a
 * provider's or a vault's text.
 *
 * What this code guarantees, and what it asks of whatever stores the record:
 *
 * - **Never a second resource.** A step looks for its resource first: a labelled kind by the run's label
 *   and its name, any other by its name inside what the run made to hold it. Before every create the
 *   step is handed to `persist` as `creating`, and the create is called only once that resolved. A step
 *   found `creating` (the process ended mid-create) or `uncertain` (the create failed: it may still have
 *   happened) creates again only after its name has been absent from enough lists over enough time. The
 *   storer's half: `persist` resolves only once the record is durably written.
 * - **One live run per region.** The check step refuses while `otherLiveRuns` names any. The storer's
 *   half: it knows the region's runs, and lets one live at a time.
 * - **A stopped run makes nothing more.** `advance` does not move a record that is `stopped`, and `undo`
 *   removes only from one. The storer's half: it stores the stop before it calls `undo`, and its stepping
 *   reads the stored record.
 */
export type StepStatus = 'waiting' | 'creating' | 'uncertain' | 'done' | 'refused';

export interface StepRecord {
  readonly key: string;
  readonly status: StepStatus;
  readonly attempts: number;
  readonly id?: string;
  /** A step's outcome beyond an id: storage's endpoint, the token's fate for the last step. */
  readonly outcome?: string;
  /** When the last create began: a `creating` or `uncertain` step settles from here. */
  readonly since?: string;
  readonly absentLists?: number;
  /** Creates of this step begun and not seen to succeed: at `UNCERTAIN_CAP` the step refuses and a person looks. */
  readonly failedCreates?: number;
  /** Our own words, never a provider's or a vault's. */
  readonly error?: string;
}

export interface RunRecord {
  readonly runId: string;
  readonly form: ProvisionForm;
  /** Earlier runs of the same region: what they still cost counts against the ceiling. */
  readonly earlierRuns: readonly EarlierRun[];
  readonly steps: readonly StepRecord[];
  /** Why the run was stopped. A stopped record does not move again. */
  readonly stopped?: string;
}

/** Where an access key's secret goes the moment it is made. */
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
   * Store the record, and resolve only once it is durably written. Called with the step `creating`
   * before every create; the create waits for it.
   */
  persist(record: RunRecord): Promise<void>;
  /** The region's other runs that are not finished, stopped or cancelled. */
  otherLiveRuns(): Promise<readonly string[]>;
  /**
   * Record the region in the fleet registry; repeating it changes nothing. Answers a reason to refuse
   * when the registry holds something else under the region's id, domain or bucket.
   */
  register(input: RegisterInput): Promise<string | void>;
  now(): Date;
  log(line: Record<string, unknown>): void;
  readonly settle?: Settle;
}

export interface Settle {
  readonly ms: number;
  readonly lists: number;
}

/** How long a create that may have happened must stay absent before the step creates again. */
export const UNCERTAIN_SETTLE: Settle = { ms: 120_000, lists: 3 };

/** Creates of one step begun and not seen to succeed before the step refuses and a person looks. */
export const UNCERTAIN_CAP = 3;

/** A failure in our own words: the only text besides a provider's code that reaches a record or a log. */
class StepFailure extends Error {}

export function startRun(runId: string, form: ProvisionForm, earlierRuns: readonly EarlierRun[] = []): RunRecord {
  return { runId, form, earlierRuns, steps: stepsOf(form).map((s) => ({ key: s.key, status: 'waiting', attempts: 0 })) };
}

export const stopRun = (record: RunRecord, reason: string): RunRecord => (record.stopped ? record : { ...record, stopped: reason });

/** The run's state: `stopped` once stopped, `done` when every step is, `refused` when a step refused, else `running`. */
export function runState(record: RunRecord): 'running' | 'done' | 'refused' | 'stopped' {
  if (record.stopped) return 'stopped';
  if (record.steps.some((s) => s.status === 'refused')) return 'refused';
  return record.steps.every((s) => s.status === 'done') ? 'done' : 'running';
}

/** Attempt the first step that is not done, once. A refused or stopped run does not move. */
export async function advance(record: RunRecord, deps: RunDeps): Promise<RunRecord> {
  if (record.stopped) return record;
  const step = record.steps.find((s) => s.status !== 'done');
  if (!step || step.status === 'refused') return record;
  return withStep(record, await attempt(record, step.key, deps));
}

const withStep = (record: RunRecord, step: StepRecord): RunRecord => ({
  ...record,
  steps: record.steps.map((s) => (s.key === step.key ? step : s)),
});

const wordsOf = (error: unknown, kind: string): string =>
  error instanceof ProviderError ? error.message : error instanceof StepFailure ? error.message : `the ${kind} step failed`;

/** Attempt one step, done or not: a done step attempted again finds what it made and makes nothing. */
export async function attempt(record: RunRecord, key: string, deps: RunDeps): Promise<StepRecord> {
  if (record.stopped) throw new Error(`run ${record.runId} is stopped`);
  const planned = stepsOf(record.form).find((s) => s.key === key);
  const current = record.steps.find((s) => s.key === key);
  if (!planned || !current) throw new Error(`no step ${key}`);
  const tried: StepRecord = { ...current, attempts: current.attempts + 1 };
  const box: { persisted?: StepRecord } = {};
  let next: StepRecord;
  try {
    next = await stepOnce({ record, planned, current: tried, deps, box });
  } catch (error) {
    const base = box.persisted ?? tried;
    const unsure = base.status === 'creating' || base.status === 'uncertain';
    next = { ...base, status: unsure ? 'uncertain' : 'waiting', error: wordsOf(error, planned.kind) };
  }
  deps.log({ operation: 'regionProvision', runId: record.runId, step: key, status: next.status, attempts: next.attempts, ...(next.error ? { error: next.error } : {}) });
  return next;
}

interface StepContext {
  readonly record: RunRecord;
  readonly planned: PlannedStep;
  readonly current: StepRecord;
  readonly deps: RunDeps;
  readonly box: { persisted?: StepRecord };
}

async function stepOnce(c: StepContext): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  const { provider } = deps;
  switch (planned.kind) {
    case 'check': {
      const live = await deps.otherLiveRuns();
      const prices = await provider.prices(record.form.zone);
      const earlier = await stillCosting(provider, prices, record.earlierRuns);
      if ('unpriced' in earlier) return refused(current, `earlier runs hold items the price list does not price: ${earlier.unpriced.join(', ')}`);
      const priced = plan(record.form, prices, earlier.monthly, live);
      if ('runs' in priced) return refused(current, `run ${priced.runs.join(', ')} of this region is live: one run at a time`);
      if ('items' in priced) return refused(current, `the price list does not price ${priced.items.join(', ')}`);
      if (!priced.ok) return refused(current, `${priced.totalMonthly} ${priced.currency} a month, earlier runs included, is above the ceiling of ${priced.ceilingMonthly}`);
      return done(current);
    }
    case 'firewall': {
      await provider.setFirewall(idOf(record, planned.parentKey!), NODE_FIREWALL);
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
      return ensureKey(c);
    default:
      return ensure(c, planned.kind);
  }
}

const done = (s: StepRecord, id?: string, outcome?: string): StepRecord => ({
  key: s.key, status: 'done', attempts: s.attempts, ...(id ? { id } : {}), ...(outcome ? { outcome } : {}),
});
const refused = (s: StepRecord, error: string): StepRecord => ({
  key: s.key, status: 'refused', attempts: s.attempts, ...(s.failedCreates ? { failedCreates: s.failedCreates } : {}), error,
});

/** The provider id of an earlier step's resource. */
function idOf(record: RunRecord, key: string): string {
  const id = record.steps.find((s) => s.key === key)?.id;
  if (!id) throw new Error(`step ${key} has made nothing yet`);
  return id;
}

const isLabelled = (kind: ResourceKind): kind is LabelledKind => (LABELLED_KINDS as readonly string[]).includes(kind);

function specOf(record: RunRecord, planned: PlannedStep, kind: ResourceSpec['kind']): ResourceSpec {
  return {
    kind,
    name: kind === 'access-key' ? '' : resourceName(record.runId, planned.key),
    ...(isLabelled(kind) ? { labels: { [RUN_LABEL]: record.runId } } : {}),
    ...(planned.parentKey ? { parent: idOf(record, planned.parentKey) } : {}),
    config: planned.config,
  };
}

/** What this run made under this step: a labelled kind by label and name, a child by name inside its parent. */
async function findMine(record: RunRecord, spec: ResourceSpec, deps: RunDeps): Promise<Resource | undefined> {
  const kind = spec.kind;
  const listed = isLabelled(kind)
    ? await deps.provider.labelled(kind, record.runId)
    : await deps.provider.children(kind as Exclude<typeof kind, LabelledKind | 'access-key'>, spec.parent!);
  return listed.find((r) => r.name === spec.name && (!isLabelled(kind) || r.labels[RUN_LABEL] === record.runId));
}

/** Absent from enough lists over enough time since the create began: only then may it be made again. */
function settled(step: StepRecord, deps: RunDeps): boolean {
  const { ms, lists } = deps.settle ?? UNCERTAIN_SETTLE;
  return (step.absentLists ?? 0) >= lists && deps.now().getTime() - Date.parse(step.since ?? '') >= ms;
}

const unsure = (s: StepRecord): boolean => s.status === 'creating' || s.status === 'uncertain';
const waitAbsent = (s: StepRecord): StepRecord => ({ ...s, status: 'uncertain', absentLists: (s.absentLists ?? 0) + 1 });
const capRefusal = (s: StepRecord): StepRecord | undefined =>
  (s.failedCreates ?? 0) >= UNCERTAIN_CAP
    ? refused(s, `${s.failedCreates} creates of ${s.key} began and were not seen to succeed: a person looks before anything more is made`)
    : undefined;

/** A step that may have created something waits until its name has settled; a capped one refuses. */
function holdBack(current: StepRecord, deps: RunDeps, removed = 0): StepRecord | undefined {
  if (!unsure(current)) return undefined;
  const capped = capRefusal(current);
  if (capped) return capped;
  if (removed > 0) return undefined; // what showed up was removed: nothing of ours is left unseen
  const waited = waitAbsent(current);
  return settled(waited, deps) ? undefined : waited;
}

/** Store the step `creating`, then create. Whatever happens next, the stored record says a create may have happened. */
async function create(c: StepContext, spec: ResourceSpec): Promise<{ made: Resource & { readonly secret?: string } } | { step: StepRecord }> {
  const { record, current, deps, box } = c;
  const creating: StepRecord = {
    key: current.key, status: 'creating', attempts: current.attempts, since: deps.now().toISOString(), absentLists: 0,
    failedCreates: (current.failedCreates ?? 0) + 1,
  };
  await deps.persist(withStep(record, creating));
  box.persisted = creating;
  try {
    return { made: await deps.provider.create(spec) };
  } catch (error) {
    const next: StepRecord = { ...creating, status: 'uncertain', error: wordsOf(error, spec.kind) };
    return { step: capRefusal(next) ?? next };
  }
}

async function ensure(c: StepContext, kind: ResourceSpec['kind']): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  const spec = specOf(record, planned, kind);
  const found = await findMine(record, spec, deps);
  if (found) return done(current, found.id, found.endpoint);
  const held = holdBack(current, deps);
  if (held) return held;
  const made = await create(c, spec);
  return 'step' in made ? made.step : done(current, made.made.id, made.made.endpoint);
}

/**
 * An access key has no name and no label: it is found by its id under its user, and counts only while
 * its secret is held. A key under the user that is not the held one (its secret shown once and lost) is
 * removed, and a new one made. Never a key nobody holds.
 */
async function ensureKey(c: StepContext): Promise<StepRecord> {
  const { record, planned, current, deps } = c;
  const spec = specOf(record, planned, 'access-key');
  const name = resourceName(record.runId, planned.key);
  const held = await deps.vault.held(name);
  const keys = await deps.provider.children('access-key', spec.parent!);
  let removed = 0;
  for (const key of keys) {
    if (key.id === held) continue;
    await deps.provider.remove('access-key', key.id);
    removed++;
  }
  if (held && keys.some((k) => k.id === held)) return done(current, held);
  const holding = holdBack(current, deps, removed);
  if (holding) return holding;
  const made = await create(c, spec);
  if ('step' in made) return made.step;
  try {
    if (!made.made.secret) throw new StepFailure('the provider answered the key without its secret');
    await deps.vault.put(name, made.made.id, made.made.secret);
  } catch (error) {
    // Its secret is gone: remove the key now. Should that fail too, the next attempt finds it unheld.
    await deps.provider.remove('access-key', made.made.id).catch(() => undefined);
    throw error instanceof StepFailure ? error : new StepFailure('the vault did not keep the key secret');
  }
  return done(current, made.made.id);
}

/** Before the region is registered: every access key under the run's users is one whose secret is held. */
async function removeUnheldKeys(record: RunRecord, deps: RunDeps): Promise<void> {
  for (const planned of stepsOf(record.form).filter((s) => s.kind === 'access-key')) {
    const held = await deps.vault.held(resourceName(record.runId, planned.key));
    for (const key of await deps.provider.children('access-key', idOf(record, planned.parentKey!))) {
      if (key.id !== held) await deps.provider.remove('access-key', key.id);
    }
  }
}

export class UndoRefused extends Error {
  override name = 'UndoRefused';
}

export interface UndoOutcome {
  readonly removed: readonly Resource[];
  readonly kept: readonly Resource[];
  /** Each removal or list that failed, in our words. Undo went on past it. */
  readonly failed: readonly { readonly kind: ResourceKind; readonly id: string; readonly error: string }[];
  /** What still carries the run's label after the removals. */
  readonly remaining: readonly Resource[];
  /** Steps a person accepted as possibly having made something no list showed. */
  readonly unaccounted: readonly string[];
  /** The token is revoked only when nothing failed, nothing remains and nothing is unaccounted for. */
  readonly token: 'revoked' | 'expires' | 'not-revoked';
}

export interface UndoDeps {
  readonly provider: CloudProvider;
  /** Whether the region has apps placed on it. */
  serves(regionId: string): Promise<boolean>;
  log(line: Record<string, unknown>): void;
  now(): Date;
  readonly settle?: Settle;
}

/**
 * Remove what a stopped run made: its servers (stopped, then removed with their disks), its network, and
 * its object storage with the buckets, users and keys it holds, or with `deleteBucket` unset, its users
 * and keys only. Found by the run's exact label, so a neighbour run and anything unlabelled are untouched.
 *
 * The region is the record's own, never the caller's: refused while it serves apps. Refused while a step
 * is `creating` or `uncertain` and its name has not settled; once it has, refused unless the person
 * accepts that something may remain (`acceptUnaccounted`). Goes on past a removal that fails, and records
 * each. Revokes the token only when everything is accounted for: otherwise it is left to expire, so a
 * later undo with it can still find what remains.
 */
export async function undo(
  record: RunRecord,
  deps: UndoDeps,
  options: { readonly deleteBucket?: boolean; readonly acceptUnaccounted?: boolean } = {},
): Promise<UndoOutcome> {
  const { runId } = record;
  const regionId = record.form.regionId;
  if (!record.stopped) throw new UndoRefused(`run ${runId} is not stopped: stop it first, so it makes nothing more`);
  if (await deps.serves(regionId)) throw new UndoRefused(`region ${regionId} serves apps: take its placements away before removing it`);
  const unaccounted = record.steps.filter(unsure);
  const { ms } = deps.settle ?? UNCERTAIN_SETTLE;
  for (const s of unaccounted) {
    const until = Date.parse(s.since ?? '') + ms;
    if (!(deps.now().getTime() >= until)) {
      throw new UndoRefused(`step ${s.key} may still show what it made until ${new Date(until).toISOString()}: undo after that`);
    }
  }
  if (unaccounted.length > 0 && !options.acceptUnaccounted) {
    throw new UndoRefused(`steps ${unaccounted.map((s) => s.key).join(', ')} may have made something no list shows: confirm the undo without them`);
  }

  const removed: Resource[] = [];
  const kept: Resource[] = [];
  const failed: { kind: ResourceKind; id: string; error: string }[] = [];
  const tryTo = async (kind: ResourceKind, id: string, call: () => Promise<void>): Promise<boolean> => {
    try {
      await call();
      return true;
    } catch (error) {
      const words = wordsOf(error, kind);
      failed.push({ kind, id, error: words });
      deps.log({ operation: 'regionUndo', runId, regionId, kind, id, error: words });
      return false;
    }
  };
  const listed = async (kind: LabelledKind): Promise<readonly Resource[]> => {
    let out: readonly Resource[] = [];
    await tryTo(kind, '(list)', async () => {
      out = (await deps.provider.labelled(kind, runId)).filter((r) => r.labels[RUN_LABEL] === runId);
    });
    return out;
  };

  for (const server of await listed('server')) {
    const gone = await tryTo('server', server.id, async () => {
      await deps.provider.stopServer(server.id);
      await deps.provider.remove('server', server.id);
    });
    if (gone) removed.push(server);
  }
  for (const network of await listed('network')) {
    if (await tryTo('network', network.id, () => deps.provider.remove('network', network.id))) removed.push(network);
  }
  for (const storage of await listed('storage')) {
    if (options.deleteBucket) {
      if (await tryTo('storage', storage.id, () => deps.provider.remove('storage', storage.id))) removed.push(storage);
      continue;
    }
    let users: readonly Resource[] = [];
    let buckets: readonly Resource[] = [];
    await tryTo('user', `${storage.id}/(list)`, async () => {
      users = await deps.provider.children('user', storage.id);
      buckets = await deps.provider.children('bucket', storage.id);
    });
    for (const user of users) {
      if (await tryTo('user', user.id, () => deps.provider.remove('user', user.id))) removed.push(user);
    }
    kept.push(storage, ...buckets);
  }

  const remaining = [
    ...(await listed('server')),
    ...(await listed('network')),
    ...(options.deleteBucket ? await listed('storage') : []),
  ];
  let token: UndoOutcome['token'] = 'not-revoked';
  if (failed.length === 0 && remaining.length === 0 && unaccounted.length === 0) {
    await tryTo('server', '(token)', async () => {
      token = await deps.provider.revokeToken();
    });
  }
  deps.log({
    operation: 'regionUndo', runId, regionId, removed: removed.length, kept: kept.length, failed: failed.length,
    remaining: remaining.length, unaccounted: unaccounted.map((s) => s.key), token,
  });
  return { removed, kept, failed, remaining, unaccounted: unaccounted.map((s) => s.key), token };
}
