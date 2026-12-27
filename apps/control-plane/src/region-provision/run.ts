import { diskName, NODE_FIREWALL, plan, resourceName, stepsOf, stillCosting, type EarlierRun, type PlannedStep, type ProvisionForm } from './plan.js';
import { CREATE_TIMEOUT_MS, LABELLED_KINDS, ProviderError, RUN_LABEL, type ChildKind, type CloudProvider, type LabelledKind, type Resource, type ResourceKind, type ResourceSpec } from './provider.js';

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
 * - **Every write is conditional.** Each record carries a revision (`rev`); each record the run hands
 *   `persist` is one past the record it read, and `advance` writes its own result through `persist` too.
 *   The storer's half: `persist` writes only when the stored record's `rev` is the one before and the
 *   stored record is not stopped, and otherwise throws `RecordChanged`, on which nothing is created and
 *   `advance` throws it on. So a stop stored while a step is in flight (`stopRun` raises `rev`) is never
 *   written over, and the run makes nothing after it. The storer also runs one `advance` per run at a
 *   time; should two overlap, the second's `persist` is refused before its create.
 * - **One live run per region.** The check step refuses while `otherLiveRuns` names any. The storer's
 *   half: it counts a run as live from the moment it is stored, and lets one live at a time.
 * - **A stopped run makes nothing more.** `advance` does not move a record that is `stopped`, and `undo`
 *   removes only from one. The storer's half: it stores the stop before it calls `undo`.
 * - **Registering is written down before it happens.** The register step is stored `registering` through
 *   `persist` before the fleet registry is written, and stays `registering` if the write throws, so a
 *   stop stored first refuses it and a record never forgets that the region may be registered. `undo`
 *   then asks the registry itself (`registered`) and settles on its answer: while the registry holds the
 *   region as this run registered it, undo refuses (the region is removed instead); when it does not, a
 *   `registering` step goes back to `waiting`; when it cannot be read, undo refuses rather than guess.
 */
export type StepStatus = 'waiting' | 'creating' | 'uncertain' | 'registering' | 'done' | 'refused';

export interface StepRecord {
  readonly key: string;
  readonly status: StepStatus;
  readonly attempts: number;
  readonly id?: string;
  /** A step's outcome beyond an id: storage's endpoint, the token's fate for the last step. */
  readonly outcome?: string;
  /** When the last create began (or the registry write, for `registering`): an unsure step settles from here. */
  readonly since?: string;
  readonly absentLists?: number;
  /** Creates of this step begun and not seen to succeed: at `UNCERTAIN_CAP` the step refuses and a person looks. */
  readonly failedCreates?: number;
  /** Our own words, never a provider's or a vault's. */
  readonly error?: string;
  /** A `creating` or `uncertain` step whose resource an undo found and dealt with: nothing of it is unseen. */
  readonly accounted?: boolean;
}

export interface RunRecord {
  /** The record's revision: every write is one past the record it was made from. */
  readonly rev: number;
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
   * Store the record, and resolve only once it is durably written, ONLY IF the stored record's `rev` is
   * `record.rev - 1` and it is not stopped; otherwise throw `RecordChanged` and write nothing. Called with
   * the step `creating` before every create (the create waits for it), and with `advance`'s result.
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

if (!(UNCERTAIN_SETTLE.ms > CREATE_TIMEOUT_MS)) throw new Error('a create must time out before its step settles');

/**
 * Attempts of the revoke step, once the region is registered. When all fail, the run still ends `done`,
 * its step saying the token was NOT revoked: the region is registered and serves, so stopping the run to
 * undo it would be wrong. Staff revoke the token by hand at the provider; the stored copy is wiped at the end.
 */
export const REVOKE_ATTEMPTS = 3;

/** Creates of one step begun and not seen to succeed before the step refuses and a person looks. */
export const UNCERTAIN_CAP = 3;

/** A failure in our own words: the only text besides a provider's code that reaches a record or a log. */
class StepFailure extends Error {}

/** The storer refused a write: the stored record moved on (a stop, another step) since this one was read. */
export class RecordChanged extends Error {
  override name = 'RecordChanged';
}

export function startRun(runId: string, form: ProvisionForm, earlierRuns: readonly EarlierRun[] = []): RunRecord {
  return { rev: 0, runId, form, earlierRuns, steps: stepsOf(form).map((s) => ({ key: s.key, status: 'waiting', attempts: 0 })) };
}

/** The record, stopped. Its `rev` moves on, so a write made from the record before the stop is refused. */
export const stopRun = (record: RunRecord, reason: string): RunRecord => (record.stopped ? record : { ...record, rev: record.rev + 1, stopped: reason });

/** The run's state: `stopped` once stopped, `done` when every step is, `refused` when a step refused, else `running`. */
export function runState(record: RunRecord): 'running' | 'done' | 'refused' | 'stopped' {
  if (record.stopped) return 'stopped';
  if (record.steps.some((s) => s.status === 'refused')) return 'refused';
  return record.steps.every((s) => s.status === 'done') ? 'done' : 'running';
}

/**
 * Attempt the first step that is not done, once, and store the result through `persist`. A refused or
 * stopped run does not move. Throws `RecordChanged` when the storer refused a write: the caller reads the
 * stored record again rather than going on from this one.
 */
export async function advance(record: RunRecord, deps: RunDeps): Promise<RunRecord> {
  if (record.stopped) return record;
  const step = record.steps.find((s) => s.status !== 'done');
  if (!step || step.status === 'refused') return record;
  const revs = { rev: record.rev };
  const next = await attemptAt(record, step.key, deps, revs);
  const out: RunRecord = { ...withStep(record, next), rev: revs.rev + 1 };
  await deps.persist(out);
  return out;
}

const withStep = (record: RunRecord, step: StepRecord): RunRecord => ({
  ...record,
  steps: record.steps.map((s) => (s.key === step.key ? step : s)),
});

const wordsOf = (error: unknown, kind: string): string =>
  error instanceof ProviderError ? error.message : error instanceof StepFailure ? error.message : `the ${kind} step failed`;

/**
 * Attempt one step, done or not: a done step attempted again finds what it made and makes nothing. Stores
 * only the `creating` step before a create; the step it answers is the caller's to store.
 */
export function attempt(record: RunRecord, key: string, deps: RunDeps): Promise<StepRecord> {
  return attemptAt(record, key, deps, { rev: record.rev });
}

async function attemptAt(record: RunRecord, key: string, deps: RunDeps, revs: { rev: number }): Promise<StepRecord> {
  if (record.stopped) throw new Error(`run ${record.runId} is stopped`);
  const planned = stepsOf(record.form).find((s) => s.key === key);
  const current = record.steps.find((s) => s.key === key);
  if (!planned || !current) throw new Error(`no step ${key}`);
  const tried: StepRecord = { ...current, attempts: current.attempts + 1 };
  const box: { persisted?: StepRecord; revs: { rev: number } } = { revs };
  let next: StepRecord;
  try {
    next = await stepOnce({ record, planned, current: tried, deps, box });
  } catch (error) {
    if (error instanceof RecordChanged) throw error;
    const base = box.persisted ?? tried;
    const unsure = base.status === 'creating' || base.status === 'uncertain';
    // A registry write that may have happened stays `registering`: only the registry's answer settles it.
    next = { ...base, status: unsure ? 'uncertain' : base.status === 'registering' ? 'registering' : 'waiting', error: wordsOf(error, planned.kind) };
  }
  deps.log({ operation: 'regionProvision', runId: record.runId, step: key, status: next.status, attempts: next.attempts, ...(next.error ? { error: next.error } : {}) });
  return next;
}

interface StepContext {
  readonly record: RunRecord;
  readonly planned: PlannedStep;
  readonly current: StepRecord;
  readonly deps: RunDeps;
  readonly box: { persisted?: StepRecord; readonly revs: { rev: number } };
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
      // Written down before the registry is: a stop stored first refuses it, and nothing is registered.
      const registering: StepRecord = { key: current.key, status: 'registering', attempts: current.attempts, since: deps.now().toISOString() };
      await deps.persist({ ...withStep(record, registering), rev: c.box.revs.rev + 1 });
      c.box.revs.rev += 1;
      c.box.persisted = registering;
      const refusal = await deps.register({
        regionId, zone, baseDomain, runId: record.runId, endpoint,
        bucket: resourceName(record.runId, 'bucket'),
        nodes: serverSteps.map((s) => resourceName(record.runId, s.key)),
        servers: serverSteps.map((s) => s.id!),
      });
      return refusal ? refused(current, refusal) : done(current);
    }
    case 'revoke':
      try {
        return done(current, undefined, await provider.revokeToken());
      } catch (error) {
        if (current.attempts < REVOKE_ATTEMPTS) throw error;
        return { ...done(current, undefined, 'not-revoked'), error: `${wordsOf(error, 'revoke')}: the token was not revoked, so revoke it by hand at the provider` };
      }
    case 'access-key':
      return ensureKey(c);
    default:
      return ensure(c, planned.kind);
  }
}

const done = (s: StepRecord, id?: string, outcome?: string): StepRecord => ({
  key: s.key, status: 'done', attempts: s.attempts, ...(id ? { id } : {}), ...(outcome ? { outcome } : {}),
});
/** A refusal keeps what the step knew about its creates: a capped step is still one an undo must wait out and look for. */
const refused = (s: StepRecord, error: string): StepRecord => ({
  key: s.key, status: 'refused', attempts: s.attempts,
  ...(s.failedCreates ? { failedCreates: s.failedCreates } : {}),
  ...(s.since ? { since: s.since } : {}),
  ...(s.absentLists !== undefined ? { absentLists: s.absentLists } : {}),
  error,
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
function settled(step: StepRecord, now: Date, settle: Settle): boolean {
  const began = sinceOf(step);
  return began !== undefined && (step.absentLists ?? 0) >= settle.lists && now.getTime() - began >= settle.ms;
}

/**
 * When the step's create (or registry write) began, or undefined when its record does not say: a record
 * written before `since` was kept, or a damaged one. Such a step is never proven settled.
 */
function sinceOf(step: StepRecord): number | undefined {
  const began = Date.parse(step.since ?? '');
  return Number.isFinite(began) ? began : undefined;
}

const unsure = (s: StepRecord): boolean => s.status === 'creating' || s.status === 'uncertain';

/**
 * Whether an undo must still count a step as one that may have made something no list shows. The rule
 * is the other way round: a step is settled ONLY when its record proves it, and open in every other state.
 * Proof is one of: it never began a create (no create counted, not creating or uncertain); it is done
 * (what it made is known); an undo found what it made and dealt with it (`accounted`); or it was looked
 * up and stayed absent through the settle time (uncertain, settled). A step refused at the cap, or in a
 * state added later, is open.
 */
export function stepOpen(s: StepRecord, now: Date, settle: Settle = UNCERTAIN_SETTLE): boolean {
  if (s.accounted || s.status === 'done') return false;
  if (!s.failedCreates && !unsure(s)) return false;
  if (s.status === 'uncertain' && settled(s, now, settle)) return false;
  return true;
}
/** One more list without it. A step whose record does not say when its create began starts the settle time now. */
const waitAbsent = (s: StepRecord, now: Date): StepRecord => ({
  ...s, status: 'uncertain', absentLists: (s.absentLists ?? 0) + 1, ...(sinceOf(s) === undefined ? { since: now.toISOString() } : {}),
});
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
  const waited = waitAbsent(current, deps.now());
  return settled(waited, deps.now(), deps.settle ?? UNCERTAIN_SETTLE) ? undefined : waited;
}

/** Store the step `creating`, then create. Whatever happens next, the stored record says a create may have happened. */
async function create(c: StepContext, spec: ResourceSpec): Promise<{ made: Resource & { readonly secret?: string } } | { step: StepRecord }> {
  const { record, current, deps, box } = c;
  const creating: StepRecord = {
    key: current.key, status: 'creating', attempts: current.attempts, since: deps.now().toISOString(), absentLists: 0,
    failedCreates: (current.failedCreates ?? 0) + 1,
  };
  await deps.persist({ ...withStep(record, creating), rev: box.revs.rev + 1 });
  box.revs.rev += 1;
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

/** The longest a token handed to a run or an undo may live: one that is not revoked is valid until then. */
export const TOKEN_LIFETIME_MAX_MS = 24 * 3600_000;

/** Something undo found and left, because it is not this run's or holds something that is not: a person looks. */
export interface LeftAlone {
  readonly kind: ResourceKind;
  readonly id: string;
  readonly name: string;
  readonly reason: string;
}

export interface UndoOutcome {
  readonly removed: readonly Resource[];
  readonly kept: readonly Resource[];
  readonly left: readonly LeftAlone[];
  /** Each removal or list that failed, in our words. Undo went on past it. */
  readonly failed: readonly { readonly kind: ResourceKind; readonly id: string; readonly error: string }[];
  /** What still carries the run's label and a name it gave, after the removals. */
  readonly remaining: readonly Resource[];
  /** Steps whose create was not seen to succeed and whose resource this undo found and dealt with. */
  readonly accounted: readonly string[];
  /** Steps whose resource no undo has found yet: something of them may exist that no list shows. */
  readonly unaccounted: readonly string[];
  readonly token: 'revoked' | 'expires' | 'not-revoked';
  /** When a token not revoked stops working on its own. */
  readonly tokenExpiresAt?: string;
  /** The record with the steps found marked `accounted`: the storer keeps it, so a later undo knows. */
  readonly record: RunRecord;
}

export interface UndoDeps {
  readonly provider: CloudProvider;
  /** Whether the region has apps placed on it. */
  serves(regionId: string): Promise<boolean>;
  /**
   * Whether the fleet registry holds the region as this run registered it (its bucket is the run's). Throws
   * when the registry cannot be read: undo then refuses, never guessing.
   */
  registered(regionId: string, runId: string): Promise<boolean>;
  log(line: Record<string, unknown>): void;
  now(): Date;
  readonly settle?: Settle;
}

export interface UndoOptions {
  readonly deleteBucket?: boolean;
  /** The person accepts that a step not yet accounted for may have left something no list shows. */
  readonly acceptUnaccounted?: boolean;
  /** With `acceptUnaccounted`: revoke the token even so. What may remain is in the outcome. */
  readonly revokeAnyway?: boolean;
  /** When the token handed to this undo expires, as the person states it. */
  readonly tokenExpiresAt: string;
}

/**
 * The open steps whose resource a list shows now, by the run's label and the name it gave (a child under
 * the run's listed storage or user). A list that fails shows nothing: that step is judged as before.
 */
async function listedSteps(open: readonly StepRecord[], planned: readonly PlannedStep[], runId: string, deps: UndoDeps): Promise<Set<string>> {
  const found = new Set<string>();
  if (open.length === 0) return found;
  const nameOf = (key: string) => resourceName(runId, key);
  const quietly = async <T>(call: () => Promise<readonly T[]>): Promise<readonly T[]> => call().catch(() => []);
  const labelled = new Map<LabelledKind, readonly Resource[]>();
  const mine = async (kind: LabelledKind) => {
    if (!labelled.has(kind)) labelled.set(kind, (await quietly(() => deps.provider.labelled(kind, runId))).filter((r) => r.labels[RUN_LABEL] === runId));
    return labelled.get(kind)!;
  };
  const storages = (await mine('storage')).filter((r) => r.name === nameOf('storage'));
  const users: Resource[] = [];
  for (const storage of storages) users.push(...(await quietly(() => deps.provider.children('user', storage.id))));
  for (const s of open) {
    const p = planned.find((x) => x.key === s.key);
    if (!p) continue;
    const name = nameOf(p.key);
    if (p.kind === 'server' || p.kind === 'network' || p.kind === 'storage') {
      if ((await mine(p.kind)).some((r) => r.name === name)) found.add(s.key);
    } else if (p.kind === 'user') {
      if (users.some((u) => u.name === name)) found.add(s.key);
    } else if (p.kind === 'bucket') {
      for (const storage of storages) if ((await quietly(() => deps.provider.children('bucket', storage.id))).some((b) => b.name === name)) found.add(s.key);
    } else if (p.kind === 'access-key') {
      // A key goes with its user: listed when the user it belongs to is.
      if (users.some((u) => u.name === nameOf(p.parentKey!))) found.add(s.key);
    }
  }
  return found;
}

/**
 * Remove what a stopped run made. Only what is the run's is touched: a labelled kind carrying the run's
 * label AND a name the run gave (or whose id the record holds), a user the run named, the bucket the run
 * named. Anything else found on the way is left and reported: when in doubt, leave it, say it.
 *
 * - Servers are stopped and removed without their disks; a server with a disk attached that is not the
 *   run's is not removed. The run's disks are then removed by their label, attached or long detached.
 * - In the run's object storage, the users the run named are removed (with their keys). With
 *   `deleteBucket`, the storage goes too, unless it holds a user or a bucket that is not the run's: then
 *   only the run's bucket goes, and the storage is kept and reported.
 *
 * The region is the record's own: refused while it serves apps. A step whose create was not seen to
 * succeed is looked for again on every undo, and counts as accounted once found and dealt with. While one
 * is not, undo waits until its name has settled, then needs the person to accept it. The token is revoked
 * once nothing failed, nothing remains and nothing is unaccounted for, or when the person asks for it
 * anyway (`revokeAnyway`); otherwise it stays valid until `tokenExpiresAt`, which the outcome says.
 */
export async function undo(record: RunRecord, deps: UndoDeps, options: UndoOptions): Promise<UndoOutcome> {
  const { runId } = record;
  const regionId = record.form.regionId;
  if (!record.stopped) throw new UndoRefused(`run ${runId} is not stopped: stop it first, so it makes nothing more`);
  const now = deps.now().getTime();
  const expires = Date.parse(options.tokenExpiresAt);
  if (!(expires > now) || expires - now > TOKEN_LIFETIME_MAX_MS) {
    throw new UndoRefused('state when the token expires: a token that has expired, or lives longer than a day, is refused');
  }
  if (await deps.serves(regionId)) throw new UndoRefused(`region ${regionId} serves apps: take its placements away before removing it`);
  const { ms } = deps.settle ?? UNCERTAIN_SETTLE;
  const planned = stepsOf(record.form);
  const nameOf = (key: string) => resourceName(runId, key);

  // The registry, not the record, says whether the region is registered: a record can be a write behind it.
  const register = record.steps.find((s) => s.key === 'register');
  let registerSettled: StepRecord | undefined;
  if (register && (register.status === 'done' || register.status === 'registering')) {
    // A record that does not say when the write began has no wait to sit out: the registry's answer decides.
    const began = sinceOf(register);
    if (register.status === 'registering' && began !== undefined) {
      const until = began + ms;
      if (now < until) throw new UndoRefused(`the register step may still be writing the fleet registry until ${new Date(until).toISOString()}: undo after that`);
    }
    let held: boolean;
    try {
      held = await deps.registered(regionId, runId);
    } catch {
      throw new UndoRefused(`the fleet registry could not be read, so whether run ${runId} registered region ${regionId} is not known: undo again later`);
    }
    if (held) {
      throw new UndoRefused(`the fleet registry holds region ${regionId} as run ${runId} registered it: undo would leave it pointing at removed machines, so remove the region instead`);
    }
    if (register.status === 'registering') {
      registerSettled = { key: register.key, status: 'waiting', attempts: register.attempts, error: 'the fleet registry does not hold the region: it was not registered' };
    }
  }

  // Look before judging: a step whose resource is listed now is dealt with by this undo, so it neither waits nor needs accepting.
  const open = record.steps.filter((s) => stepOpen(s, deps.now(), deps.settle ?? UNCERTAIN_SETTLE));
  const listedNow = await listedSteps(open, planned, runId, deps);
  const judged = open.filter((s) => !listedNow.has(s.key));
  const undated: string[] = [];
  for (const s of judged) {
    const began = sinceOf(s);
    if (began === undefined) {
      undated.push(s.key);
      continue;
    }
    const until = began + ms;
    if (now < until) throw new UndoRefused(`step ${s.key} may still show what it made until ${new Date(until).toISOString()}: undo after that`);
  }
  if (judged.length > 0 && !options.acceptUnaccounted) {
    const why = undated.length > 0 ? ` (the record of ${undated.join(', ')} does not say when its create began, so there is no settle time to wait out: look at the provider first)` : '';
    throw new UndoRefused(`steps ${judged.map((s) => s.key).join(', ')} may have made something no list shows${why}: confirm the undo without them`);
  }

  const servers = planned.filter((p) => p.kind === 'server').map((p) => nameOf(p.key));
  const names: Record<LabelledKind, Set<string>> = {
    server: new Set(servers),
    disk: new Set(servers.map(diskName)),
    network: new Set(planned.filter((p) => p.kind === 'network').map((p) => nameOf(p.key))),
    storage: new Set(planned.filter((p) => p.kind === 'storage').map((p) => nameOf(p.key))),
  };
  const userNames = new Set(planned.filter((p) => p.kind === 'user').map((p) => nameOf(p.key)));
  const bucketName = nameOf('bucket');
  const recordIds = new Set(record.steps.map((s) => s.id).filter((id): id is string => !!id));
  const ours = (kind: LabelledKind, r: Resource) => (r.labels[RUN_LABEL] === runId && names[kind].has(r.name)) || recordIds.has(r.id);

  const removed: Resource[] = [];
  const kept: Resource[] = [];
  const left: LeftAlone[] = [];
  const failed: { kind: ResourceKind; id: string; error: string }[] = [];
  const seen = new Set<string>();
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
  const leave = (r: Resource, reason: string) => {
    if (left.some((l) => l.id === r.id)) return;
    left.push({ kind: r.kind, id: r.id, name: r.name, reason });
    deps.log({ operation: 'regionUndo', runId, regionId, kind: r.kind, id: r.id, left: reason });
  };
  const listed = async (kind: LabelledKind): Promise<Resource[]> => {
    let out: readonly Resource[] = [];
    await tryTo(kind, '(list)', async () => {
      out = await deps.provider.labelled(kind, runId);
    });
    const mine: Resource[] = [];
    for (const r of out) {
      if (ours(kind, r)) mine.push(r);
      else if (r.labels[RUN_LABEL] === runId) leave(r, 'it carries the run\'s label but not a name the run gave');
    }
    return mine;
  };
  const children = async (kind: ChildKind, parent: string): Promise<readonly Resource[] | undefined> => {
    let out: readonly Resource[] | undefined;
    await tryTo(kind, `${parent}/(list)`, async () => {
      out = await deps.provider.children(kind, parent);
    });
    return out;
  };

  const serversMine = new Set<string>();
  for (const server of await listed('server')) {
    seen.add(server.name);
    serversMine.add(server.id);
    const attached = await children('disk', server.id);
    if (!attached) continue;
    const foreign = attached.filter((d) => !ours('disk', d));
    if (foreign.length > 0) {
      for (const d of foreign) leave(d, `attached to the run's server ${server.name}, and not the run's`);
      leave(server, 'a disk that is not the run\'s is attached: a person detaches it, then undoes again');
      continue;
    }
    const gone = await tryTo('server', server.id, async () => {
      await deps.provider.stopServer(server.id);
      await deps.provider.remove('server', server.id);
    });
    if (gone) removed.push(server);
  }
  const serversGone = new Set(removed.filter((r) => r.kind === 'server').map((r) => r.id));
  for (const disk of await listed('disk')) {
    // An attachment to a server removed above is one a provider still shows for a moment: the disk is detached.
    const attachedTo = disk.parent && !serversGone.has(disk.parent) ? disk.parent : undefined;
    if (attachedTo && serversMine.has(attachedTo)) continue; // stays with the run's server (left above, or not removed): a later undo
    if (attachedTo) {
      leave(disk, 'attached to a server that is not the run\'s');
      continue;
    }
    if (await tryTo('disk', disk.id, () => deps.provider.remove('disk', disk.id))) removed.push(disk);
  }
  for (const network of await listed('network')) {
    seen.add(network.name);
    if (await tryTo('network', network.id, () => deps.provider.remove('network', network.id))) removed.push(network);
  }
  const storageGone = new Set<string>();
  const usersGone = new Set<string>();
  for (const storage of await listed('storage')) {
    seen.add(storage.name);
    const users = await children('user', storage.id);
    const buckets = await children('bucket', storage.id);
    if (!users || !buckets) continue;
    for (const user of users) {
      if (!userNames.has(user.name)) {
        leave(user, 'a user in the run\'s storage that the run did not name');
        continue;
      }
      seen.add(user.name);
      if (await tryTo('user', user.id, () => deps.provider.remove('user', user.id))) (removed.push(user), usersGone.add(user.name));
    }
    const foreignBuckets = buckets.filter((b) => b.name !== bucketName);
    for (const b of foreignBuckets) leave(b, 'a bucket in the run\'s storage that the run did not name');
    const ourBuckets = buckets.filter((b) => b.name === bucketName);
    for (const b of ourBuckets) seen.add(b.name);
    if (!options.deleteBucket) {
      kept.push(storage, ...ourBuckets);
      continue;
    }
    const foreignUsers = users.filter((u) => !userNames.has(u.name));
    if (foreignUsers.length === 0 && foreignBuckets.length === 0) {
      if (await tryTo('storage', storage.id, () => deps.provider.remove('storage', storage.id))) (removed.push(storage), storageGone.add(storage.name));
      continue;
    }
    for (const b of ourBuckets) if (await tryTo('bucket', b.id, () => deps.provider.remove('bucket', b.id))) removed.push(b);
    leave(storage, 'it holds a user or a bucket that is not the run\'s, so it is kept');
  }

  const remaining = [
    ...(await listed('server')),
    ...(await listed('disk')),
    ...(await listed('network')),
    ...(options.deleteBucket ? (await listed('storage')).filter((s) => !left.some((l) => l.id === s.id)) : []),
  ];
  const remainingNames = new Set(remaining.map((r) => r.name));
  const storageStepGone = (): boolean => storageGone.size > 0;
  const accountedNow = open.filter((s) => {
    const p = planned.find((x) => x.key === s.key)!;
    const name = nameOf(s.key);
    switch (p.kind) {
      case 'server': case 'network': case 'storage': return seen.has(name) && !remainingNames.has(name);
      case 'user': return usersGone.has(name) || storageStepGone();
      case 'bucket': return seen.has(name) || storageStepGone();
      case 'access-key': return usersGone.has(nameOf(p.parentKey!)) || storageStepGone();
      default: return false;
    }
  }).map((s) => s.key);
  const next: RunRecord = {
    ...record,
    steps: record.steps.map((s) => (s.key === registerSettled?.key ? registerSettled : accountedNow.includes(s.key) ? { ...s, accounted: true } : s)),
  };
  const unaccounted = open.map((s) => s.key).filter((k) => !accountedNow.includes(k));

  const fate: { token: UndoOutcome['token'] } = { token: 'not-revoked' };
  const clean = failed.length === 0 && remaining.length === 0;
  if (clean && (unaccounted.length === 0 || options.revokeAnyway)) {
    await tryTo('server', '(token)', async () => {
      fate.token = await deps.provider.revokeToken();
    });
  }
  const { token } = fate;
  deps.log({
    operation: 'regionUndo', runId, regionId, removed: removed.length, kept: kept.length, left: left.length, failed: failed.length,
    remaining: remaining.length, accounted: accountedNow, unaccounted, token,
  });
  return {
    removed, kept, left, failed, remaining, accounted: accountedNow, unaccounted, token,
    ...(token === 'revoked' ? {} : { tokenExpiresAt: new Date(expires).toISOString() }),
    record: next,
  };
}
