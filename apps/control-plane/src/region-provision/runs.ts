import { DurableObject } from 'cloudflare:workers';
import { addDecimal, fleetRegionSubmission, type PlatformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { base64url } from 'jose';
import { insertRegion } from '../fleet-regions.js';
import { openRunSecret, regionNodeCredentials, sealRunSecret } from '../region-credentials.js';
import { doubtsInWords, factsOf, plan, resourceName, stillCosting, type EarlierRun, type Plan, type ProvisionForm, REGION_FLEET_PREFIX } from './plan.js';
import { guardedProvider, ProviderError, type CloudProvider, type ProviderClient } from './provider.js';
import {
  advance, RecordChanged, removeKept, runState, startRun, stepOpen, stopRun, TOKEN_LIFETIME_MAX_MS, undo, undoChecks, UndoRefused, UNCERTAIN_SETTLE,
  type KeptPassOutcome, type KeyVault, type LeftAlone, type RegisterInput, type RunDeps, type RunRecord, type UndoDeps, type UndoOptions, type UndoOutcome,
} from './run.js';

/**
 * A region's provisioning runs (#4646), one Durable Object per region id, stepped by its alarm. The
 * object holds the current run and the region's earlier ones: the form, the confirmed plan, every step's
 * state, who asked and when. While a run needs them it also holds the cloud token and the access keys'
 * secrets, sealed under the region credential ring (`sealRunSecret`), and nothing else ever does:
 *
 * - The token is wiped at the end of the run (after its revoke step), at a cancel, when the plan is not
 *   confirmed within `CONFIRM_WITHIN_MS`, at the run's deadline, and on any stop. An undo is handed a
 *   new token, uses it for that call and stores it nowhere.
 * - A key's secret is wiped once the register step has written it into the region's credential record and
 *   read it back from there,
 *   or with the token on any stop: a stopped run keeps no secret without an end, and the keys themselves
 *   are removed by an undo (found by the run's label, so by id).
 *
 * One more object of the class, `INDEX`, holds the ids of every region a run was ever submitted for,
 * written before the run is: no run that costs money can be one nobody can find.
 *
 * The object is the storer `run.ts` asks for. It is NOT one call at a time: while a call awaits anything
 * but its own storage (D1, the index, the provider, sealing), the object admits other calls. Only storage
 * awaits hold them out. So each decision is checked again from storage right before the write it allows,
 * with no other await between (submit's live run and `current`, the undo's marker), and every step write
 * is conditional. It steps a run only from its alarm, so one `advance` per run runs at a time; the alarm
 * stores its next wake-up (at the latest the run's deadline) before anything else, and an error it cannot
 * get past wipes the run's secrets and stops it. Its `persist` writes only over the record one revision
 * before and never over a stop or a run no longer running, else throws `RecordChanged`, on which nothing
 * is created. A stop (cancel, deadline, undo) goes through `stopRun`, which raises the revision, so a
 * step in flight cannot write over it. A run counts as live from the moment it is stored, planned or
 * running, and a submit is refused while one is.
 */

/** A stored run's shape. A record of another version stops the run: a person looks, then undoes it. */
export const RUN_RECORD_VERSION = 2;
/**
 * The versions this worker reads as its own: 1, a record of the worker before the removal status, the node-start
 * steps and the form's bundle (every field those added is optional), and 2. A readable run is written back as 2,
 * so an earlier worker never takes a record holding them for its own; any other version is left as it is.
 */
const READS = new Set([1, RUN_RECORD_VERSION]);
const readable = (run: StoredRun): boolean => READS.has(run.version);
/** Store a run: a readable one as the current version, any other with its own. */
const putRun = (storage: DurableObjectStorage, run: StoredRun): Promise<void> =>
  storage.put(runKey(run.runId), readable(run) ? { ...run, version: RUN_RECORD_VERSION } : run);
/** A plan not confirmed within this is cancelled and its token wiped. */
export const CONFIRM_WITHIN_MS = 15 * 60_000;
/** A run's deadline: the token's stated expiry, and never later than this after the submit. */
export const RUN_DEADLINE_MAX_MS = 60 * 60_000;
/** One step per alarm: this often, or `UNCERTAIN_EVERY_MS` while a step waits for a name to settle. */
export const STEP_EVERY_MS = 5_000;
export const UNCERTAIN_EVERY_MS = 30_000;
/** The index object's name. A region id is a label, so it cannot be this. */
export const INDEX = '_index';

/** `removing`: a registered region a person is taking out, halfway; each further step is a person's call too. */
export type RunStatus = 'planned' | 'running' | 'done' | 'removing' | 'stopped' | 'cancelled' | 'undone';
type Priced = Extract<Plan, { steps: unknown }>;

export interface StoredRun {
  readonly version: number;
  readonly runId: string;
  readonly regionId: string;
  readonly actor: PlatformActorId;
  readonly status: RunStatus;
  readonly plan: Priced;
  readonly record: RunRecord;
  readonly submittedAt: string;
  readonly confirmBy: string;
  readonly deadline: string;
  readonly confirmedAt?: string;
  readonly endedAt?: string;
  /** Why the run stopped or was cancelled, where, and what it costs until undone. */
  readonly reason?: string;
  /** Resources an undo kept (the bucket and its storage, unless their removal was confirmed). */
  readonly kept?: number;
  /** What the last undo did, while the run is not yet `undone`. */
  readonly lastUndo?: UndoSummary;
}

export interface UndoSummary {
  readonly at: string;
  readonly removed: number;
  readonly kept: number;
  readonly failed: UndoOutcome['failed'];
  readonly remaining: number;
  /** What the undo found and left because it is not the run's, or holds something that is not. */
  readonly left: readonly LeftAlone[];
  /** The run's servers whose interfaces read other than the run asked for, before their removal. Absent on an undo stored before it was read. */
  readonly interfaces?: UndoOutcome['interfaces'];
  /** The backups kept, by id, for the next undo to read again. Absent on an undo stored before they were carried. */
  readonly keptBackups?: UndoOutcome['keptBackups'];
  /** What the undo kept on purpose (the bucket and its storage), by id, each with why and its cost a month: what a later pass removes. Absent on an undo stored before they were carried. */
  readonly keptItems?: UndoOutcome['keptItems'];
  readonly accounted: readonly string[];
  readonly unaccounted: readonly string[];
  readonly token: UndoOutcome['token'];
  /** `items-seen`: the token's account was another, unknown or not recorded, and the token read at least one of the run's items. Absent on an undo stored before it was said. */
  readonly account?: UndoOutcome['account'];
  /** When a token not revoked stops working on its own. */
  readonly tokenExpiresAt?: string;
  /** What is left that is billed, named, with what it costs a month (or that it is not known). Absent on an undo stored before it was said. */
  readonly leftInWords?: string;
  readonly leftMonthly?: string;
  readonly currency?: string;
  /** The last later pass over what this undo kept: what it removed, what it failed at, and its token. */
  readonly keptPass?: KeptPassSummary;
}

export interface KeptPassSummary {
  readonly at: string;
  readonly removed: number;
  readonly failed: KeptPassOutcome['failed'];
  readonly left: KeptPassOutcome['left'];
  readonly token: KeptPassOutcome['token'];
  readonly tokenExpiresAt?: string;
  /** `items-seen`: the token's account was another, unknown or not recorded, and the token read at least one of the run's items. Absent on a pass stored before it was said. */
  readonly account?: KeptPassOutcome['account'];
}

export interface RegionRunsDeps {
  /** The worker's bindings: the region credential ring is read from them. */
  readonly bindings: object;
  readonly db: D1Database | undefined;
  /** The provider's client, made with a token. Throws `NoProviderClient` while none is wired in. */
  provider(token: string): ProviderClient;
  now(): Date;
  log(line: Record<string, unknown>): void;
  setAlarm(at: number): Promise<void>;
  /** Record the region id in the index object. */
  index(regionId: string): Promise<void>;
  readonly settle?: RunDeps['settle'];
  /** The node-start steps; none is built, so the worker passes none and every run refuses at its check step. */
  readonly nodeStart?: RunDeps['nodeStart'];
}

export class NoProviderClient extends Error {
  override name = 'NoProviderClient';
}

export type Refusal = { readonly ok: false; readonly status: 400 | 404 | 409 | 501 | 502 | 503; readonly detail: string };
export type Answer<T> = ({ readonly ok: true } & T) | Refusal;
const no = (status: Refusal['status'], detail: string): Refusal => ({ ok: false, status, detail });

const runKey = (runId: string) => `run:${runId}`;
const tokenKey = (runId: string) => `token:${runId}`;
const keyPrefix = (runId: string) => `key:${runId}:`;
const CURRENT = 'current';
const undoingKey = (runId: string) => `undoing:${runId}`;
/** How long an undo's marker refuses a second undo: past it, a marker left by a crash no longer holds. */
export const UNDO_HOLD_MS = 10 * 60_000;
/** An undo's hold on its run: when it began, and whose it is. */
interface UndoHold { readonly since: string; readonly holder: string }
const otherVersion = (run: StoredRun, runId: string): Refusal | undefined =>
  readable(run) ? undefined : no(409, `run ${runId} is stored as version ${run.version}, which this worker does not read: a person looks`);

interface HeldKey { readonly keyId: string; readonly sealed?: string }

const messageOf = (error: unknown): string =>
  error instanceof ProviderError || error instanceof UndoRefused || error instanceof NoProviderClient
    ? error.message
    : 'the provider could not be reached';

/**
 * A run whose record another version of this worker wrote, as staff see it: listed, never hidden, with
 * only what every version keeps at the top of a record. Nothing can be done to it here; the worker that
 * reads it confirms, cancels or undoes it.
 */
export interface UnreadRunView {
  readonly runId: string;
  readonly regionId: string;
  readonly version: number;
  readonly madeBy: 'newer-version' | 'older-version';
}

const unreadView = (run: StoredRun): UnreadRunView => ({
  runId: run.runId, regionId: run.regionId, version: run.version, madeBy: run.version > RUN_RECORD_VERSION ? 'newer-version' : 'older-version',
});

/** A run in the staff list: one of another version as `UnreadRunView`. */
const listedView = (run: StoredRun): ListedRun => (readable(run) ? viewOf(run) : unreadView(run));

/**
 * A run of this version as staff see it: everything but the form's own figures repeated, and never a sealed
 * value. Only for a run whose version was checked; the list goes through `listedView`.
 */
export function viewOf(run: StoredRun) {
  return {
    runId: run.runId, regionId: run.regionId, status: run.status, actor: run.actor,
    submittedAt: run.submittedAt, confirmBy: run.confirmBy, deadline: run.deadline,
    ...(run.confirmedAt ? { confirmedAt: run.confirmedAt } : {}),
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(run.reason ? { reason: run.reason } : {}),
    ...(run.kept !== undefined ? { kept: run.kept } : {}),
    ...(run.lastUndo ? { lastUndo: run.lastUndo } : {}),
    form: run.record.form,
    plan: { currency: run.plan.currency, taxIncluded: run.plan.taxIncluded, hourly: run.plan.hourly, monthly: run.plan.monthly, earlierMonthly: run.plan.earlierMonthly, totalMonthly: run.plan.totalMonthly, ceilingMonthly: run.plan.ceilingMonthly, lines: run.plan.lines, ...(run.plan.unknown ? { unknown: run.plan.unknown } : {}) },
    // The revoke step's outcome says how the token ended ('revoked', 'expires' or 'not-revoked'); no other
    // step's outcome is shown, since it holds provider ids.
    steps: run.record.steps.map(({ key, status, attempts, error, failedCreates, outcome }) => ({
      key, status, attempts, ...(failedCreates ? { failedCreates } : {}), ...(error ? { error } : {}), ...(key === 'revoke' && outcome ? { outcome } : {}),
    })),
  };
}
export type RunView = ReturnType<typeof viewOf>;
/** A row of the staff list: a run of this version, or one of another, listed as `UnreadRunView`. */
export type ListedRun = RunView | UnreadRunView;

async function allRuns(storage: DurableObjectStorage): Promise<StoredRun[]> {
  return [...(await storage.list<StoredRun>({ prefix: 'run:' })).values()];
}

/** The region's runs that are not over: one at a time, which the run's check step holds too. */
const liveOf = (runs: readonly StoredRun[], except?: string): string[] =>
  runs.filter((r) => (r.status === 'planned' || r.status === 'running') && r.runId !== except).map((r) => r.runId);

/**
 * Earlier runs that may still cost. A stopped one, or one halfway through its region's removal, comes with
 * its steps that may have made something no list shows yet, and those are reserved. An undone one comes
 * without: ending it took the person's word that what no list showed is not there (an undo going on without
 * it, and revoking anyway), and that releases the reservation. It still counts by what the provider lists
 * while it kept something, or ended with steps unaccounted for: what such a step made may turn up later.
 */
const earlierOf = (runs: readonly StoredRun[], deps: RegionRunsDeps): EarlierRun[] =>
  runs.filter((r) => r.status === 'stopped' || r.status === 'removing' || (r.status === 'undone' && ((r.kept ?? 0) > 0 || (r.lastUndo?.unaccounted.length ?? 0) > 0))).map((r) => {
    const reserves = r.status === 'stopped' || r.status === 'removing';
    const open = reserves ? r.record.steps.filter((s) => stepOpen(s, deps.now(), deps.settle ?? UNCERTAIN_SETTLE)).map((s) => s.key) : [];
    return { runId: r.runId, form: r.record.form, ...(open.length > 0 ? { open } : {}) };
  });

/**
 * What a run may hold a month until undone, from its plan: each step done or holding an id the provider gave,
 * and each step still open, whose create began and was not seen to succeed (one refused at the cap included):
 * it may have made something, so its cost is counted and the step named. The sum is what it costs at most.
 */
function holdingMonthly(run: StoredRun, now: Date, settle: NonNullable<RegionRunsDeps['settle']>): { monthly: string; unsure: readonly string[] } {
  const unsure = run.record.steps.filter((s) => s.status !== 'done' && !s.id && stepOpen(s, now, settle)).map((s) => s.key);
  const made = new Set(run.record.steps.filter((s) => s.status === 'done' || s.id !== undefined || unsure.includes(s.key)).map((s) => s.key));
  return { monthly: run.plan.lines.filter((l) => made.has(l.step)).reduce((sum, l) => addDecimal(sum, l.monthly), '0'), unsure };
}

/** Wipe the token and every key secret of a run; the key ids stay, an undo needs no secret. */
async function wipe(storage: DurableObjectStorage, runId: string): Promise<void> {
  await storage.delete(tokenKey(runId));
  await wipeKeys(storage, runId);
}

async function end(storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, status: RunStatus, reason?: string): Promise<StoredRun> {
  await wipe(storage, run.runId);
  const ended: StoredRun = { ...run, status, endedAt: deps.now().toISOString(), ...(reason ? { reason } : {}) };
  await putRun(storage, ended);
  if ((await storage.get<string>(CURRENT)) === run.runId) await storage.delete(CURRENT);
  deps.log({ operation: 'regionRun', runId: run.runId, regionId: run.regionId, status, ...(reason ? { reason } : {}) });
  return ended;
}

/** Stop a run where it is, saying where and what it costs until an undo. */
function stop(storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, why: string): Promise<StoredRun> {
  const at = run.record.steps.find((s) => s.status !== 'done')?.key ?? 'the end';
  const { monthly, unsure } = holdingMonthly(run, deps.now(), deps.settle ?? UNCERTAIN_SETTLE);
  const cost = unsure.length === 0
    ? `costs ${monthly} ${run.plan.currency} a month until undone`
    : `costs up to ${monthly} ${run.plan.currency} a month until undone, counting ${unsure.join(', ')}, whose create began and was not seen to succeed`;
  return end(storage, deps, { ...run, record: stopRun(run.record, why) }, 'stopped', `stopped at ${at}: ${why}; ${cost}`);
}

export interface SubmitInput {
  readonly form: ProvisionForm;
  readonly token: string;
  readonly tokenExpiresAt: string;
  readonly actor: PlatformActorId;
}

/** Price the form and keep it as a plan awaiting Confirm. Nothing is created; the token is kept only for a plan within the ceiling. */
export async function submit(storage: DurableObjectStorage, deps: RegionRunsDeps, input: SubmitInput): Promise<Answer<{ run: RunView }>> {
  const { form, token, actor } = input;
  if (!deps.db) return no(501, 'no fleet registry bound');
  const current = await storage.get<string>(CURRENT);
  if (current) return no(409, `run ${current} of region ${form.regionId} is not finished: confirm, cancel or wait for it`);
  if (await deps.db.prepare('SELECT 1 FROM fleet_regions WHERE id = ?').bind(form.regionId).first()) {
    return no(409, `region ${form.regionId} is already registered`);
  }
  const now = deps.now().getTime();
  const expires = Date.parse(input.tokenExpiresAt);
  if (expires - now > TOKEN_LIFETIME_MAX_MS) return no(400, 'the token lives longer than a day: make one that expires sooner');
  const deadline = Math.min(expires, now + RUN_DEADLINE_MAX_MS);
  if (!(deadline > now + CONFIRM_WITHIN_MS)) return no(400, 'the token expires within the time a plan waits for Confirm: make one that lives longer');
  await deps.index(form.regionId);

  const runs = await allRuns(storage);
  // What a run of another version holds and costs is in a record this worker does not read: it cannot be priced in.
  const unread = runs.filter((r) => !readable(r) && !(r.status === 'cancelled' || (r.status === 'undone' && !r.kept)));
  if (unread.length > 0) {
    return no(409, `run ${unread.map((r) => r.runId).join(', ')} of region ${form.regionId} was made by another version of this worker, so what it still costs cannot be read here: finish it with a worker that reads it`);
  }
  const earlier = earlierOf(runs, deps);
  const live = liveOf(runs);
  let priced: Plan;
  try {
    const provider = guardedProvider(deps.provider(token), token);
    const prices = await provider.prices(form.zone);
    const still = await stillCosting(provider, prices, earlier);
    if ('unpriced' in still) return no(409, `earlier runs of this region hold items the price list does not price: ${still.unpriced.join(', ')}`);
    priced = plan(form, prices, still.monthly, live, factsOf(provider));
  } catch (error) {
    return no(error instanceof NoProviderClient ? 501 : 502, messageOf(error));
  }
  if ('runs' in priced) return no(409, `run ${priced.runs.join(', ')} of region ${form.regionId} is live: one run at a time`);
  if ('items' in priced) return no(409, `the price list does not price ${priced.items.join(', ')}`);
  if ('doubts' in priced) return no(409, doubtsInWords(priced.doubts, priced.currency));
  if ('reasons' in priced) return no(409, priced.reasons.join('; '));
  if (!priced.ok) return no(409, `${priced.totalMonthly} ${priced.currency} a month, earlier runs included, is above the ceiling of ${priced.ceilingMonthly}`);

  const runId = ulid();
  const sealed = await sealRunSecret(deps.bindings, runId, 'token', token);
  // Checked again after the last await that is not storage: another submit may have been admitted meanwhile.
  const stillCurrent = await storage.get<string>(CURRENT);
  const liveNow = liveOf(await allRuns(storage));
  if (stillCurrent || liveNow.length > 0) {
    return no(409, `run ${stillCurrent ?? liveNow.join(', ')} of region ${form.regionId} was submitted meanwhile: one run at a time`);
  }
  const run: StoredRun = {
    version: RUN_RECORD_VERSION, runId, regionId: form.regionId, actor, status: 'planned', plan: priced,
    record: startRun(runId, form, earlier),
    submittedAt: new Date(now).toISOString(), confirmBy: new Date(now + CONFIRM_WITHIN_MS).toISOString(), deadline: new Date(deadline).toISOString(),
  };
  await storage.put(tokenKey(runId), sealed);
  await putRun(storage, run);
  await storage.put(CURRENT, runId);
  await deps.setAlarm(now + CONFIRM_WITHIN_MS);
  deps.log({ operation: 'regionRun', runId, regionId: form.regionId, status: 'planned', actor, totalMonthly: priced.totalMonthly });
  return { ok: true, run: viewOf(run) };
}

/**
 * Start a planned run. Confirming it again, or twice at once, answers the same run: this call awaits only
 * its own storage, so no other call runs inside it. A plan past its Confirm window, one the alarm already
 * cancelled, or one that is not the region's current run (the alarm steps only that one) is refused.
 */
export async function confirm(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, actor: PlatformActorId): Promise<Answer<{ run: RunView }>> {
  const run = await storage.get<StoredRun>(runKey(runId));
  if (!run) return no(404, `no run ${runId}`);
  const versioned = otherVersion(run, runId);
  if (versioned) return versioned;
  if (run.status === 'running' || run.status === 'done') return { ok: true, run: viewOf(run) };
  if (run.status !== 'planned') return no(409, `run ${runId} is ${run.status}${run.reason ? `: ${run.reason}` : ''}`);
  if ((await storage.get<string>(CURRENT)) !== runId) return no(409, `run ${runId} is not the region's current run: cancel it`);
  const now = deps.now();
  if (now.toISOString() >= run.confirmBy || now.toISOString() >= run.deadline) {
    const ended = await end(storage, deps, run, 'cancelled', 'not confirmed in time');
    return no(409, `run ${runId} is ${ended.status}: ${ended.reason}`);
  }
  const running: StoredRun = { ...run, status: 'running', confirmedAt: now.toISOString() };
  await putRun(storage, running);
  await deps.setAlarm(now.getTime());
  deps.log({ operation: 'regionRun', runId, regionId: run.regionId, status: 'running', actor });
  return { ok: true, run: viewOf(running) };
}

/** Cancel a plan, or stop a running run where it is. Either way its token and secrets are wiped. */
export async function cancel(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, actor: PlatformActorId): Promise<Answer<{ run: RunView }>> {
  const run = await storage.get<StoredRun>(runKey(runId));
  if (!run) return no(404, `no run ${runId}`);
  const versioned = otherVersion(run, runId);
  if (versioned) return versioned;
  if (run.status === 'planned') return { ok: true, run: viewOf(await end(storage, deps, run, 'cancelled', `cancelled by ${actor}`)) };
  if (run.status === 'running') return { ok: true, run: viewOf(await stop(storage, deps, run, `cancelled by ${actor}`)) };
  return { ok: true, run: viewOf(run) };
}

/**
 * A write that holds only while the run is still going: one synchronous transaction re-reads the run (running, not
 * stopped, still the current one) and runs `body` over the object's storage only then, with nothing else in between.
 * Undefined when the run is not going, and nothing is written. Every write that follows an await on anything but the
 * object's own storage (a seal, a hash, the provider) goes through it, so a stop that lands during that await wins.
 */
export function whileRunning<T>(storage: DurableObjectStorage, runId: string, body: (kv: SyncKvStorage) => T): T | undefined {
  return storage.transactionSync(() => {
    const run = storage.kv.get<StoredRun>(runKey(runId));
    if (run?.status !== 'running' || run.record.stopped || storage.kv.get<string>(CURRENT) !== runId) return undefined;
    return { value: body(storage.kv) };
  })?.value;
}

/** The access keys' secrets, sealed in the object under the run, until the register step or a stop. */
function vaultOf(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string): KeyVault & { secret(name: string): Promise<HeldKey & { secret?: string }> } {
  return {
    async put(name, keyId, secret) {
      const sealed = await sealRunSecret(deps.bindings, runId, `key:${name}`, secret);
      const wrote = whileRunning(storage, runId, (kv) => (kv.put(keyPrefix(runId) + name, { keyId, sealed } satisfies HeldKey), true));
      if (!wrote) {
        // The provider has made the key: a stopped run keeps its id without the secret, as wipeKeys leaves one, so undo finds it.
        if (storage.kv.get(runKey(runId))) storage.kv.put(keyPrefix(runId) + name, { keyId } satisfies HeldKey);
        throw new RecordChanged(`run ${runId} is no longer running: the key's secret is not kept, its id is, for undo`);
      }
    },
    async held(name) {
      const held = await storage.get<HeldKey>(keyPrefix(runId) + name);
      return held?.sealed ? held.keyId : undefined;
    },
    async secret(name) {
      const held = await storage.get<HeldKey>(keyPrefix(runId) + name);
      if (!held?.sealed) return { keyId: held?.keyId ?? '' };
      return { keyId: held.keyId, secret: await openRunSecret(deps.bindings, runId, `key:${name}`, held.sealed) };
    },
  };
}

/** Write the region, its nodes and its credential record. A repeat finds its own row and changes nothing. */
async function register(deps: RegionRunsDeps, run: StoredRun, provider: CloudProvider, vault: ReturnType<typeof vaultOf>, input: RegisterInput): Promise<string | void> {
  if (!deps.db) throw new Error('no fleet registry bound');
  const deploy = await vault.secret(resourceName(run.runId, 'key-deploy'));
  if (!deploy.secret) return "the deploy key's secret is not held";
  const nodes = await vault.secret(resourceName(run.runId, 'key-nodes'));
  if (!nodes.secret) return "the nodes' key's secret is not held";
  const submission = fleetRegionSubmission.safeParse({
    id: input.regionId, provider: provider.id, zone: input.zone, bucket: input.bucket, bucketRegion: input.bucketRegion,
    endpoint: input.endpoint, baseDomain: input.baseDomain, nodes: input.nodes,
    credentials: {
      keyId: deploy.keyId, secret: deploy.secret, publicKey: run.record.form.deployPublicKey, fleetPrefix: REGION_FLEET_PREFIX,
      platformSecret: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
    },
  });
  // The issues' paths only: a message could carry a value, and a value could be the secret.
  if (!submission.success) return `the region's registration does not parse at ${submission.error.issues.map((i) => i.path.join('.')).join(', ')}`;
  // Made here and sealed with the record; a retry's new values are dropped, since a row already written is
  // never written again, so the first value is the one kept.
  const nodeSecrets = { nodeKeyId: nodes.keyId, nodeSecret: nodes.secret, clusterKey: base64url.encode(crypto.getRandomValues(new Uint8Array(32))) };
  const inserted = await insertRegion(deps.db, deps.bindings, submission.data, run.actor, nodeSecrets);
  if (inserted === 'unsealable') throw new Error('regional credential encryption unavailable');
  // One deploy key per region (the key itself compared, in insertRegion); this region's own record is a retry.
  if (typeof inserted === 'object') return inserted.refused;
  if (inserted === 'conflict') {
    const row = await deps.db.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(input.regionId).first<{ bucket: string }>();
    if (row?.bucket !== input.bucket) return 'the registry holds another region under this id, domain or bucket';
  }
  // Done on a read of the record, not on the insert's answer: the held secrets are wiped once this step is
  // done, so the record must already hand back the nodes' key the run holds.
  const stored = await regionNodeCredentials(deps.db, deps.bindings, input.regionId);
  if (!stored.ok) return `the region's credential record does not hold its ${stored.missing.join(' or ')}`;
  if (stored.nodeKeyId !== nodes.keyId) return `region ${input.regionId}'s credential record holds another nodes' key than this run made: it is kept as it is, and a person looks`;
}

/**
 * One step of the current run, or the end of a plan nobody confirmed. The next wake-up is stored first (at
 * the latest the Confirm time or the deadline), so a handler that throws still wakes at the deadline; an
 * error it cannot get past wipes the run's secrets and stops it, rather than leaving it to the retries.
 */
export async function alarm(storage: DurableObjectStorage, deps: RegionRunsDeps): Promise<void> {
  const runId = await storage.get<string>(CURRENT);
  if (!runId) return;
  const run = await storage.get<StoredRun>(runKey(runId));
  if (!run) return void (await storage.delete(CURRENT));
  if (!readable(run)) {
    await stopUnread(storage, deps, run, runId, `its record is version ${run.version}, which this worker does not read: undo it with a worker that does`);
    return;
  }
  if (run.status === 'planned' || run.status === 'running') await deps.setAlarm(Date.parse(run.status === 'planned' ? run.confirmBy : run.deadline));
  try {
    await stepCurrent(storage, deps, run, runId);
  } catch (error) {
    deps.log({ operation: 'regionRun', runId, regionId: run.regionId, step: 'alarm-failed', reason: messageOf(error) });
    await stopUnread(storage, deps, run, runId, `the run could not go on (${messageOf(error)}): undo it`);
  }
}

/**
 * Stop a run this handler could not step: its secrets go first, then the stop. A record it cannot read as a
 * run still ends `stopped`, with nothing of it but its status and reason changed.
 */
async function stopUnread(storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, runId: string, why: string): Promise<void> {
  await wipe(storage, runId);
  const latest = (await storage.get<StoredRun>(runKey(runId))) ?? run;
  if (latest.status !== 'planned' && latest.status !== 'running') return void (await storage.delete(CURRENT));
  try {
    await stop(storage, deps, latest, why);
  } catch {
    await putRun(storage, { ...latest, status: 'stopped', endedAt: deps.now().toISOString(), reason: why });
    await storage.delete(CURRENT);
  }
}

async function stepCurrent(storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, runId: string): Promise<void> {
  const now = deps.now();
  if (run.status === 'planned') {
    if (now.toISOString() >= run.confirmBy) await end(storage, deps, run, 'cancelled', 'not confirmed in time');
    else await deps.setAlarm(Date.parse(run.confirmBy));
    return;
  }
  if (run.status !== 'running') return void (await storage.delete(CURRENT));
  if (now.toISOString() >= run.deadline) {
    await stop(storage, deps, run, 'the deadline passed (the token expires, or an hour since the submit)');
    return;
  }
  const sealed = await storage.get<string>(tokenKey(runId));
  if (!sealed) {
    await stop(storage, deps, run, 'its token is gone');
    return;
  }
  const token = await openRunSecret(deps.bindings, runId, 'token', sealed);
  const vault = vaultOf(storage, deps, runId);
  let provider: CloudProvider;
  try {
    provider = guardedProvider(deps.provider(token), token);
  } catch (error) {
    await stop(storage, deps, run, messageOf(error));
    return;
  }
  try {
    await advance(run.record, {
      provider, vault, now: deps.now, log: deps.log,
      ...(deps.settle ? { settle: deps.settle } : {}),
      ...(deps.nodeStart ? { nodeStart: deps.nodeStart } : {}),
      register: (input) => register(deps, run, provider, vault, input),
      otherLiveRuns: async () => liveOf(await allRuns(storage), runId),
      // Every write is conditional: over the record one revision before, of a run still running and not
      // stopped. Whatever happened meanwhile (a cancel or an undo answered while this step waited on the
      // provider) wins, and nothing more is created. The step, `creating`, is written before its create;
      // the object's output gate holds the create's request until that write is durable, so a crash in
      // between wakes the next alarm to a `creating` step.
      persist: async (record) => {
        const latest = await storage.get<StoredRun>(runKey(runId));
        if (latest?.status !== 'running' || latest.record.stopped || latest.record.rev !== record.rev - 1) {
          throw new RecordChanged(`run ${runId} moved on`);
        }
        await putRun(storage, { ...latest, record });
      },
    });
  } catch (error) {
    if (!(error instanceof RecordChanged)) throw error;
    deps.log({ operation: 'regionRun', runId, regionId: run.regionId, step: 'refused-write', reason: 'the stored run moved on' });
  }
  const saved = await storage.get<StoredRun>(runKey(runId));
  if (saved?.status !== 'running') return;
  const next = saved.record;
  const state = runState(next);
  if (state === 'done') {
    const revoke = next.steps.find((s) => s.key === 'revoke');
    await end(storage, deps, saved, 'done', revoke?.outcome === 'not-revoked'
      ? `registered, but the cloud token could not be revoked: revoke it by hand at the provider (the token submitted with run ${runId} at ${saved.submittedAt}, valid until ${saved.deadline} at the latest by its stated expiry); this object no longer holds it`
      : undefined);
    return;
  }
  if (state === 'refused') {
    const step = next.steps.find((s) => s.status === 'refused')!;
    await stop(storage, deps, saved, step.error ?? 'a step refused');
    return;
  }
  // The keys' secrets are in the region's credential record once it is registered: none stays here.
  if (next.steps.find((s) => s.key === 'register')?.status === 'done') await wipeKeys(storage, runId);
  const waiting = next.steps.some((s) => s.status === 'uncertain' || s.status === 'creating');
  await deps.setAlarm(deps.now().getTime() + (waiting ? UNCERTAIN_EVERY_MS : STEP_EVERY_MS));
}

async function wipeKeys(storage: DurableObjectStorage, runId: string): Promise<void> {
  const keys = await storage.list<HeldKey>({ prefix: keyPrefix(runId) });
  for (const [name, held] of keys) if (held.sealed) await storage.put(name, { keyId: held.keyId });
}

export interface UndoInput {
  readonly token: string;
  /** When the token expires, as the person states it: at most a day away. */
  readonly tokenExpiresAt: string;
  readonly deleteBucket?: boolean;
  /** The person accepts that a step whose create was not seen to succeed may have left something. */
  readonly acceptUnaccounted?: boolean;
  /** With `acceptUnaccounted`: revoke the token even so. What may remain is in the answer. */
  readonly revokeAnyway?: boolean;
  readonly actor: PlatformActorId;
}

/**
 * Remove what a run made, with a token typed for this call and kept nowhere. A running run is stopped
 * first, and the stop holds whatever the undo then answers. The region is the run's own. Each undo looks
 * again for the steps whose create was not seen to succeed, and the run keeps which it found. The run is
 * `undone` once nothing failed, nothing remains and nothing is unaccounted for, or once the person had
 * the token revoked anyway (its reason names the steps that may have left something); until then it
 * stays `stopped`, with what the last undo did and when its token expires, and a later undo goes on.
 *
 * A run that registered its region is not undone while the registry holds it: the undo asks the registry
 * and refuses, and the region is removed instead (`removeRegion`), which takes it out of the registry first.
 */
export function undoRun(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: UndoInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  return oneAtATime(storage, deps, runId, () => undoHeld(storage, deps, runId, input));
}

/**
 * One undo or removal of a run at a time, on a record of this version: the provider calls of two would
 * interleave. The marker is read and set with only storage between, so no other call comes in between.
 */
async function oneAtATime<T>(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, held: () => Promise<Answer<T>>): Promise<Answer<T>> {
  const run = await storage.get<StoredRun>(runKey(runId));
  if (!run) return no(404, `no run ${runId}`);
  const versioned = otherVersion(run, runId);
  if (versioned) return versioned;
  const stored = await storage.get<string | UndoHold>(undoingKey(runId));
  const since = typeof stored === 'string' ? stored : stored?.since;
  if (since && deps.now().getTime() - Date.parse(since) < UNDO_HOLD_MS) return no(409, `an undo of run ${runId} is in progress since ${since}: wait for its answer`);
  // Each undo's own hold: one that outlived UNDO_HOLD_MS releases only its own, never a later undo's.
  const mine: UndoHold = { since: deps.now().toISOString(), holder: crypto.randomUUID() };
  await storage.put(undoingKey(runId), mine);
  try {
    return await held();
  } finally {
    const now = await storage.get<string | UndoHold>(undoingKey(runId));
    if (typeof now === 'object' && now.holder === mine.holder) await storage.delete(undoingKey(runId));
  }
}

async function undoHeld(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: UndoInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  let run = (await storage.get<StoredRun>(runKey(runId)))!;
  if (run.status === 'planned') return no(409, `run ${runId} is planned and has made nothing: cancel it`);
  if (run.status === 'cancelled') return no(409, `run ${runId} was cancelled before it made anything`);
  if (run.status === 'undone') return no(409, `run ${runId} is already undone`);
  if (run.status === 'done' || run.status === 'removing') {
    return no(409, `run ${runId} registered region ${run.regionId}: remove the region instead, which takes it out of the registry first`);
  }
  if (run.status === 'running') run = await stop(storage, deps, run, `undo asked by ${input.actor}`);
  return undoStored(storage, deps, run, input, 'stopped');
}

/** What an undo reads the region's placements and the registry through. */
function undoDepsOf(deps: RegionRunsDeps, db: D1Database, provider: CloudProvider): UndoDeps {
  return {
    provider, log: deps.log, now: deps.now, ...(deps.settle ? { settle: deps.settle } : {}),
    serves: async (regionId) => !!(await db.prepare('SELECT 1 FROM fleet_tenant_regions WHERE region_id = ?').bind(regionId).first()),
    // The registry's own answer, by the run's bucket: a row another run or a person registered is not this run's. A read that throws refuses the undo.
    registered: async (regionId, runId) =>
      (await db.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(regionId).first<{ bucket: string }>())?.bucket === resourceName(runId, 'bucket'),
  };
}

function undoOptionsOf(run: StoredRun, input: UndoInput): UndoOptions {
  return {
    tokenExpiresAt: input.tokenExpiresAt, deleteBucket: input.deleteBucket ?? false,
    acceptUnaccounted: input.acceptUnaccounted ?? false, revokeAnyway: input.revokeAnyway ?? false,
    earlierBackups: run.lastUndo?.keptBackups ?? [],
  };
}

/**
 * Run the undo over a stopped record with the person's token, and keep what it answers. The run ends
 * (`undone`) once nothing failed or remains and nothing is unaccounted for, or the token was revoked
 * anyway; until then it is stored as `whileOpen`, with what this undo did, for a person to go on from.
 */
async function undoStored(
  storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, input: UndoInput, whileOpen: 'stopped' | 'removing',
): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  const db = deps.db;
  if (!db) return no(501, 'no fleet registry bound');
  let result: UndoOutcome;
  try {
    const provider = guardedProvider(deps.provider(input.token), input.token);
    result = await undo(run.record, undoDepsOf(deps, db, provider), undoOptionsOf(run, input));
  } catch (error) {
    return no(error instanceof UndoRefused ? 409 : error instanceof NoProviderClient ? 501 : 502, messageOf(error));
  }
  const outcome: UndoSummary = {
    at: deps.now().toISOString(), removed: result.removed.length, kept: result.kept.length, failed: result.failed,
    remaining: result.remaining.length, left: result.left, interfaces: result.interfaces, keptBackups: result.keptBackups, keptItems: result.keptItems, accounted: result.accounted, unaccounted: result.unaccounted, token: result.token, account: result.account,
    ...(result.tokenExpiresAt ? { tokenExpiresAt: result.tokenExpiresAt } : {}),
    leftInWords: result.leftInWords,
    ...(result.leftMonthly === undefined ? {} : { leftMonthly: result.leftMonthly, currency: result.currency }),
  };
  const nothingLeft = result.failed.length === 0 && result.remaining.length === 0;
  // With unaccounted steps the run ends once the person asked to revoke anyway and the token is revoked, or
  // can only expire (some providers revoke nothing): then it ends at its stated expiry, at most a day away.
  const tokenEnded = result.token === 'revoked' || (input.revokeAnyway === true && result.token === 'expires');
  const over = nothingLeft && (result.unaccounted.length === 0 || tokenEnded);
  const latest: StoredRun = { ...run, status: whileOpen, record: result.record, kept: result.kept.length, lastUndo: outcome };
  const done = whileOpen === 'removing' ? `region removed by ${input.actor}` : `undone by ${input.actor}`;
  const reason = result.unaccounted.length === 0
    ? done
    : `${done}, ${result.token === 'revoked' ? 'the token revoked' : `the token not revocable and expiring at ${result.tokenExpiresAt}`} though steps ${result.unaccounted.join(', ')} may have made something no list showed`;
  const saved = over ? await end(storage, deps, latest, 'undone', reason) : (await putRun(storage, latest), latest);
  return { ok: true, run: viewOf(saved), outcome };
}

export interface KeptPassInput {
  readonly token: string;
  /** When the token expires, as the person states it: at most a day away. */
  readonly tokenExpiresAt: string;
  readonly actor: PlatformActorId;
}

/**
 * A later pass over what an undone run's last undo kept (its bucket and storage), with a token typed for this
 * call and kept nowhere: only those, by the ids the undo recorded. Never forced: what still holds data stays
 * kept, named with why and its cost. The run stays undone; what is kept now replaces what was.
 */
export async function removeKeptRun(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: KeptPassInput): Promise<Answer<{ run: RunView; outcome: KeptPassSummary }>> {
  const run = await storage.get<StoredRun>(runKey(runId));
  if (!run) return no(404, `no run ${runId}`);
  const versioned = otherVersion(run, runId);
  if (versioned) return versioned;
  if (run.status !== 'undone') return no(409, `run ${runId} is not undone: undo it first`);
  const items = run.lastUndo?.keptItems;
  if (!items) return no(409, `run ${runId}'s undo did not record what it kept by id: a person removes it at the provider`);
  if (items.length === 0) return no(409, `run ${runId}'s undo kept nothing`);
  // The same hold as an undo: one pass at a time, as the provider calls of two would interleave.
  const held = await storage.get<string | UndoHold>(undoingKey(runId));
  const since = typeof held === 'string' ? held : held?.since;
  if (since && deps.now().getTime() - Date.parse(since) < UNDO_HOLD_MS) return no(409, `an undo of run ${runId} is in progress since ${since}: wait for its answer`);
  const mine: UndoHold = { since: deps.now().toISOString(), holder: crypto.randomUUID() };
  await storage.put(undoingKey(runId), mine);
  try {
    const db = deps.db;
    if (!db) return no(501, 'no fleet registry bound');
    let result: KeptPassOutcome;
    try {
      const provider = guardedProvider(deps.provider(input.token), input.token);
      result = await removeKept(run.record, items, {
        provider, log: deps.log, now: deps.now,
        serves: async (regionId) => !!(await db.prepare('SELECT 1 FROM fleet_tenant_regions WHERE region_id = ?').bind(regionId).first()),
      }, { tokenExpiresAt: input.tokenExpiresAt });
    } catch (error) {
      return no(error instanceof UndoRefused ? 409 : error instanceof NoProviderClient ? 501 : 502, messageOf(error));
    }
    const outcome: KeptPassSummary = {
      at: deps.now().toISOString(), removed: result.removed.length, failed: result.failed, left: result.left, token: result.token, account: result.account,
      ...(result.tokenExpiresAt ? { tokenExpiresAt: result.tokenExpiresAt } : {}),
    };
    // What the pass found kept replaces what the undo kept, and its words with it.
    const latest = (await storage.get<StoredRun>(runKey(runId)))!;
    const { leftMonthly: _m, currency: _c, ...before } = latest.lastUndo!;
    const lastUndo: UndoSummary = {
      ...before, kept: result.keptItems.length, keptItems: result.keptItems, keptPass: outcome, leftInWords: result.leftInWords,
      ...(result.leftMonthly === undefined ? {} : { leftMonthly: result.leftMonthly, currency: result.currency }),
    };
    const saved: StoredRun = { ...latest, kept: result.keptItems.length, lastUndo };
    await putRun(storage, saved);
    deps.log({ operation: 'regionKeptPass', runId, regionId: run.regionId, actor: input.actor, removed: outcome.removed, kept: result.keptItems.length, failed: outcome.failed.length, token: outcome.token });
    return { ok: true, run: viewOf(saved), outcome };
  } finally {
    const now = await storage.get<string | UndoHold>(undoingKey(runId));
    if (typeof now === 'object' && now.holder === mine.holder) await storage.delete(undoingKey(runId));
  }
}

/** What is placed on a region: the tenants pinned to it (their data lives there) and the apps placed. */
async function placedOn(db: D1Database, regionId: string): Promise<string | undefined> {
  const [tenants, apps] = await db.batch([
    db.prepare('SELECT tenant_id AS id FROM fleet_tenant_regions WHERE region_id = ? ORDER BY tenant_id').bind(regionId),
    db.prepare(`SELECT tenant_id || '/' || vertical_slug AS id FROM fleet_app_placements JOIN fleet_tenant_regions USING (tenant_id)
      WHERE region_id = ? ORDER BY tenant_id, vertical_slug`).bind(regionId),
  ]) as [D1Result<{ id: string }>, D1Result<{ id: string }>];
  const named = (rows: D1Result<{ id: string }>) => rows.results.map((r) => r.id).join(', ');
  if (tenants.results.length === 0) return undefined;
  return `tenants ${named(tenants)}${apps.results.length ? `; apps ${named(apps)}` : ''}`;
}

/** A removal as the person asks for it: the undo's input, and the region's id typed again to confirm it. */
export interface RemoveInput extends UndoInput {
  readonly confirmRegion: string;
}

/**
 * Take a registered region out: the registry first, then what its run made, by the undo's rules (only
 * what carries the run's label AND a name it gave, or an id in its record; anything else is left and
 * reported). Refused while any tenant or app is placed on the region, naming them, and unless the person
 * typed the region's id again (`confirmRegion`).
 *
 * Every call is a person's, with a token typed for it: no alarm or timer ever reaches the provider for a
 * removal. The order, and what a stop at each point leaves:
 *
 * 1. Checks, changing nothing: the region typed again; the registry holds the region under the run's
 *    bucket, or the record says the run may have registered; nothing placed on it; then every check the
 *    undo makes before it changes anything (`undoChecks`: the token's stated expiry, its account or what
 *    it sees, the register step's settle window, steps that may have made something no list shows, and a
 *    provider client to make the calls with). A refusal here leaves everything as it was.
 * 2. The run is stopped (a running one), so it registers nothing more. A refusal after this point leaves a
 *    stopped run, which a later removal goes on from.
 * 3. The registry rows go in one batch, each statement only while nothing is placed on the region and the
 *    region row names this run's bucket, and are read again. A placement made meanwhile keeps them all and
 *    the call says nothing was removed. A row that is another region's is left: refused for a run not yet
 *    `removing`; for one already `removing` (its own rows went on an earlier call, and the id was taken
 *    since), it is not touched and the removal goes on.
 * 4. The run is stored `removing`, then the undo removes what the run made. It stops wherever it must (a
 *    failed removal, something unaccounted for) with what remains in `lastUndo`, and the next call goes on
 *    from step 1, which then finds no rows of the run's.
 */
export function removeRegion(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: RemoveInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  return oneAtATime(storage, deps, runId, () => removeHeld(storage, deps, runId, input));
}

async function removeHeld(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: RemoveInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  let run = (await storage.get<StoredRun>(runKey(runId)))!;
  if (input.confirmRegion !== run.regionId) return no(409, `type the region's id, ${run.regionId}, to confirm its removal`);
  // A run may have registered without finishing (its revoke step failing, a stop during the registry write).
  const register = run.record.steps.find((s) => s.key === 'register')?.status;
  const mayHaveRegistered = register === 'done' || register === 'registering';
  const db = deps.db;
  if (!db) return no(501, 'no fleet registry bound');
  const { regionId } = run;
  const bucket = resourceName(runId, 'bucket');
  // A register step can write the rows and then refuse, so a run the record says never registered is asked of
  // the registry before it is turned away: what the registry holds decides.
  if (!(run.status === 'done' || run.status === 'removing' || ((run.status === 'running' || run.status === 'stopped') && mayHaveRegistered))) {
    const held = await db.prepare('SELECT 1 AS held FROM fleet_regions WHERE id = ? AND bucket = ?').bind(regionId, bucket).first<{ held: number }>();
    if (!held) return no(409, `run ${runId} is ${run.status} and the fleet registry does not hold its region: undo it instead`);
  }
  const placed = await placedOn(db, regionId);
  if (placed) return no(409, `region ${regionId} has ${placed} placed on it: move them off first`);
  // Every check the undo makes before it changes anything, made before the run is stopped or a row goes.
  try {
    const provider = guardedProvider(deps.provider(input.token), input.token);
    await undoChecks(run.record, undoDepsOf(deps, db, provider), undoOptionsOf(run, input));
  } catch (error) {
    return no(error instanceof UndoRefused ? 409 : error instanceof NoProviderClient ? 501 : 502, messageOf(error));
  }
  // Stopped before the registry rows go, so the run cannot register again after them. Read again first: the alarm may
  // have stepped the run while the checks waited on the registry and the provider, and a stop writes the record it is given.
  run = (await storage.get<StoredRun>(runKey(runId)))!;
  if (run.status === 'running') run = await stop(storage, deps, run, `region removal asked by ${input.actor}`);
  // Every call takes the rows out again: a registry write that was still in flight may have put them back.
  const row = await db.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(regionId).first<{ bucket: string }>();
  const anothers = row !== null && row.bucket !== bucket;
  if (anothers && run.status !== 'removing') return no(409, `the registry holds another region under ${regionId}: it is not this run's, and is left`);
  if (row && !anothers) {
    const unplaced = 'NOT EXISTS (SELECT 1 FROM fleet_tenant_regions WHERE region_id = ?)';
    const ours = `EXISTS (SELECT 1 FROM fleet_regions WHERE id = ? AND bucket = ?)`;
    await db.batch([
      // A publication pass writes this row once the region has answered; it references the region, so it goes first.
      db.prepare(`DELETE FROM fleet_region_status WHERE region_id = ? AND ${unplaced} AND ${ours}`).bind(regionId, regionId, regionId, bucket),
      db.prepare(`DELETE FROM fleet_region_credentials WHERE region_id = ? AND ${unplaced} AND ${ours}`).bind(regionId, regionId, regionId, bucket),
      db.prepare(`DELETE FROM fleet_region_nodes WHERE region_id = ? AND ${unplaced} AND ${ours}`).bind(regionId, regionId, regionId, bucket),
      db.prepare(`DELETE FROM fleet_regions WHERE id = ? AND bucket = ? AND ${unplaced}`).bind(regionId, bucket, regionId),
    ]);
    if (await db.prepare('SELECT 1 FROM fleet_regions WHERE id = ?').bind(regionId).first()) {
      const now = await placedOn(db, regionId);
      return no(409, `region ${regionId} ${now ? `has ${now} placed on it` : 'is still registered'}: nothing was removed`);
    }
  }
  deps.log({ operation: 'removeRegion', runId, regionId, actor: input.actor, registry: !row ? 'absent' : anothers ? 'another region, left' : 'removed' });
  // Read again after the registry's answers, so what was written to the run meanwhile is kept.
  const latest = (await storage.get<StoredRun>(runKey(runId)))!;
  const removing: StoredRun = latest.status === 'removing' ? latest : { ...latest, status: 'removing', record: stopRun(latest.record, `region removal asked by ${input.actor}`) };
  if (removing !== latest) await putRun(storage, removing);
  return undoStored(storage, deps, removing, input, 'removing');
}

export async function runsOf(storage: DurableObjectStorage): Promise<ListedRun[]> {
  return (await allRuns(storage)).sort((a, b) => a.runId.localeCompare(b.runId)).map(listedView);
}

export async function indexRegion(storage: DurableObjectStorage, regionId: string, at: string): Promise<void> {
  if (!(await storage.get(`region:${regionId}`))) await storage.put(`region:${regionId}`, { firstAt: at });
}

export async function indexedRegions(storage: DurableObjectStorage): Promise<string[]> {
  return [...(await storage.list({ prefix: 'region:' })).keys()].map((k) => k.slice('region:'.length));
}

export interface RegionRunsEnv {
  readonly AUTH_DB?: D1Database;
  readonly REGION_RUNS?: DurableObjectNamespace<RegionRunsDO>;
}

/** No provider client is wired in: every call that would reach one answers 501 until one is. */
const noProviderClient = (): ProviderClient => {
  throw new NoProviderClient('no provider client is wired in');
};

export class RegionRunsDO extends DurableObject<RegionRunsEnv> {
  private deps(): RegionRunsDeps {
    const ns = this.env.REGION_RUNS;
    return {
      bindings: this.env,
      db: this.env.AUTH_DB,
      provider: noProviderClient,
      now: () => new Date(),
      log: (line) => console.log(JSON.stringify(line)),
      setAlarm: (at) => this.ctx.storage.setAlarm(at),
      index: async (regionId) => {
        if (!ns) throw new Error('no region runs namespace bound');
        await ns.get(ns.idFromName(INDEX)).indexRegion(regionId);
      },
    };
  }

  submit(input: SubmitInput) { return submit(this.ctx.storage, this.deps(), input); }
  confirm(runId: string, actor: PlatformActorId) { return confirm(this.ctx.storage, this.deps(), runId, actor); }
  cancel(runId: string, actor: PlatformActorId) { return cancel(this.ctx.storage, this.deps(), runId, actor); }
  undo(runId: string, input: UndoInput) { return undoRun(this.ctx.storage, this.deps(), runId, input); }
  removeRegion(runId: string, input: RemoveInput) { return removeRegion(this.ctx.storage, this.deps(), runId, input); }
  removeKept(runId: string, input: KeptPassInput) { return removeKeptRun(this.ctx.storage, this.deps(), runId, input); }
  runs() { return runsOf(this.ctx.storage); }
  indexRegion(regionId: string) { return indexRegion(this.ctx.storage, regionId, new Date().toISOString()); }
  regions() { return indexedRegions(this.ctx.storage); }

  override async alarm(): Promise<void> {
    await alarm(this.ctx.storage, this.deps());
  }
}
