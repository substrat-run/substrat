/**
 * D-86, owner decision 2026-12-09 (option b): a container pass's public reads, counted against the
 * same daily budget per `(tenant, app)` as a worker's (`PublicReadBudget`).
 *
 * The pass box runs in the app's own script and sends its container's reads itself: a Durable
 * Object's fetch never passes this worker as the dispatch's outbound worker. So the uploader binds
 * the box a service binding to this worker's `PassPublicReads` entrypoint, with the app in the
 * binding's `props`, which only an upload sets (contracts' `pass-public-reads.ts`). The box asks
 * `admit` before each hop it sends and `settle`s the hop when it is done, as the worker's own chain
 * does (`admitBudget` in `worker.ts`).
 *
 * The app comes from `props` alone, so no argument can charge another app's budget. The tenant and
 * scope are the box's claim, from the run it was launched for: one upload serves every tenant that
 * installed the app. Until RFC §6.4 holds, the app's own code shares the box's isolate and could
 * name another tenant of the same app; contracts records the limit beside the binding.
 *
 * Not behind `PUBLIC_READ`: that switch is the worker's public reads, on in TEST only,
 * while a container's public reads are live wherever a job declares one. This counts them; it does
 * not decide whether they exist. Nothing is metered here: the box writes the `egress` line each
 * verdict is counted from, and a second datapoint would count the read twice.
 *
 * Plain functions over the env, so the node suites reach them without the workers runtime; the
 * entrypoint (`pass-public-reads-entry.ts`) is a shell around them.
 */
import {
  passPublicReadAdmit,
  passPublicReadClaim,
  passPublicReadSettle,
  passPublicReadsProps,
  PUBLIC_READ_MAX_BYTES_CEILING,
  type PassPublicReadAdmission,
} from '@substrat-run/contracts';
import { admitOnBudget, budgetLimitsOf, settleOnBudget, spentDetail } from './public-read-budget.js';

/** The part of the worker's env the entrypoint reads. */
export interface PassPublicReadsEnv {
  PUBLIC_READ_BUDGET?: DurableObjectNamespace;
  PUBLIC_READ_DAILY_REQUESTS?: string;
  PUBLIC_READ_DAILY_BYTES?: string;
}

const refused = (status: 400 | 503, detail: string): PassPublicReadAdmission => ({ ok: false, status, detail });

/**
 * The line written when a binding names no app: its props are absent, which an upload never leaves them,
 * so the script's bindings were written without them since. Every read is refused until it is pushed again.
 */
export const PASS_READ_NO_APP = 'pass-public-reads refused a read: its binding names no app (no props); push the script again';

/** The app the binding names, or null when the binding carries no props an upload wrote. */
function appOf(rawProps: unknown): string | null {
  const props = passPublicReadsProps.safeParse(rawProps);
  return props.success ? props.data.app : null;
}

/** Admit one hop of a container's public read against its `(tenant, app)`'s budget for today. */
export async function admitPassRead(
  env: PassPublicReadsEnv,
  rawProps: unknown,
  rawClaim: unknown,
  rawRequest: unknown,
  now: Date = new Date(),
): Promise<PassPublicReadAdmission> {
  const app = appOf(rawProps);
  // Fails closed: a binding with no app an upload wrote counts against nobody, so nothing is sent.
  if (app === null) {
    // One line, so a binding that lost its props is seen: the run's tenant and scope, never anything else.
    const ids = passPublicReadClaim.safeParse(rawClaim);
    console.warn(JSON.stringify({ message: PASS_READ_NO_APP, tenantId: ids.success ? ids.data.tenantId : null, scopeId: ids.success ? ids.data.scopeId : null }));
    return refused(503, 'this binding names no app, so the public read cannot be counted and none is sent (D-86)');
  }
  const claim = passPublicReadClaim.safeParse(rawClaim);
  if (!claim.success) return refused(400, 'a public read is counted against the tenant and scope of the run it is for, named as { tenantId, scopeId } and nothing else (D-86)');
  const request = passPublicReadAdmit.safeParse(rawRequest);
  if (!request.success) return refused(400, 'a public read names the most bytes it may carry, as { maxBytes } (D-86)');
  const ns = env.PUBLIC_READ_BUDGET;
  if (!ns) return refused(503, 'public reads are not available in this environment: the egress worker has no PUBLIC_READ_BUDGET binding to count them against (D-86)');
  const maxBytes = Math.min(request.data.maxBytes, PUBLIC_READ_MAX_BYTES_CEILING);
  const admission = await admitOnBudget(ns, claim.data.tenantId, app, maxBytes, budgetLimitsOf(env), now);
  if (admission.kind === 'unreachable') {
    return refused(503, 'the budget public reads are counted against could not be reached or gave no verdict, so none is sent; try again (D-86)');
  }
  if (admission.kind === 'spent') {
    return {
      ok: false,
      status: 429,
      detail: spentDetail(app, admission, "A container pass's public reads share the budget with the app's worker"),
      retryAfter: admission.retryAfter,
    };
  }
  return { ok: true, day: admission.day, reserved: admission.reserved, hold: admission.hold };
}

/**
 * Settle a hop `admitPassRead` admitted, by the hold it was handed: it carried `bytes` of what it
 * reserved. The budget looks the reservation up by the hold and forgets it, so a call naming a hold it
 * never handed out, or one already settled, gives nothing back: the app's own code shares the script
 * with the box, and can call this. A call that cannot be read settles nothing, which leaves the hop
 * counted at its maximum.
 */
export async function settlePassRead(env: PassPublicReadsEnv, rawProps: unknown, rawClaim: unknown, rawSettle: unknown): Promise<boolean> {
  const app = appOf(rawProps);
  const claim = passPublicReadClaim.safeParse(rawClaim);
  const settle = passPublicReadSettle.safeParse(rawSettle);
  const ns = env.PUBLIC_READ_BUDGET;
  if (app === null || !claim.success || !settle.success || !ns) return false;
  await settleOnBudget(ns, claim.data.tenantId, app, settle.data.day, settle.data.hold, settle.data.bytes);
  return true;
}
