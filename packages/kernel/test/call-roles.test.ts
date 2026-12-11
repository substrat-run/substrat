import { describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  grantRefFromProof,
  permissionKey,
  scopeId as scopeIdOf,
  tenantId as tenantIdOf,
  type CheckSubject,
  type RoleDefinition,
} from '@substrat-run/contracts';
import { callRolesOf, parseScopeDelegation, ulid, withCallRoles, type PermissionChecker } from '../src/index.js';

/**
 * D-96 (#3436): the roles a person holds for one call. The contract suite holds both hosts to the
 * call; these are the decorator's own edges, which no call through a host reaches.
 */
const [READ, WRITE] = ['note:read', 'note:write'].map((k) => permissionKey.parse(k)) as [ReturnType<typeof permissionKey.parse>, ReturnType<typeof permissionKey.parse>];
const tenantId = tenantIdOf.parse(ulid());
const scope = scopeIdOf.parse(ulid());
const node = { tenantId, scopeId: scope };
const bob: CheckSubject = { kind: 'principal', id: ulid() as never };

const nothing: PermissionChecker = {
  check: async (_s, p, n) => ({ allowed: false, checked: p, node: n }),
  covers: async (_s, required) => ({ covered: false, missing: [...required] as never }),
  holdings: async () => ({ permissions: [], roles: [], granted: [], narrowed: [] }),
};

describe('withCallRoles', () => {
  it('gives the call’s person the keys of the roles it carries, at its scope only, read once; a system role carries nothing', async () => {
    const defs: Record<string, RoleDefinition> = {
      writer: { key: 'writer', permissions: [READ, WRITE], source: 'vertical' },
      host: { key: 'host', permissions: [READ], source: 'vertical', holder: 'system' },
    };
    let reads = 0;
    const checker = withCallRoles(nothing, { principal: bob.id, scopeId: scope }, () => {
      reads += 1;
      return callRolesOf(['writer', 'host', 'missing'], (k) => defs[k]);
    });
    const allowed = await checker.check(bob, WRITE, node);
    expect(allowed.allowed).toBe(true);
    // A role's allow names no grant on the event it authorizes.
    if (allowed.allowed) expect(grantRefFromProof(WRITE, allowed.proof)).toBeUndefined();
    expect(await checker.covers(bob, [READ, WRITE], node)).toEqual({ covered: true, missing: [] });
    expect(await checker.holdings!(bob, node)).toEqual({ permissions: [READ, WRITE], roles: ['writer'], granted: [], narrowed: [] });
    // Another person, the tenant node, another scope: the inner checker's answer alone.
    const others = [
      checker.check({ kind: 'principal', id: ulid() as never }, READ, node),
      checker.check(bob, READ, { tenantId, scopeId: null }),
      checker.check(bob, READ, { tenantId, scopeId: scopeIdOf.parse(ulid()) }),
    ];
    for (const d of await Promise.all(others)) expect(d.allowed).toBe(false);
    expect(reads).toBe(1);
    // A role held by a system principal (K-55) carries nothing to a person.
    expect(await callRolesOf(['host'], (k) => defs[k])).toEqual(new Map());
  });
});

describe('parseScopeDelegation roles', () => {
  const via = { vertical: 'acme/todo', scope: scopeIdOf.parse(ulid()) };
  it('keeps role keys on a peer call, once each, and refuses them anywhere else or malformed', () => {
    expect(parseScopeDelegation({ actor: 'a', scope: [], via, roles: ['writer', 'writer'] })?.roles).toEqual(['writer']);
    const refused = (d: Record<string, unknown>) => {
      try {
        parseScopeDelegation(d);
        return 'parsed';
      } catch (e) {
        return errorCodeOf(e);
      }
    };
    for (const d of [{ actor: 'a', scope: [], roles: ['writer'] }, { actor: 'a', scope: [], via, roles: ['Writer!'] }, { actor: 'a', scope: [], via, roles: 'writer' }]) {
      expect(refused(d)).toBe('validation_failed');
    }
  });
});
