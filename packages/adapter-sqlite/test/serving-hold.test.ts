// D-88's serving ceiling, on the real directory: a hold is the payer's (the root of its provisioning
// chain, `payerSql`) and is written onto every tenant that payer pays for, so each tenant's route
// reads only its own row (K-68). Each test sets and clears its own hold; none reads another's.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformActorId, scopeId, tenantId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const staff = platformActorId.parse(ulid());
const id = () => tenantId.parse(ulid());
const UNTIL = '2027-01-01T00:00:00.000Z';

describe('the serving hold (D-88)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const t: Record<string, TenantId> = {};
  const holds = async (...names: string[]) =>
    Object.fromEntries(await Promise.all(names.map(async (n) => [n, await host.admin.servingHoldOf!(staff, t[n]!)])));
  const create = async (name: string, parent: string | null) => {
    t[name] = id();
    await host.admin.createTenant(staff, { id: t[name]!, slug: `${name}-${t[name]!.slice(-6).toLowerCase()}`, name, provisionedByTenant: parent ? t[parent]! : null });
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'serving-hold-'));
    host = new SqliteScopeHost({ dir });
    for (const [name, parent] of [['manager', null], ['managed', 'manager'], ['nested', 'managed'], ['other', null]] as const) await create(name, parent);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('holds the whole team from any of its tenants, audits it once under the payer, and a repeat writes nothing', async () => {
    const held = await host.admin.setServingHold!(staff, t['nested']!, UNTIL);
    expect(held).toEqual({ payer: t['manager'], tenants: [t['manager'], t['managed'], t['nested']].sort() });
    expect(await holds('manager', 'managed', 'nested', 'other')).toEqual({ manager: UNTIL, managed: UNTIL, nested: UNTIL, other: null });
    await host.admin.setServingHold!(staff, t['managed']!, UNTIL);
    const rows = await host.admin.auditLog(staff, { tenantId: t['manager']!, action: ['setServingHold'] });
    expect(rows.map((r) => [r.before, r.after])).toEqual([[{ until: null }, { until: UNTIL, tenants: 3 }]]);
    await host.admin.setServingHold!(staff, t['manager']!, null);
  });

  it('holds a tenant provisioned under a held team, and the release leaves no tenant held', async () => {
    await host.admin.setServingHold!(staff, t['manager']!, UNTIL);
    await create('late', 'nested');
    expect(await holds('late')).toEqual({ late: UNTIL });
    await host.admin.setServingHold!(staff, t['manager']!, null);
    expect(await holds('manager', 'managed', 'nested', 'late', 'other')).toEqual({ manager: null, managed: null, nested: null, late: null, other: null });
  });

  it('releases the whole team when staff release it through a managed tenant', async () => {
    await host.admin.setServingHold!(staff, t['manager']!, UNTIL);
    expect(await host.admin.setServingHold!(staff, t['managed']!, null)).toMatchObject({ payer: t['manager'] });
    expect(await holds('manager', 'managed', 'nested')).toEqual({ manager: null, managed: null, nested: null });
  });

  it("carries the hold on a held tenant's route, and on no other tenant's", async () => {
    const vertical = `acme/desk-${ulid().toLowerCase()}`;
    await host.admin.registerVertical(staff, { slug: vertical, name: 'Desk', source: 'cli', ownerTenant: t['manager']! });
    const bound = async (name: string) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t[name]!, scopeId: s, vertical });
      await host.admin.activateScope(staff, t[name]!, s);
      const hostname = `${name}-${s.toLowerCase()}.example.com`;
      await host.admin.bindHostname(staff, { hostname, tenantId: t[name]!, scopeId: s, surface: 'app', region: null, canonical: true });
      await host.admin.setHostnameStatus(staff, hostname, 'active');
      return hostname;
    };
    const [nested, other] = [await bound('nested'), await bound('other')];
    await host.admin.setServingHold!(staff, t['manager']!, UNTIL);
    expect((await host.admin.resolveHostname(nested))?.servingHeldUntil).toBe(UNTIL);
    expect((await host.admin.resolveHostname(other))?.servingHeldUntil).toBeNull();
    await host.admin.setServingHold!(staff, t['manager']!, null);
    expect((await host.admin.resolveHostname(nested))?.servingHeldUntil).toBeNull();
  });

  it('refuses a tenant no row has', async () => {
    await expect(host.admin.setServingHold!(staff, id(), UNTIL)).rejects.toMatchObject({ code: 'not_found' });
  });
});
