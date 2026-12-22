import type { ExportBreak, MigrationDiff, PermissionRegistry, PromotionNeeds, PromotionReviewBinding, StoreClassDiff } from '@substrat-run/contracts';

/**
 * The installed apps a promotion would break (#1705 PR 3), as the plane lists them to this
 * tenant: its own apps by name, any other tenant's only as a count.
 */
export interface ExportBreaks {
  affected: ExportBreak[];
  otherTenants?: number;
}

/**
 * What the promote dialog needs to show a permission diff BEFORE a promote (#1677): the
 * version `prod` serves now (the one the registry's digest gate compares against),
 * the version being promoted, and the declared permission registry of each.
 *
 * `serving: null` is a first promotion — the gate is about change, not existence, so there
 * is nothing to diff. A `null` registry is a version that declared none (pushed before
 * D-39, or no surface): "cannot diff", which the dialog turns into a required
 * acknowledgement rather than into "no change".
 */
export interface PromotionReview {
  serving: { versionId: string } | null;
  incoming: { versionId: string };
  servingRegistry: PermissionRegistry | null;
  incomingRegistry: PermissionRegistry | null;
  /**
   * The SQL migrations the incoming version adds on top of the serving one (#1677). `null`
   * when there is nothing to compare (a first promotion, or promoting what already serves)
   * or when the incoming version's manifest carries no SQL. Null is never "no migrations":
   * with something serving and a different version incoming, the dialog says the SQL is not
   * available and asks.
   */
  migrations: MigrationDiff | null;
  /**
   * The Durable Object classes the incoming version adds or removes. `null` when there is nothing
   * to compare, or from a plane that does not report them: "not known", never "none".
   */
  classes: StoreClassDiff | null;
  /**
   * The acknowledgements the registry's gate will ask for, by its own rule. The dialog asks by this
   * and not by what the diffs can show: a digest covers more than a diff itemises. `null` from a
   * plane that does not answer it, or on a first promotion.
   */
  needs: PromotionNeeds | null;
  /**
   * #1705 PR 3: whom this promotion breaks, or null when nothing would (a first promotion, or no
   * installed app imports what it drops). Read BEFORE the promote so the dialog asks up front.
   */
  exportBreaks: ExportBreaks | null;
  /**
   * #2333: what an acknowledgement of this review is bound to — the base and digest the
   * migrations read answered beside `migrations`, so it describes exactly the diff shown. The
   * promote sends it, and the registry refuses it once prod has moved. Null only from a plane that hands none out.
   */
  review: PromotionReviewBinding | null;
}

/**
 * The reads a review is built from. EACH must throw when the read did not happen:
 * a reader that folds a failure into `null` turns "the plane never answered" into
 * "this version declares no registry", and the caller cannot tell the two apart. The
 * lenient reads elsewhere in the authority seam do exactly that, on purpose, for a tab
 * that would rather render empty; this one is the input to an acknowledgement.
 */
export interface PromotionReviewReader {
  /** The version the `prod` channel points at, or null when no version has been promoted. */
  prodVersionId(): Promise<string | null>;
  registry(versionId: string): Promise<PermissionRegistry | null>;
  /** What `versionId` adds on top of `baseId` (null when its manifest carries no SQL), and what is read with it. */
  migrations(versionId: string, baseId: string | null): Promise<Pick<PromotionReview, 'migrations' | 'classes' | 'needs' | 'review'>>;
  /** #1705 PR 3: the plane's impact read for promoting `versionId`. Throws when it did not answer. */
  exportBreaks(versionId: string): Promise<ExportBreaks>;
}

export async function readPromotionReview(
  reader: PromotionReviewReader,
  incomingVersionId: string,
): Promise<PromotionReview> {
  const servingId = await reader.prodVersionId();
  // Nothing serves yet: nothing to diff against, and the gate does not fire either.
  // Even a first promotion needs a binding if the person later waives a failed copy.
  if (servingId === null) {
    return {
      serving: null,
      incoming: { versionId: incomingVersionId },
      servingRegistry: null,
      incomingRegistry: null,
      migrations: null,
      classes: null,
      needs: null,
      exportBreaks: null,
      review: (await reader.migrations(incomingVersionId, null)).review,
    };
  }
  const same = servingId === incomingVersionId;
  const [servingRegistry, incomingRegistry, migrations, breaks] = await Promise.all([
    reader.registry(servingId),
    same ? undefined : reader.registry(incomingVersionId),
    reader.migrations(incomingVersionId, servingId),
    same ? undefined : reader.exportBreaks(incomingVersionId),
  ]);
  return {
    serving: { versionId: servingId },
    incoming: { versionId: incomingVersionId },
    servingRegistry,
    // Promoting the version prod already serves changes nothing; one read answers both.
    incomingRegistry: incomingRegistry === undefined ? servingRegistry : incomingRegistry,
    migrations: same ? null : migrations.migrations,
    classes: same ? null : migrations.classes,
    needs: migrations.needs,
    exportBreaks: breaks && (breaks.affected.length > 0 || (breaks.otherTenants ?? 0) > 0) ? breaks : null,
    review: migrations.review,
  };
}
