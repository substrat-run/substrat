/**
 * The client policy on the code-mode endpoint (#3705, RFC §6) against a REAL `SqliteScopeHost`,
 * across two tenants: `search` shows the policy for the request's MCP client ∩ the delegated scope ∩
 * what the kernel says the person holds in THAT scope. One deployment's policy, two tenants where
 * the same person holds different keys, and a person with nothing anywhere.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { permissionKey, platformActorId, principalId, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { delegationCeilingMod } from '@substrat-run/contract-tests';
import { mountOperations } from '../src/operations-routes.js';
import { mcpScopeOptions, type McpClientPolicies, type McpDelegation } from '../src/mcp.js';

const ORIGIN = 'https://desk.example';
const A = permissionKey.parse('ceiling:a');
const B = permissionKey.parse('ceiling:b');

const operations = {
  'ceiling/rows': { summary: 'Rows written so far', permission: 'ceiling:a', http: { method: 'GET', path: '/rows' } },
  'ceiling/audit-rows': { summary: 'Rows written, with who wrote them', permission: 'ceiling:b', http: { method: 'GET', path: '/audit' } },
} as const;

/** One deployment's policy: `claude` reaches the audit read only, `copilot` every read, anyone else nothing. */
const POLICY: McpClientPolicies = {
  clients: { claude: { read: ['ceiling:b'] }, copilot: { read: 'all' } },
  unlisted: { read: [] },
};

const dir = mkdtempSync(join(tmpdir(), 'substrat-mcp-client-policy-'));
const host = new SqliteScopeHost({ dir });
const staff = platformActorId.parse(ulid());
const alice = principalId.parse(ulid());
const bob = principalId.parse(ulid());
/** Tenant one: alice holds `a`. Tenant two: alice holds `a` and `b`. Bob holds nothing in either. */
const one = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };
const two = { t: tenantId.parse(ulid()), s: scopeId.parse(ulid()) };

async function searchAs(
  who: PrincipalId,
  at: { t: TenantId; s: ScopeId },
  caller: { client?: string; delegation?: McpDelegation },
): Promise<string[]> {
  const app = new Hono();
  mountOperations(app, operations, async (c) => host.getScope(who, at.t, at.s, { ...mcpScopeOptions(c, caller) }), {
    mcp: { code: { clientPolicy: POLICY } },
  });
  const res = await app.request(`${ORIGIN}/api/mcp/code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: '' } } }),
  });
  const body = (await res.json()) as { result: { content: { text: string }[] } };
  const answer = JSON.parse(body.result.content[0]!.text) as { total: number; results: { id: string }[] };
  expect(answer.total).toBe(answer.results.length);
  return answer.results.map((r) => r.id);
}

beforeAll(async () => {
  host.registerModule(delegationCeilingMod);
  for (const [at, keys] of [[one, [A]], [two, [A, B]]] as const) {
    await host.admin.createTenant(staff, { id: at.t, slug: `mcp-policy-${at.t.toLowerCase()}`, name: 'MCP client policy' });
    await host.admin.grantEntitlement(staff, at.t, 'delegation-ceiling');
    await host.admin.defineRole(staff, at.t, { key: 'reader', permissions: [...keys], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: at.t, scopeId: null } });
    await host.provisionScope(staff, { tenantId: at.t, scopeId: at.s, vertical: 'ceiling-vertical' });
    await host.admin.activateScope(staff, at.t, at.s);
  }
});

afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('one policy, two tenants', () => {
  it('a client is shown its policy ∩ what the person holds in the scope it searches', async () => {
    expect(await searchAs(alice, one, { client: 'copilot' })).toEqual(['ceiling_rows']);
    expect(await searchAs(alice, two, { client: 'copilot' })).toEqual(['ceiling_audit-rows', 'ceiling_rows']);
    // `claude` may reach `b` only: nothing where alice lacks it, the one read where she holds it.
    expect(await searchAs(alice, one, { client: 'claude' })).toEqual([]);
    expect(await searchAs(alice, two, { client: 'claude' })).toEqual(['ceiling_audit-rows']);
  });

  it('an unlisted client, and no client, find nothing; a person with no access finds nothing whatever the client', async () => {
    expect(await searchAs(alice, two, { client: 'other' })).toEqual([]);
    expect(await searchAs(alice, two, {})).toEqual([]);
    expect(await searchAs(bob, one, { client: 'copilot' })).toEqual([]);
    expect(await searchAs(bob, two, { client: 'copilot' })).toEqual([]);
  });

  it('a delegated scope stays a ceiling under the policy, and the policy under it', async () => {
    const delegatedA = (actor: string) => ({ client: actor, delegation: { actor, scope: [A] } });
    expect(await searchAs(alice, two, delegatedA('copilot'))).toEqual(['ceiling_rows']);
    // Delegated `a`, policy `b`: the intersection is empty.
    expect(await searchAs(alice, two, delegatedA('claude'))).toEqual([]);
  });
});
