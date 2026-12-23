import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { roleDefinition } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { tenantDirectoryStub } from '../src/directory-objects.js';
import { insertOf, NOW, seed } from './directory-split-fixture.js';

/**
 * K-68 step 3e with D-78's rewind: a forced rewind of a tenant that is cut over takes the object's owed
 * ledger back to the point, while the directory skips every owed write numbered at or below the last one
 * it applied. A write the object makes after the rewind must reach the directory, never be skipped.
 *
 * workerd has no point-in-time recovery, so the restore is emulated as `pitr-emulation.ts` does it for a
 * scope: the storage's PITR calls are replaced on the live instance, the object's own `ctx.abort()`
 * restarts it for real, and the restarted object's ledger is then put back as it stood at the point.
 * The ledger is the part of the object's storage this suite is about; the rows are refilled by the
 * backfill, which has its own suite.
 */
const directoryNamed = (name: string) => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(name));
const directoryOf = () => directoryNamed(`rewind-owed-${ulid()}`);
type Directory = ReturnType<typeof directoryOf>;
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const NONE = { reserved: [], declared: [] };
const role = (key: string) => roleDefinition.parse({ key, permissions: ['tickets:read'], source: 'vertical' });
const audit = (tenantId: string, key: string) => ({
  id: ulid(), actor: 'staff:test', action: 'defineRole', tenantId, scopeId: null, vertical: null, before: null, after: { key }, at: NOW,
});
const ARMED = '__rewindOwedFloorArmed';
const REAL_ABORT = '__rewindOwedFloorRealAbort';
const OLD_DRAIN = '__rewindOwedFloorOldDrain';
const OLD_ANSWERED = '__rewindOwedFloorOldAnswered';

/** The backfill settled until it has nothing left to do (a restore or rewind asks it to fill again). */
async function filled(directory: Directory): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if ((await directory.settleDirectoryBackfill())?.length === 0) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the backfill did not finish');
}

/** A fresh comparison, settled until done: a flip on needs one the rewind has not made stale. */
async function compared(directory: Directory): Promise<void> {
  await runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
  });
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the comparison did not finish');
}

/** A tenant with one role, backfilled, compared and flipped on: its role writes go to its object first. */
async function cutOver(): Promise<{ directory: Directory; t: string }> {
  const directory = directoryOf();
  const t = await runInDurableObject(directory, (_i, state) => {
    const sql = state.storage.sql;
    const w = seed(sql);
    insertOf(sql, '_substrat_roles', { tenant_id: w.t, role_key: 'viewer', permissions: '["tickets:read"]', source: 'vertical', holder: 'person' });
    // A scope as a provision writes it: a restarted directory's schema pass backfills a row with none, and
    // a cut-over tenant's scopes are written in its object first.
    sql.exec(`UPDATE scopes SET slug = lower(scope_id), kind = 'scope', name = 'S' WHERE tenant_id = ?`, w.t);
    sql.exec(`DELETE FROM directory_mirror_outbox`);
    return w.t;
  });
  await filled(directory);
  await compared(directory);
  await directory.settleDirectoryMirror();
  const flipped = await directory.cutOverTenantDirectory(t, 'on', 'staff:test');
  if ('refused' in flipped) throw new Error(flipped.refused);
  return { directory, t };
}

const define = (directory: Directory, t: string, key: string) => directory.defineRoleOrRefusal(t, role(key), NONE, false, audit(t, key));
const rolesInDirectory = (directory: Directory, t: string) =>
  runInDurableObject(directory, (_i, state) =>
    state.storage.sql.exec(`SELECT role_key FROM _substrat_roles WHERE tenant_id = ? ORDER BY role_key`, t).toArray().map((r) => r.role_key),
  );
const appliedOf = (directory: Directory, t: string) =>
  runInDurableObject(directory, (_i, state) => Number(state.storage.sql.exec(`SELECT applied_seq FROM directory_mirror_cutover WHERE tenant_id = ?`, t).one().applied_seq));

/** The object's owed ledger as it stands now: what a bookmark taken now would restore. */
const ledgerOf = (t: string) =>
  runInDurableObject(tenantObject(t), (_i, state) => ({
    seq: state.storage.sql.exec(`SELECT seq FROM directory_mirror_owed_seq`).toArray().map((r) => r.seq),
    owed: state.storage.sql.exec(`SELECT seq, changes, audit, at FROM directory_mirror_owed ORDER BY seq`).toArray(),
  }));
type Ledger = Awaited<ReturnType<typeof ledgerOf>>;

/** Arm the object's next rewind to accept any point, and mark this instance so its restart can be seen. */
const armRewind = (t: string) =>
  runInDurableObject(tenantObject(t), (instance, state) => {
    Object.assign(state.storage, {
      getCurrentBookmark: async () => 'bm-now',
      getBookmarkForTime: async (at: number) => `bm-at-${at}`,
      onNextSessionRestoreBookmark: async () => 'bm-undo',
    });
    Object.assign(instance, { [ARMED]: true });
  });

/** Wait for the restart the rewind schedules, then make the ledger what it was at the point. */
async function landRewind(t: string, atPoint: Ledger): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const restarted = await runInDurableObject(tenantObject(t), (instance) => Reflect.get(instance, ARMED) !== true).catch(() => false);
    if (restarted) break;
    if (i === 99) throw new Error('the object never restarted after the rewind');
    await new Promise((r) => setTimeout(r, 25));
  }
  await runInDurableObject(tenantObject(t), (_i, state) => {
    const sql = state.storage.sql;
    sql.exec(`DELETE FROM directory_mirror_owed_seq`);
    sql.exec(`DELETE FROM directory_mirror_owed`);
    for (const seq of atPoint.seq) sql.exec(`INSERT INTO directory_mirror_owed_seq (id, seq) VALUES (1, ?)`, seq);
    for (const r of atPoint.owed) sql.exec(`INSERT INTO directory_mirror_owed (seq, changes, audit, at) VALUES (?, ?, ?, ?)`, r.seq, r.changes, r.audit, r.at);
  });
}

/** A forced rewind through the directory's staff door, landed at `atPoint`. */
async function rewound(directory: Directory, t: string, atPoint: Ledger) {
  await armRewind(t);
  const out = await directory.rewindDirectoryObject(t, { at: new Date(Date.now() - 60_000).toISOString(), force: true }, 'staff:test');
  if ('refused' in out) throw new Error(out.refused);
  await landRewind(t, atPoint);
  return out;
}

describe('a forced rewind of a cut-over tenant and the owed ledger (K-68 step 3e, D-78)', () => {
  it('a write the object makes after the rewind reaches the directory, though its ledger went back below what the directory applied', async () => {
    const { directory, t } = await cutOver();
    const atPoint = await ledgerOf(t);
    for (const key of ['a', 'b', 'c']) await define(directory, t, key);
    expect(await appliedOf(directory, t)).toBe(3);

    expect(await rewound(directory, t, atPoint)).toMatchObject({ owedLost: 0 });
    await define(directory, t, 'd');
    expect(await rolesInDirectory(directory, t)).toEqual(['a', 'b', 'c', 'd', 'viewer']);
    expect(await appliedOf(directory, t)).toBeGreaterThan(3);

    // A second rewind to the same point: its ledger is back below the floor the first one set, and above
    // it is where the next write is numbered again.
    expect(await rewound(directory, t, atPoint)).toMatchObject({ owedLost: 0 });
    await define(directory, t, 'e');
    expect(await rolesInDirectory(directory, t)).toEqual(['a', 'b', 'c', 'd', 'e', 'viewer']);
  });

  it('a write still owed when the rewind is armed is lost and counted; the next one is not lost', async () => {
    const { directory, t } = await cutOver();
    for (const key of ['a', 'b']) await define(directory, t, key);
    const atPoint = await ledgerOf(t);
    // The object committed; the directory never heard back (an eviction between the two), so it is owed.
    await tenantObject(t).defineRoleFirst(`tenant:${t}`, 'global', {
      version: 1_000_000, tenantId: t, role: role('owed'), reservation: NONE, seatedInScopes: false, audit: { ...audit(t, 'owed'), before: null },
    });
    expect(await appliedOf(directory, t)).toBe(2);

    expect(await rewound(directory, t, atPoint)).toMatchObject({ owedLost: 1 });
    await define(directory, t, 'c');
    expect(await rolesInDirectory(directory, t)).toEqual(['a', 'b', 'c', 'viewer']);
    expect(await appliedOf(directory, t)).toBeGreaterThan(3);
  });

  it('the rewound instance refuses a first write until its restart, and a reset directory still numbers above what it applied', async () => {
    const { directory, t } = await cutOver();
    for (const key of ['a', 'b']) await define(directory, t, key);
    const atPoint = await ledgerOf(t);
    // The restart held back: the instance the rewind armed keeps serving for a while.
    await runInDurableObject(tenantObject(t), (instance, state) => {
      Object.assign(instance, { [REAL_ABORT]: state.abort.bind(state) });
      Object.assign(state, { abort: () => undefined });
    });
    await armRewind(t);
    const out = await directory.rewindDirectoryObject(t, { at: new Date(Date.now() - 60_000).toISOString(), force: true }, 'staff:test');
    expect(out).toMatchObject({ owedLost: 0 });
    // Refused, never taken: the restore would take its ledger entry back.
    await expect(() => define(directory, t, 'refused')).rejects.toThrow(/was rewound/);
    // Nor does it answer what it owes: that answer is from the storage the restore replaces.
    await expect(() => tenantObject(t).owedAfter(`tenant:${t}`, 'global', 0)).rejects.toThrow(/owed read is refused/);
    const ledger = await ledgerOf(t);
    expect(ledger.seq).toEqual([2]);

    // The directory resets before the object restarts: the floor the rewind set is gone with it, and the
    // mark it applied is what the next write is numbered above.
    const name = await runInDurableObject(directory, (_i, state) => state.id.name!);
    await runInDurableObject(directory, (_i, state) => state.abort()).catch(() => undefined);
    const reset = directoryNamed(name);
    await runInDurableObject(tenantObject(t), (instance) => (Reflect.get(instance, REAL_ABORT) as () => void)()).catch(() => undefined);
    await landRewind(t, atPoint);
    await define(reset, t, 'c');
    expect(await rolesInDirectory(reset, t)).toEqual(['a', 'b', 'c', 'viewer']);
  });

  it('a rewind whose reply is lost does not let a drain answer from before it skip the next write', async () => {
    const { directory, t } = await cutOver();
    for (const key of ['a', 'b']) await define(directory, t, key);
    const atPoint = await ledgerOf(t);
    await tenantObject(t).defineRoleFirst(`tenant:${t}`, 'global', {
      version: 1_000_000, tenantId: t, role: role('owed'), reservation: NONE, seatedInScopes: false, audit: { ...audit(t, 'owed'), before: null },
    });

    // A drain reads what the object owes (seq 3), and its answer is held on the way back.
    await runInDurableObject(directory, (instance) => {
      const sender = (Reflect.get(instance, 'directoryCutover') as { options: { sender: Record<string, (...a: unknown[]) => Promise<unknown>> } }).options.sender;
      const owedAfter = sender.owedAfter!;
      let gate!: () => void;
      const opened = new Promise<void>((r) => (gate = r));
      sender.owedAfter = async (...a) => {
        sender.owedAfter = owedAfter;
        const answer = await owedAfter(...a);
        Object.assign(instance, { [OLD_ANSWERED]: true });
        await opened;
        return answer;
      };
      // The held answer lands once the next write has committed in the restarted object, before its own drain.
      const defineRoleFirst = sender.defineRoleFirst!;
      sender.defineRoleFirst = async (...a) => {
        const out = await defineRoleFirst(...a);
        sender.defineRoleFirst = defineRoleFirst;
        gate();
        await Reflect.get(instance, OLD_DRAIN);
        return out;
      };
      const cut = Reflect.get(instance, 'directoryCutover') as { drain(t: string): Promise<boolean> };
      Object.assign(instance, { [OLD_DRAIN]: cut.drain(t).catch((e: unknown) => e) });
    });
    for (let i = 0; !(await runInDurableObject(directory, (instance) => Reflect.get(instance, OLD_ANSWERED) === true)); i++) {
      if (i === 100) throw new Error('the drain never read the object');
      await new Promise((r) => setTimeout(r, 10));
    }

    // The object arms the rewind; its reply never reaches the directory.
    await armRewind(t);
    // RPC reads a method off the class, so the class's is replaced for this one instance, and put back.
    const restore = await runInDurableObject(tenantObject(t), (instance) => {
      const proto = Object.getPrototypeOf(instance) as { rewind(this: object, ...a: unknown[]): Promise<unknown> };
      const own = Object.getOwnPropertyDescriptor(proto, 'rewind');
      const rewind = proto.rewind;
      Object.defineProperty(proto, 'rewind', {
        configurable: true,
        writable: true,
        value: async function (this: object, ...a: unknown[]) {
          const out = await rewind.apply(this, a);
          if (this === instance) throw new Error('the reply was lost');
          return out;
        },
      });
      return () => (own ? Object.defineProperty(proto, 'rewind', own) : delete (proto as { rewind?: unknown }).rewind);
    });
    try {
      await expect(() => directory.rewindDirectoryObject(t, { at: new Date(Date.now() - 60_000).toISOString(), force: true }, 'staff:test')).rejects.toThrow(/reply was lost/);
    } finally {
      restore();
    }
    // The object armed, so the refill an answered rewind asks is asked all the same.
    const refill = await runInDurableObject(directory, (_i, state) =>
      state.storage.sql.exec(`SELECT filled_at FROM directory_mirror_fill WHERE owner = ?`, `tenant:${t}`).one().filled_at,
    );
    expect(refill).toBeNull();
    await landRewind(t, atPoint);

    await define(directory, t, 'c');
    // The held answer is from the storage the restore replaced: dropped, as the write it carried was lost.
    expect(await rolesInDirectory(directory, t)).toEqual(['a', 'b', 'c', 'viewer']);
  });

  it('a tenant that is not cut over is rewound as before, and numbers above what was applied when flipped on again', async () => {
    const { directory, t } = await cutOver();
    for (const key of ['a', 'b']) await define(directory, t, key);
    const atPoint = await ledgerOf(t);
    const off = await directory.cutOverTenantDirectory(t, 'off', 'staff:test');
    expect(off).toMatchObject({ row: { state: 'off', appliedSeq: 2 } });

    const out = await rewound(directory, t, atPoint);
    expect(out).not.toHaveProperty('owedLost');
    expect(out).not.toHaveProperty('ledger');
    await filled(directory);
    await compared(directory);
    expect(await directory.cutOverTenantDirectory(t, 'on', 'staff:test')).toMatchObject({ row: { state: 'on' } });
    await define(directory, t, 'c');
    expect(await rolesInDirectory(directory, t)).toEqual(['a', 'b', 'c', 'viewer']);
  });
});
