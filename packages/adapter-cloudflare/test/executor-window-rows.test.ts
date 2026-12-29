/**
 * What an executor drain reads (K-69), per table: the last day's events for first attempts, the
 * journal's due rows for retries, and every kept event once a day (`readDueExecutorRows` in the kernel).
 * It used to walk every kept event of the executor's type on every visit, about two rows read per event.
 *
 * The budget: with 1 000 and with 75 000 delivered events outside the window, a drain reads the same rows
 * from each table, within a few, and writes none; the day's full walk writes its stamp and nothing else.
 * Then one case per way a first attempt or a retry could be left behind, each delivered.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { executorWalks, ulid, ulidFloor } from '@substrat-run/kernel';
import { CADENCE_EXECUTOR_TEST, cadenceDueHost, type CadenceExecutorTestState } from './worker.js';
import { countRowsWritten, useStorage, type RowsWritten } from './rows-written.js';

const host = cadenceDueHost(env.CADENCE_DUE_SCOPE);
const scopeDo = (s: ScopeId) => env.CADENCE_DUE_SCOPE.get(env.CADENCE_DUE_SCOPE.idFromName(s));
const tenant = tenantId.parse(ulid());
const DELIVERY = 'executor:ticked-out';
const TYPE = 'sched.ticked';
const KEY = executorWalks.key(DELIVERY, TYPE);
/** A principal as the outbox stores an actor: JSON. */
const ACTOR = JSON.stringify(principalId.parse(ulid()));
const executor = () => (globalThis as unknown as Record<symbol, CadenceExecutorTestState>)[CADENCE_EXECUTOR_TEST]!;

/** The scope object's RPC this suite calls beside the host. */
interface ScopeRpc {
  pendingExecutorDeliveries(deliveryId: string, eventType: string): Promise<{ events: { id: string }[] }>;
  retryExecutorDelivery(eventId: string, deliveryId: string): Promise<boolean>;
  exportDump(): Promise<{ name: string; rows: unknown[][]; columns: string[] }[]>;
  importDump(tables: unknown[], destScopeId?: string, opts?: { sourceScopeId?: string }): Promise<unknown>;
}
const rpc = (s: ScopeId) => scopeDo(s) as unknown as ScopeRpc;

beforeEach(() => {
  (globalThis as unknown as Record<symbol, CadenceExecutorTestState>)[CADENCE_EXECUTOR_TEST] = { failures: 0, delivered: [] };
});

async function provisioned(): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenant,
    scopeId: s,
    owner: principalId.parse(ulid()),
    roles: [{ key: 'boss', permissions: ['due:write', 'due:read'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
    ownerRoleKey: 'boss',
  });
  return s;
}

/** Run `fn` on the scope's own storage. */
const inScope = <T>(s: ScopeId, fn: (sql: SqlStorage, storage: DurableObjectStorage) => T): Promise<T> =>
  runInDurableObject(scopeDo(s), (_i, state) => fn(state.storage.sql, state.storage));

/**
 * `n` events of the executor's type from 2023 (ids and times far outside the window), in one statement,
 * each with its delivered journal row unless `journal` is false.
 */
function plantOld(sql: SqlStorage, s: ScopeId, n: number, journal = true): string[] {
  const k = `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})`;
  const id = `'01H' || printf('%023d', i)`;
  sql.exec(`${k} INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload, operation, entity_seq, drained_at)
    SELECT ${id}, '${TYPE}', 1, '2023-06-01T00:00:00.000Z', '${tenant}', '${s}', '${ACTOR}', 'tick', 'e' || i, 'none', '{}', 'sched/tick', i, '2023-06-01T00:00:00.000Z' FROM k`);
  if (journal) sql.exec(`${k} INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, attempts) SELECT ${id}, '${DELIVERY}', '2023-06-01T00:00:00.000Z', 1 FROM k`);
  return Array.from({ length: Math.min(n, 3) }, (_, i) => `01H${String(i + 1).padStart(23, '0')}`);
}

/** One event of the executor's type at `atMs`, with no journal row: its operation's tail never ran. */
function plantUnattempted(sql: SqlStorage, s: ScopeId, atMs: number): string {
  // Minted at `atMs` itself: `ulid` is monotonic, so asked for an earlier time it answers a later one.
  const id = ulidFloor(atMs).slice(0, 10) + ulid().slice(10);
  const at = new Date(atMs).toISOString();
  sql.exec(
    `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload, operation, entity_seq)
     VALUES (?, ?, 1, ?, ?, ?, ?, 'tick', ?, 'none', '{}', 'sched/tick', 1)`,
    id, TYPE, at, tenant, s, ACTOR, id,
  );
  return id;
}

const setStamp = (s: ScopeId, atMs: number) =>
  inScope(s, (sql) => void sql.exec(`INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)`, KEY, new Date(atMs).toISOString()));
const stampOf = (s: ScopeId) =>
  inScope(s, (sql) => (sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, KEY).toArray()[0] as { value: string } | undefined)?.value ?? null);
const drain = (s: ScopeId) => host.drainDue(tenant, s);

type RowsByTable = Record<string, { read: number; written: number }>;
/** The table a statement reads: the first after FROM or JOIN (a table-valued PRAGMA is `pragma`). */
const tableOf = (statement: string): string =>
  /\bFROM\s+pragma_/i.test(statement)
    ? 'pragma'
    : /\b(?:FROM|JOIN)\s+(?:main\.)?["`]?([A-Za-z_][A-Za-z0-9_]*)/i.exec(statement)?.[1] ??
      /\b(?:INTO|UPDATE)\s+["`]?([A-Za-z_][A-Za-z0-9_]*)/i.exec(statement)?.[1] ??
      '(none)';
/** The scope's rows read and written per table since the last take, and the statements that read most. */
function take(rows: RowsWritten): { tables: RowsByTable; worst: string } {
  const reads = rows.takeReads();
  const tables: RowsByTable = {};
  const at = (t: string) => (tables[t] ??= { read: 0, written: 0 });
  for (const [key, r] of Object.entries(reads)) if (key.startsWith('scope ') && r.rows > 0) at(tableOf(key.slice(6))).read += r.rows;
  for (const [key, n] of Object.entries(rows.take())) if (key.startsWith('scope ')) at(key.slice(6)).written += n;
  const worst = Object.entries(reads)
    .filter(([, r]) => r.rows > 0)
    .slice(0, 8)
    .map(([key, r]) => `${r.rows}r x${r.statements}  ${key.slice(0, 150)}`)
    .join('\n');
  return { tables, worst };
}
/** Every table over its budget, one line each naming the table; a table missing from `budget` may do nothing. */
function overBudget(actual: RowsByTable, budget: RowsByTable): string[] {
  const out: string[] = [];
  for (const [table, rows] of Object.entries(actual)) {
    const b = budget[table] ?? { read: 0, written: 0 };
    if (rows.read > b.read) out.push(`${table}: ${rows.read} rows read, budget ${b.read}`);
    if (rows.written > b.written) out.push(`${table}: ${rows.written} rows written, budget ${b.written}`);
  }
  return out;
}

/** A drain with the window standing, whatever the history behind it. */
const DRAIN_BUDGET: RowsByTable = {
  // The scope's by-name table lookups, which scan the schema (not the history) until #5387 lands.
  sqlite_master: { read: 140, written: 0 },
  // The walk stamp, and the scope's own reads around a drain.
  _substrat_meta: { read: 4, written: 0 },
  // The window's seek on `_substrat_outbox_type_id`, with the copy floor beside it.
  _substrat_outbox: { read: 2, written: 0 },
  // The due retries, on `_substrat_deliveries_retry_due`: none due, so the seek ends at once.
  _substrat_deliveries: { read: 1, written: 0 },
};

// Planting and the first full walk over 75 000 events are most of this test's time (~1.5 s of it in
// a local run); the timeout is three times a CI run of it, at least.
it('a drain reads the same few rows per table at 1 000 and at 75 000 events outside the window, and writes none', async () => {
  const seen: Record<number, RowsByTable> = {};
  for (const n of [1_000, 75_000]) {
    const s = await provisioned();
    await inScope(s, (sql, storage) => {
      useStorage(storage);
      plantOld(sql, s, n);
    });
    const rows = countRowsWritten();
    rows.take();
    rows.takeReads();
    // No stamp yet: this drain walks everything, finds nothing owed, and stamps the walk: the one write at rest.
    await drain(s);
    const walk = take(rows);
    expect(walk.tables._substrat_outbox?.read ?? 0, walk.worst).toBeGreaterThanOrEqual(n);
    expect(Object.entries(walk.tables).filter(([, r]) => r.written > 0).map(([t]) => t)).toEqual(['_substrat_meta']);
    expect(await stampOf(s)).not.toBeNull();
    // The window stands: the next drain reads only the last day's events and the journal's due retries.
    await drain(s);
    const windowed = take(rows);
    expect(overBudget(windowed.tables, DRAIN_BUDGET), windowed.worst).toEqual([]);
    seen[n] = windowed.tables;
  }
  expect(seen[75_000]).toEqual(seen[1_000]);
}, 30_000);

it('a first attempt its operation tail lost is delivered by the next drain, inside the window', async () => {
  const s = await provisioned();
  await inScope(s, (sql) => plantOld(sql, s, 20));
  await drain(s);
  expect(await stampOf(s)).not.toBeNull();
  const id = await inScope(s, (sql) => plantUnattempted(sql, s, Date.now() - 60_000));
  await drain(s);
  expect(executor().delivered).toEqual([id]);
});

it('a scope not visited for longer than the window walks everything on its next drain, and logs nothing', async () => {
  const warn = vi.spyOn(console, 'warn');
  try {
    const s = await provisioned();
    await inScope(s, (sql) => plantOld(sql, s, 20));
    // Its last walk three days ago, and an event two days ago that no tail and no drain made.
    await setStamp(s, Date.now() - 3 * 24 * 3_600_000);
    const id = await inScope(s, (sql) => plantUnattempted(sql, s, Date.now() - 2 * 24 * 3_600_000));
    await drain(s);
    expect(executor().delivered).toEqual([id]);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('executor walk'))).toEqual([]);
  } finally {
    warn.mockRestore();
  }
});

it('a load whose events arrive without their journal rows is walked by the next drain', async () => {
  const s = await provisioned();
  const old = await inScope(s, (sql) => plantOld(sql, s, 3));
  await drain(s);
  expect(await stampOf(s)).not.toBeNull();
  // The scope's own dump, carrying the events and not the journal, restored onto it: a return, so its
  // events stay the scope's own to deliver. (A load from another scope marks every event it brought as
  // emitted elsewhere, `events_through`, so no executor here ever owes them.) Import, restore, copy and
  // move all load through the same close, which drops the stamps.
  const tables = (await rpc(s).exportDump()).map((t) => (t.name === '_substrat_deliveries' ? { ...t, rows: [] } : t));
  await rpc(s).importDump(tables, s, { sourceScopeId: s });
  expect(await stampOf(s)).toBeNull();
  await drain(s);
  expect(executor().delivered).toEqual(old);
});

/**
 * The scope's own dump with no journal and a fresh walk stamp in its `_substrat_meta`, as an older adapter
 * exports one (it knows no `notInDump`). The load's clear is then the only thing between the stamp and the
 * old events: the import keeps the dump's meta rows, so a stamp it brought would hold the walk off a day.
 */
async function staleStampDump(s: ScopeId) {
  return (await rpc(s).exportDump()).map((t) => {
    if (t.name === '_substrat_deliveries') return { ...t, rows: [] };
    if (t.name !== '_substrat_meta') return t;
    const row = t.columns.map((c) => (c === 'key' ? KEY : c === 'value' ? new Date().toISOString() : null));
    return { ...t, rows: [...t.rows, row] };
  });
}

it('a load that brings a stamp with its events, as an older adapter exports one, drops it, and the next drain walks', async () => {
  const s = await provisioned();
  const old = await inScope(s, (sql) => plantOld(sql, s, 3));
  await drain(s);
  await rpc(s).importDump(await staleStampDump(s), s, { sourceScopeId: s });
  expect(await stampOf(s)).toBeNull();
  await drain(s);
  expect(executor().delivered).toEqual(old);
});

it('a load in pieces that brings a stamp drops it and the mark at its last step, and the next drain walks', async () => {
  const s = await provisioned();
  const old = await inScope(s, (sql) => plantOld(sql, s, 3));
  await drain(s);
  expect(await markOf(s)).not.toBeNull();
  const tables = await staleStampDump(s);
  const stub = scopeDo(s) as unknown as {
    stageDumpPage(stageId: string, seq: number, tables: unknown[]): Promise<{ failure?: unknown }>;
    loadStagedStep(stageId: string, dest: string, opts: { sourceScopeId: string }): Promise<{ refused?: unknown; done?: true }>;
  };
  const stageId = ulid();
  expect((await stub.stageDumpPage(stageId, 0, tables)).failure).toBeUndefined();
  let step: { refused?: unknown; done?: true } = {};
  for (let i = 0; i < 50 && !step.done; i++) {
    step = await stub.loadStagedStep(stageId, s, { sourceScopeId: s });
    expect(step.refused).toBe(false);
  }
  expect(step.done).toBe(true);
  expect(await stampOf(s)).toBeNull();
  expect(await markOf(s)).toBeNull();
  await drain(s);
  expect(executor().delivered).toEqual(old);
});

it('the window reaches an hour before the stamp it stands on: an event minted on a clock ahead is read', async () => {
  const s = await provisioned();
  await inScope(s, (sql) => plantOld(sql, s, 20));
  // A stamp just inside the period, and a first attempt whose id was minted half an hour before it (a
  // clock ahead of the stamp's). A window of exactly the period would start after that id and miss it.
  const stampAt = Date.now() - executorWalks.periodMs + 60_000;
  await setStamp(s, stampAt);
  const id = await inScope(s, (sql) => plantUnattempted(sql, s, stampAt - 30 * 60_000));
  expect((await rpc(s).pendingExecutorDeliveries(DELIVERY, TYPE)).events.map((e) => e.id)).toEqual([id]);
  expect(await stampOf(s)).toBe(new Date(stampAt).toISOString());
});

it('a stamp in the future counts as none: the drain walks everything', async () => {
  const s = await provisioned();
  await inScope(s, (sql) => plantOld(sql, s, 20));
  await setStamp(s, Date.now() + 60 * 60_000);
  const id = await inScope(s, (sql) => plantUnattempted(sql, s, Date.now() - 2 * 24 * 3_600_000));
  await drain(s);
  expect(executor().delivered).toEqual([id]);
});

it('the bookkeeping path takes a stamp statement only with a stamp key: any other meta row is refused', async () => {
  const s = await provisioned();
  // Through the object's own bookkeeping path, as its drains write the stamp.
  const bookkeeping = (query: string, ...bindings: unknown[]) =>
    runInDurableObject(scopeDo(s), (instance) => {
      const self = instance as unknown as { revision: { bookkeeping<T>(run: () => T): T }; sql: SqlStorage };
      self.revision.bookkeeping(() => self.sql.exec(query, ...(bindings as SqlStorageValue[])));
    });
  const stamp = `INSERT INTO _substrat_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
  await bookkeeping(stamp, KEY, new Date().toISOString());
  await expect(() => bookkeeping(stamp, 'write_revision', '0')).rejects.toThrow(/bookkeeping path takes only/);
  await expect(() => bookkeeping(`DELETE FROM _substrat_meta WHERE key = ?`, 'load_stamp')).rejects.toThrow(/bookkeeping path takes only/);
});

it('a retry come due is read from the journal, never by walking the outbox, and delivered', async () => {
  const s = await provisioned();
  const [id] = await inScope(s, (sql) => {
    const ids = plantOld(sql, s, 1_000);
    sql.exec(`UPDATE _substrat_deliveries SET error = 'the provider is down', next_attempt_at = ? WHERE event_id = ?`, new Date(Date.now() - 1_000).toISOString(), ids[0]);
    return ids;
  });
  await drain(s);
  expect(executor().delivered).toEqual([id]);
  // With the window standing, the retry read alone: one due journal row, its event, no walk.
  await inScope(s, (sql, storage) => {
    useStorage(storage);
    sql.exec(`UPDATE _substrat_deliveries SET error = 'the provider is down', next_attempt_at = ?, delivered_at = '2023-06-01T00:00:00.000Z' WHERE event_id = ?`, new Date(Date.now() - 1_000).toISOString(), id);
  });
  expect(await stampOf(s)).not.toBeNull();
  const rows = countRowsWritten();
  rows.take();
  rows.takeReads();
  executor().delivered = [];
  const pending = await rpc(s).pendingExecutorDeliveries(DELIVERY, TYPE);
  const read = take(rows);
  expect(pending.events.map((e) => e.id)).toEqual([id]);
  // One due retry costs its index entry, its journal row and its event, whatever the history.
  expect(overBudget(read.tables, { ...DRAIN_BUDGET, _substrat_deliveries: { read: 2 + 4, written: 0 } }), read.worst).toEqual([]);
});

it('a re-driven dead letter is delivered by the next drain', async () => {
  const s = await provisioned();
  const [id] = await inScope(s, (sql) => {
    const ids = plantOld(sql, s, 20);
    sql.exec(`UPDATE _substrat_deliveries SET error = 'gave up', attempts = 5 WHERE event_id = ?`, ids[0]);
    return ids;
  });
  await drain(s);
  expect(executor().delivered).toEqual([]);
  expect(await rpc(s).retryExecutorDelivery(id!, DELIVERY)).toBe(true);
  await drain(s);
  expect(executor().delivered).toEqual([id]);
});

it('a walk that finds a first attempt it does not make writes no stamp, so the next read walks again', async () => {
  const s = await provisioned();
  const id = await inScope(s, (sql) => {
    plantOld(sql, s, 20);
    return plantUnattempted(sql, s, Date.now() - 2 * 24 * 3_600_000);
  });
  // Read twice and attempted by neither (no room, a hold mid-pass, a lost isolate): both walks find it.
  for (let i = 0; i < 2; i++) expect((await rpc(s).pendingExecutorDeliveries(DELIVERY, TYPE)).events.map((e) => e.id)).toEqual([id]);
  expect(await stampOf(s)).toBeNull();
});

it('the alarm’s due-time read stamps a full walk only where it found nothing owed', async () => {
  const s = await provisioned();
  const atMs = Date.now() - 2 * 24 * 3_600_000;
  const id = await inScope(s, (sql) => {
    plantOld(sql, s, 20);
    return plantUnattempted(sql, s, atMs);
  });
  /** The read the alarm arms itself by (`firstAttemptDueAt`, as `leavesFirstAttempts` calls it). */
  const dueAt = () =>
    runInDurableObject(scopeDo(s), (instance) =>
      (instance as unknown as { firstAttemptDueAt(pairs: Record<string, string>, since: string | null): number | null }).firstAttemptDueAt({ [DELIVERY]: TYPE }, null),
    );
  // Found, so due (the grace after the event): read twice, and neither stamps.
  for (let i = 0; i < 2; i++) expect(await dueAt()).toBeGreaterThanOrEqual(atMs);
  expect(await stampOf(s)).toBeNull();
  // Once it has its journal row nothing is owed, and the same read settles the walk.
  await inScope(s, (sql) => void sql.exec(`INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, attempts) VALUES (?, ?, ?, 1)`, id, DELIVERY, new Date().toISOString()));
  expect(await dueAt()).toBeNull();
  expect(await stampOf(s)).not.toBeNull();
});

it('a new executor, or one moved to another type, has no stamp of its own, so its first drain walks everything', async () => {
  const s = await provisioned();
  await inScope(s, (sql) => {
    sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, executorWalks.key(DELIVERY, 'sched.other'), new Date().toISOString());
    sql.exec(`INSERT INTO _substrat_meta (key, value) VALUES (?, ?)`, executorWalks.key('executor:retired', TYPE), new Date().toISOString());
  });
  const old = await inScope(s, (sql) => plantOld(sql, s, 3, false));
  await drain(s);
  expect(executor().delivered).toEqual(old);
});

it('a stamp that was untrue is caught by the day’s walk, which delivers the event, logs a line and drops the stamp', async () => {
  const warn = vi.spyOn(console, 'warn');
  try {
    const s = await provisioned();
    await inScope(s, (sql) => plantOld(sql, s, 20));
    await drain(s);
    // An event older than the stamp with no journal row: what a path that forgot to clear the stamp leaves.
    const id = await inScope(s, (sql) => plantUnattempted(sql, s, Date.now() - 2 * 24 * 3_600_000));
    await drain(s);
    expect(executor().delivered).toEqual([]);
    await setStamp(s, Date.now() - executorWalks.periodMs - 60_000);
    await drain(s);
    expect(executor().delivered).toEqual([id]);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('executor walk found a first attempt the window missed'))).toHaveLength(1);
    expect(await stampOf(s)).toBeNull();
  } finally {
    warn.mockRestore();
  }
});

/**
 * `n` delivered events of the executor's type spread between `fromMs` and `toMs` ago, inside the window,
 * each id minted at its own time, in one statement.
 */
function plantRecent(sql: SqlStorage, s: ScopeId, n: number, fromMs: number, toMs: number): void {
  const now = Date.now();
  const rows = Array.from({ length: n }, (_, i) => {
    const at = now - fromMs + Math.floor(((fromMs - toMs) * i) / n);
    return [ulidFloor(at).slice(0, 10) + ulid().slice(10), new Date(at).toISOString()] as const;
  });
  sql.exec(
    `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload, operation, entity_seq, drained_at)
     SELECT j.value ->> 0, '${TYPE}', 1, j.value ->> 1, '${tenant}', '${s}', '${ACTOR}', 'tick', j.value ->> 0, 'none', '{}', 'sched/tick', 1, j.value ->> 1 FROM json_each(?) j`,
    JSON.stringify(rows),
  );
  sql.exec(`INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, attempts) SELECT j.value ->> 0, '${DELIVERY}', j.value ->> 1, 1 FROM json_each(?) j`, JSON.stringify(rows));
}
const HOUR = 3_600_000;
const MARK = executorWalks.deliveredKey(DELIVERY, TYPE);
const markOf = (s: ScopeId) =>
  inScope(s, (sql) => (sql.exec(`SELECT value FROM _substrat_meta WHERE key = ?`, MARK).toArray()[0] as { value: string } | undefined)?.value ?? null);
/** The read the alarm arms itself by (`firstAttemptDueAt`, as `leavesFirstAttempts` calls it). */
const dueAtOf = (s: ScopeId) =>
  runInDurableObject(scopeDo(s), (instance) =>
    (instance as unknown as { firstAttemptDueAt(pairs: Record<string, string>, since: string | null): number | null }).firstAttemptDueAt({ [DELIVERY]: TYPE }, null),
  );

/** A drain, or the alarm's due-time read, with the window and the delivery's mark standing. */
const MARK_BUDGET: RowsByTable = {
  sqlite_master: { read: 140, written: 0 },
  // The walk stamp and the mark, and the scope's own reads around a drain.
  _substrat_meta: { read: 6, written: 0 },
  // The seek from the mark on `_substrat_outbox_type_id`, with the copy floor beside it.
  _substrat_outbox: { read: 2, written: 0 },
  _substrat_deliveries: { read: 1, written: 0 },
};

it('with the mark standing, a drain and the alarm’s due-time read each read the same few rows at 1 000 and 4 000 delivered events of the last day, and write none', async () => {
  const seen: Record<number, RowsByTable[]> = {};
  for (const n of [1_000, 4_000]) {
    const s = await provisioned();
    await inScope(s, (sql, storage) => {
      useStorage(storage);
      plantRecent(sql, s, n, 23 * HOUR, 2 * HOUR);
    });
    // The day's walk: nothing owed, so it stamps the walk and sets the mark, an hour or two back.
    await drain(s);
    expect(await markOf(s)).not.toBeNull();
    const rows = countRowsWritten();
    rows.take();
    rows.takeReads();
    await drain(s);
    const drained = take(rows);
    expect(executor().delivered).toEqual([]);
    await dueAtOf(s);
    const armed = take(rows);
    expect(overBudget(drained.tables, MARK_BUDGET), `drain at ${n}:\n${drained.worst}`).toEqual([]);
    expect(overBudget(armed.tables, MARK_BUDGET), `alarm's read at ${n}:\n${armed.worst}`).toEqual([]);
    seen[n] = [drained.tables, armed.tables];
  }
  expect(seen[4_000]).toEqual(seen[1_000]);
}, 30_000);

it('an event without its journal row holds the mark below it until it is delivered, so no read passes it', async () => {
  const s = await provisioned();
  const id = await inScope(s, (sql) => {
    plantRecent(sql, s, 50, 23 * HOUR, 2 * HOUR);
    return plantUnattempted(sql, s, Date.now() - 5 * HOUR);
  });
  // Read twice and attempted by neither: each finds it, and the mark never passes it.
  await setStamp(s, Date.now() - 60_000);
  for (let i = 0; i < 2; i++) {
    expect((await rpc(s).pendingExecutorDeliveries(DELIVERY, TYPE)).events.map((e) => e.id)).toEqual([id]);
    expect((await markOf(s))! <= id.slice(0, 10)).toBe(true);
  }
  expect(await dueAtOf(s)).not.toBeNull();
  await drain(s);
  expect(executor().delivered).toEqual([id]);
  // Delivered, the next read moves the mark past it.
  await drain(s);
  expect((await markOf(s))! > id.slice(0, 10)).toBe(true);
});

it('a re-drive and a load each drop the mark with the stamps', async () => {
  const s = await provisioned();
  const [id] = await inScope(s, (sql) => {
    const ids = plantOld(sql, s, 20);
    sql.exec(`UPDATE _substrat_deliveries SET error = 'gave up', attempts = 5 WHERE event_id = ?`, ids[0]);
    return ids;
  });
  await drain(s);
  expect(await markOf(s)).not.toBeNull();
  expect(await rpc(s).retryExecutorDelivery(id!, DELIVERY)).toBe(true);
  expect(await markOf(s)).toBeNull();
  await drain(s);
  expect(executor().delivered).toEqual([id]);
  expect(await markOf(s)).not.toBeNull();
  await rpc(s).importDump(await rpc(s).exportDump(), s, { sourceScopeId: s });
  expect(await markOf(s)).toBeNull();
});
