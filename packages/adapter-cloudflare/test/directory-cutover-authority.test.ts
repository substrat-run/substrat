import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';
import { seed } from './directory-split-fixture.js';

/**
 * K-68 step 3e with the registry deciding each flip (`DIRECTORY_CUTOVER_AUTHORITY=registry`,
 * `directory-cutover.ts`): a flip is asked of the registry first, as the tenant's want, and the directory
 * adopts it through the same gate, at the call and from its alarm, settling what came of it back in the
 * registry. `REGISTRY_CUTOVER_CONTROL_PLANE` is `BACKFILL_CONTROL_PLANE` with that setting.
 */
const registry = () => registryStub(env.DIRECTORY_REGISTRY);
const decidingDirectory = () => env.REGISTRY_CUTOVER_CONTROL_PLANE.get(env.REGISTRY_CUTOVER_CONTROL_PLANE.idFromName(`authority-${ulid()}`));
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

describe('directory cut-over decided by the registry (K-68 step 3e)', () => {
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
});
