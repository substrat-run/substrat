/**
 * `search` on the code-mode endpoint (#3705) against a REAL `SqliteScopeHost`: what a person is
 * shown is what the kernel says they hold in the scope (`ScopeStub.heldPermissions`), so an
 * operation behind a key they do not hold is invisible, and a person with nothing in the scope
 * finds nothing at all. `mcp-search.test.ts` holds the rest of the surface with a fake stub.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Hono } from 'hono';
import { permissionKey, platformActorId, principalId, scopeId, tenantId, type PrincipalId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { delegationCeilingMod } from '@substrat-run/contract-tests';
import { mountOperations } from '../src/operations-routes.js';

const ORIGIN = 'https://desk.example';
const A = permissionKey.parse('ceiling:a');

/** Two reads, each behind one of the fixture module's keys. */
const operations = {
  'ceiling/rows': { summary: 'Rows written so far', permission: 'ceiling:a', http: { method: 'GET', path: '/rows' } },
  'ceiling/audit-rows': { summary: 'Rows written, with who wrote them', permission: 'ceiling:b', http: { method: 'GET', path: '/audit' } },
} as const;

const dir = mkdtempSync(join(tmpdir(), 'substrat-mcp-search-'));
const host = new SqliteScopeHost({ dir });
const staff = platformActorId.parse(ulid());
const t = tenantId.parse(ulid());
const s = scopeId.parse(ulid());
const alice = principalId.parse(ulid());
const bob = principalId.parse(ulid());

/** What `search` answers `who` for `query`: the ids, and the count among what they may see. */
async function searchAs(who: PrincipalId, query: string) {
  const app = new Hono();
  mountOperations(app, operations, async () => host.getScope(who, t, s), { mcp: { code: {} } });
  const res = await app.request(`${ORIGIN}/api/mcp/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query } } }),
  });
  const body = (await res.json()) as { result: { content: { text: string }[] } };
  const answer = JSON.parse(body.result.content[0]!.text) as { total: number; results: { id: string }[] };
  return { total: answer.total, ids: answer.results.map((r) => r.id) };
}

beforeAll(async () => {
  host.registerModule(delegationCeilingMod);
  await host.admin.createTenant(staff, { id: t, slug: `mcp-search-${t.toLowerCase()}`, name: 'MCP search' });
  await host.admin.grantEntitlement(staff, t, 'delegation-ceiling');
  await host.admin.defineRole(staff, t, { key: 'reader', permissions: [A], source: 'vertical' });
  await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'ceiling-vertical' });
  await host.admin.activateScope(staff, t, s);
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

it('shows a person the reads they hold a key for, and nothing behind a key they lack', async () => {
  expect(await searchAs(alice, 'rows')).toEqual({ total: 1, ids: ['ceiling_rows'] });
  // Named outright, the hidden read is still not found, and not counted.
  expect(await searchAs(alice, 'audit who wrote')).toEqual({ total: 0, ids: [] });
});

it('finds nothing for a person with no access to the scope', async () => {
  expect(await searchAs(bob, '')).toEqual({ total: 0, ids: [] });
  expect(await searchAs(bob, 'rows audit')).toEqual({ total: 0, ids: [] });
});
