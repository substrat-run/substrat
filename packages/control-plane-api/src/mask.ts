import {
  CONNECT_LINK_SEND_KIND,
  dataSubjectId,
  instant,
  isJournal,
  MASKED_DUMP_MARKER,
  MASKED_DUMP_TABLE,
  SEND_EMAIL_KIND,
  type ScopeDumpTable,
} from '@substrat-run/contracts';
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
 * A few platform tables and cells are not swept but left out or emptied (`LEFT_OUT`, `EMPTIED`).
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

/**
 * The platform's records of what code answered or was part-way through. A masked copy carries
 * the tables without their rows: nobody needs them to look at a copy. A job goes whole, so no
 * run is left to repeat a step whose stored result is not there.
 */
const LEFT_OUT = new Set([
  '_substrat_idempotency',
  '_substrat_job_runs',
  '_substrat_job_steps',
  '_substrat_job_passes',
  '_substrat_job_pass_egress',
  '_substrat_import_replays',
]);

/** The request journal's answer columns: the platform's table, or an issuer's own (`isJournal`). */
const JOURNAL_EMPTIED = new Map<string, string | null>([
  ['result', null],
  ['last_error', MASKED],
]);

/** Other platform cells holding what a module or a provider wrote, under names the rule passes. */
const EMPTIED = new Map<string, string | null>([
  ['_substrat_deliveries.error', MASKED],
  ['_substrat_capabilities.label', MASKED],
  ['_substrat_attachments.filename', MASKED],
  ['_substrat_upload_links.filename', MASKED],
]);

/** What a sweep does with one of the platform's own cells. */
type PlatformCell = (value: string, visit: Visit) => string;

/**
 * A `type:id` reference, kept as it is. An id is the module's to choose and stands the same in
 * `object`, `entity_id` and the module's own column: an app that uses an address as an id shows
 * it in a masked file.
 */
const reference: PlatformCell = (value, visit) => (/^[^:\s]+:./s.test(value) ? value : visit('redact', value));
const subjectId: PlatformCell = (value, visit) => (dataSubjectId.safeParse(value).success ? value : visit('redact', value));
const tableName: PlatformCell = (value, visit) => (/^[A-Za-z_]\w*$/.test(value) ? value : visit('redact', value));
/** `mail_due`: the time a settled mail's next step is due, or the word one with no step left is marked with. */
const mailDue: PlatformCell = (value, visit) =>
  value === 'done' || value === 'unreadable' || instant.safeParse(value).success ? value : visit('redact', value);

/**
 * The platform's own columns whose NAME reads as personal data and whose value the platform
 * writes: a reference, a subject id, a table name, a due time. A masked copy keeps those, so its seats,
 * links and ledgers still hold when it is loaded.
 */
const PLATFORM_COLUMNS = new Map<string, PlatformCell>([
  ['_substrat_tuples.subject', reference],
  ['_substrat_tenant_tuples.subject', reference],
  ['_substrat_switch_fences.subject', reference],
  ['_substrat_outbox.subject_id', subjectId],
  ['_substrat_table_owners.table_name', tableName],
  ['_substrat_platform_requests.mail_due', mailDue],
]);

/**
 * The mail intents, whose addresses the journal page shows (`platform-request-view.ts`). A masked
 * copy gives each address the fake it has everywhere else in the file. By the row's kind, never by
 * the field name alone: `to` and `from` mean other things in other payloads.
 */
const MAIL_KINDS: readonly unknown[] = [SEND_EMAIL_KIND, CONNECT_LINK_SEND_KIND];
const MAIL_ADDRESS_FIELDS = ['to', 'from'];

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

/** A mail's `to` or `from`: an address, or `Name <address>`. */
function sweepAddress(value: string, visit: Visit): string {
  // No `@` inside either half: with one allowed, a value of many `@` costs the square of its length.
  const named = /^(.*?)<\s*([^<>\s@]+@[^<>\s@]+)\s*>\s*$/s.exec(value);
  if (!named) return visit('email', value);
  const name = named[1]!.trim().replace(/^"(.*)"$/, '$1');
  const address = `<${visit('email', named[2]!)}>`;
  return name ? `${visit('person', name)} ${address}` : address;
}

/** A mail intent's payload with its addresses given their fakes; the sweep by name follows. */
function sweepMail(payload: unknown, visit: Visit): unknown {
  if (!payload || typeof payload !== 'object') return payload;
  const out: Record<string, unknown> = { ...payload };
  for (const field of MAIL_ADDRESS_FIELDS) {
    const value = out[field];
    if (typeof value === 'string' && value) out[field] = sweepAddress(value, visit);
  }
  return out;
}

function sweepTables(tables: ScopeDumpTable[], visit: Visit): ScopeDumpTable[] {
  return tables.map((t) => {
    if (LEFT_OUT.has(t.name)) return { ...t, rows: [] };
    const kinds = t.columns.map((c) => kindOf(c));
    const jsonCols = t.columns.map((c) => JSON_COLUMN.test(c));
    const journal = isJournal(t.name, t.columns);
    const emptied = t.columns.map((c) => (journal ? JOURNAL_EMPTIED.get(c) : EMPTIED.get(`${t.name}.${c}`)));
    const platform = t.columns.map((c) => PLATFORM_COLUMNS.get(`${t.name}.${c}`));
    const kindAt = journal ? t.columns.indexOf('kind') : -1;
    const rows = t.rows.map((row) => {
      const mail = kindAt >= 0 && MAIL_KINDS.includes(row[kindAt]);
      return row.map((cell, i) => {
        // Bytes are a photo or a signature as soon as anything else, and no column name says which: none is
        // handed over. Empty rather than null, so a NOT NULL column still loads (a unique one does not, past its first row).
        if (typeof cell === 'object' && cell !== null) return new Uint8Array(0);
        if (typeof cell !== 'string' || cell === '') return cell;
        const empty = emptied[i];
        if (empty !== undefined) return empty;
        const own = platform[i];
        if (own) return own(cell, visit);
        const kind = kinds[i];
        if (kind) return visit(kind, cell);
        if (jsonCols[i]) {
          try {
            const parsed: unknown = JSON.parse(cell);
            const value = mail && t.columns[i] === 'payload' ? sweepMail(parsed, visit) : parsed;
            return JSON.stringify(sweepJson(value, undefined, visit));
          } catch {
            return cell; // not JSON — leave it; the column heuristic did not claim it
          }
        }
        return cell;
      });
    });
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
  // #2820: a masked file carries none of the module's indexes, triggers and views, and says nothing about
  // them (no `objects`, no `objectKinds`). Their text is the app's schema, which a masked file has no need
  // of, and masked values collide (a constant for free text, a short list of names), so a unique index
  // over them would refuse the load. Such a file loads only through an upload door, as every file that
  // names none of the app's schema does (`uploadedFileAccept`), and that load names what it did not put back.
  const masked = sweepTables(tables, (kind, original) => mask.valueFor(kind, original)).map(({ objects: _o, objectKinds: _k, ...t }) => t);
  // The mark a restore reads: a masked copy does not replace a live app's data.
  return [...masked.filter((t) => t.name !== MASKED_DUMP_TABLE), MASKED_DUMP_MARKER];
}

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

/**
 * A tenant export's connection records, masked. The label, the provider's account reference and
 * the last error hold what a person or a provider wrote, under names the rule does not claim.
 */
export async function maskConnections<T extends { label: string; externalAccountRef: string | null; lastError: string | null }>(
  records: readonly T[],
  mask: Pseudonymizer,
): Promise<T[]> {
  const emptied = (value: string | null) => (value === null ? null : MASKED);
  return (await maskRecords(records, mask)).map((r) => ({
    ...r,
    label: MASKED,
    externalAccountRef: emptied(r.externalAccountRef),
    lastError: emptied(r.lastError),
  }));
}

export { MASKED };
