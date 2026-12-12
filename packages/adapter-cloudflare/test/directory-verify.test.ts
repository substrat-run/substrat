import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { ulid } from '@substrat-run/kernel';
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
  // A comparison the directory's own alarm started while the fill ran saw it half done: start afresh.
  await runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
  });
  return { directory, world };
}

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
});
