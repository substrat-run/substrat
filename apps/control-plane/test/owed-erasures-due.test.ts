import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, ControlPlaneDO, tenantDueWorkName, type TenantDueItem } from '@substrat-run/adapter-cloudflare';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type DueOwedErasure } from '@substrat-run/kernel';
import worker, { TenantDueWorkDO } from '../src/worker.js';

/**
 * #37 with K-69: the subject erasures a tenant is owed are tried on the tenant's alarm (`erasures`),
 * armed by the directory from a row's next try when it is held or kept owed. The run is the pass's own
 * retry over the tenant's due rows (claimed first, so the pass and the alarm at once try a row once,
 * which control-plane-api's suite shows), and it wakes again at the earliest row left. An idle tenant
 * holds no item, so it costs nothing.
 */
const actor = platformActorId.parse(ulid());
const host = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
const directory = () => env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
/** What the alarm needs to reach a deployment, and so to own the item. Nothing here is called. */
const reach = { PLATFORM_SECRET: 'test-secret', DISPATCH: { get: () => { throw new Error('no deployment is asked here'); } } };

function ownerOf(tenant: string) {
  const ns = Reflect.get(env, 'TENANT_DUE_WORK') as DurableObjectNamespace;
  return ns.get(ns.idFromName(tenantDueWorkName(tenant)));
}

async function tenant() {
  const t = tenantId.parse(ulid());
  await host().admin.createTenant(actor, { id: t, slug: `owed-due-${t.toLowerCase()}`, name: 'Owed due' });
  return t;
}

/** Fire the tenant's alarm with its `erasures` row due now, in one turn of its object. */
async function fire(t: string) {
  await runInDurableObject(ownerOf(t), async (_instance, state) => {
    const owner = new TenantDueWorkDO(state, { ...env, ...reach } as never);
    await owner.ensure(t, [{ kind: 'erasures', unit: t, dueAt: Date.now() - 1 }]);
    await state.storage.setAlarm(Date.now() + 60_000);
    await owner.alarm();
  });
}

const itemOf = (t: string) =>
  runInDurableObject(ownerOf(t), async (_instance, state) => ({
    row: await state.storage.get<{ nextAt: number }>(`row:erasures:${t}`),
    alarm: await state.storage.getAlarm(),
  }));

/** Rows the directory wrote while `run` went on, per table (`rowsWritten`, index entries included). */
async function writtenBy(run: () => Promise<unknown>): Promise<Record<string, number>> {
  return (await rowsBy(run)).written;
}

/** Rows the directory read and wrote while `run` went on, per table (`rowsRead`, `rowsWritten`). */
async function rowsBy(run: () => Promise<unknown>): Promise<{ read: Record<string, number>; written: Record<string, number> }> {
  const table = (q: string): string => /\b(?:INTO|UPDATE|FROM)\s+"?([A-Za-z_][A-Za-z0-9_]*)/i.exec(q)?.[1] ?? q.slice(0, 40);
  await runInDurableObject(directory(), (_i, state) => {
    const sql = state.storage.sql;
    const exec = sql.exec.bind(sql);
    const open: { q: string; c: { rowsWritten: number; rowsRead: number } }[] = [];
    Object.assign(globalThis, { __owedDueOpen: open, __owedDueExec: exec });
    sql.exec = ((q: string, ...b: unknown[]) => {
      const c = exec(q, ...b);
      open.push({ q, c });
      return c;
    }) as typeof sql.exec;
  });
  try {
    await run();
  } finally {
    // eslint-disable-next-line no-unsafe-finally
    return runInDurableObject(directory(), (_i, state) => {
      const g = globalThis as unknown as { __owedDueOpen: { q: string; c: { rowsWritten: number; rowsRead: number } }[]; __owedDueExec: typeof state.storage.sql.exec };
      state.storage.sql.exec = g.__owedDueExec;
      const read: Record<string, number> = {};
      const written: Record<string, number> = {};
      for (const { q, c } of g.__owedDueOpen) {
        if (c.rowsWritten) written[table(q)] = (written[table(q)] ?? 0) + c.rowsWritten;
        if (c.rowsRead) read[table(q)] = (read[table(q)] ?? 0) + c.rowsRead;
      }
      return { read, written };
    });
  }
}

describe("the tenant alarm's owed erasures (#37, K-69)", () => {
  it('is armed by the directory from the next try when an erasure is held or kept owed, never once it settles, nor where the alarm reaches no deployment', async () => {
    const t = await tenant();
    const s = scopeId.parse(ulid());
    const armed: TenantDueItem[] = [];
    const capture = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        ensure: async (to: string, items: TenantDueItem[]) => {
          expect([name, to]).toEqual([tenantDueWorkName(t), t]);
          armed.push(...items);
        },
      }),
    };
    const audit = () => ({ id: ulid(), actor, action: 'subjectShredOwed', tenantId: t, scopeId: s, vertical: null, before: null, after: null, at: new Date().toISOString() });
    await runInDurableObject(directory(), async (_instance, state) => {
      const plane = new ControlPlaneDO(state, { ...env, ...reach, TENANT_DUE_WORK: capture } as never);
      const subject = ulid();
      const held: DueOwedErasure = plane.holdOwedErasure(t, s, subject, null);
      await vi.waitFor(() => expect(armed).toEqual([{ kind: 'erasures', unit: t, dueAt: Date.parse(held.nextAt) }]));
      const owed = plane.recordOwedErasure(t, s, subject, { outcome: 'owed', reason: '502: away', actors: null }, audit())!;
      await vi.waitFor(() => expect(armed).toHaveLength(2));
      expect(armed[1]).toEqual({ kind: 'erasures', unit: t, dueAt: Date.parse(owed.nextAt) });
      expect(plane.recordOwedErasure(t, s, subject, { outcome: 'done' }, audit())).toBeNull();

      // No reach: the directory hands the alarm nothing; the pass's own phase tries the row.
      const { PLATFORM_SECRET: _secret, ...unreached } = { ...env, ...reach, TENANT_DUE_WORK: capture } as Record<string, unknown>;
      new ControlPlaneDO(state, unreached as never).holdOwedErasure(t, s, ulid(), null);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(armed).toHaveLength(2);
  });

  it('is armed by the pass for a tenant whose owed row it meets, as one held before this version has no item', async () => {
    const t = await tenant();
    const subject = ulid();
    // A row the directory wrote with no arm, past due, as a version before the item left it.
    await runInDurableObject(directory(), (_i, state) => {
      const past = new Date(Date.now() - 60_000).toISOString();
      state.storage.sql.exec(
        `INSERT INTO _substrat_owed_erasures (tenant_id, scope_id, subject_id, actors, attempts, next_at, last_error, first_at)
         VALUES (?, ?, ?, NULL, 1, ?, '502: away', ?)`,
        t, scopeId.parse(ulid()), subject, past, past,
      );
    });
    const handed: TenantDueItem[] = [];
    const capture = {
      idFromName: (name: string) => name,
      get: (name: string) => ({
        ensure: async (to: string, items: TenantDueItem[]) => {
          if (to === t) {
            expect(name).toBe(tenantDueWorkName(t));
            handed.push(...items);
          }
          return { held: 0, started: items.length, overdue: 0 };
        },
      }),
    };
    await worker.scheduled({} as ScheduledController, { ...env, ...reach, TENANT_DUE_WORK: capture } as never);
    expect(handed.filter((i) => i.kind === 'erasures')).toEqual([{ kind: 'erasures', unit: t, dueAt: expect.any(Number) }]);
    // The pass tries the row as before: its scope is gone, so it settles.
    expect((await host().admin.owedErasures!(actor, t)).erasures).toEqual([]);
  });

  it("tries the tenant's due rows with the pass's guard, wakes at the earliest row left, and is done when nothing is owed", async () => {
    const t = await tenant();
    const other = await tenant();
    const h = host();
    // Owed at a scope the directory does not have: the pass's guard settles it, nothing being left to erase.
    const gone = { scope: scopeId.parse(ulid()), subject: ulid() };
    const notYet = { scope: scopeId.parse(ulid()), subject: ulid() };
    await h.admin.holdOwedErasure!(actor, t, gone.scope, gone.subject, null);
    const later = await h.admin.holdOwedErasure!(actor, t, notYet.scope, notYet.subject, null);
    // Another tenant's row, due as well, which this tenant's alarm leaves to its own.
    await h.admin.holdOwedErasure!(actor, other, gone.scope, gone.subject, null);
    await runInDurableObject(directory(), (_i, state) => {
      state.storage.sql.exec('UPDATE _substrat_owed_erasures SET next_at = ? WHERE subject_id = ?', new Date(Date.now() - 1_000).toISOString(), gone.subject);
    });

    await fire(t);
    const owed = (await h.admin.owedErasures!(actor, t)).erasures.map((e) => e.subjectId);
    expect(owed).toEqual([notYet.subject]);
    expect((await h.admin.owedErasures!(actor, other)).erasures).toMatchObject([{ subjectId: gone.subject, attempts: 0 }]);
    // The settle is the pass's: one `subjectShredOwed` row naming the scope gone.
    expect((await h.admin.auditLog(actor, { tenantId: t, action: 'subjectShredOwed' })).map((e) => e.after)).toEqual([
      expect.objectContaining({ subjectId: gone.subject, outcome: 'refused', reason: expect.stringContaining('is gone') }),
    ]);
    const { row, alarm } = await itemOf(t);
    expect(row?.nextAt).toBe(Date.parse(later.nextAt));
    expect(alarm).toBe(Date.parse(later.nextAt));

    // The last row settles elsewhere: the next run finds nothing, and the item is gone with its alarm. What it
    // writes is the access row of each of its three reads (the dependents' doors, K-63, once; the subject
    // erasures due and earliest), with its index entries; an idle tenant has no item, so it never runs at all.
    await h.admin.recordOwedErasure!(actor, t, notYet.scope, notYet.subject, { outcome: 'done' });
    const written = await writtenBy(() => fire(t));
    expect(written, `per table: ${JSON.stringify(written)}`).toEqual({ _substrat_access_log: 9 });
    expect(await itemOf(t)).toEqual({ row: undefined, alarm: null });
  });

  it('settles a row owed at a reaped scope reading no copy-ledger row when nothing is stranded, and names a stranded copy when one is (#5537)', async () => {
    const t = await tenant();
    const h = host();
    const reaped = async () => {
      const s = scopeId.parse(ulid());
      await h.provisionScope(actor, { tenantId: t, scopeId: s });
      const subject = ulid();
      await h.admin.holdOwedErasure!(actor, t, s, subject, null);
      await runInDurableObject(directory(), (_i, state) => {
        state.storage.sql.exec(`UPDATE scopes SET status = 'reaped' WHERE scope_id = ?`, s);
        state.storage.sql.exec('UPDATE _substrat_owed_erasures SET next_at = ? WHERE subject_id = ?', new Date(Date.now() - 1_000).toISOString(), subject);
      });
      return { s, subject };
    };
    const reasonOf = async (subject: string) =>
      (await h.admin.auditLog(actor, { tenantId: t, action: 'subjectShredOwed' }))
        .map((e) => e.after as { subjectId?: string; outcome?: string; reason?: string })
        .find((a) => a.subjectId === subject && a.outcome === 'refused')?.reason;

    // Nothing stranded: the one ledger lookup the settle adds is an index seek that meets no row, and it writes
    // nothing (the same rows per table as the settle without it). An idle tenant holds no item, so never runs it.
    const clean = await reaped();
    const { read, written } = await rowsBy(() => fire(t));
    expect(read.scope_script_copies ?? 0, `read per table: ${JSON.stringify(read)}`).toBe(0);
    expect(written, `written per table: ${JSON.stringify(written)}`).toEqual({ _substrat_access_log: 12, _substrat_owed_erasures: 3, _substrat_admin_log: 7 });
    expect(await reasonOf(clean.subject)).toContain('nothing is left to erase there');

    // A stranded entry: the reason says what is left.
    const left = await reaped();
    await runInDurableObject(directory(), (_i, state) => {
      state.storage.sql.exec("INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, 'old-script', ?, 'stranded')", t, left.s, ulid());
    });
    await fire(t);
    expect(await reasonOf(left.subject)).toContain('recorded as stranded');
  });
});
