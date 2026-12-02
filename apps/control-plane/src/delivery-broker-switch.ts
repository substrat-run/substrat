/**
 * K-74, A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7): the two rollout switches for the
 * delivery broker, read the way `DIRECTORY_MIRROR` is: `off` (or unset), `all`, or a comma list.
 *
 * - `DELIVERY_BROKER_SHADOW`: the tenants whose scopes hand off to their app's broker, which
 *   delivers to its recorder alone. The drain stays the real path. **Off by default.**
 * - `DELIVERY_BROKER_LIVE`: the tenants or exact tenant/app pairs for which the broker handles intents. Live
 *   implies shadow (the recorder keeps recording, so the comparison keeps running). Removing an entry
 *   restores the previous mode for the scopes it covered: the drain is the path again at once, and the broker hands back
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
import { tenantId as tenantIdSchema, verticalSlug } from '@substrat-run/contracts';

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

/** Legacy tenant entries and exact `<tenant id>:<registry app slug>` entries can share a list. */
function parseLiveSwitch(value: unknown): { tenants: TenantSwitch; apps: ReadonlySet<string> } {
  if (typeof value !== 'string' || !value.includes(':')) {
    return { tenants: parseTenantSwitch('DELIVERY_BROKER_LIVE', value), apps: new Set() };
  }
  const entries = value.split(',').map((entry) => entry.trim());
  const tenantEntries: string[] = [];
  const apps = new Set<string>();
  for (const entry of entries) {
    if (!entry.includes(':')) {
      if (entry) tenantEntries.push(entry);
      continue;
    }
    const [tenant, app, extra] = entry.split(':');
    if (extra !== undefined || !tenantIdSchema.safeParse(tenant).success || !verticalSlug.safeParse(app).success) {
      throw new Error('DELIVERY_BROKER_LIVE: expected <tenant id>:<registry app slug>');
    }
    apps.add(entry);
  }
  if (apps.size && tenantEntries.some((entry) => entry === 'all' || entry === 'off')) {
    throw new Error('DELIVERY_BROKER_LIVE: all and off must stand alone');
  }
  return { tenants: parseTenantSwitch('DELIVERY_BROKER_LIVE', tenantEntries.join(',')), apps };
}

/** A refused value is logged and the whole switch is read as off. */
export function deliveryBrokerSwitchesOf(env: { DELIVERY_BROKER_SHADOW?: string; DELIVERY_BROKER_LIVE?: string }): {
  modeFor(tenantId: string, app?: string | null): DeliveryBrokerMode;
} {
  const read = <T>(parse: () => T, fallback: T): T => {
    try {
      return parse();
    } catch (err) {
      console.error(`delivery broker: ${(err as Error).message}; the switch stays off`);
      return fallback;
    }
  };
  const shadow = read(() => parseTenantSwitch('DELIVERY_BROKER_SHADOW', env.DELIVERY_BROKER_SHADOW), OFF);
  const live = read(() => parseLiveSwitch(env.DELIVERY_BROKER_LIVE), { tenants: OFF, apps: new Set<string>() });
  return {
    modeFor(tenantId, app) {
      if (holds(live.tenants, tenantId) || (app && live.apps.has(`${tenantId}:${app}`))) return 'live';
      return holds(shadow, tenantId) ? 'shadow' : 'off';
    },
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
