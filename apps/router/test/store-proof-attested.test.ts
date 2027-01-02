import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { platformActorId, principalId, scopeId, tenantId, type PlatformHostBuild, type StoreProof } from '@substrat-run/contracts';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { counterScopeStoreRunner, SP_CALL, STORE_PROOF_HOST, storeProofMod } from '@substrat-run/contract-tests';
import { manualClock, ulid } from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { handleStoreCall, type StoreCallEnv } from '../src/store-calls.js';

/**
 * K-64 (#4187): for an app `STORE_PROOF_ATTESTED` names, the router asks a deployment whether a proof is
 * live only where the platform's own record of that deployment (its capability record's `platformHost`)
 * names a host build this router trusts. The deployment here is the real thing a platform-host release
 * serves: vertical-host's confirm route over a pure-SQLite scope host with the contract suite's
 * store-proof module, so whether a proof is live is the kernel's answer, never the test's. The record
 * reader stands in for the directory read (`createDeploymentHostReader`), which is a lookup by key.
 */
const vector = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../packages/contracts/test/vectors/scope-store-envelope.json', import.meta.url).href), 'utf8'),
) as { privateKeyPkcs8: string };

const TRUSTED = 'a'.repeat(64);
const REVOKED = 'b'.repeat(64);
const UNKNOWN = 'c'.repeat(64);
const BUILDS: PlatformHostBuild[] = [
  { digest: TRUSTED, version: '0.1.0', state: 'trusted' },
  { digest: REVOKED, version: '0.1.1', state: 'revoked', revoked: { on: '2026-12-01', reason: 'test' } },
];
const DEPLOYMENT = 'docs-serving';
const SECRET = 'platform-secret';

describe('STORE_PROOF_ATTESTED: the platform record decides who may confirm a store proof (K-64, #4187)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-router-attested-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({
    dir,
    scopeStores: { runners: [{ binding: 'GRAPH', runner: counterScopeStoreRunner() }] },
    clock: clock.read,
    ...STORE_PROOF_HOST,
  });
  const staff = platformActorId.parse(ulid());
  const tenantA = tenantId.parse(ulid());
  const tenantB = tenantId.parse(ulid());
  const scopeA = scopeId.parse(ulid());
  const scopeB = scopeId.parse(ulid());
  const alice = principalId.parse(ulid());

  // What a platform-host deployment serves at /internal/store-proof-confirm: vertical-host's route.
  const surface = new Hono<{ Bindings: { PLATFORM_SECRET?: string } }>();
  mountPlatformSurface<{ PLATFORM_SECRET?: string }>(surface, {
    platformSecret: (env) => env.PLATFORM_SECRET,
    hostFor: () => host as never,
    roles: [],
    ownerRoleKey: 'admin',
  });
  let asked = 0;
  let stored = 0;
  const DISPATCH: NonNullable<StoreCallEnv['DISPATCH']> = {
    get: (name) =>
      name === DEPLOYMENT
        ? { fetch: async (request) => (asked++, surface.fetch(request, { PLATFORM_SECRET: SECRET })) }
        : { fetch: async () => (stored++, Response.json({ result: 1 })) },
  };
  const records = new Map<string, { verticalSlug: string; digest: string | null }>([[DEPLOYMENT, { verticalSlug: 'docs', digest: TRUSTED }]]);
  const env = (over: Partial<StoreCallEnv> = {}): StoreCallEnv => ({
    STORE_CALLER_KEY: vector.privateKeyPkcs8,
    // What the platform entry does with a verified ask: it hands the app the value the app's check holds.
    signCall: async (unsigned) => {
      const ask = unsigned();
      ask.headers.set('x-substrat-platform', SECRET);
      return ask;
    },
    DISPATCH,
    STORE_PROOF_ATTESTED: 'canary:docs',
    deploymentHost: async (ref) => records.get(ref),
    platformHostBuilds: BUILDS,
    ...over,
  });
  const callerOf = (tenant = tenantA, scope = scopeA) => ({
    vertical: 'docs',
    tenantId: tenant,
    scopeId: scope,
    stores: [{ binding: 'GRAPH', driver: 'graph' }],
    deploymentRef: DEPLOYMENT,
  });

  /** A proof minted by an operation that checked `sp:call` as alice; `spend` runs the scope's own store door on it. */
  const minted = async (tenant = tenantA, scope = scopeA, spend = true): Promise<string> => {
    const proof = await (await host.getScope(alice, tenant, scope)).invoke<StoreProof>('sp/mint', { binding: 'GRAPH', operation: 'read' });
    if (spend) await (await host.getScopeStore(alice, tenant, scope, 'GRAPH')).invoke('read', undefined, proof);
    return proof.proof;
  };
  const call = (proof: string, e = env(), caller = callerOf()) =>
    handleStoreCall(e, caller, { scopeId: caller.scopeId, binding: 'GRAPH', operation: 'read', proof });
  const counted = async <T>(f: () => Promise<T>): Promise<{ outcome: T; asked: number; stored: number }> => {
    const [a, s] = [asked, stored];
    const outcome = await f();
    return { outcome, asked: asked - a, stored: stored - s };
  };
  const PROOF_REQUIRED = { ok: false, status: 403, code: 'substrat.proof_required' };

  beforeAll(async () => {
    host.registerModule(storeProofMod);
    for (const [tenant, scope] of [[tenantA, scopeA], [tenantB, scopeB]] as const) {
      await host.admin.createTenant(staff, { id: tenant, slug: `att-${tenant.toLowerCase()}`, name: 'Attested' });
      await host.admin.grantEntitlement(staff, tenant, 'sp');
      await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'docs' });
      await host.admin.activateScope(staff, tenant, scope);
      await host.admin.defineRole(staff, tenant, { key: 'caller', permissions: [SP_CALL], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'caller', node: { tenantId: tenant, scopeId: null } });
    }
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('sends a call whose proof the scope door spent, confirmed by a deployment on a trusted build', async () => {
    const proof = await minted();
    expect(await counted(() => call(proof))).toMatchObject({ outcome: { ok: true }, asked: 1, stored: 1 });
  });

  it('refuses a forged proof: one of the minted shape that no operation minted', async () => {
    expect(await counted(() => call('sbsp_' + 'Z'.repeat(43)))).toMatchObject({ outcome: PROOF_REQUIRED, asked: 1, stored: 0 });
  });

  it('refuses a replayed proof: the same spent proof a second time', async () => {
    const proof = await minted();
    expect((await call(proof)).ok).toBe(true);
    expect(await counted(() => call(proof))).toMatchObject({ outcome: PROOF_REQUIRED, asked: 1, stored: 0 });
  });

  it('refuses an expired proof: spent by the door, sent after its minute', async () => {
    const proof = await minted();
    clock.advance(61_000);
    expect(await counted(() => call(proof))).toMatchObject({ outcome: PROOF_REQUIRED, asked: 1, stored: 0 });
  });

  it("refuses a proof another tenant's scope minted and spent, whichever scope the call names", async () => {
    const theirs = await minted(tenantB, scopeB);
    // Named as the caller's own scope: that scope's record has no such proof.
    expect(await counted(() => call(theirs))).toMatchObject({ outcome: PROOF_REQUIRED, asked: 1, stored: 0 });
    // Named as the other tenant's scope: never reached from this dispatch, and never asked.
    const named = await counted(() => handleStoreCall(env(), callerOf(), { scopeId: scopeB, binding: 'GRAPH', operation: 'read', proof: theirs }));
    expect(named).toMatchObject({ outcome: { ok: false, status: 403, code: 'substrat.scope_mismatch' }, asked: 0, stored: 0 });
  });

  it('refuses a proof minted and never spent by the door', async () => {
    expect(await counted(async () => call(await minted(tenantA, scopeA, false)))).toMatchObject({ outcome: PROOF_REQUIRED, asked: 1, stored: 0 });
  });

  it.each([
    ['no record', undefined],
    ['a release on its own entry', { verticalSlug: 'docs', digest: null }],
    ['a revoked build', { verticalSlug: 'docs', digest: REVOKED }],
    ['a build this router has no row for', { verticalSlug: 'docs', digest: UNKNOWN }],
    ["another app's record", { verticalSlug: 'other', digest: TRUSTED }],
  ])('refuses a live proof unsent, and never asks the deployment, for %s', async (_, record) => {
    const proof = await minted();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const outcome = await counted(() => call(proof, env({ deploymentHost: async () => record })));
      expect(outcome).toMatchObject({ outcome: PROOF_REQUIRED, asked: 0, stored: 0 });
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses unsent, as unavailable, when the record cannot be read or no reader is configured', async () => {
    const proof = await minted();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const unreadable = env({ deploymentHost: async () => { throw new Error('directory down'); } });
      expect(await counted(() => call(proof, unreadable))).toMatchObject({ outcome: { ok: false, status: 503 }, asked: 0, stored: 0 });
      expect(await counted(() => call(proof, env({ deploymentHost: undefined })))).toMatchObject({ outcome: { ok: false, status: 503 }, asked: 0, stored: 0 });
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ['unset', undefined],
    ['naming another app', 'canary:other'],
    ['a value it refuses', 'docs,other'],
  ])('keeps the ask as it was for an app it does not name: setting %s', async (_, setting) => {
    const proof = await minted();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const outcome = await counted(() => call(proof, env({ STORE_PROOF_ATTESTED: setting, deploymentHost: async () => undefined })));
      expect(outcome).toMatchObject({ outcome: { ok: true }, asked: 1, stored: 1 });
    } finally {
      warn.mockRestore();
    }
  });

  it('applies to every app with `fleet`', async () => {
    const proof = await minted();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const outcome = await counted(() => call(proof, env({ STORE_PROOF_ATTESTED: 'fleet', deploymentHost: async () => undefined })));
      expect(outcome).toMatchObject({ outcome: PROOF_REQUIRED, asked: 0, stored: 0 });
    } finally {
      warn.mockRestore();
    }
  });
});
