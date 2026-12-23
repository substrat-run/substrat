/**
 * The app's deployment holds the platform's other scope doors to the tenant they were made for, as
 * it does the revokes (`platform-revoke-tenant.test.ts`): a connection grant (which WIDENS access),
 * its revoke, the schedule kill switch, and the capability read. Driven end to end, as there: the
 * control plane's real `VerticalClient`, the app's mounted `/internal/*` surface, and a real CP-less
 * host whose scope records its tenant. A refusal is a 409 and changes nothing.
 */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  connectionId,
  moduleId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  tenantId,
  type ConnectionId,
} from '@substrat-run/contracts';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { VerticalClient } from '@substrat-run/control-plane-api';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { CloudflareScopeHost } from './test-host.js';

const SECRET = 'door-tenant-platform-secret';
const READ = permissionKey.parse('perm:read');
const USE = permissionKey.parse('perm:connector-use');
const owner = { key: 'owner', permissions: [READ], source: 'vertical' as const };

describe('the platform\'s scope doors in an app hold the scope to the tenant they were made for', () => {
  const t = tenantId.parse(ulid());
  const other = tenantId.parse(ulid());
  let host: CloudflareScopeHost;
  let client: VerticalClient;

  const provision = (s: ReturnType<typeof scopeId.parse>, connectionGrants?: { connectionId: ConnectionId; permission: typeof USE }[]) =>
    host.provisionScopeLocal({
      tenantId: t, scopeId: s, owner: principalId.parse(ulid()), roles: [owner], ownerRoleKey: 'owner',
      ...(connectionGrants ? { connectionGrants } : {}),
    });
  const held = async (s: ReturnType<typeof scopeId.parse>, conn: ConnectionId) =>
    (await host.connectionGrantsInScope(t, s)).some((g) => g.connectionId === conn && g.permission === USE);
  const refused = { status: 409, message: expect.stringContaining('this deployment does not hold the scope for that tenant') };

  beforeAll(() => {
    host = new CloudflareScopeHost({ scope: env.SCOPE, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    const app = new Hono<{ Bindings: object }>();
    mountPlatformSurface(app, { platformSecret: () => SECRET, hostFor: () => host, roles: [owner], ownerRoleKey: 'owner' });
    client = new VerticalClient({
      platformSecret: SECRET,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => app.fetch(new Request(input, init), {})) as typeof fetch,
    });
  });

  afterAll(async () => host.close());

  it('a connection grant for another tenant is refused and seats nothing; the scope tenant\'s grant seats it', async () => {
    const s = scopeId.parse(ulid());
    const conn = connectionId.parse(ulid());
    await provision(s);
    await expect(() => client.connectorGrant({ connectionId: conn, scopeId: s, permission: USE, tenantId: other })).rejects.toMatchObject(refused);
    expect(await held(s, conn)).toBe(false);
    await client.connectorGrant({ connectionId: conn, scopeId: s, permission: USE, tenantId: t });
    expect(await held(s, conn)).toBe(true);
  });

  // A fresh install: the receipt is written by its provision, in the unit that seats the connection
  // grants the directory gathered, so a grant made before the provision ran is never lost.
  it('a grant that reaches a scope before its provision is refused and writes nothing; the provision then seats it with the receipt', async () => {
    const s = scopeId.parse(ulid());
    const conn = connectionId.parse(ulid());
    await expect(() => client.connectorGrant({ connectionId: conn, scopeId: s, permission: USE, tenantId: t })).rejects.toMatchObject(refused);
    // Nothing was written: the scope still records no tenant, so its door refuses it as unknown.
    await expect(() => host.connectionGrantsInScope(t, s)).rejects.toMatchObject({ code: 'not_found' });
    await provision(s, [{ connectionId: conn, permission: USE }]);
    expect(await held(s, conn)).toBe(true);
    // And a grant made once it is provisioned lands at once.
    const later = connectionId.parse(ulid());
    await client.connectorGrant({ connectionId: later, scopeId: s, permission: USE, tenantId: t });
    expect(await held(s, later)).toBe(true);
  });

  it('a connection revoke for another tenant is refused and the grant stays; the scope tenant\'s revoke takes it', async () => {
    const s = scopeId.parse(ulid());
    const conn = connectionId.parse(ulid());
    await provision(s, [{ connectionId: conn, permission: USE }]);
    await expect(() => client.connectorRevoke({ connectionId: conn, scopeId: s, permission: USE, tenantId: other })).rejects.toMatchObject(refused);
    expect(await held(s, conn)).toBe(true);
    expect(await client.connectorRevoke({ connectionId: conn, scopeId: s, permission: USE, tenantId: t })).toBe(true);
    expect(await held(s, conn)).toBe(false);
  });

  it('a schedule switch and a capability read for another tenant are refused; the scope tenant\'s are answered', async () => {
    const s = scopeId.parse(ulid());
    await provision(s);
    const m = moduleId.parse('scheduled');
    await expect(() => client.systemSwitch({ scopeId: s, moduleId: m, to: 'off', tenantId: other })).rejects.toMatchObject(refused);
    await expect(client.systemSwitch({ scopeId: s, moduleId: m, to: 'off', tenantId: t })).resolves.toBeDefined();
    await expect(() => client.listCapabilities(s, undefined, other)).rejects.toMatchObject(refused);
    expect((await client.listCapabilities(s, undefined, t)).entries).toEqual([]);
  });
});
