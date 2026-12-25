import { instant, scriptFamiliesOverlap, scriptNameTakenRefusal, substratError, verticalOwnerPeriod, type VerticalOwnerPeriod } from '@substrat-run/contracts';
import type { RedactionSql } from './subject-redaction.js';

/**
 * The history of who owned each vertical slug (#2501), as statements both adapters run against
 * their directory: the SQLite host over better-sqlite3, the hosted one inside ControlPlaneDO.
 * Written once so the two cannot keep different histories of the same fleet.
 *
 * `verticals.owner_tenant` says who owns a slug now, and nothing says who owned it before: a slug
 * deleted and registered again, perhaps by another tenant, leaves no trace of the first owner
 * outside the admin log. A later invoice for a past period bills the builder who owned the
 * vertical then, so each registration is a period here: opened in the transaction that inserts
 * the `verticals` row, closed in the one that deletes it. A slug never changes owner in place
 * (a conflicting re-registration is refused), so those two are the only transitions.
 *
 * At most one period of a slug is open, held by a partial unique index. `owner` is NULL for a
 * platform-owned vertical. `(slug, since)` is deliberately not a key: a slug deleted and registered
 * again within one millisecond has two periods with the same `since`, and the second registration
 * must not fail for it.
 */
export const VERTICAL_OWNERS_DDL = `
  CREATE TABLE IF NOT EXISTS _substrat_vertical_owners (
    slug TEXT NOT NULL,
    owner TEXT,
    since TEXT NOT NULL,
    until TEXT
  );
  CREATE INDEX IF NOT EXISTS _substrat_vertical_owners_slug ON _substrat_vertical_owners (slug, since);
  CREATE UNIQUE INDEX IF NOT EXISTS _substrat_vertical_owners_open ON _substrat_vertical_owners (slug) WHERE until IS NULL;
`;

/**
 * Open a period for every registered vertical that has none, from the row's own `created_at`.
 * Run by both adapters' schema pass on every start, which is what backfills a directory from before
 * the history, and by a directory restore after its rows are in, so a dump taken before the history
 * comes back with one. A vertical whose period is open is left alone, so it runs once in effect.
 * A registration before it, of a slug deleted and registered again, is in the admin log only.
 */
export const VERTICAL_OWNERS_BACKFILL = `INSERT INTO _substrat_vertical_owners (slug, owner, since, until)
  SELECT v.slug, v.owner_tenant, v.created_at, NULL FROM verticals v
   WHERE NOT EXISTS (SELECT 1 FROM _substrat_vertical_owners o WHERE o.slug = v.slug AND o.until IS NULL)`;

/**
 * The one clock every period stamp is read on: the wall clock, which is what both hosts stamp a
 * `verticals` row's `created_at` (a period's `since`) with. A delete's `until` and a restore's
 * close of a stray period read it too, so the history never mixes a test host's injected clock
 * with the wall clock its registrations were stamped on.
 */
export const verticalOwnerNow = (): string => new Date().toISOString();

/**
 * Refuse a directory dump that holds two open periods of one slug, before any of its rows load.
 * The open-period index would refuse the second row anyway, as a raw constraint error; this names
 * the slug, in the words the loader's other refusals use. Nothing was changed: it runs first.
 */
export function assertOneOpenVerticalOwnerPeriod(
  tables: readonly { name: string; columns: readonly string[]; rows: Iterable<readonly unknown[]> }[],
): void {
  const owners = tables.find((t) => t.name.toLowerCase() === '_substrat_vertical_owners');
  if (!owners) return;
  const slugAt = owners.columns.findIndex((c) => c.toLowerCase() === 'slug');
  const untilAt = owners.columns.findIndex((c) => c.toLowerCase() === 'until');
  if (slugAt < 0 || untilAt < 0) return;
  const open = new Set<unknown>();
  const twice = new Set<string>();
  for (const row of owners.rows) {
    if (row[untilAt] !== null && row[untilAt] !== undefined) continue;
    if (open.has(row[slugAt])) twice.add(String(row[slugAt]));
    open.add(row[slugAt]);
  }
  if (twice.size > 0) {
    throw substratError(
      'validation_failed',
      `restore refused: the dump's _substrat_vertical_owners holds more than one open period for: ${[...twice].sort().join(', ')}. ` +
        'A slug has at most one registration standing at a time. Nothing was changed.',
    );
  }
}

/**
 * Close every open period whose slug has no `verticals` row, at `at` (or at the period's own
 * `since`, if that is later, so a period never ends before it began). A directory restore runs it
 * once the dump's rows are in, with `verticalOwnerNow()`: an open period with no row would
 * otherwise make the next registration of that slug fail on the open-period index. Closed, not
 * dropped, so the period stays in the history.
 *
 * One direction only: it closes what has no row, and changes nothing about a slug that has one.
 * A period whose `since` lies ahead of the clock (clock skew, or a hand-edited dump) closes at
 * that `since`, and a registration of the slug after it then opens a period that starts earlier
 * and overlaps it. The history records both as they were stamped.
 */
export function verticalOwnersStrayCloseSql(at: string): string {
  // Interpolated, not bound: the adapters run it through `exec`. `instant` holds it to an
  // ISO-8601 UTC timestamp, which carries no quote, or throws.
  return `UPDATE _substrat_vertical_owners SET until = MAX(since, '${instant.parse(at)}')
   WHERE until IS NULL AND NOT EXISTS (SELECT 1 FROM verticals v WHERE v.slug = _substrat_vertical_owners.slug)`;
}

/** Open the slug's period as its `verticals` row is inserted, in that insert's transaction. */
export function openVerticalOwnerRow(sql: RedactionSql, slug: string, owner: string | null, since: string): void {
  sql('INSERT INTO _substrat_vertical_owners (slug, owner, since, until) VALUES (?, ?, ?, NULL)', [slug, owner, since]);
}

/** Close the slug's open period as its `verticals` row is deleted, in that delete's transaction. */
export function closeVerticalOwnerRow(sql: RedactionSql, slug: string, until: string): void {
  sql('UPDATE _substrat_vertical_owners SET until = ? WHERE slug = ? AND until IS NULL', [until, slug]);
}

/**
 * Every period of a slug's ownership, oldest first. Parsed on the way out. Two periods with the same
 * `since` are ordered closed first, since only the last can be open; `rowid` breaks whatever tie
 * is left, so the order never depends on the plan.
 */
export function listVerticalOwnerRows(sql: RedactionSql, slug: string): VerticalOwnerPeriod[] {
  const rows = sql(
    'SELECT slug, owner, since, until FROM _substrat_vertical_owners WHERE slug = ? ORDER BY since, until IS NULL, until, rowid',
    [slug],
  ) as {
    slug: string;
    owner: string | null;
    since: string;
    until: string | null;
  }[];
  return rows.map((r) => verticalOwnerPeriod.parse(r));
}

/**
 * Refuse a slug whose scripts could share a name with another slug's (`scriptFamiliesOverlap`):
 * any slug registered now, and any the history says was ever registered, since a deleted app's
 * scripts and their Durable Objects can outlive its row. Run in the transaction that inserts the
 * `verticals` row, so two registrations cannot both pass it. The refusal names only the slug asked
 * for. Read in full rather than by index: a registration is rare, and the rule is a family of names,
 * not one value a query could look up.
 */
export function assertScriptNamesFree(sql: RedactionSql, slug: string): void {
  const rows = sql('SELECT slug FROM verticals UNION SELECT slug FROM _substrat_vertical_owners', []) as { slug: string }[];
  if (rows.some((r) => scriptFamiliesOverlap(slug, r.slug))) {
    throw substratError('conflict', scriptNameTakenRefusal(slug));
  }
}
