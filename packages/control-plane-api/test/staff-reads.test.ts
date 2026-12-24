import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { PLATFORM_SECRET_HEADER, STAFF_READ_ANSWER_MAX_BYTES, STAFF_READ_DEADLINE_MS, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';

/**
 * #4737: staff reach a read an app declares (`staffReads` on its platform surface) through the
 * control plane: GET only, one scope, at the one route that takes a NAME, so no other `/internal/*`
 * route is reachable. The answer is bounded and withheld when it carries the platform's credential,
 * and the read leaves an access row naming the staff member. The app's half is vertical-host's
 * `staff-reads.test.ts`.
 */
const SECRET = 'platform-secret-value';

describe('/tenants/:tenantId/scopes/:scopeId/staff-reads/:name (#4737)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, authorization: 'Bearer staff-own-token' };
  let asTenant: Record<string, string>;

  /** What the deployment was asked, and what it answers next. */
  const asked: { url: string; headers: Record<string, string>; method: string }[] = [];
  let answer: () => Response = () => Response.json([{ id: 1 }, { id: 2 }]);
  const client = new VerticalClient({
    platformSecret: SECRET,
    fetch: (async (url: string, init?: RequestInit) => {
      asked.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), method: init?.method ?? 'GET' });
      return answer();
    }) as typeof fetch,
  });

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const read = (path: string, headers: Record<string, string> = asStaff, tenant = A, scope: string = s) =>
    app.request(`/tenants/${tenant}/scopes/${scope}/staff-reads/${path}`, { headers });
  const rows = async () =>
    (await host.admin.accessLog(staff, { method: 'appStaffRead' })).filter((r) => r.method === 'appStaffRead');
  /** The rows written since `before` rows were on record, as (outcome, status, count), oldest first. */
  const outcomes = async (before: number) =>
    (await rows())
      .map((r) => ({ ...(JSON.parse(r.params ?? 'null') as { outcome: string; status?: number }), resultCount: r.resultCount, id: r.id }))
      .sort((x, y) => (x.id < y.id ? -1 : 1))
      .slice(before)
      .map(({ outcome, status, resultCount }) => ({ outcome, ...(status === undefined ? {} : { status }), resultCount }));

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-staff-reads-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
      resolveVertical: async () => client,
      // A builder of the tenant that owns the app: refused all the same, since the route is staff-only.
      authenticateBuilder: (req: Request) =>
        req.headers.get('x-test-builder') ? { actor: platformActorId.parse(ulid()), tenantId: A, tenantSlug: 'acme' } : null,
    });
    for (const [tenant, slug] of [[A, 'acme'], [B, 'tenant-b']] as const) {
      await host.admin.createTenant(staff, { id: tenant, slug, name: slug });
    }
    await host.provisionScope(staff, { tenantId: A, scopeId: s, vertical: 'acme/studio' });
    await host.admin.activateScope(staff, A, s);
    asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: A, principal: principalId.parse(ulid()) }) };
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("asks the deployment at the read's one route with the platform's credential alone, and records the read", async () => {
    asked.length = 0;
    const res = await read('agent-feedback?since=2026-12-01&kind=failed');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(asked).toHaveLength(1);
    const url = new URL(asked[0]!.url);
    expect(url.pathname).toBe('/internal/staff-read/agent-feedback');
    expect(Object.fromEntries(url.searchParams)).toEqual({ tenantId: A, scopeId: s, since: '2026-12-01', kind: 'failed' });
    expect(asked[0]!.method).toBe('GET');
    expect(asked[0]!.headers[PLATFORM_SECRET_HEADER]).toBe(SECRET);
    expect(asked[0]!.headers).not.toHaveProperty('authorization');

    const all = await rows();
    expect(all).toHaveLength(2);
    expect(all.every((r) => r.actor === staff && r.tenantId === A && r.scopeId === s)).toBe(true);
    const params = all.map((r) => JSON.parse(r.params ?? 'null') as Record<string, unknown>);
    expect(params.every((p) => p['read'] === 'agent-feedback' && p['app'] === 'acme/studio')).toBe(true);
    expect(params[0]!['query']).toEqual({ since: '2026-12-01', kind: 'failed' });
    expect(await outcomes(0)).toEqual([
      { outcome: 'asked', resultCount: 0 },
      { outcome: 'answered', resultCount: 2 },
    ]);
  });

  it('refuses, before the deployment is asked, a tenant credential, a builder credential, a scope outside the tenant, a name that is no name, and a query it cannot hand on', async () => {
    asked.length = 0;
    const before = (await rows()).length;
    expect((await read('agent-feedback', asTenant)).status).toBe(403);
    expect((await read('agent-feedback', { 'x-test-builder': '1' })).status).toBe(403);
    // K-3: the scope under another tenant reads as absent, and so does one that does not exist.
    expect((await read('agent-feedback', asStaff, B)).status).toBe(404);
    expect((await read('agent-feedback', asStaff, A, ulid())).status).toBe(404);
    for (const name of ['Agent-Feedback', '..%2Fexport', 'export%3Fx', '-x']) {
      expect((await read(name)).status).toBe(400);
    }
    expect((await read(`agent-feedback?scopeId=${ulid()}`)).status).toBe(400);
    expect((await read(`agent-feedback?x=${'a'.repeat(501)}`)).status).toBe(400);
    expect((await read(`agent-feedback?${Array.from({ length: 21 }, (_, i) => `k${i}=1`).join('&')}`)).status).toBe(400);
    expect((await app.request(`/tenants/${A}/scopes/${s}/staff-reads/agent-feedback`, { method: 'POST', headers: asStaff })).status).toBe(404);
    expect(asked).toEqual([]);
    expect((await rows()).length).toBe(before);
  });

  it('withholds an answer that carries the platform credential, and says what the deployment refused without its body', async () => {
    const before = (await rows()).length;
    answer = () => Response.json({ env: { PLATFORM_SECRET: SECRET } });
    const leaked = await read('agent-feedback');
    expect(leaked.status).toBe(502);
    expect(await leaked.text()).not.toContain(SECRET);

    answer = () => Response.json({ error: `no such read; ${SECRET}` }, { status: 404 });
    const missing = await read('nothing-here');
    expect(missing.status).toBe(404);
    const body = await missing.text();
    expect(body).toContain('serves no staff read named nothing-here');
    expect(body).not.toContain(SECRET);
    // Each read left its person on record before the app was asked, and then that it failed.
    expect(await outcomes(before)).toEqual([
      { outcome: 'asked', resultCount: 0 },
      { outcome: 'failed', status: 502, resultCount: 0 },
      { outcome: 'asked', resultCount: 0 },
      { outcome: 'failed', status: 404, resultCount: 0 },
    ]);
    answer = () => Response.json([{ id: 1 }, { id: 2 }]);
  });

  it('does not ask the app when the row naming the person cannot be written', async () => {
    asked.length = 0;
    const admin = host.admin;
    const kept = admin.recordDelegatedRead.bind(admin);
    admin.recordDelegatedRead = async () => {
      throw new Error('the access log is unavailable');
    };
    try {
      expect((await read('agent-feedback')).status).toBe(500);
    } finally {
      admin.recordDelegatedRead = kept;
    }
    expect(asked).toEqual([]);
  });
});

describe('VerticalClient.staffRead bounds (#4737)', () => {
  const node = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()), name: 'agent-feedback', query: {} };
  const clientAnswering = (respond: (signal?: AbortSignal | null) => Promise<Response>) =>
    new VerticalClient({ platformSecret: SECRET, fetch: (async (_u: string, init?: RequestInit) => respond(init?.signal)) as typeof fetch });

  it('withholds an answer larger than its bound, and gives up on one that takes longer than its deadline', async () => {
    const big = clientAnswering(async () => new Response(JSON.stringify(['x'.repeat(64)])));
    await expect(big.staffRead(node, { maxBytes: 32 })).rejects.toMatchObject({ status: 502 });
    const slow = clientAnswering((signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')))));
    const err = await slow.staffRead(node, { deadlineMs: 20 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ControlPlaneError);
    expect((err as ControlPlaneError).status).toBe(504);
    expect([STAFF_READ_ANSWER_MAX_BYTES, STAFF_READ_DEADLINE_MS]).toEqual([1024 * 1024, 30_000]);
  });
});
