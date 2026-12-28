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
  /** The serving version is recorded, by the platform at push, as carrying no kernel scope (`platformKernelScope: false`): nothing to deliver. */
  noKernelScope?: boolean;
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
  /** A scope that hands off nothing, for the lake: the drain ships every active scope's events, a copy's included (#2005). */
  | 'hands-off-nothing'
  /**
   * A copy (a preview, a fork, a snapshot): the drain refuses what it queues, with NO OUTWARD EFFECT (mail, connector
   * and peer calls, schedules), except `RECORD_KINDS` (`model-usage`, `sweep-runs`), which only the drain handles for
   * a copy. Counted as a requirement of its own: it still needs the old path, or whatever replaces it.
   */
  | 'copy-record-kinds'
  /** An inactive install (suspended, archived), not a copy: its version predates the hand-off, so it needs the old path when it resumes. */
  | 'inactive-needs-old-path'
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
  /** A version with no kernel scope: it has nothing to deliver, so it is neither a path to retire nor one on the broker. */
  | { path: 'none'; why: 'no-kernel-scope' }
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
  /** Scopes left out of the judgement, each with the reason (a scope naming no app). */
  excluded: string[];
}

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
  // The drain's own test of a copy: `isPrimaryScope`, not the absence of a delivery environment, so the two cannot drift.
  const primary = isPrimaryScope(scope);
  const inactive = primary && !!scope.vertical && scope.status !== 'active';
  // An inactive install has no delivery environment now, and is judged as the production install it is when it resumes.
  const environment = inactive ? PRODUCTION_ENVIRONMENT : deliveryEnvironmentOf(scope, reach);
  if (environment === null) {
    // Only a preview whose slug has an environment's shape (`<app>--<tag>`) can have reach `own`, and only the
    // directory knows whether its tag is one of the app's environments.
    const unread =
      reach === undefined && !!scope.vertical && scope.status === 'active' && !primary && environmentOfPreviewSlug(scope.vertical, scope.slug) !== null;
    if (unread) return { ...at, environment, ...both({ path: 'unknown', why: 'reach-not-read' }) };
    // A copy: nothing it queues has an outward effect, but its record kinds only the drain handles, so they count.
    return { ...at, environment, intents: { path: 'drain', why: 'copy-record-kinds' }, lake: { path: 'drain', why: 'hands-off-nothing' } };
  }
  // A version the platform recorded as carrying no kernel scope has nothing to deliver, on either part.
  if (entry.noKernelScope === true) return { ...at, environment, ...both({ path: 'none', why: 'no-kernel-scope' }) };
  // What the version record says comes first: it is why an unproven install is not live (K-74).
  if (platformBroker === undefined) return { ...at, environment, ...both({ path: 'drain', why: inactive ? 'inactive-needs-old-path' : 'pushed-before-broker' }) };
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
  // A scope with no app belongs to no pair: excluded, and said so, never read as a copy or an install.
  const noApp = fleet.filter((e) => !('issuer' in e) && !e.scope.vertical);
  const entries = fleet.filter((e) => !noApp.includes(e)).map((e) =>
    configuredPathsOf(!('issuer' in e) && isPrimaryScope(e.scope) && e.handsOffReports !== true ? unproven : switches, e, opts.shipsLakeFromDrainObject),
  );
  const blockers = entries.flatMap(({ tenantId, app, environment, intents, lake }) =>
    (['intents', 'lake'] as const).flatMap((part) => {
      const path = part === 'intents' ? intents : lake;
      return path.path === 'broker' || path.path === 'none' ? [] : [{ tenantId, app, environment, part, path }];
    }),
  );
  const excluded = noApp.map((e) => `a scope of tenant ${(e as FleetScope).scope.tenantId} (${(e as FleetScope).scope.slug}): names no app, so it is in no pair and is not judged`);
  return { ready: entries.length > 0 && blockers.length === 0, entries, blockers, excluded };
}
