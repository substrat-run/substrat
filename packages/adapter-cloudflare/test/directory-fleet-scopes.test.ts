import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { appInstallIndexStub } from '../src/app-install-index.js';

/**
 * K-68 step 3f, part B3: with `DIRECTORY_FLEET_LISTS=registry` and the install index reads on, the fleet's
 * scopes are read from the apps' install indexes, merged in scope id order, dated by the oldest index.
 */
const index = (vertical: string) => appInstallIndexStub(env.APP_INSTALL_INDEX, vertical);
const app = () => `app-${ulid().toLowerCase()}`;
const ids = (rows: { scope_id: string }[]) => rows.map((r) => r.scope_id);

describe('the fleet’s scopes from the install indexes (K-68 3f, B3)', () => {
  it('reads every app’s index in scope id order, pages by scope id, and is dated by the oldest index', async () => {
    const [board, desk] = [app(), app()];
    const [s1, s2, s3, s4, s5] = Array.from({ length: 5 }, () => `s-${ulid()}`).sort() as [string, string, string, string, string];
    const [older, newer] = ['2026-12-21T10:00:00.000Z', '2026-12-21T10:03:00.000Z'];
    const row = (scopeId: string, tenantId: string, vertical: string, status = 'active') =>
      ({ scope_id: scopeId, tenant_id: tenantId, vertical, status, created_at: older });
    // Two apps, interleaved ids, so a page has to merge them.
    await index(board).applyTenantInstalls({ tenantId: 't-a', vertical: board, version: 1, asOf: older, scopes: [row(s1, 't-a', board), row(s4, 't-a', board, 'suspended')] });
    await index(desk).applyTenantInstalls({ tenantId: 't-b', vertical: desk, version: 1, asOf: newer, scopes: [row(s2, 't-b', desk), row(s3, 't-b', desk), row(s5, 't-b', desk)] });

    const cp = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName(`fleet-scopes-${ulid()}`)) as DurableObjectStub<ControlPlaneDO>;
    await runInDurableObject(cp, async (instance, state) => {
      for (const slug of [board, desk]) state.storage.sql.exec(`INSERT INTO verticals (slug, name, source, created_at) VALUES (?, ?, 'test', ?)`, slug, slug, older);
      // Off, either switch: not read here, and the caller reads the copy.
      expect(await instance.listFleetScopes({ limit: 10 })).toBeNull();
      Object.assign(instance, { env: { ...env, DIRECTORY_FLEET_LISTS: 'registry' } });
      expect(await instance.listFleetScopes({ limit: 10 })).toBeNull();
      Object.assign(instance, { env: { ...env, DIRECTORY_FLEET_LISTS: 'registry', DIRECTORY_INSTALL_INDEX_READS: 'on' } });

      const first = (await instance.listFleetScopes({ limit: 2 }))!;
      expect(first).toMatchObject({ nextCursor: s2, asOf: older, apps: 2 });
      expect(ids(first.rows)).toEqual([s1, s2]);
      const second = (await instance.listFleetScopes({ limit: 2, cursor: first.nextCursor! }))!;
      expect(ids(second.rows)).toEqual([s3, s4]);
      const last = (await instance.listFleetScopes({ limit: 2, cursor: second.nextCursor! }))!;
      expect(last).toMatchObject({ nextCursor: null });
      expect(ids(last.rows)).toEqual([s5]);

      expect(ids((await instance.listFleetScopes({ limit: 10, status: ['suspended'] }))!.rows)).toEqual([s4]);
      expect(ids((await instance.listFleetScopes({ limit: 3, order: 'desc' }))!.rows)).toEqual([s5, s4, s3]);
    });
  });
});
