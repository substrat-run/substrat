import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { MAIL_IN_PROVIDER, type ConnectionId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { registryStub, tenantDirectoryStub } from '../src/directory-objects.js';

/**
 * K-68, toward 3f: a provider's callback names a connection id and a delivered mail names a minted tag,
 * neither a tenant. Each tenant's object claims both in the registry, which then answers whose they are.
 */
const NOW = '2026-12-11T00:00:00.000Z';
const registry = () => registryStub(env.DIRECTORY_REGISTRY);
const id = () => ulid() as ConnectionId;

const directoryWith = async () => {
  const directory = env.MIRROR_CONTROL_PLANE.get(env.MIRROR_CONTROL_PLANE.idFromName(`lookup-${ulid()}`));
  const t = ulid();
  await directory.createTenant(t, `l-${t.toLowerCase()}`, 'Lookup', NOW);
  const connect = (connection: string, provider: string, externalAccountRef: string | null) =>
    directory.insertConnection({
      id: connection, tenantId: t, vertical: 'acme', provider, label: provider, externalAccountRef, scopes: '[]', expiresAt: null,
      createdBy: 'p', createdAt: NOW, keyId: 'k', ciphertext: 'sealed', ownerScopeId: null,
    });
  /** `DIRECTORY_CONNECTION_LOOKUP` for this directory alone: its environment is its own copy (`MirrorControlPlaneDO`). */
  const lookup = (mode: string) =>
    runInDurableObject(directory, (cp) => void Reflect.set((cp as unknown as { env: object }).env, 'DIRECTORY_CONNECTION_LOOKUP', mode));
  return { directory, t, connect, lookup, object: tenantDirectoryStub(env.TENANT_DIRECTORY, t, 'global') };
};

describe('the registry’s lookup of a connection and a mail address (K-68)', () => {
  it('claims a connection’s id and a mail address’s tag, a claim missing from an older fill at the next write, and frees both with the row', async () => {
    const { directory, t, connect, object } = await directoryWith();
    const [fortnox, mail, tag] = [id(), id(), `docs-${ulid().toLowerCase()}`];
    await connect(fortnox, 'fortnox', '5566');
    await connect(mail, MAIL_IN_PROVIDER, tag);
    await directory.settleDirectoryMirror();
    for (const [namespace, key] of [['connection', fortnox], ['connection', mail], ['mail-address', tag]] as const) {
      expect(await registry().readClaim(namespace, key)).toMatchObject({ holder: t, state: 'confirmed' });
    }
    // Only a minted address is claimed by its account: two tenants may connect one company elsewhere.
    expect(await registry().readClaim('mail-address', '5566')).toBeNull();

    // An object filled before these claims existed: the row is there and neither the crossing nor the claim is.
    const claim = (await registry().readClaim('connection', fortnox))!;
    await runInDurableObject(object, (_i, state) => void state.storage.sql.exec(`DELETE FROM _substrat_directory_crossings WHERE crossing_id = ?`, claim.claimId));
    await registry().releaseClaim({ namespace: 'connection', key: fortnox, claimId: claim.claimId });
    await directory.recordConnectionUse(fortnox, null, NOW, t);
    await directory.settleDirectoryMirror();
    expect(await registry().readClaim('connection', fortnox)).toMatchObject({ holder: t, state: 'confirmed' });

    await runInDurableObject(directory, (_i, state) => void state.storage.sql.exec(`DELETE FROM _substrat_connections WHERE id = ?`, mail));
    await directory.settleDirectoryMirror();
    expect(await registry().readClaim('connection', mail)).toBeNull();
    expect(await registry().readClaim('mail-address', tag)).toBeNull();
  });

  it('answers from the directory’s copy until switched, then from the registry, and from the copy where the registry has no claim', async () => {
    const { directory, t, connect, lookup } = await directoryWith();
    // Held by the directory and not claimed yet; and claimed, with no copy here: what each side alone knows.
    const [unclaimed, claimedOnly, tag] = [id(), id(), `docs-${ulid().toLowerCase()}`];
    await runInDurableObject(directory, (cp) => void Reflect.set((cp as unknown as { directoryMirror: { kick(): void } }).directoryMirror, 'kick', () => undefined));
    await connect(unclaimed, 'scrive', null);
    await registry().claim({ namespace: 'connection', key: claimedOnly, claimId: ulid(), holder: t, leaseMs: 60_000 });
    await registry().claim({ namespace: 'mail-address', key: tag, claimId: ulid(), holder: t, leaseMs: 60_000 });
    const answers = async () => [
      await directory.connectionTenant({ connectionId: unclaimed }),
      await directory.connectionTenant({ connectionId: claimedOnly }),
      await directory.connectionTenant({ mailAddress: tag }),
      await directory.connectionTenant({ connectionId: id() }),
    ];
    expect(await answers()).toEqual([t, null, null, null]);
    await lookup('compare');
    expect(await answers()).toEqual([t, null, null, null]);
    await lookup('registry');
    expect(await answers()).toEqual([t, t, t, null]);
  });
});
