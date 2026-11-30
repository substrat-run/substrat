import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { roleDefinition } from '@substrat-run/contracts';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { insertOf, NOW, seed, type World } from './directory-split-fixture.js';

/**
 * K-68 (directory split), step 3e: a tenant's role definitions read from, and first written to, its
 * own directory object, the directory written after it as the fallback (`directory-cutover.ts`).
 * `BACKFILL_CONTROL_PLANE` has the dual-write, the backfill, the comparison and the cut-over on.
 */
const directoryOf = () => env.BACKFILL_CONTROL_PLANE.get(env.BACKFILL_CONTROL_PLANE.idFromName(`cutover-${ulid()}`));
type Directory = ReturnType<typeof directoryOf>;
const tenantObject = (tenantId: string) => tenantDirectoryStub(env.TENANT_DIRECTORY, tenantId, 'global');
const rolesIn = (stub: DurableObjectStub, tenantId: string) =>
  runInDurableObject(stub, (_i, state) =>
    state.storage.sql.exec(`SELECT role_key, permissions, source, holder FROM _substrat_roles WHERE tenant_id = ? ORDER BY role_key`, tenantId).toArray(),
  );
const NONE = { reserved: [], declared: [] };
const auditOf = (tenantId: string, key: string) => ({
  id: ulid(), actor: 'staff:test', action: 'defineRole', tenantId, scopeId: null, vertical: null, before: null,
  after: { key }, at: NOW,
});
const role = (key: string, permissions: string[]) => roleDefinition.parse({ key, permissions, source: 'vertical' });

/** A world with one role per tenant, backfilled, compared, and the dual-write drained. */
async function verified(): Promise<{ directory: Directory; world: World }> {
  const directory = directoryOf();
  const world = await runInDurableObject(directory, (_i, state) => {
    const sql = state.storage.sql;
    const w = seed(sql);
    insertOf(sql, '_substrat_roles', { tenant_id: w.t, role_key: 'viewer', permissions: '["tickets:read"]', source: 'vertical', holder: 'person' });
    sql.exec(`DELETE FROM directory_mirror_outbox`);
    return w;
  });
  await directory.settleDirectoryBackfill();
  await compareAgain(directory);
  await directory.settleDirectoryMirror();
  return { directory, world };
}

/**
 * A fresh comparison run (a finished one is not run again within the test's interval), settled until
 * it is done: a pass defers while another method of the directory runs, its own alarm included.
 */
async function compareAgain(directory: Directory): Promise<void> {
  await runInDurableObject(directory, (_i, state) => {
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify_run`);
    state.storage.sql.exec(`DELETE FROM directory_mirror_verify`);
  });
  for (let i = 0; i < 50; i++) {
    await directory.settleDirectoryVerify();
    const status = await directory.directoryVerifyStatus();
    if (status.enabled && status.phase === 'done') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the comparison did not finish');
}

async function verdictOf(directory: Directory, tenantId: string) {
  const status = await directory.directoryVerifyStatus({ owner: `tenant:${tenantId}` });
  if (!status.enabled) throw new Error('the comparison is off');
  return status.owners[0]!.result;
}

async function flip(directory: Directory, tenantId: string, to: 'on' | 'off') {
  const r = await directory.cutOverTenantDirectory(tenantId, to, 'staff:test');
  if ('refused' in r) throw new Error(r.refused);
  return r.row;
}

describe('directory cut-over (K-68 step 3e)', () => {
  it('is off unless switched on, even beside the dual-write', async () => {
    const mirror = env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`cutover-off-${ulid()}`));
    expect(await mirror.directoryCutoverStatus()).toEqual({ enabled: false });
    expect(await mirror.cutOverTenantDirectory(ulid(), 'on', 'staff:test')).toEqual({ refused: expect.stringMatching(/DIRECTORY_CUTOVER/) });
  });

  it('a verified tenant reads from and writes first to its own object, and flipping it off returns it to the directory with no difference', async () => {
    const { directory, world } = await verified();
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, inFlight: 0 });

    expect(await flip(directory, world.t, 'on')).toMatchObject({ state: 'on', recorded: true, changedBy: 'staff:test' });
    expect(await registryStub(env.DIRECTORY_REGISTRY).tenantCutover(world.t)).toMatchObject({ state: 'on' });

    // A write: judged and written in the object first, then in the directory with its admin row.
    const audit = auditOf(world.t, 'agent');
    expect(await directory.defineRoleOrRefusal(world.t, role('agent', ['tickets:write']), NONE, false, audit)).toEqual({ before: null });
    const inObject = await rolesIn(tenantObject(world.t), world.t);
    expect(inObject.map((r) => r['role_key'])).toEqual(['agent', 'viewer']);
    expect(await rolesIn(directory, world.t)).toEqual(inObject);
    const admin = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT action, before FROM _substrat_admin_log WHERE id = ?`, audit.id).toArray());
    expect(admin).toEqual([{ action: 'defineRole', before: null }]);

    // The reads are the object's: a drift planted in the directory's copy is not what they answer.
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      sql.exec(`UPDATE _substrat_roles SET permissions = '["drift"]' WHERE tenant_id = ? AND role_key = 'agent'`, world.t);
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
    });
    expect((await directory.getRole(world.t, 'agent'))?.permissions).toEqual(['tickets:write']);
    expect((await directory.listRoles({ tenantId: world.t })).map((r) => r.permissions)).toEqual(['["tickets:write"]', '["tickets:read"]']);
    // The dual-write's copy of the drift is flagged `first` and dropped: the object keeps what it wrote.
    await directory.settleDirectoryMirror();
    expect((await rolesIn(tenantObject(world.t), world.t))[0]).toMatchObject({ permissions: '["tickets:write"]' });
    await runInDurableObject(directory, (_i, state) => {
      const sql = state.storage.sql;
      sql.exec(`INSERT INTO directory_mirror_cutover_applying (id) VALUES (1)`);
      sql.exec(`UPDATE _substrat_roles SET permissions = '["tickets:write"]' WHERE tenant_id = ? AND role_key = 'agent'`, world.t);
      sql.exec(`DELETE FROM directory_mirror_cutover_applying`);
    });

    // Still verified while on: the comparison keeps running over both.
    await directory.settleDirectoryMirror();
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });

    // Off: reads return to the directory, which answers exactly what the object did.
    const fromObject = await directory.listRoles({ tenantId: world.t });
    expect(await flip(directory, world.t, 'off')).toMatchObject({ state: 'off', recorded: true });
    expect(await registryStub(env.DIRECTORY_REGISTRY).tenantCutover(world.t)).toMatchObject({ state: 'off' });
    expect(await directory.listRoles({ tenantId: world.t })).toEqual(fromObject);
    await compareAgain(directory);
    expect(await verdictOf(directory, world.t)).toMatchObject({ verified: true, differs: 0, missing: 0, extra: 0 });

    // And the directory writes first again, copied to the object as before the flip.
    await directory.defineRoleOrRefusal(world.t, role('agent', ['tickets:write', 'tickets:close']), NONE, false, auditOf(world.t, 'agent'));
    await directory.settleDirectoryMirror();
    expect((await rolesIn(tenantObject(world.t), world.t))[0]).toMatchObject({ permissions: '["tickets:write","tickets:close"]' });
  });

  it('refuses a tenant that has not verified, or with a change still on its way, and refuses a directory write of a tenant on', async () => {
    const { directory, world } = await verified();
    // The other tenant was compared too; a new one never was.
    const fresh = ulid();
    await runInDurableObject(directory, (_i, state) =>
      insertOf(state.storage.sql, 'tenants', { tenant_id: fresh, slug: `c-${fresh.toLowerCase()}`, name: 'C', status: 'active', created_at: NOW }),
    );
    expect(await directory.cutOverTenantDirectory(fresh, 'on', 'staff:test')).toEqual({ refused: expect.stringMatching(/comparison has not finished/) });
    // A directory write the dual-write has not delivered yet: planted and flipped in one call, so no
    // flush can carry it in between (a flush waits for the directory's running method to return).
    const pending = await runInDurableObject(directory, (instance, state) => {
      state.storage.sql.exec(`UPDATE orgs SET name = 'Pending' WHERE org_id = ?`, world.orgs[0]);
      return instance.cutOverTenantDirectory(world.t, 'on', 'staff:test');
    });
    expect(pending).toEqual({ refused: expect.stringMatching(/not yet delivered/) });
    await directory.settleDirectoryMirror();
    await flip(directory, world.t, 'on');
    // Any directory path that would write the tenant's roles first is refused, not diverged.
    await expect(
      runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`DELETE FROM _substrat_roles WHERE tenant_id = ?`, world.t)),
    ).rejects.toThrow(/directory cut-over/);
    // Another tenant's are not.
    await runInDurableObject(directory, (_i, state) =>
      insertOf(state.storage.sql, '_substrat_roles', { tenant_id: world.other, role_key: 'x', permissions: '[]', source: 'vertical', holder: 'person' }),
    );
  });

  it('a write the object made whose fallback never landed is in flight, and a flip off drains it before reads return', async () => {
    const { directory, world } = await verified();
    const on = await flip(directory, world.t, 'on');
    // The object committed; the directory never heard back (an eviction between the two).
    const audit = { ...auditOf(world.t, 'lost'), before: null };
    await tenantObject(world.t).defineRoleFirst(`tenant:${world.t}`, 'global', {
      version: on.sinceVersion + 1, tenantId: world.t, role: role('lost', ['tickets:read']), reservation: NONE, seatedInScopes: false, audit,
    });
    // Read from the object at once. (The directory's alarm drains it too, so its copy is not asserted absent.)
    expect((await directory.listRoles({ tenantId: world.t })).map((r) => r.role_key)).toEqual(['lost', 'viewer']);
    // The object answers a comparison of the key it owes as in flight (3d counts it apart), not as a difference.
    const answer = await tenantObject(world.t).compareMirror(`tenant:${world.t}`, 'global', { table: '_substrat_roles', after: null, upTo: null, rows: [] });
    expect(answer.parked).toEqual([JSON.stringify([world.t, 'lost'])]);
    // Off drains it, with its admin row, before the directory serves the tenant again.
    expect(await flip(directory, world.t, 'off')).toMatchObject({ state: 'off', appliedSeq: 1 });
    expect((await rolesIn(directory, world.t)).map((r) => r['role_key'])).toEqual(['lost', 'viewer']);
    const admin = await runInDurableObject(directory, (_i, state) => state.storage.sql.exec(`SELECT id FROM _substrat_admin_log WHERE id = ?`, audit.id).toArray());
    expect(admin).toHaveLength(1);
    expect(await tenantObject(world.t).owedAfter(`tenant:${world.t}`, 'global', 1)).toEqual([]);
  });
});
