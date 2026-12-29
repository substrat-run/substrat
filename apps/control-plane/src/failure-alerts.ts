import type { OpsFailureEntry, PlatformActorId } from '@substrat-run/contracts';
import type { EmailAddress, EmailTransport } from '@substrat-run/adapter-email';
import type { HostAdmin, PlatformSweepReport } from '@substrat-run/kernel';
import { supersededUnknowns } from '@substrat-run/control-plane-api';

/**
 * The staff failure digest (#1416, first slice) — the one thing in the observability
 * stack that TELLS somebody instead of waiting to be looked at.
 *
 * Every failure the platform records lands in the ops-failure ledger
 * (`_substrat_ops_failures`), where the console's Issues view can read it — if a
 * person opens the console. Nothing pushed. This phase runs at the end of the
 * scheduled pass, reads the ledger since the previous pass, folds in the pass's own
 * `report.errors`, and sends ONE email to the opted-in staff address. Per pass, never
 * per failure: a burst of a hundred identical refusals is one message with a count,
 * not a hundred messages.
 *
 * Deliberately narrow, and each narrowing is a choice a reviewer can overturn:
 *   - STAFF only. A tenant-facing notification needs a recipient model and a
 *     preference surface the dashboard does not have; this is the platform telling
 *     its own operators.
 *   - The control plane's existing email transport, not a notification service
 *     (#118). One channel that already works beats a channel abstraction with one
 *     implementation.
 *   - The STORED record only — the ops-failure ledger and the pass's in-memory
 *     errors. No metric threshold, no Cloudflare Analytics query: those need a
 *     definition of "abnormal" nobody has written yet.
 *   - OPT-IN. `STAFF_ALERT_EMAIL` unset ⇒ the phase does nothing, so a deployment
 *     that has not asked for mail gets none, exactly the posture the retention
 *     windows and the backup phase take.
 *
 * The window starts where the last digest that went stopped reading (`DigestMark`): when it read the
 * ledger, and the rows it saw in the last few minutes before that. It moves on only when a digest
 * went, so a failure is mailed once whatever is written between two passes, two passes close together
 * repeat nothing, and a pass that died before its digest, or whose mail was refused, leaves its window
 * to the next one. A pass that dies between the mail and the mark repeats that mail: twice, never zero.
 * It is one key in the object that holds the pass's claim, beside it and gone with it (K-69).
 *
 * With no mark (the first pass, a deployment without that object) the window starts at the previous
 * pass's own `platform-request` row, read BEFORE the sweep writes this pass's, and never earlier than
 * one cron interval before this pass. No other sweep-run row is read: an app's schedule outcomes and a
 * connection's sweeps are written between passes, and read as the previous pass they would move the
 * window past a failure filed before them (#1232, #2672, #3324). The ledger, not the mail, is the record.
 */

/** The cron cadence in `wrangler.jsonc` (`*\/15 * * * *`) — the first-run and no-rows fallback window. */
export const SWEEP_INTERVAL_MS = 15 * 60 * 1000;

/** How many failures the digest lists in full before it counts the rest. */
const DIGEST_ROW_CAP = 50;

/**
 * How far before the mark the next digest reads again. A row is stamped where the failure is caught and
 * lands after a call to the directory, so one stamped just before a digest read may land just after it.
 */
export const DIGEST_OVERLAP_MS = 5 * 60_000;

/** The oldest a window reaches, however long no digest went: one mail about a day, not about a month. */
export const DIGEST_LOOKBACK_MS = 24 * 60 * 60_000;

/** How many seen rows a mark names. Past it the oldest are forgotten, and may be mailed again. */
const DIGEST_SEEN_MAX = 500;

/** How many of the newest pass rows are looked through for one of a pass that came to its digest. */
const PASS_ROWS = 5;

/** The mark's key, in the scheduled pass's instance (`SCHEDULED_PASS_OBJECT`). */
export const DIGEST_MARK_KEY = 'failure-digest-mark';

/** Where the last digest that went stopped: when it read the ledger, and the rows it saw in the overlap before that. */
export interface DigestMark {
  at: string;
  seen: string[];
}

/** The claim object's half of the mark (`PlatformDrainKickDO`). */
export interface DigestMarkStore {
  failureDigestMark(): Promise<DigestMark | null>;
  keepFailureDigestMark(mark: DigestMark): Promise<void>;
}

/** The ledger a digest reads, and the one it writes its own failures to. */
export type FailureDigestAdmin = Pick<HostAdmin, 'listOpsFailures' | 'listSweepRuns' | 'recordOpsFailure' | 'auditedOperations'>;

export interface FailureDigestOptions {
  admin: FailureDigestAdmin;
  actor: PlatformActorId;
  transport: EmailTransport;
  from: EmailAddress;
  /** The raw `STAFF_ALERT_EMAIL` value — comma-separated addresses; blank/unset ⇒ skipped. */
  recipients: string | undefined;
  /** Where the window starts when there is no mark — `failureDigestWatermark`, read before the sweep. */
  since: string;
  /** Where the mark is kept; without it every window starts at `since`. */
  marks?: DigestMarkStore;
  /** The pass's own per-unit failures, which live in memory only until they are mailed. */
  reportErrors: PlatformSweepReport['errors'];
  /** Where the digest says the reader can look — the console origin, when known. */
  consoleUrl?: string;
  /** The clock; injectable so a test can pin the window. */
  now?: () => Date;
}

export type FailureDigestOutcome =
  | { status: 'skipped'; reason: 'no-recipient' | 'nothing-to-report' }
  | { status: 'sent'; since: string; failures: number; reportErrors: number; to: string[] }
  | { status: 'failed'; since: string; error: string };

/**
 * Where this pass's window starts when no digest has left a mark, read BEFORE the sweep so this pass's
 * own row is not taken for the previous one: the newest `platform-request` row with totals, which every
 * pass that comes to its digest writes before it, floored at one cron interval before the pass. A read
 * that fails falls back to the floor rather than failing the phase, and is recorded as a ledger row of
 * its own, so the digest it feeds carries it.
 */
export async function failureDigestWatermark(opts: {
  admin: FailureDigestAdmin;
  actor: PlatformActorId;
  /** When this pass begins — the floor is one cron interval before it. */
  passStartedAt: Date;
}): Promise<string> {
  const floor = new Date(opts.passStartedAt.getTime() - SWEEP_INTERVAL_MS).toISOString();
  try {
    const rows = await opts.admin.listSweepRuns(opts.actor, { kind: 'platform-request', limit: PASS_ROWS });
    // A pass that threw wrote its row without totals and never came to its digest: read as the previous
    // pass, it would move the window past what was filed while it ran.
    const previous = rows.find((row) => row.platformRequests != null);
    return previous !== undefined && previous.at > floor ? previous.at : floor;
  } catch (err) {
    await recordOwnFailure(opts, 'watermark', messageOf(err));
    return floor;
  }
}

/** The mark, `null` when no digest has left one, `undefined` when it is not kept here or cannot be read. */
async function readMark(marks: DigestMarkStore | undefined): Promise<DigestMark | null | undefined> {
  if (!marks) return undefined;
  try {
    return await marks.failureDigestMark();
  } catch (err) {
    console.error('failure digest: its mark was not read; the window starts at the previous pass', messageOf(err));
    return undefined;
  }
}

/**
 * #2540: one failure whose text was withheld from a tenant is two ledger rows written together:
 * the tenant's, saying what was answered, and one with no tenant carrying the text, under one
 * reference. The digest is staff's, so it lists such a failure once: the text, under the tenant
 * it was filed for. Two rows pair only when they share reference, operation, instant and scope,
 * and exactly one of them has a tenant. The scope because a connector sweep files one pair per
 * failed scope under the pass's one reference (#3235), and both rows of a pair carry it. Within a
 * key the rows pair one to one, so two pairs that share it still read as two failures.
 */
export function pairedFailuresMerged(rows: readonly OpsFailureEntry[]): OpsFailureEntry[] {
  const key = (r: OpsFailureEntry) => `${r.reference}\u001f${r.operation}\u001f${r.at}\u001f${r.scopeId ?? ''}`;
  // One to one, in order, within a key: a key may hold more than one pair, and each staff row
  // takes one tenant row, so neither a staff row nor a tenant row is counted twice or dropped.
  const tenants = new Map<string, OpsFailureEntry[]>();
  for (const r of rows) if (r.tenantId !== null && r.reference) tenants.set(key(r), [...(tenants.get(key(r)) ?? []), r]);
  const twinOf = new Map<OpsFailureEntry, OpsFailureEntry>();
  const paired = new Set<OpsFailureEntry>();
  for (const r of rows) {
    if (r.tenantId !== null || !r.reference) continue;
    const twin = tenants.get(key(r))?.shift();
    if (!twin) continue;
    twinOf.set(r, twin);
    paired.add(twin);
  }
  return rows.flatMap((r) => {
    if (r.tenantId !== null) return paired.has(r) ? [] : [r];
    const twin = twinOf.get(r);
    return [twin ? { ...r, tenantId: twin.tenantId } : r];
  });
}

/**
 * The phase. Never throws: a send failure is recorded as an ops failure of its own
 * (so the NEXT digest carries it, and the Issues view shows it) and returned, and the
 * pass it rides on is never sunk by its reporter — the recorder's own rule.
 */
export async function sendFailureDigest(opts: FailureDigestOptions): Promise<FailureDigestOutcome> {
  const to = parseRecipients(opts.recipients);
  if (to.length === 0) return { status: 'skipped', reason: 'no-recipient' };

  const now = opts.now ?? (() => new Date());
  // Read here, not when the pass began: a pass that overlapped this one may have mailed since.
  const mark = await readMark(opts.marks);
  const readAt = now();
  const oldest = new Date(readAt.getTime() - DIGEST_LOOKBACK_MS).toISOString();
  const since = !mark ? opts.since : mark.at > oldest ? mark.at : oldest;
  const from = mark && since === mark.at ? new Date(Date.parse(since) - DIGEST_OVERLAP_MS).toISOString() : since;
  const keep = async (next: DigestMark) => {
    await opts.marks!.keepFailureDigestMark(next).catch((err: unknown) =>
      console.error('failure digest: its mark was not kept; the next digest may repeat this one', messageOf(err)));
  };
  // A digest that did not go leaves its window to the next one: an older mark stays as it is, and where there
  // is none yet, one is left at this window's start, since the next pass's fallback starts at this pass's row.
  const leaveWindow = async () => {
    if (mark === null) await keep({ at: since, seen: [] });
  };
  let failures: OpsFailureEntry[];
  let seen: string[];
  try {
    const listed = await opts.admin.listOpsFailures(opts.actor, { since: from, order: 'asc' });
    const recent = new Date(readAt.getTime() - DIGEST_OVERLAP_MS).toISOString();
    seen = listed.filter((f) => f.at >= recent).map((f) => f.id).slice(-DIGEST_SEEN_MAX);
    const mailed = new Set(mark?.seen);
    // In the overlap, a row the last digest saw is told already; one it did not see landed after it read.
    failures = listed.filter((f) => !mailed.has(f.id));
  } catch (err) {
    // A ledger that cannot be read is itself a failure worth a row — but the mail is
    // what cannot be trusted now, so say so rather than sending a digest that reads
    // "nothing happened" over a read that failed.
    const error = messageOf(err);
    await recordOwnFailure(opts, 'read', error);
    await leaveWindow();
    return { status: 'failed', since, error };
  }

  // #2064: an audited change the settle called `unknown` and whose real outcome has landed since
  // is resolved: the latest outcome row wins, so there is nothing left to look into. A read that
  // fails here keeps every row: reporting one resolved change is better than hiding an open one.
  const superseded = await supersededUnknowns(opts.admin, opts.actor, failures).catch(() => new Set<string>());
  failures = pairedFailuresMerged(failures.filter((f) => !superseded.has(f.id)));

  if (failures.length === 0 && opts.reportErrors.length === 0) {
    // A quiet pass writes nothing where a mark is held: its window is empty, so the next may start where it did.
    if (mark === null) await keep({ at: readAt.toISOString(), seen });
    return { status: 'skipped', reason: 'nothing-to-report' };
  }

  const message = failureDigestEmail({
    to,
    from: opts.from,
    since,
    until: now().toISOString(),
    failures,
    reportErrors: opts.reportErrors,
    consoleUrl: opts.consoleUrl,
  });
  try {
    await opts.transport.send(message);
  } catch (err) {
    const error = messageOf(err);
    await recordOwnFailure(opts, 'send', error);
    await leaveWindow();
    return { status: 'failed', since, error };
  }
  // A mark that could not be read is left as it is.
  if (mark !== undefined) await keep({ at: readAt.toISOString(), seen });
  return { status: 'sent', since, failures: failures.length, reportErrors: opts.reportErrors.length, to };
}

/**
 * Awaited, not fire-and-forget: the scheduled handler returns as soon as the phase
 * does, and a row still in flight at that point may never land. The recorder's own
 * failure is swallowed so it cannot mask the phase's answer — the rule the drain's
 * recorder follows — but the write is given the chance to finish.
 */
async function recordOwnFailure(
  opts: { admin: FailureDigestAdmin; actor: PlatformActorId },
  stage: 'watermark' | 'read' | 'send',
  error: string,
): Promise<void> {
  try {
    await opts.admin.recordOpsFailure({ actor: opts.actor, operation: 'alerts.digest', stage, message: error });
  } catch {
    // deliberately swallowed — see above
  }
}

/** Comma-separated addresses; whitespace tolerated, empties dropped. */
export function parseRecipients(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export interface FailureDigestInput {
  to: string[];
  from: EmailAddress;
  since: string;
  until: string;
  failures: readonly OpsFailureEntry[];
  reportErrors: PlatformSweepReport['errors'];
  consoleUrl?: string;
}

/**
 * The message. Both parts always (the transport port enforces it); the text part is
 * the one a pager-style reader sees, so it carries every fact the html does. Each
 * row is one failure: when, what operation and stage, which vertical, how it was
 * refused (status/code) and the message — the same columns the Issues view groups
 * by, so a reader can find the row again.
 */
export function failureDigestEmail(input: FailureDigestInput) {
  const total = input.failures.length + input.reportErrors.length;
  const subject = `[substrat] ${total} failure${total === 1 ? '' : 's'} since ${input.since}`;

  const failureLines = input.failures.slice(0, DIGEST_ROW_CAP).map(failureLine);
  const errorLines = input.reportErrors.slice(0, DIGEST_ROW_CAP).map(
    (e) => `${e.kind} ${e.id}: ${e.error}`,
  );
  const failuresMore = Math.max(0, input.failures.length - DIGEST_ROW_CAP);
  const errorsMore = Math.max(0, input.reportErrors.length - DIGEST_ROW_CAP);

  const textSections: string[] = [
    `The platform sweep recorded ${total} failure${total === 1 ? '' : 's'} between ${input.since} and ${input.until}.`,
  ];
  if (input.failures.length > 0) {
    textSections.push(
      `Ops failures (${input.failures.length}):`,
      ...failureLines.map((l) => `  - ${l}`),
      ...(failuresMore > 0 ? [`  … and ${failuresMore} more`] : []),
    );
  }
  if (input.reportErrors.length > 0) {
    textSections.push(
      `Sweep errors this pass (${input.reportErrors.length}):`,
      ...errorLines.map((l) => `  - ${l}`),
      ...(errorsMore > 0 ? [`  … and ${errorsMore} more`] : []),
    );
  }
  if (input.consoleUrl) textSections.push(`Console: ${input.consoleUrl}`);
  textSections.push(
    'You receive this because STAFF_ALERT_EMAIL on the control plane names this address; unset it to stop.',
  );
  const text = textSections.join('\n\n');

  const list = (lines: string[], more: number) =>
    `<ul>${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}${
      more > 0 ? `<li>… and ${more} more</li>` : ''
    }</ul>`;
  const html = [
    `<p>${escapeHtml(textSections[0]!)}</p>`,
    input.failures.length > 0
      ? `<p><strong>Ops failures (${input.failures.length})</strong></p>${list(failureLines, failuresMore)}`
      : '',
    input.reportErrors.length > 0
      ? `<p><strong>Sweep errors this pass (${input.reportErrors.length})</strong></p>${list(errorLines, errorsMore)}`
      : '',
    input.consoleUrl
      ? `<p><a href="${escapeAttr(input.consoleUrl)}">${escapeHtml(input.consoleUrl)}</a></p>`
      : '',
    `<p style="color:#6b6b6b">${escapeHtml(textSections[textSections.length - 1]!)}</p>`,
  ].join('');

  return { to: input.to, from: input.from, subject, text, html };
}

function failureLine(f: OpsFailureEntry): string {
  const where = [f.operation, f.stage].filter(Boolean).join('/');
  const refusal = [f.status !== null ? String(f.status) : null, f.code, f.origin].filter(Boolean).join(' ');
  const parts = [
    f.at,
    where,
    f.vertical ? `vertical=${f.vertical}` : null,
    f.tenantId ? `tenant=${f.tenantId}` : null,
    refusal ? `[${refusal}]` : null,
    truncate(f.message, 200),
    f.reference ? `reference=${f.reference}` : null,
  ];
  return parts.filter((p): p is string => typeof p === 'string' && p.length > 0).join(' ');
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}
