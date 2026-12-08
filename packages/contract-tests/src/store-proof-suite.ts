import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type StoreProof,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost, type ScopeStoreRunner } from '@substrat-run/kernel';
import { counterScopeStoreRunner } from './counter-runner.js';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { SP_CALL, storeProofMod } from './store-proof-module.js';

const refusal = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );
const reasonOf = (e: unknown): unknown => (e as { extensions?: { reason?: unknown } }).extensions?.reason;

/**
 * Store proofs on every adapter (#2996, K-64), under `transport: 'binding'`: a store call needs a
 * proof an operation minted after checking the declared key, and the host's door spends it before it
 * reaches the store. The fixture is handed the runner and must give its host
 * `STORE_PROOF_HOST`'s keys (`permissions.stores`) and a real checker, not the allow-all one.
 *
 * `advance`, where a fixture has a clock it moves (the pure host), holds the expiry; the Durable
 * Object host takes no clock (#956), so there the expiry is held by the pure host alone, as
 * `grantExpiryContractSuite` is.
 *
 * `confirm` is the host's `storeProofConfirmLocal`: the router's ask (B5) whether a proof is one the
 * scope's door spent, which `/internal/store-proof-confirm` answers.
 */
export function storeProofContractSuite(
  adapterName: string,
  makeFixture: (scopeStores: { runners: { binding: string; runner: ScopeStoreRunner }[] }) => Promise<StoreProofFixture>,
): void {
  describe(`store proofs (#2996, K-64): ${adapterName}`, () => {
    let fixture: StoreProofFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const tenant = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    const alice: PrincipalId = principalId.parse(ulid()); // holds sp:call
    const bob: PrincipalId = principalId.parse(ulid()); // holds sp:call too
    const nobody: PrincipalId = principalId.parse(ulid()); // holds nothing

    const mint = async (who: PrincipalId, operation: string, scope = s1, binding = 'GRAPH'): Promise<StoreProof> =>
      (await host.getScope(who, tenant, scope)).invoke<StoreProof>('sp/mint', { binding, operation });
    const store = (who: PrincipalId, scope = s1) => host.getScopeStore(who, tenant, scope, 'GRAPH');
    const read = async (scope = s1) => (await store(alice, scope)).invoke('read', undefined, await mint(alice, 'read', scope));

    beforeAll(async () => {
      fixture = await makeFixture({ runners: [{ binding: 'GRAPH', runner: counterScopeStoreRunner() }] });
      host = fixture.host;
      host.registerModule(storeProofMod);
      await host.admin.createTenant(staff, { id: tenant, slug: `sp-${tenant.toLowerCase()}`, name: 'Store proofs' });
      await host.admin.grantEntitlement(staff, tenant, 'sp');
      for (const s of [s1, s2]) {
        await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical: 'docs' });
        await host.admin.activateScope(staff, tenant, s);
      }
      await host.admin.defineRole(staff, tenant, { key: 'caller', permissions: [SP_CALL], source: 'vertical' });
      for (const who of [alice, bob]) {
        await host.admin.assignRole(staff, { principalId: who, roleKey: 'caller', node: { tenantId: tenant, scopeId: null } });
      }
    });
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it('a holder of the key mints a proof that makes one call, and the same proof again is refused unsent', async () => {
      const proof = await mint(alice, 'increment');
      expect(proof).toMatchObject({ binding: 'GRAPH', operation: 'increment', proof: expect.stringMatching(/^sbsp_/) });
      const before = (await read()) as number;
      const door = await store(alice);
      expect(await door.invoke('increment', { by: 2 }, proof)).toBe(before + 2);
      const replay = await refusal(door.invoke('increment', { by: 2 }, proof));
      expect(errorCodeOf(replay)).toBe('forbidden');
      expect(reasonOf(replay)).toBe('store_proof_refused');
      expect(await read()).toBe(before + 2);
    });

    it('refuses, before the store is reached, a call with no proof, a malformed one, or one minted for another operation, binding, principal or scope', async () => {
      const before = (await read()) as number;
      const door = await store(alice);
      const attempts: [string, () => Promise<unknown>][] = [
        ['none', () => (door.invoke as (...a: unknown[]) => Promise<unknown>)('increment', { by: 1 })],
        ['malformed', () => door.invoke('increment', { by: 1 }, 'sbsp_not-a-proof')],
        ['unknown', () => door.invoke('increment', { by: 1 }, 'sbsp_' + 'A'.repeat(43))],
        ['another operation', async () => door.invoke('increment', { by: 1 }, await mint(alice, 'read'))],
        ['another binding', async () => door.invoke('increment', { by: 1 }, await mint(alice, 'increment', s1, 'A'))],
        ['another principal', async () => (await store(bob)).invoke('increment', { by: 1 }, await mint(alice, 'increment'))],
        ['another scope', async () => door.invoke('increment', { by: 1 }, await mint(alice, 'increment', s2))],
      ];
      for (const [name, attempt] of attempts) {
        const refused = await refusal(attempt());
        expect(errorCodeOf(refused), name).toBe('forbidden');
        expect(reasonOf(refused), name).toBe('store_proof_refused');
      }
      expect(await read()).toBe(before);
    });

    it("refuses a store door asked for with a person's token, since no router here verifies it (K-67), and spends nothing", async () => {
      const before = (await read()) as number;
      const proof = await mint(alice, 'increment');
      const refused = await refusal(host.getScopeStore(alice, tenant, s1, 'GRAPH', { onBehalf: { token: 'a.person.token' } }));
      expect(errorCodeOf(refused)).toBe('forbidden');
      expect(String((refused as Error).message)).not.toContain('a.person.token');
      // The proof was not spent: the same call without the token is made, as the app.
      expect(await (await store(alice)).invoke('increment', { by: 1 }, proof)).toBe(before + 1);
    });

    it('mints nothing for a caller without the key, or for a store operation with no declared key', async () => {
      expect(errorCodeOf(await refusal(mint(nobody, 'increment')))).toBe('permission_denied');
      expect(errorCodeOf(await refusal(mint(alice, 'guarded')))).toBe('permission_denied');
      const unkeyed = await refusal(mint(alice, 'undeclared'));
      expect(errorCodeOf(unkeyed)).toBe('forbidden');
      expect(reasonOf(unkeyed)).toBe('store_proof_refused');
    });

    it('a proof minted by an operation that rolled back leaves no row to redeem', async () => {
      const count = async () => (await host.getScope(alice, tenant, s1)).invoke<number>('sp/count');
      await mint(alice, 'read');
      const before = await count();
      expect(before).toBeGreaterThan(0);
      const failed = await refusal(
        (await host.getScope(alice, tenant, s1)).invoke('sp/mint-then-fail', { binding: 'GRAPH', operation: 'increment' }),
      );
      expect(failed).toBeInstanceOf(Error);
      expect(await count()).toBe(before);
    });

    it("the router's ask (B5) confirms once a proof the door spent, for its binding and operation, and never spends one", async () => {
      const ask = (proof: StoreProof | string, scope = s1, operation = 'increment', binding = 'GRAPH') =>
        refusal(fixture.confirm(scope, { proof: typeof proof === 'string' ? proof : proof.proof, binding, operation }));
      const refusedAsk = async (attempt: Promise<unknown>, name: string) => {
        const refused = await attempt;
        expect(errorCodeOf(refused), name).toBe('forbidden');
        expect(reasonOf(refused), name).toBe('store_proof_refused');
      };
      // Minted and not yet spent: the door has not sent it, so the router is not to send it either.
      const unspent = await mint(alice, 'increment');
      await refusedAsk(ask(unspent), 'unspent');
      await refusedAsk(ask('sbsp_' + 'A'.repeat(43)), 'made up');
      // The ask spent nothing: the door still makes the call with it, and then the ask confirms it.
      const before = (await read()) as number;
      expect(await (await store(alice)).invoke('increment', { by: 1 }, unspent)).toBe(before + 1);
      await refusedAsk(ask(unspent, s2), 'another scope');
      await refusedAsk(ask(unspent, s1, 'read'), 'another operation');
      await refusedAsk(ask(unspent, s1, 'increment', 'A'), 'another binding');
      expect(await ask(unspent)).toBeUndefined();
      await refusedAsk(ask(unspent), 'confirmed already');
    });

    it("the router's ask refuses a spent proof past its minute (a host whose clock the test moves)", async () => {
      if (!fixture.advance) return;
      const proof = await mint(alice, 'increment');
      await (await store(alice)).invoke('increment', { by: 1 }, proof);
      fixture.advance(61_000);
      const refused = await refusal(fixture.confirm(s1, { proof: proof.proof, binding: 'GRAPH', operation: 'increment' }));
      expect(reasonOf(refused)).toBe('store_proof_refused');
    });

    it('a proof past its expiry is refused (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const proof = await mint(alice, 'increment');
      fixture.advance(61_000);
      const refused = await refusal((await store(alice)).invoke('increment', { by: 1 }, proof));
      expect(reasonOf(refused)).toBe('store_proof_refused');
    });
  });
}

/** What the suite is handed: a host, a clock it may move, and the host's answer to the router's ask. */
export type StoreProofFixture = ScopeHostFixture & {
  advance?: (ms: number) => void;
  confirm: (scopeId: ScopeId, input: { proof: string; binding: string; operation: string }) => Promise<void>;
};
