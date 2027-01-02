/**
 * K-74, A5 (#3471, rfc/broker-and-tenant-isolation.md §4.7) and A6 (#3472): the delivery broker's mode,
 * and the rollout switches still read beside it, the way `DIRECTORY_MIRROR` is: `off` (or unset), `all`,
 * or a comma list.
 *
 * **Which scope is live is no longer a setting** (K-74: `DELIVERY_BROKER_SHADOW`, `DELIVERY_BROKER_LIVE`
 * and `DELIVERY_BROKER_LIVE_TENANTS` are deleted):
 * a production install is live while its running version is recorded as handing everything to the
 * broker (the verdict `leaves`, the one `DELIVERY_DRAIN_RETIRED` asks for), and joins by itself when
 * such a version is promoted; an install running any other version is `off`, so the drain is its only
 * path, and the broker hands back what it still owed (`declined`). The issuer whose mail the broker
 * carries is live in production where the control plane routes its mail to its broker
 * (`AUTH_SERVER_MAIL_BROKER_APP` and its service). A named environment's scope with connections of its
 * own is live, as it was under `all`. There is no shadow any more: a scope is told `live` or `off`.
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
 * - `DELIVERY_BROKER_PEER` (D-90 §5): the tenants or exact tenant/app pairs whose scopes owe their queued
 *   peer calls (`peer-invoke`) to the broker's own delivery (`wake.brokerPeer`), instead of the live
 *   receiver's ask to drain the scope. The broker then asks this control plane to deliver each call by
 *   itself (`peerIntent` on `/internal/drain-scope`), which runs the drain's own step for it. Like the
 *   lake, it means something only where the app is live, and only for a production install: a named
 *   environment's queued call stays the drain's. **Off by default.** Removing an entry stops owing new
 *   calls to it, and a call already owed it is answered `owned: false` at its next attempt, which hands
 *   it to the live receiver and so to the drain; the call is keyed by the intent id on both paths and
 *   settled by compare-and-set, so it runs once whichever path takes it.
 * - `DELIVERY_DRAIN_PEER_RETIRED` (D-90 §5): the tenants or exact tenant/app pairs whose drain no longer
 *   runs the queued peer calls their broker delivers. It means something only where `DELIVERY_BROKER_PEER`
 *   gives a live production install's calls to its broker. Without it the drain leaves only a young call to
 *   the broker, so one still open after `BROKER_LIVE_HOLD_MS` (a target away for longer, a process still
 *   running) ends at whichever asks first. With it every kick, every return and the pass leave every such
 *   call to the broker, whatever its age, and the pass counts what the drain would have run
 *   (`delivery-drain-peer-retired`). Still run: a call the broker hands back (`BROKER_PEER_RETURNED_KICK`),
 *   the scope's own kick as it goes live (`BROKER_SEED_KICK`), a row that does not decode, and everything
 *   while the scope is near the pending cap. Nothing runs a call the broker neither holds nor handed back:
 *   `/api/delivery-broker/peer-retirement` names each. **Off by default.** Removing an entry gives the drain
 *   back its backstop at the next kick.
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

/** What a scope is told. The scope side still knows `shadow`, which no control plane says any more. */
export type DeliveryBrokerMode = 'off' | 'live';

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
  // `all` may stand beside exact pairs: every tenant is selected, and a pair still names its app. `off`
  // beside an entry says two things at once.
  if (apps.size && tenantEntries.some((entry) => entry === 'off')) {
    throw new Error(`${name}: off must stand alone`);
  }
  return { tenants: parseTenantSwitch(name, tenantEntries.join(',')), apps };
}

/**
 * The switches still read beside the mode. A refused value is logged and the whole switch is read as off.
 * `provisional` true: every scope the caller may tell `live` is selected, pending its version's proof;
 * false: none is, the answer for a production install whose version is not proven (`effectiveDeliveryOfScope`).
 */
export function deliveryBrokerSwitchesOf(
  env: {
    DELIVERY_BROKER_LAKE?: string;
    DELIVERY_BROKER_LAKE_ENVIRONMENTS?: string;
    DELIVERY_DRAIN_RETIRED?: string;
    DELIVERY_BROKER_RELAY?: string;
    ENVIRONMENT_BROKER_RELAY?: string;
    DELIVERY_BROKER_PEER?: string;
    DELIVERY_DRAIN_PEER_RETIRED?: string;
  },
  provisional = true,
): {
  modeFor(tenantId: string, app?: string | null): DeliveryBrokerMode;
  /**
   * What the running version has to be recorded as for this scope to be live, or null when nothing is
   * asked. `install`: the scope is a production install, which must be recorded as handing a sweeper's
   * report to the broker too (`leaves`). A named environment or an issuer is asked for nothing, since
   * neither has a version the registry can place.
   */
  liveProofFor(tenantId: string, app: string | null | undefined, install: boolean): 'leaves' | null;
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
  /**
   * D-90 (§5): whether this tenant and app's scopes in `environment` (production when omitted) owe their
   * queued peer calls to the broker's own delivery. Only ever true where `modeFor` is `live`, and only for
   * production's scopes.
   */
  peerFor(tenantId: string, app?: string | null, environment?: string): boolean;
  /**
   * D-90 (§5): whether `DELIVERY_DRAIN_PEER_RETIRED` names this tenant and app, where `modeFor` is `live`.
   * The drain stops running the peer calls of a scope only where `peerFor` gives them to the broker too.
   */
  peerRetiredFor(tenantId: string, app?: string | null): boolean;
} {
  const read = <T>(parse: () => T, fallback: T): T => {
    try {
      return parse();
    } catch (err) {
      console.error(`delivery broker: ${(err as Error).message}; the switch stays off`);
      return fallback;
    }
  };
  const none: { tenants: TenantSwitch; apps: ReadonlySet<string> } = { tenants: OFF, apps: new Set<string>() };
  const lake = read(() => parseAppSwitch('DELIVERY_BROKER_LAKE', env.DELIVERY_BROKER_LAKE), none);
  const lakeEnvironments = read(
    () => parseAppSwitch('DELIVERY_BROKER_LAKE_ENVIRONMENTS', env.DELIVERY_BROKER_LAKE_ENVIRONMENTS),
    none,
  );
  const retired = read(() => parseAppSwitch('DELIVERY_DRAIN_RETIRED', env.DELIVERY_DRAIN_RETIRED), none);
  const relay = read(() => parseAppSwitch('DELIVERY_BROKER_RELAY', env.DELIVERY_BROKER_RELAY), none);
  const peer = read(() => parseAppSwitch('DELIVERY_BROKER_PEER', env.DELIVERY_BROKER_PEER), none);
  const peerRetired = read(() => parseAppSwitch('DELIVERY_DRAIN_PEER_RETIRED', env.DELIVERY_DRAIN_PEER_RETIRED), none);
  const listed = (s: typeof none, tenantId: string, app?: string | null) => holds(s.tenants, tenantId) || (!!app && s.apps.has(`${tenantId}:${app}`));
  const modeFor = (_tenantId: string, _app?: string | null): DeliveryBrokerMode => (provisional ? 'live' : 'off');
  const lakeEnvironmentsFor = (tenantId: string, app?: string | null): boolean =>
    modeFor(tenantId, app) === 'live' && listed(lake, tenantId, app) && listed(lakeEnvironments, tenantId, app);
  return {
    modeFor,
    liveProofFor: (_tenantId, _app, install) => (install ? 'leaves' : null),
    lakeFor: (tenantId, app, environment) =>
      environment === undefined || environment === PRODUCTION_ENVIRONMENT
        ? modeFor(tenantId, app) === 'live' && listed(lake, tenantId, app)
        : lakeEnvironmentsFor(tenantId, app),
    lakeEnvironmentsFor,
    drainRetiredFor: (tenantId, app) => modeFor(tenantId, app) === 'live' && listed(retired, tenantId, app),
    relayFor: (tenantId, app, environment) =>
      (environment === undefined || environment === PRODUCTION_ENVIRONMENT || env.ENVIRONMENT_BROKER_RELAY === 'on') &&
      modeFor(tenantId, app) === 'live' && listed(relay, tenantId, app),
    peerFor: (tenantId, app, environment) =>
      (environment === undefined || environment === PRODUCTION_ENVIRONMENT) && modeFor(tenantId, app) === 'live' && listed(peer, tenantId, app),
    peerRetiredFor: (tenantId, app) => modeFor(tenantId, app) === 'live' && listed(peerRetired, tenantId, app),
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
/**
 * D-90 (§5): a broker's live receiver delivering a queued peer call names it, `broker-peer-returned:<id>`
 * among the drain object's wants: the recorded way back from the broker's peer receiver (it handed the
 * call back, or the call was handed off before the scope was told `peer`). Only that call is run past
 * the peer hold ({@link brokerPeerHoldOf}).
 */
export const BROKER_PEER_RETURNED_KICK = 'broker-peer-returned:';
/**
 * D-90 (§5): the broker's kick a scope makes when it has only just heard that it is live. What it holds
 * then was committed before its handoff began, so no broker owes it: that pass holds no peer call.
 */
export const BROKER_SEED_KICK = 'broker-seed';

/** D-90 (§5): the calls a pass's wants name as handed back (`BROKER_PEER_RETURNED_KICK`). */
export function peerCallsReturnedIn(wants: ReadonlySet<string> | null): string[] {
  return wants ? [...wants].filter((w) => w.startsWith(BROKER_PEER_RETURNED_KICK)).map((w) => w.slice(BROKER_PEER_RETURNED_KICK.length)) : [];
}

/**
 * D-90 (§5): the hold a drain keeps for the broker's peer receiver, or undefined for none. Only where the
 * switch gives the scope's peer calls to the broker (`delivery.peer`) and the drain holds nothing else for
 * the broker (`brokerHold` undefined: the broker's kick, the drain object's return): every other drain
 * already leaves a young intent of any kind to the broker. A young `peer-invoke` intent is then the
 * broker's, retries included, unless the live receiver named it (`returned`) or this is the scope's own
 * kick as it goes live (`seed`): that pass holds none, and names the ones it ran so its return follows
 * them. An older one is the drain's, as for every intent: the backstop. A scope whose drain runs no peer
 * call any more (`delivery.peerRetired`) has no backstop: every drain holds every call, whatever its age.
 */
export function brokerPeerHoldOf(
  delivery: { mode: DeliveryBrokerMode; peer?: true; peerRetired?: true },
  brokerHold: string | undefined,
  now: number,
  opts: { holdMs?: number; returned?: readonly string[]; seed?: boolean } = {},
): { from: string; returned: ReadonlySet<string>; seed?: true; retired?: { overdueBefore: string } } | undefined {
  if (delivery.mode !== 'live' || delivery.peer !== true) return undefined;
  const retired = delivery.peerRetired === true;
  if (!retired && brokerHold !== undefined) return undefined;
  const young = new Date(now - (opts.holdMs ?? BROKER_LIVE_HOLD_MS)).toISOString();
  return {
    from: retired ? DRAIN_RETIRED_HOLD_FROM : young,
    ...(retired ? { retired: { overdueBefore: young } } : {}),
    returned: new Set(opts.returned ?? []),
    ...(opts.seed === true ? { seed: true as const } : {}),
  };
}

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
 * age, and marks as overdue those the backstop would have shipped (`brokerOverdueBefore`), which the
 * drain object then asks for as the broker.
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
 * - `heldUnproven`: production scopes the switch names whose retirement is withheld, because the version
 *   they run is not recorded as handing a sweeper's report to its broker (`brokerRetirementVerdict`), or
 *   could not be read. Such a scope is not live: its mode is `off` and the drain runs its intents unheld. An issuer is not counted. H's precondition reads it at 0 under `all`.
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

/** The parts of a scope's drain answer the peer calls' tally reads. */
export interface PeerRetiredReport {
  /** The drain runs none of this scope's peer calls (`DELIVERY_DRAIN_PEER_RETIRED`). */
  peerRetired?: true;
  /** The switch names this install, but its peer calls are not its broker's, so the drain still runs them. */
  peerRetirementHeld?: true;
  peerLeftToBroker?: number;
  peerOverdue?: number;
  peerCrowded?: number;
}

/**
 * D-90 (§5): the pass's `delivery-drain-peer-retired` line, written on every pass while
 * `DELIVERY_DRAIN_PEER_RETIRED` names anyone, zeros included.
 * - `scopes`: retired scopes the pass drained; `heldCalls`: their peer calls left to the broker.
 * - `overdueScopes`/`overdueCalls`: of those, the ones the drain would have run. One is either still being
 *   tried by its broker or nobody's, which the staff read says apart.
 * - `crowdedCalls`: run by the pass all the same, in a scope near the pending cap.
 * - `heldScopes`: installs the switch names whose peer calls are not their broker's.
 */
export function peerRetiredTally(): {
  add(r: PeerRetiredReport): void;
  log(): Record<'scopes' | 'heldCalls' | 'overdueScopes' | 'overdueCalls' | 'crowdedCalls' | 'heldScopes', number>;
} {
  const t = { scopes: 0, heldCalls: 0, overdueScopes: 0, overdueCalls: 0, crowdedCalls: 0, heldScopes: 0 };
  return {
    add(r) {
      if (r.peerRetirementHeld) t.heldScopes++;
      if (!r.peerRetired) return;
      t.scopes++;
      t.heldCalls += r.peerLeftToBroker ?? 0;
      if (r.peerOverdue) t.overdueScopes++;
      t.overdueCalls += r.peerOverdue ?? 0;
      t.crowdedCalls += r.peerCrowded ?? 0;
    },
    log: () => ({ ...t }),
  };
}

/** Whether a retirement list (`DELIVERY_DRAIN_RETIRED`, `DELIVERY_DRAIN_PEER_RETIRED`) names anyone, so the pass writes its line. A refused value names no one. */
export function drainRetiredConfigured(value: string | undefined): boolean {
  const text = value?.trim() ?? '';
  return text !== '' && text !== 'off';
}
