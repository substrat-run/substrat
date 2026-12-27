import { diffRegistries, storeClassNotes, unitemisedRegistryChanges } from '@substrat-run/contracts';
import type {
  ExportBreak,
  MigrationDiff,
  PermissionRegistry,
  PromoteCopySkip,
  PromoteNoCopy,
  PromotionAcknowledgement,
  PromotionReviewBinding,
  RegistryDiff,
  StoreClassDiff,
  StoreClassNote,
} from '@substrat-run/contracts';

/**
 * What the promote dialog knows about whom a promotion breaks (#1705 PR 3): the impact read,
 * or why it could not be read, or that it is still loading.
 */
export type ImpactState =
  | { kind: 'loading' }
  | { kind: 'ready'; affected: ExportBreak[]; otherTenants: number }
  | { kind: 'error'; message: string };

/**
 * Whether the export-break acknowledgement is required before Promote is enabled: exactly when
 * the read names an app. An impact that could not be read does not block the button. The
 * registry's own gate still refuses a breaking promote, and its refusal is what the operator
 * then reads.
 */
export function exportBreakAckNeeded(impact: ImpactState): boolean {
  return impact.kind === 'ready' && (impact.affected.length > 0 || impact.otherTenants > 0);
}

/**
 * #2333: the acknowledgement a promote sends — what was ticked, bound to the review it was ticked
 * against when there is one. The dialog waits for a binding whenever a digest changed.
 */
export function boundAcknowledgement(ack: PromotionAcknowledgement, review: ReviewState): PromotionAcknowledgement {
  return review.kind === 'ready' && review.binding ? { ...ack, review: review.binding } : ack;
}

/** Every acknowledgement is ticked, and a changed digest has the review it answers. */
export function promoteAckSatisfied(
  needs: { permission: boolean; migration: boolean; exportBreak: boolean },
  ack: PromotionAcknowledgement,
  review: ReviewState,
): boolean {
  return (
    ((!needs.permission && !needs.migration) || (review.kind === 'ready' && review.binding !== null)) &&
    (!needs.permission || !!ack.permissionChange) &&
    (!needs.migration || !!ack.migrationChange) &&
    (!needs.exportBreak || !!ack.exportBreak)
  );
}

/**
 * What the promote dialog can show of the two diffs the digests only hint at (#1677). Read
 * from the staff API's `/registry` and `/migrations?base=` routes, and stated so an absent
 * answer never reads as an empty one: a `null` registry is a version that declared none
 * (pushed before D-39) — "cannot diff" — and a `null` migrations list is a version that
 * carries no SQL — "not available". Neither is "no change". The acknowledgement is decided
 * by the digests alone (`promoteAckSatisfied`), so it stays required when a diff is unrenderable.
 */
export type PermissionReview =
  // `unitemised`: registry fields the digest hashes but the diff does not list — an empty diff
  // beside a moved digest is not "no change".
  | { kind: 'diff'; diff: RegistryDiff; unitemised: string[] }
  | { kind: 'cannot-diff' };
export type MigrationReview = {
  /** The Durable Object classes added or removed, worded; the part of the digest no SQL shows. */
  classes: StoreClassNote[];
} & (
  /**
   * `scopeTypes` (#3649, K-64): the incoming version's declared scope types, so each migration
   * names the types whose scopes run it. Absent for an app that declares none.
   */
  | { kind: 'diff'; diff: MigrationDiff; scopeTypes?: PermissionRegistry['scopeTypes'] }
  | { kind: 'unavailable' }
);

export function permissionReviewOf(
  serving: PermissionRegistry | null,
  incoming: PermissionRegistry | null,
): PermissionReview {
  if (!serving || !incoming) return { kind: 'cannot-diff' };
  const diff = diffRegistries(serving, incoming);
  return { kind: 'diff', diff, unitemised: unitemisedRegistryChanges(serving, incoming, diff) };
}

/** Read only for a digest that moved, so an empty SQL diff beside unmoved classes says it cannot be shown. */
export function migrationReviewOf(
  migrations: MigrationDiff | null,
  classes: StoreClassDiff | null | undefined,
  scopeTypes?: PermissionRegistry['scopeTypes'],
): MigrationReview {
  const notes = storeClassNotes(classes, migrations?.total === 0);
  if (!migrations) return { kind: 'unavailable', classes: notes };
  return { kind: 'diff', diff: migrations, classes: notes, ...(scopeTypes ? { scopeTypes } : {}) };
}

export type ReviewState =
  | { kind: 'loading' }
  | {
      kind: 'ready';
      permission: PermissionReview | null;
      migration: MigrationReview | null;
      /**
       * #2333: what the acknowledgements given against this review are bound to — the migrations
       * read's own answer, so it names the diff shown. Null from a plane that hands none out.
       */
      binding: PromotionReviewBinding | null;
    }
  | { kind: 'error'; message: string };

/** The reads a review needs; `Api` satisfies it. Each must throw when the read did not happen. */
export interface ReviewReader {
  versionRegistry(slug: string, versionId: string): Promise<{ registry: PermissionRegistry | null }>;
  versionMigrations(
    slug: string,
    versionId: string,
    base?: string,
  ): Promise<{ migrations: MigrationDiff | null; classes?: StoreClassDiff; review?: PromotionReviewBinding }>;
}

/**
 * Reads only the diffs whose digest differs. A failed required read is `error`. The
 * migrations read is made whenever anything is to be acknowledged, since it is what hands out the
 * binding the acknowledgement carries (#2333); its diff is shown only when the migrations changed.
 */
export async function readReview(
  reader: ReviewReader,
  slug: string,
  servingId: string,
  incomingId: string,
  needs: { permission: boolean; migration: boolean },
): Promise<ReviewState> {
  try {
    // For a migration-only review, the registry supplies optional scope-type labels (#3649).
    const incomingRegistry = needs.permission
      ? reader.versionRegistry(slug, incomingId)
      : needs.migration
        ? reader.versionRegistry(slug, incomingId).catch(() => null)
        : null;
    const [serving, incoming, migrations] = await Promise.all([
      needs.permission ? reader.versionRegistry(slug, servingId) : null,
      incomingRegistry,
      needs.permission || needs.migration ? reader.versionMigrations(slug, incomingId, servingId) : null,
    ]);
    return {
      kind: 'ready',
      permission: serving && incoming ? permissionReviewOf(serving.registry, incoming.registry) : null,
      migration: needs.migration && migrations ? migrationReviewOf(migrations.migrations, migrations.classes, incoming?.registry?.scopeTypes) : null,
      binding: migrations?.review ?? null,
    };
  } catch (e) {
    return { kind: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}

/** What a release takes no safety copy of, as the promote's copy refusals have shown it (K-79). */
export interface CopyGap {
  none: PromoteNoCopy | null;
  skips: PromoteCopySkip[] | null;
}

/**
 * After a copy refusal (K-79): the refused acknowledgement is asked again from scratch, so a tick given
 * for an earlier list or count never carries over. The other one stays, ticked, with what it was shown,
 * or a release that meets both refusals would go back and forth, taking its copies again each round.
 */
export function afterCopyRefusal(
  ack: PromotionAcknowledgement,
  gap: CopyGap | null,
  refused: CopyGap,
): { ack: PromotionAcknowledgement; gap: CopyGap } {
  const { noCopy, copySkipped, ...rest } = ack;
  return {
    ack: {
      ...rest,
      ...(refused.none || noCopy === undefined ? {} : { noCopy }),
      ...(refused.skips || copySkipped === undefined ? {} : { copySkipped }),
    },
    gap: { none: refused.none ?? gap?.none ?? null, skips: refused.skips ?? gap?.skips ?? null },
  };
}
