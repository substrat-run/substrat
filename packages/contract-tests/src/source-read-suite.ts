import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type SourceReadProof,
  type SourceReadRedeemBody,
  type SourceReadRedeemed,
  type SourceReadSettleBody,
} from '@substrat-run/contracts';
import { SOURCE_PROCESS_PER_PERSON_PER_MINUTE, ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { SR_PROVIDER, SR_READ, sourceReadMod } from './source-read-module.js';

const refusal = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );
const reasonOf = (e: unknown): unknown => (e as { extensions?: { reason?: unknown } }).extensions?.reason;

/**
 * Presigned source reads on every adapter (#4315, `docs/rfc/source-item-presign.md` §4.2, §4.8): a
 * person's operation mints a single-use proof after checking the declared key on the app's entity,
 * and the platform redeems it in that scope, which checks the key again as the minter. Every
 * redemption that does not verify is one `forbidden` with reason `source_read_refused`.
 *
 * The fixture registers nothing: the suite registers `@test/sr`. `redeem` and `settle` are the host's
 * `sourceReadRedeemLocal` and `sourceReadSettleLocal`, which the deployment's
 * `/internal/source-read/*` routes answer. `advance`, where a fixture has a clock it moves (the pure
 * host), holds the expiry; the Durable Object host takes no clock (#956).
 */
export function sourceReadContractSuite(adapterName: string, makeFixture: () => Promise<SourceReadFixture>): void {
  describe(`source reads (#4315): ${adapterName}`, () => {
    let fixture: SourceReadFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const tenant = tenantId.parse(ulid());
    const otherTenant = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    const t2 = scopeId.parse(ulid());
    const alice: PrincipalId = principalId.parse(ulid()); // holds sr:read
    const carol: PrincipalId = principalId.parse(ulid()); // holds sr:read until a case takes it away
    const nobody: PrincipalId = principalId.parse(ulid()); // holds nothing
    const item = 'team/reports/report.pdf';
    const file = { entityType: 'file', entityId: 'f1' };

    const mint = async (who: PrincipalId, over: Record<string, unknown> = {}, scope = s1, t = tenant): Promise<SourceReadProof> =>
      (await host.getScope(who, t, scope)).invoke<SourceReadProof>('sr/mint', {
        provider: SR_PROVIDER,
        connectionId: 'conn-1',
        itemId: item,
        entity: file,
        ...over,
      });
    const body = (p: SourceReadProof, over: Partial<SourceReadRedeemBody> = {}): SourceReadRedeemBody => ({
      tenantId: tenant,
      scopeId: s1,
      proof: p.proof,
      provider: p.provider,
      connectionId: p.connectionId,
      itemId: p.itemId,
      ...over,
    });
    const redeem = (b: SourceReadRedeemBody) => fixture.redeem(b.scopeId, b);
    const rows = async (scope = s1, t = tenant) =>
      (await host.getScope(alice, t, scope)).invoke<Record<string, unknown>[]>('sr/rows');
    const refused = async (attempt: Promise<unknown>, name: string) => {
      const e = await refusal(attempt);
      expect(errorCodeOf(e), name).toBe('forbidden');
      expect(reasonOf(e), name).toBe('source_read_refused');
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(sourceReadMod);
      for (const [t, scopes] of [
        [tenant, [s1, s2]],
        [otherTenant, [t2]],
      ] as const) {
        await host.admin.createTenant(staff, { id: t, slug: `sr-${t.toLowerCase()}`, name: 'Source reads' });
        await host.admin.grantEntitlement(staff, t, 'sr');
        for (const s of scopes) {
          await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'files' });
          await host.admin.activateScope(staff, t, s);
        }
        await host.admin.defineRole(staff, t, { key: 'reader', permissions: [SR_READ], source: 'vertical' });
        await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t, scopeId: null } });
      }
      await host.admin.assignRole(staff, { principalId: carol, roleKey: 'reader', node: { tenantId: tenant, scopeId: null } });
    });
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it('a holder of the key mints a proof the platform redeems once, as its minter, for its entity', async () => {
      const proof = await mint(alice, { inline: true });
      expect(proof).toMatchObject({ provider: SR_PROVIDER, connectionId: 'conn-1', itemId: item, entity: file, proof: expect.stringMatching(/^sbsr_/) });
      const redeemed: SourceReadRedeemed = await redeem(body(proof));
      expect(redeemed).toMatchObject({ mintedBy: alice, entity: file, audience: 'browser', inline: true });
      await refused(redeem(body(proof)), 'reused');
    });

    it('refuses an altered proof (another provider, connection or item, a malformed or made-up secret) and spends nothing', async () => {
      const proof = await mint(alice);
      const attempts: [string, SourceReadRedeemBody][] = [
        ['another provider', body(proof, { provider: 'acme.other' })],
        ['another connection', body(proof, { connectionId: 'conn-2' })],
        ['another item', body(proof, { itemId: 'team/reports/other.pdf' })],
        ['a folder above the item', body(proof, { itemId: 'team/reports' })],
        ['a made-up secret', body(proof, { proof: 'sbsr_' + 'A'.repeat(43) })],
        ['a malformed secret', body(proof, { proof: 'sbsr_short' })],
        ['a store proof', body(proof, { proof: 'sbsp_' + 'A'.repeat(43) })],
      ];
      for (const [name, b] of attempts) await refused(redeem(b), name);
      // None of them spent it.
      await expect(redeem(body(proof))).resolves.toMatchObject({ mintedBy: alice });
    });

    it('refuses a proof redeemed in another scope of the tenant, in another tenant or under another tenant, and spends nothing', async () => {
      const proof = await mint(alice);
      await refused(redeem(body(proof, { scopeId: s2 })), 'another scope');
      await refused(redeem(body(proof, { scopeId: t2 })), "another tenant's scope");
      await refused(redeem(body(proof, { tenantId: otherTenant })), 'its scope, named under another tenant');
      await refused(redeem(body(proof, { tenantId: otherTenant, scopeId: t2 })), "another tenant's scope, under that tenant");
      await refused(redeem(body(proof, { scopeId: scopeId.parse(ulid()) })), 'no such scope');
      await expect(redeem(body(proof))).resolves.toMatchObject({ mintedBy: alice });
    });

    it("refuses a proof whose minter lost the key since the mint, spends it, and settles its row so", async () => {
      const proof = await mint(carol);
      await host.admin.unassignRole(staff, { principalId: carol, roleKey: 'reader', node: { tenantId: tenant, scopeId: null } });
      await refused(redeem(body(proof)), 'key taken away');
      await host.admin.assignRole(staff, { principalId: carol, roleKey: 'reader', node: { tenantId: tenant, scopeId: null } });
      await refused(redeem(body(proof)), 'spent by the refused redemption');
      const row = (await rows()).find((r) => r.minted_by === carol);
      expect(row).toMatchObject({ outcome: 'source_read_refused' });
      expect(row?.redeemed_at).not.toBeNull();
    });

    it('mints nothing for a caller without the key, an undeclared provider, another entity type or an item outside the grammar', async () => {
      const before = (await rows()).length;
      expect(errorCodeOf(await refusal(mint(nobody)))).toBe('permission_denied');
      const undeclared = await refusal(mint(alice, { provider: 'acme.other' }));
      expect(errorCodeOf(undeclared)).toBe('forbidden');
      expect(reasonOf(undeclared)).toBe('source_read_refused');
      expect(errorCodeOf(await refusal(mint(alice, { entity: { entityType: 'folder', entityId: 'x' } })))).toBe('validation_failed');
      expect(errorCodeOf(await refusal(mint(alice, { itemId: 'team/../secret.pdf' })))).toBe('validation_failed');
      expect((await rows()).length).toBe(before);
    });

    it("mints nothing for a person's call another app or an agent makes for them (the MCP surface's exchange, a peer)", async () => {
      const before = (await rows()).length;
      for (const delegation of [
        { actor: 'mcp-client', scope: [SR_READ], client: 'an-mcp-client' },
        { actor: 'another-app', scope: [SR_READ] },
      ]) {
        const e = await refusal(
          (await host.getScope(alice, tenant, s1, { delegation })).invoke('sr/mint', { provider: SR_PROVIDER, connectionId: 'conn-1', itemId: item, entity: file }),
        );
        expect(errorCodeOf(e), delegation.actor).toBe('forbidden');
        expect(reasonOf(e), delegation.actor).toBe('source_link_delegation');
      }
      expect((await rows()).length).toBe(before);
    });

    it("a proof minted for 'process' redeems as one, and each audience has its own cap a minute per person", async () => {
      const proof = await mint(alice, { audience: 'process' }, s2);
      expect(proof.audience).toBe('process');
      expect(await fixture.redeem(s2, body(proof, { scopeId: s2 }))).toMatchObject({ audience: 'process', inline: false });
      const many = async (audience: string, times: number) =>
        (await host.getScope(alice, otherTenant, t2)).invoke<{ minted: number; refused: string | null }>('sr/mint-many', {
          provider: SR_PROVIDER,
          connectionId: 'conn-1',
          itemId: item,
          entity: file,
          audience,
          times,
        });
      expect(await many('process', SOURCE_PROCESS_PER_PERSON_PER_MINUTE + 1)).toEqual({ minted: SOURCE_PROCESS_PER_PERSON_PER_MINUTE, refused: 'rate_limited' });
      // The browser cap is counted apart, so a person's previews do not take their clicks.
      expect(await many('browser', 1)).toEqual({ minted: 1, refused: null });
      expect(await many('elsewhere', 1)).toEqual({ minted: 0, refused: 'validation_failed' });
    });

    it('a proof minted by an operation that rolled back leaves no row to redeem', async () => {
      const before = (await rows()).length;
      const failed = await refusal(
        (await host.getScope(alice, tenant, s1)).invoke('sr/mint-then-fail', { provider: SR_PROVIDER, connectionId: 'conn-1', itemId: item, entity: file }),
      );
      expect(failed).toBeInstanceOf(Error);
      expect((await rows()).length).toBe(before);
    });

    it('settles a redeemed row once, never one unredeemed, and the row holds no item id, path, secret or link', async () => {
      const proof = await mint(alice);
      const unredeemed = await mint(alice);
      const redeemed = await redeem(body(proof));
      const settle = (b: Omit<SourceReadSettleBody, 'scopeId'>) => fixture.settle(s1, b);
      expect(await settle({ readId: redeemed.readId, outcome: 'issued', linkExpiresAt: '2026-12-24T12:01:00.000Z', size: 10 })).toBe(true);
      expect(await settle({ readId: redeemed.readId, outcome: 'source_item_gone' })).toBe(false);
      const unredeemedRow = (await rows()).at(-1)!;
      expect(await settle({ readId: unredeemedRow.id as string, outcome: 'issued' })).toBe(false);
      const row = (await rows()).find((r) => r.id === redeemed.readId)!;
      expect(row).toMatchObject({ outcome: 'issued', link_expires_at: '2026-12-24T12:01:00.000Z', size: 10, minted_by: alice, entity_id: 'f1' });
      const text = JSON.stringify(await rows());
      for (const leaked of [item, 'report.pdf', proof.proof, unredeemed.proof]) expect(text).not.toContain(leaked);
    });

    it('a proof past its minute is refused (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const proof = await mint(alice);
      fixture.advance(61_000);
      await refused(redeem(body(proof)), 'expired');
    });

    it('deletes a row 90 days after its mint, at the next mint (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const s = s2;
      const old = await mint(alice, {}, s);
      fixture.advance(91 * 24 * 60 * 60 * 1000);
      await mint(alice, {}, s);
      const kept = await rows(s);
      expect(kept).toHaveLength(1);
      expect(JSON.stringify(kept)).not.toContain(old.expiresAt);
    });
  });
}

/** What the suite is handed: a host, a clock it may move, and the host's redeem and settle doors. */
export type SourceReadFixture = ScopeHostFixture & {
  advance?: (ms: number) => void;
  redeem: (scopeId: ScopeId, input: SourceReadRedeemBody) => Promise<SourceReadRedeemed>;
  settle: (scopeId: ScopeId, input: Omit<SourceReadSettleBody, 'scopeId'>) => Promise<boolean>;
};
