/**
 * The flip (RFC wire-signing §5, §7, §9 step 5, follow-on 7): what moves an environment's down-channel
 * from `dual` to `signed-only`, the gate that refuses it, and the way back.
 *
 * There is no setting (K-58 (c)). A person asks for the flip in a fleet walk's own body,
 * `downChannel: 'signed-only'`, and that walk makes it: a pass gives `signed-only` only when the gate
 * holds as the pass begins, and records what it gave in its `walkWireAuth` row, and in the down
 * channel's own record beside it (`wireDownChannel`, K-70: the admin log may keep only a window). A walk
 * that asks for nothing follows that record, and so does an upload: neither ever gives `signed-only`
 * before a walk admitted it, and an upload needs no read of the counts.
 *
 * The flip is judged twice. First the environment, once, until a walk admits it:
 *
 * - the control plane's own wire settings are usable, both lists are set (every upload is then given
 *   them), and each issuer's list holds a standby key beside the key in use (RFC §6);
 * - the counts can be used (read, whole and not estimated), and show at least one signed call accepted.
 *
 * Then each script not yet `signed-only`, in every pass, and never again once it is:
 *
 * - its own bundle can serve it (`wireSignedOnlyHolds`);
 * - the window says something about it (`wireScriptWindow`): its version has run for all of it, and no
 *   schedule of its is slower;
 * - the cutover criterion (§8) over its own lines (`wireScriptCutoverHolds`): in the window, at least one
 *   signed call accepted, and no legacy acceptance, no `dual-mismatch`, no `fault` and no refusal, read on
 *   `reason` whatever the outcome, outside the noise of clients that send nothing (no envelope, and no
 *   legacy credential). A script with no line in the window is held: its counts say nothing about it.
 *
 * A script held is given `dual`, and named. So one app's faults hold that app, not the fleet, and a later
 * pass takes the rest one by one. The lines are matched on the script and the version it runs: a version
 * id belongs to one environment, so the other environment's lines, in the same log store, are never
 * counted against it, and a script pushed again starts from no lines.
 *
 * Once a script is `signed-only`, a refusal is the page §8 describes. The way back is a walk asking for
 * `downChannel: 'dual'`, a person's act, never this code's. Nothing holds it: not the gate, not the
 * window, not refused settings. Its record is written before it walks anything, so every upload from
 * then on gives `dual`, and each of its passes gives the scripts it reaches `dual`, keeping the values of
 * their own that they hold. A walk that asks for nothing afterwards keeps `dual`; only a later walk asking
 * for `signed-only` moves anything forward again. If the walk itself cannot be run, rolling the control
 * plane back is the way back, after `WIRE_DOWN_CHANNEL` is deleted (or set to `dual`): a control plane
 * from before the flip reads that secret as its switch, and gives `dual` at its next walk and upload only
 * once it no longer says `signed-only`. Delete it, roll back, then walk.
 *
 * Every sentence here is fixed, naming at most a setting or a count; never a key, a key id or a tenant.
 */
import { OBSERVABILITY_RETENTION_DAYS, storedDeployManifest, z, type PlatformActorId, type TenantId } from '@substrat-run/contracts';
import { WIRE_OUTCOMES, wireVerificationKeys } from '@substrat-run/contracts/wire-signing';
import type { HostAdmin } from '@substrat-run/kernel';
import { wireSettingsRefusal, type WireDownChannelVerdict, type WireUploadSettings } from './wire-upload.js';
import type { InventoryScript } from './wire-walk.js';

/** What a walk may ask of the down channel: the flip forward, or the way back. */
export type WireDownChannel = 'dual' | 'signed-only';

/** The window the cutover counts are read over (RFC §8 proposes a week), within the logs' retention. */
export const WIRE_CUTOVER_WINDOW_DAYS = Math.min(7, OBSERVABILITY_RETENTION_DAYS);

/** The longest window, and the one read while `WIRE_CUTOVER_WINDOW_HOURS` is unset or refused. */
export const WIRE_CUTOVER_WINDOW_HOURS_MAX = WIRE_CUTOVER_WINDOW_DAYS * 24;

/**
 * `WIRE_CUTOVER_WINDOW_HOURS`: how many hours of clean counts the flip's gate asks for, a whole number
 * from 1 to the week. Unset or empty reads as the week. Anything else is refused and reads as the week,
 * so a mistyped setting can only make the gate stricter, never shorter.
 */
export function wireCutoverWindowOf(value: unknown): { readonly hours: number; readonly refused?: string } {
  if (value === undefined || value === null) return { hours: WIRE_CUTOVER_WINDOW_HOURS_MAX };
  const text = typeof value === 'string' ? value.trim() : null;
  if (text === '') return { hours: WIRE_CUTOVER_WINDOW_HOURS_MAX };
  const hours = text !== null && /^[0-9]+$/.test(text) ? Number(text) : NaN;
  if (Number.isInteger(hours) && hours >= 1 && hours <= WIRE_CUTOVER_WINDOW_HOURS_MAX) return { hours };
  return { hours: WIRE_CUTOVER_WINDOW_HOURS_MAX, refused: `WIRE_CUTOVER_WINDOW_HOURS is a whole number of hours from 1 to ${WIRE_CUTOVER_WINDOW_HOURS_MAX}` };
}

/** The window in words: whole days as days, anything shorter in hours. */
export function wireCutoverWindowText(hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX): string {
  if (hours % 24 === 0) return `${hours / 24} ${hours === 24 ? 'day' : 'days'}`;
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/** One group of `wire` lines in the window: how many one script's version wrote with this outcome, reason and legacy credential. */
export interface WireCountRow {
  /** The script that wrote them, and the version it ran. */
  readonly deploymentRef: string | null;
  readonly versionId: string | null;
  readonly outcome: string | null;
  readonly reason: string | null;
  /**
   * Not read by the tally, which counts a fault by its outcome. The hosted reader leaves it null:
   * grouping by a field that is null on most lines drops those lines (`wireCounts` in cf-observability).
   */
  readonly fault: string | null;
  readonly legacy: string | null;
  /**
   * The endpoint class the entry judged the request as (`route` or `call`), never its path, which an
   * outside caller chooses. On every line since the first verifier; absent from a reader that groups no kind.
   */
  readonly kind?: string | null;
  readonly count: number;
}

/** The `wire` lines every entry wrote over a window, grouped (RFC §8). */
export interface WireCounts {
  readonly since: string;
  readonly until: string;
  readonly rows: readonly WireCountRow[];
  /** Whether a count is an estimate from sampled lines. */
  readonly sampled: boolean;
  /** Whether the answer holds every group, rather than the first page of them. */
  readonly complete: boolean;
}

/** Reads the `wire` lines of every deployment over a window. */
export type WireCountsReader = (window: { readonly since: string; readonly until: string }) => Promise<WireCounts>;

/** The counts the cutover criterion reads, from the groups. */
export interface WireCutoverTally {
  readonly signedAccepted: number;
  readonly legacyAccepted: number;
  readonly dualMismatch: number;
  readonly fault: number;
  /** Lines with a refusal reason, whatever their outcome, outside client noise. */
  readonly refused: number;
  /** Lines from clients that sent nothing: no envelope (`missing`) and no legacy credential. Not counted against the flip. */
  readonly noise: number;
  /** Lines whose outcome no entry this reader knows writes: counted against the flip, as a fault is. */
  readonly unknown: number;
  /**
   * `legacyAccepted` by the endpoint class the entry judged each as: `route`, `call`, or `unknown` where
   * the reader grouped no kind. What names a legacy call's caller without its path.
   */
  readonly legacyAcceptedByKind: { readonly route: number; readonly call: number; readonly unknown: number };
}

const KNOWN_OUTCOMES: ReadonlySet<string> = new Set(WIRE_OUTCOMES);

/** The tally of the groups (RFC §8): each line counts once by its outcome, and once more as a refusal when it carries a reason. */
export function wireCutoverTally(rows: readonly WireCountRow[]): WireCutoverTally {
  const t = { signedAccepted: 0, legacyAccepted: 0, dualMismatch: 0, fault: 0, refused: 0, noise: 0, unknown: 0 };
  const byKind = { route: 0, call: 0, unknown: 0 };
  for (const row of rows) {
    const n = Number.isFinite(row.count) && row.count > 0 ? row.count : 0;
    if (n === 0) continue;
    if (row.reason === 'missing' && row.legacy === 'absent') {
      t.noise += n;
      continue;
    }
    if (row.outcome === 'signed-accepted') t.signedAccepted += n;
    else if (row.outcome === 'legacy-accepted') {
      t.legacyAccepted += n;
      byKind[row.kind === 'route' || row.kind === 'call' ? row.kind : 'unknown'] += n;
    }
    else if (row.outcome === 'dual-mismatch') t.dualMismatch += n;
    else if (row.outcome === 'fault') t.fault += n;
    else if (row.outcome === null || !KNOWN_OUTCOMES.has(row.outcome)) t.unknown += n;
    if (row.reason !== null) t.refused += n;
  }
  return { ...t, legacyAcceptedByKind: byKind };
}

/** Why the flip is held: fixed sentences, naming at most a setting or a count. */
export const WIRE_DOWN_CHANNEL_HOLDS = {
  listsUnloaded: 'the control plane’s key lists are unset or do not load, so no deployment is given them',
  noRouterStandby: 'WIRE_ROUTER_PUBLIC_KEYS lists no standby key beside the key in use',
  noPlatformStandby: 'WIRE_PLATFORM_PUBLIC_KEYS lists no standby key beside the key in use',
  noReader: 'this control plane reads no wire counts, so the cutover criterion cannot be judged',
  unread: 'the cutover counts could not be read',
  fleetTooLarge: 'the environment’s own scripts are more than one request lists, so the cutover counts cannot be told from other services’ lines',
  fleetUnread: 'the environment’s own scripts could not be listed, so the cutover counts cannot be told from other services’ lines',
  sampled: 'the cutover counts are estimated from sampled lines, so a zero may hide a line',
  incomplete: 'the cutover counts do not hold every group of lines',
  noSigned: 'no signed call was accepted in the window, so the counts show nothing yet',
  notAdmitted: 'no applied fleet walk has given signed-only yet: the flip is a walk a person runs, asking for it',
  forwardGate: 'WIRE_DOWN_CHANNEL does not say signed-only on this control plane, so a walk may not move this environment forward',
} as const;

/** The counts of the named scripts alone: a line of another service, or naming none, is not among them. */
export function wireCountsOfScripts(counts: WireCounts, scripts: ReadonlySet<string>): WireCounts {
  return { ...counts, rows: counts.rows.filter((r) => r.deploymentRef !== null && scripts.has(r.deploymentRef)) };
}

/** Why the counts judge nothing: they were not read, are estimated, or are not all there. Empty when they can be used. */
export function wireCountsUnusable(counts: WireCounts | { readonly unread: string }): string[] {
  if ('unread' in counts) return [counts.unread];
  return [...(counts.sampled ? [WIRE_DOWN_CHANNEL_HOLDS.sampled] : []), ...(counts.complete ? [] : [WIRE_DOWN_CHANNEL_HOLDS.incomplete])];
}

/** What in the counts holds the whole flip: counts that judge nothing, or no signed traffic at all. What a script's own lines say holds that script alone. */
export function wireCutoverHolds(counts: WireCounts | { readonly unread: string }): string[] {
  const held = wireCountsUnusable(counts);
  if ('rows' in counts && wireCutoverTally(counts.rows).signedAccepted === 0) held.push(WIRE_DOWN_CHANNEL_HOLDS.noSigned);
  return held;
}

/**
 * The cutover criterion (RFC §8) over one script's own lines: what holds it at `dual`. Empty when it
 * holds. A script none of whose signed calls was accepted in the window is held, a script that wrote no
 * line at all included: quiet counts are not clean ones. Counts that judge nothing hold it. `versionId` is the
 * version the script runs; a script with none named is judged on every version's lines under its name.
 * `hours` names the window the counts were read over.
 */
export function wireScriptCutoverHolds(
  counts: WireCounts | { readonly unread: string },
  script: { readonly deploymentRef: string; readonly versionId: string | null },
  hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX,
): string[] {
  const held = wireCountsUnusable(counts);
  if (held.length > 0 || 'unread' in counts) return held;
  const count = (n: number, what: string) => `${n} ${what} in the last ${wireCutoverWindowText(hours)}`;
  const t = wireCutoverTally(counts.rows.filter((r) => r.deploymentRef === script.deploymentRef && (script.versionId === null || r.versionId === script.versionId)));
  if (t.signedAccepted === 0) held.push(`no signed call accepted in the last ${wireCutoverWindowText(hours)}, so its counts say nothing about it`);
  if (t.legacyAccepted > 0) held.push(count(t.legacyAccepted, 'legacy acceptances'));
  if (t.dualMismatch > 0) held.push(count(t.dualMismatch, 'dual-mismatches'));
  if (t.fault > 0) held.push(count(t.fault, 'faults'));
  if (t.refused > 0) held.push(count(t.refused, 'refused envelopes outside client noise'));
  if (t.unknown > 0) held.push(count(t.unknown, 'lines of an outcome this control plane does not know'));
  return held;
}

/**
 * Why a count could not be read, with the kind of failure when the log store's client said it (its
 * `ControlPlaneError`: timed out, busy, or refused with the upstream status), and never its text: that
 * is not ours to vouch for, and a refusal's detail can quote the query.
 */
export function wireUnreadReason(base: string, error: unknown): string {
  const status = typeof error === 'object' && error !== null && typeof (error as { status?: unknown }).status === 'number' ? (error as { status: number }).status : null;
  const message = error instanceof Error ? error.message : '';
  if (status === 504) return `${base}: the log store timed out`;
  if (status === 503) return `${base}: the log store was busy`;
  const refused = status === 502 ? /\(HTTP (\d{3})\)/.exec(message) : null;
  return refused ? `${base}: the log store refused the query (HTTP ${refused[1]})` : base;
}

/** The log store estimates a long window's counts and answers a short one's exactly, so the window is read in hours and added up. */
const WIRE_COUNT_SLICE_MS = 3_600_000;
/** An hour it still estimates, or cuts short, is read in halves down to this. */
const WIRE_COUNT_SLICE_FLOOR_MS = 450_000;
/** How many slices are read at once. */
const WIRE_COUNT_READS = 6;

/** The counts over the `hours` ending at `now`, hour by hour, or why they could not be read. Never throws. */
export async function readWireCounts(
  reader: WireCountsReader | undefined,
  now: Date,
  hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX,
): Promise<WireCounts | { readonly unread: string }> {
  if (!reader) return { unread: WIRE_DOWN_CHANNEL_HOLDS.noReader };
  const until = now.getTime();
  const since = until - hours * 3_600_000;
  const at = (ms: number) => new Date(ms).toISOString();
  const read: WireCounts[] = [];
  const slice = async (from: number, to: number): Promise<void> => {
    const counts = await reader({ since: at(from), until: at(to) });
    if ((counts.sampled || !counts.complete) && to - from > WIRE_COUNT_SLICE_FLOOR_MS) {
      const middle = from + Math.floor((to - from) / 2);
      await slice(from, middle);
      await slice(middle, to);
    } else {
      read.push(counts);
    }
  };
  let next = since;
  const worker = async () => {
    while (next < until) {
      const from = next;
      next = Math.min(from + WIRE_COUNT_SLICE_MS, until);
      await slice(from, next);
    }
  };
  try {
    await Promise.all(Array.from({ length: WIRE_COUNT_READS }, worker));
  } catch (error) {
    next = until; // the other workers stop at their next slice
    // The log store's own text is not echoed: it is not ours to vouch for.
    return { unread: wireUnreadReason(WIRE_DOWN_CHANNEL_HOLDS.unread, error) };
  }
  return { since: at(since), until: at(until), rows: read.flatMap((c) => c.rows), sampled: read.some((c) => c.sampled), complete: read.every((c) => c.complete) };
}

/**
 * How long an isolate keeps a window's wire counts: five minutes. A wire walk's pages and the readiness
 * report each read the whole window, an hour per query, and a fleet flip is several of them within
 * minutes, which is what the log store answered busy to. Within the TTL they are judged on the same
 * counts; each answer already names the window it judged (`since`, `until`).
 */
export const WIRE_COUNTS_TTL_MS = 300_000;
/** The most windows an isolate keeps: one fleet read per window length, and a page's per-script reads. */
export const WIRE_COUNTS_CACHE_MAX = 32;

export interface WireCountsCache {
  /** The counts under `key`, read by `load` when absent or older than the TTL. A read that failed (`unread`) is never kept. */
  read<T extends object>(key: readonly unknown[], load: () => Promise<T | { readonly unread: string }>): Promise<T | { readonly unread: string }>;
}

/**
 * The wire counts an isolate keeps for `WIRE_COUNTS_TTL_MS`. The plane builds its API per request, so the
 * worker holds one per isolate and hands it in. Settled counts only, never a read in flight and no I/O
 * object, so it is safe across requests.
 */
export function wireCountsCache({
  ttlMs = WIRE_COUNTS_TTL_MS,
  max = WIRE_COUNTS_CACHE_MAX,
  now = Date.now,
}: { ttlMs?: number; max?: number; now?: () => number } = {}): WireCountsCache {
  const held = new Map<string, { at: number; value: object }>();
  return {
    async read<T extends object>(key: readonly unknown[], load: () => Promise<T | { readonly unread: string }>) {
      const k = JSON.stringify(key);
      // Stamped when the read began, so the TTL counts from the window's own end.
      const at = now();
      const hit = held.get(k);
      if (hit && at - hit.at < ttlMs) return hit.value as T;
      const value = await load();
      // A failed read leaves what another request kept meanwhile.
      if ('unread' in value) return value;
      held.delete(k);
      held.set(k, { at, value });
      while (held.size > max) held.delete(held.keys().next().value!);
      return value;
    },
  };
}

/** Why the window says too little about one script: fixed sentences. */
export const WIRE_SCRIPT_WINDOW_HOLDS = {
  noVersion: 'the version it runs is not known, so how long it has run is not either',
  young: 'the version it runs has run for less than the window the counts cover',
  schedule: 'a schedule of its runs less often than the window the counts cover, so the window may hold no run of it',
  manifest: 'the manifest stored for the version it runs does not parse, so how often its schedules run is not known',
} as const;

/**
 * What the window itself holds against one script (K-58 as amended): its version has to have run for all
 * of it, and it has to be as long as the app's slowest schedule, up to the longest window. Without these
 * a script pushed an hour ago, or a weekly job that has not run, would pass on counts that say nothing.
 *
 * A version's own script runs it from its push. Any other is served one, and a serve may name a version
 * pushed or promoted long before: a named environment's does, and so does a release into an earlier
 * major, which no channel records. So the admin rows of the serves themselves are read, which the
 * directory writes with the serving record in one transaction: a row in the window that put this version
 * on this script says it is young, and none says it was there before the window began. Each tenant's rows,
 * and the platform's, are read once for the whole pass.
 *
 * The window is the one `counts` were read over, not the one that ends now: kept counts (`wireCountsCache`)
 * began up to the TTL earlier, and a version served in between has not run for all of it. Counts that
 * could not be read hold every script already, so there the window ends now.
 */
export function wireScriptWindow(
  admin: HostAdmin,
  actor: PlatformActorId,
  counts: Pick<WireCounts, 'since'> | { readonly unread: string },
  hours: number,
): (script: Pick<InventoryScript, 'vertical' | 'deploymentRef' | 'versionId' | 'kind' | 'tenantId'>) => Promise<string[]> {
  const H = WIRE_SCRIPT_WINDOW_HOLDS;
  const began = 'since' in counts ? Date.parse(counts.since) : Date.now() - hours * 3_600_000;
  const key = (ref: unknown, versionId: unknown) => JSON.stringify([ref, versionId]);
  const reads = new Map<TenantId | null, Promise<Set<string>>>();
  const servedSince = (tenantId: TenantId | null): Promise<Set<string>> => {
    const read =
      reads.get(tenantId) ??
      admin
        .auditLog(actor, { ...(tenantId ? { tenantId, action: 'setEnvironmentServing' } : { action: 'setVerticalServing' }), since: new Date(began).toISOString() })
        .then((rows) => new Set(rows.map((r) => servedRow.safeParse(r.after)).flatMap((p) => (p.success ? [key(p.data.ref, p.data.versionId)] : []))));
    reads.set(tenantId, read);
    return read;
  };
  return async ({ vertical, deploymentRef, versionId, kind, tenantId }) => {
    if (versionId === null) return [H.noVersion];
    const [version, manifest, served] = await Promise.all([
      admin.getVersion(actor, versionId, vertical),
      admin.versionManifest(actor, vertical, versionId),
      kind === 'serving' ? servedSince(tenantId ?? null) : null,
    ]);
    if (!version) return [H.noVersion];
    const schedules = manifest === null ? [] : schedulesOf(manifest);
    const slowest = Math.max(0, ...(schedules ?? []).map((s) => s.cadence.everyMinutes / 60));
    return [
      ...(Date.parse(version.createdAt) > began || served?.has(key(deploymentRef, versionId)) ? [H.young] : []),
      ...(schedules === null ? [H.manifest] : []),
      ...(Math.min(slowest, WIRE_CUTOVER_WINDOW_HOURS_MAX) > hours ? [H.schedule] : []),
    ];
  };
}

const servedRow = z.object({ ref: z.string(), versionId: z.string() });

/** The schedules a stored manifest declares, or `null` for one that does not parse: it holds its own script, never the page. */
function schedulesOf(manifest: string) {
  try {
    return storedDeployManifest.parse(JSON.parse(manifest)).schedules ?? [];
  } catch {
    return null;
  }
}

/**
 * Whether the newest applied fleet walk pass gave `signed-only`, from the down channel's own record
 * (K-70), never from the admin log. Fails closed: a host that keeps no record, no applied pass
 * recorded, or a pass that named no state (refused, or written before the flip existed) reads as not
 * admitted.
 */
export async function wireDownChannelAdmitted(admin: Pick<HostAdmin, 'wireDownChannel'>, actor: PlatformActorId): Promise<boolean> {
  if (!admin.wireDownChannel) return false;
  return (await admin.wireDownChannel(actor))?.downChannel === 'signed-only';
}

/**
 * What one reading of the flip found: what was asked (`dual` while nothing asks for more), whether a walk
 * admitted it, the verdict, whether it is the way back, and the counts when they were read.
 */
export interface WireDownChannelReading {
  readonly asked: WireDownChannel;
  readonly admitted: boolean;
  readonly verdict: WireDownChannelVerdict;
  /** Set on a walk asking for `downChannel: 'dual'`: the way back, which nothing holds. */
  readonly revert?: true;
  /** The counts judged, when this reading read them. */
  readonly counts?:
    | { readonly since: string; readonly until: string; readonly tally: WireCutoverTally; readonly sampled: boolean; readonly complete: boolean }
    | { readonly unread: string };
}

/** The key ids each issuer's list names now, or `null` when the lists do not load. */
async function listedKidCounts(settings: WireUploadSettings | undefined): Promise<{ router: number; platform: number } | null> {
  try {
    const keys = await wireVerificationKeys({ router: settings?.routerKeys ?? '', platform: settings?.platformKeys ?? '' });
    return { router: keys.router.size, platform: keys.platform.size };
  } catch {
    return null;
  }
}

/**
 * The environment's half of the flip, for one upload, one walk pass or one report page. `ask` is what
 * a walk's body asks for: `dual` is the way back, which reads nothing and nothing holds; `signed-only`
 * asks for the flip, judged by the gate (the walk's newest record, then, while no walk has admitted it,
 * the counts it was given); absent, the newest record is followed: `dual` unless a walk admitted the
 * flip, and then `signed-only` while the lists still allow it. An upload asks nothing and gives no counts.
 */
export async function wireDownChannelFor(deps: {
  readonly admin: HostAdmin;
  readonly actor: PlatformActorId;
  readonly settings: WireUploadSettings | undefined;
  /** What a walk's body asks for (`downChannel`); absent for an upload, a report page or a walk that asks nothing. */
  readonly ask?: WireDownChannel;
  /** The counts the caller read (`readWireCounts`); absent, the verdict is only whether a walk admitted the flip. */
  readonly counts?: WireCounts | { readonly unread: string };
}): Promise<WireDownChannelReading> {
  const H = WIRE_DOWN_CHANNEL_HOLDS;
  const counts: WireDownChannelReading['counts'] = deps.counts
    ? 'unread' in deps.counts
      ? deps.counts
      : { since: deps.counts.since, until: deps.counts.until, tally: wireCutoverTally(deps.counts.rows), sampled: deps.counts.sampled, complete: deps.counts.complete }
    : undefined;
  const withCounts = counts ? { counts } : {};
  // The way back: nothing is read, and nothing holds it.
  if (deps.ask === 'dual') return { asked: 'dual', admitted: false, revert: true, verdict: { give: 'dual', held: [] }, ...withCounts };
  const admitted = await wireDownChannelAdmitted(deps.admin, deps.actor);
  // Nothing asked, and no walk admitted the flip: `dual`, with nothing to say why.
  if (deps.ask === undefined && !admitted) return { asked: 'dual', admitted, verdict: { give: 'dual', held: [] }, ...withCounts };

  const held: string[] = [];
  // The environment's gate holds the forward move alone: following an admitted flip never reads it.
  if (deps.ask === 'signed-only' && deps.settings?.downChannel?.trim() !== 'signed-only') held.push(H.forwardGate);
  const cutover = wireCutoverWindowOf(deps.settings?.cutoverWindowHours);
  const refused = await wireSettingsRefusal(deps.settings);
  if (refused) {
    held.push(`the control plane’s wire settings are refused (${refused.withheld}): ${refused.reason}`);
  } else {
    const kids = deps.settings?.routerKeys?.trim() || deps.settings?.platformKeys?.trim() ? await listedKidCounts(deps.settings) : null;
    if (!kids) held.push(H.listsUnloaded);
    else {
      if (kids.router < 2) held.push(H.noRouterStandby);
      if (kids.platform < 2) held.push(H.noPlatformStandby);
    }
  }
  // The window only shapes the counts, which an admitted flip no longer judges: a refused window
  // holds a flip not yet admitted, and never takes back one a walk already gave.
  if (cutover.refused && !admitted) held.push(cutover.refused);
  if (!admitted) {
    if (deps.counts) held.push(...wireCutoverHolds(deps.counts));
    else held.push(H.notAdmitted);
  }
  return { asked: 'signed-only', admitted, verdict: held.length > 0 ? { give: 'dual', held } : { give: 'signed-only' }, ...withCounts };
}
