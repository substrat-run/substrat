import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import {
  createCfObservabilityReader,
  createControlPlaneApi,
  firstBuilderAuth,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  type ObservabilityReader,
  type PublicReadRow,
} from '../src/index.js';

/** D-86: a tenant's public reads per app and host, read from the egress worker's meter. */

describe('cf observability publicReads (D-86)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is absent unless the egress dataset is named', () => {
    expect(createCfObservabilityReader({ accountId: 'a', apiToken: 't' }).publicReads).toBeUndefined();
    expect(createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' }).publicReads).toBeTypeOf('function');
  });

  it('pins the tenant and the public-read verdicts, and weighs bytes by the sample interval', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body?: string }) => {
        asked.push(init.body ?? '');
        return new Response(
          JSON.stringify({ data: [{ app: 'meridian', host: 'example.org', reads: '12', bytes: '4096.4', capped: '1', overBudget: '3' }] }),
          { status: 200 },
        );
      }),
    );
    const reader = createCfObservabilityReader({ accountId: 'a', apiToken: 't', egressDataset: 'eg' });
    const rows = await reader.publicReads!({ tenantId: '01TENANT', hours: 6 });
    const sql = asked[0]!;
    expect(sql).toContain('FROM eg');
    expect(sql).toContain(`blob3 = '01TENANT'`);
    expect(sql).toContain(`(blob2 = 'public-read' OR blob2 = 'capped' OR blob2 = 'budget')`);
    expect(sql).toContain('double1 * _sample_interval');
    expect(sql).toContain(`INTERVAL '6' HOUR`);
    expect(rows).toEqual<PublicReadRow[]>([{ app: 'meridian', host: 'example.org', reads: 12, bytes: 4096, capped: 1, overBudget: 3 }]);
  });
});

describe('GET /tenants/:tenantId/public-reads (D-86)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const acme = tenantId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  let asTenant: Record<string, string>;
  let asBuilder: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  const asked: Array<{ tenantId: string; hours: number }> = [];
  const row: PublicReadRow = { app: 'meridian', host: 'example.org', reads: 2, bytes: 10, capped: 0, overBudget: 0 };
  const reader = {
    serviceMetrics: async () => [],
    recentLogs: async () => ({ events: [], incomplete: false }),
    publicReads: async (input: { tenantId: string; hours: number }) => {
      asked.push(input);
      return [row];
    },
  } as unknown as ObservabilityReader;

  const apiWith = (observability?: ObservabilityReader) =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
      ...(observability ? { observability } : {}),
    });
  let app: ReturnType<typeof apiWith>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-public-reads-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k1', new Uint8Array(32).fill(7)) });
    app = apiWith(reader);
    await host.admin.createTenant(staff, { id: acme, slug: 'acme', name: 'Acme' });
    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: { ...asStaff, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: acme }),
    });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(acme), tenantId: acme, tenantSlug: 'acme' });
    asBuilder = { [SERVICE_TOKEN_HEADER]: push };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a tenant token reads its own tenant, with the path tenant handed to the reader', async () => {
    const res = await app.request(`/tenants/${acme}/public-reads?hours=6`, { headers: asTenant });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hours: 6, rows: [row] });
    expect(asked.at(-1)).toMatchObject({ tenantId: acme, hours: 6 });
  });

  it('refuses another tenant, a builder token and a window past a week', async () => {
    const other = tenantId.parse(ulid());
    expect((await app.request(`/tenants/${other}/public-reads`, { headers: asTenant })).status).toBe(403);
    expect((await app.request(`/tenants/${acme}/public-reads`, { headers: asBuilder })).status).toBe(403);
    expect((await app.request(`/tenants/${acme}/public-reads?hours=169`, { headers: asTenant })).status).toBe(400);
  });

  it('501s when no egress dataset is configured, rather than an empty table', async () => {
    expect((await apiWith().request(`/tenants/${acme}/public-reads`, { headers: asTenant })).status).toBe(501);
  });
});
