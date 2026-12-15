import { DurableObject } from 'cloudflare:workers';
import {
  RECONCILE_WARMUP_BATCH,
  RECONCILE_WARMUP_GAP_MS,
  type ReconcileWarmupPlan,
  type ReconcileWarmupTarget,
} from '@substrat-run/control-plane-api';
import type { ScopeId, TenantId } from '@substrat-run/contracts';

/**
 * K-69 (rfc/tenant-scale.md §7.5): the object a promote's warm-up runs in, one per vertical
 * (`RECONCILE_WARMUP`, `reconcileWarmupName`). Who is woken is `reconcileWarmupPlan`'s, in
 * control-plane-api; this object only holds the list and steps through it from its alarm, a batch
 * a link, each link arming the next (the self-kick chain K-69 names). A later promote of the same
 * vertical replaces the list, since the installs behind are then the newer version's.
 *
 * The plan is read from the alarm, not from `start`, so a promote's answer waits for one write and
 * no directory read. Nothing here decides a reconcile: each woken install asks on its own wake, and
 * the on-wake handler judges and writes the receipt. A link that fails is retried by the runtime's
 * alarm retry; a wake that is lost is counted and left to the install's own next wake.
 */

/** Where one vertical's warm-up lives. */
export function reconcileWarmupName(vertical: string): string {
  return `reconcile-warmup:${vertical}`;
}

export interface ReconcileWarmupState {
  /** Which start this is: a link whose start was replaced while it awaited stops. */
  run: string;
  vertical: string;
  versionId: string;
  startedAt: string;
  phase: 'planning' | 'warming' | 'done';
  /** Installs listed to wake. */
  total: number;
  /** Installs behind but idle, left to their own next wake. */
  idle: number;
  woken: number;
  /** Wakes whose kick did not reach the install's drain object. */
  lost: number;
  /** The last list position woken. */
  cursor: number;
  skipped?: string;
  finishedAt?: string;
}

export interface ReconcileWarmupConfig<Env> {
  plan(env: Env, vertical: string): Promise<ReconcileWarmupPlan>;
  /** Wake one install. `lost` when it did not reach the install. */
  wake(env: Env, target: ReconcileWarmupTarget): Promise<'woken' | 'lost'>;
  batch?: number;
  gapMs?: number;
}

const STATE_KEY = 'state';
const TARGETS_DDL = `CREATE TABLE IF NOT EXISTS warmup_targets (seq INTEGER PRIMARY KEY, tenant_id TEXT NOT NULL, scope_id TEXT NOT NULL)`;

/** Record a warm-up and arm the alarm that plans it. Replaces any warm-up of the vertical in progress. */
export async function startReconcileWarmup(
  storage: DurableObjectStorage,
  vertical: string,
  versionId: string,
  now: Date = new Date(),
): Promise<ReconcileWarmupState> {
  const state: ReconcileWarmupState = {
    run: crypto.randomUUID(),
    vertical,
    versionId,
    startedAt: now.toISOString(),
    phase: 'planning',
    total: 0,
    idle: 0,
    woken: 0,
    lost: 0,
    cursor: 0,
  };
  storage.sql.exec(TARGETS_DDL);
  storage.sql.exec(`DELETE FROM warmup_targets`);
  await storage.put(STATE_KEY, state);
  await storage.setAlarm(now.getTime());
  return state;
}

/**
 * One link of the chain: plan, or wake the next batch. Re-arms the alarm while there is more, and
 * returns the state it left (null when there is no warm-up, or a newer start replaced this one).
 */
export async function stepReconcileWarmup<Env>(
  storage: DurableObjectStorage,
  env: Env,
  config: ReconcileWarmupConfig<Env>,
  now: () => number = Date.now,
): Promise<ReconcileWarmupState | null> {
  const state = await storage.get<ReconcileWarmupState>(STATE_KEY);
  if (!state || state.phase === 'done') return null;
  const current = async () => (await storage.get<ReconcileWarmupState>(STATE_KEY))?.run === state.run;
  storage.sql.exec(TARGETS_DDL);

  if (state.phase === 'planning') {
    const plan = await config.plan(env, state.vertical);
    if (!(await current())) return null;
    for (const [i, t] of plan.targets.entries()) {
      storage.sql.exec(`INSERT INTO warmup_targets (seq, tenant_id, scope_id) VALUES (?, ?, ?)`, i + 1, t.tenantId, t.scopeId);
    }
    const planned: ReconcileWarmupState = {
      ...state,
      phase: plan.targets.length > 0 ? 'warming' : 'done',
      total: plan.targets.length,
      idle: plan.idle,
      ...(plan.skipped ? { skipped: plan.skipped } : {}),
    };
    return settle(storage, planned, now(), 0);
  }

  const batch = config.batch ?? RECONCILE_WARMUP_BATCH;
  const rows = storage.sql
    .exec(`SELECT seq, tenant_id, scope_id FROM warmup_targets WHERE seq > ? ORDER BY seq LIMIT ?`, state.cursor, batch)
    .toArray() as { seq: number; tenant_id: string; scope_id: string }[];
  let { woken, lost, cursor } = state;
  for (const row of rows) {
    const outcome = await config
      .wake(env, { tenantId: row.tenant_id as TenantId, scopeId: row.scope_id as ScopeId })
      .catch(() => 'lost' as const);
    if (outcome === 'woken') woken += 1;
    else lost += 1;
    cursor = row.seq;
  }
  if (!(await current())) return null;
  const phase = cursor >= state.total ? 'done' : 'warming';
  return settle(storage, { ...state, woken, lost, cursor, phase }, now(), config.gapMs ?? RECONCILE_WARMUP_GAP_MS);
}

async function settle(storage: DurableObjectStorage, state: ReconcileWarmupState, at: number, gapMs: number): Promise<ReconcileWarmupState> {
  if (state.phase === 'done') {
    const done = { ...state, finishedAt: new Date(at).toISOString() };
    storage.sql.exec(`DELETE FROM warmup_targets`);
    await storage.put(STATE_KEY, done);
    // One line per warm-up, beside the progress reading: how many were woken, lost, and left idle.
    console.log('reconcile-warmup', {
      vertical: done.vertical,
      versionId: done.versionId,
      total: done.total,
      woken: done.woken,
      lost: done.lost,
      idle: done.idle,
      ...(done.skipped ? { skipped: done.skipped } : {}),
    });
    return done;
  }
  await storage.put(STATE_KEY, state);
  await storage.setAlarm(at + gapMs);
  return state;
}

export function defineReconcileWarmupDO<Env>(config: ReconcileWarmupConfig<Env>) {
  return class ReconcileWarmupDO extends DurableObject<Env> {
    async start(vertical: string, versionId: string): Promise<void> {
      await startReconcileWarmup(this.ctx.storage, vertical, versionId);
    }

    /** The warm-up as it stands, or null when none was started. */
    async status(): Promise<ReconcileWarmupState | null> {
      return (await this.ctx.storage.get<ReconcileWarmupState>(STATE_KEY)) ?? null;
    }

    override async alarm(): Promise<void> {
      await stepReconcileWarmup(this.ctx.storage, this.env, config);
    }
  };
}

/** The stub shape the promote's starter calls. */
export interface ReconcileWarmupDo {
  start(vertical: string, versionId: string): Promise<void>;
  status(): Promise<ReconcileWarmupState | null>;
}
