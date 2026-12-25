// D-88's hard cap at the allowance, on the real directory: a background pause is the payer's (the root
// of its provisioning chain, `payerSql`) and is written onto every tenant that payer pays for, so each
// reader reads only its own tenant's row (K-68). Each test sets and lifts its own pause.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformActorId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const staff = platformActorId.parse(ulid());
const id = () => tenantId.parse(ulid());
const UNTIL = '2027-01-01T00:00:00.000Z';

describe('the background pause (D-88)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const t: Record<string, TenantId> = {};
  const pauses = async (...names: string[]) =>
    Object.fromEntries(await Promise.all(names.map(async (n) => [n, await host.admin.backgroundPauseOf!(staff, t[n]!)])));
  const create = async (name: string, parent: string | null) => {
    t[name] = id();
    await host.admin.createTenant(staff, { id: t[name]!, slug: `${name}-${t[name]!.slice(-6).toLowerCase()}`, name, provisionedByTenant: parent ? t[parent]! : null });
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'background-pause-'));
    host = new SqliteScopeHost({ dir });
    for (const [name, parent] of [['manager', null], ['managed', 'manager'], ['nested', 'managed'], ['other', null]] as const) await create(name, parent);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('pauses the whole team from any of its tenants, audits it once under the payer, and the check reads it on the payer', async () => {
    expect(await host.admin.setBackgroundPause!(staff, t['nested']!, UNTIL)).toEqual({ payer: t['manager'], tenants: [t['manager'], t['managed'], t['nested']].sort() });
    expect(await pauses('manager', 'managed', 'nested', 'other')).toEqual({ manager: UNTIL, managed: UNTIL, nested: UNTIL, other: null });
    await host.admin.setBackgroundPause!(staff, t['managed']!, UNTIL);
    const rows = await host.admin.auditLog(staff, { tenantId: t['manager']!, action: ['setBackgroundPause'] });
    expect(rows.map((r) => [r.before, r.after])).toEqual([[{ until: null }, { until: UNTIL, tenants: 3 }]]);
    expect(await host.admin.claimServingCheck!(staff, t['nested']!, '2026-12-21T00:00:00.000Z', '2026-12-20T00:00:00.000Z'))
      .toEqual({ payer: t['manager'], notice: null, heldUntil: null, pausedUntil: UNTIL });
    // The pause has a column of its own: the serving hold is untouched.
    expect(await host.admin.servingHoldOf!(staff, t['managed']!)).toBeNull();
    await host.admin.setBackgroundPause!(staff, t['manager']!, null);
  });

  it('pauses a tenant provisioned under a paused team, and a lift through a managed tenant lifts every one', async () => {
    await host.admin.setBackgroundPause!(staff, t['manager']!, UNTIL);
    await create('late', 'nested');
    expect(await pauses('late')).toEqual({ late: UNTIL });
    expect(await host.admin.setBackgroundPause!(staff, t['managed']!, null)).toMatchObject({ payer: t['manager'] });
    expect(await pauses('manager', 'managed', 'nested', 'late', 'other')).toEqual({ manager: null, managed: null, nested: null, late: null, other: null });
  });

  it("answers the later of the pause and the serving hold on the tenant's own row, as background work reads it (#4280)", async () => {
    const LATER = '2027-02-01T00:00:00.000Z';
    const holds = async () => Promise.all(['managed', 'other'].map((n) => host.admin.backgroundHoldOf!(staff, t[n]!)));
    expect(await holds()).toEqual([null, null]);
    await host.admin.setServingHold!(staff, t['managed']!, UNTIL);
    expect(await holds()).toEqual([UNTIL, null]);
    await host.admin.setBackgroundPause!(staff, t['managed']!, LATER);
    expect(await holds()).toEqual([LATER, null]);
    // The pause's own read still names the pause alone: the dashboard tells a pause from a hold.
    await host.admin.setBackgroundPause!(staff, t['managed']!, null);
    expect(await host.admin.backgroundPauseOf!(staff, t['managed']!)).toBeNull();
    expect(await holds()).toEqual([UNTIL, null]);
    await host.admin.setServingHold!(staff, t['managed']!, null);
    expect(await holds()).toEqual([null, null]);
  });

  it('refuses a tenant no row has', async () => {
    await expect(host.admin.setBackgroundPause!(staff, id(), UNTIL)).rejects.toMatchObject({ code: 'not_found' });
  });
});
