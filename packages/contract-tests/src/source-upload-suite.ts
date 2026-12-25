import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
  type SourceUploadProof,
  type SourceUploadRedeemBody,
  type SourceUploadRedeemed,
  type SourceUploadSettleBody,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { SU_PROVIDER, SU_UPLOAD, sourceUploadMod } from './source-upload-module.js';

const refusal = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );
const reasonOf = (e: unknown): unknown => (e as { extensions?: { reason?: unknown } }).extensions?.reason;
const GiB = 1024 * 1024 * 1024;

/**
 * Presigned uploads on every adapter (#4315, `docs/rfc/source-item-presign.md` §5.3, §5.5, §5.10): a
 * person's operation opens an upload session after checking the declared write key on the app's
 * entity, and proves each call of it with a fresh single-use proof; the platform redeems each in that
 * scope, which checks the key again as the proof's minter. Every redemption that does not verify is one
 * `forbidden` with reason `source_upload_refused`.
 *
 * The suite registers `@test/su`. `redeem` and `settle` are the host's `sourceUploadRedeemLocal` and
 * `sourceUploadSettleLocal`, which the deployment's `/internal/source-upload/*` routes will answer.
 * `advance`, where a fixture has a clock it moves (the pure host), holds the expiries; the Durable
 * Object host takes no clock (#956). Each case that mints uses its own person, since a person's open
 * uploads are capped and a Durable Object's clock cannot be moved past a start proof's minute.
 */
export function sourceUploadContractSuite(adapterName: string, makeFixture: () => Promise<SourceUploadFixture>): void {
  describe(`source uploads (#4315): ${adapterName}`, () => {
    let fixture: SourceUploadFixture;
    let host: ScopeHost;
    const staff = platformActorId.parse(ulid());
    const tenant = tenantId.parse(ulid());
    const otherTenant = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    const t2 = scopeId.parse(ulid());
    const nobody: PrincipalId = principalId.parse(ulid()); // holds nothing
    let auditor: PrincipalId; // holds the key, reads the rows
    const folder = { entityType: 'folder', entityId: 'f1' };
    const target = { directory: 'team/films', name: 'holiday.mov', size: 40 * 1024 * 1024, contentType: 'video/quicktime', conflict: 'fail' as const };

    /** A person who holds the write key across the tenant. */
    const uploader = async (): Promise<PrincipalId> => {
      const who = principalId.parse(ulid());
      await host.admin.assignRole(staff, { principalId: who, roleKey: 'uploader', node: { tenantId: tenant, scopeId: null } });
      return who;
    };
    const mint = async (who: PrincipalId, over: Record<string, unknown> = {}, scope = s1): Promise<SourceUploadProof> =>
      (await host.getScope(who, tenant, scope)).invoke<SourceUploadProof>('su/mint', { provider: SU_PROVIDER, connectionId: 'conn-1', entity: folder, ...target, ...over });
    const cont = async (who: PrincipalId, sessionId: string, step: string, scope = s1): Promise<SourceUploadProof> =>
      (await host.getScope(who, tenant, scope)).invoke<SourceUploadProof>('su/continue', { sessionId, step });
    const body = (p: SourceUploadProof, over: Partial<SourceUploadRedeemBody> = {}): SourceUploadRedeemBody => ({
      tenantId: tenant,
      scopeId: s1,
      proof: p.proof,
      provider: p.provider,
      connectionId: p.connectionId,
      sessionId: p.sessionId,
      step: p.step,
      ...(p.target ? { target: p.target } : {}),
      ...over,
    });
    const redeem = (b: SourceUploadRedeemBody) => fixture.redeem(b.scopeId, b);
    const settle = (sessionId: string, event: SourceUploadSettleBody['event'], scope = s1) => fixture.settle(scope, { sessionId, event });
    const multipart = { kind: 'multipart' as const, partSize: 16 * 1024 * 1024, partCount: 3 };
    /** A session started: minted, its start redeemed, and opened by the platform. */
    const started = async (who: PrincipalId): Promise<SourceUploadProof> => {
      const start = await mint(who);
      await redeem(body(start));
      expect(await settle(start.sessionId, { kind: 'started', plan: multipart })).toBe(true);
      return start;
    };
    const rows = async (scope = s1) => (await host.getScope(auditor, tenant, scope)).invoke<Record<string, unknown>[]>('su/rows');
    const row = async (sessionId: string) => (await rows()).find((r) => r.id === sessionId)!;
    const refused = async (attempt: Promise<unknown>, name: string) => {
      const e = await refusal(attempt);
      expect(errorCodeOf(e), name).toBe('forbidden');
      expect(reasonOf(e), name).toBe('source_upload_refused');
    };
    const refusedWith = async (attempt: Promise<unknown>, code: string, reason?: string) => {
      const e = await refusal(attempt);
      expect(errorCodeOf(e)).toBe(code);
      if (reason !== undefined) expect(reasonOf(e)).toBe(reason);
    };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(sourceUploadMod);
      for (const [t, scopes] of [
        [tenant, [s1, s2]],
        [otherTenant, [t2]],
      ] as const) {
        await host.admin.createTenant(staff, { id: t, slug: `su-${t.toLowerCase()}`, name: 'Source uploads' });
        await host.admin.grantEntitlement(staff, t, 'su');
        for (const s of scopes) {
          await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'files' });
          await host.admin.activateScope(staff, t, s);
        }
        await host.admin.defineRole(staff, t, { key: 'uploader', permissions: [SU_UPLOAD], source: 'vertical' });
      }
      auditor = await uploader();
    });
    afterAll(async () => {
      await fixture?.cleanup();
    });

    it("a holder of the key starts an upload, and each step's proof is redeemed once, as its minter", async () => {
      const alice = await uploader();
      const start = await mint(alice);
      expect(start).toMatchObject({ step: 'start', provider: SU_PROVIDER, entity: folder, target, proof: expect.stringMatching(/^sbsu_/) });
      const redeemedStart: SourceUploadRedeemed = await redeem(body(start));
      expect(redeemedStart).toMatchObject({ sessionId: start.sessionId, step: 'start', mintedBy: alice, sessionMintedBy: alice, entity: folder, size: target.size, conflict: 'fail', plan: null });
      await refused(redeem(body(start)), 'a start reused');
      expect(await settle(start.sessionId, { kind: 'started', plan: multipart })).toBe(true);
      for (const step of ['parts', 'status', 'complete', 'abort'] as const) {
        const proof = await cont(alice, start.sessionId, step);
        expect(proof).toMatchObject({ step, sessionId: start.sessionId });
        await expect(redeem(body(proof))).resolves.toMatchObject({ step, mintedBy: alice, plan: multipart });
        await refused(redeem(body(proof)), `${step} reused`);
      }
    });

    it('refuses an altered start (another provider, connection, session, step or file, or no file) and spends nothing', async () => {
      const alice = await uploader();
      const start = await mint(alice);
      const attempts: [string, SourceUploadRedeemBody][] = [
        ['another provider', body(start, { provider: 'acme.other' })],
        ['another connection', body(start, { connectionId: 'conn-2' })],
        ['another session', body(start, { sessionId: ulid() })],
        ['another step', body(start, { step: 'parts' })],
        ['another name', body(start, { target: { ...target, name: 'other.mov' } })],
        ['another directory', body(start, { target: { ...target, directory: 'team' } })],
        ['the name moved into the directory', body(start, { target: { ...target, directory: 'team/films/holiday.mov', name: 'x' } })],
        ['another size', body(start, { target: { ...target, size: target.size + 1 } })],
        ['another type', body(start, { target: { ...target, contentType: 'video/mp4' } })],
        ['another conflict rule', body(start, { target: { ...target, conflict: 'rename' } })],
        ['no file', { ...body(start), target: undefined }],
        ['a made-up secret', body(start, { proof: 'sbsu_' + 'A'.repeat(43) })],
        ['a read proof', body(start, { proof: 'sbsr_' + 'A'.repeat(43) })],
      ];
      for (const [name, b] of attempts) await refused(redeem(b), name);
      await expect(redeem(body(start))).resolves.toMatchObject({ mintedBy: alice });
    });

    it('refuses a proof redeemed in another scope, another tenant, or under another tenant, and spends nothing', async () => {
      const alice = await uploader();
      const start = await mint(alice);
      await refused(redeem(body(start, { scopeId: s2 })), 'another scope');
      await refused(redeem(body(start, { scopeId: t2 })), "another tenant's scope");
      await refused(redeem(body(start, { tenantId: otherTenant })), 'its scope, under another tenant');
      await refused(redeem(body(start, { scopeId: scopeId.parse(ulid()) })), 'no such scope');
      await expect(redeem(body(start))).resolves.toMatchObject({ mintedBy: alice });
    });

    it('opens nothing for a caller without the key, an undeclared provider or another entity type', async () => {
      const alice = await uploader();
      const before = (await rows()).length;
      await refusedWith(mint(nobody), 'permission_denied');
      await refusedWith(mint(alice, { provider: 'acme.other' }), 'forbidden', 'source_write_refused');
      await refusedWith(mint(alice, { entity: { entityType: 'file', entityId: 'x' } }), 'validation_failed');
      expect((await rows()).length).toBe(before);
    });

    it('opens nothing for a name outside the grammar, a size over the declaration, a refused type or a replace', async () => {
      const alice = await uploader();
      const before = (await rows()).length;
      await refusedWith(mint(alice, { directory: 'team/../secret' }), 'validation_failed', 'source_name_refused');
      await refusedWith(mint(alice, { name: 'a/b.mov' }), 'validation_failed', 'source_name_refused');
      await refusedWith(mint(alice, { size: 50 * GiB + 1 }), 'validation_failed', 'source_upload_too_large');
      await refusedWith(mint(alice, { contentType: 'application/pdf' }), 'validation_failed', 'source_type_refused');
      // An active type through a family is refused; the one named exactly is admitted.
      await refusedWith(mint(alice, { contentType: 'text/html' }), 'validation_failed', 'source_type_refused');
      await refusedWith(mint(alice, { conflict: 'replace' }), 'validation_failed');
      expect((await rows()).length).toBe(before);
      await expect(mint(alice, { contentType: 'image/svg+xml', name: 'logo.svg' })).resolves.toMatchObject({ step: 'start' });
    });

    it('lets only the minter continue a session, and admits an abort by any holder of the write key', async () => {
      const alice = await uploader();
      const bob = await uploader();
      const start = await started(alice);
      for (const step of ['parts', 'status', 'complete']) await refusedWith(cont(bob, start.sessionId, step), 'forbidden', 'source_upload_refused');
      await refusedWith(cont(nobody, start.sessionId, 'abort'), 'permission_denied');
      const abort = await cont(bob, start.sessionId, 'abort');
      await expect(redeem(body(abort))).resolves.toMatchObject({ step: 'abort', mintedBy: bob, sessionMintedBy: alice });
      await refusedWith(cont(alice, ulid(), 'parts'), 'forbidden', 'source_upload_refused');
      await refusedWith(cont(alice, start.sessionId, 'start'), 'validation_failed');
    });

    it('refuses to continue a session not yet started, or ended', async () => {
      const alice = await uploader();
      const start = await mint(alice);
      await refusedWith(cont(alice, start.sessionId, 'parts'), 'not_found', 'source_upload_expired');
      await redeem(body(start));
      await settle(start.sessionId, { kind: 'started', plan: multipart });
      const parts = await cont(alice, start.sessionId, 'parts');
      expect(await settle(start.sessionId, { kind: 'ended', outcome: 'aborted' })).toBe(true);
      await refusedWith(cont(alice, start.sessionId, 'parts'), 'not_found', 'source_upload_expired');
      // A proof minted before the session ended redeems nothing after.
      await refused(redeem(body(parts)), 'a proof of an ended session');
    });

    it('checks the key again at every step: a minter who lost it can neither continue nor redeem, and a refused start ends its session', async () => {
      const carol = await uploader();
      const start = await mint(carol);
      const open = await started(carol);
      const parts = await cont(carol, open.sessionId, 'parts');
      await host.admin.unassignRole(staff, { principalId: carol, roleKey: 'uploader', node: { tenantId: tenant, scopeId: null } });
      await refusedWith(cont(carol, open.sessionId, 'parts'), 'permission_denied');
      await refused(redeem(body(parts)), 'a part proof after the key was taken');
      await refused(redeem(body(start)), 'a start after the key was taken');
      expect(await row(start.sessionId)).toMatchObject({ status: 'ended', outcome: 'source_upload_refused' });
      // The open session stays open: its provider upload exists, and only the platform aborts it.
      expect(await row(open.sessionId)).toMatchObject({ status: 'open', outcome: null });
    });

    it("opens or moves nothing for a person's call another app or an agent makes for them (the MCP surface's exchange, a peer): uploads carry the delegation mark on both hosts, as reads do", async () => {
      const alice = await uploader();
      const open = await started(alice);
      const proofsBefore = (await (await host.getScope(auditor, tenant, s1)).invoke<unknown[]>('su/proofs')).length;
      const rowsBefore = await rows();
      for (const delegation of [
        { actor: 'mcp-client', scope: [SU_UPLOAD], client: 'an-mcp-client' },
        { actor: 'another-app', scope: [SU_UPLOAD] },
      ]) {
        const as = async () => host.getScope(alice, tenant, s1, { delegation });
        const attempts: [string, () => Promise<unknown>][] = [
          ['mint', async () => (await as()).invoke('su/mint', { provider: SU_PROVIDER, connectionId: 'conn-1', entity: folder, ...target })],
          ...(['parts', 'status', 'complete', 'abort'] as const).map(
            (step): [string, () => Promise<unknown>] => [step, async () => (await as()).invoke('su/continue', { sessionId: open.sessionId, step })],
          ),
        ];
        for (const [name, attempt] of attempts) {
          const e = await refusal(attempt());
          expect(errorCodeOf(e), `${delegation.actor} ${name}`).toBe('forbidden');
          expect(reasonOf(e), `${delegation.actor} ${name}`).toBe('source_link_delegation');
        }
      }
      // Nothing was written or spent: the same rows, the same proofs.
      expect(await rows()).toEqual(rowsBefore);
      expect((await (await host.getScope(auditor, tenant, s1)).invoke<unknown[]>('su/proofs')).length).toBe(proofsBefore);
      // The person's own session still moves the same upload on.
      await expect(cont(alice, open.sessionId, 'parts')).resolves.toMatchObject({ step: 'parts', sessionId: open.sessionId });
    });

    it.each([
      ['parts', 8],
      ['status', 20],
      ['complete', 5],
    ] as const)("reserves a session's ceiling on '%s' proofs when each is written (%i), before any settles, and never limits aborting", async (step, ceiling) => {
      const frank = await uploader();
      const open = await started(frank); // three planned parts: eight parts calls
      // The ceiling is reached by mints alone: none redeemed, none settled.
      for (let i = 0; i < ceiling; i += 1) await expect(cont(frank, open.sessionId, step)).resolves.toMatchObject({ step });
      await refusedWith(cont(frank, open.sessionId, step), 'rate_limited');
      // Another step of the same session, and the abort, are not held by it.
      await expect(cont(frank, open.sessionId, step === 'status' ? 'parts' : 'status')).resolves.toBeDefined();
      await expect(cont(frank, open.sessionId, 'abort')).resolves.toMatchObject({ step: 'abort' });
    });

    it('the per-session ceiling holds for the whole session: past the proof lifetime the next is still refused, and an ended session leaves no proof rows (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const grace = await uploader();
      const open = await started(grace);
      const proofRows = async (id: string) => (await (await host.getScope(auditor, tenant, s1)).invoke<{ session_id: string }[]>('su/proofs')).filter((r) => r.session_id === id).length;
      for (let i = 0; i < 5; i += 1) await cont(grace, open.sessionId, 'complete');
      fixture.advance(61_000);
      await refusedWith(cont(grace, open.sessionId, 'complete'), 'rate_limited');
      // Another person's mint prunes expired proofs, and this live session's stay.
      await mint(await uploader(), { size: 1 });
      expect(await proofRows(open.sessionId)).toBeGreaterThanOrEqual(6);
      await refusedWith(cont(grace, open.sessionId, 'complete'), 'rate_limited');
      // An expired proof still redeems nothing.
      const stale = await cont(grace, open.sessionId, 'status');
      fixture.advance(61_000);
      await refused(redeem(body(stale, { step: 'status' })), 'an expired status proof');
      // The end of the session takes its proofs with it; a read's, and other sessions', are untouched.
      expect(await settle(open.sessionId, { kind: 'ended', outcome: 'aborted' })).toBe(true);
      expect(await proofRows(open.sessionId)).toBe(0);
    });

    it('caps one person at five open uploads and 100 GiB declared, in a scope', async () => {
      const dave = await uploader();
      await mint(dave, { size: 50 * GiB });
      await mint(dave, { size: 50 * GiB });
      await refusedWith(mint(dave, { size: 1 }), 'rate_limited');
      const erin = await uploader();
      for (let i = 0; i < 5; i += 1) await mint(erin, { size: 1 });
      await refusedWith(mint(erin, { size: 1 }), 'rate_limited');
      // Another scope is another count.
      await expect(mint(erin, { size: 1 }, s2)).resolves.toMatchObject({ step: 'start' });
    });

    it('a session opened by an operation that rolled back leaves no row', async () => {
      const alice = await uploader();
      const before = (await rows()).length;
      const failed = await refusal(
        (await host.getScope(alice, tenant, s1)).invoke('su/mint-then-fail', { provider: SU_PROVIDER, connectionId: 'conn-1', entity: folder, ...target }),
      );
      expect(failed).toBeInstanceOf(Error);
      expect((await rows()).length).toBe(before);
    });

    it('moves a session on once per transition, and its row holds no name, directory, key, proof or link', async () => {
      const alice = await uploader();
      const unstarted = await mint(alice);
      expect(await settle(unstarted.sessionId, { kind: 'started', plan: multipart }), 'a start never redeemed').toBe(false);
      expect(await settle(unstarted.sessionId, { kind: 'ended', outcome: 'completed' }), 'completed before it opened').toBe(false);
      const start = await started(alice);
      expect(await settle(start.sessionId, { kind: 'started', plan: multipart }), 'started twice').toBe(false);
      expect(await settle(start.sessionId, { kind: 'activity', partLinks: 3, resumed: false })).toBe(true);
      expect(await settle(start.sessionId, { kind: 'activity', partLinks: 1, resumed: true })).toBe(true);
      const keyHash = 'a'.repeat(64);
      expect(await settle(start.sessionId, { kind: 'ended', outcome: 'completed', finalSize: target.size, etagHash: 'b'.repeat(64), keyHash })).toBe(true);
      expect(await settle(start.sessionId, { kind: 'ended', outcome: 'aborted' }), 'ended twice').toBe(false);
      expect(await settle(start.sessionId, { kind: 'activity', partLinks: 1, resumed: false }), 'activity after the end').toBe(false);
      expect(await row(start.sessionId)).toMatchObject({
        status: 'ended',
        outcome: 'completed',
        final_size: target.size,
        key_hash: keyHash,
        part_links: 4,
        resumes: 1,
        minted_by: alice,
        conflict: 'fail',
        plan: JSON.stringify(multipart),
      });
      const proofs = await (await host.getScope(auditor, tenant, s1)).invoke<unknown[]>('su/proofs');
      const text = JSON.stringify([await rows(), proofs]);
      for (const leaked of [target.name, target.directory, 'holiday', start.proof, unstarted.proof]) expect(text).not.toContain(leaked);
    });

    it('a proof past its minute is refused, and so is a session idle a day (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const alice = await uploader();
      const late = await mint(alice);
      fixture.advance(61_000);
      await refused(redeem(body(late)), 'an expired start proof');
      const open = await started(alice);
      fixture.advance(24 * 60 * 60 * 1000 + 1000);
      await refusedWith(cont(alice, open.sessionId, 'status'), 'not_found', 'source_upload_expired');
    });

    it('a call keeps a session alive past a day, but never past seven days from its opening (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const alice = await uploader();
      const open = await started(alice);
      for (let day = 0; day < 6; day += 1) {
        fixture.advance(23 * 60 * 60 * 1000);
        await redeem(body(await cont(alice, open.sessionId, 'status')));
      }
      fixture.advance(23 * 60 * 60 * 1000); // 7 days less 7 hours: the 24-hour window would reach past 7 days
      await redeem(body(await cont(alice, open.sessionId, 'status')));
      fixture.advance(8 * 60 * 60 * 1000);
      await refusedWith(cont(alice, open.sessionId, 'status'), 'not_found', 'source_upload_expired');
    });

    it('deletes a session 90 days after its start, at the next mint (a host whose clock the test moves)', async () => {
      if (!fixture.advance) return;
      const alice = await uploader();
      const old = await mint(alice, {}, s2);
      fixture.advance(91 * 24 * 60 * 60 * 1000);
      await mint(alice, {}, s2);
      const kept = await rows(s2);
      expect(kept.find((r) => r.id === old.sessionId)).toBeUndefined();
    });
  });
}

/** What the suite is handed: a host, a clock it may move, and the host's redeem and settle doors. */
export type SourceUploadFixture = ScopeHostFixture & {
  advance?: (ms: number) => void;
  redeem: (scopeId: ScopeId, input: SourceUploadRedeemBody) => Promise<SourceUploadRedeemed>;
  settle: (scopeId: ScopeId, input: Omit<SourceUploadSettleBody, 'scopeId'>) => Promise<boolean>;
};
