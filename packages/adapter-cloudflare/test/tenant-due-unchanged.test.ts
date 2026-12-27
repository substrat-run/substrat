/**
 * A pass that changes nothing writes nothing (`src/tenant-due-work-do.ts`, `src/tenant-due-index-do.ts`).
 * The `*\/15` pass hands every tenant its held work again; a row whose `nextAt` and `attempts` it leaves
 * as they were is not re-put, and an earliest the index already holds is confirmed, not rewritten.
 *
 * What the writes guarded still holds, and each case below makes the interleaving that would break it:
 * - a handoff that meets a row while its run is in flight still moves the row's generation, so a run
 *   that read the directory before the handoff cannot drop work it never saw (no item lost);
 * - a handoff that meets a row before its run starts moves nothing, and the run's `done` ends it (no
 *   item run twice);
 * - an index that lost the tenant's row, or holds a note other than the one the object recorded, is
 *   written again at the next pass, and a confirm never stands in front of an older note still in
 *   flight (the safety net still sees the object's earliest, so no item is stuck unseen).
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { TENANT_DUE_INDEX_NAME, type TenantDueIndexDo } from '../src/tenant-due-index-do.js';
import { tenantDueWorkName, type TenantDueItem, type TenantDueRow, type TenantDueWorkDo } from '../src/tenant-due-work-do.js';
import type { TenantDueFaultyIndexDO, TenantDueHeldRunWorkDO } from './worker.js';

const H = 60 * 60_000;
const item = (unit: string, dueAt: number): TenantDueItem => ({ kind: 'tenant', unit, dueAt });
const stubIn = (ns: DurableObjectNamespace, tenant: string) => ns.get(ns.idFromName(tenantDueWorkName(tenant)));
const rowOf = (stub: DurableObjectStub, unit: string) =>
  runInDurableObject(stub, (_i, state) => state.storage.get<TenantDueRow>(`row:tenant:${unit}`));
const sharedIndex = () => env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;
const indexRow = async (tenant: string) => (await sharedIndex().rows([tenant]))[0] ?? null;

type Faulty = Pick<TenantDueFaultyIndexDO, 'fault' | 'forget' | 'row' | 'isHeld' | 'release' | 'seen'>;
const faulty = () => env.TENANT_DUE_FAULTY_INDEX.get(env.TENANT_DUE_FAULTY_INDEX.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as Faulty;

type Held = TenantDueWorkDo & Pick<TenantDueHeldRunWorkDO, 'isRunning' | 'release' | 'runs'>;
const until = async (cond: () => Promise<boolean>) => {
  while (!(await cond())) await new Promise((resolve) => setTimeout(resolve, 5));
};

describe('a pass that changes nothing writes nothing', () => {
  it('arm-first: re-handing a held row neither re-puts it nor rewrites the index, and a lost index row is written again', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_INDEXED_WORK, t);
    const work = stub as unknown as TenantDueWorkDo;
    const dueAt = Date.now() + 2 * H;
    await work.ensure(t, [item('later', dueAt)]);
    const first = await indexRow(t);
    expect(first).toMatchObject({ earliestAt: dueAt });
    const row = await rowOf(stub, 'later');

    // The next two passes hand the same row over: the row, the index row and its stamp stay as they were.
    for (let pass = 0; pass < 2; pass++) {
      expect(await work.ensure(t, [item('later', dueAt)])).toMatchObject({ held: 1, started: 0, overdue: 0, unarmed: false });
    }
    expect(await rowOf(stub, 'later')).toEqual(row);
    expect(await indexRow(t)).toEqual(first);

    // A deadline the directory moves earlier is a change: the row and the index both move.
    await work.ensure(t, [item('later', dueAt - H)]);
    expect(await rowOf(stub, 'later')).toMatchObject({ nextAt: dueAt - H, generation: row!.generation + 1 });
    expect(await indexRow(t)).toMatchObject({ earliestAt: dueAt - H });

    // An index that lost the row is written again by the next pass, though the object changed nothing.
    await runInDurableObject(sharedIndex() as unknown as DurableObjectStub, (_i, state) => {
      state.storage.sql.exec('DELETE FROM tenant_due WHERE tenant_id = ?', t);
    });
    await work.ensure(t, [item('later', dueAt - H)]);
    expect(await indexRow(t)).toMatchObject({ earliestAt: dueAt - H });
  });

  it('a handoff during a run still moves the generation, so the run cannot drop work it never saw', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_HELD_RUN_WORK, t);
    const work = stub as unknown as Held;
    const dueAt = Date.now() - 60_000;
    await work.ensure(t, [item('hold-a', dueAt)]);

    const alarm = runDurableObjectAlarm(stub);
    await until(() => work.isRunning(t, 'hold-a'));
    // The directory changed after the run read it, and its handoff carries the same deadline.
    await work.ensure(t, [item('hold-a', dueAt)]);
    expect((await rowOf(stub, 'hold-a'))?.generation).toBe(2);
    await work.release(t, 'hold-a', 'done');
    await alarm;

    // The run's `done` answered for the directory it read, not the one handed over: the row is kept and
    // looked at again.
    const kept = await rowOf(stub, 'hold-a');
    expect(kept).toMatchObject({ attempts: 0, generation: 2 });
    expect(kept!.nextAt).toBeGreaterThan(dueAt);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).not.toBeNull();
  });

  it('a held answer stands against a handoff that met the run, but not against a fresh one', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_HELD_RUN_WORK, t);
    const work = stub as unknown as Held;
    const dueAt = Date.now() - 60_000;
    const day = () => Date.now() + 24 * H;
    for (const [unit, fresh] of [['hold-plain', false], ['hold-fresh', true]] as const) {
      await work.ensure(t, [item(unit, dueAt)]);
      const alarm = runDurableObjectAlarm(stub);
      await until(() => work.isRunning(t, unit));
      await work.ensure(t, [{ ...item(unit, dueAt), ...(fresh ? { fresh: true } : {}) }]);
      await work.release(t, unit, { at: day(), held: 'no-copy' });
      await alarm;
      const kept = (await runInDurableObject(stub, (_i, state) => state.storage.get<TenantDueRow>(`row:tenant:${unit}`)))!;
      if (fresh) {
        expect(kept, unit).toMatchObject({ attempts: 0 });
        // The wait a fresh hand-over starts is counted anew.
        expect(kept.heldRuns, unit).toBeUndefined();
      }
      else expect(kept, unit).toMatchObject({ attempts: 1, heldRuns: 1, heldReason: 'no-copy' });
      expect(kept.nextAt > Date.now() + 23 * H, unit).toBe(!fresh);
    }
  });

  it('counts held answers in a row for one reason, which a failed retry and another answer do not move', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_HELD_RUN_WORK, t);
    const work = stub as unknown as Held;
    const unit = 'hold-count';
    await work.ensure(t, [item(unit, Date.now() - 60_000)]);
    const row = () => runInDurableObject(stub, (_i, state) => state.storage.get<TenantDueRow>(`row:tenant:${unit}`));
    const answer = async (a: 'retry' | { at: number; held?: string }) => {
      await runInDurableObject(stub, async (_i, state) => {
        await state.storage.put(`row:tenant:${unit}`, { ...(await state.storage.get<TenantDueRow>(`row:tenant:${unit}`)), nextAt: Date.now() - 1 });
      });
      const alarm = runDurableObjectAlarm(stub);
      await until(() => work.isRunning(t, unit));
      await work.release(t, unit, a);
      await alarm;
      const r = (await row())!;
      return [r.heldReason ?? null, r.heldRuns ?? 0] as const;
    };
    const held = (reason: string) => ({ at: Date.now() + 24 * H, held: reason });
    expect(await answer(held('no-copy'))).toEqual(['no-copy', 1]);
    expect(await answer(held('no-copy'))).toEqual(['no-copy', 2]);
    expect(await answer('retry')).toEqual(['no-copy', 2]);
    expect(await answer(held('no-copy'))).toEqual(['no-copy', 3]);
    expect(await answer(held('erasure-owed'))).toEqual(['erasure-owed', 1]);
    expect(await answer({ at: Date.now() + H })).toEqual([null, 0]);
  });

  it('a handoff before a row starts its run moves nothing, and the run ends it once', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_HELD_RUN_WORK, t);
    const work = stub as unknown as Held;
    const dueAt = Date.now() - 60_000;
    // `hold-a` runs first (its time is earlier), `next` waits behind it in the same alarm.
    await work.ensure(t, [item('hold-a', dueAt - 1_000), item('next', dueAt)]);

    const alarm = runDurableObjectAlarm(stub);
    await until(() => work.isRunning(t, 'hold-a'));
    await work.ensure(t, [item('next', dueAt)]);
    await work.release(t, 'hold-a', { at: Date.now() + H });
    await alarm;

    expect(await work.runs(t, 'next')).toBe(1);
    expect(await rowOf(stub, 'next')).toBeUndefined();
    // Nothing is armed for it: the alarm left stands for `hold-a` an hour on.
    expect((await runInDurableObject(stub, (_i, state) => state.storage.getAlarm()))! - Date.now()).toBeGreaterThan(H - 60_000);
  });

  it('note-first: an unchanged pass is confirmed, not written, and still covers the arm', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_NOTE_FIRST_WORK, t);
    const work = stub as unknown as TenantDueWorkDo;
    const dueAt = Date.now() + 2 * H;
    await work.ensure(t, [item('later', dueAt)]);
    const noted = await runInDurableObject(stub, (_i, state) => state.storage.get('noted'));
    const row = await rowOf(stub, 'later');

    // The alarm is lost; the next pass changes no row, is confirmed by the index, and arms again.
    await runInDurableObject(stub, (_i, state) => state.storage.deleteAlarm());
    expect(await work.ensure(t, [item('later', dueAt)])).toMatchObject({ held: 1, unarmed: true });
    expect(await runInDurableObject(stub, (_i, state) => state.storage.getAlarm())).toBe(dueAt);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.get('noted'))).toEqual(noted);
    expect(await rowOf(stub, 'later')).toEqual(row);
    expect(await faulty().seen(t)).toEqual(['written', 'unchanged']);
  });

  it('note-first: a confirm never stands in front of an older note still in flight', async () => {
    const t = ulid();
    const stub = stubIn(env.TENANT_DUE_NOTE_FIRST_WORK, t);
    const work = stub as unknown as TenantDueWorkDo;
    const later = Date.now() + 2 * H;
    await work.ensure(t, [item('later', later)]);

    // An earlier row arrives; its note is delayed before the index writes it.
    await faulty().fault(t, 'hold-before');
    const handoff = work.ensure(t, [item('early', later - H)]);
    await until(() => faulty().isHeld(t));
    // The early row goes again (a directory read finds it gone), so the object's earliest is back where
    // the index last took it. The re-check must still write, because the delayed note is newer than that.
    await runInDurableObject(stub, (_i, state) => state.storage.delete('row:tenant:early'));
    expect(await work.recheck(t)).toMatchObject({ rows: 1, earliestAt: later });
    await faulty().release(t);
    await handoff;

    // The delayed note landed last, and the index still holds the object's earliest.
    expect((await faulty().row(t))?.earliestAt).toBe(later);
  });
});
