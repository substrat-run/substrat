/**
 * Contract suite for the SecretBox canary (#3464, kernel `secret-box-canary.ts`) through each adapter's
 * own directory, for both writers a wrong key used to write under itself: a connection's credential
 * (`createConnection`) and a subject's first key (`sealSubjectPayloads`, which the lake's drain calls).
 *
 * What must hold, with a mode set:
 *
 * - **a wrong key waits**: it refuses both writes as a host with no key does
 *   (`SecretBoxUnconfiguredError`), and writes nothing: no connection, no subject key;
 * - **the right key then writes**: the same writes succeed, and what they wrote opens. A subject the
 *   wrong key was refused for opens under the right key, so nothing was minted for them meanwhile;
 * - **seeding is the mode's**: `fresh-only` refuses a directory that already holds a sealed secret and
 *   seeds an empty one; `adopt-oldest` seeds a directory with sealed secrets only from a key that
 *   opens the oldest of them, a connection's credential, a subject's key or a named environment's
 *   secret alike (D-83, #3530), which a wrong key is refused to open too, by its name;
 * - **the preflight seeds nothing** (`HostAdmin.secretBoxCanaryPreflight`), in a mode that would seed
 *   on a seal, and leaves one K-24 access receipt per call, of verdicts only: what it opened (0 or 1),
 *   no secret, no ciphertext, and no tenant, scope, subject or connection id.
 *
 * The fixture owns what differs: how a fresh, empty directory is made, and a host over it holding a
 * given box and mode.
 */
import { describe, it, expect, afterAll } from 'vitest';
import {
  connectionId,
  dataSubjectId,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { previewScopeSlug, ulid, unconfiguredSecretBox, webCryptoSecretBox, type ScopeHost, type SecretBox, type SecretBoxCanaryMode } from '@substrat-run/kernel';

export interface SecretBoxCanaryDirectory {
  /** A host over this directory, holding `box`, told `mode`. */
  host(box: SecretBox, mode: SecretBoxCanaryMode): ScopeHost;
  /** The vertical a scope here is provisioned as. */
  vertical: string;
}

export interface SecretBoxCanaryFixture {
  /** A fresh, empty directory per call. */
  directory(): Promise<SecretBoxCanaryDirectory>;
  cleanup(): Promise<void>;
}

export function secretBoxCanaryContractSuite(adapterName: string, makeFixture: () => Promise<SecretBoxCanaryFixture>): void {
  describe(`the SecretBox canary (#3464): ${adapterName}`, () => {
    let fixture: SecretBoxCanaryFixture | undefined;
    const staff = platformActorId.parse(ulid());
    // One key label for both, as a deployment that replaced its key and kept the default label would.
    const right = webCryptoSecretBox('box', new Uint8Array(32).fill(3));
    const wrong = webCryptoSecretBox('box', new Uint8Array(32).fill(4));
    const refused = { name: 'SecretBoxUnconfiguredError' };

    afterAll(async () => {
      await fixture?.cleanup();
    });

    /** A fresh directory, its one tenant and scope, provisioned by a host holding the right key and no canary. */
    const world = async () => {
      fixture ??= await makeFixture();
      const dir = await fixture.directory();
      const setup = dir.host(right, 'off');
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await setup.admin.createTenant(staff, { id: t, slug: `canary-${t.slice(-6).toLowerCase()}`, name: 'Canary' });
      await setup.provisionScope(staff, { tenantId: t, scopeId: s, vertical: dir.vertical });
      return { dir, setup, t, s };
    };
    const connect = (host: ScopeHost, t: TenantId, provider: string) =>
      host.admin.createConnection(staff, {
        id: connectionId.parse(ulid()),
        tenantId: t,
        vertical: 'canary-vertical',
        provider,
        label: provider,
        scopes: ['read'],
        secret: { accessToken: `token-for-${provider}` },
      });
    const opened = async (host: ScopeHost, t: TenantId, provider: string) => (await host.admin.openConnection(t, 'canary-vertical', provider))?.secret;
    const seal = (host: ScopeHost, t: TenantId, s: ScopeId, subject: string) =>
      host.admin.sealSubjectPayloads(staff, t, s, [{ subjectId: subject, plaintext: `about-${subject}` }]);

    it('a wrong key waits on both writers and writes nothing; the right key then writes, and what it wrote opens', async () => {
      const { dir, setup, t, s } = await world();
      // A deployment from before the canary: one connection, sealed under the right key.
      await connect(setup, t, 'first');

      const wrongHost = dir.host(wrong, 'adopt-oldest');
      const subject = dataSubjectId.parse(ulid());
      await expect(connect(wrongHost, t, 'second')).rejects.toMatchObject(refused);
      await expect(seal(wrongHost, t, s, subject)).rejects.toMatchObject(refused);
      expect(await opened(setup, t, 'second')).toBeUndefined();

      const rightHost = dir.host(right, 'adopt-oldest');
      await connect(rightHost, t, 'second');
      expect(await opened(rightHost, t, 'second')).toEqual({ accessToken: 'token-for-second' });
      const [cell] = await seal(rightHost, t, s, subject);
      // Opens under the right key: nothing was minted for this subject while the wrong key held it.
      expect(await rightHost.admin.openSubjectPayloads(staff, t, s, [{ subjectId: subject, sealed: cell! }])).toEqual([`about-${subject}`]);

      // Seeded now, so the wrong key is refused by the canary itself, in either mode.
      await expect(connect(dir.host(wrong, 'fresh-only'), t, 'third')).rejects.toMatchObject(refused);
    });

    it('seeding: fresh-only seeds only an empty directory, adopt-oldest only from a key that opens the oldest secret', async () => {
      // A directory whose only sealed secret is a subject's key.
      const { dir, setup, t, s } = await world();
      await seal(setup, t, s, dataSubjectId.parse(ulid()));
      await expect(connect(dir.host(right, 'fresh-only'), t, 'x')).rejects.toMatchObject(refused);
      await expect(connect(dir.host(wrong, 'adopt-oldest'), t, 'x')).rejects.toMatchObject(refused);
      await connect(dir.host(right, 'adopt-oldest'), t, 'x');

      // An empty directory: the first key that seals seeds it, and another key is then refused.
      const empty = await world();
      await connect(empty.dir.host(right, 'fresh-only'), empty.t, 'y');
      await expect(connect(empty.dir.host(wrong, 'fresh-only'), empty.t, 'z')).rejects.toMatchObject(refused);
    });

    it('a directory whose only sealed secret is a named environment’s: adopted by the key that opens it, and no other', async () => {
      const { dir, setup, t, s } = await world();
      const preview = scopeId.parse(ulid());
      await setup.provisionScope(staff, {
        tenantId: t, scopeId: preview, vertical: dir.vertical, kind: 'preview', slug: previewScopeSlug(dir.vertical, 'staging'), forkedFrom: s, forkedAt: new Date().toISOString(),
      });
      await setup.admin.activateScope(staff, t, preview);
      const input = { tenantId: t, vertical: dir.vertical, name: 'staging' };
      await setup.admin.defineEnvironment(staff, input);
      await setup.admin.setEnvironmentSecret(staff, input, 'API_TOKEN', 'token-value');

      const wrongHost = dir.host(wrong, 'adopt-oldest');
      await expect(wrongHost.admin.setEnvironmentSecret(staff, input, 'OTHER', 'x')).rejects.toMatchObject(refused);
      await expect(wrongHost.admin.openEnvironmentSecrets(staff, input, ['API_TOKEN'])).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/'API_TOKEN'/) });
      const rightHost = dir.host(right, 'adopt-oldest');
      await rightHost.admin.setEnvironmentSecret(staff, input, 'OTHER', 'x');
      expect(await rightHost.admin.openEnvironmentSecrets(staff, input, ['API_TOKEN', 'OTHER'])).toEqual({ API_TOKEN: 'token-value', OTHER: 'x' });
    });

    it('the preflight seeds nothing, and leaves one access receipt of verdicts: one opened, or none', async () => {
      // A directory whose sealed secrets are a connection's credential and a subject's key.
      const { dir, setup, t, s } = await world();
      await connect(setup, t, 'first');
      await seal(setup, t, s, dataSubjectId.parse(ulid()));
      const ask = async (box: SecretBox, mode: SecretBoxCanaryMode) => {
        const asker = platformActorId.parse(ulid());
        const report = await dir.host(box, mode).admin.secretBoxCanaryPreflight(asker);
        const receipts = await setup.admin.accessLog(staff, { actor: asker, method: 'secretBoxCanaryPreflight' });
        expect(receipts).toHaveLength(1);
        const [receipt] = receipts;
        expect({ tenantId: receipt!.tenantId, scopeId: receipt!.scopeId }).toEqual({ tenantId: null, scopeId: null });
        return { report, params: JSON.parse(receipt!.params!) as unknown, resultCount: receipt!.resultCount };
      };

      // The right key, in the mode whose seal would seed: it opens the oldest secret, and seeds nothing.
      expect(await ask(right, 'adopt-oldest')).toEqual({
        report: {
          mode: 'adopt-oldest',
          keyConfigured: true,
          canary: 'absent',
          oldestSealedSecret: 'opens',
          wouldSeal: { 'fresh-only': expect.stringMatching(/fresh-only/), 'adopt-oldest': true },
        },
        params: { mode: 'adopt-oldest', keyConfigured: true, canary: 'absent', oldestSealedSecret: 'opens' },
        resultCount: 1,
      });
      // A wrong key: both modes would refuse, and it opened nothing.
      expect(await ask(wrong, 'adopt-oldest')).toEqual({
        report: {
          mode: 'adopt-oldest',
          keyConfigured: true,
          canary: 'absent',
          oldestSealedSecret: 'does-not-open',
          wouldSeal: { 'fresh-only': expect.stringMatching(/fresh-only/), 'adopt-oldest': expect.stringMatching(/oldest/) },
        },
        params: { mode: 'adopt-oldest', keyConfigured: true, canary: 'absent', oldestSealedSecret: 'does-not-open' },
        resultCount: 0,
      });
      // No key: nothing to open with, and still one receipt.
      expect(await ask(unconfiguredSecretBox, 'off')).toEqual({
        report: { mode: 'off', keyConfigured: false },
        params: { mode: 'off', keyConfigured: false },
        resultCount: 0,
      });
      // Still no canary after all three, so nothing was seeded.
      expect((await ask(right, 'fresh-only')).report).toMatchObject({ canary: 'absent', oldestSealedSecret: 'opens' });
    });
  });
}
