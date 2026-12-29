/**
 * K-69's safety net, first half (#3540): the tenant due index (`src/tenant-due-index-do.ts`) and the
 * notes a tenant's due-work object sends it (`src/tenant-due-work-do.ts`, `index`). The selection is a
 * read: nothing here nudges an object, and the `*\/15` pass's handoff is untouched.
 *
 * The index cases pass their own `now` and stamps, so the clock is the test's; each uses an index
 * object of its own. The projection cases run real due-work objects (`test/worker.ts`) against the
 * one shared index, and read back only their own tenants.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { TENANT_DUE_INDEX_NAME, type TenantDueIndexDo, type TenantDueOverdue } from '../src/tenant-due-index-do.js';
import { tenantDueWorkName, type TenantDueWorkDo } from '../src/tenant-due-work-do.js';

const HOUR = 60 * 60_000;
const NOW = Date.parse('2026-12-03T06:00:00.000Z');
const freshIndex = () => env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(`index-${ulid()}`)) as unknown as TenantDueIndexDo;
const sharedIndex = () => env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;

/** Every page of the selection, in order. */
async function selectAll(index: TenantDueIndexDo, now: number, limit?: number): Promise<{ tenants: TenantDueOverdue[]; pages: number }> {
  const tenants: TenantDueOverdue[] = [];
  let after: string | undefined;
  let pages = 0;
  for (;;) {
    const page = await index.overdue({ now, ...(limit ? { limit } : {}), ...(after ? { after } : {}) });
    pages += 1;
    tenants.push(...page.tenants);
    if (page.next === null) return { tenants, pages };
    after = page.next;
  }
}

describe('the tenant due index (K-69 safety net)', () => {
  it('selects every tenant overdue past the hour, once each, oldest first, a bounded page at a time', async () => {
    const index = freshIndex();
    // Five overdue (one exactly at the bound), two not yet, one cleared.
    const overdue = [5, 3, 2, 1.5, 1].map((h, i) => ({ tenantId: `t-over-${i}`, at: NOW - h * HOUR }));
    for (const [i, t] of overdue.entries()) await index.note(t.tenantId, i + 1, t.at);
    await index.note('t-recent', 1, NOW - 30 * 60_000);
    await index.note('t-future', 1, NOW + HOUR);
    await index.note('t-cleared', 1, NOW - 9 * HOUR);
    await index.note('t-cleared', 2, null);

    const { tenants, pages } = await selectAll(index, NOW, 2);
    expect(tenants.map((t) => t.tenantId)).toEqual(overdue.map((t) => t.tenantId));
    expect(tenants.map((t) => t.lagMs)).toEqual([5, 3, 2, 1.5, 1].map((h) => h * HOUR));
    expect(pages).toBe(3);
    // A page is capped whatever is asked for.
    expect((await index.overdue({ now: NOW, limit: 10_000 })).tenants).toHaveLength(5);

    expect(await index.lag({ now: NOW })).toEqual({ overdue: 5, capped: false, maxLagMs: 5 * HOUR, oldestTenantId: 't-over-0' });
    expect(await index.lag({ now: NOW, cap: 3 })).toMatchObject({ overdue: 3, capped: true, maxLagMs: 5 * HOUR });
    // An hour later the recent one has joined; a tenant whose object moved its row later has left.
    await index.note('t-over-0', 10, NOW + 2 * HOUR);
    expect((await selectAll(index, NOW + HOUR)).tenants.map((t) => t.tenantId)).toEqual(['t-over-1', 't-over-2', 't-over-3', 't-over-4', 't-recent']);
  });

  it("keeps each connection's next run apart from the tenants: overdue a page at a time, the newest stamp, a clear's tombstone", async () => {
    const index = freshIndex();
    const ref = (id: string) => ({ id, tenantId: 't-conn', vertical: 'crm', provider: 'acme' });
    await index.noteConnection(ref('c-a'), 1, NOW - 3 * HOUR);
    await index.noteConnection(ref('c-b'), 1, NOW - 2 * HOUR);
    await index.noteConnection(ref('c-soon'), 1, NOW - HOUR / 2);
    expect(await index.noteConnection(ref('c-b'), 0, NOW + HOUR)).toBe('stale');
    await index.noteConnection(ref('c-gone'), 5, NOW - 4 * HOUR);
    expect(await index.noteConnection(ref('c-gone'), 6, null)).toBe('kept');
    expect(await index.noteConnection(ref('c-gone'), 5, NOW - 4 * HOUR)).toBe('stale');

    const first = await index.overdueConnections({ now: NOW, limit: 1 });
    const second = await index.overdueConnections({ now: NOW, after: first.next! });
    expect([...first.connections, ...second.connections].map((c) => [c.id, c.lagMs])).toEqual([['c-a', 3 * HOUR], ['c-b', 2 * HOUR]]);
    expect(first.connections[0]).toEqual({ ...ref('c-a'), nextAt: NOW - 3 * HOUR, lagMs: 3 * HOUR });
    expect(second.next).toBeNull();
    // The tenants' selection, and so the nudge, never names a connection.
    expect((await index.overdue({ now: NOW })).tenants).toEqual([]);
    await expect(() => index.noteConnection({ ...ref('c-x'), provider: '' }, 1, NOW)).rejects.toThrow(/not a connection due note/);
  });

  it("keeps each scope's oldest pending intent apart from the rest: oldest first, capped and saying so, the newest stamp for a note and a clear alike, a clear removes the row", async () => {
    const index = freshIndex();
    const ref = (n: number) => ({ tenantId: 't-scope', scopeId: `s-${n}`, script: 'serve-a|v1' });
    for (const [n, h] of [3, 1.5, 4, 0.5].entries()) await index.noteScope(ref(n), 1, NOW - h * HOUR);
    // Oldest first, the one under the hour left out; a cap of two stops and says so.
    expect((await index.overdueScopes({ now: NOW })).scopes.map((s) => s.scopeId)).toEqual(['s-2', 's-0', 's-1']);
    expect(await index.overdueScopes({ now: NOW, limit: 2 })).toEqual({
      scopes: [
        { scopeId: 's-2', tenantId: 't-scope', script: 'serve-a|v1', oldestAt: NOW - 4 * HOUR, stamp: 1 },
        { scopeId: 's-0', tenantId: 't-scope', script: 'serve-a|v1', oldestAt: NOW - 3 * HOUR, stamp: 1 },
      ],
      capped: true,
    });
    // A late note loses to a newer stamp; a clear removes the row, and no row is left behind it.
    expect(await index.noteScope(ref(2), 5, NOW - 2 * HOUR)).toBe('kept');
    expect(await index.noteScope(ref(2), 4, NOW - 9 * HOUR)).toBe('stale');
    expect(await index.noteScope(ref(0), 2, null)).toBe('cleared');
    // A clear sent again, after an answer was lost, finds no row: still cleared.
    expect(await index.noteScope(ref(0), 3, null)).toBe('cleared');
    // A late clear loses to a newer note as a late note does: the newer row stays.
    expect(await index.noteScope(ref(2), 4, null)).toBe('stale');
    expect(await index.overdueScopes({ now: NOW })).toEqual({
      scopes: [
        { scopeId: 's-2', tenantId: 't-scope', script: 'serve-a|v1', oldestAt: NOW - 2 * HOUR, stamp: 5 },
        { scopeId: 's-1', tenantId: 't-scope', script: 'serve-a|v1', oldestAt: NOW - 1.5 * HOUR, stamp: 1 },
      ],
      capped: false,
    });
    await expect(() => index.noteScope({ tenantId: '', scopeId: 's-9', script: 'x' }, 1, NOW)).rejects.toThrow('not a scope due note');
  });

  // The budget: a clear sent under the stamp of the read it was decided from writes nothing where a newer note
  // holds the row, and removes the row where none does: one row written, as the cursor counts the delete.
  // Counted per table, by each statement's `rowsWritten`.
  it('a clear refused under a newer note writes no row; one taken writes one, per table', async () => {
    const index = freshIndex();
    const stub = index as unknown as DurableObjectStub;
    const TALLY = Symbol.for(`substrat.test.scope-due-tally:${ulid()}`);
    await runInDurableObject(stub, (_i, state) => {
      const tally: Record<string, number> = {};
      (globalThis as Record<symbol, unknown>)[TALLY] = tally;
      const sql = state.storage.sql as unknown as { exec: (q: string, ...b: unknown[]) => { rowsWritten: number } };
      const exec = sql.exec.bind(sql);
      sql.exec = (q, ...b) => {
        const cursor = exec(q, ...b);
        const table = /^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|UPDATE|DELETE\s+FROM)\s+(\w+)/i.exec(q)?.[1];
        if (table) queueMicrotask(() => { if (cursor.rowsWritten > 0) tally[table] = (tally[table] ?? 0) + cursor.rowsWritten; });
        return cursor;
      };
    });
    const tallyOf = () => ({ ...((globalThis as Record<symbol, Record<string, number>>)[TALLY]) });
    const r = { tenantId: 't-budget', scopeId: 's-budget', script: 'serve-a|v1' };
    await index.noteScope(r, 10, NOW - 3 * HOUR);
    const noted = tallyOf();
    // Decided from a read at stamp 5, before the note at 10: refused, nothing written.
    expect(await index.noteScope(r, 5, null)).toBe('stale');
    expect(tallyOf()).toEqual(noted);
    // Decided from a read of that note: the row goes.
    expect(await index.noteScope(r, 10, null)).toBe('cleared');
    const after = tallyOf();
    expect({ scope_due: (after.scope_due ?? 0) - (noted.scope_due ?? 0) }).toEqual({ scope_due: 1 });
    // The same millisecond: a read of the note at 20, then a newer note at 20 with another oldest, which
    // writes over the row. The clear decided from the read carries the oldest it read, so it is refused and
    // the newer note stands, writing nothing; one decided from the newer note's read removes it, writing one.
    await index.noteScope(r, 20, NOW - 3 * HOUR);
    await index.noteScope(r, 20, NOW - 2 * HOUR);
    const tied = tallyOf();
    expect(await index.noteScope(r, 20, null, NOW - 3 * HOUR)).toBe('stale');
    expect(tallyOf()).toEqual(tied);
    expect(await index.noteScope(r, 20, null, NOW - 2 * HOUR)).toBe('cleared');
    expect({ scope_due: (tallyOf().scope_due ?? 0) - (tied.scope_due ?? 0) }).toEqual({ scope_due: 1 });
    // The same millisecond and the same oldest, under another script (a re-pin): the clear read the old script, and is refused.
    await index.noteScope(r, 30, NOW - 3 * HOUR);
    await index.noteScope({ ...r, script: 'serve-b|v2' }, 30, NOW - 3 * HOUR);
    expect(await index.noteScope(r, 30, null, NOW - 3 * HOUR)).toBe('stale');
    expect(await index.noteScope({ ...r, script: 'serve-b|v2' }, 30, null, NOW - 3 * HOUR)).toBe('cleared');
  });

  it('keeps the newest note whatever order notes arrive in, and a reset object replaces what it held', async () => {
    const index = freshIndex();
    expect(await index.note('t', 20, NOW - 3 * HOUR)).toBe('kept');
    // An older note arriving late is dropped.
    expect(await index.note('t', 10, NOW - 9 * HOUR)).toBe('stale');
    expect((await index.overdue({ now: NOW })).tenants).toEqual([{ tenantId: 't', earliestAt: NOW - 3 * HOUR, lagMs: 3 * HOUR }]);
    // A clear holds its stamp, so an arm sent before it cannot bring the tenant back.
    expect(await index.note('t', 30, null)).toBe('kept');
    expect(await index.note('t', 25, NOW - 2 * HOUR)).toBe('stale');
    expect(await index.lag({ now: NOW })).toEqual({ overdue: 0, capped: false, maxLagMs: 0, oldestTenantId: null });
    // A reset object's next note is stamped from the clock, later than all it sent: it replaces the row.
    expect(await index.note('t', 40, NOW - 2 * HOUR)).toBe('kept');
    // Two notes in one millisecond tie on the stamp's whole part; the later arrival stands.
    expect(await index.note('t', 40, NOW - 4 * HOUR)).toBe('kept');
    expect((await index.overdue({ now: NOW })).tenants.map((t) => t.lagMs)).toEqual([4 * HOUR]);
    await expect(() => index.overdue({ now: NOW, after: 'not-a-cursor' })).rejects.toThrow(/cursor/);
  });
});

describe("a tenant's due-work object, noting into the index", () => {
  const objectOf = (ns: DurableObjectNamespace, tenant: string) => ns.get(ns.idFromName(tenantDueWorkName(tenant)));
  const ensure = (stub: DurableObjectStub, tenant: string, unit: string, dueAt: number) =>
    (stub as unknown as TenantDueWorkDo).ensure(tenant, [{ kind: 'tenant', unit, dueAt }]);
  const noted = async (tenant: string) =>
    (await selectAll(sharedIndex(), Date.now())).tenants.find((t) => t.tenantId === tenant) ?? null;

  it('notes its earliest due row after each arm, moves it when a run reschedules, and clears it when nothing is left', async () => {
    const tenant = ulid();
    const stub = objectOf(env.TENANT_DUE_INDEXED_WORK, tenant);
    const dueAt = Date.now() - 2 * HOUR;
    expect(await ensure(stub, tenant, 'later', dueAt)).toEqual({ held: 0, started: 1, overdue: 0, heldEarliestAt: null, heldDueAt: null, unarmed: false });
    // The row's own due time is noted, not the alarm's, so a row two hours gone is selected.
    expect(await noted(tenant)).toMatchObject({ earliestAt: dueAt });

    // The run says "an hour on": the row stays, its note moves out of the overdue range.
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await noted(tenant)).toBeNull();

    // An earlier row handed over is noted at once; once it finishes, the note is the remaining row's again.
    const earlier = Date.now() - 3 * HOUR;
    await ensure(stub, tenant, 'done-a', earlier);
    expect(await noted(tenant)).toMatchObject({ earliestAt: earlier });
    await runDurableObjectAlarm(stub);
    const rows = await runInDurableObject(stub, async (_i, state) => [...(await state.storage.list({ prefix: 'row:' })).keys()]);
    expect(rows).toEqual(['row:tenant:later']);
    expect(await noted(tenant)).toBeNull();

    // An object whose last row finishes keeps nothing, and its note is cleared, not left overdue.
    const idle = ulid();
    const idleStub = objectOf(env.TENANT_DUE_INDEXED_WORK, idle);
    await ensure(idleStub, idle, 'done-b', Date.now() - 2 * HOUR);
    expect(await noted(idle)).not.toBeNull();
    await runDurableObjectAlarm(idleStub);
    expect(await runInDurableObject(idleStub, async (_i, state) => [...(await state.storage.list()).keys()])).toEqual([]);
    expect(await noted(idle)).toBeNull();
    expect(await runInDurableObject(sharedIndex() as unknown as DurableObjectStub, async (_i, state) =>
      state.storage.sql.exec<{ earliest_at: number | null }>('SELECT earliest_at FROM tenant_due WHERE tenant_id = ?', idle).one().earliest_at,
    )).toBeNull();
  });

  it('runs exactly as without an index when every note fails: the check, the alarm and the rows stand', async () => {
    const tenant = ulid();
    const stub = objectOf(env.TENANT_DUE_BROKEN_INDEX_WORK, tenant);
    expect(await ensure(stub, tenant, 'later', Date.now() - 2 * HOUR)).toEqual({ held: 0, started: 1, overdue: 0, heldEarliestAt: null, heldDueAt: null, unarmed: false });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const after = await runInDurableObject(stub, async (_i, state) => ({
      rows: [...(await state.storage.list({ prefix: 'row:' })).keys()],
      alarm: await state.storage.getAlarm(),
    }));
    expect(after.rows).toEqual(['row:tenant:later']);
    expect(after.alarm! - Date.now()).toBeGreaterThan(HOUR - 60_000);
    // A held row past the hour is still reported overdue by the check itself, index or none.
    await runInDurableObject(stub, async (_i, state) => {
      const row = (await state.storage.get<{ nextAt: number }>('row:tenant:later'))!;
      await state.storage.put('row:tenant:later', { ...row, nextAt: Date.now() - 2 * HOUR });
    });
    expect(await ensure(stub, tenant, 'later', Date.now() - 2 * HOUR)).toEqual({ held: 0, started: 0, overdue: 1, heldEarliestAt: expect.any(Number), heldDueAt: expect.any(Number), unarmed: false });
  });
});
