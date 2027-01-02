import { FACET_SCOPES_NEED_CLASS_REASON, OBJECT_BROKERS_LEFT_REASON, OBJECT_SCOPES_LEFT_REASON, isPrePromoteCopyRefusal, prePromoteCopySkipsIn, PRE_PROMOTE_COPY_SKIPPED_REASON, prePromoteNoCopyIn, PRE_PROMOTE_NO_COPY_REASON, promoteReviewReasonIn, type PromoteCopySkip, type PromoteNoCopy, scopeTypesRunning, storeClassNotes, type MigrationDiff, type PromotionNeeds, type PromotionReviewBinding, type StoreClassDiff, type StoreClassNote } from '@substrat-run/contracts';
import { notMovedSentence, type NotMovedInstall } from '../../../src/not-moved.js';
import type { PromotionReviewRow } from './api.generated.js';
import { diffRegistries, hasRegistryChange, type RegistryDiff, type RegistryLike } from './registry-diff.js';

/**
 * The decisions behind the promote dialog (#1677), kept out of the component so they are
 * plain functions the worker's test suite can hold to account — the dashboard has no DOM
 * test setup, and the claims below are exactly the kind a click-through cannot check.
 *
 * The registry's gate is unchanged and stays the authority: it compares two digests and
 * refuses a promote that changes the permission or migration surface until each kind is
 * acknowledged. This file is how a person READS what they are acknowledging, and the one
 * rule it is built around is that an acknowledgement is only ever sent for a change that
 * was put in front of them, ticked by them, on its own.
 */

/** What `GET /deployments/:slug/promote-review` answers (mirrors `src/promotion-review.ts`). */
export interface PromoteReviewWire {
  serving: { versionId: string } | null;
  incoming: { versionId: string };
  servingRegistry: RegistryLike | null;
  incomingRegistry: RegistryLike | null;
  /** What the incoming version's migrations add on top of the serving one's. Null = no SQL to
   *  show, which `planMigration` asks about whenever there is something to compare. */
  migrations: MigrationDiff | null;
  /** The Durable Object classes added or removed. Absent or null = not known, and said so. */
  classes?: StoreClassDiff | null;
  /** What the registry's gate will ask for, by its own rule. Absent or null from an older worker or plane. */
  needs?: PromotionNeeds | null;
  /** #1705 PR 3: whom the promotion breaks (this tenant's apps by name, others as a count). */
  exportBreaks?: ExportBreakListing | null;
  /**
   * #2333: what an acknowledgement of THIS review is bound to — read in the same answer as
   * `migrations`, so it names exactly the diff shown. Sent with the promote, which the registry
   * refuses once prod has moved. An older worker can omit it or return null.
   */
  review?: PromotionReviewBinding | null;
}

/**
 * The generated client's review, as the dialog reads it. The client types a registry from the
 * schema's INPUT side, where `entityGrants` is optional because the schema defaults it; the
 * route's output parse has already filled that default in, so the field is always on the wire
 * and this only says so to the type.
 */
export function promoteReviewOf(row: PromotionReviewRow): PromoteReviewWire {
  const registry = (r: PromotionReviewRow['servingRegistry']): RegistryLike | null => (r === null ? null : { ...r, entityGrants: r.entityGrants ?? [] });
  return { ...row, servingRegistry: registry(row.servingRegistry), incomingRegistry: registry(row.incomingRegistry) };
}

/** The installed apps a promotion breaks, as the plane lists them to this tenant. */
export interface ExportBreakListing {
  affected: { scopeId: string; vertical: string; type: string; schemaVersion: number; incoming: number | null }[];
  otherTenants?: number;
}

/** The acknowledgements a promote may carry. A flag is present only when it is `true`. */
export interface Acks {
  permissionChange?: true;
  migrationChange?: true;
  exportBreak?: true;
  /** K-79: release it though its safety copy failed. */
  withoutCopy?: true;
  /**
   * K-79 (amended): release it without the copies of these installs, whose script serves a copy that
   * holds none of their data. Always the list the checkpoint showed (`honour`), never one an answer names.
   */
  copySkipped?: string[];
  /**
   * K-79 (amended): release it without the copies of this many installs in this many teams. Always
   * the counts the checkpoint showed (`honour`). `withoutCopy` never stands in for it.
   */
  noCopy?: PromoteNoCopy;
}

/** What a promote sends: the acknowledgements given, and the review they answer (#2333). */
export type SentAcks = Acks & { review?: PromotionReviewBinding };

/**
 * #1705 PR 3: the export-break half. `listing` is the review's (read before promoting); a refusal
 * the review did not foresee carries only the gate's own sentence, which counts and names no one.
 */
export type ExportBreakSection = { kind: 'listing'; listing: ExportBreakListing } | { kind: 'server-reported'; summary: string };

/** Why a permission diff could not be drawn. */
export type Unverifiable = 'serving-has-no-registry' | 'incoming-has-no-registry' | 'neither-has-a-registry';

/**
 * The permission half of the checkpoint. `diff` is the real thing; the other two are the
 * two ways the dialog has to say "this changed and I cannot show you how" — and both still
 * require the acknowledgement, because the gate does.
 */
export type PermissionSection =
  | { kind: 'diff'; diff: RegistryDiff; from: RegistryLike; to: RegistryLike }
  | { kind: 'unverifiable'; why: Unverifiable }
  /** The registry refused on the permission digest though no diff was drawn (or could be). */
  | { kind: 'server-reported'; digests: string | null };

/**
 * The migration half (#1677). It reaches the dialog two ways, and the difference is who is
 * asking:
 *
 * - From the review, when the incoming version's migrations add to or edit the serving
 *   version's, when its manifest carries no SQL at all (pushed by an older CLI, or over
 *   the size a manifest carries), or when its Durable Object classes changed: whatever the gate's
 *   own rule (`needs`) says it will refuse. `enforced: true` then, since the answer is the gate's.
 *   Without `needs` (an older worker or plane) the SQL diff decides and `enforced` is false.
 * - From the gate's own refusal on the migration digest. `enforced: true`, with the digest
 *   pair. `sql` is the review's diff when it has one, and null when the incoming version's
 *   manifest carries no SQL — "not available", and the acknowledgement is still required.
 */
export interface MigrationSection {
  digests: string | null;
  sql: MigrationDiff | null;
  enforced: boolean;
  /** The Durable Object class half of the change; `classNotesOf` words it. */
  classes?: StoreClassDiff | null;
  /**
   * #3649 (K-64): the incoming version's declared scope types, so each migration can name the
   * types whose scopes run it. Absent for an app that declares none: it has one type, and the
   * listing is as it always was.
   */
  scopeTypes?: readonly { name: string; modules: readonly string[] }[];
}

/** The incoming version's declared scope types, as a {@link MigrationSection} carries them. */
const scopeTypesOf = (review: PromoteReviewWire): Pick<MigrationSection, 'scopeTypes'> =>
  review.incomingRegistry?.scopeTypes ? { scopeTypes: review.incomingRegistry.scopeTypes } : {};

/**
 * The class changes a section shows, in the words `substrat promote` prints. A section is a change
 * someone is asked about, so an empty SQL diff with unmoved classes says that it cannot be shown.
 */
export function classNotesOf(section: Pick<MigrationSection, 'classes' | 'sql'>): StoreClassNote[] {
  return storeClassNotes(section.classes, section.sql?.total === 0);
}

/**
 * #3649: the scope types a migration of `moduleId` runs on, as the dialog labels it — the same
 * words `substrat promote` prints. Null for an app that declares no types.
 */
export function migrationScopeTypeLabel(section: Pick<MigrationSection, 'scopeTypes'>, moduleId: string): string | null {
  const running = scopeTypesRunning(section.scopeTypes, moduleId);
  if (running === undefined) return null;
  return `scope type${running.length === 1 ? '' : 's'}: ${running.join(', ') || 'none'}`;
}

/**
 * The migration section a review yields before anything is sent. Null only when the review
 * has nothing to compare (a first promotion, or promoting what already serves) or the gate's own
 * rule says nothing moved. An empty SQL diff is not that: the digest covers the Durable Object
 * classes too. Without the gate's answer, a diff with nothing in it is the best there is, and a
 * version whose manifest carries no SQL is "SQL not available", which is asked about.
 */
export function planMigration(review: PromoteReviewWire): MigrationSection | null {
  if (review.serving === null || review.serving.versionId === review.incoming.versionId) return null;
  const sql = review.migrations;
  const asks = review.needs ? review.needs.migrationChange : sql === null || sql.total > 0;
  return asks ? { digests: null, sql, enforced: Boolean(review.needs), classes: review.classes, ...scopeTypesOf(review) } : null;
}

/** What the dialog is asked to put in front of a person. */
export interface Checkpoint {
  permission: PermissionSection | null;
  migration: MigrationSection | null;
  /** #1705 PR 3. Optional so a checkpoint built before it existed reads as "nothing breaks". */
  exportBreak?: ExportBreakSection | null;
  /**
   * K-79: the safety copy taken before this release failed, so it was refused with nothing changed.
   * `summary` is the refusal's own sentence. Never planned: only that refusal puts it here.
   */
  copyFailed?: { summary: string } | null;
  /**
   * K-79 (amended): the release would take no safety copy of these installs, so it was refused with
   * nothing changed. `summary` is the refusal's sentence. Never planned: only that refusal puts it here.
   */
  copySkipped?: { summary: string; installs: PromoteCopySkip[] } | null;
  /**
   * K-79 (amended): the release would change data it takes no safety copy of, so it was refused with
   * nothing changed. Counts only. `changed`: they differ from counts shown earlier in this promote.
   * Never planned: only that refusal puts it here.
   */
  noCopy?: { counts: PromoteNoCopy; changed?: true } | null;
  /** Kinds already acknowledged in this promote — shown as such, not asked for again. */
  acknowledged: Acks;
  /**
   * #2333: prod moved since the review this promote began with, so this checkpoint is a new
   * review and every earlier tick was dropped. The dialog says so.
   */
  reviewMoved?: true;
}

/** The export-break section a review yields before anything is sent, or null when nothing breaks. */
export function planExportBreak(review: PromoteReviewWire): ExportBreakSection | null {
  const listing = review.exportBreaks ?? null;
  if (listing === null) return null;
  return listing.affected.length > 0 || (listing.otherTenants ?? 0) > 0 ? { kind: 'listing', listing } : null;
}

/**
 * The permission section a review yields before anything is sent, or null when there is
 * nothing to ask about.
 *
 * Null is claimed in two cases only. A first promotion has nothing to diff against, and the
 * gate does not fire on one either. And when the gate's own rule says the digest did not move, or,
 * without its answer, two registries that DIFF equal. A digest that moved over registries that diff
 * equal is `server-reported`, so "nothing to show" is never the last word on a change the gate sees.
 *
 * A missing registry on either side is NOT "no change". It is a version pushed before the
 * registry was retained (or one that declares no surface): there is nothing to diff with,
 * so the person is told so and asked to acknowledge.
 */
export function planPermission(review: PromoteReviewWire): PermissionSection | null {
  if (review.serving === null || review.needs?.permissionChange === false) return null;
  const from = review.servingRegistry;
  const to = review.incomingRegistry;
  if (from === null && to === null) return { kind: 'unverifiable', why: 'neither-has-a-registry' };
  if (from === null) return { kind: 'unverifiable', why: 'serving-has-no-registry' };
  if (to === null) return { kind: 'unverifiable', why: 'incoming-has-no-registry' };
  const diff = diffRegistries(from, to);
  if (hasRegistryChange(diff)) return { kind: 'diff', diff, from, to };
  return review.needs?.permissionChange ? { kind: 'server-reported', digests: null } : null;
}

/** A refusal the registry's gate made, read out of its message (and, for a review, its reason). */
export type Refusal =
  | { kind: 'permission' | 'migration'; digests: string | null }
  | { kind: 'export-break'; summary: string }
  /** K-79: the data could not be copied before the release. */
  | { kind: 'copy-failed'; summary: string }
  /** K-79 (amended): no copy can be taken of these installs, and nobody named them yet. */
  | { kind: 'copy-skipped'; summary: string; installs: PromoteCopySkip[] }
  /** K-79 (amended): some installs would get no copy, and nobody accepted how many yet. */
  | { kind: 'no-copy'; counts: PromoteNoCopy }
  /** #2333: the review the acknowledgements were bound to is not the one prod would apply now. */
  | { kind: 'review-moved' };

const NEEDS_ACK = 'acknowledge it explicitly';
/** How the export-break refusal begins (`EXPORT_BREAK_REFUSAL`, #1705 PR 3). */
const EXPORT_BREAK = 'promotion drops or re-versions';

/**
 * Read the gate's refusal (`promotion changes the permission surface (a → b) — acknowledge
 * it explicitly to promote`, and the migrations twin). `null` is any other failure.
 * `'unrecognised'` is a refusal that asks for an acknowledgement of something this code has
 * no section for: it is surfaced as the error it is rather than guessed at, because the
 * guess is the click-through this file exists to end.
 */
export function classifyRefusal(message: string, reason?: unknown, copySkipped?: unknown, noCopy?: unknown): Refusal | 'unrecognised' | null {
  // #2333: read off the problem's `reason`, never its sentence.
  if (promoteReviewReasonIn({ reason }) !== undefined) return { kind: 'review-moved' };
  if (reason === PRE_PROMOTE_COPY_SKIPPED_REASON) {
    // A list that cannot be read is no list to acknowledge: surfaced as the error it is.
    const installs = prePromoteCopySkipsIn({ reason, copySkipped });
    return installs ? { kind: 'copy-skipped', summary: message, installs } : 'unrecognised';
  }
  if (reason === PRE_PROMOTE_NO_COPY_REASON) {
    // Counts that cannot be read are nothing to accept: surfaced as the error it is.
    const counts = prePromoteNoCopyIn({ reason, noCopy });
    return counts ? { kind: 'no-copy', counts } : 'unrecognised';
  }
  if (isPrePromoteCopyRefusal({ reason })) return { kind: 'copy-failed', summary: message };
  const at = message.indexOf(EXPORT_BREAK);
  if (at >= 0) return { kind: 'export-break', summary: message.slice(at) };
  if (!message.includes(NEEDS_ACK)) return null;
  const digests = /\(([^()]*→[^()]*)\)/.exec(message)?.[1]?.trim() ?? null;
  if (message.includes('changes the permission surface')) return { kind: 'permission', digests };
  if (message.includes('changes migrations')) return { kind: 'migration', digests };
  return 'unrecognised';
}

/** The kinds of change a checkpoint can ask about, each true or false. */
export interface PerKind {
  permission: boolean;
  migration: boolean;
  exportBreak: boolean;
  copyFailed: boolean;
  copySkipped: boolean;
  noCopy: boolean;
}

/** Whether a checkpoint asks for something no one has acknowledged yet. */
export function outstanding(c: Checkpoint): PerKind {
  return {
    permission: c.permission !== null && c.acknowledged.permissionChange !== true,
    migration: c.migration !== null && c.acknowledged.migrationChange !== true,
    exportBreak: (c.exportBreak ?? null) !== null && c.acknowledged.exportBreak !== true,
    copyFailed: (c.copyFailed ?? null) !== null && c.acknowledged.withoutCopy !== true,
    copySkipped: (c.copySkipped ?? null) !== null && !c.copySkipped!.installs.every((x) => c.acknowledged.copySkipped?.includes(x.scopeId)),
    noCopy: (c.noCopy ?? null) !== null && !sameCounts(c.acknowledged.noCopy, c.noCopy!.counts),
  };
}

const NONE_TICKED: PerKind = { permission: false, migration: false, exportBreak: false, copyFailed: false, copySkipped: false, noCopy: false };

const sameCounts = (a: PromoteNoCopy | undefined, b: PromoteNoCopy): boolean => a?.installs === b.installs && a.teams === b.teams;

/**
 * Whether a promote may go ahead: every kind still outstanding has its box ticked. The ONE
 * place the kinds are joined, read by the dialog's Promote button and by the flow's own
 * check after an answer, so a kind added later cannot be required by one and not the other.
 */
export function readyToPromote(left: PerKind, ticked: PerKind = NONE_TICKED): boolean {
  return (
    (!left.permission || ticked.permission) &&
    (!left.migration || ticked.migration) &&
    (!left.exportBreak || ticked.exportBreak) &&
    (!left.copyFailed || ticked.copyFailed) &&
    (!left.copySkipped || ticked.copySkipped) &&
    (!left.noCopy || ticked.noCopy)
  );
}

/**
 * The acknowledgements a dialog answer amounts to: a kind counts only if the checkpoint
 * SHOWED it, and only if the answer ticked it. An answer that carries a flag for a change
 * that was not shown — a dialog bug, a stale answer, a tampered one — contributes nothing.
 */
export function honour(c: Checkpoint, answer: Acks): Acks {
  const out: Acks = { ...c.acknowledged };
  if (c.permission !== null && answer.permissionChange === true) out.permissionChange = true;
  if (c.migration !== null && answer.migrationChange === true) out.migrationChange = true;
  if ((c.exportBreak ?? null) !== null && answer.exportBreak === true) out.exportBreak = true;
  if ((c.copyFailed ?? null) !== null && answer.withoutCopy === true) out.withoutCopy = true;
  // The installs acknowledged are the ones shown, whatever list the answer carries.
  if (c.copySkipped && answer.copySkipped !== undefined) out.copySkipped = c.copySkipped.installs.map((x) => x.scopeId);
  // So are the counts.
  if (c.noCopy && answer.noCopy !== undefined) out.noCopy = { ...c.noCopy.counts };
  return out;
}

export interface PromoteDeps {
  /** The permission review; a rejection blocks the promote — see `promoteWithCheckpoint`. */
  review(): Promise<PromoteReviewWire>;
  /** The promote itself, with the acknowledgements to send (`undefined` = none, as before). */
  promote(acknowledge: SentAcks | undefined): Promise<void>;
  /** The dialog. Resolves the boxes the person ticked, or `null` if they backed out. */
  ask(checkpoint: Checkpoint): Promise<Acks | null>;
}

export type PromoteOutcome = 'promoted' | 'cancelled';

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/**
 * The problem `reason` a failed call carried: `ApiError.reason`, a platform error's own
 * extension, or — for the generated team client's `ApiError`, which keeps only the parsed
 * problem body — that body's `reason`.
 */
const reasonOf = (e: unknown): unknown => {
  const err = e as { reason?: unknown; extensions?: { reason?: unknown }; body?: { reason?: unknown } | null } | null;
  return err?.reason ?? err?.extensions?.reason ?? err?.body?.reason;
};
/** K-79 (amended): the installs a skip refusal named, read where `reasonOf` reads its reason. */
const copySkippedOf = (e: unknown): unknown => {
  const err = e as { copySkipped?: unknown; extensions?: { copySkipped?: unknown }; body?: { copySkipped?: unknown } | null } | null;
  return err?.copySkipped ?? err?.extensions?.copySkipped ?? err?.body?.copySkipped;
};
/** K-79 (amended): the counts a no-copy refusal named, read the same way. */
const noCopyOf = (e: unknown): unknown => {
  const err = e as { noCopy?: unknown; extensions?: { noCopy?: unknown }; body?: { noCopy?: unknown } | null } | null;
  return err?.noCopy ?? err?.extensions?.noCopy ?? err?.body?.noCopy;
};

/**
 * Track B: a promote (a rollback, most often) of a version without the supervisor class, refused while
 * installs of the app live in facets. Nothing to acknowledge: the refusal's own text says what to do,
 * and the page titles it so that it is not read as a failure to retry.
 */
export function isFacetScopesRefusal(e: unknown): boolean {
  return reasonOf(e) === FACET_SCOPES_NEED_CLASS_REASON;
}

/** The toast a failed promote shows: the plane's sentence, under a title that says which kind of refusal it is. */
export function promoteFailureToast(e: unknown): { title: string; detail: string } {
  const detail = messageOf(e);
  // Its counterpart: a version that runs every scope in a facet, while installs are still in the object form.
  if (reasonOf(e) === OBJECT_SCOPES_LEFT_REASON) return { title: 'Not promoted: installs are still in the object form', detail };
  if (reasonOf(e) === OBJECT_BROKERS_LEFT_REASON) return { title: 'Not promoted: delivery brokers are still in the object form', detail };
  return isFacetScopesRefusal(e)
    ? { title: 'Not promoted: installs live in facets', detail }
    : { title: 'Promotion failed', detail };
}

/**
 * Promote through the checkpoint.
 *
 * 1. Read the review. If that fails the promote does not happen: the review is the only
 *    thing that can say "no permission change", and a read that did not answer says nothing.
 * 2. A permission section, migrations the review shows, or apps it breaks → ask, and stop unless each
 *    was acknowledged.
 * 3. Promote with exactly the acknowledgements that were given (none, when none — the
 *    promote of an unchanged surface is the request it always was).
 * 4. If the gate refuses for a kind that was not shown (a migration digest that moved with no
 *    SQL to show; the permission digest can differ where no diff could be drawn), show that
 *    kind in the same dialog and ask again. A refusal for a kind already acknowledged is not
 *    retried — the state moved under the person, and they are told.
 *    K-79: a release whose safety copy failed is refused the same way, and asked about the same way:
 *    going on without the copy is its own box, never one of the others. So is one that would take no
 *    copy of some install (amended): its box lists the installs, and acknowledges exactly those.
 *    And one that would change installs it takes no copy of at all: its box gives the counts and
 *    sends exactly those. Counts that changed by the time they are sent are asked about again, unticked.
 * 5. #2333: every promote carries the review's binding. If prod moved since the review was read
 *    (the registry refuses the binding, or a first promote's review meets a digest refusal),
 *    the review is read again and the new one asked from scratch: no tick given against the old
 *    review is carried over, because it acknowledged a diff that is no longer the one applied.
 */
export async function promoteWithCheckpoint(deps: PromoteDeps): Promise<PromoteOutcome> {
  let review = await deps.review();
  const planOf = (r: PromoteReviewWire): Checkpoint => ({
    permission: planPermission(r),
    migration: planMigration(r),
    exportBreak: planExportBreak(r),
    acknowledged: {},
  });

  let checkpoint: Checkpoint = planOf(review);
  const asks = (c: Checkpoint) => c.permission !== null || c.migration !== null || (c.exportBreak ?? null) !== null;

  // A section is acknowledged only when the dialog shows it and the person ticks it; the
  // rest of the function never sets a flag any other way.
  const confirm = async (): Promise<boolean> => {
    const answer = await deps.ask(checkpoint);
    if (answer === null) return false;
    checkpoint = { ...checkpoint, acknowledged: honour(checkpoint, answer) };
    return readyToPromote(outstanding(checkpoint));
  };

  if (asks(checkpoint) && !(await confirm())) {
    return 'cancelled';
  }

  // Six kinds exist, so a seventh refusal is not a next step but a loop; and prod moving under
  // the review a third time is reported rather than chased. A move starts a new review, so it
  // does not count as one of the kinds' rounds.
  let moves = 0;
  for (let round = 0; round < 7; ) {
    const sent: SentAcks = { ...checkpoint.acknowledged, ...(review.review ? { review: review.review } : {}) };
    try {
      await deps.promote(sent.permissionChange || sent.migrationChange || sent.exportBreak || sent.withoutCopy || sent.copySkipped || sent.noCopy || sent.review ? sent : undefined);
      return 'promoted';
    } catch (e) {
      const refusal = classifyRefusal(messageOf(e), reasonOf(e), copySkippedOf(e), noCopyOf(e));
      if (refusal === null || refusal === 'unrecognised') throw e;
      // A first promote's review had nothing to diff; a digest refusal means something serves now.
      const moved = refusal.kind === 'review-moved' || (review.serving === null && refusal.kind !== 'export-break' && refusal.kind !== 'copy-failed' && refusal.kind !== 'copy-skipped' && refusal.kind !== 'no-copy');
      if (moved) {
        if (++moves > 2) throw new Error('Prod kept changing while this promotion was reviewed — reload and try again.');
        review = await deps.review();
        checkpoint = { ...planOf(review), reviewMoved: true };
        if (asks(checkpoint) && !(await confirm())) return 'cancelled';
        continue;
      }
      if (refusal.kind === 'export-break') {
        if (sent.exportBreak === true) throw e;
        checkpoint = { ...checkpoint, exportBreak: { kind: 'server-reported', summary: refusal.summary } };
      } else if (refusal.kind === 'copy-failed') {
        if (sent.withoutCopy === true || !review.review) throw e;
        checkpoint = { ...checkpoint, copyFailed: { summary: refusal.summary } };
      } else if (refusal.kind === 'copy-skipped') {
        // A list that names an install the last answer did not is asked again, with the whole list.
        if (!review.review || refusal.installs.every((x) => sent.copySkipped?.includes(x.scopeId))) throw e;
        checkpoint = { ...checkpoint, copySkipped: { summary: refusal.summary, installs: refusal.installs } };
      } else if (refusal.kind === 'no-copy') {
        // The counts already sent, refused again, would loop. Any others are a new question.
        if (!review.review || sameCounts(sent.noCopy, refusal.counts)) throw e;
        const { noCopy: _refused, ...acknowledged } = checkpoint.acknowledged;
        const changed = checkpoint.noCopy ? { changed: true as const } : {};
        checkpoint = { ...checkpoint, acknowledged, noCopy: { counts: refusal.counts, ...changed } };
      } else {
        const flag = refusal.kind === 'permission' ? 'permissionChange' : 'migrationChange';
        if (sent[flag] === true) throw e;
        checkpoint =
          refusal.kind === 'permission'
            ? { ...checkpoint, permission: { kind: 'server-reported', digests: refusal.digests } }
            : { ...checkpoint, migration: { digests: refusal.digests, sql: review.migrations, enforced: true, classes: review.classes, ...scopeTypesOf(review) } };
      }
      if (!(await confirm())) return 'cancelled';
      round++;
    }
  }
  throw new Error('The registry kept refusing the promotion — reload and try again.');
}

/** An install a promote took no safety copy of (K-79), as the promote's answer names it. */
export interface SkippedSafetyCopy {
  scopeId: string;
  reason: string;
}

/** The suspended and archived installs a promote did not copy (K-79), as its answer counts them. */
export interface HeldInstalls {
  suspended: number;
  archived: number;
  otherTeams: number;
}

/**
 * The first adapter whose suspended or archived scope waits for its migration. A version does not record
 * the one it was built with, so the sentence names it and claims nothing of this app.
 */
const HELD_WAITS_SINCE = '0.308.0';

/** What is said of them, in the words `substrat promote` prints, or null when there are none. */
function heldSentence({ suspended, archived, otherTeams }: HeldInstalls): string | null {
  const all = suspended + archived + otherTeams;
  if (all === 0) return null;
  const own = [...(suspended > 0 ? [`${suspended} suspended`] : []), ...(archived > 0 ? [`${archived} archived`] : [])].join(', ');
  const split = otherTeams === 0 ? own : `${own ? `${own}, ` : ''}${otherTeams} in other teams`;
  const subject = all === 1 ? '1 install is suspended or archived and was' : `${all} installs are suspended or archived and were`;
  return (
    `${subject} not copied by this release (${split}). ${all === 1 ? 'It is' : 'Each is'} copied before it is made active again. ` +
    `If the app is built with @substrat-run/adapter-cloudflare older than ${HELD_WAITS_SINCE}, it may be migrated before that, without a copy.`
  );
}

/**
 * The toast a promote that landed shows. One that took no safety copy of an install says so, one
 * line per install: that it was not copied, why, and that the migration runs on it without a copy.
 * Nothing is asked: it only happens on the promote that serves such an install's data again.
 */
export function promotedToast(
  slug: string,
  channel: string,
  skipped: readonly SkippedSafetyCopy[] = [],
  /** Installs it did not move onto the new version: they stay on the version they had. */
  notMoved: readonly NotMovedInstall[] = [],
  held?: HeldInstalls,
  /** What the release changed for the installs already here, as the control plane words it. */
  warnings: readonly string[] = [],
): { status: 'success' | 'warning'; title: string; detail: string } {
  const left = held ? heldSentence(held) : null;
  const served = [`${slug} now serves ${channel} from this version.`, ...(left ? [left] : [])].join(' ');
  if (skipped.length === 0 && notMoved.length === 0 && warnings.length === 0) return { status: 'success', title: `Promoted to ${channel}`, detail: served };
  const count = (n: number): string => (n === 1 ? '1 install' : `${n} installs`);
  const unmoved = new Set(notMoved.filter((s) => !s.overtaken).map((s) => s.scopeId));
  const lines = [
    ...skipped.map((s) =>
      `Install ${s.scopeId} was not copied before the release: ${s.reason}. ` +
      (unmoved.has(s.scopeId) ? 'It was not moved onto the new version either, so the migration has not run on it.' : 'The migration runs on it without a copy.'),
    ),
    ...notMoved.map(notMovedSentence),
    ...warnings,
  ];
  const said = [
    ...(skipped.length > 0 ? [`without a copy of ${count(skipped.length)}`] : []),
    ...(notMoved.length > 0 ? [`${count(notMoved.length)} not moved`] : []),
    ...(warnings.length > 0 ? ['with a warning'] : []),
  ];
  return { status: 'warning', title: `Promoted to ${channel}, ${said.join(', ')}`, detail: [served, ...lines].join(' ') };
}
