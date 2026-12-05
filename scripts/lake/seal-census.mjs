/**
 * #3464 (K-74): the lake seal census. These are the aggregate queries a person runs over
 * `kernel.events` once `LAKE_PAYLOAD_SEAL` is on, and the verdict on the counts they return. There
 * is no I/O, so the rules are tested on their own (`seal-census.test.mjs`). The CLI around it is
 * `scripts/lake-seal-census.mjs`.
 *
 * What a census can and cannot say:
 *
 * - The drain decides at SHIP time whether to seal (`drainScopeEvents`, packages/kernel/src/platform-sweep.ts).
 *   A classified payload ships sealed (`{"__sealed":{keyId,ciphertext}}`, `lakeSealedPayload`) or
 *   `null` (a tombstoned subject, or a classified event without one). So with the switch on, every
 *   copy of a classified row with a payload is sealed or null. A `clear` one shipped without it.
 * - `occurred_at` is the event's COMMIT time, and a row ships after it commits. No column holds the
 *   ship time. So a clear classified copy with `occurred_at` at or after the cutover `T` shipped
 *   after `T` in the clear. That is a definite failure. A clean `[T, until)` proves only that no
 *   clear copy of a row in that cohort is STORED. It does not prove that every event reached the
 *   lake (a stalled scope's events are absent, and absent is not plaintext), nor that the switch was
 *   on for the whole ship window, nor anything about rows committed before `T`.
 * - `T` is a person's input, from verified rollout evidence. Nothing in the data records it
 *   (`apps/control-plane/src/lake-seal.ts` reads an env var). The census takes it as `asserted` and
 *   never reports it as verified.
 * - The counts are of physical row COPIES: a redrain re-ships an older row sealed and leaves its
 *   clear copy beside it. Distinct (tenant, scope, id) events come from a separate, optional query.
 *   R2 SQL refuses DISTINCT aggregates, so it is a GROUP BY subquery, and it may be refused at
 *   scale. The two counts are reported apart and never mixed.
 * - **The shape predicate is EXPERIMENTAL.** No query in the repo has tested a payload's shape
 *   inside R2 SQL, and how the engine renders the `json` column as text (key order, whitespace) is
 *   not established. Until a calibration agrees with `payloadShape` (`pilot-judge.mjs`) on rows of
 *   known shape, the census is uncalibrated and can only be UNPROVEN. Calibration uses hand-picked
 *   ids: synthetic fixture rows, or rows the one-event pilot check (`scripts/lake-pilot-check.mjs`)
 *   has judged. The export carries the agreed pairs and drops their ids.
 *
 * The output is counts only. No query here selects an id, a payload, a subject or a tenant, except
 * the calibration query, which returns only the ids a person handed it.
 */
import { LAKE_VISIBLE_AFTER_MS, payloadShape } from './pilot-judge.mjs';

/** The export format the judge reads. A change to what it means is a new version. */
export const CENSUS_FORMAT = 'seal-census/1';
/** The most ids one calibration query takes: hand-picked, never a sample. */
export const CALIBRATION_IDS_MAX = 12;

/** The lake gateway's literal alphabet (`LAKE_LITERAL`, packages/contracts/src/lake.ts): no quote, so no escaping. */
const LAKE_LITERAL = /^[A-Za-z0-9._:/@+-]{1,200}$/;

function literal(value) {
  if (typeof value !== 'string' || !LAKE_LITERAL.test(value)) {
    throw new Error(`not a lake literal (letters, digits and . _ : / @ + - only): ${JSON.stringify(value)}`);
  }
  return `'${value}'`;
}

/** An ISO 8601 instant with a zone, normalised to UTC milliseconds; anything else throws. */
export function instant(raw, name) {
  const ms = typeof raw === 'string' && /([zZ]|[+-]\d{2}:\d{2})$/.test(raw) ? Date.parse(raw) : Number.NaN;
  if (Number.isNaN(ms)) throw new Error(`${name} must be an ISO 8601 instant with a zone, not ${JSON.stringify(raw)}`);
  return new Date(ms).toISOString();
}

const text = 'CAST(payload AS VARCHAR)';
/** Eleven quotes: a sealed cell has exactly ten (three keys, two values; base64 holds none). */
const ELEVEN_QUOTES = `%${'"%'.repeat(11)}`;
/**
 * EXPERIMENTAL, until a calibration agrees with it. The SQL counterpart of `payloadShape`: `null`
 * for an absent payload (as SQL NULL or as the JSON text `null`), `sealed` for the exact
 * `lakeSealedPayload` shape with nonempty values (`_%`), in either key order with no whitespace,
 * and `clear` for anything else.
 * The quote bound refuses a clear payload that merely starts like a sealed one (`{"__sealed":{…}`
 * followed by more keys), since any further key or string adds quotes. A rendering with spaces,
 * escaped characters or other key quoting reads `clear`, so a wrong guess about the stored form
 * shows as a false failure, which calibration catches, and not as a false pass. In LIKE, `_`
 * matches any one character, so `__sealed` is slightly looser than written. No payload a vertical
 * emits starts `{"..sealed":{"keyId":"`.
 */
export const SHAPE_PREDICATE =
  `CASE WHEN payload IS NULL OR ${text} = 'null' THEN 'null' ` +
  `WHEN (${text} LIKE '{"__sealed":{"keyId":"_%","ciphertext":"_%"}}' ` +
  `OR ${text} LIKE '{"__sealed":{"ciphertext":"_%","keyId":"_%"}}') ` +
  `AND ${text} NOT LIKE '${ELEVEN_QUOTES}' THEN 'sealed' ELSE 'clear' END`;

const PII = `CASE WHEN pii_class = 'none' THEN 'none' ELSE 'classified' END`;
const SUBJECT = `CASE WHEN subject_id IS NULL THEN 'absent' ELSE 'present' END`;

function windowOf({ since, cutover, until, tenantId }) {
  const w = { since: instant(since, 'since'), cutover: instant(cutover, 'the cutover'), until: instant(until, 'until') };
  if (!(w.since <= w.cutover && w.cutover < w.until)) throw new Error('the window must satisfy since <= cutover < until');
  if (tenantId !== undefined && tenantId !== null) literal(tenantId);
  return { ...w, tenantId: tenantId ?? null };
}

function whereOf(w) {
  // occurred_at first: it is what bounds the files a query scans (lake-gateway.ts).
  return (
    `occurred_at >= ${literal(w.since)} AND occurred_at < ${literal(w.until)}` +
    (w.tenantId === null ? '' : ` AND tenant_id = ${literal(w.tenantId)}`)
  );
}

/**
 * The two census queries over `[since, until)`, split at the asserted cutover. `copies` counts
 * physical rows. `distinct` counts (tenant, scope, id) events and whether any copy of each is clear.
 * Both group by expressions, not by alias or ordinal, which is the most portable spelling.
 */
export function censusQueries(input) {
  const w = windowOf(input);
  const cohort = `CASE WHEN occurred_at < ${literal(w.cutover)} THEN 'before' ELSE 'after' END`;
  const where = whereOf(w);
  const copies =
    `SELECT ${cohort} AS cohort, ${PII} AS pii, ${SUBJECT} AS subject, ${SHAPE_PREDICATE} AS shape, COUNT(*) AS copies ` +
    `FROM kernel.events WHERE ${where} GROUP BY ${cohort}, ${PII}, ${SUBJECT}, ${SHAPE_PREDICATE}`;
  const distinct =
    `SELECT cohort, pii, subject, any_clear, COUNT(*) AS events FROM (` +
    `SELECT tenant_id, scope_id, id, ${cohort} AS cohort, ${PII} AS pii, ${SUBJECT} AS subject, ` +
    `MAX(CASE WHEN (${SHAPE_PREDICATE}) = 'clear' THEN 1 ELSE 0 END) AS any_clear ` +
    `FROM kernel.events WHERE ${where} GROUP BY tenant_id, scope_id, id, ${cohort}, ${PII}, ${SUBJECT}` +
    `) AS e GROUP BY cohort, pii, subject, any_clear`;
  return { window: w, copies, distinct };
}

/**
 * The calibration read: the predicate's bucket for each hand-picked id, in one tenant and window.
 * It returns the ids it was given and their buckets, never a payload.
 */
export function calibrationQuery({ tenantId, ids, since, until }) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > CALIBRATION_IDS_MAX) {
    throw new Error(`calibration takes 1 to ${CALIBRATION_IDS_MAX} hand-picked ids`);
  }
  const w = { since: instant(since, 'since'), until: instant(until, 'until'), tenantId };
  if (tenantId === undefined || tenantId === null) throw new Error('calibration needs the tenant its ids belong to');
  if (!(w.since < w.until)) throw new Error('the window must satisfy since < until');
  return (
    `SELECT id, ${SHAPE_PREDICATE} AS shape FROM kernel.events WHERE ${whereOf(w)} ` +
    `AND id IN (${ids.map(literal).join(', ')}) LIMIT ${CALIBRATION_IDS_MAX * 4}`
  );
}

/** Lower-case hex sha256 of a query's text (Web Crypto). */
export async function sha256(value) {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The calibration record an export carries: one pair per id in `expected` (its shape as
 * `payloadShape` read it) that the calibration query answered, ids dropped. A copy per row is kept,
 * so an id with two disagreeing copies shows as two pairs.
 */
export async function calibrationOf({ method, expected, sqlRows }) {
  const pairs = [];
  for (const row of sqlRows) {
    const want = expected[row.id];
    if (want !== undefined) pairs.push({ expected: want, sql: row.shape });
  }
  return { predicateSha256: await sha256(SHAPE_PREDICATE), method, pairs };
}

/**
 * The census the SQL is meant to compute, in JS, over rows a test or fixture holds in full:
 * `{ id, tenantId, scopeId, occurredAt, piiClass, subjectId, payload }`. It is the reference the
 * queries are checked against. It is not evidence about any lake.
 */
export function censusOf(rows, input) {
  const w = windowOf(input);
  const inWindow = rows.filter((r) => {
    const at = instant(r.occurredAt, 'occurredAt');
    return at >= w.since && at < w.until && (w.tenantId === null || r.tenantId === w.tenantId);
  });
  const cellsOf = (keyOf, count) => {
    const cells = new Map();
    for (const r of inWindow) {
      const key = keyOf(r);
      const k = JSON.stringify(key);
      const cell = cells.get(k) ?? { ...key, [count]: 0 };
      cell[count] += 1;
      cells.set(k, cell);
    }
    return [...cells.values()];
  };
  const head = (r) => ({
    cohort: instant(r.occurredAt, 'occurredAt') < w.cutover ? 'before' : 'after',
    pii: r.piiClass === 'none' ? 'none' : 'classified',
    subject: r.subjectId === null || r.subjectId === undefined ? 'absent' : 'present',
  });
  const copies = cellsOf((r) => ({ ...head(r), shape: payloadShape(r.payload) }), 'copies');
  const events = new Map();
  for (const r of inWindow) {
    const k = JSON.stringify([r.tenantId, r.scopeId, r.id, head(r)]);
    const e = events.get(k) ?? { ...head(r), any_clear: 0 };
    if (payloadShape(r.payload) === 'clear') e.any_clear = 1;
    events.set(k, e);
  }
  const distinct = new Map();
  for (const e of events.values()) {
    const k = JSON.stringify(e);
    const cell = distinct.get(k) ?? { ...e, events: 0 };
    cell.events += 1;
    distinct.set(k, cell);
  }
  return { rows: copies, distinctRows: [...distinct.values()] };
}

const SHAPES = ['sealed', 'null', 'clear'];
const COHORTS = ['before', 'after'];
const PIIS = ['none', 'classified'];
const SUBJECTS = ['absent', 'present'];

/** A count as the engine may answer it: a non-negative integer, or its digits as text. */
function countOf(v) {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^\d{1,15}$/.test(v)) return Number(v);
  return undefined;
}

function cellsFrom(rows, keys, count, problems, label) {
  if (!Array.isArray(rows)) {
    problems.push(`${label}: not a list of rows`);
    return undefined;
  }
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const bad = Object.entries(keys).find(([k, allowed]) => !allowed.includes(String(row?.[k])));
    const n = countOf(row?.[count]);
    if (bad || n === undefined) {
      problems.push(`${label}: a row the census cannot have produced (${JSON.stringify(row)})`);
      return undefined;
    }
    const k = Object.keys(keys).map((key) => String(row[key])).join('/');
    if (seen.has(k)) {
      problems.push(`${label}: the cell ${k} appears twice, which a GROUP BY cannot answer`);
      return undefined;
    }
    seen.add(k);
    out.push({ ...Object.fromEntries(Object.keys(keys).map((key) => [key, String(row[key])])), [count]: n });
  }
  return out;
}

const sum = (cells, count, where) => cells.filter((c) => Object.entries(where).every(([k, v]) => c[k] === v)).reduce((n, c) => n + c[count], 0);

/**
 * The verdict on one reviewed aggregate export. It is `pass`, `fail` or `unproven`, and only these
 * produce the first two:
 *
 * - `fail`: the census is calibrated, and at least one clear classified copy committed at or after
 *   the asserted cutover is stored. The rows a partial answer returned exist, so this holds on an
 *   incomplete run too.
 * - `pass`: the census is calibrated, its copies query complete, and its window ended outside the lake's visibility
 *   lag. At least one classified copy is in `[cutover, until)` and none of them is clear. It is as
 *   of `ranAt`, conditional on the asserted cutover, and about stored copies only.
 *
 * Everything else is `unproven`, with the reasons: no rows, truncated or failed, uncalibrated, a
 * query other than the reviewed one, a cutover not labelled `asserted`, or a malformed export.
 * `reasons` say why the outcome is what it is. `notes` are what was left out without changing it.
 */
export async function judgeCensus(doc) {
  const reasons = [];
  const unproven = (extra = {}) => ({ outcome: 'unproven', reasons, ...extra });
  if (!doc || typeof doc !== 'object' || doc.format !== CENSUS_FORMAT) {
    reasons.push(`not a ${CENSUS_FORMAT} export`);
    return unproven();
  }

  let queries;
  try {
    const cut = doc.window?.cutover;
    if (!cut || typeof cut !== 'object' || cut.basis !== 'asserted') {
      throw new Error('the cutover must be { at, basis: "asserted", evidence }: the data records no cutover, so it is a person’s assertion and is never shown as verified');
    }
    if (typeof cut.evidence !== 'string' || cut.evidence.trim() === '') throw new Error('the asserted cutover names no rollout evidence');
    queries = censusQueries({ since: doc.window.since, cutover: cut.at, until: doc.window.until, tenantId: doc.window.tenantId ?? undefined });
  } catch (err) {
    reasons.push(err.message);
    return unproven();
  }
  const w = queries.window;
  const cutover = { at: w.cutover, basis: 'asserted', evidence: doc.window.cutover.evidence };
  const base = { cutover, window: { since: w.since, until: w.until, tenantId: w.tenantId } };

  if (doc.querySha256 !== (await sha256(queries.copies))) {
    reasons.push('querySha256 is not the hash of this window’s census query: the counts are not known to come from it');
    return unproven(base);
  }
  const problems = [];
  const cells = cellsFrom(doc.rows, { cohort: COHORTS, pii: PIIS, subject: SUBJECTS, shape: SHAPES }, 'copies', problems, 'rows');
  if (!cells) {
    reasons.push(...problems);
    return unproven(base);
  }
  // The distinct count is optional and reported apart: a problem with it drops it, never the verdict.
  const notes = [];
  let distinct = null;
  if (doc.distinctRows === undefined) notes.push('distinct events not reported: no distinctRows in the export');
  else if (doc.distinctComplete !== true) {
    // Its own flag, apart from `complete`: the distinct query may be refused or cut at scale while
    // the copies query answers in full, and a cut answer would undercount the events.
    notes.push('distinct events not reported: the distinct answer is not marked distinctComplete, so it may be cut short');
  } else if (doc.distinctQuerySha256 !== (await sha256(queries.distinct))) {
    notes.push('distinct events not reported: distinctQuerySha256 is not the hash of this window’s distinct query');
  } else {
    const dropped = [];
    distinct = cellsFrom(doc.distinctRows, { cohort: COHORTS, pii: PIIS, subject: SUBJECTS, any_clear: ['0', '1'] }, 'events', dropped, 'distinctRows') ?? null;
    notes.push(...dropped.map((d) => `distinct events not reported: ${d}`));
  }

  // -- calibration: the predicate agreeing with payloadShape on rows of known shape -----------------
  const cal = doc.calibration;
  let calibrated = false;
  if (!cal || typeof cal !== 'object') {
    reasons.push('uncalibrated: no calibration record, so the shape counts are the experimental predicate’s guess');
  } else if (cal.predicateSha256 !== (await sha256(SHAPE_PREDICATE))) {
    reasons.push('uncalibrated: the calibration was made against a different shape predicate');
  } else if (cal.method !== 'fixture' && cal.method !== 'one-event-tool') {
    reasons.push('uncalibrated: the calibration method is neither "fixture" nor "one-event-tool"');
  } else {
    const pairs = Array.isArray(cal.pairs) ? cal.pairs : [];
    const valid = pairs.filter((p) => SHAPES.includes(p?.expected) && SHAPES.includes(p?.sql));
    const disagree = valid.filter((p) => p.expected !== p.sql);
    if (valid.length !== pairs.length) reasons.push('uncalibrated: a calibration pair names a shape that does not exist');
    else if (disagree.length > 0) {
      reasons.push(
        `uncalibrated: the predicate disagreed with payloadShape on ${disagree.length} of ${pairs.length} rows ` +
          `(${disagree.map((p) => `${p.expected}→${p.sql}`).join(', ')}): it does not read the stored form`,
      );
    } else if (!valid.some((p) => p.expected === 'sealed') || !valid.some((p) => p.expected === 'clear')) {
      reasons.push('uncalibrated: the calibration needs at least one sealed and one clear row');
    } else calibrated = true;
  }

  const counts = {};
  for (const cohort of COHORTS) {
    const classified = Object.fromEntries(SHAPES.map((shape) => [shape, sum(cells, 'copies', { cohort, pii: 'classified', shape })]));
    counts[cohort] = {
      classified: { ...classified, total: classified.sealed + classified.null + classified.clear },
      unclassified: sum(cells, 'copies', { cohort, pii: 'none' }),
    };
  }
  const legacyPlaintext = {
    window: 'the queried window only, not the whole lake unless `since` is its start',
    copies: sum(cells, 'copies', { pii: 'classified', shape: 'clear' }),
    copiesWithSubject: sum(cells, 'copies', { pii: 'classified', shape: 'clear', subject: 'present' }),
    copiesWithoutSubject: sum(cells, 'copies', { pii: 'classified', shape: 'clear', subject: 'absent' }),
    distinctEvents: distinct === null ? null : sum(distinct, 'events', { pii: 'classified', any_clear: '1' }),
    calibrated,
  };
  const ranAt = (() => {
    try {
      return instant(doc.ranAt, 'ranAt');
    } catch (err) {
      reasons.push(err.message);
      return null;
    }
  })();
  const out = { ...base, ranAt, calibrated, complete: doc.complete === true, counts, legacyPlaintext, notes };

  if (!calibrated) {
    if (counts.after.classified.clear > 0) {
      reasons.push(`${counts.after.classified.clear} classified copies after the cutover read clear, but an uncalibrated predicate cannot call that a failure`);
    }
    return unproven(out);
  }
  if (counts.after.classified.clear > 0) {
    reasons.push(
      `${counts.after.classified.clear} clear classified copies committed at or after the asserted cutover are stored: ` +
        'each shipped after it in the clear',
    );
    return { outcome: 'fail', reasons, ...out };
  }
  if (doc.complete !== true) reasons.push('the copies query is not marked complete: truncated, failed or timed out counts prove nothing');
  if (ranAt !== null && Date.parse(w.until) > Date.parse(ranAt) - LAKE_VISIBLE_AFTER_MS) {
    reasons.push(`the window ends inside the lake’s visibility lag (${LAKE_VISIBLE_AFTER_MS / 60_000} min before ranAt): rows may still be landing`);
  }
  if (counts.after.classified.total === 0) reasons.push('no classified copy is stored in [cutover, until): an empty cohort proves nothing');
  if (reasons.length > 0 || ranAt === null) return unproven(out);
  reasons.push(
    `as of ${ranAt}, conditional on the asserted cutover ${w.cutover}: none of the ${counts.after.classified.total} classified copies ` +
      `stored with occurred_at in [${w.cutover}, ${w.until}) is clear. This proves only that no clear copy of them is stored. ` +
      'It does not prove that every event reached the lake, or that sealing was on for the whole ship window.',
  );
  return { outcome: 'pass', reasons, ...out };
}
