import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  verifyTenantToken,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { signToken } from '../src/token-codec.js';

/**
 * #3177: `/configure` holds the issuer-only config keys to a tenant credential minted with
 * `issuerConfig` — the dashboard's — once the switch is on. Every other key, and every
 * credential while the switch is off, is delivered as before.
 */
describe('issuer-only config keys need the issuerConfig claim', () => {
  const SECRET = 'test-tenant-token-secret';
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const staff = platformActorId.parse(ulid());
  const tA = tenantId.parse(ulid());
  const sA = scopeId.parse(ulid());
  const staffHeaders = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const ISSUER_ONLY = [
    ['substrat:delegations:', 'substrat:delegations:mcp.acme.test'],
    ['substrat:places:', `substrat:places:${tA}`],
    ['substrat:resources:', 'substrat:resources:app-1'],
    ['substrat:redirects:', 'substrat:redirects:app-1'],
    ['substrat:auth', 'substrat:auth'],
    ['substrat:auth:shared-issuer', 'substrat:auth:shared-issuer'],
  ] as const;
  const SECRET_VALUE = 'value-that-must-not-echo';

  let dir: string;
  let host: SqliteScopeHost;
  let setup: unknown;
  const delivered: { key: string; value: string }[][] = [];
  const planes = {} as Record<'on' | 'off', ReturnType<typeof createControlPlaneApi>>;
  let plain: Record<string, string>;
  let claimed: Record<string, string>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-issuer-config-'));
    host = new SqliteScopeHost({ dir });
    const vertical = {
      configureInstance: async (input: { installerSetup?: unknown; entries: { key: string; value: string }[] }) => {
        setup = input.installerSetup;
        delivered.push(input.entries);
      },
    } as unknown as VerticalClient;
    for (const on of [true, false]) {
      planes[on ? 'on' : 'off'] = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        authenticateTenantService: tenantTokenAuth(SECRET, serviceActor),
        tenantTokenSecret: SECRET,
        verticals: { 'demo-vert': vertical },
        requireIssuerConfigClaim: on,
      });
    }
    await host.admin.createTenant(staff, { id: tA, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: tA, scopeId: sA, vertical: 'demo-vert' });
    await host.admin.activateScope(staff, tA, sA);
    // Both credentials come out of the staff mint route, as the dashboard's and the builder's do.
    const mint = async (body: Record<string, unknown>) => {
      const res = await planes.on.request('/tenant-tokens', { method: 'POST', headers: staffHeaders, body: JSON.stringify(body) });
      expect(res.status).toBe(201);
      const { token } = (await res.json()) as { token: string };
      return { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' };
    };
    plain = await mint({ tenantId: tA });
    claimed = await mint({ tenantId: tA, issuerConfig: true });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const configure = (plane: 'on' | 'off', headers: Record<string, string>, entries: { key: string; value: string }[]) =>
    planes[plane].request(`/tenants/${tA}/scopes/${sA}/configure`, { method: 'POST', headers, body: JSON.stringify({ entries }) });

  it('binds installer delivery to the dashboard credential, person and destination', async () => {
    const principal = principalId.parse(ulid());
    const send = async (installer: string, issuerConfig: boolean) => {
      const token = await mintTenantToken(SECRET, { tenantId: tA, principal, issuerConfig });
      const res = await planes.off.request(`/tenants/${tA}/scopes/${sA}/configure`, {
        method: 'POST',
        headers: { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' },
        body: JSON.stringify({ installer, installerSetup: { principal }, entries: [{ key: 'ADMIN_PASSWORD', value: SECRET_VALUE }] }),
      });
      expect(res.status).toBe(200);
    };
    await send(principal, false);
    expect(setup).toBeUndefined();
    await send(ulid(), true);
    expect(setup).toBeUndefined();
    const start = Date.now();
    await send(principal, true);
    expect(setup).toEqual({ scopeId: sA, principal, expiresAt: expect.any(Number) });
    expect((setup as { expiresAt: number }).expiresAt).toBeGreaterThan(start);
    expect((setup as { expiresAt: number }).expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
  });

  it('refuses each issuer-only key from a credential without the claim, naming the prefix and never the value', async () => {
    for (const [prefix, key] of ISSUER_ONLY) {
      delivered.length = 0;
      // Behind an ordinary key, so one held key refuses the whole delivery.
      const res = await configure('on', plain, [{ key: 'ADMIN_EMAIL', value: 'a@acme.test' }, { key, value: SECRET_VALUE }]);
      expect(res.status, key).toBe(403);
      expect(res.headers.get('content-type')).toContain('application/problem+json');
      const body = (await res.json()) as { code: string; detail: string };
      expect(body.code).toBe('forbidden');
      expect(body.detail).toContain(`'${prefix}'`);
      expect(JSON.stringify(body)).not.toContain(SECRET_VALUE);
      expect(delivered).toEqual([]);
    }
  });

  it('delivers every issuer-only key from a credential with the claim, from staff, and from any credential while the switch is off', async () => {
    const entries = ISSUER_ONLY.map(([, key]) => ({ key, value: SECRET_VALUE }));
    for (const [plane, headers] of [['on', claimed], ['on', staffHeaders], ['off', plain]] as const) {
      delivered.length = 0;
      const res = await configure(plane, headers, entries);
      expect(res.status, plane).toBe(200);
      expect(delivered).toEqual([entries]);
    }
  });

  it('delivers an ordinary key from a credential without the claim — tokens minted before it keep working', async () => {
    delivered.length = 0;
    const entries = [{ key: 'ADMIN_EMAIL', value: 'a@acme.test' }, { key: 'substrat:authority', value: 'x' }];
    const res = await configure('on', plain, entries);
    expect(res.status).toBe(200);
    expect(delivered).toEqual([entries]);
  });

  it('refuses the partition switch from every credential but staff, whatever the switch says (K-71)', async () => {
    const entries = [{ key: 'substrat:partitions', value: '256' }];
    for (const headers of [claimed, plain]) {
      delivered.length = 0;
      const res = await configure('off', headers, entries);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { detail: string }).detail).toContain("'substrat:partitions' is set by staff only");
      expect(delivered).toEqual([]);
    }
    delivered.length = 0;
    expect((await configure('off', staffHeaders, entries)).status).toBe(200);
    expect(delivered).toEqual([entries]);
    // The install's own config is the other door, and it is closed before anything is provisioned.
    const res = await planes.off.request('/verticals/demo-vert/instances', {
      method: 'POST',
      headers: claimed,
      body: JSON.stringify({ tenantId: tA, scopeId: ulid(), owner: ulid(), slug: 'auth', name: 'Auth', config: { 'substrat:partitions': '256' } }),
    });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { detail: string }).detail).toContain("'substrat:partitions' is set by staff only");
  });

  it('refuses the record of an installed plugin from every credential, staff included, at both doors (D-84)', async () => {
    const key = 'substrat:plugin:acme/notes@1';
    const said = "'substrat:plugin:' is written only by installing a plugin";
    delivered.length = 0;
    for (const headers of [staffHeaders, claimed, plain]) {
      const set = await configure('off', headers, [{ key: 'ADMIN_EMAIL', value: 'a@acme.test' }, { key, value: '{}' }]);
      const install = await planes.off.request('/verticals/demo-vert/instances', {
        method: 'POST', headers, body: JSON.stringify({ tenantId: tA, scopeId: ulid(), owner: ulid(), slug: 'x', name: 'X', config: { [key]: '{}' } }),
      });
      for (const res of [set, install]) expect([res.status, ((await res.json()) as { detail: string }).detail]).toEqual([403, expect.stringContaining(said)]);
    }
    expect(delivered).toEqual([]);
  });

  it('carries the claim through the token: minted only when asked, and a forged value fails the token', async () => {
    const with_ = await mintTenantToken(SECRET, { tenantId: tA, issuerConfig: true });
    const without = await mintTenantToken(SECRET, { tenantId: tA, issuerConfig: false });
    expect((await verifyTenantToken(SECRET, with_))?.issuerConfig).toBe(true);
    expect(await verifyTenantToken(SECRET, without)).not.toHaveProperty('issuerConfig');
    const forged = await signToken('stt1', SECRET, { v: 1, tenantId: tA, issuerConfig: 'yes', iat: 0 });
    expect(await verifyTenantToken(SECRET, forged)).toBeNull();
  });
});
