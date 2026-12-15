/**
 * K-74, A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7) and A6 (#3472): the rollout switches for the
 * delivery broker, read the way `DIRECTORY_MIRROR` is: `off` (or unset), `all`, or a comma list.
 *
 * - `DELIVERY_BROKER_SHADOW`: the tenants whose scopes hand off to their app's broker, which
 *   delivers to its recorder alone. The drain stays the real path. **Off by default.**
 * - `DELIVERY_BROKER_LIVE`: the tenants or exact tenant/app pairs for which the broker handles intents. Live
 *   implies shadow (the recorder keeps recording, so the comparison keeps running). Removing an entry
 *   restores the previous mode for the scopes it covered: the drain is the path again at once, and the broker hands back
 *   what it still owed (`declined`). `all` follows the running version: a production install is live only
 *   while its version is recorded as handing everything to the broker (the verdict `leaves`, the one
 *   `DELIVERY_DRAIN_RETIRED` asks for), and joins by itself when such a version is promoted. Any other
 *   install keeps the mode it has without `all`. A tenant or pair named here is live as named, unjudged.
 * - `DELIVERY_BROKER_LIVE_TENANTS`: additional explicit tenant IDs, off by default. A serving
 *   production install qualifies only if the platform recorded its version's broker at upload.
 *   Existing live selectors still take precedence.
 *
 * The mode reaches each scope on the answer to its wake (`wake.broker` on `/internal/drain-scope`),
 * only for an active, primary install of a vertical: a preview or a fork is always `off` (#2005),
 * so it never hands off at all. What a live tenant changes here:
 *
 * - a kick that is not the broker's (the router's, a scope's own wake, the scope sweeper's) leaves
 *   that tenant's intents younger than `BROKER_LIVE_HOLD_MS` to the broker (`brokerHoldFrom`, the drain
 *   engine's own check mode), and still runs the older ones;
 * - the pass does the same with K-69's hour (`SCOPE_WAKE_CHECK_GRACE_MS`). The broker's hold needs
 *   no receipt from the scope's own wake. Both holds yield when the pending queue nears its cap;
 * - a kick that is the broker's (`broker: true`) drains the scope as any kick did before. For a
 *   tenant that is not live, it is declined and drains nothing, so a broker never causes an effect
 *   the platform has not switched on.
 *
 * - `DELIVERY_BROKER_LAKE` (A6, #3472, §9.2): the tenants or exact tenant/app pairs whose events the
 *   broker ships to the lake, as one more subscriber. It means something only where the app is live:
 *   lake without live is off. **Off by default.** Only for a production install, and only where this
 *   deployment ships the lake from the scope's drain object (`PLATFORM_DRAIN_KICK`, the stream and a
 *   way to reach the vertical). Removing an entry hands the lake back to the drain at once: the
 *   broker's ask is declined, and the pass ships again.
 * - `DELIVERY_BROKER_LAKE_ENVIRONMENTS` (#3472): the tenants or exact tenant/app pairs whose named
 *   environments' lakes are their brokers' too. A second, explicit opt-in, so no value set before it
 *   existed reaches an environment: an environment's lake is its broker's only where the app is live,
 *   in `DELIVERY_BROKER_LAKE`, and here. **Off by default**: then a named environment's events stay
 *   the drain's, as they were.
 * - `DELIVERY_DRAIN_RETIRED` (G, #3473): the tenants or exact tenant/app pairs whose drain no longer
 *   runs intents. It means something only where the scope is live, like the lake: retired without live
 *   is off. For a retired scope, a kick that is not the broker's leaves every pending intent to the
 *   broker, whatever its age (`DRAIN_RETIRED_HOLD_FROM`), and counts the ones the hold above would have
 *   run (`brokerOverdue`): the evidence that the drain is no longer needed. The crowded yield stays, so
 *   a scope near the pending cap is still drained, and counted. **Off by default.** Removing an entry
 *   gives the drain back its backstop at the next kick.
 * - `DELIVERY_BROKER_RELAY` (K-74, the relay's sending half): the tenants or exact tenant/app pairs
 *   whose scopes owe their events to their app's relay as well, which hands each to every app of the
 *   tenant importing its type. Like the lake, it means something only where the app is live.
 *   Production's scopes only, unless `ENVIRONMENT_BROKER_RELAY` is on as well (below).
 *   It is the scope's half only: a broker relays only where the uploader gave its script the
 *   router's binding (`SUPERVISOR_RELAY_SERVICE`), so the control plane tells no scope to owe the
 *   relay while that is unset. Removing an entry stops owing new events to the relay; one already
 *   owed is still relayed, and the receiving scope's import door drops a repeat by event id, so the
 *   sweep carrying it as well imports it once. **Off by default.**
 * - `ENVIRONMENT_BROKER_RELAY` (D-83, #3530): `on` lets a named environment's scope owe its events to
 *   the relay too, where `DELIVERY_BROKER_RELAY` names its app. It is the sending half of the router's
 *   switch of the same name, which carries them to the environment's pair: turn the router's on
 *   first, since a router that is off refuses them and the broker retries. #1705's sweep runs between
 *   installs alone, so while this is off an environment's event reaches no other app. **Off by default.**
 *
 * Every driver runs the same engine over the scope's own rows, through the same per-scope drain
 * object, and an intent leaves `pending` once: whichever asks first runs it, and the rest find it
 * settled. That is why a cut-over or a cut-back with intents in flight loses none and runs none
 * twice; the hold only decides who asks first.
 */
import { PRODUCTION_ENVIRONMENT, tenantId as tenantIdSchema, verticalSlug } from '@substrat-run/contracts';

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

/** Legacy tenant entries, `all`, and exact `<tenant id>:<registry app slug>` entries can share a list. */
export function parseAppSwitch(name: string, value: unknown): { tenants: TenantSwitch; apps: ReadonlySet<string> } {
  if (typeof value !== 'string' || !value.includes(':')) {
    return { tenants: parseTenantSwitch(name, value), apps: new Set() };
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
      throw new Error(`${name}: expected <tenant id>:<registry app slug>`);
    }
    apps.add(entry);
  }
  // `all` may stand beside exact pairs: every tenant is selected, and a pair still names its app where only
  // an exact entry counts (`hasLiveApp`: the issuer whose mail the broker carries, K-74). `off` beside an
  // entry says two things at once.
  if (apps.size && tenantEntries.some((entry) => entry === 'off')) {
    throw new Error(`${name}: off must stand alone`);
  }
  return { tenants: parseTenantSwitch(name, tenantEntries.join(',')), apps };
}

/** A refused value is logged and the whole switch is read as off. */
export function deliveryBrokerSwitchesOf(
  env: {
    DELIVERY_BROKER_SHADOW?: string;
    DELIVERY_BROKER_LIVE?: string;
    DELIVERY_BROKER_LIVE_TENANTS?: string;
    DELIVERY_BROKER_LAKE?: string;
    DELIVERY_BROKER_LAKE_ENVIRONMENTS?: string;
    DELIVERY_DRAIN_RETIRED?: string;
    DELIVERY_BROKER_RELAY?: string;
    ENVIRONMENT_BROKER_RELAY?: string;
  },
  /** False: the same switches without what only a proven version gets (the additional tenants and live's `all`). */
  provisional = true,
): {
  modeFor(tenantId: string, app?: string | null): DeliveryBrokerMode;
  /**
   * What the running version has to be recorded as for this tenant and app to be live, or null when live
   * is named here or not selected. `broker`: it carries the platform's broker (the additional tenants).
   * `leaves`: it hands a sweeper's report to the broker too (live's `all`). Without that record the
   * switches read with `provisional` false decide. `install`: the scope is a live production install,
   * the only kind `all` judges; under it a named environment or an issuer is asked for nothing, though
   * its tenant be an additional one too, since neither has a version the registry can place.
   */
  liveProofFor(tenantId: string, app: string | null | undefined, install: boolean): 'broker' | 'leaves' | null;
  /** A tenant/app pair named explicitly in the live switch. Broad entries (a tenant, `all`) do not count. */
  hasLiveApp(tenantId: string, app: string | null): boolean;
  /**
   * A6: whether the lake is the broker's for this tenant and app, in `environment` (production's when
   * omitted). Only ever true where `modeFor` is `live`; a named environment needs
   * `DELIVERY_BROKER_LAKE_ENVIRONMENTS` as well.
   */
  lakeFor(tenantId: string, app?: string | null, environment?: string): boolean;
  /**
   * Whether a named environment of this tenant and app can have its lake be its broker's: `lakeFor` for
   * any environment but production's. A caller reads a scope's reach only when this is true, so a
   * tenant outside the rollout costs no directory read.
   */
  lakeEnvironmentsFor(tenantId: string, app?: string | null): boolean;
  /** G (#3473): the drain no longer runs this tenant and app's intents. Only ever true where `modeFor` is `live`. */
  drainRetiredFor(tenantId: string, app?: string | null): boolean;
  /**
   * K-74: whether this tenant and app's scopes in `environment` (production when omitted) owe their
   * events to the relay. Only ever true where `modeFor` is `live`; a named environment needs
   * `ENVIRONMENT_BROKER_RELAY` as well.
   */
  relayFor(tenantId: string, app?: string | null, environment?: string): boolean;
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
  const none = { tenants: OFF, apps: new Set<string>() };
  const named = read(() => parseAppSwitch('DELIVERY_BROKER_LIVE', env.DELIVERY_BROKER_LIVE), none);
  const everyTenant = named.tenants.all;
  const live = everyTenant && !provisional ? { ...named, tenants: OFF } : named;
  const additionalLive = provisional ? read(() => {
    const parsed = parseTenantSwitch('DELIVERY_BROKER_LIVE_TENANTS', env.DELIVERY_BROKER_LIVE_TENANTS);
    if (parsed.all) throw new Error('DELIVERY_BROKER_LIVE_TENANTS: expected explicit tenant IDs');
    return parsed;
  }, OFF) : OFF;
  const lake = read(() => parseAppSwitch('DELIVERY_BROKER_LAKE', env.DELIVERY_BROKER_LAKE), none);
  const lakeEnvironments = read(
    () => parseAppSwitch('DELIVERY_BROKER_LAKE_ENVIRONMENTS', env.DELIVERY_BROKER_LAKE_ENVIRONMENTS),
    none,
  );
  const retired = read(() => parseAppSwitch('DELIVERY_DRAIN_RETIRED', env.DELIVERY_DRAIN_RETIRED), none);
  const relay = read(() => parseAppSwitch('DELIVERY_BROKER_RELAY', env.DELIVERY_BROKER_RELAY), none);
  const listed = (s: typeof live, tenantId: string, app?: string | null) => holds(s.tenants, tenantId) || (!!app && s.apps.has(`${tenantId}:${app}`));
  const modeFor = (tenantId: string, app?: string | null): DeliveryBrokerMode =>
    listed(live, tenantId, app) || holds(additionalLive, tenantId) ? 'live' : holds(shadow, tenantId) ? 'shadow' : 'off';
  const lakeEnvironmentsFor = (tenantId: string, app?: string | null): boolean =>
    modeFor(tenantId, app) === 'live' && listed(lake, tenantId, app) && listed(lakeEnvironments, tenantId, app);
  return {
    modeFor,
    liveProofFor: (tenantId, app, install) => {
      if (everyTenant && !install) return null;
      if (everyTenant ? !!app && named.apps.has(`${tenantId}:${app}`) : listed(named, tenantId, app)) return null;
      return holds(additionalLive, tenantId) ? 'broker' : everyTenant ? 'leaves' : null;
    },
    hasLiveApp: (tenantId, app) => app !== null && live.apps.has(`${tenantId}:${app}`),
    lakeFor: (tenantId, app, environment) =>
      environment === undefined || environment === PRODUCTION_ENVIRONMENT
        ? modeFor(tenantId, app) === 'live' && listed(lake, tenantId, app)
        : lakeEnvironmentsFor(tenantId, app),
    lakeEnvironmentsFor,
    drainRetiredFor: (tenantId, app) => modeFor(tenantId, app) === 'live' && listed(retired, tenantId, app),
    relayFor: (tenantId, app, environment) =>
      (environment === undefined || environment === PRODUCTION_ENVIRONMENT || env.ENVIRONMENT_BROKER_RELAY === 'on') &&
      modeFor(tenantId, app) === 'live' && listed(relay, tenantId, app),
  };
}

/**
 * How young a live tenant's intent is left to its broker by a kick that is not the broker's. The
 * broker asks within a second of the handoff, and the drain object it asked comes back for what stays
 * pending (`BROKER_INTENT_RETURNS_MS`), so ten minutes is several attempts; past it, any kick runs the
 * intent, as before A5. It is also the longest a cut-over can delay an intent handed off in shadow and
 * still pending.
 */
export const BROKER_LIVE_HOLD_MS = 10 * 60_000;

/** A broker's intent kick (`KickWants`). Kept distinct from the broker's lake request. */
export const BROKER_KICK = 'broker';
export const BROKER_LAKE_KICK = 'broker-lake';

/** The coalescer unions wants. A broker request can lift only its own phase's hold. */
export function brokerAskedFor(wants: ReadonlySet<string> | null, phase: 'intents' | 'events'): boolean {
  return wants?.has(phase === 'intents' ? BROKER_KICK : BROKER_LAKE_KICK) === true;
}

/** G (#3473): a retired scope's hold. Every intent was requested after it, so only the broker's kick runs one. */
export const DRAIN_RETIRED_HOLD_FROM = new Date(0).toISOString();

/**
 * The hold a drain of a live tenant's scope runs with, or undefined when it holds nothing: the
 * broker's own kick, or a tenant that is not live. A retired scope (`DELIVERY_DRAIN_RETIRED`) holds
 * from {@link DRAIN_RETIRED_HOLD_FROM}.
 */
export function brokerHoldFrom(
  mode: DeliveryBrokerMode,
  byBroker: boolean,
  now: number,
  holdMs = BROKER_LIVE_HOLD_MS,
  retired = false,
): string | undefined {
  if (mode !== 'live' || byBroker) return undefined;
  return retired ? DRAIN_RETIRED_HOLD_FROM : new Date(now - holdMs).toISOString();
}

/**
 * A6 and G (#3473): the hold a kick ships the lake of a scope whose broker owns it with. The broker's
 * own ask holds nothing. Any other kick holds a young event for the broker and ships the older ones
 * (the backstop), unless the switch retires the scope's drain: then it holds every event, whatever its
 * age, and marks as overdue those the backstop would have shipped (`brokerOverdueBefore`).
 */
export function lakeHoldOf(
  retired: boolean,
  byBroker: boolean,
  now: number,
  holdMs = BROKER_LIVE_HOLD_MS,
): { brokerHoldFrom?: string; brokerOverdueBefore?: string } {
  const hold = brokerHoldFrom('live', byBroker, now, holdMs, retired);
  if (hold === undefined) return {};
  return retired ? { brokerHoldFrom: hold, brokerOverdueBefore: brokerHoldFrom('live', false, now, holdMs) } : { brokerHoldFrom: hold };
}

/** The parts of a scope's drain answer the retirement tally reads. */
export interface DrainRetiredReport {
  drainRetired?: true;
  /** H (#3473): the switch retires this production scope, but its version is not proven to leave the drain. */
  retirementHeld?: true;
  leftToBroker?: number;
  brokerOverdue?: number;
  crowded?: number;
}

/**
 * G (#3473): the pass's `delivery-drain-retired` line, written on every pass while
 * `DELIVERY_DRAIN_RETIRED` names anyone, zeros included: a run of zero `overdueIntents` and
 * `crowdedIntents` is the evidence that removing the drain's intent path loses nothing.
 * - `scopes`: retired scopes the pass drained; `heldIntents`: their intents left to the broker.
 * - `overdueScopes`/`overdueIntents`: of those, the ones older than the hold, which the drain would have run.
 * - `crowdedScopes`/`crowdedIntents`: retired scopes near the pending cap, whose intents the pass still ran.
 * - `heldUnproven`: production scopes the switch names that keep the time-based hold, because the version
 *   they run is not recorded as handing a sweeper's report to its broker (`brokerRetirementVerdict`), or
 *   could not be read. An issuer is not counted. H's precondition reads it at 0 under `all`.
 */
export function drainRetiredTally(): {
  add(r: DrainRetiredReport): void;
  log(): Record<'scopes' | 'heldIntents' | 'overdueScopes' | 'overdueIntents' | 'crowdedScopes' | 'crowdedIntents' | 'heldUnproven', number>;
} {
  const t = { scopes: 0, heldIntents: 0, overdueScopes: 0, overdueIntents: 0, crowdedScopes: 0, crowdedIntents: 0, heldUnproven: 0 };
  return {
    add(r) {
      if (r.retirementHeld) t.heldUnproven++;
      if (!r.drainRetired) return;
      t.scopes++;
      t.heldIntents += r.leftToBroker ?? 0;
      if (r.brokerOverdue) {
        t.overdueScopes++;
        t.overdueIntents += r.brokerOverdue;
      }
      if (r.crowded) {
        t.crowdedScopes++;
        t.crowdedIntents += r.crowded;
      }
    },
    log: () => ({ ...t }),
  };
}

/** Whether `DELIVERY_DRAIN_RETIRED` names anyone, so the pass writes its line. A refused value names no one. */
export function drainRetiredConfigured(value: string | undefined): boolean {
  const text = value?.trim() ?? '';
  return text !== '' && text !== 'off';
}
