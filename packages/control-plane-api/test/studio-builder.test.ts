import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  STUDIO_BUILDER_CONTRACT,
  STUDIO_BUILDER_MEMBER,
  appContractsOf,
  platformActorId,
  scopeId,
  studioBuilderInput,
  studioBuilderOutput,
  tenantId,
  z,
  type ScopeId,
  type ScopeSignIn,
  type TenantId,
} from '@substrat-run/contracts';
import { ControlPlaneError } from '@substrat-run/control-plane-client';
import { mintScopeBuilderToken, verifyScopeBuilderToken } from '../src/scope-builder-token.js';
import { studioBuilderAnswerFor, type StudioBuilderDeps } from '../src/studio-builder.js';

/**
 * D-94: whether a login may build for a scope is the answer of the app holding the scope, through the
 * operation its running version offers `@substrat/studio.builder@1` with. Over a real directory, with
 * the K-67 record, the running version's manifest and the app's operation as fakes. A store is a child
 * scope of its host app's home scope, which is where the sign-in is recorded.
 */

const staff = platformActorId.parse(ulid());
const ISSUER = 'https://login.manager.test';
const VERSION = 'v-1';

let dir: string;
let host: SqliteScopeHost;
const t = tenantId.parse(ulid());
const home = scopeId.parse(ulid());
const store = scopeId.parse(ulid());

let records: Map<ScopeId, ScopeSignIn>;
let manifest: string | null;
let answer: unknown;
let asked: Array<{ scope: string; operation: string; input: unknown }>;

const HOOKS = '@managed-product/hooks@1';
const offering = (operation: string) => {
  const ops = {
    [operation]: { input: studioBuilderInput, output: studioBuilderOutput },
    'managed-product/on-order': { input: z.object({ orderId: z.string() }), output: z.object({ ok: z.boolean() }) },
  };
  return JSON.stringify({
    model: appContractsOf(ops, {
      offers: {
        [STUDIO_BUILDER_CONTRACT]: { operations: { [STUDIO_BUILDER_MEMBER]: operation } },
        [HOOKS]: { operations: { onOrder: 'managed-product/on-order' } },
      },
    }),
  });
};

const deps = (): StudioBuilderDeps => ({
  admin: {
    getTenant: (a, id) => host.admin.getTenant(a, id),
    // The directory records no version for a scope provisioned here; the running one is VERSION.
    getScopeRecord: async (a, tn, s) => {
      const found = await host.admin.getScopeRecord(a, tn, s);
      return found ? { ...found, verticalVersionId: VERSION } : found;
    },
    scopeSignIn: async (_a, _t, s) => records.get(s) ?? null,
    verticalServing: async () => null,
    versionManifest: async (_a, _slug, v) => (v === VERSION ? manifest : null),
    admitStudioBuilder: (a, admission) => host.admin.admitStudioBuilder!(a, admission),
  },
  actor: staff,
  ask: async (scope, operation, input) => {
    asked.push({ scope: scope.id, operation, input });
    return answer;
  },
});

const login = (s: ScopeId, issuer = ISSUER) => ({ issuer, sub: 'person-1', verifiedEmail: 'owner@corner.test', scopeId: s });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cp-studio-builder-'));
  host = new SqliteScopeHost({
    dir,
    permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['store'] }, { name: 'store', modules: [] }] },
  });
  await host.admin.registerVertical(staff, { slug: 'managed-product', name: 'Managed Product', source: 'builtin' });
  await host.admin.createTenant(staff, { id: t, slug: 'corner-shop', name: 'Corner Shop' });
  await host.provisionScope(staff, { tenantId: t, scopeId: home, vertical: 'managed-product' });
  await host.admin.activateScope(staff, t, home);
  await host.provisionScope(staff, { tenantId: t, scopeId: store, vertical: 'managed-product', scopeType: 'store', parentScopeId: home });
  await host.admin.activateScope(staff, t, store);
});
afterAll(async () => {
  await host.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  records = new Map([[home, { issuer: ISSUER, clientId: 'app-client' }]]);
  manifest = offering('managed-product/may-build');
  answer = { allowed: true };
  asked = [];
});

describe('studioBuilderAnswerFor — the app holding the scope answers who may build (D-94)', () => {
  it('asks the operation the running version offers, in the named scope, with the login, and writes each admission', async () => {
    const admissions = async () => host.admin.auditLog(staff, { action: ['admitStudioBuilder'], tenantId: t });
    // What a plugin built here may use comes with the answer: the app's offers, without the platform's own.
    expect(await studioBuilderAnswerFor(deps(), t, login(store))).toEqual({
      allowed: true,
      place: {
        tenant: { slug: 'corner-shop', name: 'Corner Shop' },
        app: 'managed-product',
        offers: { [HOOKS]: { operations: { onOrder: expect.objectContaining({ operation: 'managed-product/on-order' }) } } },
      },
    });
    expect(asked).toEqual([{ scope: store, operation: 'managed-product/may-build', input: login(store) }]);
    expect(await admissions()).toEqual([
      expect.objectContaining({
        tenantId: t,
        scopeId: store,
        vertical: 'managed-product',
        after: { vertical: 'managed-product', versionId: VERSION, issuer: ISSUER, sub: 'person-1' },
      }),
    ]);
    answer = { allowed: false };
    expect(await studioBuilderAnswerFor(deps(), t, login(home))).toEqual({ allowed: false });
    expect(await admissions()).toHaveLength(1);
  });

  it('puts the whole login in the push credential, a verified address or none, so the app can be asked the same again (#4443)', async () => {
    for (const asked of [login(store), { ...login(store), verifiedEmail: null }]) {
      const { pushToken } = await studioBuilderAnswerFor({ ...deps(), mintPushToken: (grant) => mintScopeBuilderToken('test', grant, 0, 1) }, t, asked) as { pushToken: string };
      expect(await verifyScopeBuilderToken('test', pushToken, 0)).toMatchObject(asked);
    }
    // One minted before it carried the address says nothing about it, and is refused rather than read as none.
    const before = await mintScopeBuilderToken('test', { tenantId: t, tenantSlug: 'corner-shop', scopeId: store, issuer: ISSUER, sub: 'person-1' } as never, 0, 1);
    expect(await verifyScopeBuilderToken('test', before, 0)).toBeNull();
  });

  it('knows the issuer however the app was delivered it: a trailing slash and capitals are the same one', async () => {
    records = new Map([[home, { issuer: `${ISSUER.replace('https://login', 'https://Login')}/`, clientId: 'app-client' }]]);
    expect(await studioBuilderAnswerFor(deps(), t, login(store))).toMatchObject({ allowed: true });
  });

  it('lets nobody in, without asking, when the running version does not offer the contract', async () => {
    manifest = JSON.stringify({ model: {} });
    expect(await studioBuilderAnswerFor(deps(), t, login(store))).toEqual({ allowed: false, reason: 'not_offered' });
    expect(asked).toEqual([]);
  });

  it.each([
    ['a login from another issuer than the scope signs in at', () => login(store, 'https://login.elsewhere.test'), 404],
    ['a scope with no recorded sign-in on it or above it', () => (records.clear(), login(store)), 404],
    ['a scope that is not the tenant’s', () => login(scopeId.parse(ulid())), 404],
    ['an answer that is not the contract’s', () => ((answer = { allowed: 'yes' }), login(store)), 502],
  ])('refuses %s', async (_name, input, status) => {
    const err = await studioBuilderAnswerFor(deps(), t, input()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ControlPlaneError);
    expect((err as ControlPlaneError).status).toBe(status);
  });
});
