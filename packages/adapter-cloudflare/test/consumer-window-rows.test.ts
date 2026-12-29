/**
 * What a call's tail reads to hand events to a scope's module consumers (`consumerWalks` in the kernel):
 * the last hours' events, every kept event once a day, and nothing at all when nothing was written since
 * it last looked. It used to walk every kept event of each consumed type after every call, reads and
 * scheduled runs included.
 *
 * The budget: a read, a call that emits and a scheduled run each read the same rows with 500 and with
 * 20 000 delivered events behind them, by each statement's own cursor (the rows a Durable Object bills).
 * Then one case per way an event could be left behind, each delivered.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { moduleId, permissionKey, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { consumerWalks, executorWalks, ulid, ulidFloor, webCryptoSecretBox } from '@substrat-run/kernel';
import { contractTestModules, scheduleMod } from '@substrat-run/contract-tests';
import { CloudflareScopeHost } from '../src/host.js';
import { countRowsWritten, useStorage, type RowsWritten } from './rows-written.js';

const flowMod = contractTestModules.find((m) => m.manifest.id === '@test/flow')!;
const host = new CloudflareScopeHost({ scope: env.SCOPE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
host.registerModule(flowMod);
host.registerModule(scheduleMod);
const scopeDo = (s: ScopeId) => env.SCOPE.get(env.SCOPE.idFromName(s));
const tenant = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const FLOW = '@test/flow';
const HOUR = 3_600_000;
/** The stamp of the class's own consumers: every module it registers. */
const consumers = contractTestModules.flatMap((m) => Object.keys(m.consumers ?? {}).map((eventType) => ({ moduleId: m.manifest.id, eventType })));
const CONSUMERS = consumers.length;
const KEY = executorWalks.key(consumerWalks.id(consumers), '*');

/** The parts of the scope object these cases reach into. */
interface Inside {
  consumersSettledAt: number | null;
  modules: Map<string, { id: string; consumers: { eventType: string; handler: (ctx: unknown, event: { id: string }) => unknown }[] }>;
  revision: { transaction(fn: () => Promise<unknown>): Promise<unknown> };
}
const inside = <T>(s: ScopeId, fn: (sql: SqlStorage, scope: Inside, storage: DurableObjectStorage) => T): Promise<T> =>
  runInDurableObject(scopeDo(s), (i, state) => fn(state.storage.sql, i as unknown as Inside, state.storage));
/** As an object that has just woken: it has not looked yet. */
const woken = (s: ScopeId) => inside(s, (_sql, scope) => void (scope.consumersSettledAt = null));

async function provisioned(): Promise<ScopeId> {
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: tenant,
    scopeId: s,
    owner,
    roles: [{ key: 'boss', permissions: [permissionKey.parse('sched:admin')], source: 'vertical' }],
    ownerRoleKey: 'boss',
  });
  return s;
}
const call = async <T>(s: ScopeId, operation: string): Promise<T> => (await host.getScope(owner, tenant, s)).invoke<T>(operation);
const read = (s: ScopeId) => call(s, 'flow/log');

const ACTOR = JSON.stringify(owner);
/** `n` consumed events from 2023, each with its consumer's journal row unless `journal` is false. */
function plantOld(sql: SqlStorage, s: ScopeId, n: number, journal = true): void {
  const k = `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})`;
  const id = `'01H' || printf('%023d', i)`;
  sql.exec(`${k} INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload, entity_seq, drained_at)
    SELECT ${id}, 'flow.step2', 1, '2023-06-01T00:00:00.000Z', '${tenant}', '${s}', '${ACTOR}', 'flow-thing', 'e' || i, 'none', '{}', i, '2023-06-01T00:00:00.000Z' FROM k`);
  if (journal) sql.exec(`${k} INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at) SELECT ${id}, '${FLOW}', '2023-06-01T00:00:00.000Z' FROM k`);
}
/** One consumed event at `atMs` that no tail delivered. */
function plantOwed(sql: SqlStorage, s: ScopeId, atMs: number, type = 'flow.step2'): string {
  const id = ulidFloor(atMs).slice(0, 10) + ulid().slice(10);
  sql.exec(
    `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload, entity_seq)
     VALUES (?, ?, 1, ?, ?, ?, ?, 'flow-thing', ?, 'none', '{}', 1)`,
    id, type, new Date(atMs).toISOString(), tenant, s, ACTOR, id,
  );
  return id;
}
const journaled = (s: ScopeId, id: string, module = FLOW) =>
  inside(s, (sql) => sql.exec('SELECT 1 FROM _substrat_deliveries WHERE event_id = ? AND consumer_module = ?', id, module).toArray().length === 1);
const stampOf = (s: ScopeId) =>
  inside(s, (sql) => (sql.exec('SELECT value FROM _substrat_meta WHERE key = ?', KEY).toArray()[0] as { value: string } | undefined)?.value ?? null);
const setStamp = (s: ScopeId, atMs: number) =>
  inside(s, (sql) => void sql.exec('INSERT OR REPLACE INTO _substrat_meta (key, value) VALUES (?, ?)', KEY, new Date(atMs).toISOString()));

/** The scope's rows since the last take: all it read, what the consumers' look read, all it wrote. */
function take(rows: RowsWritten): { total: number; look: number; looks: number; written: number } {
  const reads = Object.entries(rows.takeReads()).filter(([k]) => k.startsWith('scope '));
  const look = reads.filter(([k]) => /FROM _substrat_outbox o WHERE o\.type = \?.*NOT EXISTS/.test(k));
  const sum = (of: typeof reads, what: 'rows' | 'statements') => of.reduce((n, [, r]) => n + r[what], 0);
  const written = Object.entries(rows.take()).filter(([k]) => k.startsWith('scope ')).reduce((n, [, r]) => n + r, 0);
  return { total: sum(reads, 'rows'), look: sum(look, 'rows'), looks: sum(look, 'statements'), written };
}

// Planting and the first walk over 20 000 events are most of its time (under 2 s locally).
it('a read, a call that emits and scheduled runs read the same rows with 500 and with 20 000 events behind them', async () => {
  const measure = async (n: number) => {
    const s = await provisioned();
    await read(s);
    await inside(s, (sql, scope, storage) => {
      useStorage(storage);
      plantOld(sql, s, n);
      executorWalks.clear({ exec: (q: string) => void sql.exec(q) } as never);
      scope.consumersSettledAt = null;
    });
    const rows = countRowsWritten();
    const counted = async (run: () => Promise<unknown>) => {
      take(rows);
      await run();
      return take(rows);
    };
    const due = async () => {
      await inside(s, (sql) => void sql.exec('DELETE FROM _substrat_schedule_state'));
      await woken(s);
      return counted(async () => {
        const report = await host.runDueSchedules(moduleId.parse('@test/sched'), tenant, s);
        expect(report).toMatchObject({ failed: 0 });
        expect(report.fired).toBeGreaterThan(0);
      });
    };
    const day = await counted(() => read(s));
    expect(day.look).toBeGreaterThanOrEqual(n);
    // The walk's stamp and mark, each with its index entry, and nothing else.
    expect(day.written).toBe(4);
    // An object's first schedule run also reads its schema, whatever the history: not what is compared.
    await due();
    await read(s);
    const again = await counted(() => read(s));
    await woken(s);
    return { again, wakeRead: await counted(() => read(s)), emit: await counted(() => call(s, 'flow/produce')), schedule: await due() };
  };
  const small = await measure(500);
  const large = await measure(20_000);
  expect(large).toEqual(small);
  // Nothing was written since the last look: no look, and no row written.
  expect(large.again).toMatchObject({ looks: 0, written: 0 });
  // An object that woke looks once per consumer, a seek and its bound each, and writes nothing.
  expect(large.wakeRead).toMatchObject({ looks: CONSUMERS, look: 2 * CONSUMERS, written: 0 });
  // Two schedules are due, each a run of its own, and each looks once per consumer.
  expect(large.schedule.looks).toBe(2 * CONSUMERS);
}, 30_000);

it('a call whose consumers emit through many rounds reads the history once, not once a round', async () => {
  const KEPT = 5_000;
  const ROUNDS = 12;
  const s = await provisioned();
  await read(s);
  const restore = await inside(s, (sql, scope, storage) => {
    useStorage(storage);
    plantOld(sql, s, KEPT);
    executorWalks.clear({ exec: (q: string) => void sql.exec(q) } as never);
    scope.consumersSettledAt = null;
    // Each step2 delivered emits the next, so every delivery is a round of its own.
    const consumer = scope.modules.get(FLOW)!.consumers.find((c) => c.eventType === 'flow.step2')!;
    const { handler } = consumer;
    let left = ROUNDS - 2;
    consumer.handler = (ctx) => {
      if (left-- <= 0) return;
      (ctx as { emit(e: unknown): void }).emit({ type: 'flow.step2', schemaVersion: 1, entity: { entityType: 'flow-thing', entityId: 'f1' }, piiClass: 'none', payload: {} });
    };
    return () => void (consumer.handler = handler);
  });
  try {
    const rows = countRowsWritten();
    take(rows);
    await call(s, 'flow/produce');
    const walk = take(rows);
    // step1 and the first step2 share a round, each later step2 has its own, and the last finds nothing.
    expect(walk.looks).toBe(ROUNDS * CONSUMERS);
    // About two rows per kept event, once; the rest is each round's seeks and the events just emitted.
    expect(walk.look).toBeGreaterThanOrEqual(2 * KEPT);
    expect(walk.look).toBeLessThan(2 * KEPT + 1_000);
  } finally {
    restore();
  }
});

it('a call that emits is delivered though the call before it found nothing to look for', async () => {
  const s = await provisioned();
  await read(s);
  await read(s);
  await call(s, 'flow/produce');
  expect(await call<unknown[]>(s, 'flow/log')).toHaveLength(2);
});

it('an event whose tail was lost with its object is delivered by the next call, a plain read included', async () => {
  const s = await provisioned();
  await read(s);
  const id = await inside(s, (sql) => plantOwed(sql, s, Date.now() - 60_000));
  await woken(s);
  await read(s);
  expect(await journaled(s, id)).toBe(true);
});

it('a scope nobody called for longer than the window walks everything on its next call', async () => {
  const s = await provisioned();
  await read(s);
  await setStamp(s, Date.now() - 72 * HOUR);
  const id = await inside(s, (sql) => plantOwed(sql, s, Date.now() - 48 * HOUR));
  await woken(s);
  await read(s);
  expect(await journaled(s, id)).toBe(true);
});

it('an event written while a failing consumer runs is looked for by the next call', async () => {
  const s = await provisioned();
  await read(s);
  // step2's consumer fails, and a step1 event lands after step1 was already read in that round.
  const late = await inside(s, (sql, scope) => {
    const flow = scope.modules.get(FLOW)!;
    const consumer = flow.consumers.find((c) => c.eventType === 'flow.step2')!;
    const { handler } = consumer;
    const transaction = scope.revision.transaction;
    const landed: { id?: string } = {};
    consumer.handler = () => Promise.reject(new Error('refused'));
    scope.revision.transaction = async function (this: unknown, fn) {
      try {
        return await transaction.call(scope.revision, fn);
      } catch (err) {
        // Outside the transaction that was taken back, as another entry's write lands.
        landed.id = plantOwed(sql, s, Date.now(), 'flow.step1');
        sql.exec("UPDATE _substrat_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'write_revision'");
        consumer.handler = handler;
        scope.revision.transaction = transaction;
        throw err;
      }
    };
    plantOwed(sql, s, Date.now());
    scope.consumersSettledAt = null;
    return landed;
  });
  await read(s);
  await read(s);
  expect(late.id).toBeDefined();
  expect(await journaled(s, late.id!)).toBe(true);
});

it('a consumer a new version adds is handed the kept events emitted here, as it always was', async () => {
  const s = await provisioned();
  await inside(s, (sql) => plantOld(sql, s, 3));
  await read(s);
  expect(await stampOf(s)).not.toBeNull();
  const seen = await inside(s, (_sql, scope) => {
    const got: string[] = [];
    scope.modules.set('@test/added', { id: '@test/added', consumers: [{ eventType: 'flow.step2', handler: (_ctx, e) => void got.push(e.id) }] });
    scope.consumersSettledAt = null;
    return got;
  });
  await read(s);
  expect(seen).toHaveLength(3);
});

it('a load drops the stamp, one the dump brought included, and the next call walks, on an object that had settled', async () => {
  const s = await provisioned();
  await inside(s, (sql) => plantOld(sql, s, 3));
  await read(s);
  const rpc = scopeDo(s) as unknown as {
    exportDump(): Promise<{ name: string; rows: unknown[][]; columns: string[] }[]>;
    importDump(tables: unknown[], dest: string, opts: { sourceScopeId: string }): Promise<unknown>;
  };
  const dump = await rpc.exportDump();
  // No dump carries the stamp; an older adapter's might, so one is put in by hand.
  expect(JSON.stringify(dump.find((t) => t.name === '_substrat_meta'))).not.toContain('consumers:');
  const tables = dump.map((t) => {
    if (t.name === '_substrat_deliveries') return { ...t, rows: [] };
    if (t.name !== '_substrat_meta') return t;
    return { ...t, rows: [...t.rows, t.columns.map((c) => (c === 'key' ? KEY : c === 'value' ? new Date().toISOString() : null))] };
  });
  expect(await inside(s, (_sql, scope) => scope.consumersSettledAt)).not.toBeNull();
  await rpc.importDump(tables, s, { sourceScopeId: s });
  expect(await stampOf(s)).toBeNull();
  expect(await inside(s, (_sql, scope) => scope.consumersSettledAt)).toBeNull();
  await read(s);
  expect(await journaled(s, `01H${String(1).padStart(23, '0')}`)).toBe(true);
});
