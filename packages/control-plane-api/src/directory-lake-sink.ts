import type { DirectoryLakeRow, DirectoryLakeSink } from '@substrat-run/kernel';
import { byteLength, pipelineMisfit, sendPacked, type PipelineColumn } from './pipelines-sink.js';

/** The directory stream's columns: a copy of `scripts/lake/directory-stream-schema.generated.json`, held equal by a test. */
export const DIRECTORY_LAKE_COLUMNS = {
  seq: 'int64?',
  dataset: 'string',
  row_key: 'string',
  tenant_id: 'string?',
  scope_id: 'string?',
  at: 'timestamp',
  kind: 'string?',
  actor: 'string?',
  captured_at: 'timestamp',
  row: 'json',
  bytes: 'int64',
} as const satisfies Record<string, PipelineColumn>;

/**
 * K-70 (tenants × time data leaves the objects): the Pipelines implementation of the directory's
 * `DirectoryLakeSink`, shipping its outbox to the lake's directory table. The stream's fields are
 * `scripts/lake/directory-stream-schema.generated.json`, derived from `_substrat_directory_outbox`.
 *
 * The same delivery contract as the event sink (`pipelines-sink.ts`): rows are packed by bytes
 * and sent one request after another, a resolved `send` is Cloudflare confirming the records are
 * in the durable stream, and a failure part-way throws so nothing is acknowledged and the batch
 * goes again (at least once). The lake keeps every version of a row, keyed by
 * (`dataset`, `row_key`), ordered by `captured_at` and then `seq`; a duplicate is the same version.
 *
 * Two shape changes, forced by the stream schema as they are for events: `at` and `captured_at`
 * become epoch milliseconds (a day's `at`, `2026-11-24`, is that day's UTC midnight), and `row`
 * travels as the JSON object it is rather than as text.
 */
function toRow(r: DirectoryLakeRow): Record<string, unknown> {
  const row = {
    seq: r.seq,
    dataset: r.dataset,
    row_key: r.rowKey,
    tenant_id: r.tenantId,
    scope_id: r.scopeId,
    at: Date.parse(r.at),
    kind: r.kind,
    actor: r.actor,
    captured_at: Date.parse(r.capturedAt),
    row: JSON.parse(r.row) as unknown,
  };
  // The row's own size, without this field, as the event sink measures it: per-tenant volume.
  return { ...row, bytes: byteLength(row) };
}

export function createPipelinesDirectoryLakeSink(stream: unknown): DirectoryLakeSink {
  return {
    async ship(rows) {
      const first = rows[0];
      const last = rows[rows.length - 1];
      if (!first || !last) throw new Error('directory lake sink: refusing to ship an empty batch');
      const items: { row: Record<string, unknown>; refuse(bytes: number): Error }[] = [];
      const refused: DirectoryLakeRow[] = [];
      for (const r of rows) {
        const row = toRow(r);
        const why = pipelineMisfit(row, DIRECTORY_LAKE_COLUMNS);
        if (why === null) {
          items.push({
            row,
            refuse: (bytes: number) =>
              new Error(`directory lake sink: ${r.dataset} ${r.rowKey} serializes to ${bytes} bytes, over one request; it stays queued`),
          });
          continue;
        }
        if (refused.length === 0) console.error(`directory lake sink: ${r.dataset} ${r.rowKey} does not fit the stream and stays queued: ${why}`);
        refused.push(r);
      }
      const requests = await sendPacked(stream, items);
      const span = first.seq !== null && last.seq !== null ? `${first.seq}..${last.seq}` : `${first.dataset}:${first.rowKey}..${last.rowKey}`;
      return { ref: `pipelines:directory/${span}#${requests}`, ...(refused.length > 0 ? { refused } : {}) };
    },
  };
}
