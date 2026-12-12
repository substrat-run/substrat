import type { DrainedEvent } from '@substrat-run/contracts';
import type { EventSink } from './platform-sweep.js';

/** The web-standard encoder (Workers, Node, browsers), declared since the kernel compiles without DOM types. */
declare const TextEncoder: new () => { encode(input: string): Uint8Array };
declare const console: { error(message: string): void };

/**
 * The minimal slice of a Workers `[[pipelines]]` binding this sink relies on.
 *
 * A binding, deliberately, and not the stream's HTTP endpoint: the endpoint needs a
 * Workers Pipeline Send token, and a credential that ships the audit spine is one more
 * thing to store, rotate and leak. A binding carries none — it cannot expire, and it
 * cannot be replayed from somewhere else.
 */
interface PipelineStreamLike {
  send(records: readonly Record<string, unknown>[]): Promise<unknown>;
}

/**
 * Cloudflare's documented ceiling is 5 MB per ingestion request. This is the budget the
 * sink packs to, left deliberately under it: `JSON.stringify` here and the encoder on
 * Cloudflare's side need not agree byte for byte, and a batch rejected for being one
 * kilobyte over is a scope that never drains again — its next pass builds the same
 * oversized batch, forever.
 */
export const MAX_REQUEST_BYTES = 4 * 1024 * 1024;

/**
 * The serialized size of one row in BYTES.
 *
 * `JSON.stringify(x).length` is not this, and the difference is not academic: `.length`
 * counts UTF-16 code units, so ordinary Swedish text measures ~13% under its real UTF-8
 * size and CJK or emoji can measure at a third of it. Cloudflare's ceiling is bytes.
 * Measuring a byte budget with a code-unit ruler means a batch can pass the check here
 * and be rejected there — and a rejected batch is a scope that never drains, because the
 * next pass rebuilds exactly the same one.
 *
 * `TextEncoder` is the web-standard UTF-8 encoder, available identically in Workers and
 * Node — the same reason the repo reaches for `globalThis.crypto` over a node import.
 */
const UTF8 = new TextEncoder();
export const byteLength = (row: Record<string, unknown>): number => UTF8.encode(JSON.stringify(row)).length;

/**
 * Why an event cannot be shipped at all, because one event exceeds a whole request, or `null`.
 * It is refused like a row whose value does not fit its column (#4479): left out of the batch,
 * never stamped, so `drainedAt` still claims nothing the lake did not receive, and counted in the
 * pass's `skipped`. It used to throw, which kept the same guarantee but stopped its whole scope.
 */
function tooLargeFor(row: Record<string, unknown>): string | null {
  const bytes = byteLength(row) + 1;
  return bytes > MAX_REQUEST_BYTES ? `it serializes to ${bytes} bytes, over the ${MAX_REQUEST_BYTES}-byte request budget` : null;
}

/** The refusal `sendPacked` throws if a row over the budget reaches it; the event sink refuses those first. */
function tooLarge(event: DrainedEvent, bytes: number): Error {
  return new Error(`event sink: event ${event.id} (${event.type}) serializes to ${bytes} bytes, over the ${MAX_REQUEST_BYTES}-byte request budget`);
}

/** A stream column's type as its schema declares it; `?` where the column may be null. */
export type PipelineColumn = 'string' | 'string?' | 'int64' | 'int64?' | 'timestamp' | 'json' | 'json?';

/**
 * The outbox stream's columns. A copy of `scripts/lake/outbox-stream-schema.generated.json`, which
 * module code cannot read; a test holds the two equal.
 */
export const OUTBOX_LAKE_COLUMNS = {
  id: 'string',
  type: 'string',
  schema_version: 'int64',
  occurred_at: 'timestamp',
  tenant_id: 'string',
  scope_id: 'string',
  actor: 'string',
  entity_type: 'string',
  entity_id: 'string',
  pii_class: 'string',
  subject_id: 'string?',
  payload: 'json?',
  authorization: 'json?',
  impersonation: 'json?',
  delegation: 'json?',
  operation: 'string?',
  version: 'string?',
  caused_by: 'string?',
  invocation_id: 'string?',
  trace_id: 'string?',
  bytes: 'int64',
} as const satisfies Record<string, PipelineColumn>;

/** The stream's text columns, typed so that a value of another type does not compile. */
type TextColumn = {
  [K in keyof typeof OUTBOX_LAKE_COLUMNS]: (typeof OUTBOX_LAKE_COLUMNS)[K] extends 'string' | 'string?' ? K : never;
}[Exclude<keyof typeof OUTBOX_LAKE_COLUMNS, 'trace_id'>];

/**
 * Why the stream would leave this row out, or null when it takes it. Nothing downstream says so:
 * `send` resolves, the row is not in the table, and the caller marks as shipped what the lake never
 * received. So a sink asks before it sends, leaves a row with an answer here out of the batch, and
 * reports it. The answer names the column and the kind of value, never the value.
 */
export function pipelineMisfit(
  row: Record<string, unknown>,
  columns: Readonly<Record<string, PipelineColumn>>,
): string | null {
  for (const name of Object.keys(row)) if (!Object.hasOwn(columns, name)) return `the stream has no column ${name}`;
  for (const [name, column] of Object.entries(columns)) {
    const value = row[name];
    if (value === undefined || value === null) {
      if (!column.endsWith('?')) return `${name} has no value`;
      continue;
    }
    const type = column.replace('?', '');
    if (type === 'json') continue;
    if (type === 'string' ? typeof value === 'string' : Number.isSafeInteger(value)) continue;
    return `${name} is ${typeof value === 'number' ? 'not a whole number' : `of type ${typeof value}`}, and the column is ${type}`;
  }
  return null;
}

/**
 * One drained event as the stream's declared schema wants it.
 *
 * Four shape changes, each forced by the schema rather than chosen:
 *
 * - **`entity` flattens** to `entity_type` / `entity_id`. The envelope holds one ref; the
 *   outbox has always held two columns, and the generated schema follows the outbox.
 * - **`occurredAt` becomes epoch milliseconds.** The spine stores ISO 8601 text — the
 *   repo's rule, and the one that keeps a row and the event announcing it agreeing about
 *   when — while the stream column is a millisecond `timestamp`. The conversion belongs
 *   here, at the seam, and nowhere upstream of it.
 * - **`undefined` becomes `null`.** The envelope spells "absent" by omission for the
 *   optional fields; the stream's columns are nullable and JSON drops an undefined value
 *   entirely. Omitting a declared column and stating it is null are different rows.
 * - **An `actor` that is not a principal becomes JSON text.** The column is text and holds a
 *   principal's bare id; a system, connector, capability or vertical actor is an object. The
 *   lake's readers decode both (`lake-gateway.ts`).
 */
function toRow(e: DrainedEvent, shape: EventRowShape): Record<string, unknown> & Record<TextColumn, string | null> {
  return {
    id: e.id,
    type: e.type,
    schema_version: e.schemaVersion,
    occurred_at: Date.parse(e.occurredAt),
    tenant_id: e.tenantId,
    scope_id: e.scopeId,
    actor: typeof e.actor === 'string' ? e.actor : JSON.stringify(e.actor),
    entity_type: e.entity.entityType,
    entity_id: e.entity.entityId,
    pii_class: e.piiClass,
    subject_id: e.subjectId ?? null,
    payload: e.payload ?? null,
    authorization: e.authorization ?? null,
    impersonation: e.impersonation ?? null,
    // #3176 — the app a delegated call was made by (`{ actor }`), so a lake query can tell
    // it from the person's own action. Null when nobody acted for anyone.
    delegation: e.delegation ?? null,
    operation: e.operation,
    version: e.version,
    // #1237 — the column the drain dropped until it was made part of `DrainedEvent`.
    // A null here is the ordinary case (an operation emitted this directly); a null
    // because nothing supplied it would read as the same thing, which is why the shape
    // makes it required.
    caused_by: e.causedBy,
    // #1237, and the third time this exact omission has been caught: the stream schema
    // derives its columns from the outbox, so declaring one here is not what fills it —
    // this mapper is. A column declared and never written is null on every row in the
    // lake, which reads as "no call was ever recorded" rather than as a gap.
    invocation_id: e.invocationId,
    // §11 — the call's W3C trace id, the key a trace read follows into the lake once Workers
    // Logs have expired. `?? null` because the field is optional on a drained event a deployed
    // app older than it sends; written here for the reason the comment above gives. Only into a
    // stream provisioned with the column: see `EventRowShape`.
    ...(shape.traceId ? { trace_id: e.traceId ?? null } : {}),
  };
}

/**
 * Which columns the bound stream was provisioned with, where the generated schema has grown past
 * a stream already live. A stream's schema cannot be updated, and it refuses a row carrying a key
 * it does not declare as surely as one missing a key it does, so the sink writes exactly the shape
 * the stream has: a column added to `outbox-stream-schema.generated.json` is written only once the
 * stream has been recreated from that file, which is a step per environment.
 *
 * `traceId` (target architecture §11): `trace_id`. Off by default, the shape every stream created
 * before the column has; the control plane turns it on with `LAKE_EVENTS_TRACE_ID=on`, set in the
 * same deploy that binds the recreated stream.
 */
export interface EventRowShape {
  readonly traceId?: boolean;
}

/**
 * The row, plus its own serialized size.
 *
 * Every tenant's events share one parquet file — a Data Catalog sink cannot partition —
 * so R2 reports no per-tenant storage and summing this column per tenant is the only
 * honest per-tenant measure the lake can offer. It is the row AS SHIPPED, not as stored;
 * see SINK_COMPUTED in tools/lake-schema-emit.mjs for why that is the better billing
 * basis rather than a concession.
 *
 * **Deduplicate before summing.** A bare `SUM(bytes) GROUP BY tenant_id` is wrong here,
 * and this file's own delivery contract is why: `ship` is at-least-once, so a batch whose
 * later chunk failed re-sends the prefix that already landed, and those rows are real rows
 * in the table. Summing them bills a tenant for the platform's retry. The lake is keyed by
 * event id, which is what makes the duplicate reconcilable — so collapse on `(tenant_id,
 * id)` first and sum one row per event:
 *
 * ```sql
 * SELECT tenant_id, SUM(bytes) FROM (
 *   SELECT DISTINCT tenant_id, id, bytes FROM kernel.events
 * ) GROUP BY tenant_id
 * ```
 *
 * `bytes` is deterministic for a given event — the same row serializes to the same
 * length — so `DISTINCT` over the triple collapses duplicates rather than multiplying
 * them, which would not hold for a column the shipper recomputed per attempt.
 *
 * Measured on the row WITHOUT this field, then the field added — the alternative is a
 * fixpoint, since writing the number changes the length that produced it. So `bytes` is
 * the size of the event's own data and excludes itself, which is both computable and the
 * quantity anyone would actually want to be charged for.
 */
function toSizedRow(e: DrainedEvent, shape: EventRowShape): Record<string, unknown> {
  const row = toRow(e, shape);
  return { ...row, bytes: byteLength(row) };
}

/**
 * Send rows in requests packed under the byte budget, one after another, and answer how many
 * requests it took. Shared by the event sink and the directory's (`directory-lake-sink.ts`).
 *
 * Packed by BYTES, not by count. The drain's budget is a row count (200 by default) and the
 * ceiling here is a size, so one scope emitting fat payloads reaches the limit in far fewer rows
 * than one emitting thin ones. A count-based split would work until the day a vertical started
 * attaching documents. Sequential, so a failure part-way re-sends a bounded prefix next time.
 */
export async function sendPacked(
  stream: unknown,
  items: readonly { row: Record<string, unknown>; refuse(bytes: number): Error }[],
): Promise<number> {
  const pipeline = stream as PipelineStreamLike;
  let batch: Record<string, unknown>[] = [];
  let bytes = 0;
  let requests = 0;
  const flush = async () => {
    if (batch.length === 0) return;
    await pipeline.send(batch);
    requests += 1;
    batch = [];
    bytes = 0;
  };
  for (const { row, refuse } of items) {
    // The BUDGET measures the row as actually sent, `bytes` field included — what Cloudflare
    // weighs is the request, not the row. +1 for the comma this row contributes to the array.
    const size = byteLength(row) + 1;
    if (size > MAX_REQUEST_BYTES) throw refuse(size);
    if (bytes + size > MAX_REQUEST_BYTES) await flush();
    batch.push(row);
    bytes += size;
  }
  await flush();
  return requests;
}

/**
 * The Pipelines implementation of the `EventSink` seam (#1334) — Tier 2 proper, the row
 * kernel-design §5.3 names for the Cloudflare adapter: "Event transport | Pipelines →
 * Iceberg/R2". `createR2EventSink` is the same seam's NDJSON staging shape, and the pure
 * adapter's counterpart; the drain never learns which it is bound to.
 *
 * **Ordering, and what a partial ship means.** A batch over the request budget is packed
 * into several requests and sent one after another. If the third fails, `ship` throws,
 * the sweep stamps NOTHING, and the whole batch is offered again next tick — so the
 * first two chunks land twice. That is the trade the seam's contract already names: at
 * least once, never fewer, because the lake is keyed by event id and a duplicate is
 * reconcilable where a hole is not. Sending sequentially rather than in parallel keeps
 * the duplicated prefix small and bounded instead of arbitrary.
 *
 * **What a resolved `send` claims.** Cloudflare documents the promise as resolving "when
 * records are confirmed as ingested" into the durable stream. That is what licenses the
 * `drainedAt` stamp, and it is the one assumption this sink rests on: if a future runtime
 * resolves early, "the lake has everything" silently stops being checkable. It is stated
 * here so that a change to it is a change to something written down.
 */
export function createPipelinesEventSink(stream: unknown, shape: EventRowShape = {}): EventSink {
  return {
    async ship(scope, events) {
      const first = events[0];
      const last = events[events.length - 1];
      if (!first || !last) {
        // The sweep never ships an empty batch; returning a ref for records that were
        // never sent would be a lie, and the stamp it licenses would be one too.
        throw new Error('event sink: refusing to ship an empty batch');
      }

      const items: { row: Record<string, unknown>; refuse(bytes: number): Error }[] = [];
      const refused: string[] = [];
      for (const event of events) {
        const row = toSizedRow(event, shape);
        const why = pipelineMisfit(row, OUTBOX_LAKE_COLUMNS) ?? tooLargeFor(row);
        if (why === null) {
          items.push({ row, refuse: (bytes: number) => tooLarge(event, bytes) });
          continue;
        }
        // Every path that ships says so, the app's own script included; one line a batch.
        if (refused.length === 0) console.error(`event sink: event ${event.id} (${event.type}) does not fit the stream and stays in the outbox: ${why}`);
        refused.push(event.id);
      }
      const requests = await sendPacked(stream, items);

      // Not addressable, and shaped so it cannot be mistaken for something that is: a
      // stream has no key to hand back the way an R2 object does. What the caller's
      // report can honestly carry is which scope's events went, over what id range, in
      // how many requests.
      return {
        ref: `pipelines:${scope.scopeId}/${first.id}..${last.id}#${requests}`,
        ...(refused.length > 0 ? { refused } : {}),
      };
    },
  };
}
