/**
 * The door's way into a child scope (#2995, K-64): `door.child(c, id)` and `door.storeCall(c, { child, … })`
 * open the host's own child doors as the signed-in person, on the routed scope as the parent.
 *
 * The host is a real SQLite scope host over the scope-type fixture: `record` children accept their
 * parent, `ledger` children direct requests only, and `scope-type/read-note` and the `NOTES` store
 * check one key. The link and lifecycle rules themselves are `childScopesContractSuite`'s; this holds
 * that the door asks for them with the right parent, person and child. Only the sign-in is a stand-in.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { permissionKey, platformActorId, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { ulid, type ScopeStoreRunner } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import {
  SCOPE_TYPE_CLINIC_ROLE,
  SCOPE_TYPE_MODULES,
  SCOPE_TYPE_PERMISSIONS,
  SCOPE_TYPE_RECORD_ROLE,
  SCOPE_TYPE_STORE,
} from '@substrat-run/contract-tests';
import type { AuthSubject } from '@substrat-run/vertical-auth/provider';

let subject: AuthSubject | null = null;
const ISSUED = { mode: 'oidc', issuer: 'https://issuer.example.test', clientId: 'app', clientSecret: 'app-secret' };

vi.mock('@substrat-run/vertical-auth', async () => {
  const provider = await vi.importActual<typeof import('@substrat-run/vertical-auth/oidc-rp-provider')>(
    '@substrat-run/vertical-auth/oidc-rp-provider',
  );
  return {
    AuthConfigError: class extends Error {},
    IdentityDO: class {},
    authorizationServersOf: () => [],
    instanceAuthFor: async () => ({
      identity: ISSUED,
      settings: {},
      provider: () => ({ resolve: async () => subject, handle: async () => new Response('login') }),
    }),
    mintOwnerClaimLink: vi.fn(),
    placesReporter: () => ({}),
    reportScopeMembers: vi.fn(),
    verifiedEmailOf: provider.verifiedEmailOf,
  };
});
vi.mock('@substrat-run/vertical-auth/owner-claim-routes', () => ({ mountOwnerClaim: vi.fn() }));

const { workerDoor } = await import('../src/worker-door.js');
const { problemResponse } = await import('../src/errors.js');

const VERTICAL = 'scope-types';
/** What the fixture's record module checks, and what keys its store's operations. */
const READ_NOTE = permissionKey.parse('scope-type:read-note');

describe("the door's child scope and child store call (K-64, #2995)", () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  /** Holds the record's role in the record child alone; `atHome` holds the home's role in the home alone. */
  const inChild = principalId.parse(ulid());
  const atHome = principalId.parse(ulid());
  const principals: Record<string, string> = { 'child-sub': inChild, 'home-sub': atHome };
  let dir: string;
  let host: SqliteScopeHost;
  let home: ScopeId;
  let record: ScopeId;
  let ledger: ScopeId;
  let strangers: ScopeId;
  const reached: { scope: string; operation: string }[] = [];

  const runner: ScopeStoreRunner = {
    driver: 'recording',
    async start() {},
    async stop() {},
    async invoke(address, request) {
      reached.push({ scope: address.scopeId, operation: request.operation });
      return { result: { answered: request.operation } };
    },
  };

  const signedInAs = (sub: string): AuthSubject => ({ sub, email: `${sub}@example.com`, name: sub, emailVerified: true, sid: `sid-${sub}` });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'door-child-'));
    host = new SqliteScopeHost({ permissions: SCOPE_TYPE_PERMISSIONS, dir, scopeStores: { runners: [{ binding: SCOPE_TYPE_STORE, runner }] } });
    for (const m of SCOPE_TYPE_MODULES) host.registerModule(m);
    await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
    for (const key of ['scope-types', 'scope-type-clinic', 'scope-type-record']) await host.admin.grantEntitlement(staff, t, key);
    for (const key of [SCOPE_TYPE_CLINIC_ROLE, SCOPE_TYPE_RECORD_ROLE]) {
      await host.admin.defineRole(staff, t, { key, permissions: [READ_NOTE], source: 'vertical' });
    }
    const provisioned = async (opts: { scopeType?: string; parentScopeId?: ScopeId } = {}) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL, ...opts });
      await host.admin.activateScope(staff, t, s);
      return s;
    };
    home = await provisioned();
    record = await provisioned({ scopeType: 'record', parentScopeId: home });
    ledger = await provisioned({ scopeType: 'ledger', parentScopeId: home });
    // A second install of the app in the tenant, and its own child.
    strangers = await provisioned({ scopeType: 'record', parentScopeId: await provisioned() });
    const seat = (principal: typeof inChild, roleKey: string, s: ScopeId) =>
      host.admin.assignRole(staff, { principalId: principal, roleKey, node: { tenantId: t, scopeId: s } });
    await seat(inChild, SCOPE_TYPE_RECORD_ROLE, record);
    await seat(inChild, SCOPE_TYPE_RECORD_ROLE, strangers);
    await seat(atHome, SCOPE_TYPE_CLINIC_ROLE, home);
  });

  beforeEach(() => {
    subject = signedInAs('child-sub');
    reached.length = 0;
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Two routes as route code writes them: the child's id is the request's, everything else the route's. */
  const request = async (path: 'note' | 'store', child: string, doors: 'child' | 'none' = 'child') => {
    const opened: unknown[] = [];
    const door = workerDoor<object>({
      directory: () => ({ resolvePrincipal: async (_s: string, sub: string) => principals[sub] ?? null }) as never,
      nodeFor: () => ({ tenantId: t, scopeId: home }),
      hostFor: () =>
        ({
          getScope: (...a: Parameters<SqliteScopeHost['getScope']>) => host.getScope(...a),
          // What only the Durable Object host does locally; nothing here declares a self shape.
          grantSelfShapesLocal: async () => [],
          ...(doors === 'child'
            ? {
                getChildScope: (...a: Parameters<SqliteScopeHost['getChildScope']>) => {
                  opened.push(a);
                  return host.getChildScope(...a);
                },
                getChildScopeStore: (...a: Parameters<SqliteScopeHost['getChildScopeStore']>) => {
                  opened.push(a);
                  return host.getChildScopeStore(...a);
                },
              }
            : {}),
        }) as never,
      envSpec: [],
      // The door makes the routed scope's store calls as the signed-in person; a child's stay the app's.
      storeCalls: () => 'person',
    });
    const app = new Hono<{ Bindings: object }>();
    app.onError((err, c) => problemResponse(c, err));
    app.get('/note/:child', async (c) => c.json((await (await door.child(c, c.req.param('child'))).invoke('scope-type/read-note', { id: 'n1' })) as object));
    app.get('/store/:child', async (c) =>
      c.json(
        (await door.storeCall(c, {
          child: c.req.param('child'),
          mint: 'scope-type/mint',
          mintInput: { binding: SCOPE_TYPE_STORE, operation: 'read' },
          binding: SCOPE_TYPE_STORE,
          operation: 'read',
        })) as object,
      ),
    );
    const res = await app.request(`/${path}/${child}`, {}, {});
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, opened };
  };

  it("invokes in the routed scope's child as the signed-in person, with their verified address", async () => {
    const res = await request('note', record);
    expect(res).toMatchObject({ status: 200, body: { id: 'n1' } });
    expect(res.opened).toEqual([
      [{ parentScopeId: home, actor: { kind: 'person', principal: inChild } }, t, record, { verifiedEmail: 'child-sub@example.com' }],
    ]);
  });

  it("calls the child's own store as the app, with a proof minted in the child, though the door calls for people", async () => {
    const res = await request('store', record);
    expect(res).toMatchObject({ status: 200, body: { answered: 'read' } });
    expect(reached).toEqual([{ scope: record, operation: 'read' }]);
    // No token: nothing asked the issuer for one, and the store door was handed none.
    expect(res.opened[1]).toEqual([{ parentScopeId: home, actor: { kind: 'person', principal: inChild } }, t, record, SCOPE_TYPE_STORE, undefined]);
  });

  describe.each(['note', 'store'] as const)('refuses, at /%s', (path) => {
    it.each<[string, () => { sub: string | null; child: string; doors?: 'none' }, number]>([
      ["another install's child, which the person may read there", () => ({ sub: 'child-sub', child: strangers }), 404],
      ['a scope that does not exist', () => ({ sub: 'child-sub', child: ulid() }), 404],
      ['a child that takes direct requests only', () => ({ sub: 'child-sub', child: ledger }), 403],
      ['a person who holds the key in the parent alone', () => ({ sub: 'home-sub', child: record }), 403],
      ['an id that is no scope id', () => ({ sub: 'child-sub', child: 'nope' }), 400],
      ['nobody signed in', () => ({ sub: null, child: record }), 401],
      ['a host with no child doors', () => ({ sub: 'child-sub', child: record, doors: 'none' }), 503],
    ])('%s', async (_name, arrange, status) => {
      const { sub, child, doors } = arrange();
      subject = sub === null ? null : signedInAs(sub);
      const res = await request(path, child, doors);
      expect(res.status).toBe(status);
      expect(reached).toEqual([]);
    });
  });
});
