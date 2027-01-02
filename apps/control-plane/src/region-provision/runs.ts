import { DurableObject } from 'cloudflare:workers';
import { addDecimal, fleetRegionSubmission, type PlatformActorId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { base64url } from 'jose';
import { insertRegion } from '../fleet-regions.js';
import { openRunSecret, sealRunSecret } from '../region-credentials.js';
import { plan, resourceName, stillCosting, type EarlierRun, type Plan, type ProvisionForm } from './plan.js';
import { guardedProvider, ProviderError, type CloudProvider, type ProviderClient } from './provider.js';
import {
  advance, RecordChanged, runState, startRun, stepOpen, stopRun, TOKEN_LIFETIME_MAX_MS, undo, UndoRefused, UNCERTAIN_SETTLE,
  type KeyVault, type LeftAlone, type RegisterInput, type RunDeps, type RunRecord, type UndoOutcome,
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
 * - A key's secret is wiped once the register step has written it into the region's credential record,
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
export const RUN_RECORD_VERSION = 1;
/** A plan not confirmed within this is cancelled and its token wiped. */
export const CONFIRM_WITHIN_MS = 15 * 60_000;
/** A run's deadline: the token's stated expiry, and never later than this after the submit. */
export const RUN_DEADLINE_MAX_MS = 60 * 60_000;
/** One step per alarm: this often, or `UNCERTAIN_EVERY_MS` while a step waits for a name to settle. */
export const STEP_EVERY_MS = 5_000;
export const UNCERTAIN_EVERY_MS = 30_000;
/** The index object's name. A region id is a label, so it cannot be this. */
export const INDEX = '_index';

export type RunStatus = 'planned' | 'running' | 'done' | 'stopped' | 'cancelled' | 'undone';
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
  readonly accounted: readonly string[];
  readonly unaccounted: readonly string[];
  readonly token: UndoOutcome['token'];
  /** When a token not revoked stops working on its own. */
  readonly tokenExpiresAt?: string;
}

export interface RegionRunsDeps {
  /** The worker's bindings: the region credential ring is read from them. */
  readonly bindings: object;
  readonly db: D1Database | undefined;
  /** The provider's client, made with a token. Throws `NoProviderClient` while none is built. */
  provider(token: string): ProviderClient;
  now(): Date;
  log(line: Record<string, unknown>): void;
  setAlarm(at: number): Promise<void>;
  /** Record the region id in the index object. */
  index(regionId: string): Promise<void>;
  readonly settle?: RunDeps['settle'];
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
const otherVersion = (run: StoredRun, runId: string): Refusal | undefined =>
  run.version === RUN_RECORD_VERSION ? undefined : no(409, `run ${runId} is stored as version ${run.version}, which this worker does not read: a person looks`);

interface HeldKey { readonly keyId: string; readonly sealed?: string }

const messageOf = (error: unknown): string =>
  error instanceof ProviderError || error instanceof UndoRefused || error instanceof NoProviderClient
    ? error.message
    : 'the provider could not be reached';

/** A run as staff see it: everything but the form's own figures repeated, and never a sealed value. */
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
    plan: { currency: run.plan.currency, taxIncluded: run.plan.taxIncluded, hourly: run.plan.hourly, monthly: run.plan.monthly, earlierMonthly: run.plan.earlierMonthly, totalMonthly: run.plan.totalMonthly, ceilingMonthly: run.plan.ceilingMonthly, lines: run.plan.lines },
    steps: run.record.steps.map(({ key, status, attempts, error, failedCreates }) => ({ key, status, attempts, ...(failedCreates ? { failedCreates } : {}), ...(error ? { error } : {}) })),
  };
}
export type RunView = ReturnType<typeof viewOf>;

async function allRuns(storage: DurableObjectStorage): Promise<StoredRun[]> {
  return [...(await storage.list<StoredRun>({ prefix: 'run:' })).values()];
}

/** The region's runs that are not over: one at a time, which the run's check step holds too. */
const liveOf = (runs: readonly StoredRun[], except?: string): string[] =>
  runs.filter((r) => (r.status === 'planned' || r.status === 'running') && r.runId !== except).map((r) => r.runId);

/** Earlier runs that may still cost: stopped and not undone, or undone with the bucket kept. */
/**
 * Earlier runs that may still cost. A stopped one comes with its steps that may have made something no list
 * shows yet, and those are reserved. An undone one comes without: ending it took the person's word that
 * what no list showed is not there (an undo going on without it, and revoking anyway), and that releases
 * the reservation. It still counts by what the provider lists while it kept something, or ended with steps
 * unaccounted for: what such a step made may turn up in a list later.
 */
const earlierOf = (runs: readonly StoredRun[], deps: RegionRunsDeps): EarlierRun[] =>
  runs.filter((r) => r.status === 'stopped' || (r.status === 'undone' && ((r.kept ?? 0) > 0 || (r.lastUndo?.unaccounted.length ?? 0) > 0))).map((r) => {
    const open = r.status === 'stopped' ? r.record.steps.filter((s) => stepOpen(s, deps.now(), deps.settle ?? UNCERTAIN_SETTLE)).map((s) => s.key) : [];
    return { runId: r.runId, form: r.record.form, ...(open.length > 0 ? { open } : {}) };
  });

/** What a run made and still holds a month, from its plan: the steps done or uncertain. */
function holdingMonthly(run: StoredRun): string {
  const made = new Set(run.record.steps.filter((s) => s.status === 'done' || s.status === 'creating' || s.status === 'uncertain').map((s) => s.key));
  return run.plan.lines.filter((l) => made.has(l.step)).reduce((sum, l) => addDecimal(sum, l.monthly), '0');
}

/** Wipe the token and every key secret of a run; the key ids stay, an undo needs no secret. */
async function wipe(storage: DurableObjectStorage, runId: string): Promise<void> {
  await storage.delete(tokenKey(runId));
  await wipeKeys(storage, runId);
}

async function end(storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, status: RunStatus, reason?: string): Promise<StoredRun> {
  await wipe(storage, run.runId);
  const ended: StoredRun = { ...run, status, endedAt: deps.now().toISOString(), ...(reason ? { reason } : {}) };
  await storage.put(runKey(run.runId), ended);
  if ((await storage.get<string>(CURRENT)) === run.runId) await storage.delete(CURRENT);
  deps.log({ operation: 'regionRun', runId: run.runId, regionId: run.regionId, status, ...(reason ? { reason } : {}) });
  return ended;
}

/** Stop a run where it is, saying where and what it costs until an undo. */
function stop(storage: DurableObjectStorage, deps: RegionRunsDeps, run: StoredRun, why: string): Promise<StoredRun> {
  const at = run.record.steps.find((s) => s.status !== 'done')?.key ?? 'the end';
  const monthly = holdingMonthly(run);
  return end(storage, deps, { ...run, record: stopRun(run.record, why) }, 'stopped', `stopped at ${at}: ${why}; costs ${monthly} ${run.plan.currency} a month until undone`);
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
  const earlier = earlierOf(runs, deps);
  const live = liveOf(runs);
  let priced: Plan;
  try {
    const provider = guardedProvider(deps.provider(token), token);
    const prices = await provider.prices(form.zone);
    const still = await stillCosting(provider, prices, earlier);
    if ('unpriced' in still) return no(409, `earlier runs of this region hold items the price list does not price: ${still.unpriced.join(', ')}`);
    priced = plan(form, prices, still.monthly, live);
  } catch (error) {
    return no(error instanceof NoProviderClient ? 501 : 502, messageOf(error));
  }
  if ('runs' in priced) return no(409, `run ${priced.runs.join(', ')} of region ${form.regionId} is live: one run at a time`);
  if ('items' in priced) return no(409, `the price list does not price ${priced.items.join(', ')}`);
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
  await storage.put(runKey(runId), run);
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
  await storage.put(runKey(runId), running);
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

/** The access keys' secrets, sealed in the object under the run, until the register step or a stop. */
function vaultOf(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string): KeyVault & { secret(name: string): Promise<HeldKey & { secret?: string }> } {
  return {
    async put(name, keyId, secret) {
      await storage.put(keyPrefix(runId) + name, { keyId, sealed: await sealRunSecret(deps.bindings, runId, `key:${name}`, secret) } satisfies HeldKey);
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
  const submission = fleetRegionSubmission.safeParse({
    id: input.regionId, provider: provider.id, zone: input.zone, bucket: input.bucket, bucketRegion: input.zone,
    endpoint: input.endpoint, baseDomain: input.baseDomain, nodes: input.nodes,
    credentials: {
      keyId: deploy.keyId, secret: deploy.secret, publicKey: run.record.form.deployPublicKey,
      platformSecret: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
    },
  });
  // The issues' paths only: a message could carry a value, and a value could be the secret.
  if (!submission.success) return `the region's registration does not parse at ${submission.error.issues.map((i) => i.path.join('.')).join(', ')}`;
  const inserted = await insertRegion(deps.db, deps.bindings, submission.data, run.actor);
  if (inserted === 'unsealable') throw new Error('regional credential encryption unavailable');
  if (inserted === 'conflict') {
    const row = await deps.db.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(input.regionId).first<{ bucket: string }>();
    if (row?.bucket !== input.bucket) return 'the registry holds another region under this id, domain or bucket';
  }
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
  if (run.version !== RUN_RECORD_VERSION) {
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
    await storage.put(runKey(runId), { ...latest, status: 'stopped', endedAt: deps.now().toISOString(), reason: why });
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
        await storage.put(runKey(runId), { ...latest, record });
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
 * A run that finished registered its region: taking a region out of the registry is not built, so its
 * undo is refused. Today a person removes it by hand (the registry rows, then the resources); a
 * follow-up builds it.
 */
export async function undoRun(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: UndoInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  const run = await storage.get<StoredRun>(runKey(runId));
  if (!run) return no(404, `no run ${runId}`);
  const versioned = otherVersion(run, runId);
  if (versioned) return versioned;
  // One undo at a time: the provider calls of two would interleave. Read and set with only storage between.
  const since = await storage.get<string>(undoingKey(runId));
  if (since && deps.now().getTime() - Date.parse(since) < UNDO_HOLD_MS) return no(409, `an undo of run ${runId} is in progress since ${since}: wait for its answer`);
  await storage.put(undoingKey(runId), deps.now().toISOString());
  try {
    return await undoHeld(storage, deps, runId, input);
  } finally {
    await storage.delete(undoingKey(runId));
  }
}

async function undoHeld(storage: DurableObjectStorage, deps: RegionRunsDeps, runId: string, input: UndoInput): Promise<Answer<{ run: RunView; outcome: UndoSummary }>> {
  let run = (await storage.get<StoredRun>(runKey(runId)))!;
  if (run.status === 'planned') return no(409, `run ${runId} is planned and has made nothing: cancel it`);
  if (run.status === 'cancelled') return no(409, `run ${runId} was cancelled before it made anything`);
  if (run.status === 'undone') return no(409, `run ${runId} is already undone`);
  if (run.status === 'done') return no(409, `run ${runId} registered region ${run.regionId}: taking a region out of the registry is not built`);
  if (run.status === 'running') run = await stop(storage, deps, run, `undo asked by ${input.actor}`);
  const db = deps.db;
  if (!db) return no(501, 'no fleet registry bound');
  let result: UndoOutcome;
  try {
    const provider = guardedProvider(deps.provider(input.token), input.token);
    result = await undo(
      run.record,
      {
        provider, log: deps.log, now: deps.now, ...(deps.settle ? { settle: deps.settle } : {}),
        serves: async (regionId) => !!(await db.prepare('SELECT 1 FROM fleet_tenant_regions WHERE region_id = ?').bind(regionId).first()),
        // The registry's own answer, by the run's bucket: a row another run or a person registered is not this run's. A read that throws refuses the undo.
        registered: async (regionId, runId) =>
          (await db.prepare('SELECT bucket FROM fleet_regions WHERE id = ?').bind(regionId).first<{ bucket: string }>())?.bucket === resourceName(runId, 'bucket'),
      },
      {
        tokenExpiresAt: input.tokenExpiresAt, deleteBucket: input.deleteBucket ?? false,
        acceptUnaccounted: input.acceptUnaccounted ?? false, revokeAnyway: input.revokeAnyway ?? false,
      },
    );
  } catch (error) {
    return no(error instanceof UndoRefused ? 409 : error instanceof NoProviderClient ? 501 : 502, messageOf(error));
  }
  const outcome: UndoSummary = {
    at: deps.now().toISOString(), removed: result.removed.length, kept: result.kept.length, failed: result.failed,
    remaining: result.remaining.length, left: result.left, accounted: result.accounted, unaccounted: result.unaccounted, token: result.token,
    ...(result.tokenExpiresAt ? { tokenExpiresAt: result.tokenExpiresAt } : {}),
  };
  const nothingLeft = result.failed.length === 0 && result.remaining.length === 0;
  // With unaccounted steps the run ends once the person asked to revoke anyway and the token is revoked, or
  // can only expire (some providers revoke nothing): then it ends at its stated expiry, at most a day away.
  const tokenEnded = result.token === 'revoked' || (input.revokeAnyway === true && result.token === 'expires');
  const over = nothingLeft && (result.unaccounted.length === 0 || tokenEnded);
  const latest: StoredRun = { ...run, record: result.record, kept: result.kept.length, lastUndo: outcome };
  const reason = result.unaccounted.length === 0
    ? `undone by ${input.actor}`
    : `undone by ${input.actor}, ${result.token === 'revoked' ? 'the token revoked' : `the token not revocable and expiring at ${result.tokenExpiresAt}`} though steps ${result.unaccounted.join(', ')} may have made something no list showed`;
  const saved = over ? await end(storage, deps, latest, 'undone', reason) : (await storage.put(runKey(runId), latest), latest);
  return { ok: true, run: viewOf(saved), outcome };
}

export async function runsOf(storage: DurableObjectStorage): Promise<RunView[]> {
  return (await allRuns(storage)).sort((a, b) => a.runId.localeCompare(b.runId)).map(viewOf);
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

/** No provider client is built yet: every call that would reach one answers 501 until one is. */
const noProviderClient = (): ProviderClient => {
  throw new NoProviderClient('no provider client is built yet');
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
  runs() { return runsOf(this.ctx.storage); }
  indexRegion(regionId: string) { return indexRegion(this.ctx.storage, regionId, new Date().toISOString()); }
  regions() { return indexedRegions(this.ctx.storage); }

  override async alarm(): Promise<void> {
    await alarm(this.ctx.storage, this.deps());
  }
}
