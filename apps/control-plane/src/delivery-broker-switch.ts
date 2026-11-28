/**
 * K-74, A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7): the two per-tenant switches for the
 * delivery broker, read the way `DIRECTORY_MIRROR` is: `off` (or unset), `all`, or a comma list.
 *
 * - `DELIVERY_BROKER_SHADOW`: the tenants whose scopes hand off to their app's broker, which
 *   delivers to its recorder alone. The drain stays the real path. **Off by default.**
 * - `DELIVERY_BROKER_LIVE`: the tenants for whom the broker is the real path for intents. Live
 *   implies shadow (the recorder keeps recording, so the comparison keeps running). Taking a tenant
 *   out of this list is the lever: the drain is the path again at once, and the broker hands back
 *   what it still owed (`declined`).
 *
 * The mode reaches each scope on the answer to its wake (`wake.broker` on `/internal/drain-scope`),
 * only for an active, primary install of a vertical: a preview or a fork is always `off` (#2005),
 * so it never hands off at all. What a live tenant changes here:
 *
 * - a kick that is not the broker's (the router's, a scope's own wake, the scope sweeper's) leaves
 *   that tenant's intents younger than `BROKER_LIVE_HOLD_MS` to the broker (`holdFrom`, the drain
 *   engine's own check mode), and still runs the older ones;
 * - the pass does the same with K-69's hour (`SCOPE_WAKE_CHECK_GRACE_MS`);
 * - a kick that is the broker's (`broker: true`) drains the scope as any kick did before. For a
 *   tenant that is not live, it is declined and drains nothing, so a broker never causes an effect
 *   the platform has not switched on.
 *
 * Every driver runs the same engine over the scope's own rows, through the same per-scope drain
 * object, and an intent leaves `pending` once: whichever asks first runs it, and the rest find it
 * settled. That is why a cut-over or a cut-back with intents in flight loses none and runs none
 * twice; the hold only decides who asks first.
 */
import { tenantId as tenantIdSchema } from '@substrat-run/contracts';

export type DeliveryBrokerMode = 'off' | 'shadow' | 'live';

/** A switch's tenants: every tenant, or a set. */
export type TenantSwitch = { all: true } | { all: false; tenants: ReadonlySet<string> };

const OFF: TenantSwitch = { all: false, tenants: new Set() };

/**
 * `off` | `all` | `<tenant id>,<tenant id>,…` → the switch. Anything else refuses the whole value
 * (logged by the caller) and the switch stays off: a typo must never switch a tenant on.
 */
export function parseTenantSwitch(name: string, value: unknown): TenantSwitch {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '' || text === 'off') return OFF;
  if (text === 'all') return { all: true };
  const ids = [...new Set(text.split(',').map((s) => s.trim()).filter((s) => s !== ''))];
  const bad = ids.filter((id) => !tenantIdSchema.safeParse(id).success);
  if (bad.length > 0) throw new Error(`${name}: not a tenant id: ${bad.join(', ')} (or all, or off)`);
  return { all: false, tenants: new Set(ids) };
}

const holds = (s: TenantSwitch, tenant: string) => s.all || s.tenants.has(tenant);

/** The two switches, read once per request from the env. A refused value is logged and read as off. */
export function deliveryBrokerSwitchesOf(env: { DELIVERY_BROKER_SHADOW?: string; DELIVERY_BROKER_LIVE?: string }): {
  modeFor(tenantId: string): DeliveryBrokerMode;
} {
  const read = (name: 'DELIVERY_BROKER_SHADOW' | 'DELIVERY_BROKER_LIVE') => {
    try {
      return parseTenantSwitch(name, env[name]);
    } catch (err) {
      console.error(`delivery broker: ${(err as Error).message}; the switch stays off`);
      return OFF;
    }
  };
  const shadow = read('DELIVERY_BROKER_SHADOW');
  const live = read('DELIVERY_BROKER_LIVE');
  return {
    modeFor: (tenantId) => (holds(live, tenantId) ? 'live' : holds(shadow, tenantId) ? 'shadow' : 'off'),
  };
}

/**
 * How young a live tenant's intent is left to its broker by a kick that is not the broker's. The
 * broker asks within a second of the handoff and retries on its policy for about 25 minutes, so ten
 * minutes is several of its attempts; past it, any kick runs the intent, as before A5. It is also
 * the longest a cut-over can delay an intent handed off in shadow and still pending.
 */
export const BROKER_LIVE_HOLD_MS = 10 * 60_000;

/** The name a broker's kick adds to what the drain object is asked for (`KickWants`). */
export const BROKER_KICK = 'broker';

/**
 * The hold a drain of a live tenant's scope runs with, or undefined when it holds nothing: the
 * broker's own kick, or a tenant that is not live.
 */
export function brokerHoldFrom(mode: DeliveryBrokerMode, byBroker: boolean, now: number, holdMs = BROKER_LIVE_HOLD_MS): string | undefined {
  return mode === 'live' && !byBroker ? new Date(now - holdMs).toISOString() : undefined;
}
