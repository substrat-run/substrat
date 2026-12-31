import {
  assertReplayableDump,
  assertSqlIdentifier,
  DUMP_OBJECTS_QUERY,
  dumpObjectsOf,
  isRuntimeTable,
  jsonDump,
  type DumpObjectRow,
  replayDumpObjects,
  problemDetail,
  rebindReviewReasonIn,
  scopeId,
  scopeStoreDump,
  tablesFromJson,
  tenantId,
  type MigrationDiff,
  plainIntegers,
} from '@substrat-run/contracts';
/**
 * `substrat scope pull <scopeId>` — bring a scope's data to the local inner loop
 * (preview-and-snapshots.md §8; the substrat analog of `vercel env pull`).
 *
 * The pull crosses the platform's trust boundary ON PURPOSE, so the server side is
 * the gate: staff-gated, audited, jurisdiction-checked, and MASKED by default —
 * `--full` is the explicit break-glass for full fidelity. This end only receives
 * what the gate released and writes it to a file.
 *
 * The file is a REAL SQLite database named `<tenantId>__<scopeId>.sqlite` — exactly
 * the shape `@substrat-run/adapter-sqlite` stores scopes in, so a local harness can
 * run the identical vertical against it. Written with `node:sqlite` (node 22.13+);
 * on an older node the dump lands as JSON next to where the db would have been.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { SessionExpired } from './config.js';
import { fetchWhoami } from './whoami.js';
import {
  ControlPlaneError,
  SCOPE_MIGRATION_UNKNOWN_REASONS,
  type DumpTable,
  type ExportBreakAck,
  type PromoteReviewBinding,
  type PulledDump,
  type ScopeMigrationStatus,
} from '@substrat-run/control-plane-client';
import { planeFor, refusalBody, viaPlane } from './plane.js';
import { formatScopeEntitlements } from './entitlements.js';
import type { EntitlementGrant } from '@substrat-run/contracts';
import { orderTablesByForeignKeys } from './dump-order.js';
import { exportBreakListing, formatMigrationDiff, formatStoreClasses, idOf, reviewToken, type ExportBreaks } from './promote.js';

interface Backup {
  tables: DumpTable[];
  origin?: { tenantId: string; scopeId: string };
  capturedAt?: string;
  /** Present when the file named scope stores. Absent leaves them untouched on restore. */
  stores?: { binding: string; driver: string; tables: DumpTable[] }[];
  /** A `.dump.json`'s own word on whether it is masked, sent on as the file has it. */
  masked?: unknown;
}

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

/** Resolve `--tenant` (id or slug) / the stored default slug to a tenant ID. */
export async function resolveTenantId(
  controlPlaneUrl: string,
  header: Record<string, string>,
  tenant: string | undefined,
): Promise<string> {
  if (!tenant) {
    throw new Error('no tenant — pass --tenant <id-or-slug> or set a default with `substrat login`');
  }
  if (ULID.test(tenant)) return tenant.toUpperCase();
  const { user, tenants } = await fetchWhoami(controlPlaneUrl, header);
  if (user === null && header.authorization) throw new SessionExpired('session expired — run `substrat login`');
  const match = tenants.find((t) => t.slug === tenant || t.id === tenant);
  if (!match) {
    throw new Error(
      `workspace '${tenant}' is not one of yours — pass --tenant with a tenant id, or check \`substrat whoami\``,
    );
  }
  return match.id;
}

/** SQLite bind values are null/string/number/bigint/bytes; anything else stringifies. */
const bindable = (v: unknown): null | string | number | bigint | Uint8Array =>
  v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint' || v instanceof Uint8Array
    ? v
    : JSON.stringify(v);

/** Bytes of no length, which `node:sqlite` binds as NULL: written into the statement instead. */
const isEmptyBytes = (v: unknown): boolean => v instanceof Uint8Array && v.length === 0;

/** Write the dump as a real SQLite file. False when node:sqlite is unavailable. */
async function writeSqlite(path: string, dump: PulledDump): Promise<boolean> {
  let DatabaseSync: (typeof import('node:sqlite'))['DatabaseSync'];
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return false; // node < 22.13 — the caller falls back to JSON
  }
  // Everything the dump asserts about itself is judged BEFORE the destination is
  // touched: the names that reach SQL as identifiers, and the head of every table's
  // DDL. Checked here rather than only at the caller because this is the site that
  // interpolates and executes them — and checked ahead of the `rmSync` so a refused
  // dump leaves the previous pull's file where it was instead of deleting it first.
  const objects = assertReplayableDump(dump.tables);
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  try {
    // Insert parents before children — this writer defers no FK check, so an
    // FK-unordered dump would trip a constraint on the first child row.
    for (const t of orderTablesByForeignKeys(dump.tables)) {
      // A dump's `ddl` is untrusted SQL text, and `exec` runs EVERY statement in it —
      // so `CREATE TABLE x (…); ATTACH DATABASE …;` used to execute both. `prepare`
      // compiles only the first statement and `run` executes only that one, and the
      // check above has already pinned that first statement to this table's CREATE
      // TABLE, so whatever follows it in the text is inert.
      db.prepare(t.ddl).run();
      if (t.rows.length === 0) continue;
      const cols = t.columns.map((c) => `"${c}"`).join(', ');
      const stmts = new Map<string, ReturnType<typeof db.prepare>>();
      for (const row of t.rows) {
        const marks = t.columns.map((_, i) => (isEmptyBytes(row[i]) ? "x''" : '?')).join(', ');
        const stmt = stmts.get(marks) ?? db.prepare(`INSERT INTO "${t.name}" (${cols}) VALUES (${marks})`);
        stmts.set(marks, stmt);
        stmt.run(...row.filter((v) => !isEmptyBytes(v)).map(bindable));
      }
    }
    // #2820: the module tables' own indexes and triggers, after every row they judge.
    replayDumpObjects(objects, (ddl) => db.prepare(ddl).run());
  } finally {
    db.close();
  }
  return true;
}

export async function pullScope(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  full: boolean;
  outDir: string;
}): Promise<void> {
  const pulled = await viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).exportScope(opts.tenantId, opts.scopeId, opts.full),
    (e) => new Error(problemDetail(refusalBody(e)) ?? `pull refused: ${e.status} ${e.statusText}`),
  );
  // #2820: a masked pull carries none of the module's indexes, triggers and views, and says nothing about them.
  const dump = pulled.masked ? { ...pulled, tables: pulled.tables.map(({ objects: _o, objectKinds: _k, ...t }) => t) } : pulled;
  // The WHOLE rule, checked before EITHER writer, so the node-<22.13 JSON fallback
  // cannot leave a dump on disk that a later `scope restore` would then have to
  // refuse. Names alone would not do it: `writeSqlite` returns before its own check
  // when `node:sqlite` is missing, so the schema text would go unjudged on exactly
  // the path that skips the SQLite writer.
  // #2820: a .sqlite holds only the objects it can create, so a pull carrying one a restore leaves
  // out is written as the JSON dump, which carries it as it came (and a restore names it again).
  const { skipped } = assertReplayableDump(dump.tables);

  mkdirSync(opts.outDir, { recursive: true });
  const base = join(opts.outDir, `${dump.tenantId}__${dump.scopeId}`);
  const rows = dump.tables.reduce((n, t) => n + t.rows.length, 0);

  // A `.sqlite` file holds the scope's tables only, and `readDump` reads no stores back
  // from one, so a pull that carries scope stores is written as the JSON dump: restoring
  // it then restores the stores too, instead of leaving them as they were. An earlier
  // pull's `.sqlite` is removed, so the stale copy is not the file left to restore.
  const stores = dump.stores?.length ?? 0;
  const wroteSqlite = stores === 0 && skipped.length === 0 && (await writeSqlite(`${base}.sqlite`, dump));
  const file = wroteSqlite ? `${base}.sqlite` : `${base}.dump.json`;
  if (!wroteSqlite) {
    // Written beside the target and renamed into place, so a crash or a failed write
    // leaves the previous complete `.dump.json` instead of a truncated one.
    const staged = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(staged, JSON.stringify(jsonDump(dump), null, 2));
      renameSync(staged, file);
    } catch (e) {
      rmSync(staged, { force: true });
      throw e;
    }
    if (stores > 0 || skipped.length > 0) rmSync(`${base}.sqlite`, { force: true });
  }

  console.log(`✓ pulled ${dump.tables.length} tables (${rows} rows), captured ${dump.capturedAt}`);
  console.log(`  → ${file}`);
  if (stores > 0) {
    console.log(`  (JSON — the pull carries ${stores} scope store${stores === 1 ? '' : 's'}, which a .sqlite file cannot hold)`);
  } else if (skipped.length > 0) {
    console.log(`  (JSON — the pull carries ${skipped.join(', ')}, which a restore leaves out and a .sqlite file cannot hold)`);
  } else if (!wroteSqlite) {
    console.log('  (JSON fallback — node 22.13+ writes a ready-to-run .sqlite instead)');
  }
  if (dump.masked) {
    console.log('  pseudonymized: recognized PII columns carry deterministic fake values,');
    console.log('    not real ones. Free text and national identifiers read [masked]. A column,');
    console.log('    or a field in an event or request payload, not recognized by name is kept');
    console.log('    as it is. Stored results and job records are not in the file.');
    console.log('    Still personal data — a rare combination can re-identify. Pass --full');
    console.log('    for a break-glass pull of the real values.');
    console.log('  for looking, not for putting back: a masked pull carries no module indexes,');
    console.log('    triggers, stored results or jobs, so a restore from this file puts none back.');
    console.log('  ids are kept as they are: an app that uses an address as an id shows it in the file.');
    console.log('  a masked file does not restore over a live app’s data; it loads into a preview,');
    console.log('    a named environment or a local world.');
  } else {
    console.log('  ⚠ FULL-FIDELITY pull: this file contains real customer data.');
    console.log('    Treat it as production data — do not share it, delete it when done.');
  }
}

/** Read a dump from disk: a real `.sqlite` file (node:sqlite), or a `.dump.json`. */
async function readDump(file: string): Promise<Backup> {
  if (!file.endsWith('.sqlite')) {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PulledDump>;
    if (!Array.isArray(parsed.tables)) throw new Error(`${file} is not a scope dump (no tables)`);
    // The file is whatever the builder passed to --file, and all of it — the names
    // AND the schema text — ends up in SQL on the server's loader. Refuse a crafted
    // one here rather than forwarding it: the server refuses it too, but a dump that
    // never leaves the machine is the property this end is claiming.
    parsed.tables = tablesFromJson(parsed.tables);
    assertReplayableDump(parsed.tables);
    // FK-order before we POST — the server inserts in the order it receives, and an
    // older control plane defers no FK check, so parents must arrive before children.
    const hasTenant = parsed.tenantId !== undefined;
    const hasScope = parsed.scopeId !== undefined;
    if (hasTenant !== hasScope) {
      throw new Error(`${file} has incomplete backup provenance (tenantId and scopeId must appear together)`);
    }
    const origin = hasTenant
      ? { tenantId: tenantId.parse(parsed.tenantId), scopeId: scopeId.parse(parsed.scopeId) }
      : undefined;
    const capturedAt = parsed.capturedAt;
    if (capturedAt !== undefined && (typeof capturedAt !== 'string' || capturedAt.length === 0)) {
      throw new Error(`${file} has an invalid capturedAt`);
    }
    let stores: Backup['stores'];
    if (parsed.stores !== undefined) {
      const parsedStores = scopeStoreDump.array().safeParse(parsed.stores);
      if (!parsedStores.success) throw new Error(`${file} has an invalid stores list`);
      stores = parsedStores.data;
    }
    return { tables: orderTablesByForeignKeys(parsed.tables), origin, capturedAt, stores, masked: (parsed as { masked?: unknown }).masked };
  }
  let DatabaseSync: (typeof import('node:sqlite'))['DatabaseSync'];
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw new Error('reading a .sqlite backup needs node 22.13+ (node:sqlite) — or pass a .dump.json');
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const tables: DumpTable[] = [];
    // #2820: the module tables' own indexes and triggers ride with them, as an export carries them.
    const rows = (
      db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`).all() as { name: string; sql: string }[]
    ).filter((r) => !isRuntimeTable(r.name));
    const objects = dumpObjectsOf(db.prepare(DUMP_OBJECTS_QUERY).all() as DumpObjectRow[], rows.map((r) => r.name));
    for (const t of rows) {
      // `sqlite_master` is data in the file we were handed, so its names are as
      // untrusted as a JSON dump's — check before interpolating, not after.
      assertSqlIdentifier(t.name, 'table name');
      const cols = (db.prepare(`PRAGMA table_info("${t.name}")`).all() as { name: string }[]).map((c) => c.name);
      for (const c of cols) assertSqlIdentifier(c, `column name in table ${JSON.stringify(t.name)}`);
      const read = db.prepare(`SELECT * FROM "${t.name}"`);
      // Read as numbers, an integer past 2^53 fails the read.
      read.setReadBigInts(true);
      const data = read.all() as Record<string, unknown>[];
      tables.push({ name: t.name, ddl: t.sql, columns: cols, rows: plainIntegers(data.map((r) => cols.map((c) => r[c]))), ...objects(t.name) });
    }
    // A file holding none (a pull from before they were written, or a masked one) carries no
    // `objects` at all, so the restore records them as not carried rather than as none.
    if (!tables.some((t) => t.objects?.length)) for (const t of tables) delete t.objects;
    // Nor does it say it looked for views when it holds none: a file pulled before views were carried
    // cannot be told from one that had none, so the restore refuses it only when the app's migrations make one.
    if (!tables.some((t) => t.objects?.some((o) => o.type === 'view'))) for (const t of tables) delete t.objectKinds;
    const namedOrigin = /^([0-9A-HJKMNP-TV-Z]{26})__([0-9A-HJKMNP-TV-Z]{26})\.sqlite$/i.exec(basename(file));
    const origin = namedOrigin
      ? { tenantId: tenantId.parse(namedOrigin[1]!.toUpperCase()), scopeId: scopeId.parse(namedOrigin[2]!.toUpperCase()) }
      : undefined;
    return { tables: orderTablesByForeignKeys(tables), origin };
  } finally {
    db.close();
  }
}

/**
 * `substrat scope restore <scopeId> --file <backup>` — the write half of `pull`
 * (preview-and-snapshots.md §8): load a backup into an EXISTING hosted scope,
 * REPLACING its data wholesale. The backup can be a `.sqlite` file (a `scope pull`
 * output, or a local `@substrat-run/adapter-sqlite` scope file — same shape) or a
 * `.dump.json`. The server side is the gate: staff-gated and audited; the restore
 * lands in the deployment the router actually serves the scope from.
 */
export async function restoreScope(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  file: string;
  /** A person's word to load a dump the platform refuses for its schema; the admin log records the reason. */
  acceptSchemaLoss?: { reason: string };
  /** Platform staff's word to load the cells the dump has no value for as NULL; the admin log records the reason. */
  acceptEmptyCells?: { reason: string };
}): Promise<void> {
  const { tables, origin, capturedAt, stores, masked } = await readDump(opts.file);
  const source = origin ?? { tenantId: opts.tenantId, scopeId: opts.scopeId };
  const rows = tables.reduce((n, t) => n + t.rows.length, 0);
  await viaPlane(
    () =>
      planeFor(opts.controlPlaneUrl, opts.header).restoreScope(opts.tenantId, opts.scopeId, {
        // tenantId/scopeId in the body are PROVENANCE (where the backup came from);
        // the URL says where it lands — same rule as the host primitive.
        tenantId: source.tenantId,
        scopeId: source.scopeId,
        capturedAt: capturedAt ?? new Date().toISOString(),
        tables,
        ...(stores === undefined ? {} : { stores }),
        ...(masked === undefined ? {} : { masked }),
        ...(opts.acceptSchemaLoss ? { acceptSchemaLoss: opts.acceptSchemaLoss } : {}),
        ...(opts.acceptEmptyCells ? { acceptEmptyCells: opts.acceptEmptyCells } : {}),
      }),
    (e) => {
      // The control plane's 422 for a dump it could not load is `{ detail: <the loader's complaint>,
      // error: <the headline> }`: the headline lives only in `error`, so both are read, and printed
      // when they differ. A plane that answers only `error`, or only `detail`, reads as that one.
      const body = refusalBody(e) as { error?: string; detail?: string } | null;
      const head = body?.error ?? body?.detail ?? `restore refused: ${e.status} ${e.statusText}`;
      return new Error(body?.detail && body.detail !== head ? `${head} — ${body.detail}` : head);
    },
  );
  console.log(`✓ restored ${tables.length} tables (${rows} rows) into scope ${opts.scopeId}`);
  if (!origin) {
    console.log('  ⚠ backup origin is unknown; using the target tenant and scope as provenance.');
  }
  console.log('  the scope now serves the backup — its previous data was replaced.');
}

/**
 * `substrat scope adopt-serving <scopeId>` — the builder-triggerable backfill (#286/#321):
 * move a LEGACY scope's data off its per-version dispatch script onto its vertical's stable
 * serving script, so a promote stops re-stranding it. Idempotent: an already-adopted scope
 * reports so and does nothing. Server-side is the gate (staff/owner, audited).
 */
export async function adoptScopeServing(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  /** #1756: adopt even though what the vertical serves drops an export another app here imports. */
  ackExportBreak?: boolean;
}): Promise<void> {
  const body = await viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).adoptServing(opts.tenantId, opts.scopeId, ackBody(opts.ackExportBreak)),
    (e) => new Error(refusalText(refusalBody(e), `adopt-serving refused: ${e.status} ${e.statusText}`)),
  );
  if (body.alreadyAdopted) {
    console.log(`✓ scope ${opts.scopeId} already serves from ${body.servingRef} — nothing to do.`);
  } else {
    console.log(`✓ adopted scope ${opts.scopeId} onto ${body.servingRef} (${body.tables ?? 0} tables moved).`);
  }
}

/**
 * `substrat scope provision <scopeId>` — recover a scope stuck at "roles projected, zero tuples"
 * (#332): the enforcement flip switched on against an empty tuple table, so every login denies and
 * the owner is locked out with no lever. This re-runs the vertical's idempotent provision through
 * the control plane, which re-sources the owner from the vertical's own owner-of-record and restores
 * the grant. Authenticated with the builder's existing CP token — the platform secret never leaves
 * the control plane. Idempotent: safe to re-run on an already-healthy scope.
 */
export async function provisionScope(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
}): Promise<void> {
  const body = await viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).provisionScope(opts.tenantId, opts.scopeId),
    (e) => new Error(problemDetail(refusalBody(e)) ?? `provision refused: ${e.status} ${e.statusText}`),
  );
  if (body.owner === null) {
    // #2263: the vertical keeps no owner of record, so the platform ran the ownerless reconcile.
    // What the version declares is seated, but nobody was re-granted: this is NOT the #332 repair,
    // and an operator here for a locked-out owner must not read it as one.
    console.log(`✓ reconciled scope ${opts.scopeId} — what its version declares (schedule, peer and connection grants) is seated.`);
    console.log(
      '\n⚠ the owner was NOT re-sourced: this app keeps no owner of record, so no owner was\n' +
        '  re-granted and a locked-out owner is NOT repaired by this command. Role definitions,\n' +
        '  entitlements and identity links were left as they were.',
    );
  } else {
    console.log(`✓ reconciled scope ${opts.scopeId} — owner ${body.owner ?? '(unknown)'} re-granted; logins restored.`);
  }
  // #828: the reconcile is done, but a declared store did not mint. Printed rather than
  // thrown — the half that ran is real and worth keeping — and named in full, because the
  // platform's own message is what says whether this is a credential, a client that was
  // never configured, or the store API refusing.
  if (body.storeError) {
    console.log(
      `\n⚠ declared store(s) could NOT be minted for this tenant:\n  ${body.storeError}\n` +
        '  The app will still throw at first use. `substrat scope status` keeps reporting\n' +
        '  the gap; re-run this command once the cause above is fixed.',
    );
  }
}

/** How many unapplied migrations `scope status` names before it counts the rest. */
const MISSING_MIGRATIONS_SHOWN = 10;

/**
 * The `schema` lines of `scope status`. What the app was just asked wins. Without an answer, a
 * count the directory holds is shown (only a host that runs the app's modules records one), and
 * '0' there means no record, never that nothing ran.
 */
export function formatScopeMigrations(status: ScopeMigrationStatus | null, recorded: string): string[] {
  if (status?.known) {
    const version = status.version ? `version ${status.version}` : `version ${status.versionId}`;
    const lines = [`schema    ${status.applied} of ${status.total} migration(s) applied (${version})`];
    if (status.missing.length === 0) return lines;
    for (const m of status.missing.slice(0, MISSING_MIGRATIONS_SHOWN)) lines.push(`          missing ${m.moduleId} ${m.version}`);
    const rest = status.missing.length - MISSING_MIGRATIONS_SHOWN;
    if (rest > 0) lines.push(`          and ${rest} more`);
    lines.push('          a scope migrates on its next use, so a missing one is not by itself a failure');
    return lines;
  }
  if (recorded !== '0') return [`schema    ${recorded} migration(s) applied`];
  const why = status ? SCOPE_MIGRATION_UNKNOWN_REASONS[status.reason] : 'the control plane did not answer';
  return [`schema    unknown (${why})`];
}

/**
 * `substrat scope status <scopeId>` — the DIRECTORY's truth about one scope (#424): its
 * status, the version it is bound to, the script serving it, and the role-projection
 * health check. This is the 10-second read that diagnosing a stuck install previously
 * required hand-rolled curl against the CP with the CLI's stored bearer.
 */
export async function scopeStatus(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
}): Promise<void> {
  const client = planeFor(opts.controlPlaneUrl, opts.header);
  const record = await viaPlane(
    () => client.getScope(opts.tenantId, opts.scopeId),
    (e) => new Error(problemDetail(refusalBody(e)) ?? `scope status refused: ${e.status} ${e.statusText}`),
  );
  // Health is best-effort: it reaches into the vertical's own deployment, which can be
  // unreachable while the scope record itself still answers — show what we have.
  const health = await client.getScopeHealth(opts.tenantId, opts.scopeId).catch(() => null);
  console.log(`scope     ${opts.scopeId}`);
  console.log(`name      ${record.name} (${record.slug})`);
  console.log(`app       ${record.vertical ?? '—'}`);
  console.log(`status    ${record.status}`);
  console.log(`version   ${record.verticalVersionId ?? '— (static binding)'}`);
  console.log(`serving   ${record.servingRef ?? '— (per-version dispatch)'}`);
  // Best-effort like health below: it asks the app, and an older control plane has no such route.
  const migrations = await client.getScopeMigrationStatus(opts.tenantId, opts.scopeId).catch(() => null);
  for (const line of formatScopeMigrations(migrations, record.schemaVersion)) console.log(line);
  console.log(`created   ${record.createdAt}`);
  if (health) {
    console.log(`roles     ${health.roleCount ?? 'off-DO'}${health.roleProjectionEmpty ? '  ⚠ EMPTY on an active scope — run `substrat scope provision`' : ''}`);
  }
  // #3721: a grant reaches the scope only at its next projection, so the workspace's keys and the
  // ones the scope's gate reads can differ. The workspace's list is best-effort, like health.
  if (health?.entitlements) {
    const live = (grants: EntitlementGrant[]) =>
      grants.filter((g) => !g.expiresAt || Date.parse(g.expiresAt) > Date.now()).map((g) => g.entitlementKey).sort();
    const held = await client.listEntitlements(opts.tenantId).then(live, () => undefined);
    for (const line of formatScopeEntitlements(health.entitlements, held)) console.log(line);
  }
  // #825: a store this vertical DECLARES that the tenant was never minted. Silent until
  // the code touches it — the tenant passed the minting gate before the need was declared
  // — so it is named here, with the lever that fixes it.
  const missing = health?.missingStores ?? [];
  if (missing.length) {
    console.log(
      `\n⚠ ${missing.length} declared store(s) were never minted for this tenant: ` +
        `${missing.map((m) => `${m.binding} (${m.kind})`).join(', ')}\n` +
        '  The app will throw at first use. Run `substrat scope provision` to mint and bind them.',
    );
  }
  if (record.status === 'provisioning') {
    console.log(
      `\n⚠ 'provisioning' means the install never activated. If the app is actually serving,\n` +
        `  resume the install from the dashboard's Apps view (it converges in place, #424).`,
    );
  }
}

/** #1756: the ack a move sends when asked, and a refusal's own words plus the apps it breaks. */
const ackBody = (ackExportBreak?: boolean): ExportBreakAck =>
  ackExportBreak ? { acknowledge: { exportBreak: true } } : {};
export function refusalText(body: unknown, fallback: string): string {
  const breaks = (body as { exportBreaks?: ExportBreaks } | null)?.exportBreaks;
  return (problemDetail(body) ?? fallback) + (breaks ? exportBreakListing(breaks) : '');
}

/**
 * `substrat scope bind <scopeId> --version <id>` — pin ONE scope to a specific version of the
 * SAME vertical (issue #509 ask (c)). This is the platform's most general rollout primitive
 * reached directly: a canary ("tenant A gets 0.3.0 first") or a pinned tenant is just this call
 * per scope, where a channel promote is a fleet-wide rebind. The route it hits already carries
 * the fork-before-promote gate — `--snapshot` archives the pre-migration data first when the
 * bind crosses a migration-digest boundary (a code-only rebind snapshots nothing), so a bad
 * version leaves a rollback point. A pending version is refused unless the scope is a preview.
 */
export async function bindScopeVersion(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  versionId: string;
  snapshot?: boolean;
  /** #1756: bind a version that drops or re-versions an export another app in the tenant imports. */
  ackExportBreak?: boolean;
}): Promise<void> {
  const record = await viaPlane(
    () =>
      planeFor(opts.controlPlaneUrl, opts.header).bindScopeVersion(opts.tenantId, opts.scopeId, {
        versionId: opts.versionId,
        snapshot: opts.snapshot ? true : undefined,
        ...ackBody(opts.ackExportBreak),
      }),
    // An export-break refusal (#1756) carries the apps it would break: named here, so the
    // acknowledgement is an informed answer rather than a flag tried to see what happens.
    (e) => new Error(refusalText(refusalBody(e), `bind refused: ${e.status} ${e.statusText}`)),
  );
  console.log(`✓ scope ${opts.scopeId} now runs version ${record.verticalVersionId} (${record.vertical ?? '—'}).`);
  if (opts.snapshot) {
    console.log('  a pre-migration snapshot was taken if this bind crossed a migration boundary — the rollback point.');
  }
}

/**
 * `substrat scope rebind <scopeId> --to <slug>` — move ONE scope onto a DIFFERENT vertical
 * lineage's serving script (#389): the update-rebind behind retiring a platform-owned lineage
 * in favour of a tenant-owned one. Server-side: staff, or a workspace for its own scope between
 * verticals it can see (its own, or listed). Refused when the two lineages'
 * migration digests differ, unless `--ack-migrations` says the diff was read.
 *
 * #2347: that acknowledgement answers ONE review — the target's serving version over the version
 * the scope is bound to, when it was read. The refusal prints the migrations and the `--review`
 * token they were read with; the control plane refuses a token that a promote on either lineage
 * has made stale since, and a `--ack-migrations` sent with none.
 */
export async function rebindScopeVertical(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  vertical: string;
  ackMigrations: boolean;
  abandonData?: boolean;
  /** #1756: within one lineage the rebind is an adopt, refused when it breaks an app here. */
  ackExportBreak?: boolean;
  /** #2347: the review `ackMigrations` answers, as a refusal printed it. */
  review?: PromoteReviewBinding;
}): Promise<void> {
  const plane = planeFor(opts.controlPlaneUrl, opts.header);
  const acknowledge = {
    ...(opts.ackExportBreak ? { exportBreak: true as const } : {}),
    ...(opts.review ? { review: opts.review } : {}),
  };
  const send = () =>
    // The refusal is passed through as it is: explaining it needs a second round-trip.
    viaPlane(
      () =>
        plane.rebindScopeVertical(opts.tenantId, opts.scopeId, {
          vertical: opts.vertical,
          ackMigrations: opts.ackMigrations ? true : undefined,
          abandonData: opts.abandonData ? true : undefined,
          ...(Object.keys(acknowledge).length > 0 ? { acknowledge } : {}),
        }),
      (e) => e,
    );
  let body: Awaited<ReturnType<typeof send>>;
  try {
    body = await send();
  } catch (e) {
    if (!(e instanceof ControlPlaneError)) throw e;
    const parsed = refusalBody(e);
    const message = refusalText(parsed, `rebind refused: ${e.status} ${e.statusText}`);
    // A digest refusal, a review that moved under the acknowledgement, or a migration
    // acknowledgement sent with none, is answered the same way: the migrations as they stand
    // now, and the token to acknowledge exactly those with.
    if (!message.includes(DIGESTS_DIFFER) && rebindReviewReasonIn(parsed) === undefined) throw new Error(message);
    throw new Error(`${message}\n\n${(await explainRebind(opts)).join('\n')}`);
  }
  if (body.alreadyBound) {
    console.log(`✓ scope ${opts.scopeId} already bound to ${opts.vertical} (${body.servingRef}) — nothing to do.`);
  } else if (body.dataAbandoned) {
    console.log(`✓ rebound scope ${opts.scopeId} onto ${opts.vertical} (${body.servingRef}) — directory only, no data carried.`);
    console.log('  the source script’s copy is left intact — it is the backout.');
    console.log('  the scope serves nothing until re-provisioned: POST /verticals/<slug>/instances (idempotent).');
  } else {
    console.log(`✓ rebound scope ${opts.scopeId} onto ${opts.vertical} (${body.servingRef}, ${body.tables ?? 0} tables moved).`);
    console.log('  the source script’s copy is left intact — it is the backout.');
  }
}

/** What the rebind's digest refusal says (`migration surfaces differ across lineages …`). */
const DIGESTS_DIFFER = 'migration surfaces differ across lineages';

/**
 * The migrations a refused rebind would apply (#2347), as printable lines, and the `--review`
 * token the same read returned beside them. Never throws: the refusal is the answer, and a review
 * that could not be read is said so in a line.
 */
export async function explainRebind(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  tenantId: string;
  scopeId: string;
  vertical: string;
}): Promise<string[]> {
  try {
    const read = await viaPlane(
      () => planeFor(opts.controlPlaneUrl, opts.header).getRebindReview<MigrationDiff>(opts.tenantId, opts.scopeId, opts.vertical),
      (e) => new Error(refusalText(refusalBody(e), `${e.status} ${e.statusText}`)),
    );
    return [
      `${read.base ? `scope runs ${idOf(read.base.vertical)} ${idOf(read.base.versionId)}` : 'scope is bound to no version'}; ` +
        `${idOf(read.target.vertical)} serves ${idOf(read.target.versionId)}.`,
      '',
      'migration changes:',
      ...(read.migrationsWithheld
        ? ['the migration digests differ; the SQL is shown only to the owner of both apps']
        : [
            ...formatMigrationDiff(read.migrations, !read.digestsMatch),
            ...formatStoreClasses(read.classes, read.migrations, !read.digestsMatch),
          ]
      ).map((l) => `  ${l}`),
      '',
      `to acknowledge exactly what is shown above, re-run with --ack-migrations and --review ${idOf(reviewToken(read.review))}`,
    ];
  } catch (e) {
    return [`(the rebind review could not be read: ${e instanceof Error ? e.message : String(e)})`];
  }
}

/**
 * `substrat scope adopt-serving --vertical <slug>` — backfill EVERY still-legacy scope of a
 * vertical in one call. The whole-install migration a promote-per-scope would be tedious for.
 */
export async function adoptVerticalServing(opts: {
  controlPlaneUrl: string;
  header: Record<string, string>;
  slug: string;
  ackExportBreak?: boolean;
}): Promise<void> {
  const body = await viaPlane(
    () => planeFor(opts.controlPlaneUrl, opts.header).adoptVerticalServing(opts.slug, ackBody(opts.ackExportBreak)),
    (e) => {
      // A per-scope failure reports what it managed before stopping — a re-run resumes.
      const partial = refusalBody(e) as { adopted?: string[]; alreadyAdopted?: string[] } | null;
      const done = (partial?.adopted?.length ?? 0) + (partial?.alreadyAdopted?.length ?? 0);
      return new Error(`${refusalText(partial, `adopt-serving refused: ${e.status}`)}${done ? ` (adopted ${done} before stopping)` : ''}`);
    },
  );
  const adopted = body?.adopted ?? [];
  const already = body?.alreadyAdopted ?? [];
  console.log(`✓ ${opts.slug}: adopted ${adopted.length} scope(s), ${already.length} already on the serving script.`);
  for (const s of adopted) console.log(`  + ${s}`);
}
