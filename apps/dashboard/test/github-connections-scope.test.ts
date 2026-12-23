import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { MODULES, provisionDashboard, type DashboardNode } from '../src/index.js';
import type { GithubConnectionRow } from '../src/module.js';

/**
 * #1343 phase 2c: the dashboard scope holds the team's GitHub connections. The store's one rule is
 * that it only moves forward: a revoked row stays revoked and a held row keeps its sealed pair, so
 * no copy, retry or older version brings back what was withdrawn. Who may read it is the scope's
 * own check, so a person removed from the team reads nothing.
 */
describe('the dashboard scope’s GitHub connections', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let node: DashboardNode;
  const staff = platformActorId.parse(ulid());

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'substrat-github-scope-'));
    host = new SqliteScopeHost({ dir });
    for (const m of MODULES) host.registerModule(m);
    node = await provisionDashboard(host, {
      tenantId: tenantId.parse(ulid()),
      scopeId: scopeId.parse(ulid()),
      owner: principalId.parse(ulid()),
      slug: 'acme',
      name: 'Acme',
    });
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const as = async (who = node.principal) => host.getScope(who, node.tenantId, node.scopeId);
  const row = (over: Partial<GithubConnectionRow> = {}): GithubConnectionRow => ({
    id: ulid(),
    account: 'acme',
    label: 'GitHub — acme',
    scopes: ['contents:read', 'metadata:read'],
    keyId: 'k1',
    ciphertext: 'sealed-1',
    createdBy: node.principal,
    createdAt: '2026-12-20T10:00:00.000Z',
    revokedAt: null,
    ...over,
  });

  it('a copy is idempotent, and no retried or older copy revives a revoked row or replaces a sealed pair', async () => {
    const scope = await as();
    const live = row();
    expect(await scope.invoke('dashboard/adopt-github-connections', { rows: [live] })).toEqual({ connections: [live] });
    // The same copy again, and one carrying another sealed pair for the same id: nothing moves.
    expect(await scope.invoke('dashboard/adopt-github-connections', { rows: [live, { ...live, ciphertext: 'sealed-2' }] })).toEqual({ connections: [live] });

    // Revoked, the row keeps no sealed pair: the directory keeps none for a revoked connection either.
    const revoked = { ...live, keyId: '', ciphertext: '', revokedAt: '2026-12-21T10:00:00.000Z' };
    expect(await scope.invoke('dashboard/adopt-github-connections', { rows: [{ ...live, revokedAt: revoked.revokedAt }] })).toEqual({ connections: [revoked] });
    // A copy read before the revoke arrives late: the row stays revoked, at its first revoke.
    await scope.invoke('dashboard/adopt-github-connections', { rows: [live, { ...revoked, revokedAt: '2026-12-22T10:00:00.000Z' }] });
    expect(await scope.invoke('dashboard/github-connections', { ids: [live.id] })).toEqual({ connections: [revoked] });
    // Unasked, a revoked row is history and is not answered.
    expect(await scope.invoke('dashboard/github-connections', {})).toEqual({ connections: [] });
  });

  it('a row that arrives revoked is stored without its sealed pair, and a live row without one is refused', async () => {
    const scope = await as();
    const gone = row({ revokedAt: '2026-12-21T10:00:00.000Z' });
    await scope.invoke('dashboard/adopt-github-connections', { rows: [gone] });
    expect(await scope.invoke('dashboard/github-connections', { ids: [gone.id] })).toEqual({ connections: [{ ...gone, keyId: '', ciphertext: '' }] });
    await expect(scope.invoke('dashboard/adopt-github-connections', { rows: [row({ keyId: '', ciphertext: '' })] })).rejects.toThrow(/sealed pair/);
  });

  it('a person removed from the team can neither read nor copy the connections', async () => {
    const member = principalId.parse(ulid());
    const seat = { principalId: member, roleKey: 'member', node: { tenantId: node.tenantId, scopeId: null } };
    await host.admin.assignRole(staff, seat);
    const live = row();
    await (await as(member)).invoke('dashboard/adopt-github-connections', { rows: [live] });
    expect(await (await as(member)).invoke('dashboard/github-connections', {})).toEqual({ connections: [live] });

    await host.admin.unassignRole(staff, seat);
    const removed = await as(member);
    await expect(removed.invoke('dashboard/github-connections', {})).rejects.toThrow(/permission|denied|not allowed/i);
    await expect(removed.invoke('dashboard/adopt-github-connections', { rows: [row()] })).rejects.toThrow(/permission|denied|not allowed/i);
    expect(await (await as()).invoke('dashboard/github-connections', {})).toEqual({ connections: [live] });
  });
});
