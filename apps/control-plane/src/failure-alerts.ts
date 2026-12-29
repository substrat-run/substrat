import type { OpsFailureEntry, PlatformActorId } from '@substrat-run/contracts';
import type { EmailAddress, EmailTransport } from '@substrat-run/adapter-email';
import type { HostAdmin, PlatformSweepReport } from '@substrat-run/kernel';
import { SYNC_OPERATION_PREFIX, supersededUnknowns } from '@substrat-run/control-plane-api';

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
 * The watermark is the previous pass's sweep-run trace (#1232) — the durable mark
 * every pass leaves — so "since the previous pass" is read from storage rather than
 * remembered by an isolate that does not persist. It is read BEFORE the sweep runs
 * (`failureDigestWatermark`, then `sendFailureDigest` after): a drained CP-less
 * batch written during this pass carries the `at` its vertical stamped, which can
 * sit later than the previous pass's own rows, and reading it as "the previous
 * pass" would move the window past failures nobody has mailed. It is capped from
 * below at one cron interval before this pass began: with no sweep-run rows at all
 * (a deployment with nothing to sweep) the window would otherwise be unbounded, and
 * the same failures would be re-sent every quarter hour. The residual imprecision
 * is at the edge and is deliberate in the alerting direction — a failure recorded
 * in the previous pass's tail, after its last sweep-run row, is reported twice,
 * never zero times. The ledger, not the mail, is the record.
 */

/** The cron cadence in `wrangler.jsonc` (`*\/15 * * * *`) — the first-run and no-rows fallback window. */
export const SWEEP_INTERVAL_MS = 15 * 60 * 1000;

/** How many failures the digest lists in full before it counts the rest. */
const DIGEST_ROW_CAP = 50;

/**
 * How many of the most recently WRITTEN sweep-run rows the watermark considers. A
 * row's id is a ULID stamped at write time while its `at` may be older (a drained
 * batch carries the pass time its vertical stamped), so the newest row by id is not
 * always the newest `at`; the max over the previous pass's tail is.
 */
const WATERMARK_ROWS = 25;

/** The ledger a digest reads, and the one it writes its own failures to. */
export type FailureDigestAdmin = Pick<HostAdmin, 'listOpsFailures' | 'listSweepRuns' | 'recordOpsFailure' | 'auditedOperations'>;

export interface FailureDigestOptions {
  admin: FailureDigestAdmin;
  actor: PlatformActorId;
  transport: EmailTransport;
  from: EmailAddress;
  /** The raw `STAFF_ALERT_EMAIL` value — comma-separated addresses; blank/unset ⇒ skipped. */
  recipients: string | undefined;
  /** The lower bound of the window — `failureDigestWatermark`, read before the sweep. */
  since: string;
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
 * The lower bound of this pass's window, read BEFORE the sweep so nothing this pass
 * writes can be mistaken for the previous one: the newest `at` among the last few
 * sweep-run rows written, floored at one cron interval before the pass. A read that
 * fails falls back to the floor rather than failing the phase — one interval of
 * failures is still mailed — and is recorded as a ledger row of its own, so the
 * digest it feeds carries it.
 */
export async function failureDigestWatermark(opts: {
  admin: FailureDigestAdmin;
  actor: PlatformActorId;
  /** When this pass begins — the floor is one cron interval before it. */
  passStartedAt: Date;
}): Promise<string> {
  const floor = new Date(opts.passStartedAt.getTime() - SWEEP_INTERVAL_MS).toISOString();
  let previous: string | undefined;
  try {
    // #3324: the pass's `platform-request` row too, written on every pass before its digest. The
    // connector rows below are written after it, and a pass writes about two per connection, so
    // they can fill the tail; this row still marks the previous pass when they do.
    const [rows, passRows] = await Promise.all([
      opts.admin.listSweepRuns(opts.actor, { limit: WATERMARK_ROWS }),
      opts.admin.listSweepRuns(opts.actor, { kind: 'platform-request', limit: 1 }),
    ]);
    for (const row of [...rows, ...passRows]) {
      // #2672: a poll a vertical requested is written between passes, so it marks no pass: read as
      // the previous pass, it would move the window past a failure filed since that pass. The
      // sweep-run read cannot exclude them, so more than WATERMARK_ROWS of them since the pass leave
      // no pass row in the tail, and the window falls back to the floor: mailed twice, never zero.
      if (row.operation?.startsWith(SYNC_OPERATION_PREFIX)) continue;
      // #3324: the connector sweep runs after the digest, so its rows are later than what that
      // digest covered: read as the previous pass, a connector row would move the window past a
      // connector failure filed before it in the same sweep, and that failure would never be mailed.
      if (row.kind === 'connector' || row.kind === 'connector-attempt') continue;
      // A pass that threw wrote its row without totals, and sent no digest: read as the previous pass, it
      // would move the window past what was filed while it ran.
      if (row.kind === 'platform-request' && row.platformRequests == null) continue;
      if (previous === undefined || row.at > previous) previous = row.at;
    }
  } catch (err) {
    await recordOwnFailure(opts, 'watermark', messageOf(err));
    previous = undefined;
  }
  return previous !== undefined && previous > floor ? previous : floor;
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
  const { since } = opts;
  let failures: OpsFailureEntry[];
  try {
    failures = await opts.admin.listOpsFailures(opts.actor, { since, order: 'asc' });
  } catch (err) {
    // A ledger that cannot be read is itself a failure worth a row — but the mail is
    // what cannot be trusted now, so say so rather than sending a digest that reads
    // "nothing happened" over a read that failed.
    const error = messageOf(err);
    await recordOwnFailure(opts, 'read', error);
    return { status: 'failed', since, error };
  }

  // #2064: an audited change the settle called `unknown` and whose real outcome has landed since
  // is resolved: the latest outcome row wins, so there is nothing left to look into. A read that
  // fails here keeps every row: reporting one resolved change is better than hiding an open one.
  const superseded = await supersededUnknowns(opts.admin, opts.actor, failures).catch(() => new Set<string>());
  failures = pairedFailuresMerged(failures.filter((f) => !superseded.has(f.id)));

  if (failures.length === 0 && opts.reportErrors.length === 0) {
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
    return { status: 'failed', since, error };
  }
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
