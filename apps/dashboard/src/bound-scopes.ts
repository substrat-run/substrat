import { rebindReviewReasonIn, type PromotionReviewBinding, type RebindReviewReason, type Scope, type ScopeId, type StoreClassDiff } from '@substrat-run/contracts';
import { ControlPlaneError, keptServingRefusal, wipeRefusal, type RebindReview, type TenantNarrowedControlPlane } from './authority.js';
import { copyRefusalOf } from '@substrat-run/control-plane-api';

/**
 * The installs a vertical still backs — and what a builder may do about them (#1592).
 *
 * `DELETE /verticals/:slug` refuses while a scope is bound to the vertical, and the
 * refusal names a COUNT. This is the list that count is counting, with the two acts that
 * make it reach zero: **Move** (rebind the install onto another vertical this team owns —
 * the primary act, because the usual reason scopes are stranded is a rename that forked
 * the lineage, so they are live installs, not dead ones) and **Retire** (archive, then
 * wipe storage — the guarded act, armed by typing how many are being retired).
 *
 * Everything here is environment-free, over a plane it is handed, so the guards are
 * testable without a worker. The HTTP routes are thin: they resolve the caller, gate the
 * role, check the vertical is theirs, and call in.
 *
 * ## Why the narrowing lives here
 *
 * The dashboard reaches the plane with its tenant credential, pinned to the tenant in the
 * path (a builder's push token is default-denied `rebind-vertical` and `reap` on the plane,
 * `BUILDER_ROUTES`). The plane keeps the tenant to its own scopes and, for a rebind, to
 * verticals it can read; what a Move and a Retire may touch on this page is narrower still,
 * and that narrowing is this seam's, in three parts, each held below:
 *
 * - a scope id is acted on only if it is in the pinned tenant's own bound list for this
 *   vertical (`pick`) — a foreign or unrelated id never reaches a mutating call;
 * - a Move target must be a vertical this tenant owns — never another team's, never a
 *   platform one;
 * - Retire refuses unless the caller typed the count of what they are retiring, checked
 *   HERE and before anything is read or written — the browser dialog arms its button on
 *   the same rule, but a button is not a guard.
 */

/** One install still bound to the vertical, as the vertical's page needs to show it. */
export interface BoundScope {
  id: string;
  slug: string;
  name: string;
  /** The scope's own status — `archived` is offline but still blocks the delete. */
  status: string;
  /** A preview/snapshot fork of another scope. Retiring deletes it; it is never moved. */
  fork: boolean;
  /** Whether Move applies: a fork cannot be rebound and an archived scope serves nothing. */
  movable: boolean;
  /** The version the scope is pinned to, or null when it follows the channel. */
  verticalVersionId: string | null;
  createdAt: string;
  /** Names that go offline when this scope is retired. */
  hostnames: string[];
}

export interface BoundScopesView {
  /**
   * Scopes that are neither archived nor reaped — the number `still backs N scope(s)`
   * reports. The same partition the adapters' refusal makes, on purpose: the count on
   * screen must be the count in the message.
   */
  live: number;
  /** Archived scopes — what `still backs N archived scope(s)` reports once no live one remains. */
  archived: number;
  /** Live first, then archived; oldest first within each. `reaped` tombstones never appear. */
  scopes: BoundScope[];
}

/** A refusal this module makes itself, carrying the HTTP status it should surface as. */
export class BoundScopeError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'BoundScopeError';
  }
}

/**
 * Shape the tenant-pinned scope list (and the tenant's hostnames) into the view.
 * `reaped` is terminal history and never blocks a delete, so it is not shown.
 */
export function deriveBoundScopes(
  scopes: readonly Scope[],
  hostnames: ReadonlyArray<{ hostname: string; scopeId: string }>,
): BoundScopesView {
  const rows = scopes
    .filter((s) => s.status !== 'reaped')
    .map((s): BoundScope => {
      const fork = s.forkedFrom !== null && s.forkedFrom !== undefined;
      return {
        id: s.id,
        slug: s.slug,
        name: s.name,
        status: s.status,
        fork,
        movable: !fork && s.status !== 'archived',
        verticalVersionId: s.verticalVersionId ?? null,
        createdAt: s.createdAt,
        hostnames: hostnames
          .filter((h) => h.scopeId === s.id)
          .map((h) => h.hostname)
          .sort(),
      };
    });
  const rank = (s: BoundScope) => (s.status === 'archived' ? 1 : 0);
  rows.sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const archived = rows.filter((s) => s.status === 'archived').length;
  return { live: rows.length - archived, archived, scopes: rows };
}

type ReadPlane = Pick<TenantNarrowedControlPlane, 'listScopes' | 'listTenantHostnames'>;

/** The tenant's own installs of one vertical. Both reads are pinned to the tenant by the seam. */
export async function readBoundScopes(cp: ReadPlane, vertical: string): Promise<BoundScopesView> {
  const [scopes, hostnames] = await Promise.all([cp.listScopes(vertical), cp.listTenantHostnames()]);
  return deriveBoundScopes(scopes, hostnames);
}

/**
 * The requested scopes, each resolved against the view — or a 404 naming the first that is
 * not bound to this vertical for this tenant. Duplicates collapse, so the count a caller
 * types is the count of distinct scopes acted on.
 */
function pick(view: BoundScopesView, ids: readonly string[]): BoundScope[] {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new BoundScopeError(400, 'select at least one scope');
  return unique.map((id) => {
    const found = view.scopes.find((s) => s.id === id);
    if (!found) throw new BoundScopeError(404, `scope '${id}' is not bound to this vertical`);
    return found;
  });
}

/** What a Move did: the scopes now on the target, and the refusal that stopped the run, if any. */
export interface MoveOutcome {
  moved: string[];
  /** `reason` (#2347): the rebind review the acknowledgement answered moved, or none was sent. */
  refusal: { scopeId: string; message: string; reason?: RebindReviewReason } | null;
}

type MovePlane = ReadPlane & Pick<TenantNarrowedControlPlane, 'listVerticals' | 'rebindScopeVertical'>;

/** What one install's move would apply (#2347), as the Move dialog shows it before asking. */
export interface MoveReview extends RebindReview {
  scopeId: string;
  slug: string;
  /** Null: withheld, or from a plane that does not report them. */
  classes: StoreClassDiff | null;
}

/** The scopes a Move acts on, validated whole: a target this tenant owns, and live installs of this vertical. */
async function movable(cp: MovePlane, input: { vertical: string; scopeIds: readonly string[]; target: string }): Promise<BoundScope[]> {
  if (input.target === input.vertical) {
    throw new BoundScopeError(400, 'choose a different vertical to move the installs onto');
  }
  const owned = await cp.listVerticals();
  if (!owned.some((v) => v.slug === input.target)) {
    throw new BoundScopeError(404, `vertical '${input.target}' is not one of your deployments`);
  }
  const chosen = pick(await readBoundScopes(cp, input.vertical), input.scopeIds);
  const stuck = chosen.filter((s) => !s.movable);
  if (stuck.length > 0) {
    throw new BoundScopeError(
      409,
      `${stuck.map((s) => s.slug).join(', ')} cannot be moved — a snapshot fork or an archived scope has no live install to rebind; retire it instead`,
    );
  }
  return chosen;
}

/**
 * #2347: the review each chosen install's move would apply, read before the dialog asks for an
 * acknowledgement — validated exactly as the move is, so nothing is shown for a move that would
 * be refused outright. Each binding comes from the same answer as the diff beside it.
 */
export async function readMoveReview(
  cp: MovePlane & Pick<TenantNarrowedControlPlane, 'rebindReview'>,
  input: { vertical: string; scopeIds: readonly string[]; target: string },
): Promise<{ scopes: MoveReview[] }> {
  const chosen = await movable(cp, input);
  const scopes: MoveReview[] = [];
  for (const s of chosen) {
    const review = await cp.rebindReview(s.id as ScopeId, input.target);
    scopes.push({ scopeId: s.id, slug: s.slug, ...review, classes: review.classes ?? null });
  }
  return { scopes };
}

/**
 * Rebind the chosen installs onto another vertical this team owns.
 *
 * Validated whole before anything moves: a target that is not the team's own, the same
 * vertical, or a selection containing a fork or an archived scope is refused outright
 * rather than half-applied. Then one audited rebind per scope, in order, stopping at the
 * first refusal — the plane's digest gate names the acknowledgement it wants, and the
 * caller reads that and re-runs the remainder rather than half-acknowledging.
 */
export async function moveBoundScopes(
  cp: MovePlane,
  input: {
    vertical: string;
    scopeIds: readonly string[];
    target: string;
    ackMigrations?: boolean;
    /** #2347: per scope, the rebind review its acknowledgement answers (`readMoveReview`). */
    reviews?: Readonly<Record<string, PromotionReviewBinding>>;
  },
): Promise<MoveOutcome> {
  const chosen = await movable(cp, input);
  const moved: string[] = [];
  for (const s of chosen) {
    const review = input.reviews?.[s.id];
    try {
      await cp.rebindScopeVertical(s.id as ScopeId, input.target, {
        ...(input.ackMigrations ? { ackMigrations: true } : {}),
        ...(review ? { review } : {}),
      });
      moved.push(s.id);
    } catch (e) {
      // The plane's own sentence, verbatim — it says what to do. A review that moved, or an
      // acknowledgement sent with none, also carries its reason: the dialog reads the review again.
      if (e instanceof ControlPlaneError) {
        const reason = rebindReviewReasonIn(e.body);
        return { moved, refusal: { scopeId: s.id, message: e.message, ...(reason ? { reason } : {}) } };
      }
      throw e;
    }
  }
  return { moved, refusal: null };
}

/** What a person types to delete a snapshot fork without a copy, after its copy was refused (#5537). */
export const WITHOUT_COPY_PHRASE = 'delete without a copy';

/** What a Retire did: the scopes gone, and the failure that stopped the run, if any. */
export interface RetireOutcome {
  retired: string[];
  /**
   * `copyRefused`: a snapshot fork that may now be deleted without a copy. With `unanswered` the plane gave no answer,
   * so it may already be gone; without it, the copy was refused and the fork is as it was.
   */
  failure: { scopeId: string; message: string; copyRefused?: true; unanswered?: true } | null;
  /**
   * The retired installs some of whose stored data could not be deleted: the plane answered
   * `storageStranded` and recorded it (#5537). Each is also in `retired`. Absent when there are none.
   */
  dataLeft?: string[];
  /** The team's kept addresses its limit made these archives release (#5796), also where the run then stopped. Absent when none. */
  releasedAddresses?: string[];
  /** Set when nothing was retired because a plugin is among the chosen and its export was not confirmed (D-84). */
  needsExport?: { scopeId: string; name: string; /** False when the install has no app page here, so this dashboard cannot export it. Absent: an older answer, read as true. */ canExport?: boolean }[];
}

type RetirePlane = ReadPlane &
  Pick<TenantNarrowedControlPlane, 'unbindScopeHostnames' | 'archiveScope' | 'reapScope' | 'deleteSnapshot'>;

/** The typed confirmation Retire demands: the number of scopes being retired, as digits. */
export function retireConfirmation(count: number): string {
  return String(count);
}

/**
 * Whether what was typed arms a retire of `count` scopes. The browser dialog enables its
 * button on this; `retireBoundScopes` re-checks the same rule server-side.
 */
export function isRetireArmed(typed: string, count: number): boolean {
  return count > 0 && typed.trim() === retireConfirmation(count);
}

/**
 * Retire the chosen installs: archive, release their names, then reap. A snapshot fork is
 * deleted, after a copy the plane takes first (#5537); the plane releases its names, and only
 * after that copy. Storage is wiped and there is no restore from here, so:
 *
 * - **`confirm` must be the count.** Checked first — before the plane is read or written,
 *   so a missing or wrong confirmation is a refusal with no side effects to reason about.
 * - **Every id must be this tenant's, bound to this vertical**, resolved before the first
 *   write, so a bad id anywhere in the list retires nothing.
 * - **Archive comes before the names.** The plane refuses to archive an install another app is
 *   bound to, and a refused one must keep its hostnames (app-contracts §6).
 * - **It stops at the first failure.** Each scope goes offline (archived, names released)
 *   before its reap is attempted, and a reap can refuse — no backup store, say. Carrying on
 *   would take the next scope offline into the same refusal; stopping leaves the rest live.
 */
export async function retireBoundScopes(
  cp: RetirePlane,
  input: {
    vertical: string;
    scopeIds: readonly string[];
    confirm: string;
    /** #5537: a person's choice to delete ONE chosen fork without a copy, after its copy was refused, with why. */
    withoutCopy?: { scopeId: string; reason: string };
  },
  /**
   * Told of each scope once it is gone, in order. The dashboard keeps its own row for an
   * app it installed, and a row left `active` over a reaped scope is a ghost in the Apps
   * list — the caller closes it here. Never called for a scope that failed to retire.
   */
  onRetired?: (scopeId: string) => Promise<void>,
): Promise<RetireOutcome> {
  const count = new Set(input.scopeIds).size;
  if (!isRetireArmed(input.confirm, count)) {
    throw new BoundScopeError(
      400,
      count === 0
        ? 'select at least one scope'
        : `retiring wipes storage and cannot be undone — type ${retireConfirmation(count)} to confirm retiring ${count} scope${count === 1 ? '' : 's'}`,
    );
  }
  const chosen = pick(await readBoundScopes(cp, input.vertical), input.scopeIds);
  const { withoutCopy } = input;
  if (withoutCopy && !chosen.some((s) => s.fork && s.id === withoutCopy.scopeId)) {
    throw new BoundScopeError(400, 'only a selected snapshot fork may be deleted without a copy — nothing was retired');
  }
  const retired: string[] = [];
  const dataLeft: string[] = [];
  const released: string[] = [];
  const answer = (failure: RetireOutcome['failure']): RetireOutcome =>
    ({ retired, failure, ...(dataLeft.length > 0 ? { dataLeft } : {}), ...(released.length > 0 ? { releasedAddresses: released } : {}) });
  for (const s of chosen) {
    const id = s.id as ScopeId;
    let offline = false;
    try {
      if (!s.fork && s.status !== 'archived') released.push(...(await cp.archiveScope(id, { backup: true })).released);
      // Names before the wipe: the plane refuses to reap a scope that still resolves one, and a
      // still-serving install must never be wiped by accident. A fork's are the plane's to release.
      if (!s.fork) {
        await cp.unbindScopeHostnames(id);
        offline = true;
      }
      const { storageStranded } = await (s.fork
        ? cp.deleteSnapshot(id, withoutCopy?.scopeId === s.id ? { withoutCopy: { reason: withoutCopy.reason } } : { backup: true })
        : cp.reapScope(id));
      retired.push(s.id);
      if (storageStranded) dataLeft.push(s.id);
    } catch (e) {
      if (!(e instanceof ControlPlaneError)) throw e;
      const offer = s.fork ? copyRefusalOf(e) : null;
      if (offer) {
        return answer({ scopeId: s.id, message: e.message, copyRefused: true, ...(offer === 'unanswered' ? { unanswered: true as const } : {}) });
      }
      return answer({ scopeId: s.id, message: offline ? wipeRefusal(e, s.id) : (keptServingRefusal(e) ?? e.message) });
    }
    await onRetired?.(s.id);
  }
  return answer(null);
}
