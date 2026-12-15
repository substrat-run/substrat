import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it } from 'vitest';
import { tenantOwnerOf, ulid } from '@substrat-run/kernel';
import { DirectoryCutover, directoryCutoverFor, rewindRegistryFenced, type CutoverSender, type DirectoryCutoverOptions, type CutoverWant, type RewindableRegistry } from '../src/directory-cutover.js';
import { DIRECTORY_OBJECT_REWIND_REFUSED } from '../src/directory-object-rewind.js';
import { durableCutoverSender, registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { seed } from './directory-split-fixture.js';

/**
 * K-68 step 3e with the registry deciding each flip (`DIRECTORY_CUTOVER_AUTHORITY=registry`,
 * `directory-cutover.ts`): a flip is asked of the registry first, as the tenant's want, and the directory
 * adopts it through the same gate, at the call and from its alarm, settling what came of it back in the
 * registry. `REGISTRY_CUTOVER_CONTROL_PLANE` is `BACKFILL_CONTROL_PLANE` with that setting.
 */
const registry = () => registryStub(env.DIRECTORY_REGISTRY);
const made: ReturnType<typeof env.REGISTRY_CUTOVER_CONTROL_PLANE.get>[] = [];
const decidingDirectory = () => {
  const directory = env.REGISTRY_CUTOVER_CONTROL_PLANE.get(env.REGISTRY_CUTOVER_CONTROL_PLANE.idFromName(`authority-${ulid()}`));
  made.push(directory);
  return directory;
};
type Directory = ReturnType<typeof decidingDirectory>;
const AT = '2026-12-07T00:00:00.000Z';

/** A world whose tenant `t` was backfilled and compared clean, so a flip on passes the gate. */
async function compared(directory: Directory): Promise<string> {
  const t = await runInDurableObject(directory, (_i, s) => {
    const w = seed(s.storage.sql);
    s.storage.sql.exec(`DELETE FROM directory_mirror_outbox`);
    return w.t;
  });
  await directory.settleDirectoryBackfill();
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await directory.settleDirectoryMirror();
  return t;
}

const wantOf = async (t: string) => (await registry().tenantCutover(t))?.want ?? null;
const flagsOf = async (directory: Directory, t: string) => ((await directory.directoryCutoverStatus({ tenantId: t })) as { tenants: unknown[] }).tenants;

/** The verdict the directory recorded on the tenant's last want it decided, and whether the registry took it. */
const adoptionOf = (directory: Directory, t: string) =>
  runInDurableObject(directory, (_i, s) =>
    s.storage.sql.exec(`SELECT seq, refusal, delivered_at IS NOT NULL AS delivered FROM directory_mirror_cutover_adoptions WHERE tenant_id = ?`, t).toArray(),
  );

/**
 * A rewind of the registry alone (D-78) back to `want` still pending, as the directory's rewind door
 * leaves it: the registry's row as it was, and the directory told (the PITR restore itself needs the
 * production plane).
 */
type RestoredWant = { tenantId: string; to: 'on' | 'off'; seq: number; at: string };
const restoreRegistryTo = (want: RestoredWant) =>
  runInDurableObject(registry(), (_i, s) =>
    s.storage.sql.exec(
      `UPDATE directory_tenant_cutover SET wanted = ?, wanted_seq = ?, wanted_at = ?, settled_seq = ?, refusal = NULL WHERE tenant_id = ?`,
      want.to, want.seq, want.at, want.seq - 1, want.tenantId,
    ),
  );
async function rewindRegistryTo(directory: Directory, want: RestoredWant): Promise<void> {
  await restoreRegistryTo(want);
  await runInDurableObject(directory, (instance) => (instance as unknown as { directoryCutover: DirectoryCutover }).directoryCutover.registryRewound());
}

/**
 * The directory's own cut-over, rebuilt over a sender the test reshapes (and any option it sets), run in
 * the directory's storage: how a test holds an object's answer back or loses the registry's reply.
 */
const withSender = <T>(
  directory: Directory,
  reshape: (base: CutoverSender, state: DurableObjectState) => Partial<CutoverSender>,
  fn: (cutover: DirectoryCutover, state: DurableObjectState) => Promise<T>,
  options: Partial<DirectoryCutoverOptions> = {},
): Promise<T> =>
  runInDurableObject(directory, async (instance, state) => {
    const own = (instance as unknown as { directoryCutover: DirectoryCutover }).directoryCutover;
    const base = durableCutoverSender(env)!;
    return fn(new DirectoryCutover({ ...own.options, ...options, sender: { ...base, ...reshape(base, state) } }), state);
  });

describe('directory cut-over decided by the registry (K-68 step 3e)', () => {
  // A flip asked of the registry arms its directory's alarm, whose pass reads EVERY tenant's pending wants
  // from the one registry: left armed, it would settle a later test's wants under it.
  afterEach(async () => {
    for (const directory of made.splice(0)) await runInDurableObject(directory, (_i, s) => s.storage.deleteAlarm());
  });

  it('asks the registry first and adopts its want, on and then off, the two agreeing after each', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);

    expect(await directory.cutOverTenantDirectory(t, 'on', 'staff:test')).toMatchObject({ row: { state: 'on', recorded: true, changedBy: 'staff:test' } });
    expect(await registry().tenantCutover(t)).toMatchObject({ state: 'on', want: { to: 'on', seq: 1, by: 'staff:test', outcome: 'adopted', refusal: null } });
    expect(await directory.directoryTenantCutoverParity(t)).toMatchObject({ standing: 'parity', verdict: 'agrees' });
    expect(await directory.directoryCutoverStatus({ tenantId: t })).toMatchObject({ authority: 'registry', tenants: [{ state: 'on' }] });

    expect(await directory.cutOverTenantDirectory(t, 'off', 'staff:test')).toMatchObject({ row: { state: 'off', recorded: true } });
    expect(await registry().tenantCutover(t)).toMatchObject({ state: 'off', want: { to: 'off', seq: 2, outcome: 'adopted' } });
    expect(await directory.directoryTenantCutoverParity(t)).toMatchObject({ standing: 'parity', verdict: 'agrees' });
  });

  it('settles a want the gate refuses as refused in the registry, does not adopt it again, and adopts the next want', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    const parked = (sql: string) =>
      runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, t, 'global'), (_i, s) =>
        s.storage.sql.exec(sql, ...(sql.startsWith('INSERT') ? ['_substrat_roles', 'fixture', 1, '{}', 'cannot apply yet', AT] : [])),
      );
    await parked('INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, ?, ?, ?, ?)');

    expect(await directory.cutOverTenantDirectory(t, 'on', 'staff:test')).toEqual({ refused: expect.stringContaining('parked change') });
    // A want of a tenant never flipped: a record with no flip, and the gate's reason on it.
    expect(await registry().tenantCutover(t)).toMatchObject({ state: 'off', sinceVersion: 0, want: { to: 'on', seq: 1, outcome: 'refused', refusal: expect.stringContaining('parked change') } });
    expect(await directory.directoryTenantCutoverParity(t)).toMatchObject({ standing: 'drift', verdict: 'refused', directory: null });

    // The alarm leaves a refused want alone: nothing flipped, the want unchanged.
    await directory.settleDirectoryCutover();
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'refused' });
    expect(await directory.directoryCutoverStatus({ tenantId: t })).toMatchObject({ tenants: [] });

    // Asked again once the object holds nothing parked: a new want, adopted.
    await parked('DELETE FROM directory_mirror_parked');
    expect(await directory.cutOverTenantDirectory(t, 'on', 'staff:test')).toMatchObject({ row: { state: 'on' } });
    expect(await wantOf(t)).toMatchObject({ seq: 2, outcome: 'adopted', refusal: null });
  });

  it('adopts from its alarm a want the registry holds, which a directory deciding for itself leaves pending', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    expect(await registry().wantTenantCutover({ tenantId: t, to: 'on', at: AT, by: 'staff:test' })).toMatchObject({ seq: 1, outcome: 'pending' });
    expect(await directory.directoryTenantCutoverParity(t)).toMatchObject({ standing: 'adopting', verdict: 'pending' });

    // The default (the directory decides) reads no want: as with the setting turned back off mid-adoption.
    const self = env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`authority-self-${ulid()}`));
    await self.settleDirectoryCutover();
    expect(await wantOf(t)).toMatchObject({ outcome: 'pending' });

    await directory.settleDirectoryCutover();
    expect(await directory.directoryCutoverStatus({ tenantId: t })).toMatchObject({ tenants: [{ state: 'on', recorded: true, changedBy: 'staff:test' }] });
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'adopted' });
    expect(await directory.directoryTenantCutoverParity(t)).toMatchObject({ standing: 'parity', verdict: 'agrees' });
  });
  it("applies only a tenant's newest want: an older on still waiting on its object writes nothing once a newer off is asked", async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    let entered!: () => void;
    const inObject = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const [on, off] = await withSender(
      directory,
      (base) => ({ parked: async (owner) => (entered(), await held, base.parked(owner)) }),
      async (cutover) => {
        const on = cutover.cutOver(t, 'on', 'staff:a');
        await inObject;
        // The off is asked, and queued behind the on, while the on waits on its object.
        const off = cutover.cutOver(t, 'off', 'staff:b');
        // Held until the directory itself knows want 2 (the registry holding it is not enough); never released before.
        const known = () => (cutover as unknown as { newestWant: Map<string, { seq: number }> }).newestWant.get(t)?.seq;
        for (let i = 0; i < 400 && known() !== 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
        if (known() !== 2) throw new Error('the directory never learned of the newer want');
        release();
        return Promise.all([on, off]);
      },
    );
    // The on found a newer want where it would have written the flag, and wrote nothing: no flag, ever.
    expect([on.state, off.state]).toEqual(['off', 'off']);
    expect(await flagsOf(directory, t)).toEqual([]);
    expect(await wantOf(t)).toMatchObject({ seq: 2, to: 'off', by: 'staff:b', outcome: 'adopted' });
  });

  it("knows every want on a page before adopting any: an older on still waiting on its object writes nothing when the newer off comes later on the page", async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    const x = ulid();
    let entered!: () => void;
    const inObject = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let settling!: () => void;
    const xSettling = new Promise<void>((resolve) => (settling = resolve));
    let releaseX!: () => void;
    const xHeld = new Promise<void>((resolve) => (releaseX = resolve));
    const on = await withSender(
      directory,
      (base) => ({
        parked: async (owner) => (owner === tenantOwnerOf(t) ? (entered(), await held) : undefined, base.parked(owner)),
        // The page holds another tenant's want first, then this tenant's newer off.
        pendingWants: async (limit, after) => {
          const page = await base.pendingWants(limit, after);
          return { ...page, wants: page.wants.filter((w) => w.tenantId === x || w.tenantId === t) };
        },
        settleWant: async (tenantId, seq, at, refusal) => {
          if (tenantId === x) (settling(), await xHeld);
          return base.settleWant(tenantId, seq, at, refusal);
        },
      }),
      async (cutover) => {
        const on = cutover.cutOver(t, 'on', 'staff:a');
        await inObject;
        // The registry commits the tenant's newer off, its reply lost: only the page tells the directory of it.
        await registry().wantTenantCutover({ tenantId: x, to: 'off', at: AT, by: 'staff:x' });
        await registry().wantTenantCutover({ tenantId: t, to: 'off', at: new Date().toISOString(), by: 'staff:b' });
        const pass = cutover.retry();
        // The pass is held on the other tenant's want, ahead of the off on its page, when the on resumes.
        await xSettling;
        release();
        const row = await on;
        releaseX();
        await pass;
        return row;
      },
    );
    expect(on.state).toBe('off');
    expect(await flagsOf(directory, t)).toEqual([]);
    expect(await wantOf(t)).toMatchObject({ seq: 2, to: 'off', by: 'staff:b', outcome: 'adopted' });
  });

  it('reads no want while the cut-over switch is off, though a tenant still on keeps the cut-over installed to drain it', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    await directory.cutOverTenantDirectory(t, 'on', 'staff:test');
    const reads = await runInDurableObject(directory, (instance) => {
      const own = (instance as unknown as { directoryCutover: DirectoryCutover }).directoryCutover;
      const switchedOffEnv = { DIRECTORY_CUTOVER: 'off', DIRECTORY_CUTOVER_AUTHORITY: 'registry' };
      const { sql, transaction, verify, recordAdmin, applyCarried, armRetry } = own.options;
      const off = directoryCutoverFor(switchedOffEnv, own.options.sender, { sql, transaction, mirror: null, verify, recordAdmin, applyCarried, armRetry });
      return { switchedOff: off?.readsWants(), status: off?.status().authority, deciding: own.readsWants() };
    });
    expect(reads).toEqual({ switchedOff: false, status: 'directory', deciding: true });
  });

  it('keeps the verdict of a want the staff call settled while the alarm held a copy of it queued', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    let entered!: () => void;
    const inObject = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let read!: () => void;
    const alarmRead = new Promise<void>((resolve) => (read = resolve));
    let asked = 0;
    const [staff] = await withSender(
      directory,
      (base) => ({
        // The first answer holds a parked change (after the alarm has read the want); later ones hold none.
        parked: async () => (asked++ === 0 ? (entered(), await held, 1) : 0),
        pendingWants: async (limit, after) => {
          const page = await base.pendingWants(limit, after);
          read();
          return page;
        },
      }),
      async (cutover) => {
        const staff = cutover.cutOver(t, 'on', 'staff:test').then(() => 'flipped', (err: Error) => err.message);
        await inObject;
        const alarm = cutover.retry();
        await alarmRead;
        await new Promise((resolve) => setTimeout(resolve, 5));
        release();
        return Promise.all([staff, alarm]);
      },
    );
    // Refused once, and only once: the alarm's copy, which would now pass the gate, keeps that verdict.
    expect(staff).toContain('parked change');
    expect(asked).toBe(1);
    expect(await flagsOf(directory, t)).toEqual([]);
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'refused' });
  });

  it('keeps a refusal decided but not delivered across a restart, and delivers it without asking the gate again', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    let asked = 0;
    let sends = 0;
    const reshape = (base: CutoverSender): Partial<CutoverSender> => ({
      // Refused the first time it is asked; the gate clears after that.
      parked: async () => (asked++ === 0 ? 1 : 0),
      // The registry is unreachable for the first settle.
      settleWant: async (...args) => (sends++ === 0 ? Promise.reject(new Error('the registry did not answer')) : base.settleWant(...args)),
    });
    await expect(() => withSender(directory, reshape, (cutover) => cutover.cutOver(t, 'on', 'staff:test'))).rejects.toThrow(/parked change/);
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'pending' });

    // A new instance (the directory restarted) adopts the pending want from its alarm: it sends the
    // refusal it kept, and asks the gate nothing, though the gate would now let the flip through.
    await withSender(directory, reshape, (cutover) => cutover.retry());
    expect(asked).toBe(1);
    expect(await flagsOf(directory, t)).toEqual([]);
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'refused', refusal: expect.stringContaining('parked change') });
    expect(await adoptionOf(directory, t)).toEqual([{ seq: 1, refusal: expect.stringContaining('parked change'), delivered: 1 }]);
  });

  it("orders a tenant's wants across a restart by the verdict it recorded: an older want read late is not applied", async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    await directory.cutOverTenantDirectory(t, 'on', 'staff:first');
    const first = (await wantOf(t))!;
    await directory.cutOverTenantDirectory(t, 'off', 'staff:second');
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'off' }]);

    // A new instance (the directory restarted between the two wants' adoptions and this read), handed the
    // first want late, as a registry read delayed past the second would: it knows nothing in memory.
    await withSender(directory, () => ({ pendingWants: async () => ({ wants: [{ ...first, outcome: 'pending' as const }] }) }), (cutover) => cutover.retry());
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'off' }]);
    expect(await wantOf(t)).toMatchObject({ seq: 2, to: 'off', outcome: 'adopted' });
  });

  it("arms its alarm before the registry records a want, so a want whose reply was lost is adopted by the alarm's pass", async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    await runInDurableObject(directory, (_i, s) => s.storage.deleteAlarm());
    let armedWhenAsked: number | null = null;
    await expect(() =>
      withSender(
        directory,
        (base, state) => ({
          want: async (input) => {
            // Armed before the registry is asked: a directory that stops after the commit still has its pass.
            armedWhenAsked = await state.storage.getAlarm();
            await base.want(input);
            return Promise.reject(new Error('the reply was lost'));
          },
        }),
        (cutover) => cutover.cutOver(t, 'on', 'staff:test'),
      ),
    ).rejects.toThrow(/the reply was lost/);
    expect(armedWhenAsked).not.toBeNull();
    // Committed in the registry, adopted by nothing yet; the alarm the directory armed adopts it.
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'pending' });
    expect(await runDurableObjectAlarm(directory)).toBe(true);
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'on' }]);
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'adopted' });
  });

  it('orders wants by when they were asked, so the first want after the registry was rewound alone is adopted', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    // Three wants, the directory adopting the third (on): it has seen this tenant's want 3.
    for (const [i, to] of (['on', 'off', 'on'] as const).entries()) await registry().wantTenantCutover({ tenantId: t, to, at: `2000-01-01T00:00:0${i}.000Z`, by: 'staff:test' });
    await directory.settleDirectoryCutover();
    expect(await wantOf(t)).toMatchObject({ seq: 3, outcome: 'adopted' });
    // The registry alone restored to after want 1 (D-78): its next want is numbered 2 again.
    await runInDurableObject(registry(), (_i, s) =>
      s.storage.sql.exec(`UPDATE directory_tenant_cutover SET wanted = 'on', wanted_seq = 1, settled_seq = 1, wanted_at = ? WHERE tenant_id = ?`, '2000-01-01T00:00:00.000Z', t),
    );

    expect(await directory.cutOverTenantDirectory(t, 'off', 'staff:after-rewind')).toMatchObject({ row: { state: 'off' } });
    expect(await wantOf(t)).toMatchObject({ seq: 2, to: 'off', by: 'staff:after-rewind', outcome: 'adopted' });
  });

  it('arms one more pass from the start when a paged walk ends, so a want that failed on an earlier page is tried again', async () => {
    const directory = decidingDirectory();
    const stuck = [`${ulid()}-a`, `${ulid()}-b`];
    for (const [i, id] of stuck.entries()) await registry().wantTenantCutover({ tenantId: id, to: 'on', at: `2000-01-01T00:00:0${i}.000Z`, by: 'staff:test' });
    let failing = true;
    await withSender(
      directory,
      (base) => ({ parked: async (owner) => (failing ? Promise.reject(new Error('the object did not answer')) : base.parked(owner)) }),
      async (cutover, state) => {
        await cutover.retry(); // a full page, both failing: a cursor, and a continuation armed
        await state.storage.deleteAlarm(); // the continuation fired
        await cutover.retry(); // nothing after the cursor: the walk ends
        expect(await state.storage.getAlarm()).not.toBeNull();
        failing = false;
        await cutover.retry(); // the pass that alarm runs, from the start
      },
      { wantPage: 2 },
    );
    for (const id of stuck) expect((await wantOf(id))?.outcome).not.toBe('pending');
  });

  it('delivers again, without asking the gate, its verdict on a want the registry was rewound to while it was pending', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    const parked = (sql: string) =>
      runInDurableObject(tenantDirectoryStub(env.TENANT_DIRECTORY, t, 'global'), (_i, s) =>
        s.storage.sql.exec(sql, ...(sql.startsWith('INSERT') ? ['_substrat_roles', 'fixture', 1, '{}', 'cannot apply yet', AT] : [])),
      );
    await parked('INSERT INTO directory_mirror_parked (tbl, row_key, version, change, error, parked_at) VALUES (?, ?, ?, ?, ?, ?)');
    await expect(directory.cutOverTenantDirectory(t, 'on', 'staff:test')).resolves.toEqual({ refused: expect.stringContaining('parked change') });
    const refused = (await wantOf(t))!;
    // The gate would let a flip through now; the registry goes back to the want before it was refused.
    await parked('DELETE FROM directory_mirror_parked');
    await rewindRegistryTo(directory, refused);
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'pending' });

    await directory.settleDirectoryCutover();
    expect(await wantOf(t)).toMatchObject({ seq: 1, outcome: 'refused', refusal: expect.stringContaining('parked change') });
    expect(await flagsOf(directory, t)).toEqual([]);
  });

  it('decides afresh an older want the registry was rewound to, and the two agree on the registry’s view', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    await directory.cutOverTenantDirectory(t, 'on', 'staff:first');
    const first = (await wantOf(t))!;
    await directory.cutOverTenantDirectory(t, 'off', 'staff:second');
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'off' }]);

    // Back to the first want (on) still pending: older than the last this directory read and decided.
    await rewindRegistryTo(directory, first);
    await directory.settleDirectoryCutover();
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'on' }]);
    expect(await wantOf(t)).toMatchObject({ seq: 1, to: 'on', outcome: 'adopted' });
    expect(await directory.directoryTenantCutoverParity(t)).toMatchObject({ standing: 'parity', verdict: 'agrees' });
  });

  it('moves the epoch and fences a registry rewound while the cut-over is uninstalled, so the restored want is decided afresh (#4126)', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    await directory.cutOverTenantDirectory(t, 'on', 'staff:first');
    const first = (await wantOf(t))!;
    await directory.cutOverTenantDirectory(t, 'off', 'staff:second');
    // The registry schedules its restore; the instance that answers after it is a new one.
    const restoring: RewindableRegistry = { rewindState: async () => ({ session: 'registry-before' }), rewind: async () => ({ rewindingTo: 'b', undo: 'u' }) };
    const uninstalled = await runInDurableObject(directory, async (instance) => {
      const own = (instance as unknown as { directoryCutover: DirectoryCutover }).directoryCutover;
      const { sql, transaction, verify, recordAdmin, applyCarried, armRetry } = own.options;
      // The switch off and no tenant on: the directory restarts with no cut-over built, and is rewound so.
      const off = directoryCutoverFor({ DIRECTORY_CUTOVER: 'off' }, own.options.sender, { sql, transaction, mirror: null, verify, recordAdmin, applyCarried, armRetry });
      await rewindRegistryFenced(restoring, off, { bookmark: 'b' }, own.options);
      return off;
    });
    expect(uninstalled).toBeNull();
    await restoreRegistryTo(first);

    // The switch on again: the directory restarts with the cut-over built, and its start pass reads the want.
    await withSender(directory, () => ({}), async (cutover) => {
      cutover.options.transaction(() => cutover.install());
      await cutover.retry();
    });
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'on' }]);
    expect(await wantOf(t)).toMatchObject({ seq: 1, to: 'on', outcome: 'adopted' });
  });

  it('flips nothing for a want still in flight when the registry is rewound to before it, and leaves nothing pending', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    let entered!: () => void;
    const inObject = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const row = await withSender(
      directory,
      (base) => ({ parked: async (owner) => (entered(), await held, base.parked(owner)) }),
      async (cutover) => {
        const on = cutover.cutOver(t, 'on', 'staff:test');
        await inObject;
        // While the on waits on its object, the registry goes back to before the want was written.
        await runInDurableObject(registry(), (_i, s) => s.storage.sql.exec(`DELETE FROM directory_tenant_cutover WHERE tenant_id = ?`, t));
        await cutover.registryRewound();
        release();
        const row = await on;
        await cutover.retry(); // the reconcile pass: the registry holds no want of this tenant
        return row;
      },
    );
    expect(row.state).toBe('off');
    expect(await flagsOf(directory, t)).toEqual([]);
    expect(await wantOf(t)).toBeNull();
    expect(await adoptionOf(directory, t)).toEqual([]);
  });

  it('adopts nothing the registry answers until the instance a rewind replaces has restarted', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    // A want the old registry still holds, and the rewind's answer naming the instance that holds it.
    const { session } = await registry().wantTenantCutover({ tenantId: t, to: 'on', at: AT, by: 'staff:test' });
    let restarted = false;
    const fresh = (want: CutoverWant): CutoverWant => (restarted ? { ...want, session: 'after-restart' } : want);
    await withSender(
      directory,
      (base) => ({
        pendingWants: async (limit, after) => {
          const page = await base.pendingWants(limit, after);
          return restarted ? { wants: page.wants.map(fresh), session: 'after-restart' } : page;
        },
        want: async (input) => fresh(await base.want(input)),
      }),
      async (cutover, state) => {
        await cutover.registryRewound(session);
        // Before the restore lands, the old instance answers both the pass and a staff call: neither adopts.
        await state.storage.deleteAlarm();
        await cutover.retry();
        expect(await state.storage.getAlarm()).not.toBeNull();
        await expect(cutover.cutOver(t, 'on', 'staff:during')).rejects.toThrow(/has not restarted yet/);
        // Read in the directory's own storage: its stub, made outside, does no I/O from inside the object.
        expect(state.storage.sql.exec(`SELECT state FROM directory_mirror_cutover WHERE tenant_id = ?`, t).toArray()).toEqual([]);
        expect(await wantOf(t)).toMatchObject({ outcome: 'pending' });

        restarted = true;
        await cutover.retry();
      },
    );
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'on' }]);
    expect(await wantOf(t)).toMatchObject({ outcome: 'adopted' });
  });

  it('fences the registry before it schedules a restore, so a lost reply cannot let an adoption under way cut a tenant over', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    let entered!: () => void;
    const inObject = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const walkOf = (state: DurableObjectState) => state.storage.sql.exec(`SELECT epoch, fenced FROM directory_mirror_cutover_walk`).toArray()[0] ?? { epoch: 0, fenced: null };
    const [row, before, asked, after] = await withSender(
      directory,
      (base) => ({ parked: async (owner) => (entered(), await held, base.parked(owner)) }),
      async (cutover, state) => {
        const on = cutover.cutOver(t, 'on', 'staff:test');
        await inObject;
        const before = walkOf(state);
        let asked: unknown;
        // A registry that schedules its restore and loses the reply; what the directory holds while the call is out.
        const lost: RewindableRegistry = {
          rewindState: async () => ({ session: 'registry-before' }),
          rewind: async () => ((asked = walkOf(state)), Promise.reject(new Error('the reply was lost'))),
        };
        await expect(() => rewindRegistryFenced(lost, cutover, { bookmark: 'b' }, cutover.options)).rejects.toThrow(/the reply was lost/);
        release();
        return [await on, before, asked, walkOf(state)] as const;
      },
    );
    expect(row.state).toBe('off');
    expect(await flagsOf(directory, t)).toEqual([]);
    // Fenced, in a new epoch, before the registry was asked, and still after its reply was lost.
    expect(asked).toEqual({ epoch: Number(before['epoch']) + 1, fenced: 'registry-before' });
    expect(after).toEqual(asked);
  });

  it('leaves no fence and no claim when the pass cannot be armed before the registry is asked, so a later rewind proceeds', async () => {
    const directory = decidingDirectory();
    let asked = 0;
    const registryNow: RewindableRegistry = {
      rewindState: async () => ({ session: 'registry-now' }),
      rewind: async () => {
        asked++;
        return { rewindingTo: 'b', undo: 'u' };
      },
    };
    const walk = (state: DurableObjectState) => state.storage.sql.exec(`SELECT fenced, rewinding FROM directory_mirror_cutover_walk`).toArray()[0] ?? null;
    const unarmed = await withSender(directory, () => ({}), async (cutover, state) => {
      await expect(() => rewindRegistryFenced(registryNow, cutover, { bookmark: 'b' }, cutover.options)).rejects.toThrow(/the alarm could not be set/);
      return walk(state);
    }, { armRetry: async () => Promise.reject(new Error('the alarm could not be set')) });
    expect([unarmed?.['fenced'] ?? null, unarmed?.['rewinding'] ?? null]).toEqual([null, null]);
    expect(asked).toBe(0);
    // The next rewind of that very instance is not refused as one in progress: it proceeds, and fences.
    const fenced = await withSender(directory, () => ({}), async (cutover, state) => {
      await rewindRegistryFenced(registryNow, cutover, { bookmark: 'b' }, cutover.options);
      return walk(state);
    });
    expect(asked).toBe(1);
    expect(fenced).toEqual({ fenced: 'registry-now', rewinding: 'registry-now' });
  });

  it('takes the fence off only a rewind the registry refused, which proves no restore was scheduled', async () => {
    const directory = decidingDirectory();
    const cases = [
      { failure: new Error(`${DIRECTORY_OBJECT_REWIND_REFUSED}not a bookmark`), fenced: null },
      // The call may still be running, and schedule the restore after this answer: the fence stands.
      { failure: new Error('the call did not answer'), fenced: 'registry-now' },
    ];
    for (const { failure, fenced } of cases) {
      const failing: RewindableRegistry = { rewindState: async () => ({ session: 'registry-now' }), rewind: async () => Promise.reject(failure) };
      const after = await withSender(directory, () => ({}), async (cutover, state) => {
        await expect(() => rewindRegistryFenced(failing, cutover, { bookmark: 'b' }, cutover.options)).rejects.toThrow(failure.message);
        return state.storage.sql.exec(`SELECT fenced FROM directory_mirror_cutover_walk`).one().fenced;
      });
      expect(after).toBe(fenced);
    }
  });

  it('refuses a second rewind of the registry while one is in progress, so neither can take the other’s fence off', async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    let entered!: () => void;
    const inObject = new Promise<void>((resolve) => (entered = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let schedule!: (rewound: { rewindingTo: string; undo: string }) => void;
    const first: RewindableRegistry = {
      rewindState: async () => ({ session: 'registry-before' }),
      rewind: () => new Promise((resolve) => (schedule = resolve)),
    };
    const [row, walk] = await withSender(
      directory,
      (base) => ({ parked: async (owner) => (entered(), await held, base.parked(owner)) }),
      async (cutover, state) => {
        const on = cutover.cutOver(t, 'on', 'staff:test');
        await inObject;
        const a = rewindRegistryFenced(first, cutover, { bookmark: 'a' }, cutover.options);
        while (!schedule) await new Promise((resolve) => setTimeout(resolve, 1));
        // The second, while the first's call is out: refused, and the first's fence is untouched.
        await expect(() => rewindRegistryFenced(first, cutover, { bookmark: 'b' }, cutover.options)).rejects.toThrow(/already in progress/);
        schedule({ rewindingTo: 'a', undo: 'u' });
        await a;
        release();
        return [await on, state.storage.sql.exec(`SELECT fenced, rewinding FROM directory_mirror_cutover_walk`).one()] as const;
      },
    );
    expect(walk).toEqual({ fenced: 'registry-before', rewinding: 'registry-before' });
    expect(row.state).toBe('off');
    expect(await flagsOf(directory, t)).toEqual([]);
  });

  it("walks the registry's pending wants a page at a time from where it stopped, so wants that keep failing do not hide the rest", async () => {
    const directory = decidingDirectory();
    const t = await compared(directory);
    // The oldest wants of all: two whose objects never answer, then the tenant's own.
    const stuck = [`${ulid()}-a`, `${ulid()}-b`];
    for (const [i, id] of stuck.entries()) await registry().wantTenantCutover({ tenantId: id, to: 'on', at: `2000-01-01T00:00:0${i}.000Z`, by: 'staff:test' });
    await registry().wantTenantCutover({ tenantId: t, to: 'on', at: '2000-01-01T00:00:05.000Z', by: 'staff:test' });
    const failing = new Set(stuck.map(tenantOwnerOf));
    await withSender(
      directory,
      (base) => ({ parked: async (owner) => (failing.has(owner) ? Promise.reject(new Error('the object did not answer')) : base.parked(owner)) }),
      async (cutover) => {
        // A full page of the two that fail: neither is adopted, and the next pass starts after them.
        await cutover.retry();
        expect(await wantOf(t)).toMatchObject({ outcome: 'pending' });
        await cutover.retry();
      },
      { wantPage: 2 },
    );
    expect(await flagsOf(directory, t)).toMatchObject([{ state: 'on' }]);
    expect(await wantOf(t)).toMatchObject({ outcome: 'adopted' });
    for (const id of stuck) expect(await wantOf(id)).toMatchObject({ outcome: 'pending' });
  });
});
