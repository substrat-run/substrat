import type { PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { ScopeNotHeld, type EventDrainReport, type HostAdmin, type UndrainedEvents } from '@substrat-run/kernel';
import { isScopeNotHeld, isScopeUnknown, notHeldIsBenign } from '@substrat-run/control-plane-api';
import type { UnrecordedBackOff } from './platform-request-unrecorded.js';

/**
 * The Tier-2 drain's read of one ACTIVE scope, when its deployment may answer that it does not hold
 * it (#2544). The drain reads a scope listed `active`, so what a refusal means is judged against the
 * directory NOW, with the rule the storage gauge uses (`notHeldIsBenign`):
 *
 * - reaped or archived since the listing, or no record: nothing to ship, no fault (empty answer);
 * - the scope routes somewhere else than the script this read reached (a carry's bind landed, and
 *   the copy it left behind was wiped under the read): the next tick reads the new home (empty answer);
 * - otherwise it is a standing condition, `ScopeNotHeld`, which the sweep counts and files once.
 *
 * Any other failure, and a directory read that fails, propagate: they stay errors.
 */
export async function undrainedOrNotHeld(input: {
  scopeId: ScopeId;
  read: () => Promise<UndrainedEvents>;
  /** The directory's record of the scope, read now. */
  record: () => Promise<Scope | undefined>;
  /** Where the scope routed when the read was addressed. */
  routeAtRead: string;
  routeOf: (scope: Scope) => string;
}): Promise<UndrainedEvents> {
  try {
    return await input.read();
  } catch (err) {
    if (!isScopeNotHeld(err, input.scopeId)) throw err;
    const now = await input.record();
    if (await notHeldIsBenign(async () => now)) return [];
    if (now && input.routeOf(now) !== input.routeAtRead) return [];
    throw new ScopeNotHeld(err instanceof Error ? err.message : String(err));
  }
}

/**
 * The platform-intent drain's read of one ACTIVE scope, when its deployment may refuse the pair as
 * unknown (#4140, #4319). Only an expiring snapshot fork becomes the standing `ScopeNotHeld`: forks
 * taken before #3697 were never written into the deployment the directory names, and the expiry reap
 * removes them. Any other active scope refused this way is, given `unrecorded`, the pass's to file and
 * ask rarely (#4319, `platform-request-unrecorded.ts`): standing as well, and held back from later
 * passes without a call. Without it, it stays an error, which the pass names. Nothing is written into
 * the scope either way, so its deployment's refusal stands as it is.
 */
export async function drainedOrNotHeld<R>(input: {
  tenantId: TenantId;
  scopeId: ScopeId;
  drain: () => Promise<R>;
  /** The directory's record of the scope, read now. */
  record: () => Promise<Scope | undefined>;
  /** #4319: the pass's memory of the scopes refused this way, which it asks once a day. */
  unrecorded?: UnrecordedBackOff;
}): Promise<R> {
  if (await input.unrecorded?.backsOff(input.scopeId, input.record)) {
    throw new ScopeNotHeld(`held back: refused as unknown for its tenant and filed; asked once a day, or when its directory record moves (#4319)`);
  }
  let drained: R;
  try {
    drained = await input.drain();
  } catch (err) {
    if (!isScopeUnknown(err, input.tenantId, input.scopeId)) throw err;
    const now = await input.record();
    const said = err instanceof Error ? err.message : String(err);
    if (now?.status === 'active' && now.kind === 'archive' && now.forkedFrom && now.expiresAt) throw new ScopeNotHeld(said);
    if (now?.status !== 'active' || !input.unrecorded) throw err;
    input.unrecorded.refuse(input.tenantId, input.scopeId, now);
    throw new ScopeNotHeld(said);
  }
  input.unrecorded?.drained(input.scopeId);
  return drained;
}

/** How far back an existing row for the scope counts as "already filed". */
export const NOT_HELD_REFILE_MS = 7 * 24 * 60 * 60_000;

/** The UTC hour in which an expiring fork is looked up; the passes of every other hour skip it. */
export const NOT_HELD_FORK_HOUR = 0;

/**
 * File the scopes the drain found its deployment does not hold (#2544) as ONE staff ops-failure each,
 * not one per tick and not one per isolate. The digest mails every ledger row since its watermark, so
 * a row per sighting would put a standing condition in the digest again and again. The ledger is the
 * memory: a scope is filed only when it has no `sweep.event-drain` row in the last `NOT_HELD_REFILE_MS`
 * (so a condition that lasts is said again weekly, not every fifteen minutes). `recorded` is only a
 * cache of what the ledger was found to hold, to spare the read on later ticks of the same isolate;
 * a scope joins it after the ledger answered, never before, so a write that failed is tried again.
 *
 * A FORK that carries an expiry (`expiringFork`, as the pass listed it) is filed once in its life, not
 * weekly: its condition ends at the expiry, when the snapshot reap removes it (and files its own failure
 * if it cannot). The weekly restatement said nothing new, and a batch of snapshots promoted together
 * re-filed together every seventh day, which a release watch read as a fault of whatever had just
 * deployed. Its ledger read has no window, which retention (longer than any snapshot's expiry) bounds.
 * It is also looked up in ONE hour of the day only: the scheduled pass seldom meets the isolate that
 * remembers the last one, so about 70 old forks (#4136) were asked for on every pass, each answer the
 * same. A new one is therefore filed within a day; the pass's log line names it at once.
 *
 * The row has NO tenant: a tenant-attributed row is readable by that tenant (#2540), and what it says
 * is the platform's to act on. It never throws; the sweep is not sunk by its reporter.
 */
export async function fileNotHeld(input: {
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  recorded: Set<string>;
  notHeld: EventDrainReport['notHeld'];
  now?: () => Date;
  /** Which drain found them; the event drain unless said (#4140). */
  drain?: { operation: string; message: string };
}): Promise<void> {
  const drain = input.drain ?? {
    operation: 'sweep.event-drain',
    message: 'the deployment serving this active scope does not hold it, so its events cannot be drained',
  };
  const now = (input.now ?? (() => new Date()))();
  const current = new Set((input.notHeld ?? []).map((s) => s.scopeId as string));
  for (const id of input.recorded) if (!current.has(id)) input.recorded.delete(id);
  const since = new Date(now.getTime() - NOT_HELD_REFILE_MS).toISOString();
  for (const gone of input.notHeld ?? []) {
    if (input.recorded.has(gone.scopeId)) continue;
    if (gone.expiringFork && now.getUTCHours() !== NOT_HELD_FORK_HOUR) continue;
    try {
      const filed = await input.admin.listOpsFailures(input.actor, {
        scopeId: gone.scopeId,
        operation: drain.operation,
        limit: 1,
        ...(gone.expiringFork ? {} : { since }),
      });
      if (filed.length === 0) {
        await input.admin.recordOpsFailure({
          actor: input.actor,
          operation: drain.operation,
          stage: 'not-held',
          tenantId: null,
          scopeId: gone.scopeId,
          code: 'conflict',
          message: drain.message,
        });
      }
      input.recorded.add(gone.scopeId);
    } catch {
      // deliberately swallowed: the scope is not remembered, so the next pass files it
    }
  }
}
