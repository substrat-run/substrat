import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it, vi } from 'vitest';
import { platformActorId, principalId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { ControlPlaneDO } from '../src/control-plane-do.js';
import { CloudflareScopeHost } from './test-host.js';

it('pages the same ordered tenant rows and logs exactly the original list and tenant accesses', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const staff = platformActorId.parse(ulid());
  const actor = platformActorId.parse(ulid());
  const provider = 'oidc:page';
  const subject = ulid();
  const principal = principalId.parse(ulid());
  const ids = Array.from({ length: 17 }, () => tenantId.parse(ulid())).sort();
  const reader = host.attributed({ tenantId: ids[0]!, principal });
  const log = async () => (await host.admin.accessLog(staff, { actor, limit: 100 }))
    .map(({ id: _id, at: _at, ...row }) => row)
    .sort((a, b) => (a.tenantId ?? '').localeCompare(b.tenantId ?? ''));
  try {
    await host.admin.registerIdentityPool(staff, { provider, topology: 'central', tenantId: null });
    for (const id of [...ids].reverse()) {
      await host.admin.createTenant(staff, { id, slug: 'team-' + id.toLowerCase(), name: 'Team' });
      await host.admin.linkIdentity(staff, { provider, externalId: subject, principal, tenantId: id });
    }
    await host.admin.setTenantStatus(staff, ids[1]!, 'suspended');
    const before = [];
    for (const id of await reader.admin.listIdentityTenants(actor, provider, subject)) {
      before.push(await reader.admin.getTenant(actor, id));
    }
    const original = await log();
    expect(original).toHaveLength(18);
    const rows = await reader.identityTenantRows(actor, provider, subject);
    expect(rows).toEqual(before);
    expect(rows.map(t => t.id)).toEqual(ids);
    expect(rows[1]?.status).toBe('suspended');
    expect(await log()).toEqual(original.flatMap(row => [row, row]));

    const stub = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
    const checkStatements = (login: string, pages: number) => runInDurableObject(stub, async (instance, state) => {
      const directory = instance as unknown as ControlPlaneDO;
      const exec = vi.spyOn(state.storage.sql, 'exec');
      try {
        let cursor: string | null = null;
        do {
          const page = await directory.identityTenantPage(provider, login, cursor, { actor, onBehalfOf: null });
          cursor = page.next;
        } while (cursor);
        const calls = exec.mock.calls;
        const links = calls.filter(([sql]) => sql.includes('_substrat_identities'));
        expect(links).toHaveLength(pages === 1 ? 1 : 3);
        if (pages === 2) {
          expect(links[1]![0]).toMatch(/count\(\*\).*tenant_id > \?/is);
          expect(links[1]!.at(-1)).toBe(ids[15]);
        }
        const tenantReads = calls.filter(([sql]) => sql.includes('JOIN tenants'));
        expect(tenantReads).toHaveLength(pages);
        const audit = calls.filter(args => args.includes('listIdentityTenants'));
        expect(audit).toHaveLength(1);
        expect(calls.indexOf(audit[0]!)).toBeLessThan(calls.indexOf(tenantReads[0]!));
      } finally {
        exec.mockRestore();
      }
    });
    await checkStatements(subject, 2);

    // An interrupted walk must already have a durable list record, including the unread tail.
    const interrupted = platformActorId.parse(ulid());
    const first = await runInDurableObject(stub, instance =>
      (instance as unknown as ControlPlaneDO).identityTenantPage(provider, subject, null, {
        actor: interrupted, onBehalfOf: null,
      }));
    expect(first.next).toBe(ids[15]);
    const records = await host.admin.accessLog(staff, { actor: interrupted, method: 'listIdentityTenants' });
    expect(records.map(r => r.resultCount)).toEqual([17]);

    const last = ids.at(-1)!;
    await host.admin.unlinkIdentity(staff, last, principal);
    const list = async (login: string) => (await reader.identityTenantRows(actor, provider, login)).map(t => t.id);
    expect(await list(subject)).toEqual(ids.slice(0, -1));
    await checkStatements(subject, 1); // Exactly 16 links, no count.
    const replacement = ulid();
    await host.admin.linkIdentity(staff, { provider, externalId: replacement, principal, tenantId: last });
    expect(await list(subject)).toEqual(ids.slice(0, -1));
    expect(await list(replacement)).toEqual([last]);
    await checkStatements(replacement, 1);
  } finally {
    await host.close();
  }
});

it('uses the single read for an oversized tenant and resumes after it without losing or double-logging a row', async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
  const staff = platformActorId.parse(ulid());
  const actor = platformActorId.parse(ulid());
  const provider = 'oidc:large';
  const subject = ulid();
  const ids = [tenantId.parse(ulid()), tenantId.parse(ulid())].sort();
  try {
    await host.admin.registerIdentityPool(staff, { provider, topology: 'central', tenantId: null });
    for (const id of ids) {
      // The serialized name crosses the byte cap through escaping.
      const name = id === ids[0] ? '"'.repeat(530_000) : 'Next';
      await host.admin.createTenant(staff, { id, slug: 'team-' + id.toLowerCase(), name });
      await host.admin.linkIdentity(staff, { provider, externalId: subject, principal: principalId.parse(ulid()), tenantId: id });
    }
    const rows = await host.identityTenantRows(actor, provider, subject);
    expect(rows.map(t => t.id)).toEqual(ids);
    expect(rows.map(t => t.name.length)).toEqual([530_000, 4]);
    const log = await host.admin.accessLog(staff, { actor });
    expect(log.filter(r => r.method === 'getTenant').map(r => r.tenantId).sort()).toEqual(ids);
    expect(log.filter(r => r.method === 'listIdentityTenants')).toHaveLength(1);
  } finally {
    await host.close();
  }
});
