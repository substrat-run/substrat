/**
 * The readiness report (RFC wire-signing §7, follow-on 4): what the fleet's capability records say
 * about each rollout step, and what still blocks it. Three gates, each a list of blockers:
 *
 * - **`signed-only`**: what blocks moving an environment's down-channel from `dual` to `signed-only`.
 * - **key drop**: what blocks dropping a public key from an issuer's list.
 * - **credential withdrawal**: what blocks withdrawing the shared credential (step 7).
 * - **version 2**: what blocks the signers sending `substrat-wire/2` (K-66, #3373): a script whose
 *   entry verifies version 1 only refuses a version 2 envelope as malformed.
 *
 * The `signed-only` gate is **enforced** (follow-on 7, `wire-down-channel.ts`): an upload and the fleet
 * walk give `signed-only` only while the control plane's `WIRE_DOWN_CHANNEL` asks for it, the flip's gate
 * holds, and the script's own bundle can serve it, so this report shows a person what that gate will
 * say, script by script, with the cutover counts it judged. The other gates stay **advisory**: nothing
 * in the tooling enforces a key drop or the credential's withdrawal yet. It is **read-only** by
 * construction: it reads the registry, the capability records, the fleet walk's passes, the
 * counts it is handed and the per-deployment counts its reader answers for the page, and calls
 * nothing else. It never reads a script, never walks, and writes
 * nothing; the record reads it makes leave their own access-log rows.
 *
 * **Unknown is never read as fact.** A script with no record, a record the walk holds (`walkHold`),
 * and a record the walk could not verify (`withheld: 'unverified'`) are listed as unknown, and every
 * gate treats unknown as blocking. A record is trusted as current only when it was written after the
 * last confirming walk began (`wireConfirmation`); when that walk cannot be found whole among the
 * walk's passes, confirmation is unknown, and every gate that needs it is blocked. The passes are read
 * from their own record (`HostAdmin.wireWalkPasses`, K-70), never from the admin log, which may keep
 * only a window; a host without that record reads confirmation as unknown.
 *
 * **Traffic the entry never saw (#3373).** The cutover counts are fleet-wide, so a version whose
 * entry writes nothing is invisible in them: one whose default export has no `fetch`, which the
 * entry hands on ungated (`withWireGate`), checks no envelope and writes no `wire` line. So each page
 * compares, per deployment, the requests the router dispatched to it (its `request` line names the
 * `deploymentRef`) with the `wire` lines its entry wrote, over the cutover window, for every script
 * whose record says it verifies in `dual` or `signed-only`, and names one the router reached whose
 * entry wrote nothing. Counts it cannot read, that do not hold every script of the page, or that are
 * estimated from sampled lines, block `signed-only` rather than read as zero, and name nobody.
 *
 * Every reason is a fixed sentence, naming at most a setting or a vertical; never a key, a key id or
 * a tenant.
 */
import { gateHostState, instant, PLATFORM_HOST_BUILDS, z, type AdminLogEntry, type DeploymentWireAuth, type PlatformActorId, type WireAuthRecord, type WireUpCall } from '@substrat-run/contracts';
import { WIRE_UP_CALLS } from '@substrat-run/contracts/wire-up-calls';
import { wireUploadSettings, WIRE_UNSIGNED_ROUTES } from '@substrat-run/contracts/wire-signing';
import { READ_SIGNALS_BINDING, type HostAdmin } from '@substrat-run/kernel';
import { wireCountsUnusable, wireCutoverHolds, wireScriptCutoverHolds, wireScriptWindow, wireCutoverTally, wireUnreadReason, wireCutoverWindowOf, wireCutoverWindowText, WIRE_CUTOVER_WINDOW_HOURS_MAX, WIRE_DOWN_CHANNEL_HOLDS, type WireCounts, type WireDownChannelReading } from './wire-down-channel.js';
import { WireFleetTooLarge, type WireFleetScripts } from './wire-faults.js';
import { wireSettingsRefusal, wireUploadGiven, type WireUploadSettings } from './wire-upload.js';
import { carriesAlready, wireAuthRecordsOf, wireInventory, wireInventoryPass, type InventoryScript, type WireWalkCursor } from './wire-walk.js';

/** A report page covers this many scripts when it names no limit. */
export const WIRE_READINESS_LIMIT_DEFAULT = 25;
/** A report page covers at most this many scripts. */
export const WIRE_READINESS_LIMIT_MAX = 50;

/**
 * How a page's settings reads (`bindings: true`) are bounded. `reads`: how many are in flight at once,
 * few because the provider's API allowance is shared with deploys. `readMs`: how long one may take
 * before its script is listed as unknown. `pageMs`: how long after the request began a page still takes
 * another script; past it the page ends and answers `next`, having taken at least `reads` scripts.
 */
export interface WireReadinessBounds {
  readonly reads: number;
  readonly readMs: number;
  readonly pageMs: number;
}
export const WIRE_READINESS_BOUNDS: WireReadinessBounds = { reads: 5, readMs: 10_000, pageMs: 50_000 };
/**
 * The most walk passes the report reads to find the last confirming walk; a walk longer than that is
 * unknown. Dry runs are not among them (K-70: the record keeps none).
 */
export const WIRE_CONFIRM_ROWS_MAX = 200;

/** What every report says first. */
export const WIRE_READINESS_ADVISORY =
  'the signed-only gate is enforced: an upload and the fleet walk give signed-only only while WIRE_DOWN_CHANNEL asks for it, the gate holds, the script can serve it and its own counts hold nothing against it (follow-on 7); a key drop and the withdrawal of the shared credential are advisory: no tooling enforces them yet';

/** What every report says second: when its answer holds. */
export const WIRE_READINESS_AS_OF =
  'the answer is as of each record’s recorded time, not live: run the confirming pass immediately before any flip or drop, and run the report after it';

export type WireGate = 'signed-only' | 'key-drop' | 'credential-withdrawal' | 'version-2';

/** One thing that blocks a gate. */
export interface WireBlocker {
  /**
   * `standing`: by design, until a later step answers it. `settings`: the control plane's own wire
   * settings. `confirmation`: the last confirming walk. `counters`: the cutover counts (RFC §8).
   * `script`: one script, named.
   */
  readonly kind: 'standing' | 'settings' | 'confirmation' | 'counters' | 'script';
  readonly deploymentRef?: string;
  readonly vertical?: string;
  readonly reason: string;
}

/** What the last confirming walk proves: when it began, or why it proves nothing. */
export type WireConfirmation =
  | { readonly status: 'confirmed'; readonly startedAt: string; readonly passes: number }
  | { readonly status: 'unknown'; readonly reason: string };

/** One script, as the records say. */
export interface WireReadinessScript {
  readonly deploymentRef: string;
  readonly vertical: string;
  readonly versionId: string | null;
  readonly kind: 'serving' | 'version';
  /**
   * `unknown`: no record, held by the walk, or unverified by it. `verifies`: its record says it carries
   * the platform's entry and was given lists. `not-verifying`: its record says it verifies nothing
   * (no entry, or no lists).
   */
  readonly status: 'unknown' | 'verifies' | 'not-verifying';
  /** Its record's state, when it has a record. */
  readonly state?: WireAuthRecord['state'];
  /** Whether its record was written after the last confirming walk began; `null` when that is unknown. */
  readonly confirmed: boolean | null;
  /**
   * The up-calls its bundle can make with the shared credential (`WIRE_UP_CALLS`), as its record
   * states them. Absent when that is unknown: no record, or a record written before uploads read them.
   */
  readonly upCalls?: readonly WireUpCall[];
  /**
   * K-58 step 7: whether its record says the uploader gave its script values of its own (Q10) in place of
   * the shared credentials, so it neither presents nor accepts the shared ones. A flag only, never the
   * digest. Absent when that is unknown: no record, or one the walk holds or has not verified.
   */
  readonly perDeployment?: boolean;
  /**
   * D-91: the platform host build the script runs on and what the egress gate says of it (`gateHostState`), so
   * staff see which app must be pushed again before the gate is switched on or its lowest host raised. `version` is
   * null for a build this control plane has no row for. Absent for a script of the app's own, or with no record.
   */
  readonly platformHost?: { readonly version: string | null; readonly state: ReturnType<typeof gateHostState> };
  /**
   * K-78: whether the script's settings hold the plain-text `SUBSTRAT_READ_SIGNALS` binding the uploader
   * gives an app it binds signals for, judged by its name and type, never its value. Only on a page that
   * asked for the settings (`bindings: true`); absent there when they could not be read.
   */
  readonly readSignalsBound?: boolean;
  /** Why `readSignalsBound` is absent on a page that asked for the settings. */
  readonly readSignalsUnread?: string;
  /**
   * #3373: over the cutover window, the requests the router dispatched to it and the `wire` lines its
   * entry wrote. Present only for a script compared: one whose record says it verifies in `dual` or
   * `signed-only`, on a page whose per-deployment counts were read whole.
   */
  readonly traffic?: { readonly routed: number; readonly judged: number };
  /**
   * K-58 step 7 (W3): over the cutover window, the up-calls that arrived on the shared credential from
   * a public origin and named a scope this script serves, by family (a path no family lists, by its
   * path). Present only on a page whose up-call counts were read whole and unsampled; `{}` is none.
   */
  readonly upCallsArrived?: Readonly<Record<string, number>>;
  /**
   * The same over the calls let in on a value of the script's own (Q10), which hold no withdrawal of the
   * shared credential and so block nothing here. They say a route is still called: a route the shared
   * credential no longer reaches can go only when these are none as well. Calls let in on the gateway's
   * proof (`admitted: 'proof'`) are in neither list, so for a route that takes the proof (the synchronous
   * reads, `social-relay/self`, the source-item routes) two empty lists do not say it is uncalled.
   */
  readonly upCallsOnOwnValue?: Readonly<Record<string, number>>;
}

/** K-58 step 7 (W3): up-calls from a public origin on the shared credential, or on the script's own value, for one script and one path. */
export interface WireUpCallCountRow {
  readonly deploymentRef: string;
  readonly path: string;
  readonly count: number;
  /** Let in on a value of the script's own (Q10), not on the shared credential. */
  readonly ownValue?: true;
}

/** K-58 step 7 (W3): the up-call counts for the scripts asked about, over a window, and the fleet's unattributed ones. */
export interface WireUpCallCounts {
  readonly since: string;
  readonly until: string;
  readonly rows: readonly WireUpCallCountRow[];
  /** Up-calls on the credential from a public origin, fleet-wide, whose scope no script was found serving. */
  readonly unattributed: number;
  readonly sampled: boolean;
  readonly complete: boolean;
}

/** Reads the up-call counts of the scripts named, over a window. */
export type WireUpCallCountsReader = (input: { readonly since: string; readonly until: string; readonly deploymentRefs: readonly string[] }) => Promise<WireUpCallCounts>;

/** The up-call counts of the scripts named, over the cutover window (`hours`) ending at `now`, or why they could not be read. Never throws. */
export async function readWireUpCallCounts(
  reader: WireUpCallCountsReader | undefined,
  deploymentRefs: readonly string[],
  now: Date,
  hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX,
): Promise<WireUpCallCounts | { readonly unread: string }> {
  if (!reader) return { unread: WIRE_READINESS_REASONS.upCallsNoReader };
  const until = now.toISOString();
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  try {
    return await reader({ since, until, deploymentRefs });
  } catch (error) {
    // The log store's own text is not echoed: it is not ours to vouch for.
    return { unread: wireUnreadReason(WIRE_READINESS_REASONS.upCallsUnread, error) };
  }
}

/**
 * Over a window, the relay calls the control plane let in with no proven caller (`up-call` lines with
 * `proven: false`, any origin), by route path and by the app and script serving the scope each named;
 * `vertical` and `deploymentRef` are `null` for those that named a scope no app was found serving, or
 * that were not attributed (the platform's own call over a binding). What `RELAY_REQUIRE_CALLER` would
 * refuse on a route it named.
 */
export interface RelayUnprovenCounts {
  readonly since: string;
  readonly until: string;
  readonly rows: readonly { readonly path: string; readonly vertical: string | null; readonly deploymentRef: string | null; readonly count: number }[];
  readonly sampled: boolean;
  readonly complete: boolean;
}

/** The unproven relay calls of this environment's own scripts, and how many named a script of no fleet of its own. */
export interface RelayUnprovenFleetCounts extends RelayUnprovenCounts {
  /** Lines naming a script that is not this environment's own: counted here, never in the rows. */
  readonly notThisFleet: number;
}

/** Reads the unproven relay calls over a window. */
export type RelayUnprovenCountsReader = (window: { readonly since: string; readonly until: string }) => Promise<RelayUnprovenCounts>;

/**
 * The unproven relay calls over the cutover window (`hours`) ending at `now`, or why they could not be read. Never throws.
 * `fleet` lists this environment's own scripts: a line naming any other script is counted in `notThisFleet`, and a
 * line naming none stays in the rows, unattributed.
 */
export async function readRelayUnprovenCounts(
  reader: RelayUnprovenCountsReader | undefined,
  now: Date,
  hours: number,
  fleet: WireFleetScripts,
): Promise<RelayUnprovenFleetCounts | { readonly unread: string }> {
  if (!reader) return { unread: WIRE_READINESS_REASONS.relayUnprovenNoReader };
  const until = now.toISOString();
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  let read: RelayUnprovenCounts;
  try {
    read = await reader({ since, until });
  } catch (error) {
    // The log store's own text is not echoed: it is not ours to vouch for.
    return { unread: wireUnreadReason(WIRE_READINESS_REASONS.relayUnprovenUnread, error) };
  }
  let own: ReadonlySet<string>;
  try {
    own = await fleet();
  } catch (error) {
    return { unread: error instanceof WireFleetTooLarge ? WIRE_READINESS_REASONS.relayUnprovenFleetTooLarge : WIRE_READINESS_REASONS.relayUnprovenFleetUnread };
  }
  const rows = read.rows.filter((r) => r.deploymentRef === null || own.has(r.deploymentRef));
  const notThisFleet = read.rows.reduce((n, r) => (r.deploymentRef !== null && !own.has(r.deploymentRef) && Number.isFinite(r.count) && r.count > 0 ? n + r.count : n), 0);
  return { ...read, rows, notThisFleet };
}

/**
 * What the control plane's `RELAY_REQUIRE_CALLER` covers, as it reads it: whether every route that
 * checks its caller is held, the routes a list names, and how many entries of the list name no route.
 * Never the value itself, which may be held as a secret.
 */
export interface RelayCallerSetting {
  readonly all: boolean;
  readonly routes: readonly string[];
  readonly unknown: number;
}

/** The control plane's reading of `RELAY_REQUIRE_CALLER`, and whether it refuses an unproven call to a route. */
export interface RelayCallerCoverage {
  readonly setting: RelayCallerSetting;
  covers(path: string): boolean;
}

/**
 * The readiness report's first page: what `RELAY_REQUIRE_CALLER` covers now, and per relay route the
 * unproven calls that arrived over the window, by app, with whether the setting refuses them already.
 * Shown, never judged: it blocks no gate.
 */
export interface RelayCallerReport {
  readonly setting: RelayCallerSetting | { readonly unread: string };
  readonly unproven:
    | {
        readonly since: string;
        readonly until: string;
        readonly sampled: boolean;
        readonly complete: boolean;
        /** What the figure cannot say, in words: sampled or incomplete counts, and lines from before routes were named by their match. */
        readonly notes: readonly string[];
        /** Lines naming a script that is not this environment's own, left out of the routes. */
        readonly notThisFleet: number;
        readonly routes: readonly {
          readonly path: string;
          /** Whether the setting refuses an unproven call to it now; `null` when the setting is unread. */
          readonly required: boolean | null;
          readonly count: number;
          /** By the app serving the named scope. */
          readonly apps: Readonly<Record<string, number>>;
          /** Those that named a scope no app was found serving, or that were not attributed: they name no script, so no fleet's own is told from another's. */
          readonly unattributed: number;
        }[];
      }
    | { readonly unread: string };
}

/** The relay caller part of the report, from the setting the control plane reads and the counts read. */
export function relayCallerReport(coverage: RelayCallerCoverage | undefined, counts: RelayUnprovenFleetCounts | { readonly unread: string }): RelayCallerReport {
  const setting = coverage ? coverage.setting : { unread: WIRE_READINESS_REASONS.relayCallerSettingUnread };
  if ('unread' in counts) return { setting, unproven: counts };
  const byPath = new Map<string, { count: number; apps: Record<string, number>; unattributed: number }>();
  for (const row of counts.rows) {
    if (!Number.isFinite(row.count) || row.count <= 0) continue;
    const route = byPath.get(row.path) ?? { count: 0, apps: {}, unattributed: 0 };
    route.count += row.count;
    if (row.vertical === null) route.unattributed += row.count;
    else route.apps[row.vertical] = (route.apps[row.vertical] ?? 0) + row.count;
    byPath.set(row.path, route);
  }
  const routes = [...byPath.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, route]) => ({ path, required: coverage ? coverage.covers(path) : null, ...route }));
  const notes = [
    ...(counts.sampled ? [WIRE_READINESS_REASONS.relayUnprovenSampled] : []),
    ...(counts.complete ? [] : [WIRE_READINESS_REASONS.relayUnprovenIncomplete]),
    WIRE_READINESS_REASONS.relayUnprovenSpelling,
  ];
  return {
    setting,
    unproven: { since: counts.since, until: counts.until, sampled: counts.sampled, complete: counts.complete, notes, notThisFleet: counts.notThisFleet, routes },
  };
}

/** The family a route path belongs to (`WIRE_UP_CALLS`), or the path itself for one no family lists. */
const FAMILY_OF: ReadonlyMap<string, string> = new Map(Object.entries(WIRE_UP_CALLS).flatMap(([family, paths]) => (paths as readonly string[]).map((p) => [p, family] as const)));

/** #3373: one deployment over a window: the requests the router dispatched to it, and the `wire` lines its entry wrote. */
export interface WireDeploymentCountRow {
  readonly deploymentRef: string;
  readonly routed: number;
  readonly judged: number;
}

/** #3373: the per-deployment counts for the scripts asked about, over a window. */
export interface WireDeploymentCounts {
  readonly since: string;
  readonly until: string;
  readonly rows: readonly WireDeploymentCountRow[];
  /** Whether a count is an estimate from sampled lines. */
  readonly sampled: boolean;
  /** Whether the answer holds every group, rather than the first page of them. */
  readonly complete: boolean;
}

/** Reads the per-deployment counts of the scripts named, over a window. */
export type WireDeploymentCountsReader = (input: { readonly since: string; readonly until: string; readonly deploymentRefs: readonly string[] }) => Promise<WireDeploymentCounts>;

/** The per-deployment counts of the scripts named, over the cutover window (`hours`) ending at `now`, or why they could not be read. Never throws. */
export async function readWireDeploymentCounts(
  reader: WireDeploymentCountsReader | undefined,
  deploymentRefs: readonly string[],
  now: Date,
  hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX,
): Promise<WireDeploymentCounts | { readonly unread: string }> {
  if (!reader) return { unread: WIRE_READINESS_REASONS.trafficNoReader };
  const until = now.toISOString();
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  try {
    return await reader({ since, until, deploymentRefs });
  } catch (error) {
    // The log store's own text is not echoed: it is not ours to vouch for.
    return { unread: wireUnreadReason(WIRE_READINESS_REASONS.trafficUnread, error) };
  }
}

/** The key a person asks to drop, and when the control plane's list stopped naming it. */
export interface WireKeyDrop {
  readonly issuer: 'router' | 'platform';
  readonly kid: string;
  readonly since: string;
}

export interface WireReadinessReport {
  readonly advisory: string;
  readonly asOf: string;
  readonly from: string | null;
  /** Where the next page starts, `null` at the end of the fleet. A gate is clear only when every page, from the start, shows it clear. */
  readonly next: string | null;
  readonly confirmation: WireConfirmation;
  /**
   * The flip (follow-on 7): what `WIRE_DOWN_CHANNEL` asks for, whether an applied walk admitted it,
   * and what an upload or a walk would give now (`held` names why not `signed-only`, when it was asked).
   */
  readonly downChannel?: { readonly asked: WireDownChannelReading['asked']; readonly admitted: boolean; readonly give: 'dual' | 'signed-only'; readonly held: readonly string[] };
  /** The cutover counts this page judged (RFC §8), or why they could not be read. */
  readonly counts?: WireDownChannelReading['counts'];
  /**
   * #3373: the per-deployment counts this page compared, or why they could not be read. Absent when
   * the page holds no script to compare.
   */
  readonly traffic?:
    | { readonly since: string; readonly until: string; readonly sampled: boolean; readonly complete: boolean }
    | { readonly unread: string };
  /** K-58 step 7 (W3): the window the page's up-call counts were read over, or why they were not. */
  readonly upCallCounts?:
    | { readonly since: string; readonly until: string; readonly unattributed: number; readonly sampled: boolean; readonly complete: boolean }
    | { readonly unread: string };
  /** The key drop asked about, echoed: its issuer and `since`. */
  readonly keyDrop?: { readonly issuer: WireKeyDrop['issuer']; readonly since: string };
  /** The relay caller requirement and the unproven relay calls (`relayCallerReport`), on the first page only. */
  readonly relayCaller?: RelayCallerReport;
  readonly scripts: readonly WireReadinessScript[];
  /**
   * K-58 step 7: of this page's scripts, how many hold values of their own (`perDeployment` true), how many
   * the shared credentials (false), and how many are unknown (absent). Per page, like everything here: the
   * fleet's is the sum over every page from the start.
   */
  readonly perDeployment: { readonly holding: number; readonly shared: number; readonly unknown: number };
  /**
   * K-78: of this page's scripts, how many hold the read-signals binding, how many do not and how many
   * could not be read, and how many settings reads the page made (one per script, so at most the page's
   * limit). Only on a page that asked (`bindings: true`).
   */
  readonly readSignals?: { readonly bound: number; readonly unbound: number; readonly unknown: number; readonly reads: number };
  readonly blockers: {
    readonly signedOnly: readonly WireBlocker[];
    readonly keyDrop?: readonly WireBlocker[];
    readonly credentialWithdrawal: readonly WireBlocker[];
    /**
     * What blocks the signers sending version 2 (K-66, #3373): every script whose record says its
     * entry verifies version 1 only, every script whose record is unknown or not confirmed, and an
     * unknown confirming walk. A script uploaded without the entry verifies nothing and is not listed.
     * Advisory like the rest, and per page: `wireVersion2Preflight` folds a whole walk of pages into
     * one fail-closed answer. Since W9 both signers send only version 2, so a listed script refuses every
     * signed call a W9 build sends it; nothing here holds that deploy back.
     */
    readonly version2: readonly WireBlocker[];
    /**
     * What blocks the router naming the caller on a route the internal MCP line delivers (K-66 amended,
     * #4149, #4159; every delivery since W9): everything that blocks version 2, since the row is a
     * version 2 row, and every script whose record does not say its entry admits the row. An entry built
     * before the amendment verifies version 2 and refuses that row as `caller`, which fails the delivery.
     * Every script is listed, not only those an MCP line reaches, since no record says which are.
     */
    readonly mcpLineCaller: readonly WireBlocker[];
  };
}

/** The fixed sentences, in one place, so every copy reads the same. */
export const WIRE_READINESS_REASONS = {
  settingsSlow: 'its settings were not answered within the time a page gives one read',
  settingsUnread: 'its settings could not be read',
  countsNotAsked: 'the cutover counts were not read: the request left them out, so no gate is clear',
  noNonceStore:
    'its record does not say its bundle carries the nonce store, so in signed-only it would answer every signed call that changes state with a fault: push it again on a release whose scope host keeps nonces, or leave it in dual if it registers no host to keep them',
  notSignedOnly: 'the down-channel is not signed-only: WIRE_DOWN_CHANNEL does not ask for it, or no applied fleet walk has given it',
  stillDual: 'the down-channel is signed-only, and it is still dual, so the legacy credential still admits a call down to it: walk the fleet, or push it again if its bundle cannot serve signed-only',
  upCalls: 'its bundle can make up-calls with the shared credential, so it needs the credential until it is pushed again on a release that makes none of them, or until Q10’s values reach it',
  upCallsUnknown: 'its record was written before uploads read which up-calls a bundle can make, so whether it still makes one with the shared credential is unknown: push it again',
  noRecord: 'it has no capability record, so what it carries is unknown',
  held: 'the fleet walk holds it, so its record states what was last known, not what it runs: look at it, then release it or push it again',
  unverified: 'the fleet walk found it with no record and could not verify it, so what it carries is unknown',
  noEntry: 'it was uploaded without the platform entry, so it verifies nothing: it is ready once pushed again',
  noLists: 'it was given no key lists, so it is legacy-only',
  stale: 'it does not carry the key lists, audience and state the control plane gives now: walk the fleet',
  noRouterStandby: 'its router key list holds no standby key beside the key in use',
  noPlatformStandby: 'its platform key list holds no standby key beside the key in use',
  unconfirmed: 'its record was written before the last confirming walk began, so it is not trusted as current',
  confirmationUnknown: 'the last confirming walk is unknown, so no record is trusted as current',
  confirmedBeforeSince: 'the last confirming walk began before the key left the list, so it does not show the key gone',
  stillListed: 'the control plane still lists the key',
  listWouldEmpty: 'the key is the only one its issuer lists',
  stillTrusted: 'it still trusts the key',
  lacksKeyInUse: 'it does not carry every key its issuer lists now',
  versionOneOnly: 'its entry verifies version 1 only, and refuses a version 2 envelope as malformed: push it again, since a fleet walk changes no code and records the same entry',
  noMcpLineCaller:
    'its record does not say its entry admits the caller row of a route the MCP line delivers, so it refuses that delivery as caller once the router names it: push it again, since a fleet walk changes no code and records the same entry',
  noStreamMarker:
    'its record does not say its entry verifies the stream marker, so it refuses the signed streamed attachment upload as malformed, which in signed-only fails every streamed connector upload into it: push it again, since a fleet walk changes no code and records the same entry',
  unjudged:
    'the router dispatched requests to it and its entry wrote no wire line for any of them, though an entry writes one for every request it judges: most likely its default export has no fetch, which the entry hands on ungated, so no envelope is checked and the legacy credential still serves it: push it again with a default export that has fetch',
  upCallsNoReader: 'this control plane reads no up-call lines, so whether up-calls still arrive on the shared credential is unknown',
  upCallsUnread: 'the up-call counts could not be read',
  upCallsIncomplete: 'the up-call counts do not hold every script of this page',
  upCallsSampled: 'the up-call counts are estimated from sampled lines, so a zero may hide a call',
  upCallsArrived: 'up-calls arrived for it on the shared credential',
  upCallsUnattributed: 'up-calls arrived on the shared credential naming a scope no script was found serving',
  relayUnprovenNoReader: 'this control plane reads no up-call lines, so the relay calls that arrived with no proven caller are unknown',
  relayUnprovenUnread: 'the counts of relay calls with no proven caller could not be read',
  relayUnprovenFleetTooLarge: 'the unproven relay calls were not counted: the fleet is larger than one request lists',
  relayUnprovenFleetUnread: 'the unproven relay calls could not be read: this fleet\'s scripts could not be listed to tell its lines from others\'',
  relayCallerSettingUnread: 'this control plane does not say what its relay caller requirement covers',
  relayUnprovenSampled: 'the unproven relay call counts are estimated from sampled lines, so a route showing none may have had some',
  relayUnprovenIncomplete: 'the unproven relay call counts do not hold every route and app: the log store answered its first page of groups only',
  relayUnprovenSpelling:
    'a line written before the control plane named each relay route by its matched route carries the path as the request spelled it, which may be counted under that spelling instead of the route: read a window that starts after that release',
  trafficNoReader: 'this control plane reads no per-deployment counts, so a version whose entry wrote nothing where the router routed traffic cannot be named',
  trafficUnread: 'the per-deployment counts could not be read',
  trafficIncomplete: 'the per-deployment counts do not hold every script of this page',
  trafficSampled: 'the per-deployment counts are estimated from sampled lines, so an entry’s few lines may be missing and no script is named on them',
} as const;

const R = WIRE_READINESS_REASONS;

/** The walk row's fields the report reads; any other shape is a row it cannot read. */
const walkRow = z.object({
  apply: z.boolean(),
  confirm: z.boolean(),
  startedAt: instant.optional(),
  from: z.string().nullable(),
  next: z.string().nullable(),
  error: z.string().optional(),
  refused: z.string().optional(),
});

/**
 * What the last confirming walk proves, from the walk's passes, newest first (at most
 * `WIRE_CONFIRM_ROWS_MAX`, plus one more to tell a full read from a cut one). Fails closed: confirmed
 * only when the newest APPLIED pass is a confirming one that reached the end of the fleet, and the
 * applied passes before it, one after another with no other applied pass between, are confirming ones
 * chained back to the start of the fleet (each pass's `from` the `next` of the pass before), none of
 * them refused or ended in an error, each with its start time. Anything else is `unknown`, with why:
 * no such walk, a gap in the chain, a refused or failed pass in it, a row it cannot read, or a chain
 * that runs past the rows read.
 */
export function wireConfirmation(rows: readonly Pick<AdminLogEntry, 'after'>[]): WireConfirmation {
  const unknown = (reason: string): WireConfirmation => ({ status: 'unknown', reason });
  const read = rows.slice(0, WIRE_CONFIRM_ROWS_MAX);
  const parsed: z.infer<typeof walkRow>[] = [];
  for (const row of read) {
    const p = walkRow.safeParse(row.after);
    if (!p.success) return unknown('a fleet walk row could not be read');
    parsed.push(p.data);
  }
  const applied = parsed.filter((p) => p.apply);
  if (applied.length === 0) {
    return unknown(rows.length > read.length ? 'no applied walk is among the rows read' : 'no applied confirming walk is recorded');
  }
  let expected: string | null = null;
  for (let i = 0; i < applied.length; i++) {
    const p = applied[i]!;
    if (!p.confirm) {
      return unknown(i === 0 ? 'the last applied walk was not a confirming one' : 'an applied walk that was not confirming ran inside the last confirming walk');
    }
    if (p.refused !== undefined || p.error !== undefined) return unknown('a pass of the last confirming walk was refused or ended in an error');
    if (p.next !== expected) return unknown(i === 0 ? 'the last confirming walk did not reach the end of the fleet' : 'the last confirming walk has a gap between its passes');
    if (p.startedAt === undefined) return unknown('a pass of the last confirming walk does not record when it began');
    if (p.from === null) return { status: 'confirmed', startedAt: p.startedAt, passes: i + 1 };
    expected = p.from;
  }
  return unknown(rows.length > read.length ? 'the last confirming walk runs past the rows read' : 'the last confirming walk does not reach back to the start of the fleet');
}

/** `since` as a person gives it: an instant, not in the future. A fixed sentence when it is not. */
export function wireKeyDropSince(since: unknown, now: Date): string | { readonly refused: string } {
  if (since === undefined || since === null || since === '') return { refused: 'a key drop names since: when the control plane’s list stopped naming the key' };
  const parsed = instant.safeParse(since);
  if (!parsed.success) return { refused: 'since is an ISO 8601 instant' };
  if (Date.parse(parsed.data) > now.getTime()) return { refused: 'since is not in the future' };
  return parsed.data;
}

/** The key ids each issuer's list names now, or `null` when the lists do not load. */
async function listedKids(settings: WireUploadSettings | undefined): Promise<{ router: readonly string[]; platform: readonly string[] } | null> {
  try {
    const given = await wireUploadSettings({ routerKeys: settings?.routerKeys ?? '', platformKeys: settings?.platformKeys ?? '', audience: 'wire-settings-check' });
    return { router: given.routerKids, platform: given.platformKids };
  } catch {
    return null;
  }
}

const unknownReason = (record: DeploymentWireAuth | undefined): string | null =>
  !record ? R.noRecord : record.record.walkHold !== undefined ? R.held : record.record.withheld === 'unverified' ? R.unverified : null;

/** One page of the report. Reads only; never throws for one script, only for a directory read that fails. */
export async function wireReadinessReport(
  deps: {
    readonly admin: HostAdmin;
    readonly actor: PlatformActorId;
    readonly settings: WireUploadSettings | undefined;
    /** The flip's reading for this page (`wireDownChannelFor`); absent, a script is judged as given `dual`. */
    readonly downChannel?: WireDownChannelReading;
    /** The cutover counts (`readWireCounts`); absent, the counts read as unread, and hold the flip. */
    readonly counts?: WireCounts | { readonly unread: string };
    /**
     * #3373: the per-deployment counts of the scripts named (`readWireDeploymentCounts`), asked once
     * per page; absent, they read as unread, and hold `signed-only`.
     */
    readonly traffic?: (deploymentRefs: readonly string[]) => Promise<WireDeploymentCounts | { readonly unread: string }>;
    /**
     * K-58 step 7 (W3): the up-calls on the shared credential for the scripts named
     * (`readWireUpCallCounts`), asked once per page; absent, they read as unread, and hold the withdrawal.
     */
    readonly upCalls?: (deploymentRefs: readonly string[]) => Promise<WireUpCallCounts | { readonly unread: string }>;
    /**
     * K-78: a script's bindings, names and types only, from the namespace's script-settings endpoint
     * (`WireSettingsApi.read`). Called once per script of the page, and only when the input asks for it.
     * `signal` aborts at `bounds.readMs`.
     */
    readonly readBindings?: (script: string, signal: AbortSignal) => Promise<readonly { readonly type: string; readonly name: string }[]>;
    /** Replaces the parts of `WIRE_READINESS_BOUNDS` it names. */
    readonly bounds?: Partial<WireReadinessBounds>;
  },
  input: {
    readonly cursor: WireWalkCursor | null;
    readonly from: string | null;
    readonly limit: number;
    readonly keyDrop?: WireKeyDrop;
    /** K-78: read each script's settings to say whether signals for reads are bound on it. */
    readonly bindings?: boolean;
    /** When the request began (epoch ms), which `bounds.pageMs` counts from; absent, now. */
    readonly startedAt?: number;
    /** The caller left the cutover counts out (`counts: false`): `deps.counts` says so, and every gate is blocked on it. */
    readonly countsLeftOut?: boolean;
  },
): Promise<WireReadinessReport> {
  const { admin, actor, settings } = deps;
  const bounds = { ...WIRE_READINESS_BOUNDS, ...deps.bounds };
  const deadline = (input.startedAt ?? Date.now()) + bounds.pageMs;
  const confirmation: WireConfirmation = admin.wireWalkPasses
    ? wireConfirmation(await admin.wireWalkPasses(actor, WIRE_CONFIRM_ROWS_MAX + 1))
    : { status: 'unknown', reason: 'this control plane keeps no record of the fleet walk' };
  const refused = await wireSettingsRefusal(settings);
  const kids = await listedKids(settings);

  /** What blocks the credential's withdrawal alone, script by script: the up-calls each can make, or made. */
  const upCallBlockers: WireBlocker[] = [];
  /** Each judged script's up-call families as its record states them, read beside the arrivals after the page. */
  const upCallTexts = new Map<string, { readonly perDeployment: boolean; readonly upCalls: readonly WireUpCall[] | undefined }>();
  const signedOnly: WireBlocker[] = [
    ...WIRE_UNSIGNED_ROUTES.map((r) => ({ kind: 'standing' as const, reason: `${r.method} ${r.path}: ${r.reason}` })),
  ];
  // RFC §8: the counts, judged as the flip's gate judges them: what holds the fleet here, until a walk
  // admitted the flip; what a script's own lines hold on that script, below.
  const counts = deps.counts ?? { unread: WIRE_DOWN_CHANNEL_HOLDS.noReader };
  // The window the counts were read over (`WIRE_CUTOVER_WINDOW_HOURS`); a refused setting holds the flip.
  const cutover = wireCutoverWindowOf(settings?.cutoverWindowHours);
  if (cutover.refused && !deps.downChannel?.admitted) signedOnly.push({ kind: 'settings', reason: cutover.refused });
  // Left out is blocked below whether or not a walk admitted the flip, and named once.
  if (!deps.downChannel?.admitted && !input.countsLeftOut) for (const reason of wireCutoverHolds(counts)) signedOnly.push({ kind: 'counters', reason });
  /**
   * What blocks the withdrawal alone on the down-channel: the down-channel not flipped, fleet-wide; once
   * a walk flipped it, each script still `dual`, by name.
   */
  const flipped = deps.downChannel?.asked === 'signed-only' && deps.downChannel.admitted;
  const notSignedOnly: WireBlocker[] = flipped ? [] : [{ kind: 'settings', reason: R.notSignedOnly }];
  const drop: WireBlocker[] | undefined = input.keyDrop ? [] : undefined;
  /** What blocks version 2: only what the records say about each entry, and whether they are current. */
  const version2: WireBlocker[] = [];
  /** What blocks the MCP line's caller row beyond version 2 itself: each entry built before it. */
  const mcpLineOnly: WireBlocker[] = [];
  // An answer without the counts reads as ready for no gate (`withdrawal` and the MCP line take these up).
  if (input.countsLeftOut) {
    const blocker: WireBlocker = { kind: 'counters', reason: R.countsNotAsked };
    signedOnly.push(blocker);
    drop?.push(blocker);
    version2.push(blocker);
  }
  const settingsBlocker: WireBlocker | null = refused ? { kind: 'settings', reason: `the control plane’s wire settings are refused (${refused.withheld}): ${refused.reason}` } : null;
  if (settingsBlocker) {
    signedOnly.push(settingsBlocker);
    drop?.push(settingsBlocker);
  } else {
    // Only while the settings are usable: a refusal is the fix to make first. No list at all gives no deployment any.
    if (!kids) signedOnly.push({ kind: 'settings', reason: WIRE_DOWN_CHANNEL_HOLDS.listsUnloaded });
    // RFC §6: a standby key listed beside the key in use, before any environment goes signed-only.
    if (kids && kids.router.length < 2) signedOnly.push({ kind: 'settings', reason: WIRE_DOWN_CHANNEL_HOLDS.noRouterStandby });
    if (kids && kids.platform.length < 2) signedOnly.push({ kind: 'settings', reason: WIRE_DOWN_CHANNEL_HOLDS.noPlatformStandby });
  }
  if (confirmation.status === 'unknown') {
    const blocker: WireBlocker = { kind: 'confirmation', reason: `${R.confirmationUnknown}: ${confirmation.reason}` };
    signedOnly.push(blocker);
    drop?.push(blocker);
    version2.push(blocker);
  }
  const keyDrop = input.keyDrop;
  if (keyDrop && drop) {
    const listed = kids?.[keyDrop.issuer] ?? null;
    if (listed === null) {
      if (!settingsBlocker) drop.push({ kind: 'settings', reason: 'the control plane’s key lists do not load' });
    } else {
      if (listed.includes(keyDrop.kid)) drop.push({ kind: 'settings', reason: R.stillListed });
      if (listed.every((k) => k === keyDrop.kid)) drop.push({ kind: 'settings', reason: R.listWouldEmpty });
    }
    if (confirmation.status === 'confirmed' && Date.parse(confirmation.startedAt) < Date.parse(keyDrop.since)) {
      drop.push({ kind: 'confirmation', reason: R.confirmedBeforeSince });
    }
  }

  let records: { vertical: string; held: Map<string, DeploymentWireAuth> } | null = null;
  const recordOf = async (script: InventoryScript) => {
    if (records?.vertical !== script.vertical) records = { vertical: script.vertical, held: await wireAuthRecordsOf(admin, actor, script.vertical) };
    return records.held.get(script.deploymentRef);
  };

  const windowOf = wireScriptWindow(admin, actor, counts, cutover.hours);
  const judge = async (script: InventoryScript): Promise<WireReadinessScript> => {
    const stored = await recordOf(script);
    const named = (reason: string): WireBlocker => ({ kind: 'script', deploymentRef: script.deploymentRef, vertical: script.vertical, reason });
    const digest = stored?.record.platformHost?.digest;
    const host = digest === undefined ? {} : { platformHost: { version: PLATFORM_HOST_BUILDS.find((b) => b.digest === digest)?.version ?? null, state: gateHostState(digest) } };
    const base = { deploymentRef: script.deploymentRef, vertical: script.vertical, versionId: script.versionId, kind: script.kind, ...host };
    const unknown = unknownReason(stored);
    if (unknown !== null || !stored) {
      const blocker = named(unknown ?? R.noRecord);
      signedOnly.push(blocker);
      drop?.push(blocker);
      version2.push(blocker);
      return { ...base, status: 'unknown', ...(stored ? { state: stored.record.state } : {}), confirmed: null };
    }
    const record = stored.record;
    const confirmed = confirmation.status === 'confirmed' ? Date.parse(stored.recordedAt) >= Date.parse(confirmation.startedAt) : null;
    const verifies = record.envelope !== null && record.withheld === null;
    // RFC §7's first test for the withdrawal: step 6 is complete for it. Unknown is never read as none.
    // A script holding Q10's per-deployment values makes its up-calls with those, so they no longer
    // need the shared credential (#3374 decision (c)); its record says it, so nothing is inferred.
    upCallTexts.set(script.deploymentRef, { perDeployment: record.perDeployment !== undefined, upCalls: record.upCalls });
    if (record.envelope === 1) version2.push(named(R.versionOneOnly));
    // #4159: the MCP line's caller row, which only an entry built after the amendment admits.
    if (record.envelope === 2 && record.mcpLineCaller === undefined) mcpLineOnly.push(named(R.noMcpLineCaller));
    if (record.envelope === null) {
      signedOnly.push(named(R.noEntry));
    } else if (record.withheld !== null) {
      signedOnly.push(named(`${R.noLists} (${record.withheld})`));
    }
    // RFC §3.6, Q5: the streamed upload is signed with a stream marker, which only an entry that knows
    // it verifies. Per script, from its record: the standing blocker the unsigned route used to be.
    if (record.envelope !== null && record.streamMarker === undefined) signedOnly.push(named(R.noStreamMarker));
    // Follow-on 7: what the flip gives a script on its own bundle (`wireSignedOnlyHolds`), named here.
    if (record.envelope !== null && record.nonceStore === undefined) signedOnly.push(named(R.noNonceStore));
    // K-66: the signers send version 2, which an entry that verifies version 1 only refuses as malformed;
    // the shared credential is all that serves it, so the flip holds it (`wireSignedOnlyHolds`) and so does this.
    if (record.envelope === 1) signedOnly.push(named(R.versionOneOnly));
    // The cutover criterion over its own lines, as a walk judges it. Counts that judge nothing are named
    // once for the fleet until a walk admitted the flip, and after that on each script they still hold.
    const usable = wireCountsUnusable(counts).length === 0;
    const countHolds =
      record.state === 'signed-only'
        ? []
        : [...wireScriptCutoverHolds(counts, script, cutover.hours), ...(verifies && usable ? await windowOf(script) : [])];
    if (verifies && (flipped || usable)) for (const reason of countHolds) signedOnly.push(named(reason));
    // What a walk gives it now, judged on what its record says its bundle carries and on those counts.
    const given = await wireUploadGiven(
      settings,
      {
        vertical: script.vertical,
        deploymentRef: script.deploymentRef,
        entry: {
          envelope: record.envelope,
          entrySkipped: record.entrySkipped,
          ...(record.streamMarker !== undefined ? { streamMarker: record.streamMarker } : {}),
          ...(record.nonceStore !== undefined ? { nonceStore: record.nonceStore } : {}),
        },
      },
      deps.downChannel?.verdict,
      countHolds,
    );
    if (flipped && verifies && record.state !== 'signed-only') notSignedOnly.push(named(R.stillDual));
    if (verifies) {
      if (!carriesAlready(record, given.record)) signedOnly.push(named(R.stale));
      if (record.routerKids.length < 2) signedOnly.push(named(R.noRouterStandby));
      if (record.platformKids.length < 2) signedOnly.push(named(R.noPlatformStandby));
    }
    if (confirmed === false) {
      signedOnly.push(named(R.unconfirmed));
      drop?.push(named(R.unconfirmed));
      version2.push(named(R.unconfirmed));
    }
    if (keyDrop && drop) {
      const trusted = keyDrop.issuer === 'router' ? record.routerKids : record.platformKids;
      if (trusted.includes(keyDrop.kid)) drop.push(named(R.stillTrusted));
      const listed = kids?.[keyDrop.issuer];
      if (trusted.length > 0 && listed && listed.some((k) => k !== keyDrop.kid && !trusted.includes(k))) drop.push(named(R.lacksKeyInUse));
    }
    return {
      ...base,
      status: verifies ? 'verifies' : 'not-verifying',
      state: record.state,
      confirmed,
      ...(record.upCalls ? { upCalls: record.upCalls } : {}),
      perDeployment: record.perDeployment !== undefined,
    };
  };

  const scripts: WireReadinessScript[] = [];
  // K-78: each script's settings are read as the walk reaches it, `bounds.reads` at a time. A full pool
  // holds the walk, so the page's time runs out on the walk and every script it lists had its read.
  const readBindings = input.bindings ? deps.readBindings : undefined;
  const settingsRead: { bound?: boolean; unread?: string }[] = [];
  const inFlight = new Set<Promise<void>>();
  const readSettings = async (deploymentRef: string): Promise<(typeof settingsRead)[number]> => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<(typeof settingsRead)[number]>((resolve) => {
      timer = setTimeout(() => {
        // Resolved before the abort, so the reason is the time and not the read's own rejection.
        resolve({ unread: R.settingsSlow });
        abort.abort();
      }, bounds.readMs);
    });
    try {
      const read = readBindings!(deploymentRef, abort.signal).then((bindings) => ({
        bound: bindings.some((b) => b.type === 'plain_text' && b.name === READ_SIGNALS_BINDING),
      }));
      return await Promise.race([read, slow]);
    } catch {
      return { unread: R.settingsUnread };
    } finally {
      clearTimeout(timer);
    }
  };
  const judgeAndRead = async (script: InventoryScript): Promise<WireReadinessScript> => {
    const judged = await judge(script);
    if (readBindings) {
      while (inFlight.size >= bounds.reads) await Promise.race(inFlight);
      const at = scripts.length;
      const read: Promise<void> = readSettings(script.deploymentRef).then((answer) => {
        settingsRead[at] = answer;
        inFlight.delete(read);
      });
      inFlight.add(read);
    }
    return judged;
  };
  const next = await wireInventoryPass(
    wireInventory(admin, actor, input.cursor),
    input.limit,
    judgeAndRead,
    scripts,
    (handled) => handled >= bounds.reads && Date.now() >= deadline,
  );
  await Promise.all(inFlight);
  // #3373: the router's dispatches to each script that should be writing `wire` lines, beside the lines
  // its entry wrote. One the router reached whose entry wrote none is named: its entry gates nothing.
  const compared = scripts.flatMap((s, i) => (s.status === 'verifies' && (s.state === 'dual' || s.state === 'signed-only') ? [i] : []));
  let traffic: WireReadinessReport['traffic'];
  if (compared.length > 0) {
    const read = deps.traffic ? await deps.traffic(compared.map((i) => scripts[i]!.deploymentRef)) : { unread: R.trafficNoReader };
    if ('unread' in read) {
      traffic = read;
      signedOnly.push({ kind: 'counters', reason: read.unread });
    } else {
      traffic = { since: read.since, until: read.until, sampled: read.sampled, complete: read.complete };
      if (!read.complete) {
        signedOnly.push({ kind: 'counters', reason: R.trafficIncomplete });
      } else {
        // Sampled counts can miss an entry's few lines and read them as none: shown, never judged.
        if (read.sampled) signedOnly.push({ kind: 'counters', reason: R.trafficSampled });
        const rows = new Map(read.rows.map((r) => [r.deploymentRef, r]));
        for (const i of compared) {
          const script = scripts[i]!;
          const row = rows.get(script.deploymentRef);
          const routed = row && Number.isFinite(row.routed) && row.routed > 0 ? row.routed : 0;
          const judged = row && Number.isFinite(row.judged) && row.judged > 0 ? row.judged : 0;
          scripts[i] = { ...script, traffic: { routed, judged } };
          if (!read.sampled && routed > 0 && judged === 0) {
            signedOnly.push({
              kind: 'script',
              deploymentRef: script.deploymentRef,
              vertical: script.vertical,
              reason: `${R.unjudged} (${routed} routed in the last ${wireCutoverWindowText(cutover.hours)})`,
            });
          }
        }
      }
    }
  }
  // K-78: whether each script's settings hold the read-signals binding, read only when asked. A read
  // that fails or does not answer in time leaves that script unknown, with why.
  let readSignals: WireReadinessReport['readSignals'];
  if (readBindings) {
    for (let i = 0; i < scripts.length; i++) {
      const { bound, unread } = settingsRead[i]!;
      scripts[i] = { ...scripts[i]!, ...(unread === undefined ? { readSignalsBound: bound! } : { readSignalsUnread: unread }) };
    }
    readSignals = {
      bound: scripts.filter((s) => s.readSignalsBound === true).length,
      unbound: scripts.filter((s) => s.readSignalsBound === false).length,
      unknown: scripts.filter((s) => s.readSignalsBound === undefined).length,
      reads: settingsRead.length,
    };
  }
  // K-58 step 7 (W3): what arrived on the shared credential, beside what each record says can. The
  // text scan still blocks on its own; the arrivals say which of its families were called, and block a
  // script whose text no longer does. Unread, partial or sampled counts hold the withdrawal.
  let upCallCounts: WireReadinessReport['upCallCounts'];
  let arrivedOf: ((deploymentRef: string, ownValue: boolean) => Record<string, number>) | null = null;
  if (scripts.length > 0) {
    const read = deps.upCalls ? await deps.upCalls(scripts.map((s) => s.deploymentRef)) : { unread: R.upCallsNoReader };
    if ('unread' in read) {
      upCallCounts = read;
      upCallBlockers.push({ kind: 'counters', reason: read.unread });
    } else {
      upCallCounts = { since: read.since, until: read.until, unattributed: read.unattributed, sampled: read.sampled, complete: read.complete };
      if (!read.complete) upCallBlockers.push({ kind: 'counters', reason: R.upCallsIncomplete });
      else if (read.sampled) upCallBlockers.push({ kind: 'counters', reason: R.upCallsSampled });
      else {
        const shared = new Map<string, Record<string, number>>();
        const own = new Map<string, Record<string, number>>();
        for (const row of read.rows) {
          if (!Number.isFinite(row.count) || row.count <= 0) continue;
          const byScript = row.ownValue ? own : shared;
          const family = FAMILY_OF.get(row.path) ?? row.path;
          const arrived = byScript.get(row.deploymentRef) ?? {};
          arrived[family] = (arrived[family] ?? 0) + row.count;
          byScript.set(row.deploymentRef, arrived);
        }
        arrivedOf = (ref, ownValue) => (ownValue ? own : shared).get(ref) ?? {};
      }
      if (Number.isFinite(read.unattributed) && read.unattributed > 0) {
        upCallBlockers.push({ kind: 'counters', reason: `${R.upCallsUnattributed} (${read.unattributed} in the last ${wireCutoverWindowText(cutover.hours)})` });
      }
    }
  }
  for (let i = 0; i < scripts.length; i++) {
    const script = scripts[i]!;
    const text = upCallTexts.get(script.deploymentRef);
    const named = (reason: string): WireBlocker => ({ kind: 'script', deploymentRef: script.deploymentRef, vertical: script.vertical, reason });
    const arrived = arrivedOf?.(script.deploymentRef, false);
    if (arrived) scripts[i] = { ...script, upCallsArrived: arrived, upCallsOnOwnValue: arrivedOf!(script.deploymentRef, true) };
    const called = arrived ? Object.entries(arrived).map(([family, n]) => `${family} ${n}`) : [];
    const over = `in the last ${wireCutoverWindowText(cutover.hours)}`;
    // A script with no record is already named unknown, and blocks every gate on that.
    if (!text) continue;
    if (!text.perDeployment && text.upCalls === undefined) upCallBlockers.push(named(R.upCallsUnknown));
    else if (!text.perDeployment && text.upCalls && text.upCalls.length > 0) {
      const notCalled = arrived ? text.upCalls.filter((f) => !(f in arrived)) : [];
      const detail = [
        ...(called.length > 0 ? [`arrived ${over}: ${called.join(', ')}`] : []),
        ...(notCalled.length > 0 ? [`named, not called: ${notCalled.join(', ')}`] : []),
      ];
      upCallBlockers.push(named(`${R.upCalls} (${text.upCalls.join(', ')})${detail.length > 0 ? `; ${detail.join('; ')}` : ''}`));
    } else if (called.length > 0) {
      upCallBlockers.push(named(`${R.upCallsArrived} (${over}: ${called.join(', ')})`));
    }
  }
  // Everything that blocks signed-only but its standing blockers blocks the withdrawal too: a script
  // that does not carry and verify signed calls still needs the shared credential. Then every script
  // that is not signed-only yet, whose legacy credential still admits a call down to it; and every
  // script that can still make an up-call with the credential, or might: these are the versions that
  // hold step 7 back by name, a script with no record among them as unknown.
  const withdrawal: WireBlocker[] = [...signedOnly.filter((b) => b.kind !== 'standing'), ...notSignedOnly, ...upCallBlockers];
  const reading = deps.downChannel;
  return {
    advisory: WIRE_READINESS_ADVISORY,
    asOf: WIRE_READINESS_AS_OF,
    from: input.from,
    next,
    confirmation,
    ...(reading
      ? { downChannel: { asked: reading.asked, admitted: reading.admitted, give: reading.verdict.give, held: reading.verdict.give === 'dual' ? reading.verdict.held : [] } }
      : {}),
    counts: 'unread' in counts ? counts : { since: counts.since, until: counts.until, tally: wireCutoverTally(counts.rows), sampled: counts.sampled, complete: counts.complete },
    ...(traffic ? { traffic } : {}),
    ...(upCallCounts ? { upCallCounts } : {}),
    ...(keyDrop ? { keyDrop: { issuer: keyDrop.issuer, since: keyDrop.since } } : {}),
    scripts,
    perDeployment: {
      holding: scripts.filter((s) => s.perDeployment === true).length,
      shared: scripts.filter((s) => s.perDeployment === false).length,
      unknown: scripts.filter((s) => s.perDeployment === undefined).length,
    },
    ...(readSignals ? { readSignals } : {}),
    blockers: { signedOnly, ...(drop ? { keyDrop: drop } : {}), credentialWithdrawal: withdrawal, version2, mcpLineCaller: [...version2, ...mcpLineOnly] },
  };
}
