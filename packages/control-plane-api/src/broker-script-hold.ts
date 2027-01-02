import type { PlatformActorId } from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import type { DeleteVerticalScriptFn } from './deploy.js';

/**
 * Track B, step B (broker RFC §6.2, #3466): what keeps a script as it is while its delivery broker moves
 * between its two forms, or is shut to be put back. A version from before the move knows neither the half
 * copy of a move nor the note of a shut broker, and would answer from rows an erasure never reached.
 *
 * It is a row in the store-driver hold table under a key no driver id can be, per script. A move and a shut
 * broker take it EXCLUSIVE; every upload onto the script and every deletion of it take it SHARED, so they run
 * beside each other and never beside a move.
 */
export const brokerScriptHoldKey = (ref: string): string => `broker-move:${ref}`;

/** Who may change whether a shut broker's hold stands, one call at a time: never held with nothing being decided. */
export const brokerShutLockKey = (ref: string): string => `broker-shut:${ref}`;
export const BROKER_SHUT_LOCK_MS = 60_000;

/** An upload's or a deletion's: what a move waits at most for one that died. */
export const BROKER_SCRIPT_HOLD_MS = 15 * 60_000;
/** How often it is taken anew while the write is still running: a write has no end of its own. */
export const BROKER_SCRIPT_RENEW_MS = 5 * 60_000;
/** A move's. Longer than its last moment by more than two clocks may differ. */
export const BROKER_MOVE_HOLD_MS = 5 * 60_000;
/** From when the hold was taken to the last moment the broker may still be moving. */
export const BROKER_MOVE_LAST_MOMENT_MS = 90_000;
/** A shut broker's, from each read of its state. */
export const BROKER_SHUT_HOLD_MS = 30 * 86_400_000;

/** Whose a shut broker's hold is: known without a row, and never a move's, which is a new id each time. */
export const brokerShutHolder = (broker: string): string => `shut:${broker}`;
export const brokerMoveHolder = (call: string): string => `move:${call}`;

type HoldAdmin = Pick<HostAdmin, 'holdStoreDriver' | 'releaseStoreDriverHold'>;

/** A script's broker is being moved or is shut: nothing was sent to the script. */
export class BrokerScriptHeld extends ControlPlaneError {
  constructor(what: string, ref: string) {
    super(
      409,
      `${what} refused: the delivery broker on '${ref}' is being moved, or is shut until the platform's staff open it. ` +
        'Nothing was sent to it. Try again in a few minutes; if it is still refused then, ask the platform',
    );
  }
}

/** The shared holds of one request: taken as it learns which scripts it will write, dropped as it ends. */
export interface BrokerScriptHolds {
  /** Refused (409) while a move or a shut broker has one of `refs`. */
  take(refs: readonly string[], what: string): Promise<void>;
  /** Leave them to lapse: a write was sent and nobody knows whether it landed, or when. */
  keep(): void;
  release(): Promise<void>;
}

export function brokerScriptHolds(admin: HoldAdmin, actor: PlatformActorId): BrokerScriptHolds {
  const holder = ulid();
  const held = new Set<string>();
  let renewing: ReturnType<typeof setInterval> | undefined;
  const renew = () => {
    for (const driver of held) {
      void admin
        .holdStoreDriver(actor, { driver, holder, mode: 'shared', ttlMs: BROKER_SCRIPT_HOLD_MS, renew: true })
        .then((ok) => ok || console.error(`substrat: the hold on '${driver}' lapsed under a write that is still running`))
        .catch((e: unknown) => console.error(`substrat: the hold on '${driver}' could not be renewed`, e));
    }
  };
  const done = () => {
    clearInterval(renewing);
    renewing = undefined;
    held.clear();
  };
  return {
    async take(refs, what) {
      for (const ref of refs) {
        const driver = brokerScriptHoldKey(ref);
        if (held.has(driver)) continue;
        if (!(await admin.holdStoreDriver(actor, { driver, holder, mode: 'shared', ttlMs: BROKER_SCRIPT_HOLD_MS }))) throw new BrokerScriptHeld(what, ref);
        held.add(driver);
        renewing ??= setInterval(renew, BROKER_SCRIPT_RENEW_MS);
      }
    },
    keep: done,
    async release() {
      const drivers = [...held];
      done();
      for (const driver of drivers) await admin.releaseStoreDriverHold(actor, { driver, holder }).catch(() => undefined);
    },
  };
}

/** Run `run` with holds of its own, dropped however it ends. */
export async function withBrokerScriptHolds<T>(admin: HoldAdmin, actor: PlatformActorId, run: (holds: BrokerScriptHolds) => Promise<T>): Promise<T> {
  const holds = brokerScriptHolds(admin, actor);
  try {
    return await run(holds);
  } finally {
    await holds.release();
  }
}

/** The one deleter every route and pass is given: a script is never deleted under a move or a shut broker. */
export function brokerSafeDeleter(admin: HoldAdmin, actor: PlatformActorId, deleteScript: DeleteVerticalScriptFn): DeleteVerticalScriptFn {
  return (ref) =>
    withBrokerScriptHolds(admin, actor, async (holds) => {
      await holds.take([ref], `the deletion of '${ref}'`);
      try {
        return await deleteScript(ref);
      } catch (err) {
        holds.keep();
        throw err;
      }
    });
}
