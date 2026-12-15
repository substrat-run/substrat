import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { connectionId, permissionKey, platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';

/**
 * K-68, toward 3f: a caller that names a connection's tenant has it named on every directory call the
 * host makes for it. `directory-cutover.test.ts` holds the directory's side, which refuses another tenant's.
 */
it('a connection’s tenant is named on every directory call through its life (K-68)', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  const staff = platformActorId.parse(ulid());
  const [t, s, id] = [tenantId.parse(ulid()), scopeId.parse(ulid()), connectionId.parse(ulid())];
  const [of, node, permission] = [{ tenantId: t }, { tenantId: t, scopeId: s }, permissionKey.parse('perm:use')];
  await host.admin.createTenant(staff, { id: t, slug: `c-${t.toLowerCase()}`, name: 'C' });
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'acme' });
  await host.admin.activateScope(staff, t, s);
  await host.admin.createConnection(staff, { id, tenantId: t, vertical: 'acme', provider: 'fortnox', label: 'F', secret: { token: 'one' }, createdBy: staff });

  await host.admin.connectionSealingKey(id, of);
  await host.admin.connectionSealingKeys(t, 'acme');
  await host.admin.updateConnectionSecret(staff, id, { token: 'two' }, undefined, { tenantId: t });
  await host.admin.grantToConnection(staff, { connectionId: id, permission, node, grantedBy: staff });
  expect((await host.getConnectorScope(id, s, of)).scopeId).toBe(s);
  await host.admin.revokeFromConnection(staff, { connectionId: id, permission, node, revokedBy: staff });
  await host.admin.revokeConnection(staff, id, of);

  // The host's directory is the one object it names itself; nothing else in this file reaches it.
  const directory = env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane'));
  const seen = await runInDurableObject(directory, (cp, { storage }) => ({
    unnamed: [...(cp as unknown as { unnamedConnectionCalls: Set<string> }).unnamedConnectionCalls],
    revoked: storage.sql.exec('SELECT revoked_at FROM _substrat_connections WHERE id = ?', id).one().revoked_at !== null,
  }));
  expect(seen).toEqual({ unnamed: [], revoked: true });
});
