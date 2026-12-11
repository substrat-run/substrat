#!/usr/bin/env node
/**
 * The lake's stream schema, derived from the outbox rather than typed beside it.
 *
 * `scripts/lake/outbox-stream-schema.generated.json` is what the Tier-2 stream is created
 * with: the columns of `_substrat_outbox` as Cloudflare Pipelines field declarations. It
 * restates a shape that already exists in two adapter DDLs — and the first hand-written
 * copy of it dropped `caused_by` on its first attempt (#1237). That is the case the
 * three-marks rule in CLAUDE.md exists for, so this is the producer and `--check` is the
 * gate.
 *
 * The SOURCE is the effective `_substrat_outbox` the pure adapter builds — the DDL block
 * plus the columns `runtime()` ALTERs in afterwards — read through the same extraction
 * `lint:spine-ddl` uses, which separately proves the hosted adapter builds the same table.
 * So a column that reaches production reaches this file, or CI is red until it does.
 *
 * What the DDL cannot say is the stream TYPE: `payload TEXT` is JSON on the wire,
 * `occurred_at TEXT` is a timestamp, `schema_version INTEGER` is an int64. That half is the
 * table below, keyed by column — and it is a closed list on both sides: an outbox column
 * the table does not name fails (the lake would silently drop it), and a table entry
 * naming no column fails (the table has drifted from the outbox). `required` is the
 * column's NOT NULL, which is the one fact the DDL does hold.
 *
 * K-70 (tenants × time data leaves the objects) adds a second stream, the directory's own:
 * `scripts/lake/directory-stream-schema.generated.json`, derived the same way from
 * `_substrat_directory_outbox` as the pure adapter's directory builds it
 * (`packages/kernel/src/directory-lake.ts`). Each stream is the table below plus its own
 * STREAM_TYPE / NOT_SHIPPED / SINK_COMPUTED, held by the same closed-list checks.
 *
 * #3472 adds a third, the delivery broker's own delivery events (retries, pauses, dead letters):
 * `scripts/lake/broker-delivery-stream-schema.generated.json`, derived from `broker_delivery_events`
 * as the kernel's `migrateBrokerStore` builds it. That table is not spine and lives in no adapter's
 * DDL block: it is a step of `BROKER_SCHEMA` (`packages/kernel/src/broker-schema.ts`), which both
 * adapters' brokers run. So this runs those steps themselves, from the kernel's build, and reads the
 * table back. **That stream needs `pnpm build` first**, as `lint:permissions` does; CI's checks job
 * builds before it runs this.
 *
 * The delivery stream's schema also has an IDENTITY the control plane's build carries
 * (`packages/control-plane-api/src/broker-delivery-stream.generated.ts`, from
 * `scripts/lake/schema-identity.mjs`): the bind setting `BROKER_DELIVERY_LAKE_STREAM` names the
 * stream and the identity it was provisioned with, and the uploader binds nothing when the two
 * differ. So a change to the broker's table regenerates the identity here, in the same gate, and a
 * stream made from the old schema stops being bound until it is provisioned again.
 *
 *   node tools/lake-schema-emit.mjs           # (re)write every file
 *   node tools/lake-schema-emit.mjs --check   # CI: fail if any file is not what this emits
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { directoryTableColumns, scopeTableColumns } from './spine-ddl-drift.mjs';
import { streamSchemaIdentity } from '../scripts/lake/schema-identity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');

/**
 * Stream field type per outbox column. `timestamp` carries `unit: 'millisecond'`, the
 * precision the ISO text the kernel writes actually has.
 */
const OUTBOX_STREAM_TYPE = {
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
  subject_id: 'string',
  payload: 'json',
  authorization: 'json',
  impersonation: 'json',
  delegation: 'json',
  operation: 'string',
  version: 'string',
  caused_by: 'string',
  invocation_id: 'string',
  trace_id: 'string',
};

/**
 * Outbox columns that are drain bookkeeping, not history. `drained_at` records that the
 * shipper took the row; the lake is what it took the row TO, so the column would be a
 * fact about the copy, not the event.
 *
 * `entity_seq` (K-75) is the event's place in its entity's stream, there for a consumer that has
 * to notice a missing event. The lake keeps every event and no row is pruned from it, so a reader
 * numbers them there, and shipping the column would mean provisioning the stream again.
 */
const OUTBOX_NOT_SHIPPED = new Set(['drained_at', 'entity_seq']);

/**
 * Columns the SINK computes, which exist in no DDL and so cannot be derived.
 *
 * The third category, and it needs naming rather than smuggling: the two above are about
 * which outbox columns travel, while these are facts about the SHIPMENT that only the
 * thing doing the shipping knows. They are appended after the derived fields and
 * deliberately exempt from the drift check below — a `seen.has()` over them would fail
 * every time, since the whole point is that the outbox does not have them.
 *
 * `bytes` is the row's serialized UTF-8 size, which is what makes per-tenant volume
 * answerable at all: every tenant's events share one parquet file, so R2 reports no
 * per-tenant storage and summing this column per tenant is the only honest measure.
 * Sum it over DEDUPLICATED rows — `SELECT DISTINCT tenant_id, id, bytes` first — because
 * the sink is at-least-once and a retried batch re-lands its already-ingested prefix;
 * a bare `SUM(bytes)` bills a tenant for the platform's retry. See the sink's own header
 * (packages/control-plane-api/src/pipelines-sink.ts) for the query.
 * It counts the row AS SHIPPED, not as stored — parquet is columnar and zstd-compressed,
 * and a tenant's share of a shared compressed file is not attributable to them anyway.
 * Billing on logical volume is the more defensible basis for exactly that reason: it does
 * not move when compaction runs, or when another tenant's data happens to compress well.
 *
 * Anything added here is a schema change, and a stream's schema cannot be updated — see
 * the --check message. Adding one after data exists means a NEW TABLE, because a sink
 * refuses to write to an existing one.
 */
const OUTBOX_SINK_COMPUTED = [
  { name: 'bytes', type: 'int64', required: true },
];

/**
 * K-70: the directory outbox's columns as stream fields. `row` is the source row as a JSON object
 * of its columns (`directory-lake.ts`), so a column a source table grows travels inside it with no
 * stream change; the envelope beside it is what a lake read filters on.
 */
const DIRECTORY_STREAM_TYPE = {
  seq: 'int64',
  dataset: 'string',
  row_key: 'string',
  tenant_id: 'string',
  scope_id: 'string',
  at: 'timestamp',
  kind: 'string',
  actor: 'string',
  captured_at: 'timestamp',
  row: 'json',
};

/**
 * Columns required in the outbox that the stream must still accept as null, each with why. A
 * backfilled row (`readDirectoryLakeBackfill`) is shipped straight from its table and never
 * queued, so it has no `seq`.
 */
const DIRECTORY_NULLABLE = { seq: 'a backfilled row is shipped without queueing, so it has no seq' };

/**
 * #3472: the broker's delivery events as stream fields. Ids, enumerated steps and outcomes, and
 * numbers: never content (`packages/kernel/src/broker-delivery-events.ts`).
 */
const BROKER_DELIVERY_STREAM_TYPE = {
  seq: 'int64',
  at: 'timestamp',
  tenant_id: 'string',
  scope_id: 'string',
  channel: 'string',
  receiver: 'string',
  message_id: 'string',
  trace_id: 'string',
  step: 'string',
  outcome: 'string',
  attempts: 'int64',
  status: 'int64',
  wait_ms: 'int64',
};

/**
 * What the broker adds as it ships, which no row stores: the app and environment are the broker's
 * own name (one object per tenant, app and environment), and `bytes` is the row's size, as above.
 * A row's key in the lake is (tenant_id, app, environment, seq).
 */
const BROKER_DELIVERY_SINK_COMPUTED = [
  { name: 'app', type: 'string', required: true },
  // Null for production's broker, as every other broker record leaves it.
  { name: 'environment', type: 'string', required: false },
  ...OUTBOX_SINK_COMPUTED,
];

/**
 * A broker table's columns, as the kernel's own `migrateBrokerStore` builds them, from its build.
 * The module has no runtime imports, so it loads alone.
 */
async function brokerTableColumns(table) {
  const built = path.join(ROOT, 'packages/kernel/dist/broker-schema.js');
  if (!fs.existsSync(built)) {
    console.error(`✗ ${path.relative(ROOT, built)} is missing: the broker's stream schema is read from the kernel's build. Run \`pnpm build\` first.`);
    process.exit(1);
  }
  const { migrateBrokerStore } = await import(pathToFileURL(built).href);
  const db = new DatabaseSync(':memory:');
  migrateBrokerStore({
    run: (q, ...p) => void db.prepare(q).run(...p),
    all: (q, ...p) => db.prepare(q).all(...p),
    transaction: (fn) => {
      db.exec('BEGIN');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },
  });
  const cols = db.prepare(`SELECT name, type, "notnull", pk FROM pragma_table_info(?)`).all(table);
  if (cols.length === 0) throw new Error(`the kernel's broker schema builds no table named ${table}`);
  return cols;
}

const STREAMS = [
  {
    out: 'scripts/lake/outbox-stream-schema.generated.json',
    table: '_substrat_outbox',
    columns: scopeTableColumns,
    streamType: OUTBOX_STREAM_TYPE,
    notShipped: OUTBOX_NOT_SHIPPED,
    sinkComputed: OUTBOX_SINK_COMPUTED,
    nullable: {},
  },
  {
    out: 'scripts/lake/directory-stream-schema.generated.json',
    table: '_substrat_directory_outbox',
    columns: directoryTableColumns,
    streamType: DIRECTORY_STREAM_TYPE,
    notShipped: new Set(),
    // The same per-row size, for the same reason: the directory's rows share one table too.
    sinkComputed: OUTBOX_SINK_COMPUTED,
    nullable: DIRECTORY_NULLABLE,
  },
  {
    out: 'scripts/lake/broker-delivery-stream-schema.generated.json',
    table: 'broker_delivery_events',
    columns: brokerTableColumns,
    streamType: BROKER_DELIVERY_STREAM_TYPE,
    notShipped: new Set(),
    sinkComputed: BROKER_DELIVERY_SINK_COMPUTED,
    nullable: {},
    identityOut: 'packages/control-plane-api/src/broker-delivery-stream.generated.ts',
  },
];

/** The TypeScript module carrying a stream schema's identity into the control plane's build. */
function identityModule(schemaFile, schemaText) {
  return `// GENERATED by tools/lake-schema-emit.mjs from ${schemaFile} — do not edit by hand.
/**
 * #3472: the identity of the delivery broker's delivery-events stream schema this build ships
 * (\`scripts/lake/schema-identity.mjs\`). \`BROKER_DELIVERY_LAKE_STREAM\` names a stream as
 * \`<stream id>@<identity>\`, and the uploader binds it only when the identity is this one, so a stream
 * provisioned from an older schema is never handed the rows this build ships.
 */
export const BROKER_DELIVERY_STREAM_SCHEMA_ID = '${streamSchemaIdentity(schemaText)}';
`;
}

/** A stream type's SQL storage class, so the table above cannot mis-declare a column. */
const STORAGE_OF = { string: 'TEXT', json: 'TEXT', timestamp: 'TEXT', int64: 'INTEGER' };

async function emit({ table: TABLE, columns: columnsOf, streamType: STREAM_TYPE, notShipped: NOT_SHIPPED, sinkComputed: SINK_COMPUTED, nullable }) {
  const columns = await columnsOf(TABLE);
  const problems = [];
  const fields = [];
  for (const col of columns) {
    if (NOT_SHIPPED.has(col.name)) continue;
    const type = STREAM_TYPE[col.name];
    if (!type) {
      problems.push(
        `${TABLE}.${col.name} has no stream type — add it to STREAM_TYPE in tools/lake-schema-emit.mjs ` +
          `(or to NOT_SHIPPED, if it is bookkeeping the lake must not carry)`,
      );
      continue;
    }
    if (STORAGE_OF[type] !== col.type) {
      problems.push(`${TABLE}.${col.name} is ${col.type} in the DDL but declared ${type} for the stream`);
    }
    fields.push({
      name: col.name,
      type,
      required: Boolean(col.notnull || col.pk) && !(col.name in nullable),
      ...(type === 'timestamp' ? { unit: 'millisecond' } : {}),
    });
  }
  for (const f of SINK_COMPUTED) {
    if (STREAM_TYPE[f.name]) {
      problems.push(`${f.name} is both SINK_COMPUTED and STREAM_TYPE — it cannot be derived and supplied`);
      continue;
    }
    fields.push({ name: f.name, type: f.type, required: f.required });
  }
  const seen = new Set(columns.map((c) => c.name));
  for (const name of [...Object.keys(STREAM_TYPE), ...NOT_SHIPPED, ...Object.keys(nullable)]) {
    if (!seen.has(name)) problems.push(`STREAM_TYPE/NOT_SHIPPED/nullable names ${name}, which ${TABLE} no longer has`);
  }
  if (problems.length > 0) {
    console.error(`✗ lake schema cannot be derived:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
  return `${JSON.stringify({ fields }, null, 2)}\n`;
}

let drift = false;
/** Write `next` to `out`, or with --check refuse a file that differs. */
function writeOrCheck(out, next, source, hint) {
  const file = path.join(ROOT, out);
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (CHECK) {
    if (current !== next) {
      console.error(`✗ ${out} is not what tools/lake-schema-emit.mjs emits from ${source}.\n${hint}`);
      drift = true;
    } else {
      console.log(`lake schema: ${out} matches ${source}`);
    }
  } else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, next);
    console.log(`${current === next ? 'unchanged' : 'wrote'} ${out}`);
  }
}
for (const stream of STREAMS) {
  const { out: OUT, table: TABLE } = stream;
  const next = await emit(stream);
  writeOrCheck(
    OUT,
    next,
    TABLE,
    `  Run \`pnpm lint:lake-schema\` and commit the result. A stream already created from the\n` +
      `  old file is NOT updated by that — the live table needs an Iceberg schema evolution.`,
  );
  if (stream.identityOut) {
    writeOrCheck(
      stream.identityOut,
      identityModule(OUT, next),
      OUT,
      `  Run \`pnpm lint:lake-schema\` and commit the result. The bind setting names the identity its\n` +
        `  stream was provisioned with, so a new identity also means provisioning that stream again.`,
    );
  }
}
if (drift) process.exit(1);
