/**
 * D-88's hard cap at the free allowance (2026-12-21): whether a tenant's background work is paused,
 * as the work that skips it asks (`HostAdmin.setBackgroundPause`), or held at the serving ceiling
 * (`setServingHold`, #4280), which waits the same way. Each reader reads the tenant's OWN
 * row, never a walk over tenants (K-69), once per reader for each tenant: a reader is made for one
 * pass, so a pass reads each tenant at most once.
 *
 * Paused work is skipped and left due, never discarded: it runs on the first pass after the pause
 * lapses or is lifted. A read that fails answers not paused (the pause fails open), and a host
 * without `backgroundPauseOf` pauses nobody.
 */
import type { PlatformActorId, TenantId } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';

declare const console: { log(message: string): void; warn(message: string): void };

/** The tenant's pause, when it lapses if the tenant is paused now, or null. Never throws. */
export type BackgroundPauseReader = (tenantId: TenantId) => Promise<string | null>;

/**
 * A reader for one pass of `work` (named in its log lines). The first time it finds a tenant paused
 * it logs `background-pause.skipped` once, with the tenant, the lapse and the work.
 */
export function backgroundPauseReader(
  admin: Pick<HostAdmin, 'backgroundPauseOf' | 'backgroundHoldOf'>,
  actor: PlatformActorId,
  work: string,
  now: () => Date = () => new Date(),
): BackgroundPauseReader {
  // #4280: a team held at the serving ceiling waits as a paused one does. The host's one read answers
  // the later of the pause and the hold on the tenant's row; a host without it answers the pause alone.
  const read = (admin.backgroundHoldOf ?? admin.backgroundPauseOf)?.bind(admin);
  if (!read) return async () => null;
  const seen = new Map<TenantId, Promise<string | null>>();
  return (tenantId) => {
    let answer = seen.get(tenantId);
    if (!answer) {
      answer = read(actor, tenantId).then(
        (until) => {
          if (until === null || until <= now().toISOString()) return null;
          console.log(JSON.stringify({ event: 'background-pause.skipped', tenantId, pausedUntil: until, work }));
          return until;
        },
        (err: unknown) => {
          console.warn(JSON.stringify({ event: 'background-pause.read-failed', tenantId, work, error: err instanceof Error ? err.message : String(err) }));
          return null;
        },
      );
      seen.set(tenantId, answer);
    }
    return answer;
  };
}
