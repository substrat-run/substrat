import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { DirectoryVerify } from '../src/directory-mirror-verify.js';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { insertOf, seed, type World } from './directory-split-fixture.js';

/**
 * K-68 (directory split), step 3d: the comparison of the directory with the split's objects
 * (`directory-mirror-verify.ts`). Off by default; `BACKFILL_CONTROL_PLANE` has it on beside the
 * dual-write and the backfill, so a world is filled first and then compared.
 */
const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`verify-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const sqlIn = (stub: DurableObjectStub, sql: string, ...params: unknown[]) =>
  runInDurableObject(stub, (_i, state) => void state.storage.sql.exec(sql, ...params));

/** A filled world: seeded as rows from before the mirror, then backfilled. */
async function filled(extra?: (sql: SqlStorage, world: World) => void): Promise<{ directory: Directory; world: World }> {
  const directory = directoryOf();
  const world = await runInDurableObject(directory, (_i, state) => {
    const w = seed(state.storage.sql);
    extra?.(state.storage.sql, w);
    return w;
  });
  await directory.settleDirectoryBackfill();
  // A comparison the directory's own alarm started while the fill ran saw it half done: start afresh. And from
  // here only the case runs a pass: an alarm already running when this clears it still reaches the mirror's
  // retry afterwards, which would mark a pass due and start one the case then counts or resumes from. So the
  // retry keeps its flush and marks nothing, and no pass is left due.
  await runInDurableObject(directory, async (instance, state) => {
    await state.storage.deleteAlarm();
    const mirror = (instance as unknown as Internals).directoryMirror;
    await mirror.own(async () => {
      for (const slot of mirror.runners) slot.due = false;
      mirror.retry = () => {
        mirror.retryAfter = 0;
        mirror.kick();
      };
      state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
      state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
    });
  });
  return { directory, world };
}

type VerifyOptions = ConstructorParameters<typeof DirectoryVerify>[0];
type Internals = {
  directoryVerify: { options: VerifyOptions };
  directoryMirror: { own<T>(fn: () => Promise<T>): Promise<T>; runners: { due: boolean }[]; retry(): void; retryAfter: number; kick(): void };
};

/**
 * One pass of a comparison built on the directory's own storage and sender, with other limits or another
 * `quiet`. Its alarm is cleared and the pass runs under the mirror's lock, so the directory's own
 * comparison runs no pass in between: every page of the run is one these passes count.
 */
const passWith = (directory: Directory, over: Partial<VerifyOptions> | ((own: VerifyOptions) => Partial<VerifyOptions>)) =>
  runInDurableObject(directory, async (instance, state) => {
    await state.storage.deleteAlarm();
    const { directoryVerify, directoryMirror } = instance as unknown as Internals;
    const own = directoryVerify.options;
    const verify = new DirectoryVerify({ ...own, ...(typeof over === 'function' ? over(own) : over) });
    return directoryMirror.own(() => verify.pass());
  });
const LIMITS = { pageRows: 2, pagesPerPass: 5, pauseMs: 0, intervalMs: 3_600_000, entriesPerOwner: 200 };
const runDone = (directory: Directory) =>
  runInDurableObject(directory, (_i, state) => (state.storage.sql.exec(`SELECT phase FROM directory_mirror_verify_run`).toArray()[0] as { phase: string } | undefined)?.phase === 'done');
const forgetRun = (directory: Directory) =>
  runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
  });

type OwnerProgress = { owner: string; run: number; ord: number; after: string | null; tally: string; checked_at: string | null; result: string | null };
const progressOf = (directory: Directory) =>
  runInDurableObject(directory, (_i, state) => ({
    current: (state.storage.sql.exec(`SELECT current FROM directory_mirror_verify_run`).toArray()[0] as { current: string | null } | undefined)?.current ?? null,
    owners: state.storage.sql.exec(`SELECT owner, run, ord, after, tally, checked_at, result FROM directory_mirror_verify ORDER BY owner`).toArray() as unknown as OwnerProgress[],
  }));

async function reportOf(directory: Directory, owner: string) {
  const status = await directory.directoryVerifyStatus({ owner });
  if (!status.enabled) throw new Error('the comparison is off in BACKFILL_CONTROL_PLANE');
  return { status, owner: status.owners[0]! };
}

describe('directory verify (K-68 step 3d)', () => {
  it('is off unless switched on, even beside the dual-write', async () => {
    const mirror = env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`verify-off-${ulid()}`));
    expect(await mirror.directoryVerifyStatus()).toEqual({ enabled: false });
    expect(await mirror.settleDirectoryVerify()).toBeNull();
  });

  it('a filled tenant verifies: no difference on any table, and its routes built from its object equal the directory’s', async () => {
    const { directory, world } = await filled();
    await directory.settleDirectoryVerify();
    const { status, owner } = await reportOf(directory, `tenant:${world.t}`);
    expect(status).toMatchObject({ phase: 'done', run: 1, finishedAt: expect.any(String), lastFinishedAt: expect.any(String) });
    expect(owner).toMatchObject({
      checkedAt: expect.any(String),
      inProgress: null,
      result: { verified: true, filled: true, missing: 0, extra: 0, differs: 0, error: null, entries: { checked: 1, differ: 0, inFlight: false } },
    });
    expect(owner.result!.rows).toBeGreaterThan(10);
  });

  it('a tenant created after the backfill finished counts as filled only when it is younger than the mirror', async () => {
    const { directory } = await filled();
    // Both arrive after the run is done, through the dual-write alone. One was created after every mirrored
    // table was switched on; the other carries a creation time from before, so it may hold rows no object got.
    const [fresh, old] = [ulid(), ulid()];
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      const since = (sql.exec(`SELECT MAX(since) AS since FROM directory_mirror_tables`).one() as { since: string }).since;
      const after = new Date(Date.parse(since) + 1000).toISOString();
      insertOf(sql, 'tenants', { tenant_id: fresh, slug: `f-${fresh.toLowerCase()}`, name: 'F', status: 'active', created_at: after });
      insertOf(sql, 'tenants', { tenant_id: old, slug: `o-${old.toLowerCase()}`, name: 'O', status: 'active', created_at: '2020-01-01T00:00:00.000Z' });
      sql.exec(`INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'F', ?)`, ulid(), fresh, `o-${ulid().toLowerCase()}`, after);
    });
    await directory.settleDirectoryMirror();
    await directory.settleDirectoryVerify();
    expect((await reportOf(directory, `tenant:${fresh}`)).owner.result).toMatchObject({ verified: true, filled: true });
    expect((await reportOf(directory, `tenant:${old}`)).owner.result).toMatchObject({ verified: true, filled: false });
  });

  it('reports each difference by shape, and a key still in the outbox as in flight', async () => {
    const { directory, world } = await filled();
    const [lost, changed, queued] = world.orgs as [string, string, string];
    const object = tenantObject(world.t);
    await sqlIn(object, `DELETE FROM orgs WHERE org_id = ?`, lost);
    await sqlIn(object, `UPDATE orgs SET name = 'Drifted' WHERE org_id = ?`, changed);
    const stray = ulid();
    await sqlIn(object, `INSERT INTO orgs (org_id, tenant_id, slug, name, created_at) VALUES (?, ?, ?, 'Stray', '2026-11-29T00:00:00.000Z')`, stray, world.t, `o-${stray.toLowerCase()}`);
    // Written in the directory, not flushed yet: in flight, not a difference.
    await sqlIn(directory, `UPDATE orgs SET name = 'Pending' WHERE org_id = ?`, queued);
    // An owner an earlier run compared and this one does not (a tenant restored away since): history, not this run's count.
    await sqlIn(directory, `INSERT INTO directory_mirror_verify (owner, run, ord, tally, started_at, checked_at, result) VALUES ('tenant:gone', 0, 0, '{"rows":0}', ?, ?, '{"verified":false,"error":"stale"}')`, '2026-11-29T00:00:00.000Z', '2026-11-29T00:00:00.000Z');
    const log = vi.spyOn(console, 'log');
    await directory.settleDirectoryVerify();
    const lines = log.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('"directoryVerify":"run"'));
    log.mockRestore();
    // The run's own line says the same in counts, and names no tenant, owner or key.
    expect(lines).toHaveLength(1);
    // The registry is one object for the whole file, so it may differ beside the tenant.
    expect(JSON.parse(lines[0]!)).toMatchObject({ run: 1, tenants: 2, errored: 0, samples: { 'orgs missing': 1, 'orgs extra': 1, 'orgs differs': 1 } });
    for (const id of [world.t, world.other, lost, changed, stray]) expect(lines[0]).not.toContain(id);
    const { owner } = await reportOf(directory, `tenant:${world.t}`);
    expect(owner.result).toMatchObject({ verified: false, missing: 1, differs: 1, extra: 1, inFlight: 1, entries: null });
    expect(owner.result!.sample.map((d) => [d.kind, JSON.parse(d.key)[0]]).sort()).toEqual(
      [['differs', changed], ['extra', stray], ['missing', lost]].sort(),
    );
    // The other tenant is untouched and verifies.
    expect((await reportOf(directory, `tenant:${world.other}`)).owner.result).toMatchObject({ verified: true });
  });

  it('a tenant whose rows agree but whose route, fed from the objects, would not, does not verify', async () => {
    const version = ulid();
    const slug = `v-${version.toLowerCase()}`;
    const { directory, world } = await filled((sql, w) => {
      insertOf(sql, 'verticals', { slug });
      insertOf(sql, 'vertical_versions', { id: version, vertical_slug: slug, manifest_json: JSON.stringify({ outbound: ['a.test'] }) });
      sql.exec(`UPDATE scopes SET vertical_version_id = ?, status = 'active' WHERE scope_id = ?`, version, w.scope);
      sql.exec(`DELETE FROM directory_mirror_outbox`);
    });
    // The version's policy as the registry holds it has drifted; the tenant's own rows have not.
    await sqlIn(registryStub(env.DIRECTORY_REGISTRY), `UPDATE vertical_versions SET manifest_json = ? WHERE id = ?`, JSON.stringify({ outbound: ['b.test'] }), version);
    await directory.settleDirectoryVerify();
    const { owner } = await reportOf(directory, `tenant:${world.t}`);
    expect(owner.result).toMatchObject({
      verified: false, missing: 0, extra: 0, differs: 0, entries: { checked: 1, differ: 1, sample: [`h:${world.hostname}`] },
    });
  });

  describe('its own bookkeeping: an owner’s progress is written when it finishes or when a pass ends, never per page', () => {
    const resultsOf = (owners: OwnerProgress[]) =>
      Object.fromEntries(owners.map((o) => {
        const r = JSON.parse(o.result ?? 'null') as { rows: number; missing: number; verified: boolean } | null;
        return [o.owner, r && { rows: r.rows, missing: r.missing, verified: r.verified }];
      }));

    it('a run spanning many passes finds what one pass finds, records each result in the pass its last page is read, and writes 3 rows an owner plus 1 a pass', async () => {
      const { directory, world } = await filled();
      // A difference, so the result that must land on time carries one.
      await sqlIn(tenantObject(world.t), `DELETE FROM orgs WHERE org_id = ?`, world.orgs[0]);

      // The oracle: the whole run in one pass. No pass boundary falls inside an owner, so each writes its
      // finish alone: its progress and its result, and the run's `current` cleared.
      const one = await passWith(directory, { limits: { ...LIMITS, pagesPerPass: 100_000 } });
      expect(await runDone(directory)).toBe(true);
      const oracle = await progressOf(directory);
      const owners = oracle.owners.length;
      expect(owners).toBe(3); // the registry and the two tenants
      expect(resultsOf(oracle.owners)[`tenant:${world.t}`]).toMatchObject({ missing: 1, verified: false });
      expect(one.pages).toBeGreaterThan(20 * owners); // a page per mirrored table at least
      expect(one.rowsWrittenDirectory).toBe(3 * owners);

      // The same run at five pages a pass.
      await forgetRun(directory);
      let [passes, pages, rows, written] = [0, 0, 0, 0];
      while (!(await runDone(directory))) {
        expect(passes++).toBeLessThan(500);
        const pass = await passWith(directory, { limits: LIMITS });
        pages += pass.pages;
        rows += pass.rows;
        written += pass.rowsWrittenDirectory;
        const { current, owners: now } = await progressOf(directory);
        // An owner the walk has left has its result the moment it is left, not a pass later.
        for (const o of now) if (o.owner !== current) expect(o.result, o.owner).not.toBeNull();
        // The owner still in progress had its progress saved when the pass ended: every row read is on record.
        const saved = now.reduce((n, o) => n + (o.owner === current ? (JSON.parse(o.tally) as { rows: number }).rows : (JSON.parse(o.result!) as { rows: number }).rows), 0);
        expect(saved).toBe(rows);
      }
      expect(pages).toBe(one.pages);
      expect(resultsOf((await progressOf(directory)).owners)).toEqual(resultsOf(oracle.owners));
      // Per page, as before, this would be one row a page on top.
      expect(written).toBeLessThanOrEqual(3 * owners + passes);
    });

    it('a pass that stops for a running method saves the owner’s progress, and the next pass resumes from it', async () => {
      const { directory } = await filled();
      let quietFor = 3;
      const pass = await passWith(directory, { limits: LIMITS, quiet: () => quietFor-- > 0 });
      expect(pass).toMatchObject({ deferred: true, pages: 3 });
      const { current, owners } = await progressOf(directory);
      const row = owners.find((o) => o.owner === current)!;
      expect(row).toBeDefined();
      expect([row.ord, row.after]).not.toEqual([0, null]);
      expect((JSON.parse(row.tally) as { rows: number }).rows).toBe(pass.rows);
      expect(pass.rowsWrittenDirectory).toBe(1);
      // The next pass reads on from the cursor: the page after the third, not the first again.
      const next = await passWith(directory, { limits: { ...LIMITS, pagesPerPass: 100_000 } });
      const whole = await (async () => {
        await forgetRun(directory);
        return passWith(directory, { limits: { ...LIMITS, pagesPerPass: 100_000 } });
      })();
      expect(pass.pages + next.pages).toBe(whole.pages);
    });

    it('an owner whose row is gone part-way through a pass is compared again from its first table, not from what the pass held', async () => {
      const { directory } = await filled();
      const whole = await passWith(directory, { limits: { ...LIMITS, pagesPerPass: 100_000 } });
      const oracle = resultsOf((await progressOf(directory)).owners);
      await forgetRun(directory);
      let calls = 0;
      const pass = await passWith(directory, (own) => ({
        limits: { ...LIMITS, pagesPerPass: 100_000 },
        sender: {
          ...own.sender,
          compare: async (owner, req) => {
            const answer = await own.sender.compare(owner, req);
            if (++calls === 4) own.sql.exec(`DELETE FROM directory_mirror_verify WHERE owner = ?`, owner);
            return answer;
          },
        },
      }));
      // The four pages read before the row went are read again, and the results are a whole run's.
      expect(pass.pages).toBe(whole.pages + 4);
      expect(resultsOf((await progressOf(directory)).owners)).toEqual(oracle);
    });
  });
});
