import { substratError, type PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from './scope-host.js';
import { ulid } from './ulid.js';

/** The runtime's timer, called bare (workerd throws `Illegal invocation` on `obj.setTimeout(…)`). */
declare const setTimeout: (fn: () => void, ms: number) => unknown;

/**
 * D-101: the hold that keeps a scope of an app from coming or going while the store-script retention
 * judges and deletes that app's store scripts. It is a key in the store-driver hold table,
 * `app:<slug>`, which no driver id can be (a driver id is `[a-z0-9]+`).
 *
 * Every write that creates or ends a scope of an app (a provision, an import, a fork, a restore, a
 * preview's delete, a reap) takes it SHARED for as long as it writes, and clears the app's quiet
 * records under it, so the retention's 30-day window always counts from after the last scope came or
 * went, whatever its pass cadence. The retention takes it EXCLUSIVE beside the driver's hold, so none
 * of those writes lands between its judgement and its delete. It is per app rather than per driver,
 * so a store rollout, which holds the driver for minutes, never stops an install.
 */
export const storeAppHoldKey = (vertical: string): string => `app:${vertical}`;
/** How long a scope write's shared hold lives if the write dies before it releases it. */
export const STORE_APP_HOLD_TTL_MS = 5 * 60_000;
/** A scope write that meets the retention's exclusive hold tries again this often, this long apart. */
export const STORE_APP_HOLD_TRIES = 5;
export const STORE_APP_HOLD_WAIT_MS = 1_000;

/**
 * Run `write` under the shared app hold of every app in `verticals` (null and repeats skipped), with
 * each app's quiet records cleared first. Refused (`conflict`) when the retention holds an app
 * through every try: it judges one app's script for seconds, so a retry soon after succeeds.
 */
export async function withStoreAppHold<T>(
  admin: Pick<HostAdmin, 'holdStoreDriver' | 'releaseStoreDriverHold' | 'clearStoreScriptQuiet'>,
  actor: PlatformActorId,
  verticals: readonly (string | null | undefined)[],
  write: () => Promise<T>,
  opts: { tries?: number; waitMs?: number } = {},
): Promise<T> {
  const apps = [...new Set(verticals.filter((v): v is string => typeof v === 'string' && v.length > 0))].sort();
  if (!apps.length) return write();
  const holder = ulid();
  const held: string[] = [];
  try {
    for (const app of apps) {
      const driver = storeAppHoldKey(app);
      let ok = false;
      const tries = opts.tries ?? STORE_APP_HOLD_TRIES;
      for (let i = 0; i < tries && !ok; i++) {
        if (i > 0) await new Promise<void>((r) => setTimeout(() => r(), opts.waitMs ?? STORE_APP_HOLD_WAIT_MS));
        ok = await admin.holdStoreDriver(actor, { driver, holder, mode: 'shared', ttlMs: STORE_APP_HOLD_TTL_MS });
      }
      if (!ok) throw substratError('conflict', `the store scripts of app '${app}' are being judged by the store-script retention; try again in a minute`);
      held.push(driver);
      await admin.clearStoreScriptQuiet(actor, { vertical: app });
    }
    return await write();
  } finally {
    for (const driver of held) await admin.releaseStoreDriverHold(actor, { driver, holder }).catch(() => undefined);
  }
}
