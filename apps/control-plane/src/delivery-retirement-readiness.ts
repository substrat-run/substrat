/**
 * #3473 (K-74): which configured delivery paths still need the control plane's drain and the `*\/15`
 * pass, per tenant, app and reach. K-74 removes the pending-intent caps, the drain kick as delivery
 * path and the pass's drain phases "once every tenant is switched". This states that precondition
 * as a check over what already decides it, so a fleet description can be judged before any of them
 * is removed:
 *
 * - the rollout switches, read by `deliveryBrokerSwitchesOf` exactly as the wake answer reads them;
 * - the environment a scope hands off to, by the kernel's `deliveryEnvironmentOf` (the rule
 *   `deliveryOfScope` applies): an install is production's, a named environment's scope with reach
 *   `own` is its environment's, every other scope hands off nothing;
 * - the serving version's `platformBroker`, the push's recorded decision (`storedDeployManifest`);
 * - whether this deployment ships a scope's lake from its drain object, which `deliveryOfScope` also
 *   requires before the lake is the broker's.
 *
 * **Configuration only.** A `broker` answer means the broker is configured to ask first. It is not
 * evidence of which driver ran an intent: the control plane's drain engine still executes every
 * intent, a kick that is not the broker's still runs a live intent older than `BROKER_LIVE_HOLD_MS`,
 * and the pass still rescues one older than K-69's hour. Neither the broker's store nor the scope's
 * journal records the driver, so nothing here reads them.
 *
 * Two parts of the fleet are never ready, and are answered as such rather than left out:
 *
 * - **The Auth Server's issuer mail** is `unsupported` unless the entry says both halves hold: the
 *   control plane routes this issuer's mail to its broker (`mail.configured`, the drain's own
 *   `issuerMail`), and the issuer acknowledged the live receiver (`mail.acknowledged`, read from its
 *   `GET /internal/delivery-mode`, K-74). Then its intents are the broker's. This module reads
 *   neither: the caller does, and an entry without `mail` is unsupported, as before.
 * - **The older fleet.** A version pushed before the broker decision (`platformBroker` absent) has no
 *   broker, so its scopes hand off nothing: the drain is its only path. A version recorded `false` has
 *   none from the platform either, for an older kernel or a broker of its own, and the record does not
 *   say which, so it is `unknown`. A named environment's scope is told `live` only by an adapter from
 *   #3639 on, which no record carries, so a live named environment is `unknown` too.
 */
import { PRODUCTION_ENVIRONMENT, type ConnectionReach, type Scope } from '@substrat-run/contracts';
import { deliveryEnvironmentOf, environmentOfPreviewSlug, isPrimaryScope } from '@substrat-run/kernel';
import { deliveryBrokerSwitchesOf } from './delivery-broker-switch.js';

/** The switches as the control plane's environment carries them. */
export interface RetirementSwitches {
  DELIVERY_BROKER_LAKE?: string;
  DELIVERY_BROKER_LAKE_ENVIRONMENTS?: string;
}

/** One kernel scope of the fleet: its record, its reach when it is not an install, and its serving version's decision. */
export interface FleetScope {
  scope: Pick<Scope, 'tenantId' | 'vertical' | 'status' | 'kind' | 'forkedFrom' | 'slug'>;
  /** `connectionReach` for a scope that is not an install. Absent: not read. */
  reach?: ConnectionReach;
  /** The serving version's recorded `platformBroker`. Absent: pushed before the decision existed. */
  platformBroker?: boolean;
  /**
   * K-74: the serving version is recorded as handing a sweeper's report to its broker too
   * (`brokerRetirementVerdict` `leaves`), the proof a production install needs to be live. Absent: not
   * proven, so such an install is not live, as the control plane tells it (`effectiveDeliveryOfScope`).
   */
  handsOffReports?: boolean;
}

/** The Auth Server's issuer of one tenant: its mail journal, which no kernel scope holds. */
export interface FleetIssuer {
  issuer: {
    tenantId: string;
    app: string;
    /**
     * K-74: the two halves of issuer mail on the broker, as read by the caller. `configured`: the
     * control plane routes this issuer's mail to its broker. `acknowledged`: the issuer holds the live
     * fence with both bindings bound. Absent: not read, which is unsupported.
     */
    mail?: { configured: boolean; acknowledged: boolean };
  };
}

export type FleetEntry = FleetScope | FleetIssuer;

export type DrainReason =
  /** A copy (a preview, a fork, a snapshot): it hands off nothing, and the drain refuses what it queues (#2005), record kinds aside. */
  | 'hands-off-nothing'
  /** Not live: its running version is not recorded as leaving the drain (K-74). Before `DELIVERY_BROKER_LIVE` was deleted: in no switch. */
  | 'not-switched'
  /** Before `DELIVERY_BROKER_SHADOW` was deleted only: the broker recorded beside the drain. No control plane says it any more. */
  | 'shadow-only'
  /** The serving version was pushed before the broker decision: it has no broker. */
  | 'pushed-before-broker'
  /** Live, but not in `DELIVERY_BROKER_LAKE` (or `_ENVIRONMENTS` for a named environment). */
  | 'lake-not-switched'
  /** Live and listed for the lake, but this deployment cannot ship a scope's lake from its drain object. */
  | 'lake-not-shipped-from-drain-object';

export type UnknownReason =
  /** A scope that is not an install, whose reach was not read: whether it hands off cannot be told. */
  | 'reach-not-read'
  /**
   * An install that is not active (suspended, archived) or names no app: the drain still treats it as a primary, and on
   * resume its version decides its path, so it is counted and not exempted. Told only once it runs.
   */
  | 'inactive-install'
  /** `platformBroker: false`: an older kernel or a broker of its own; the record does not say which. */
  | 'no-platform-broker'
  /** A live named environment: told `live` only by an adapter from #3639 on, which no record carries. */
  | 'environment-adapter-unrecorded'
  /** The issuer runs no kernel scope; its lake is not modelled here. */
  | 'issuer-runs-no-scope';

export type UnsupportedReason =
  /** The control plane does not route this issuer's mail to its broker (or was not read): the drain sends its mail. */
  | 'issuer-mail-shadow-only'
  /** The control plane routes the issuer's mail to its broker, but the issuer has not acknowledged the live receiver. */
  | 'issuer-mail-not-acknowledged';

export type ConfiguredPath =
  | { path: 'broker' }
  | { path: 'drain'; why: DrainReason }
  | { path: 'unknown'; why: UnknownReason }
  | { path: 'unsupported'; why: UnsupportedReason };

export interface EntryReadiness {
  tenantId: string;
  app: string | null;
  /** The environment it hands off to, or null when none (and for the issuer, whose environment is not modelled). */
  environment: string | null;
  intents: ConfiguredPath;
  lake: ConfiguredPath;
}

export interface RetirementReadiness {
  /** True only for a non-empty fleet whose every intent and lake path is configured as the broker's. */
  ready: boolean;
  entries: EntryReadiness[];
  /** Every part of every entry that is not the broker's: what still needs the drain or the pass, or cannot be told. */
  blockers: { tenantId: string; app: string | null; environment: string | null; part: 'intents' | 'lake'; path: Exclude<ConfiguredPath, { path: 'broker' }> }[];
}

/**
 * Whether an INTENT path is a copy's (a preview, a fork, a snapshot): a scope the drain does not treat as primary
 * (#2005). It means "no outward effect", not "nothing to retire". The drain settles what a copy queues `failed`
 * before any handler (`runIntentStep`), a mail is refused it (`reach: none`), a connector dispatch is refused, a peer
 * call is refused by the router's resolver (a not-primary caller), and its schedules and cross-app events are swept for
 * primaries only. Two kinds are the exception: `RECORD_KINDS` (`model-usage`, `sweep-runs`) are handled in the drain for
 * a copy, and nothing else runs them, so retiring the drain's pass over copies leaves a preview's model use unmetered
 * unless something else records it. An inactive install is NOT a copy and is not covered: it is a primary the drain
 * still runs, and its version decides its path on resume (`inactive-install`). The one rule the fleet census (which
 * counts primaries only), the readiness blockers and the offline evidence all apply. The lake is not covered: the
 * drain ships every active scope's events, a copy's own included, so a copy's lake path still counts.
 */
export const intentsExempt = (path: ConfiguredPath): boolean => path.path === 'drain' && path.why === 'hands-off-nothing';

const BROKER: ConfiguredPath = { path: 'broker' };
const both = (p: ConfiguredPath) => ({ intents: p, lake: p });

/** The configured paths of one entry. */
export function configuredPathsOf(
  switches: ReturnType<typeof deliveryBrokerSwitchesOf>,
  entry: FleetEntry,
  shipsLakeFromDrainObject: boolean,
): EntryReadiness {
  if ('issuer' in entry) {
    const { tenantId, app, mail } = entry.issuer;
    const intents: ConfiguredPath = !mail?.configured
      ? { path: 'unsupported', why: 'issuer-mail-shadow-only' }
      : mail.acknowledged
        ? BROKER
        : { path: 'unsupported', why: 'issuer-mail-not-acknowledged' };
    return { tenantId, app, environment: null, intents, lake: { path: 'unknown', why: 'issuer-runs-no-scope' } };
  }
  const { scope, reach, platformBroker } = entry;
  const at = { tenantId: scope.tenantId, app: scope.vertical ?? null };
  const environment = deliveryEnvironmentOf(scope, reach);
  if (environment === null) {
    // Only a preview whose slug has an environment's shape (`<app>--<tag>`) can have reach `own`, and
    // only the directory knows whether its tag is one of the app's environments. Any other scope that
    // is not an install hands off nothing whatever its reach.
    const unread =
      reach === undefined && !!scope.vertical && scope.status === 'active' && !isPrimaryScope(scope) && environmentOfPreviewSlug(scope.vertical, scope.slug) !== null;
    // A primary with no environment is an install that is not active, or one naming no app: not a copy, and the
    // drain runs its handlers, so it is counted (told by its version once it resumes), never exempted.
    if (isPrimaryScope(scope)) return { ...at, environment, ...both({ path: 'unknown', why: 'inactive-install' }) };
    return { ...at, environment, ...both(unread ? { path: 'unknown', why: 'reach-not-read' } : { path: 'drain', why: 'hands-off-nothing' }) };
  }
  // What the version record says comes first: it is why an unproven install is not live (K-74).
  if (platformBroker === undefined) return { ...at, environment, ...both({ path: 'drain', why: 'pushed-before-broker' }) };
  if (platformBroker === false) return { ...at, environment, ...both({ path: 'unknown', why: 'no-platform-broker' }) };
  if (switches.modeFor(scope.tenantId, scope.vertical) !== 'live') return { ...at, environment, ...both({ path: 'drain', why: 'not-switched' }) };
  if (environment !== PRODUCTION_ENVIRONMENT) return { ...at, environment, ...both({ path: 'unknown', why: 'environment-adapter-unrecorded' }) };
  const lake: ConfiguredPath = !switches.lakeFor(scope.tenantId, scope.vertical, environment)
    ? { path: 'drain', why: 'lake-not-switched' }
    : shipsLakeFromDrainObject
      ? BROKER
      : { path: 'drain', why: 'lake-not-shipped-from-drain-object' };
  return { ...at, environment, intents: BROKER, lake };
}

/**
 * The fleet's readiness for #3473. An empty fleet is not ready: a check over nothing proves nothing.
 * A switch value the parser refuses is read as off, as the control plane reads it.
 */
export function retirementReadiness(
  env: RetirementSwitches,
  fleet: readonly FleetEntry[],
  opts: { shipsLakeFromDrainObject: boolean },
): RetirementReadiness {
  const switches = deliveryBrokerSwitchesOf(env);
  // The readiness reader's rule: a production install is live only once its version is proven to leave
  // the drain; without that proof it is read with the switches an unproven install gets.
  const unproven = deliveryBrokerSwitchesOf(env, false);
  const entries = fleet.map((e) =>
    configuredPathsOf(!('issuer' in e) && isPrimaryScope(e.scope) && e.handsOffReports !== true ? unproven : switches, e, opts.shipsLakeFromDrainObject),
  );
  const blockers = entries.flatMap(({ tenantId, app, environment, intents, lake }) =>
    (['intents', 'lake'] as const).flatMap((part) => {
      const path = part === 'intents' ? intents : lake;
      return path.path === 'broker' || (part === 'intents' && intentsExempt(path)) ? [] : [{ tenantId, app, environment, part, path }];
    }),
  );
  return { ready: entries.length > 0 && blockers.length === 0, entries, blockers };
}
