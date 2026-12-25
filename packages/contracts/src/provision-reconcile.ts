import { z } from 'zod';
import { instant } from './ids.js';

/**
 * K-69 (no scheduled walk over tenants), step 5 of rfc/tenant-scale.md: a promote's provision
 * reconcile (#1172, #1653) reaches a scope on its next wake instead of in a batched pass.
 *
 * The scope records the wake itself: the first time a scope object runs its migration pass on a
 * version it has not asked about, it writes ONE intent of this kind into its own platform-intent
 * journal. The platform drains it like any intent (the router's kick after the request that woke
 * it, the drain's backstop), and its handler reconciles the scope against the version it RUNS if
 * the directory's receipt says it is behind, and does nothing if it is not. So the intent is a
 * wake signal and a durable retry, never the decision: what is behind is the directory's answer,
 * read with the same rule the batched pass reads (`provisionReconcileTarget`).
 *
 * Platform-authored: module code cannot raise it (`assertModuleEnqueueableKind`), since it would
 * spend a platform reconcile on the vertical's say-so.
 */
export const PROVISION_RECONCILE_KIND = 'provision-reconcile';

/** What the scope says when it asks: the version identity its script carried on that wake. */
export const provisionReconcilePayload = z.object({
  /** `SUBSTRAT_VERSION_ID` as the scope's host read it. Informational: the handler reconciles against what the directory says the scope runs. */
  wokeOn: z.string().min(1),
});
export type ProvisionReconcilePayload = z.infer<typeof provisionReconcilePayload>;

/** Which kick's drain settled the intent while the app was live. Absent on older rows. */
const deliveryPath = z.enum(['broker-kick', 'drain']).optional();

/** What a settled `provision-reconcile` intent's `result` holds. */
export const provisionReconcileResult = z.discriminatedUnion('outcome', [
  /** The directory's receipt already matched what the scope runs: nothing ran. */
  z.object({ outcome: z.literal('up-to-date'), versionId: z.string().min(1).nullable(), deliveryPath }),
  /** The reconcile ran against `versionId` and the receipt was written. */
  z.object({ outcome: z.literal('reconciled'), versionId: z.string().min(1), deliveryPath }),
  /** The vertical implements no reconcile (a 501): nothing ran, no receipt, as the batched pass counts it. */
  z.object({ outcome: z.literal('unsupported'), versionId: z.string().min(1), deliveryPath }),
  /** The control plane's switch is off: the batched pass is the one that reconciles. */
  z.object({ outcome: z.literal('switched-off'), deliveryPath }),
  /** The scope is not an active primary install, so nothing reconciles it. */
  z.object({ outcome: z.literal('not-an-install'), reason: z.string().min(1), deliveryPath }),
  /**
   * #4137: the deployment refused the reconcile against `versionId` for a reason no retry on that
   * version can lift (`reason`, the refusal's own: `role_not_on_scope_type`). Carried on a `failed`
   * settle, so the scope asks again only once it runs another version.
   */
  z.object({ outcome: z.literal('cannot-reconcile'), versionId: z.string().min(1), reason: z.string().min(1), deliveryPath }),
]);
export type ProvisionReconcileResult = z.infer<typeof provisionReconcileResult>;

const count = z.number().int().nonnegative();

/**
 * How far a vertical's installs have come (K-69, RFC §7.5): every active primary install counted
 * against the version it runs and the version its provision last ran against, idle ones included,
 * since a scope that has not woken since the promote is still counted where it stands.
 * `complete` is `behind.total === 0`: nothing left for a reconcile to do. Staff only.
 */
export const reconcileProgressReading = z.object({
  vertical: z.string().min(1),
  /** What the vertical's stable serving script runs, or null before its first in-place serve. */
  servingVersionId: z.string().min(1).nullable(),
  /** Active primary installs (previews and forks are `copies`, apart). */
  installs: count,
  /** Installs whose receipt, retirements and bound shapes all match the version they run. */
  reconciled: count,
  behind: z.object({
    /** `receipt + followUp`. */
    total: count,
    /** The provision receipt names another version (or none). */
    receipt: count,
    /** The receipt matches, but its retirements or bound shapes were not reported finished. */
    followUp: count,
  }),
  /** Installs whose running version the directory cannot name: nothing to reconcile against. */
  unknown: count,
  /** Installs grouped by the version they run, newest serve first in practice. */
  running: z.array(z.object({ versionId: z.string().min(1).nullable(), installs: count, reconciled: count })),
  /** Installs grouped by their provision receipt; `null` is a scope with no receipt yet. */
  receipts: z.array(z.object({ versionId: z.string().min(1).nullable(), installs: count })),
  /** Previews and forks of the vertical: not installs, never reconciled. */
  copies: count,
  complete: z.boolean(),
  /** When the directory rows behind the count were read (RFC §11: a cross-tenant read says when it was true). */
  asOf: instant,
});
export type ReconcileProgressReading = z.infer<typeof reconcileProgressReading>;

/** `GET /verticals/:slug/reconcile-parity`'s query: the receipts' window, and optionally one version. */
export const reconcileParityQuery = z
  .object({
    /** The promote the reading is about. Required: the admin log is never pruned, so an open window reads it all. */
    since: instant,
    until: instant.optional(),
    version: z.string().min(1).optional(),
  })
  .refine((q) => q.until === undefined || Date.parse(q.since) <= Date.parse(q.until), {
    message: '`since` is later than `until`',
    path: ['until'],
  });
/** What a caller writes: the instants as ISO strings. */
export type ReconcileParityQuery = z.input<typeof reconcileParityQuery>;

/** Which path wrote a receipt, read off its admin-log row's actor. */
const byPath = z.object({
  /** Written by the on-wake handler (`RECONCILE_ON_WAKE_ACTOR`): the scope's own ask. */
  onWake: count,
  /** Written by the batched phase (the platform sweep's actor). */
  pass: count,
  /** Written by anyone else: a provision, a staff reconcile, a restore, the tenant's alarm (`RECONCILE_OWNER`). */
  other: count,
});

/**
 * The on-wake reconcile against the batched pass, one row per version (K-69, RFC §7.5, #3540): the
 * evidence the batched phase is retired on, read from what is already kept — the directory's scope
 * rows (the progress count's rule) and the receipts' admin-log rows (`markScopeProvisioned`), which
 * name the path that wrote them. Nothing is woken to read it. Staff only.
 *
 * Every count is of the vertical's active primary installs. A receipt is counted under the version
 * it NAMES, never the one its scope runs now, so a version's row says only what was done for it.
 */
export const reconcileParityReading = z.object({
  vertical: z.string().min(1),
  /** What the vertical's stable serving script runs, or null before its first in-place serve. */
  servingVersionId: z.string().min(1).nullable(),
  /** The receipts read: written at or after `since`, before `until` when given. */
  since: instant,
  until: instant.nullable(),
  versions: z.array(
    z.object({
      versionId: z.string().min(1),
      /** Installs running this version now. */
      installs: count,
      /** Of those, the ones neither reconcile has anything left to do for. */
      settled: count,
      /** Of those, the ones still behind: what the next pass would reconcile against this version. */
      pending: z.object({ total: count, receipt: count, followUp: count }),
      /** Installs with a receipt naming this version in the window, by the path that wrote their latest one. */
      receipts: byPath,
      /**
       * Installs with any receipt from each path for this version in the window. An install can count
       * under more than one path. Omitted by older control planes.
       */
      observedReceiptPaths: byPath.optional(),
      /**
       * The settled installs by the path of their latest receipt for this version in the window. `before`:
       * no receipt for this version was found in the window read — settled before `since`, after
       * `until` (the scope rows are read as they stand), or past a `truncated` read's cap.
       */
      settledBy: byPath.extend({ before: count }),
      /**
       * #3540: the installs with a receipt the batched pass wrote for this version in the window, by
       * why it wrote it, judged from the row before each on the install: no version named
       * (`first`), this version already named so only its retirements or bound shapes were behind
       * (`followUp`), or another version named (`behind`) — the one kind `PROVISION_RECONCILE_WAKE_ONLY`
       * leaves to the wake. A kill switch applied in between cleared the receipt, so the next is a
       * first. `unjudged`: a switch whose outcome never landed, or a receipt past the reading's
       * lookup cap. An install with several counts once, under the first of `behind`, `unjudged`,
       * `followUp`, `first` that any of them is. Omitted by older control planes.
       */
      passReceiptKinds: z.object({ first: count, followUp: count, behind: count, unjudged: count }).optional(),
    }),
  ),
  /** Installs whose running version the directory cannot name. */
  unknown: count,
  /** Previews and forks: not installs, never reconciled. */
  copies: count,
  /** Receipt rows read from the admin log, newest first: each installing tenant's in the window, or, for a vertical installed in more tenants than the read has pages, the whole log's. */
  receiptsRead: count,
  /** True when the reading stopped at its row cap (its installing tenants' receipts, or the whole log's for a widely installed vertical): older receipts in the window may be left out, so narrow `since`. */
  truncated: z.boolean(),
  /** The whole vertical's count: no install of any version is behind. */
  complete: z.boolean(),
  asOf: instant,
});
export type ReconcileParityReading = z.infer<typeof reconcileParityReading>;
