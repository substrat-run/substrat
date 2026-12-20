/**
 * D-101, D-88, K-84: the control plane's half of the exit's model gate (`ModelGateCalls`, contracts'
 * `model-gate.ts`). The exit reaches it over a service binding no upload gives a script, so the caller
 * is the gate; the tenant, scope and app it passes are a store script's claim, and are checked against
 * the directory here again.
 *
 * - `scope`: the scope on record as the claimed app's, active, in the claimed tenant, itself active
 *   (a suspended or deleting tenant's scopes keep their own status, so the tenant is read too), with
 *   its jurisdiction and its payer's serving hold.
 * - `record`: one call's line, parsed before it is stored (the hosts store what they are given, and
 *   every read parses, so one bad row would fail a whole window's read), filed under the gate's
 *   request id (a replay writes nothing twice), then the serving ceiling's check for a new line.
 * - `budget`: the `(tenant, app)`'s daily figures as the directory holds them (`HostAdmin.modelBudget`,
 *   set through the model-budget routes): the standing figure (null while the default holds, the one
 *   contracts' `modelGateDailyBytes` reads for the exit and the routes alike) beside a raise until its end.
 *
 * Each read lands in the access log under the gate's actor, one row each: `scope` (the scope and
 * tenant reads) once per scope per budget object every five minutes, `budget` (a `modelBudget` row)
 * once per pair every five minutes, `record` once per call (`docs/rfc/tenant-scale.md` §8.4 counts
 * them).
 *
 * Plain functions over their reads and writes, so the suites reach them without the workers runtime;
 * the entrypoint in `worker.ts` is a shell.
 */
import {
  modelGateClaim,
  modelUsageLine,
  tenantId as tenantIdSchema,
  verticalSlug,
  type ModelBudgetFigure,
  type ModelGateRecordAnswer,
  type ModelGateScope,
  type ModelUsageLine,
  type PlatformActorId,
  type Scope,
  type ScopeId,
  type Tenant,
  type TenantId,
} from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/** The longest request id the gate draws for a call. */
const REQUEST_ID_MAX = 128;

export interface ModelGateCallsDeps {
  /** The directory's record of the scope. Throws when it could not be read. */
  record(tenantId: TenantId, scopeId: ScopeId): Promise<Scope | undefined>;
  /** The directory's record of the tenant. Throws when it could not be read. */
  tenant(tenantId: TenantId): Promise<Tenant | undefined>;
  /** The end of the tenant's serving hold as written (D-88), or null. */
  holdUntil(tenantId: TenantId): Promise<string | null>;
  /** The ledger write, once per request id. */
  recordUsage(input: { requestId: string; line: ModelUsageLine }): Promise<{ recorded: boolean }>;
  /** D-88: the serving ceiling's check after a new line. Never throws. */
  afterUsage(tenantId: TenantId): Promise<void>;
  /** The pair's figures as the directory holds them. Throws when they could not be read. */
  figure(tenantId: TenantId, app: string): Promise<ModelBudgetFigure>;
  now(): Date;
}

const notOnRecord = (app: string): ModelGateScope => ({ ok: false, detail: `not an active scope of '${app}' in an active tenant` });

/** Whether `rec` is the claimed scope, on record as `app`'s in the claimed tenant. */
const isClaimed = (rec: Scope | undefined, tenantId: TenantId, scopeId: ScopeId, app: string): rec is Scope =>
  rec !== undefined && rec.id === scopeId && rec.tenantId === tenantId && rec.vertical === app;

/** The directory's word on the scope a call claims. Throws when the directory could not be read. */
export async function gateScope(deps: ModelGateCallsDeps, rawClaim: unknown): Promise<ModelGateScope> {
  const claim = modelGateClaim.safeParse(rawClaim);
  if (!claim.success) return { ok: false, detail: 'a claim names a tenant, a scope and an app, and nothing else' };
  const { tenantId, scopeId, app } = claim.data;
  const rec = await deps.record(tenantId, scopeId);
  if (!isClaimed(rec, tenantId, scopeId, app) || rec.status !== 'active') return notOnRecord(app);
  // Suspending or deleting a tenant leaves its scopes' rows as they were: the tenant's own row says it.
  if ((await deps.tenant(tenantId))?.status !== 'active') return notOnRecord(app);
  // The hold is written onto every tenant the payer pays for, so the tenant's own row answers it.
  const until = await deps.holdUntil(tenantId);
  const heldUntil = until !== null && until > deps.now().toISOString() ? until : null;
  return { ok: true, jurisdiction: rec.jurisdiction, heldUntil } as ModelGateScope;
}

/**
 * Record one gate call's line. Refused, and never stored, unless it parses as a usage line and is
 * attributed to a scope on record as the line's app in the line's tenant. A scope archived since the
 * call was admitted is still recorded: the call happened. Throws when the ledger could not be
 * written, so the gate retries under the same request id.
 */
export async function gateRecord(deps: ModelGateCallsDeps, rawLine: unknown, requestId: unknown): Promise<ModelGateRecordAnswer> {
  const parsed = modelUsageLine.safeParse(rawLine);
  if (!parsed.success) return { ok: false, detail: `not a usage line: ${parsed.error.issues.map((i) => i.message).join('; ')}` };
  if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > REQUEST_ID_MAX) {
    return { ok: false, detail: `a line is recorded under the call's request id, 1 to ${REQUEST_ID_MAX} characters` };
  }
  const line = parsed.data;
  const { tenant, scope, vertical } = line.attribution;
  const rec = await deps.record(tenant, scope);
  if (!isClaimed(rec, tenant, scope, vertical)) return { ok: false, detail: `the line's scope is not a scope of '${vertical}' in that tenant` };
  const { recorded } = await deps.recordUsage({ requestId, line });
  if (recorded) await deps.afterUsage(tenant);
  return { ok: true, recorded };
}

/**
 * The `(tenant, app)`'s daily figures: the standing figure, null while the default holds, and a raise
 * until its end. Throws for an ask that names no tenant or app, and when the figures could not be
 * read: the exit then keeps what it last read.
 */
export async function gateBudgetFigure(deps: ModelGateCallsDeps, rawTenantId: unknown, rawApp: unknown): Promise<ModelBudgetFigure> {
  const tenantId = tenantIdSchema.parse(rawTenantId);
  const app = verticalSlug.parse(rawApp);
  const held = await deps.figure(tenantId, app);
  const raise = held.raise && held.raise.until > deps.now().toISOString() ? held.raise : null;
  return { standingBytes: held.standingBytes, raise };
}

/**
 * `ModelGateCallsDeps.figure` over the directory: the pair's standing figure and its raise, as
 * `HostAdmin.modelBudget` holds them (a raise past its end already cleared there).
 */
export function directoryFigure(admin: Pick<HostAdmin, 'modelBudget'>, actor: PlatformActorId): ModelGateCallsDeps['figure'] {
  return async (tenantId, app) => {
    const { standing, raise } = await admin.modelBudget(actor, tenantId, app);
    return { standingBytes: standing, raise };
  };
}
