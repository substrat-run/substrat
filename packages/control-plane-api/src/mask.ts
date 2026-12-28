import type { ScopeDumpTable } from '@substrat-run/contracts';
import { MASKED, kindOf, kindUnder, type PiiKind, type Pseudonymizer } from './pseudonymize.js';

/**
 * The default masking pass over a scope dump (preview-and-snapshots.md §6/§8).
 *
 * A `scope pull` moves real customer data out of the governed environment, so the
 * dump is masked BY DEFAULT and full fidelity is the explicit break-glass flag.
 * This is the GENERIC sweep — §10's open question 2 answered for v1: a name-based
 * column heuristic, with declarative per-vertical redaction rules as the later
 * refinement. Two rules:
 *
 * 1. A string cell in a column whose name matches the PII heuristic is **pseudonymized**
 *    — replaced with a deterministic fake value of the same kind (#1034,
 *    `pseudonymize.ts`). Non-strings (ids, counts, flags) pass through — the sweep
 *    targets free text, and ids are what make the copy debuggable at all.
 * 2. A string cell in a JSON-carrying column (`payload`, `detail`, `before`,
 *    `after`, `data`) that parses as JSON is swept RECURSIVELY by key with the
 *    same heuristic, then re-serialized — fat event payloads keep their shape
 *    (consumers and timelines stay debuggable) while the PII fields inside them
 *    are pseudonymized.
 *
 * **Which tables the sweep reaches, since it is easy to read the wrong answer off a
 * dump.** Both rules are table-agnostic: they judge a COLUMN NAME, so a vertical's own
 * tables, an engine's tables and the `_substrat_*` spine are all swept by exactly the
 * same rule. The gap #1369 measured was never a table the sweep skipped — it was a
 * column NAME the heuristic did not recognise (`party_label`, `signatory_label`, and the
 * `parties[].label` those become inside an outbox payload), which now reads as `label`.
 * What is still true, and is the honest limit: a heuristic sweep only knows names, so a
 * column called `x7` holding a person's name comes out verbatim from any table at all.
 * That is why §6 gates the pull rather than trusting the mask.
 *
 * What changed with #1034 is only what the masked branch WRITES. It used to be the
 * literal `[masked]` in every cell, which made a pulled scope structurally valid and
 * factually useless — every screen read `[masked]`, so nobody could drive a preview,
 * a demo or a local repro from one. Now the same cell gets a plausible fake of the
 * right kind, deterministic per export, so the copy reads like a tenant. Free text and
 * national identifiers still get `[masked]`, for the reasons `pseudonymize.ts` states.
 *
 * The output is **pseudonymized, not anonymized**: rare combinations, amounts and dates
 * can still re-identify a subject. Nothing about the gate relaxes because the values now
 * look fake — a heuristic sweep can still miss a column named `x7`, which is why the pull
 * is ALSO staff-gated, audited, and jurisdiction-checked. Masking is one layer of §6's
 * defense, not the gate.
 */

// Columns that carry JSON documents worth sweeping by key rather than blanking.
const JSON_COLUMN = /(^|_)(payload|detail|details|data|before|after)($|_)/i;

/** What a sweep does with one PII string: collect it, or replace it. */
type Visit = (kind: PiiKind, original: string) => string;

function sweepJson(
  value: unknown,
  kind: PiiKind | undefined,
  visit: Visit,
  container?: string,
): unknown {
  if (typeof value === 'string') return kind && value ? visit(kind, value) : value;
  // An array element has no key of its own, so it keeps BOTH the inherited kind (so
  // `{ email: [a, b] }` sweeps both) and the enclosing key (so `parties: [{ label }]`
  // still sees `parties` as the container `label` sits in).
  if (Array.isArray(value)) return value.map((v) => sweepJson(v, kind, visit, container));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      // The child's OWN key wins when it is recognised: in `{ contact: { email } }`,
      // `contact` reads as `person`, and inheriting that would render a full name into
      // a field a consumer parses as an email. The inherited kind is the fallback for
      // keys the heuristic does not classify. `kindUnder` adds the one key that is read
      // by its neighbourhood rather than by itself — `label` inside a person-ish
      // container (#1369).
      out[k] = sweepJson(v, kindUnder(k, container) ?? kind, visit, k);
    }
    return out;
  }
  return value;
}

function sweepTables(tables: ScopeDumpTable[], visit: Visit): ScopeDumpTable[] {
  return tables.map((t) => {
    const kinds = t.columns.map((c) => kindOf(c));
    const jsonCols = t.columns.map((c) => JSON_COLUMN.test(c));
    const rows = t.rows.map((row) =>
      row.map((cell, i) => {
        // Bytes are a photo or a signature as soon as anything else, and no column name says which: none is
        // handed over. Empty rather than null, so a NOT NULL column still loads (a unique one does not, past its first row).
        if (typeof cell === 'object' && cell !== null) return new Uint8Array(0);
        if (typeof cell !== 'string' || cell === '') return cell;
        const kind = kinds[i];
        if (kind) return visit(kind, cell);
        if (jsonCols[i]) {
          try {
            return JSON.stringify(sweepJson(JSON.parse(cell), undefined, visit));
          } catch {
            return cell; // not JSON — leave it; the column heuristic did not claim it
          }
        }
        return cell;
      }),
    );
    return { ...t, rows };
  });
}

/**
 * Two passes rather than one, because HMAC is async and a dump is a lot of cells: the
 * first walk collects every distinct value the sweep would touch, one batch of digests
 * is computed, and the second walk substitutes. A customer's email quoted in two
 * hundred event payloads costs exactly one digest.
 */
const collector = (into: Set<string>): Visit => (kind, original) => {
  if (kind !== 'redact') into.add(original);
  return original;
};

/** Mask one dump in place-shape (returns new arrays; never mutates the input). */
export async function maskDump(
  tables: ScopeDumpTable[],
  mask: Pseudonymizer,
): Promise<ScopeDumpTable[]> {
  const values = new Set<string>();
  sweepTables(tables, collector(values));
  await mask.prepare(values);
  // A masked dump carries the module's own indexes and triggers like any other (#2820): a copy without them
  // keeps its rows and loses its indexes for good, since the migrations that made them are journaled. Masked
  // values can collide (a constant for free text, a short list of names), so a unique index the masked rows
  // break, or one this cannot judge, goes as a plain index over the same columns: it keeps the speed, and the
  // load does not refuse over a rule the masking broke.
  return sweepTables(tables, (kind, original) => mask.valueFor(kind, original)).map((t) =>
    t.objects === undefined ? t : { ...t, objects: t.objects.map((o) => (uniqueHeldBy(o, t) ? o : plainIndexOf(o))) },
  );
}

const UNIQUE_INDEX = /^\s*create\s+unique\s+index\s+(?:if\s+not\s+exists\s+)?[\w"`\[\].]+\s+on\s+[\w"`\[\]]+\s*\(([^()]*)\)\s*;?\s*$/i;
/** One column of an index: its name, the collation it names, and an order. */
const INDEX_COLUMN = /^\s*["`\[]?(\w+)["`\]]?\s*(?:collate\s+["`\[]?(\w+)["`\]]?)?\s*(?:asc|desc)?\s*$/i;

/** The collation `column` is declared with in `ddl`, or BINARY: what an index on it compares by unless it names another. */
function columnCollation(ddl: string, column: string): string {
  const declared = new RegExp(`(?:\\(|,)\\s*["\`\\[]?${column}["\`\\]]?\\s[^,]*?\\bcollate\\s+["\`\\[]?(\\w+)`, 'i').exec(ddl);
  return (declared?.[1] ?? 'binary').toLowerCase();
}

/**
 * A value as `collation` compares it, or undefined for a collation this cannot follow. SQLite's NOCASE
 * folds ASCII letters only, RTRIM ignores trailing spaces, and neither touches a value that is not text.
 */
function comparedAs(collation: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (collation === 'binary') return value;
  if (collation === 'nocase') return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
  if (collation === 'rtrim') return value.replace(/ +$/, '');
  return undefined;
}

/**
 * A unique index the masked rows still hold: plain columns, no WHERE, and no two rows alike on them as
 * each column compares (NULL never equals). An index this cannot judge is made plain.
 */
function uniqueHeldBy(o: { type: string; ddl: string }, t: ScopeDumpTable): boolean {
  if (o.type !== 'index' || !/^\s*create\s+unique\b/i.test(o.ddl)) return true;
  const columns = UNIQUE_INDEX.exec(o.ddl)?.[1]?.split(',').map((c) => INDEX_COLUMN.exec(c));
  if (!columns || columns.some((c) => !c)) return false;
  const keyed = columns.map((c) => {
    const name = c![1]!.toLowerCase();
    return { at: t.columns.findIndex((n) => n.toLowerCase() === name), collation: (c![2] ?? columnCollation(t.ddl, c![1]!)).toLowerCase() };
  });
  if (keyed.some((k) => k.at < 0 || comparedAs(k.collation, '') === undefined)) return false;
  const seen = new Set<string>();
  for (const row of t.rows) {
    const key = keyed.map((k) => row[k.at]);
    if (key.some((v) => v === null)) continue;
    const k = JSON.stringify(key.map((v, i) => comparedAs(keyed[i]!.collation, v)));
    if (seen.has(k)) return false;
    seen.add(k);
  }
  return true;
}

/** The same index without UNIQUE. */
const plainIndexOf = <T extends { ddl: string }>(o: T): T => ({ ...o, ddl: o.ddl.replace(/^(\s*create\s+)unique\s+/i, '$1') });

/**
 * The same heuristic applied to plain JSON records — the directory half of a tenant
 * export (#36).
 *
 * A tenant export carries two kinds of thing: scope databases (table-shaped, masked by
 * `maskDump` above) and directory records (object-shaped — a tenant's display name, an
 * org's name, an identity link's external id, which is usually an email). Both halves
 * must be masked by the SAME rule, or the default-masked promise is only half true and
 * the leak is in the half nobody looked at.
 *
 * So this reuses `sweepJson` rather than growing a second heuristic: one PII column
 * list, one recursive sweep, one generator, two entry points. Ids and timestamps pass
 * through — the sweep targets free text, and ids are what keep an export intelligible.
 */
export async function maskRecords<T>(records: readonly T[], mask: Pseudonymizer): Promise<T[]> {
  const values = new Set<string>();
  const collect = collector(values);
  for (const r of records) sweepJson(r, undefined, collect);
  await mask.prepare(values);
  return records.map((r) => sweepJson(r, undefined, (k, o) => mask.valueFor(k, o)) as T);
}

export { MASKED };
