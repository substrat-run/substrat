/**
 * Reading a day of ad-insertion records out of object storage — HOST code (#3712).
 *
 * The producer's edge writes DECISION and DELIVERY records as NDJSON batches to its own
 * bucket, one object per batch, under `<tenantId>/logs/<yyyy>/<mm>/<dd>/<hh>/<batch>.ndjson`.
 * This file reads ONE closed UTC day of those objects, records what it read by key and content
 * hash, and hands the records to `measure()` in `measurement.ts` unchanged. It adds no rule:
 * what counts, and how, is still that file's.
 *
 * Module code cannot reach a bucket — capabilities come from `ctx`, and `ctx` has no bucket —
 * which is why this lives beside `ingest.ts` and not in `module.ts`.
 *
 * ## Authorized: the tenant's own day, and nothing else
 *
 * A key is read only if it is in the log layout of the tenant the caller names, for the day
 * the caller names. That is checked on every key at the point of use, listed or replayed, so
 * a recorded provenance that names another tenant's object, a `..` segment or a path outside
 * the layout is refused rather than read. The tenant is meant to be the one the router
 * asserts for the request, never one taken from a request body: this file cannot tell the
 * difference, so the caller is the one that holds it.
 *
 * An object under the day's prefix that does not have the layout's shape (a nested path, an
 * extension other than `.ndjson`) is refused too, rather than skipped. A day is counted for
 * an invoice, and an object the reader does not understand is either junk or a layout change;
 * skipping it would quietly under-count in the second case.
 *
 * ## Bounded: the whole day, or a refusal
 *
 * Everything read is held in memory for one invocation, so the reader has a budget — objects,
 * bytes per object, bytes in total, records — and a day over any of it is REFUSED, never
 * counted in part. A partial day would be a number under-invoiced with nothing to say so.
 * Sizes are judged from the listing before anything is fetched, and again on the bytes that
 * arrived. A day larger than the budget is where the row store outside the scope database
 * (still open in #3712) begins; this file does not pretend to be it.
 *
 * ## Provenance: key and content hash
 *
 * Every object read is named by its key and the `sha256:` of the bytes read, the same form
 * `contentHashOf` gives an uploaded file, and the day's whole input by one `inputHash` over
 * those pairs. Re-reading a recorded set (`objects`) reads exactly those keys and refuses on
 * a missing object or a changed hash: the count is reproducible from what it names, or it
 * fails loudly. Neither digest is echoed in a refusal, for the reason the profile route
 * gives: a mismatch must not become a way to fingerprint an object.
 *
 * Records are at-least-once from an edge, and a batch written twice is harmless here: the
 * rule unions byte ranges and keeps one decision per join key, so a repeated record adds
 * nothing. A record whose UTC day is not the day being read is reported (`outsideDay`) and
 * left out — a late write belongs to its own day's count, not to this one's.
 *
 * Nothing here schedules a read or watches a bucket. A caller asks for a day.
 */
import { contentHashOf } from './ingest.js';
import {
  decisionRecordSchema,
  deliveryRecordSchema,
  measure,
  ruleStatesOf,
  type CoverageRule,
  type DecisionRecord,
  type DeliveryRecord,
  type Measurement,
  type RuleState,
} from './measurement.js';

// ── the source ──────────────────────────────────────────────────────────────

/**
 * The part of a bucket this reader uses. A Workers `R2Bucket` binding satisfies it as it is,
 * so the binding is passed straight in; a test passes a map.
 */
export interface ObjectSource {
  list(options: { prefix: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size: number }[];
    truncated: boolean;
    cursor?: string;
  }>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
}

/** What one invocation may hold. Defaults sized for a Worker's memory, with room to spare. */
export interface SourceLimits {
  maxObjects: number;
  maxObjectBytes: number;
  maxTotalBytes: number;
  maxRecords: number;
}

export const DEFAULT_SOURCE_LIMITS: SourceLimits = {
  maxObjects: 1_000,
  maxObjectBytes: 8 * 1024 * 1024,
  maxTotalBytes: 48 * 1024 * 1024,
  maxRecords: 200_000,
};

export type SourceRefusalCode =
  /** The tenant or day is not one this reader can name a layout for. */
  | 'invalid_request'
  /** A key outside the tenant's log layout for the day. */
  | 'unauthorized_key'
  /** A key under the day's prefix without the layout's shape. */
  | 'unexpected_key'
  | 'too_many_objects'
  | 'object_too_large'
  | 'too_many_bytes'
  | 'too_many_records'
  /** A recorded object is no longer stored. */
  | 'missing_object'
  /** A recorded object's bytes are not the bytes its hash names. */
  | 'hash_mismatch'
  /** An object's bytes are not UTF-8 text. */
  | 'unreadable_object';

/** Why a day was not read. Names the key where there is one; never a digest, never content. */
export class SourceRefusal extends Error {
  constructor(
    readonly code: SourceRefusalCode,
    message: string,
    readonly key?: string,
  ) {
    super(message);
    this.name = 'SourceRefusal';
  }
}

// ── authorization ───────────────────────────────────────────────────────────

/** A tenant id is one path segment: no slash, no `..`, nothing that leaves the prefix. */
const TENANT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** One batch: an hour folder, then a file name with no further path in it. */
const BATCH = /^([01]\d|2[0-3])\/[A-Za-z0-9][A-Za-z0-9._-]*\.ndjson$/;

/** The prefix a day's objects live under, after checking both halves can name one. */
export function dayPrefix(tenantId: string, day: string): string {
  if (!TENANT.test(tenantId) || tenantId.includes('..'))
    throw new SourceRefusal('invalid_request', 'a tenant id is one path segment');
  // A calendar day, checked by round trip: 2026-02-30 is not one, and 2026-13-01 does not parse.
  const ms = DAY.test(day) ? Date.parse(`${day}T00:00:00.000Z`) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day)
    throw new SourceRefusal('invalid_request', 'a day is a UTC calendar day, YYYY-MM-DD');
  return `${tenantId}/logs/${day.replaceAll('-', '/')}/`;
}

/** Refuse a key that is not a batch in this tenant's layout for this day. */
function authorize(prefix: string, key: string, code: 'unauthorized_key' | 'unexpected_key'): void {
  const rest = key.startsWith(prefix) ? key.slice(prefix.length) : null;
  if (rest === null || !BATCH.test(rest) || rest.includes('..'))
    throw new SourceRefusal(code, `'${key}' is not a batch in this tenant's log layout for this day`, key);
}

// ── reading ─────────────────────────────────────────────────────────────────

/** An object a count was made from: the key, and the hash of the bytes that were read. */
export interface ObjectProvenance {
  key: string;
  /** `sha256:<hex>` of the object's bytes. */
  contentHash: string;
}

export interface ObjectRead extends ObjectProvenance {
  byteSize: number;
  decisions: number;
  deliveries: number;
  /** Lines that are not a DECISION or DELIVERY record by the published schemas. */
  malformed: number;
  /** The first few malformed lines' numbers, 1-based, for whoever opens the object. */
  malformedLines: number[];
  /** Records of another UTC day: reported, and left out of this day's count. */
  outsideDay: number;
}

export interface DayRead {
  tenantId: string;
  day: string;
  /** Sorted by key. Empty when the day has no objects, which is not the same as no traffic. */
  objects: ObjectRead[];
  /** `sha256:` over the tenant, the day and every (key, content hash): the input's one name. */
  inputHash: string;
  decisions: DecisionRecord[];
  deliveries: DeliveryRecord[];
}

const MALFORMED_LINES_KEPT = 10;

/** Every key under the day's prefix, refusing past the object or byte budget as it lists. */
async function listDay(source: ObjectSource, prefix: string, limits: SourceLimits) {
  const found: { key: string; size: number }[] = [];
  let cursor: string | undefined;
  do {
    const page = await source.list({ prefix, cursor, limit: Math.min(1_000, limits.maxObjects + 1) });
    for (const o of page.objects) {
      authorize(prefix, o.key, 'unexpected_key');
      found.push(o);
      if (found.length > limits.maxObjects)
        throw new SourceRefusal('too_many_objects', `the day has more than ${limits.maxObjects} objects`);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return found;
}

function parseObject(text: string, day: string, read: ObjectRead, into: Pick<DayRead, 'decisions' | 'deliveries'>) {
  const lines = text.split('\n');
  lines.forEach((raw, i) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim() === '') return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      value = undefined;
    }
    const kind = (value as { kind?: unknown } | undefined)?.kind;
    const parsed =
      kind === 'DECISION'
        ? decisionRecordSchema.safeParse(value)
        : kind === 'DELIVERY'
          ? deliveryRecordSchema.safeParse(value)
          : null;
    if (!parsed?.success) {
      read.malformed += 1;
      if (read.malformedLines.length < MALFORMED_LINES_KEPT) read.malformedLines.push(i + 1);
      return;
    }
    const record = parsed.data;
    if (record.occurredAt.slice(0, 10) !== day) {
      read.outsideDay += 1;
      return;
    }
    if (record.kind === 'DECISION') {
      read.decisions += 1;
      into.decisions.push(record);
    } else {
      read.deliveries += 1;
      into.deliveries.push(record);
    }
  });
}

/**
 * Read one UTC day of a tenant's DECISION and DELIVERY objects.
 *
 * Without `objects`, the day is listed. With them, exactly those objects are re-read and each
 * must still hash to what was recorded — the way a recorded count is reproduced.
 */
export async function readDay(input: {
  source: ObjectSource;
  tenantId: string;
  day: string;
  objects?: readonly ObjectProvenance[];
  limits?: Partial<SourceLimits>;
}): Promise<DayRead> {
  const limits = { ...DEFAULT_SOURCE_LIMITS, ...input.limits };
  const prefix = dayPrefix(input.tenantId, input.day);

  let wanted: { key: string; size?: number; contentHash?: string }[];
  if (input.objects) {
    for (const o of input.objects) authorize(prefix, o.key, 'unauthorized_key');
    if (new Set(input.objects.map((o) => o.key)).size !== input.objects.length)
      throw new SourceRefusal('invalid_request', 'a recorded object is named twice');
    if (input.objects.length > limits.maxObjects)
      throw new SourceRefusal('too_many_objects', `more than ${limits.maxObjects} objects were named`);
    wanted = input.objects.map((o) => ({ key: o.key, contentHash: o.contentHash }));
  } else {
    wanted = await listDay(input.source, prefix, limits);
    // Judged from the listing, before a byte is fetched.
    for (const o of wanted)
      if ((o.size ?? 0) > limits.maxObjectBytes)
        throw new SourceRefusal('object_too_large', `'${o.key}' is over ${limits.maxObjectBytes} bytes`, o.key);
    if (wanted.reduce((n, o) => n + (o.size ?? 0), 0) > limits.maxTotalBytes)
      throw new SourceRefusal('too_many_bytes', `the day is over ${limits.maxTotalBytes} bytes`);
  }
  wanted.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const out: DayRead = { tenantId: input.tenantId, day: input.day, objects: [], inputHash: '', decisions: [], deliveries: [] };
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let totalBytes = 0;
  for (const w of wanted) {
    const body = await input.source.get(w.key);
    if (!body) throw new SourceRefusal('missing_object', `'${w.key}' is no longer stored`, w.key);
    const bytes = new Uint8Array(await body.arrayBuffer());
    // Again on what arrived: an object replaced since the listing, or one only ever named.
    if (bytes.byteLength > limits.maxObjectBytes)
      throw new SourceRefusal('object_too_large', `'${w.key}' is over ${limits.maxObjectBytes} bytes`, w.key);
    totalBytes += bytes.byteLength;
    if (totalBytes > limits.maxTotalBytes)
      throw new SourceRefusal('too_many_bytes', `the day is over ${limits.maxTotalBytes} bytes`);
    const contentHash = await contentHashOf(bytes);
    if (w.contentHash !== undefined && w.contentHash !== contentHash)
      throw new SourceRefusal('hash_mismatch', `'${w.key}' does not match its recorded content hash`, w.key);
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      throw new SourceRefusal('unreadable_object', `'${w.key}' is not UTF-8 text`, w.key);
    }
    const read: ObjectRead = {
      key: w.key,
      contentHash,
      byteSize: bytes.byteLength,
      decisions: 0,
      deliveries: 0,
      malformed: 0,
      malformedLines: [],
      outsideDay: 0,
    };
    parseObject(text, input.day, read, out);
    if (out.decisions.length + out.deliveries.length > limits.maxRecords)
      throw new SourceRefusal('too_many_records', `the day has more than ${limits.maxRecords} records`);
    out.objects.push(read);
  }

  out.inputHash = await contentHashOf(
    new TextEncoder().encode(
      JSON.stringify([input.tenantId, input.day, out.objects.map((o) => [o.key, o.contentHash])]),
    ),
  );
  return out;
}

/** A day's count, and what it was counted from and under. */
export interface DayMeasurement {
  measurement: Measurement;
  provenance: {
    tenantId: string;
    day: string;
    inputHash: string;
    objects: ObjectRead[];
    /** The rule as `count-run` records it (`ruleStatesOf`). */
    rules: RuleState[];
  };
}

/** Read a day (`readDay`) and count it with `measure()`, as it counts any records. */
export async function measureDay(input: Parameters<typeof readDay>[0] & { rule: CoverageRule }): Promise<DayMeasurement> {
  const read = await readDay(input);
  return {
    measurement: measure({ decisions: read.decisions, deliveries: read.deliveries, rule: input.rule }),
    provenance: {
      tenantId: read.tenantId,
      day: read.day,
      inputHash: read.inputHash,
      objects: read.objects,
      rules: await ruleStatesOf(input.rule),
    },
  };
}
