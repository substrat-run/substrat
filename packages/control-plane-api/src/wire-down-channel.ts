/**
 * The flip (RFC wire-signing §5, §7, §9 step 5, follow-on 7): what moves an environment's down-channel
 * from `dual` to `signed-only`, and the gate that refuses it.
 *
 * A person asks for it with the control plane's `WIRE_DOWN_CHANNEL` setting, and a person's fleet walk
 * makes it: a pass gives `signed-only` only when the gate holds as the pass begins, and records what it
 * gave in its `walkWireAuth` row. An upload follows the newest applied pass, so an upload never gives
 * `signed-only` before a walk admitted it, and needs no read of the counts. The gate:
 *
 * - the setting asks for `signed-only` (unset, empty or `dual` asks for nothing; anything else is
 *   refused, and reads as `dual`);
 * - the control plane's own wire settings are usable, its rollout is `fleet`, and each issuer's list
 *   holds a standby key beside the key in use (RFC §6);
 * - the cutover criterion (§8): over the last week, at least one signed call accepted, and no legacy
 *   acceptance, no `dual-mismatch`, no `fault` and no refusal, read on `reason` whatever the outcome,
 *   outside the noise of clients that send nothing (no envelope, and no legacy credential). Counts that
 *   are estimated, cut short or unread hold the flip. Judged only until a walk admitted it: after that,
 *   a refusal is the page §8 describes, and reverting is the setting set back to `dual`, a person's act,
 *   never this code's.
 *
 * Each script is then judged on its own bundle (`wireSignedOnlyHolds`): a script that cannot serve
 * `signed-only` is given `dual`, and named. A walk with the setting back at `dual` gives every script
 * `dual` again, and an upload gives `dual` at once.
 *
 * Every sentence here is fixed, naming at most a setting or a count; never a key, a key id or a tenant.
 */
import { OBSERVABILITY_RETENTION_DAYS, z, type AdminLogEntry, type PlatformActorId } from '@substrat-run/contracts';
import { WIRE_OUTCOMES, wireVerificationKeys } from '@substrat-run/contracts/wire-signing';
import type { HostAdmin } from '@substrat-run/kernel';
import { wireKeysRolloutOf, wireSettingsRefusal, type WireDownChannelVerdict, type WireUploadSettings } from './wire-upload.js';

/** What the down-channel setting asks for. */
export type WireDownChannel = 'dual' | 'signed-only';

/** The down-channel setting's one reading: unset, empty or `dual` is `dual`; `signed-only` asks for the flip; anything else is refused. */
export function wireDownChannelOf(value: unknown): WireDownChannel | { readonly refused: string } {
  if (value === undefined || value === null) return 'dual';
  if (typeof value !== 'string') return { refused: 'WIRE_DOWN_CHANNEL is not text' };
  const text = value.trim();
  if (text === '' || text === 'dual') return 'dual';
  if (text === 'signed-only') return 'signed-only';
  return { refused: 'WIRE_DOWN_CHANNEL is `dual` or `signed-only`' };
}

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

/** One group of `wire` lines in the window: how many carried this outcome, reason, fault and legacy credential. */
export interface WireCountRow {
  readonly outcome: string | null;
  readonly reason: string | null;
  /**
   * Not read by the tally, which counts a fault by its outcome. The hosted reader leaves it null:
   * grouping by a field that is null on most lines drops those lines (`wireCounts` in cf-observability).
   */
  readonly fault: string | null;
  readonly legacy: string | null;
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
}

const KNOWN_OUTCOMES: ReadonlySet<string> = new Set(WIRE_OUTCOMES);

/** The tally of the groups (RFC §8): each line counts once by its outcome, and once more as a refusal when it carries a reason. */
export function wireCutoverTally(rows: readonly WireCountRow[]): WireCutoverTally {
  const t = { signedAccepted: 0, legacyAccepted: 0, dualMismatch: 0, fault: 0, refused: 0, noise: 0, unknown: 0 };
  for (const row of rows) {
    const n = Number.isFinite(row.count) && row.count > 0 ? row.count : 0;
    if (n === 0) continue;
    if (row.reason === 'missing' && row.legacy === 'absent') {
      t.noise += n;
      continue;
    }
    if (row.outcome === 'signed-accepted') t.signedAccepted += n;
    else if (row.outcome === 'legacy-accepted') t.legacyAccepted += n;
    else if (row.outcome === 'dual-mismatch') t.dualMismatch += n;
    else if (row.outcome === 'fault') t.fault += n;
    else if (row.outcome === null || !KNOWN_OUTCOMES.has(row.outcome)) t.unknown += n;
    if (row.reason !== null) t.refused += n;
  }
  return t;
}

/** Why the flip is held: fixed sentences, naming at most a setting or a count. */
export const WIRE_DOWN_CHANNEL_HOLDS = {
  notFleet: 'WIRE_KEYS_ROLLOUT is not fleet: not every deployment is given key lists',
  listsUnloaded: 'the control plane’s key lists do not load',
  noRouterStandby: 'WIRE_ROUTER_PUBLIC_KEYS lists no standby key beside the key in use',
  noPlatformStandby: 'WIRE_PLATFORM_PUBLIC_KEYS lists no standby key beside the key in use',
  noReader: 'this control plane reads no wire counts, so the cutover criterion cannot be judged',
  unread: 'the cutover counts could not be read',
  sampled: 'the cutover counts are estimated from sampled lines, so a zero may hide a line',
  incomplete: 'the cutover counts do not hold every group of lines',
  noSigned: 'no signed call was accepted in the window, so the counts show nothing yet',
  notAdmitted: 'no applied fleet walk has given signed-only yet: the flip is a walk a person runs',
} as const;

/** What in the counts holds the flip; empty when the cutover criterion holds. `hours` names the window they were read over. */
export function wireCutoverHolds(counts: WireCounts | { readonly unread: string }, hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX): string[] {
  const H = WIRE_DOWN_CHANNEL_HOLDS;
  const count = (n: number, what: string) => `${n} ${what} in the last ${wireCutoverWindowText(hours)}`;
  if ('unread' in counts) return [counts.unread];
  const held: string[] = [];
  if (counts.sampled) held.push(H.sampled);
  if (!counts.complete) held.push(H.incomplete);
  const t = wireCutoverTally(counts.rows);
  if (t.legacyAccepted > 0) held.push(count(t.legacyAccepted, 'legacy acceptances'));
  if (t.dualMismatch > 0) held.push(count(t.dualMismatch, 'dual-mismatches'));
  if (t.fault > 0) held.push(count(t.fault, 'faults'));
  if (t.refused > 0) held.push(count(t.refused, 'refused envelopes outside client noise'));
  if (t.unknown > 0) held.push(count(t.unknown, 'lines of an outcome this control plane does not know'));
  if (t.signedAccepted === 0) held.push(H.noSigned);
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

/** The counts over the `hours` ending at `now`, or why they could not be read. Never throws. */
export async function readWireCounts(
  reader: WireCountsReader | undefined,
  now: Date,
  hours: number = WIRE_CUTOVER_WINDOW_HOURS_MAX,
): Promise<WireCounts | { readonly unread: string }> {
  if (!reader) return { unread: WIRE_DOWN_CHANNEL_HOLDS.noReader };
  const until = now.toISOString();
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  try {
    return await reader({ since, until });
  } catch (error) {
    // The log store's own text is not echoed: it is not ours to vouch for.
    return { unread: wireUnreadReason(WIRE_DOWN_CHANNEL_HOLDS.unread, error) };
  }
}

/** How many walk rows are read for the newest applied pass. */
export const WIRE_DOWN_CHANNEL_ROWS = 50;

const walkDownChannel = z.object({ apply: z.boolean(), downChannel: z.enum(['dual', 'signed-only']).optional() });

/**
 * Whether the newest applied fleet walk pass gave `signed-only`, from the walk's rows, newest first.
 * Fails closed: a row it cannot read, no applied pass among the rows, or a pass that names no state
 * (refused, or written before the flip existed) reads as not admitted.
 */
export function wireDownChannelAdmitted(rows: readonly Pick<AdminLogEntry, 'after'>[]): boolean {
  for (const row of rows) {
    const p = walkDownChannel.safeParse(row.after);
    if (!p.success) return false;
    if (!p.data.apply) continue;
    return p.data.downChannel === 'signed-only';
  }
  return false;
}

/** What one reading of the flip found: what was asked, whether a walk admitted it, the verdict, and the counts when they were read. */
export interface WireDownChannelReading {
  readonly asked: WireDownChannel | 'refused';
  readonly admitted: boolean;
  readonly verdict: WireDownChannelVerdict;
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
 * The flip's verdict for one upload, one walk pass or one report page. Reads nothing while the setting
 * does not ask for `signed-only`. Otherwise it reads the walk's newest rows; and, when `judgeCounts` is
 * set and no walk has admitted the flip, the counts. An upload does not judge them: it follows a walk.
 */
export async function wireDownChannelFor(
  deps: {
    readonly admin: HostAdmin;
    readonly actor: PlatformActorId;
    readonly settings: WireUploadSettings | undefined;
    /** Where the counts come from: a reader, or counts the caller already read (`readWireCounts`). */
    readonly counts?: WireCountsReader | WireCounts | { readonly unread: string };
    readonly now?: () => Date;
  },
  options: { readonly judgeCounts: boolean },
): Promise<WireDownChannelReading> {
  const H = WIRE_DOWN_CHANNEL_HOLDS;
  const asked = wireDownChannelOf(deps.settings?.downChannel);
  if (typeof asked !== 'string') return { asked: 'refused', admitted: false, verdict: { give: 'dual', held: [asked.refused] } };
  if (asked === 'dual') return { asked, admitted: false, verdict: { give: 'dual', held: [] } };

  const held: string[] = [];
  const cutover = wireCutoverWindowOf(deps.settings?.cutoverWindowHours);
  const refused = await wireSettingsRefusal(deps.settings);
  if (refused) {
    held.push(`the control plane’s wire settings are refused (${refused.withheld}): ${refused.reason}`);
  } else {
    const rollout = wireKeysRolloutOf(deps.settings?.rollout);
    if ('refused' in rollout || rollout.kind !== 'fleet') held.push(H.notFleet);
    const kids = await listedKidCounts(deps.settings);
    if (!kids) held.push(H.listsUnloaded);
    else {
      if (kids.router < 2) held.push(H.noRouterStandby);
      if (kids.platform < 2) held.push(H.noPlatformStandby);
    }
  }
  const rows = await deps.admin.auditLog(deps.actor, { action: 'walkWireAuth', order: 'desc', limit: WIRE_DOWN_CHANNEL_ROWS });
  const admitted = wireDownChannelAdmitted(rows);
  // The window only shapes the counts, which an admitted flip no longer judges: a refused window
  // holds a flip not yet admitted, and never takes back one a walk already gave.
  if (cutover.refused && !admitted) held.push(cutover.refused);
  let counts: WireDownChannelReading['counts'];
  if (options.judgeCounts) {
    const read =
      deps.counts !== undefined && typeof deps.counts !== 'function' ? deps.counts : await readWireCounts(deps.counts, (deps.now ?? (() => new Date()))(), cutover.hours);
    counts = 'unread' in read ? read : { since: read.since, until: read.until, tally: wireCutoverTally(read.rows), sampled: read.sampled, complete: read.complete };
    if (!admitted) held.push(...wireCutoverHolds(read, cutover.hours));
  } else if (!admitted) {
    held.push(H.notAdmitted);
  }
  return { asked, admitted, verdict: held.length > 0 ? { give: 'dual', held } : { give: 'signed-only' }, ...(counts ? { counts } : {}) };
}
