import type { PlatformActorId } from '@substrat-run/contracts';
import { DIRECTORY_LAKE_ARCHIVED, sealAdminArchive, type DirectoryLakeDataset, type DirectoryLakeSink, type HostAdmin } from '@substrat-run/kernel';

/**
 * K-70 (tenants × time data leaves the objects): the backfill of the rows a directory data set
 * held before its capture was switched on. One page per call, read by rowid after `after`; the
 * caller follows `next` until `done` (`scripts/directory-lake-backfill.mjs`).
 *
 * - **A dry run unless asked.** A dry run reads the page and reports what a real run would ship
 *   (count and time span) and whether the data set captures; it ships and marks nothing.
 * - **Shipped straight to the sink, never queued.** Two directory writes a row for a table's
 *   whole history would buy nothing the page does not already have.
 * - **Only for a capturing data set**, on a real run: a row written after the walk passes it
 *   reaches the lake only through the outbox, so a backfill of a data set not capturing would
 *   leave a hole while its mark said there was none.
 * - **Recorded page by page, without a gap.** Each shipped page is recorded in the directory
 *   (`advanceDirectoryLakeBackfill`, one `backfillDirectoryLake` admin row), and a real page must
 *   start where the last recorded one ended, so the page that reaches the table's end records a
 *   `backfilledAt` a later prune may rely on. A dry run may start anywhere.
 * - **Idempotent.** Re-running a page re-ships the same rows; the lake keeps a key's latest
 *   version, and a duplicate is the same version.
 *
 * **The admin archive's own walk** (`archive: true`, the admin log only; K-70). The admin log's whole
 * archive (`directory-lake-archive.ts`) seals each admin row the drain ships from the moment it is on;
 * the rows the directory held before that went to the lake as projections only. This walk re-ships
 * those rows, each with its whole copy sealed under its owner's archive key, from rowid 0 to where the
 * archive began, with its own mark (`advanceDirectoryLakeArchiveBackfill`, one `backfillAdminArchive`
 * admin row a page). Its end is what the admin log's prune waits for (`not-archived`). The same rules
 * as above, plus one: it is refused while the archive is off, dry run included, since only the
 * archive's record says where its walk ends.
 */
export const DIRECTORY_LAKE_BACKFILL_PAGE_MAX = 1_000;

export interface DirectoryLakeBackfillInput {
  dataset: DirectoryLakeDataset;
  dryRun: boolean;
  after: number;
  limit: number;
  /** The admin archive's own walk: whole rows, sealed per owner, under the archive's mark. */
  archive?: boolean;
}

export interface DirectoryLakeBackfillAnswer {
  dataset: DirectoryLakeDataset;
  dryRun: boolean;
  capturing: boolean;
  rows: number;
  /** The span of the rows' own times on this page, or null when it was empty. */
  from: string | null;
  to: string | null;
  next: number | null;
  done: boolean;
  /** Where a real run's page landed; null on a dry run or an empty page. */
  ref: string | null;
  /** The source rowid the next real page must start after, as the directory records it. */
  resumeAfter: number;
  /** When the data set's backfill reached the end, as recorded; null until it has. */
  backfilledAt: string | null;
  /** On the archive's walk only: rows shipped sealed whole, and rows whose owner's key was shredded. */
  archive?: { archived: number; shredded: number };
}

/** Why a real run cannot proceed: the host or the deployment lacks a part, or capture is off. */
export class DirectoryLakeBackfillRefused extends Error {
  constructor(readonly reason: 'unsupported' | 'no-sink' | 'not-capturing' | 'not-archiving' | 'out-of-order' | 'unfit', message: string) {
    super(message);
    this.name = 'DirectoryLakeBackfillRefused';
  }
}

export async function backfillDirectoryLake(
  deps: { admin: HostAdmin; actor: PlatformActorId; sink: DirectoryLakeSink | undefined },
  input: DirectoryLakeBackfillInput,
): Promise<DirectoryLakeBackfillAnswer> {
  const { admin, actor, sink } = deps;
  if (!admin.directoryLakeBackfill || !admin.directoryLakeCapture || !admin.advanceDirectoryLakeBackfill) {
    throw new DirectoryLakeBackfillRefused('unsupported', 'this host has no directory outbox to the lake');
  }
  const archive = input.archive === true;
  if (archive && input.dataset !== DIRECTORY_LAKE_ARCHIVED) {
    throw new DirectoryLakeBackfillRefused('unfit', `only ${DIRECTORY_LAKE_ARCHIVED} has a whole archive, not ${input.dataset}`);
  }
  if (archive && (!admin.sealAdminArchive || !admin.advanceDirectoryLakeArchiveBackfill)) {
    throw new DirectoryLakeBackfillRefused('unsupported', 'this host cannot seal the admin archive');
  }
  const held = (await admin.directoryLakeCapture(actor)).find((c) => c.dataset === input.dataset);
  // The mark this walk is recorded against: the archive's own, or the data set's capture.
  const mark = archive ? held?.archive : held;
  if (archive && !mark) {
    throw new DirectoryLakeBackfillRefused('not-archiving', 'the admin archive is off (DIRECTORY_LAKE_ADMIN_ARCHIVE, with admin_log capturing); switch it on and let a pass record it first');
  }
  if (!input.dryRun) {
    if (!sink) throw new DirectoryLakeBackfillRefused('no-sink', 'this deployment binds no directory lake stream');
    if (!held) {
      throw new DirectoryLakeBackfillRefused('not-capturing', `${input.dataset} is not capturing; switch its capture on before a real backfill`);
    }
  }
  const page = archive
    ? await admin.directoryLakeBackfill(actor, input.dataset, input.after, input.limit, { archive: true })
    : await admin.directoryLakeBackfill(actor, input.dataset, input.after, input.limit);
  // A directory on the code before the archive ignores the option and names no record; its page
  // could not be recorded against one, so it is not shipped either.
  if (archive && !page.archive) {
    throw new DirectoryLakeBackfillRefused('unsupported', 'this directory does not name the admin archive record its page was read against');
  }
  const answer: DirectoryLakeBackfillAnswer = {
    dataset: input.dataset,
    dryRun: input.dryRun,
    capturing: held !== undefined,
    rows: page.rows.length,
    from: page.rows[0]?.at ?? null,
    to: page.rows[page.rows.length - 1]?.at ?? null,
    next: page.next,
    done: page.done,
    ref: null,
    resumeAfter: mark?.backfillAfter ?? 0,
    backfilledAt: mark?.backfilledAt ?? null,
  };
  if (input.dryRun) return answer;
  const name = archive ? 'admin archive' : input.dataset;
  if (mark!.backfilledAt === null && input.after !== mark!.backfillAfter) {
    // Checked before shipping, so a page from the wrong place is not sent at all. The directory
    // checks it again when it records the page, which is the check that counts.
    throw new DirectoryLakeBackfillRefused('out-of-order', `the ${name} backfill resumes after rowid ${mark!.backfillAfter}, not ${input.after}`);
  }
  if (page.rows.length > 0) {
    let rows = page.rows;
    if (archive) {
      // Throws on a row without its whole copy (a directory on the code before this one), so nothing ships.
      const sealed = await sealAdminArchive(rows, (items) => admin.sealAdminArchive!(actor, items));
      rows = sealed.rows;
      answer.archive = { archived: sealed.archived, shredded: sealed.shredded };
    }
    const { ref, refused } = await sink!.ship(rows);
    // No outbox keeps a backfilled row, so moving past one the lake cannot hold would leave a hole.
    if (refused && refused.length > 0) throw new DirectoryLakeBackfillRefused('unfit', `the lake cannot hold ${refused.length} ${input.dataset} row(s) after rowid ${input.after}; the backfill stays there`);
    answer.ref = ref;
  }
  const state = archive
    ? await admin.advanceDirectoryLakeArchiveBackfill!(actor, { after: input.after, next: page.next, done: page.done, archive: page.archive! })
    : // The capture read before the page: a capture switched off and on since refuses the page (#4907).
      await admin.advanceDirectoryLakeBackfill(actor, input.dataset, { after: input.after, next: page.next, done: page.done, since: held!.since });
  answer.resumeAfter = state.backfillAfter;
  answer.backfilledAt = state.backfilledAt;
  return answer;
}
