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
 *   opens the oldest of them, a connection's credential or a subject's key alike.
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
import { ulid, webCryptoSecretBox, type ScopeHost, type SecretBox, type SecretBoxCanaryMode } from '@substrat-run/kernel';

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
  });
}
