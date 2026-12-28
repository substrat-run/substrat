import type { PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * The scripts the platform's own catalog says are live in the Workers for Platforms dispatch
 * namespace, counted from the directory instead of read from Cloudflare's list. It is what
 * Cloudflare's count is compared with, and never what the script fee is priced on.
 *
 * The catalog learns that an archive script is gone only from its version's mark
 * (`bundlePrunedAt`), which only the archive-script retention sets. Scripts deleted straight at
 * Cloudflare (the clean-up of 2026-12-21) stay live here, so this count can be far too high.
 *
 * What the catalog knows of:
 * - **A version's archive script** (`deploymentRef`, K-33): live from the version's creation until it
 *   is marked pruned (`bundlePrunedAt`, #4931). Both dates are stored, so any day's count is exact.
 * - **A serving script**: the one an app's production runs and its earlier majors', and an
 *   environment's serving script and its earlier majors'. Only the directory's state NOW is known.
 * - **An unfinished copy** in the copy ledger (a preview or fork script on its way, or held), in any
 *   state but `done`, `stranded` included: its script stays in the namespace until it is deleted.
 *   Only the ledger's state now is known.
 *
 * Not in it, and so what the reconciliation can find: a script a failed push left behind before it
 * was cleaned up (#4931 deletes it now), the platform's own scripts, and a script made by hand.
 */

/** A day this recent also counts the scripts only the directory's present state names. */
export const CATALOG_SCRIPT_FRESH_DAYS = 2;
/** A fleet-wide copy-ledger read is one page: more entries than this and the count is a lower bound. */
export const CATALOG_COPY_PAGE = 1000;
const COPY_STATES = ['pending', 'eligible', 'retained', 'kept', 'stranded'] as const;
const DAY_MS = 86_400_000;

export interface CatalogScripts {
  /** Every version's archive script, with when it came to be and when it was marked pruned. */
  readonly archives: readonly { readonly ref: string; readonly createdAtMs: number; readonly prunedAtMs: number | null }[];
  /** The serving, environment and unfinished-copy scripts the directory names now. */
  readonly current: readonly string[];
  /** The copy ledger held more unfinished entries than one page: the count is a lower bound. */
  readonly truncated: boolean;
}

/** One read of the catalog: every app's versions and serving record, its owner's environments, the unfinished copies. */
export async function readCatalogScripts(admin: HostAdmin, actor: PlatformActorId): Promise<CatalogScripts> {
  const archives: { ref: string; createdAtMs: number; prunedAtMs: number | null }[] = [];
  const current = new Set<string>();
  const verticals = await admin.listVerticals(actor);
  for (const v of verticals) {
    if (v.servingRef) current.add(v.servingRef);
    for (const m of v.earlierMajors ?? []) if (m.ref) current.add(m.ref);
    for (const version of await admin.listVersions(actor, v.slug)) {
      if (!version.deploymentRef) continue;
      archives.push({
        ref: version.deploymentRef,
        createdAtMs: Date.parse(version.createdAt),
        prunedAtMs: version.bundlePrunedAt ? Date.parse(version.bundlePrunedAt) : null,
      });
    }
    if (v.ownerTenant) {
      for (const e of await admin.listEnvironments(actor, v.ownerTenant, v.slug)) {
        if (e.serving?.ref) current.add(e.serving.ref);
        for (const m of e.earlierMajors ?? []) if (m.ref) current.add(m.ref);
      }
    }
  }
  let truncated = false;
  for (const state of COPY_STATES) {
    const page = await admin.listScopeScriptCopies(actor, { state, limit: CATALOG_COPY_PAGE });
    for (const c of page) current.add(c.scriptRef);
    if (page.length >= CATALOG_COPY_PAGE) truncated = true;
  }
  return { archives, current: [...current], truncated };
}

/**
 * The scripts the catalog holds live at the end of `day` (UTC): an archive script not yet pruned by
 * then, and, for a day within {@link CATALOG_SCRIPT_FRESH_DAYS} of `nowMs`, the scripts the directory
 * names now. Sorted and unique.
 */
export function catalogScriptsOnDay(catalog: CatalogScripts, day: string, nowMs: number): string[] {
  const end = Date.parse(`${day}T00:00:00.000Z`) + DAY_MS;
  const out = new Set<string>();
  for (const a of catalog.archives) {
    if (a.createdAtMs < end && (a.prunedAtMs === null || a.prunedAtMs >= end)) out.add(a.ref);
  }
  if (end > nowMs - CATALOG_SCRIPT_FRESH_DAYS * DAY_MS) for (const ref of catalog.current) out.add(ref);
  return [...out].sort();
}

/**
 * A reader of the catalog's scripts per day for one scheduled pass: the catalog is read once and
 * every day of the pass is cut from it. A failed read answers null (the caller fails the day, which is
 * then read again) and is asked again by the next day's read.
 */
export function createCatalogScriptReader(opts: {
  admin: HostAdmin;
  actor: PlatformActorId;
  now?: () => number;
}): (day: string) => Promise<{ script: string }[] | null> {
  const now = opts.now ?? Date.now;
  let read: Promise<CatalogScripts> | undefined;
  return async (day) => {
    read ??= readCatalogScripts(opts.admin, opts.actor);
    try {
      const catalog = await read;
      if (catalog.truncated) console.warn(`cost-rollup: the copy ledger held more unfinished entries than one page; the catalog's count for ${day} is a lower bound`);
      return catalogScriptsOnDay(catalog, day, now()).map((script) => ({ script }));
    } catch (err) {
      read = undefined;
      console.warn('cost-rollup: the catalog scripts were not read:', err instanceof Error ? err.message : String(err));
      return null;
    }
  };
}
