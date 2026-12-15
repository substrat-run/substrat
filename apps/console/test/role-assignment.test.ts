import { describe, expect, it } from 'vitest';
import type { TenantId, TenantRole } from '@substrat-run/contracts';
import { createApi } from '../src/lib/api';
import { roleAssignmentOf } from '../src/views/RoleAssignmentCard';

const tenant = '01J0000000000000000000TEAM' as TenantId;
const person = '01J0000000000000000000PRSN';
const roles = [
  { tenantId: tenant, key: 'admin', permissions: [], source: 'vertical' },
  { tenantId: tenant, key: 'assistant', permissions: [], source: 'vertical', holder: 'system' },
] as unknown as TenantRole[];

describe('the team page’s Roles card (#4576)', () => {
  it.each([
    ['not-an-id', 'admin', { reason: 'Name the person by their principal id.' }],
    [person, 'owner', { reason: 'Pick a role this team gives to people.' }],
    // A system principal's role is never a person's, though the team defines it (K-55).
    [person, 'assistant', { reason: 'Pick a role this team gives to people.' }],
    [` ${person} `, 'admin', { assignment: { principalId: person, roleKey: 'admin' } }],
  ])('makes a request of %j and %j only when both name something', (principal, roleKey, expected) => {
    expect(roleAssignmentOf(principal, roleKey, roles)).toEqual(expected);
  });

  it('gives the role at the team’s node and takes it back there', async () => {
    const calls: { url: string; method: string | undefined; body: unknown }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) });
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    try {
      const api = createApi(null);
      const assignment = { principalId: person as never, roleKey: 'admin' };
      await api.assignRole(tenant, assignment);
      await api.unassignRole(tenant, assignment);
      expect(calls).toEqual([
        { url: `/api/tenants/${tenant}/role-assignments`, method: 'POST', body: assignment },
        { url: `/api/tenants/${tenant}/role-assignments`, method: 'DELETE', body: assignment },
      ]);
    } finally {
      globalThis.fetch = original;
    }
  });
});
