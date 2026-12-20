import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId, type AdminLogEntry } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, mintTenantToken, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/**
 * An app's daily model budget through the control plane (D-101): who may set which figure, how far
 * ahead a raise may end, which apps a team may name, and the admin row each change leaves. The clock
 * is faked (`Date` only), so "seven days ahead" and "after its end" are exact.
 */
describe('the model-budget routes (D-101)', () => {
  const SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const impersonator = platformActorId.parse(ulid());
  const A = tenantId.parse(ulid());
  const B = tenantId.parse(ulid());
  const member = principalId.parse(ulid());
  const APP = 'todo';
  const NAMESPACED = 'acme/widgets';
  const BUILDER_HEADER = 'x-test-builder';
  const NOW = new Date('2026-12-12T12:00:00.000Z');
  const DAY = 86_400_000;
  const iso = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asMember: Record<string, string>;
  let asImpersonating: Record<string, string>;
  let asOther: Record<string, string>;
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const asBuilder = { [BUILDER_HEADER]: '1' };

  const path = (tenant: string = A, name: string = APP) => `/tenants/${tenant}/apps/${name}/model-budget`;
  const read = (headers: Record<string, string>, tenant?: string, name?: string) => app.request(path(tenant, name), { headers });
  const write = (headers: Record<string, string>, body: unknown, tenant?: string, name?: string) =>
    app.request(path(tenant, name), { method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const rows = async (): Promise<AdminLogEntry[]> =>
    (await host.admin.auditLog(staff, { tenantId: A, action: 'setModelBudget' })).sort((a, b) => (a.id < b.id ? -1 : 1));
  const detail = async (res: Response) => ((await res.json()) as { detail: string }).detail;
  const none = { bytesPerDay: null, standing: null, raise: null };
  /** What the routes answer: the view, and the deployment's default beside it (4 GB unless it is set). */
  const answer = (view: object, dflt = 4_000_000_000) => ({ ...view, default: dflt });
  /** The host's directory, for what only a read of the row shows. */
  const directory = () => (host as unknown as { directory: { prepare(sql: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown } } }).directory;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-model-budget-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: A, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: B, slug: 'tenant-b', name: 'Tenant B' });
    await host.admin.registerVertical(staff, { slug: APP, name: 'Todo', source: 'cli' });
    await host.provisionScope(staff, { tenantId: A, scopeId: scopeId.parse(ulid()), vertical: APP });
    // A namespaced app, whose slug crosses the path as one encoded segment.
    await host.admin.registerVertical(staff, { slug: NAMESPACED, name: 'Widgets', source: 'cli' });
    await host.provisionScope(staff, { tenantId: A, scopeId: scopeId.parse(ulid()), vertical: NAMESPACED });
    asMember = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: A, principal: member }) };
    asImpersonating = {
      [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: A, principal: member, impersonation: { session: 'imp-d97' as never, by: impersonator } }),
    };
    asOther = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: B, principal: principalId.parse(ulid()) }) };
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
      authenticateBuilder: (req: Request) =>
        req.headers.get(BUILDER_HEADER) ? { actor: platformActorId.parse(ulid()), tenantId: A, tenantSlug: 'acme' } : null,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Each test starts at `NOW` with no figure set for the app. */
  const fresh = async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    directory().prepare('DELETE FROM app_model_budgets').run();
  };

  it("raises an app's budget for a member, once per change on the admin log under their name, and reads it back", async () => {
    await fresh();
    const before = (await rows()).length;
    const until = iso(7 * DAY);
    const raised = { bytesPerDay: 9_000_000_000, standing: null, raise: { bytesPerDay: 9_000_000_000, until } };
    expect(await read(asMember).then((r) => r.json())).toEqual(answer(none));
    const res = await write(asMember, { bytesPerDay: 9_000_000_000, until });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(answer(raised));
    expect(await read(asMember).then((r) => r.json())).toEqual(answer(raised));
    // The same raise again changes nothing, and leaves no row.
    expect((await write(asMember, { bytesPerDay: 9_000_000_000, until })).status).toBe(200);
    // A new raise replaces it; one made by staff acting as the member carries the stamp.
    const later = { bytesPerDay: 5_000_000_000, standing: null, raise: { bytesPerDay: 5_000_000_000, until: iso(DAY) } };
    expect(await (await write(asImpersonating, { bytesPerDay: 5_000_000_000, until: iso(DAY) })).json()).toEqual(answer(later));
    const added = (await rows()).slice(before);
    expect(added.map((r) => [r.vertical, r.before, r.after, r.onBehalfOf])).toEqual([
      [APP, none, raised, { principal: member, tenantId: A }],
      [APP, raised, later, { principal: member, tenantId: A, impersonation: { session: 'imp-d97', by: impersonator } }],
    ]);
    // A namespaced app is named by its encoded slug, and its figure is its own.
    const encoded = encodeURIComponent(NAMESPACED);
    expect(await read(asMember, A, encoded).then((r) => r.json())).toEqual(answer(none));
    expect(await (await write(asMember, { bytesPerDay: 6_000_000_000, until: iso(DAY) }, A, encoded)).json()).toMatchObject({ bytesPerDay: 6_000_000_000 });
    expect(await read(asMember).then((r) => r.json())).toEqual(answer(later));
    expect((await rows()).at(-1)?.vertical).toBe(NAMESPACED);
  });

  it('refuses a raise that ends in the past, now, or past seven days ahead, with the reason, writing nothing', async () => {
    await fresh();
    const before = (await rows()).length;
    for (const until of [iso(-1_000), iso(0), iso(7 * DAY + 1_000)]) {
      const res = await write(asMember, { bytesPerDay: 9_000_000_000, until });
      expect(res.status, until).toBe(422);
      expect(await detail(res)).toMatch(/has passed|at most 7 days ahead/);
    }
    expect(await detail(await write(asMember, { bytesPerDay: 9, until: iso(7 * DAY + 1_000) }))).toBe(
      `a raise ends at most 7 days ahead, by ${iso(7 * DAY)}; ${iso(7 * DAY + 1_000)} is later`,
    );
    for (const body of [{ bytesPerDay: 0, until: iso(DAY) }, { bytesPerDay: 1.5, until: iso(DAY) }, { bytesPerDay: '9', until: iso(DAY) }, { bytesPerDay: 9 }, { bytesPerDay: 9, until: iso(DAY), app: 'meridian' }]) {
      // Refused by the route's own parse, with its reason: the host would refuse some of these too, but later and otherwise.
      const res = await write(asMember, body);
      expect([res.status, ((await res.json()) as { reason?: string }).reason], JSON.stringify(body)).toEqual([400, 'model_budget_body']);
    }
    expect((await rows()).length).toBe(before);
    expect(await read(asMember).then((r) => r.json())).toEqual(answer(none));
  });

  it('sets the standing figure for staff only: a tenant credential sending until null is refused', async () => {
    await fresh();
    const before = (await rows()).length;
    const refused = await write(asMember, { bytesPerDay: 1, until: null });
    expect(refused.status).toBe(403);
    expect(await detail(refused)).toMatch(/only platform staff set or clear an app's standing budget/);
    expect((await rows()).length).toBe(before);
    const standing = { bytesPerDay: 2_000_000_000, standing: 2_000_000_000, raise: null };
    const set = await write(asStaff, { bytesPerDay: 2_000_000_000, until: null });
    expect(set.status).toBe(200);
    expect(await set.json()).toEqual(answer(standing));
    const [row] = (await rows()).slice(before);
    expect([row!.actor, row!.before, row!.after, row!.onBehalfOf ?? null]).toEqual([staff, none, standing, null]);
  });

  it('ends a raise now for a member and clears the standing figure for staff only, one row per clear and none when nothing is set', async () => {
    await fresh();
    const standing = { bytesPerDay: 2_000_000_000, standing: 2_000_000_000, raise: null };
    const raised = { bytesPerDay: 9_000_000_000, standing: 2_000_000_000, raise: { bytesPerDay: 9_000_000_000, until: iso(DAY) } };
    await write(asStaff, { bytesPerDay: 2_000_000_000, until: null });
    await write(asMember, { bytesPerDay: 9_000_000_000, until: iso(DAY) });
    const before = (await rows()).length;
    // A member ends the raise: the standing figure holds again.
    expect(await (await write(asMember, { bytesPerDay: null })).json()).toEqual(answer(standing));
    // Ending a raise when none runs changes nothing, and leaves no row.
    expect(await (await write(asMember, { bytesPerDay: null })).json()).toEqual(answer(standing));
    // A tenant credential may not clear the standing figure; staff may, and the default holds again.
    const refused = await write(asMember, { bytesPerDay: null, until: null });
    expect([refused.status, ((await refused.json()) as { reason?: string }).reason]).toEqual([403, 'model_budget_standing']);
    expect(await (await write(asStaff, { bytesPerDay: null, until: null })).json()).toEqual(answer(none));
    expect(await (await write(asStaff, { bytesPerDay: null, until: null })).json()).toEqual(answer(none));
    expect((await rows()).slice(before).map((r) => [r.actor, r.before, r.after])).toEqual([
      [service, raised, standing],
      [staff, standing, none],
    ]);
    // The row is gone with its last figure, not kept empty.
    expect(directory().prepare('SELECT COUNT(*) AS n FROM app_model_budgets').get()).toEqual({ n: 0 });
  });

  it("answers the deployment's default as it is set, by the exit's own rule", async () => {
    await fresh();
    const set = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), modelGateDailyBytesSetting: ' 1000000 ' });
    expect(await set.request(path(), { headers: asStaff }).then((r) => r.json())).toEqual(answer(none, 1_000_000));
    // A setting that is not a positive whole number is the 4 GB default, as at the exit.
    const unset = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), modelGateDailyBytesSetting: '4GB' });
    expect(await unset.request(path(), { headers: asStaff }).then((r) => r.json())).toEqual(answer(none));
  });

  it('reads an ended raise as gone, and clears it, leaving the standing figure', async () => {
    await fresh();
    await write(asStaff, { bytesPerDay: 2_000_000_000, until: null });
    await write(asMember, { bytesPerDay: 9_000_000_000, until: iso(DAY) });
    vi.setSystemTime(new Date(NOW.getTime() + DAY));
    expect(await read(asMember).then((r) => r.json())).toEqual(answer({ bytesPerDay: 2_000_000_000, standing: 2_000_000_000, raise: null }));
    const stored = directory().prepare('SELECT raise_bytes, raise_until FROM app_model_budgets WHERE tenant_id = ? AND app = ?').get(A, APP);
    expect(stored).toEqual({ raise_bytes: null, raise_until: null });
  });

  it("answers 404 for an app the team does not run, 403 for another team's path and for a builder", async () => {
    await fresh();
    for (const res of [await read(asMember, A, 'meridian'), await write(asMember, { bytesPerDay: 9, until: iso(DAY) }, A, 'meridian'), await read(asStaff, B)]) {
      expect(res.status).toBe(404);
    }
    expect((await read(asOther, A)).status).toBe(403);
    expect((await write(asOther, { bytesPerDay: 9, until: iso(DAY) }, A)).status).toBe(403);
    expect((await read(asBuilder)).status).toBe(403);
    expect((await write(asBuilder, { bytesPerDay: 9, until: iso(DAY) })).status).toBe(403);
    expect(await read(asMember).then((r) => r.json())).toEqual(answer(none));
  });
});
