/**
 * A person's files ride the stub they act through (#3140).
 *
 * `ScopeStub.attachments()` is the files surface for the subject the stub already acts as, so the
 * person is the stub's and never a bare argument. It is optional on the type (a stub is an
 * interface a vertical may implement or wrap) and present only on a stub minted for a person
 * acting as themselves: a delegated, system or capability stub has none, because the ceiling and
 * the narrowing those carry are not applied to a files surface minted another way.
 *
 * Both adapters run this suite, so the gate on the stub path is the one `host.attachments`
 * applies, on self-host and in production.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  errorCodeOf,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type PrincipalId,
  type ScopeId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import type { ScopeHostFixture } from './scope-host-suite.js';
import { RET_READ, RET_WRITE, retentionMod, retentionPurgeMod } from './system-remove-module.js';

const MODULE = retentionMod.manifest.id;
const VERTICAL = 'stub-files-vertical';
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

export function stubAttachmentsContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`a person's files ride the stub (#3140): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    let s: ScopeId;
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const alice: PrincipalId = principalId.parse(ulid()); // read + write
    const reader: PrincipalId = principalId.parse(ulid()); // read only
    const entity = { entityType: 'ragreement', entityId: 'o1' };

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(retentionMod);
      host.registerModule(retentionPurgeMod);
      await host.admin.createTenant(staff, { id: t, slug: `stf-${t.toLowerCase()}`, name: 'Stub files' });
      await host.admin.grantEntitlement(staff, t, 'retention');
      await host.provisionBlobStore(staff, { tenantId: t, vertical: VERTICAL, binding: 'ATTACHMENTS' });
      s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: VERTICAL });
      await host.admin.activateScope(staff, t, s);
      await host.admin.defineRole(staff, t, { key: 'writer', permissions: [RET_READ, RET_WRITE], source: 'vertical' });
      await host.admin.defineRole(staff, t, { key: 'viewer', permissions: [RET_READ], source: 'vertical' });
      const node = { tenantId: t, scopeId: null };
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'writer', node });
      await host.admin.assignRole(staff, { principalId: reader, roleKey: 'viewer', node });
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it("a person's stub serves the same files, as that person and under the same gate", async () => {
      const stub = await host.getScope(alice, t, s);
      expect(stub.attachments).toBeTypeOf('function');
      const file = await (await stub.attachments!()).upload({
        entity,
        filename: 'mandate.txt',
        contentType: 'text/plain',
        visibility: 'internal',
        body: bytes('mandate'),
      });
      expect(file.createdBy).toBe(alice);
      // The host verb and the stub path reach one store.
      expect(Buffer.from((await (await host.attachments(alice, t, s)).open(file.id))!.body).toString()).toBe('mandate');

      // A person without the write key is refused on the stub path as on the host's.
      const readerFiles = await (await host.getScope(reader, t, s)).attachments!();
      expect((await readerFiles.open(file.id))?.record.id).toBe(file.id);
      let refused: unknown;
      try {
        await readerFiles.upload({ entity, filename: 'x.txt', contentType: 'text/plain', visibility: 'internal', body: bytes('x') });
      } catch (e) {
        refused = e;
      }
      expect(errorCodeOf(refused)).toBe('permission_denied');
    });

    it('a stub held past a suspension serves no files, as the host verb does not', async () => {
      const s2 = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s2, vertical: VERTICAL });
      await host.admin.activateScope(staff, t, s2);
      const stub = await host.getScope(alice, t, s2);
      expect(await stub.attachments!()).toBeDefined();
      await host.admin.suspendScope(staff, t, s2);
      await expect(host.attachments(alice, t, s2)).rejects.toThrow();
      await expect(stub.attachments!()).rejects.toThrow();
      await host.admin.unsuspendScope(staff, t, s2);
      expect(await stub.attachments!()).toBeDefined();
    });

    it('an impersonated stub has no files', async () => {
      const session = await host.admin.beginImpersonation(staff, { tenantId: t, scopeId: s, principal: alice, reason: 'support request' });
      expect((await host.getImpersonatedScope(session.id, t, s)).attachments).toBeUndefined();
    });

    it('a stub that is not a person acting as themselves has no files', async () => {
      expect((await host.getSystemScope(MODULE, t, s)).attachments).toBeUndefined();
      const delegated = await host.getScope(alice, t, s, { delegation: { actor: 'app', scope: [RET_READ] } });
      expect(delegated.attachments).toBeUndefined();
    });
  });
}
