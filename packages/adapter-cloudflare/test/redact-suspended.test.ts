/**
 * A suspended scope is still erased (K-63, an erasure reaching a dependent's own data). On a CP-less host,
 * the hosted-vertical shape, suspension is the lifecycle the platform delivers to the scope's own storage,
 * and every door that runs the scope's work refuses on it. The scope-side half of an erasure
 * (`redactSubjectLocal`, behind `/internal/redact-subject`) is not one of those doors: a person's erasure
 * cannot wait for an app's suspension to end, and nothing runs as the person while it lasts.
 */
import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { dataSubjectId, principalId, scopeId, tenantId, type ScopeLifecycle } from '@substrat-run/contracts';
import { erasureMod } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';

const life = (scope: ScopeLifecycle['scope'], revision: number): ScopeLifecycle => ({
  scope,
  tenant: 'active',
  at: '2026-10-01T00:00:00.000Z' as ScopeLifecycle['at'],
  revision: { epoch: 0, scope: revision, tenant: revision },
});

it("a suspended scope refuses the person's calls and still has the person's rows and events redacted", async () => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE });
  host.registerModule(erasureMod);
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());
  const who = dataSubjectId.parse(ulid());
  await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: [{ key: 'owner', permissions: [], source: 'vertical' }], ownerRoleKey: 'owner' });
  const scope = await host.getScope(owner, t, s);
  await scope.invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
  await scope.invoke('erasure/emit', { subject: who, secret: 'said about Pat' });

  expect(await host.setLifecycleLocal(s, life('suspended', 1))).toMatchObject({ applied: true, changed: true });
  await expect(host.getScope(owner, t, s)).rejects.toThrow(/scope not active \(status: suspended\)/);

  const counts = await host.redactSubjectLocal(s, who);
  expect(counts.events).toBe(1);
  expect(counts.vertical.verticalRows).toContainEqual(expect.objectContaining({ entityType: 'erperson', rows: 1 }));

  // An operator's read of the suspended scope shows the row blanked and the payload gone.
  const tables = await host.exportScopeLocal(s);
  const rowsOf = (name: string) => {
    const d = tables.find((x) => x.name === name)!;
    return d.rows.map((r) => Object.fromEntries(d.columns.map((c, i) => [c, (r as unknown[])[i]])));
  };
  expect(rowsOf('er_people')).toEqual([{ id: who, email: null, name: '' }]);
  expect(JSON.stringify(rowsOf('_substrat_outbox'))).not.toContain('said about Pat');

  // The people door's half reaches it too: the seat verb it takes a person's roles back with.
  expect(await host.revokeScopeRole(s, owner, 'owner')).toBe(true);
});
