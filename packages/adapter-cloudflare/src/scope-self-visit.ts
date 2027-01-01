/**
 * K-69 (#3540): a scope that no sweeper visits. Where a script binds no `SWEEPER`, or its sweeper is retired
 * (`SUBSTRAT_SWEEP_NET=retired`), and its bundle registers the app's own host (`SCOPE_DUE_HOST_KEY`), each scope's alarm has all of its recurring work, and the
 * scope does for itself the one thing only a pass did: hand that alarm the executor retries, the first
 * attempts and the freshness checks, with what the host registers today. It runs on the scope's own alarm,
 * asked for when the platform notes the scope here and when what held its work is lifted, so nothing keeps
 * a list of scopes and nothing walks one.
 *
 * In a file of its own: `scope-sweeper-do.ts` is bundled into the sweeper the platform supplies, which
 * never makes this visit.
 */
import { PLATFORM_SELF_VISIT_MARK, SCOPE_DUE_HOST_KEY, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { SWEEP_NET_BINDING, SWEEPER_RETIRED_KEY, type ScopeSweepHost } from './scope-sweeper-do.js';

/**
 * When the scope asked to visit itself, epoch milliseconds (KV); absent when nothing asked. The control plane
 * finds this same literal in a bundle to tell that its scopes need no sweeper.
 */
export const SELF_VISIT_KEY = PLATFORM_SELF_VISIT_MARK;

/**
 * The longest a scope no sweeper visits waits before it asks again for work that was held or refused. A
 * pass looked every interval; with none, the wait is the whole delay after whatever held it ends unseen.
 */
export const SELF_VISIT_WAIT_MS = 60 * 60_000;

/** The app's own host builder, as its `mountPlatformSurface` registered it in this isolate, or null. */
export function registeredDueHost(): ((env: unknown) => ScopeSweepHost) | null {
  const hostFor = (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SCOPE_DUE_HOST_KEY)];
  return typeof hostFor === 'function' ? (hostFor as (env: unknown) => ScopeSweepHost) : null;
}

/** K-69: the switch's third value (`SWEEP_NET_MODES`): no sweeper, each scope visits itself. */
export const SWEEPER_RETIRED = 'retired';

/** Whether this script's sweeper is retired: the switch says so, and there is a host for its scopes to work with. */
export const sweeperRetired = (env: unknown): boolean =>
  (env as Record<string, unknown> | null | undefined)?.[SWEEP_NET_BINDING] === SWEEPER_RETIRED && registeredDueHost() !== null;

/** Say in this isolate that its scope class can visit itself: the script's sweeper asks this rule before it stands down. */
export function declareSelfVisits(): void {
  (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SWEEPER_RETIRED_KEY)] = sweeperRetired;
}

/** Whether this script's scopes visit themselves: no sweeper is bound or it is retired, and there is a host to do it with. */
export const selfDueOf = (env: { readonly SWEEPER?: unknown }): boolean =>
  env.SWEEPER === undefined ? registeredDueHost() !== null : sweeperRetired(env);

/** What a self-visit came to: `held` where the scope's lifecycle holds its work, so the visit is still owed. */
export type ScopeSelfVisitAnswer = { readonly held: true } | { readonly visited: true };

/**
 * The calls a pass makes on a scope whose alarm has its work. Each asks the scope, which takes the work onto
 * its alarm and answers that there is nothing for the visit to do. A delivery the scope would not take is
 * made here instead, as a pass makes it, so a refused handover delays nothing.
 */
export async function runScopeSelfVisit(
  host: ScopeSweepHost,
  tenantId: TenantId,
  scopeId: ScopeId,
  kickPlatformDrain: () => void,
): Promise<ScopeSelfVisitAnswer> {
  if (host.lifecycleHeld && (await host.lifecycleHeld(scopeId))) return { held: true };
  const drained = await host.drainDue(tenantId, scopeId, { alarmRunsRetries: true });
  if ((drained.routedToPlatform ?? 0) > 0 || (drained.awaitingRoom ?? 0) > 0) kickPlatformDrain();
  const fresh = host.registeredFreshness?.().find((r) => r.freshness.length > 0);
  if (fresh && host.checkFreshness) await host.checkFreshness(fresh.moduleId, tenantId, scopeId, { alarmRunsFreshness: true });
  return { visited: true };
}
