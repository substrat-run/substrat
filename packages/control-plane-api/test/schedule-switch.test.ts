import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { assertAllowed, ulid, type ModuleRegistration, type OperationHandler, undeclaredOperations } from '@substrat-run/kernel';
import {
  moduleId,
  permissionKey,
  moduleManifest,
  platformActorId,
  scopeId,
  tenantId,
  type PermissionKey,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  firstBuilderAuth,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  ControlPlaneError,
  type VerticalClient,
} from '../src/index.js';

/**
 * The schedule kill switch over HTTP (#1666): `DELETE` turns one module's schedules off
 * on one scope, `POST` turns them back on, both staff-only and both audited with a reason.
 *
 * Every refusal is paired with its positive twin on the same route, and each refusal also
 * asserts the switch did NOT move — a 403 that had already switched would pass a
 * status-only check.
 */
const TICK = moduleId.parse('@test/tick');

const tickModule: ModuleRegistration = {
  manifest: moduleManifest.parse({
    id: TICK,
    version: '1.0.0',
    kernelContract: '^0.0.1',
    permissions: [{ key: 'tick:run', description: 'run the tick' }],
    events: { emits: [], consumes: [] },
    migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
    attachmentTargets: [],
    entitlementKey: 'tick',
    schedules: [{ operation: 'tick/run', cadence: { everyMinutes: 60 }, permissions: ['tick:run'] }],
  }),
  migrations: [{ version: '0001-init', sql: 'CREATE TABLE ticks (at TEXT NOT NULL)' }],
  ...undeclaredOperations('a test fixture, built to drive the host rather than declared', {
    'tick/run': (async (ctx) => {
      assertAllowed(await ctx.check('tick:run' as PermissionKey));
      ctx.sql.exec('INSERT INTO ticks (at) VALUES (?)', [ctx.now()]);
    }) as OperationHandler<never, unknown>,
  }),
};

describe('the schedule switch routes (#1666)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let asTenant: Record<string, string>;
  let asBuilder: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const route = (s: string, tenant: string = t) => `/tenants/${tenant}/scopes/${s}/system-grants`;
  const send = (method: 'DELETE' | 'POST', path: string, headers: Record<string, string>, body: unknown) =>
    app.request(path, { method, headers, body: JSON.stringify(body) });
  const off = { moduleId: TICK, reason: 'incident: runaway tick' };
  const on = { moduleId: TICK, reason: 'resolved' };

  const newScope = async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  /** Where the switch stands, as the runner sees it — the only answer that matters. */
  const state = async (s: string) => {
    const r = await host.runDueSchedules(TICK, t, scopeId.parse(s));
    return r.switchedOff ? 'off' : r.fired + r.skipped > 0 ? 'on' : 'none';
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');

    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ tenantId: t }),
    });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(t), tenantId: t, tenantSlug: 'acme' });
    asBuilder = { [SERVICE_TOKEN_HEADER]: push, 'content-type': 'application/json' };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('staff switches a module off and back on, and each move is on the admin log with its reason', async () => {
    const s = await newScope();
    const down = await send('DELETE', route(s), asStaff, off);
    expect(down.status).toBe(200);
    const downBody = (await down.json()) as { operationId: string };
    expect(downBody).toEqual({
      operationId: expect.any(String),
      moduleId: TICK,
      schedules: 'off',
      changed: true,
      permissions: ['tick:run'],
    });
    expect(await state(s)).toBe('off');

    const up = await send('POST', route(s), asStaff, on);
    expect(up.status).toBe(200);
    const upBody = (await up.json()) as { operationId: string };
    expect(upBody).toEqual({
      operationId: expect.any(String),
      moduleId: TICK,
      schedules: 'on',
      changed: true,
      permissions: ['tick:run'],
    });
    expect(await state(s)).toBe('on');

    // Confirming it afterwards is a read of the same log an operator reads.
    const log = await app.request(
      `/admin-log?tenantId=${t}&scopeId=${s}&action=revokeFromSystem&action=restoreToSystem`,
      { headers: asStaff },
    );
    expect(log.status).toBe(200);
    const entries = ((await log.json()) as { entries: { action: string; actor: string; after: unknown }[] }).entries;
    // Audit first: each call's intent (with its reason), then its outcome, paired by the
    // operation id the route answered with.
    const off1 = { action: 'revokeFromSystem', actor: staff, operationId: downBody.operationId, moduleId: TICK, schedules: 'off' };
    const on1 = { action: 'restoreToSystem', actor: staff, operationId: upBody.operationId, moduleId: TICK, schedules: 'on' };
    expect(entries.map((e) => ({ action: e.action, actor: e.actor, ...(e.after as Record<string, unknown>) }))).toEqual([
      { ...off1, phase: 'intent', reason: 'incident: runaway tick' },
      { ...off1, phase: 'applied', changed: true, permissions: ['tick:run'] },
      { ...on1, phase: 'intent', reason: 'resolved' },
      { ...on1, phase: 'applied', changed: true, permissions: ['tick:run'] },
    ]);
  });

  it("REFUSES the tenant's own credential both ways — the switched party cannot switch itself back on", async () => {
    const s = await newScope();
    // Off, as a tenant: refused, and nothing moved.
    expect((await send('DELETE', route(s), asTenant, off)).status).toBe(403);
    expect(await state(s)).toBe('on');

    // Staff pulls it (the positive twin on the same route)…
    expect((await send('DELETE', route(s), asStaff, off)).status).toBe(200);
    // …and the tenant's credential cannot undo that. This is the half that makes it a switch.
    expect((await send('POST', route(s), asTenant, on)).status).toBe(403);
    expect(await state(s)).toBe('off');
    expect((await send('POST', route(s), asStaff, on)).status).toBe(200);
    expect(await state(s)).toBe('on');
  });

  it('REFUSES a builder both ways, and nothing moves', async () => {
    const s = await newScope();
    expect((await send('DELETE', route(s), asBuilder, off)).status).toBe(403);
    expect(await state(s)).toBe('on');
    expect((await send('DELETE', route(s), asStaff, off)).status).toBe(200);
    expect((await send('POST', route(s), asBuilder, on)).status).toBe(403);
    expect(await state(s)).toBe('off');
  });

  it('refuses a missing reason, and a body that tries to name the scope', async () => {
    const s = await newScope();
    expect((await send('DELETE', route(s), asStaff, { moduleId: TICK })).status).toBe(400);
    expect((await send('DELETE', route(s), asStaff, { moduleId: TICK, reason: '' })).status).toBe(400);
    expect((await send('DELETE', route(s), asStaff, { ...off, scopeId: ulid() })).status).toBe(400);
    expect(await state(s)).toBe('on');
  });

  it('answers 404 for a module the scope never held, and for a scope of another tenant', async () => {
    const s = await newScope();
    const typo = await send('DELETE', route(s), asStaff, { moduleId: '@test/tock', reason: 'r' });
    expect(typo.status).toBe(404);
    expect(JSON.stringify(await typo.json())).toMatch(/holds no system grant for module '@test\/tock'/);
    const foreign = await send('DELETE', route(s, tenantId.parse(ulid())), asStaff, off);
    expect(foreign.status).toBe(404);
    expect(await state(s)).toBe('on');
  });

  it("the runbook's confirm step: the scope's SQL console shows the switch position", async () => {
    // The exact statement the CHECKPOINT's emergency runbook gives an operator. There is no
    // dedicated status read yet, so this read has to keep working, and this pins it.
    const s = await newScope();
    const confirm = async () => {
      const res = await send('POST', `/tenants/${t}/scopes/${s}/query`, asStaff, {
        sql: `SELECT relation, revoked_at FROM _substrat_tuples WHERE subject = 'system:${TICK}' ORDER BY relation`,
      });
      expect(res.status).toBe(200);
      const { columns, rows } = (await res.json()) as { columns: string[]; rows: unknown[][] };
      return rows.map((r) => ({
        relation: r[columns.indexOf('relation')],
        revoked: r[columns.indexOf('revoked_at')] !== null,
      }));
    };
    expect(await confirm()).toEqual([{ relation: 'granted:tick:run', revoked: false }]);
    await send('DELETE', route(s), asStaff, off);
    // OFF: the marker is live, the grant revoked, and the record of what OFF took live.
    expect(await confirm()).toEqual([
      { relation: 'granted:tick:run', revoked: true },
      { relation: 'switch:off', revoked: false },
      { relation: 'switched:tick:run', revoked: false },
    ]);
    await send('POST', route(s), asStaff, on);
    // ON: the grant is live again; the marker and the record stay as evidence, revoked.
    expect(await confirm()).toEqual([
      { relation: 'granted:tick:run', revoked: false },
      { relation: 'switch:off', revoked: true },
      { relation: 'switched:tick:run', revoked: true },
    ]);
  });

  it('is idempotent — a repeat answers changed: false', async () => {
    const s = await newScope();
    await send('DELETE', route(s), asStaff, off);
    const again = await send('DELETE', route(s), asStaff, off);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ schedules: 'off', changed: false, permissions: [] });
  });
});

/**
 * The status read (#1674): `GET .../system-grants` — "is this module switched off on this
 * scope?", without the scope's own SQL console. Same staff-only gate as the switch, and
 * the SAME `systemScheduleState` predicate `runDueSchedules` gates on, so a read that
 * disagreed with what the runner just did would fail here.
 */
describe('the status read route (#1674)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SR');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let asTenant: Record<string, string>;
  let asBuilder: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const route = (s: string, tenant: string = t) => `/tenants/${tenant}/scopes/${s}/system-grants`;
  const get = (path: string, headers: Record<string, string>) => app.request(path, { method: 'GET', headers });
  const off = (s: string, reason = 'incident: runaway tick') =>
    app.request(route(s), {
      method: 'DELETE',
      headers: asStaff,
      body: JSON.stringify({ moduleId: TICK, reason }),
    });
  const on = (s: string) =>
    app.request(route(s), {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ moduleId: TICK, reason: 'resolved' }),
    });

  const newScope = async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-status-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme-status', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');

    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ tenantId: t }),
    });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(t), tenantId: t, tenantSlug: 'acme-status' });
    asBuilder = { [SERVICE_TOKEN_HEADER]: push, 'content-type': 'application/json' };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads on, off (with who/when/why), and on again, agreeing with the runner at each step', async () => {
    const s = await newScope();
    const runnerState = async () => {
      const r = await host.runDueSchedules(TICK, t, scopeId.parse(s));
      return r.switchedOff ? 'off' : 'on';
    };

    const initial = await get(route(s), asStaff);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual([{ moduleId: TICK, schedules: 'on', switchedOff: null, recorded: null }]);
    expect(await runnerState()).toBe('on');

    const before = new Date().toISOString();
    await off(s);
    const offRead = await get(route(s), asStaff);
    expect(offRead.status).toBe(200);
    const offEntries = (await offRead.json()) as { moduleId: string; schedules: string; switchedOff: { actor: string; reason: string; at: string } | null }[];
    expect(offEntries).toEqual([
      {
        moduleId: TICK,
        schedules: 'off',
        switchedOff: { actor: staff, reason: 'incident: runaway tick', at: expect.any(String) },
        recorded: 'off',
      },
    ]);
    expect(offEntries[0]!.switchedOff!.at >= before).toBe(true);
    expect(await runnerState()).toBe('off');

    await on(s);
    const onRead = await get(route(s), asStaff);
    expect(await onRead.json()).toEqual([{ moduleId: TICK, schedules: 'on', switchedOff: null, recorded: 'on' }]);
    expect(await runnerState()).toBe('on');
  });

  it("REFUSES the tenant's own credential, with staff reading the same route as the positive twin", async () => {
    const s = await newScope();
    expect((await get(route(s), asTenant)).status).toBe(403);
    expect((await get(route(s), asStaff)).status).toBe(200);
  });

  it('REFUSES a builder, with staff reading the same route as the positive twin', async () => {
    const s = await newScope();
    expect((await get(route(s), asBuilder)).status).toBe(403);
    expect((await get(route(s), asStaff)).status).toBe(200);
  });

  it('answers 404 for a scope of another tenant', async () => {
    const s = await newScope();
    const foreign = await get(route(s, tenantId.parse(ulid())), asStaff);
    expect(foreign.status).toBe(404);
  });
});

/**
 * The fleet read (#1674): `GET /system-switches` — every scope with a module switched off,
 * from the directory's record, with no walk of every scope's store. Staff and the service
 * token only: a tenant credential and a builder are each refused, each beside a staff read
 * of the same route that succeeds.
 */
describe('the fleet read route (#1674)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SF');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let asTenant: Record<string, string>;
  let asBuilder: Record<string, string>;
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const switchRoute = (s: string) => `/tenants/${t}/scopes/${s}/system-grants`;
  const off = (s: string) =>
    app.request(switchRoute(s), { method: 'DELETE', headers: asStaff, body: JSON.stringify({ moduleId: TICK, reason: 'incident' }) });
  const on = (s: string) =>
    app.request(switchRoute(s), { method: 'POST', headers: asStaff, body: JSON.stringify({ moduleId: TICK, reason: 'resolved' }) });
  const fleet = async (query: string, headers: Record<string, string> = asStaff) =>
    app.request(`/system-switches?${query}`, { method: 'GET', headers });
  type Entry = { scopeId: string; position: string; operationId: string; vertical: string | null };
  const page = async (query: string) => {
    const res = await fleet(query);
    expect(res.status).toBe(200);
    return (await res.json()) as { entries: Entry[]; nextCursor: string | null };
  };

  const newScope = async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-fleet-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
      tenantTokenSecret: TENANT_SECRET,
      pushTokenSecret: PUSH_SECRET,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme-fleet', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');
    const minted = await app.request('/tenant-tokens', {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ tenantId: t }),
    });
    expect(minted.status).toBe(201);
    asTenant = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(t), tenantId: t, tenantSlug: 'acme-fleet' });
    asBuilder = { [SERVICE_TOKEN_HEADER]: push, 'content-type': 'application/json' };
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('lists what is switched off by default, drops a restored scope from it, and `position=all` shows both', async () => {
    const a = await newScope();
    const b = await newScope();
    await off(a);
    await off(b);
    await on(b);
    const offOnly = await page(`tenantId=${t}`);
    expect(offOnly.entries.map((e) => [e.scopeId, e.position])).toEqual([[a, 'off']]);
    expect(offOnly.entries[0]).toMatchObject({ vertical: 'tick-vertical', moduleId: TICK, reason: 'incident', actor: staff });
    const all = await page(`tenantId=${t}&position=all`);
    expect(all.entries.map((e) => e.scopeId).sort()).toEqual([a, b].sort());
    expect((await page(`tenantId=${t}&position=on`)).entries.map((e) => e.scopeId)).toEqual([b]);
    expect((await page(`scopeId=${b}`)).entries).toEqual([]);
    expect((await page(`vertical=other-vertical&tenantId=${t}`)).entries).toEqual([]);
  });

  it('pages by operation id, and the last page says so', async () => {
    const tenantScopes = await page(`tenantId=${t}&position=all&limit=200`);
    const already = tenantScopes.entries.length;
    for (let i = 0; i < 3; i++) await off(await newScope());
    const walked: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const next: { entries: Entry[]; nextCursor: string | null } = await page(
        `tenantId=${t}&position=all&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
      );
      walked.push(...next.entries.map((e) => e.operationId));
      cursor = next.nextCursor;
      pages++;
    } while (cursor !== null && pages < 10);
    expect(walked).toHaveLength(already + 3);
    expect(new Set(walked).size).toBe(walked.length);
    expect([...walked].sort()).toEqual(walked);
  });

  it("REFUSES a tenant's credential — even naming its own tenant — with staff reading the same route as the positive twin", async () => {
    const s = await newScope();
    await off(s);
    expect((await fleet(`tenantId=${t}`, asTenant)).status).toBe(403);
    expect((await fleet('', asTenant)).status).toBe(403);
    const twin = await fleet(`tenantId=${t}`, asStaff);
    expect(twin.status).toBe(200);
    expect(((await twin.json()) as { entries: Entry[] }).entries.map((e) => e.scopeId)).toContain(s);
  });

  it('REFUSES a builder, with staff reading the same route as the positive twin', async () => {
    const s = await newScope();
    await off(s);
    expect((await fleet(`tenantId=${t}`, asBuilder)).status).toBe(403);
    expect((await fleet(`tenantId=${t}`, asStaff)).status).toBe(200);
  });

  it('a restore of a backup from before the switch is put back off by the directory record, in the same request', async () => {
    const s = await newScope();
    const before = await host.admin.exportScope(staff, t, scopeId.parse(s));
    await off(s);
    const restored = await app.request(`/tenants/${t}/scopes/${s}/restore`, {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify(before),
    });
    expect(restored.status).toBe(200);
    const r = await host.runDueSchedules(TICK, t, scopeId.parse(s));
    expect(r).toMatchObject({ fired: 0, switchedOff: true });
    const status = await app.request(switchRoute(s), { method: 'GET', headers: asStaff });
    expect(((await status.json()) as { schedules: string; recorded: string }[])[0]).toMatchObject({
      schedules: 'off',
      recorded: 'off',
    });
  });
});

/**
 * The repair route (`POST /tenants/:t/scopes/:s/provision`, #1674): a hosted reconcile runs
 * in the vertical's own deployment, whose seat recreates a wiped scope's system grants live
 * (#1659), and the control plane re-asserts the directory's OFF after it. The fake
 * deployment does exactly that seat: it grants `tick:run` back, which is what the real one
 * does to a scope that lost its marker, and nothing else.
 */
describe('the repair route re-asserts the switch after the deployment reconciles (#1674)', () => {
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let reconciles = 0;

  const reseatingDeployment = () =>
    ({
      reconcileInstance: async (input: { tenantId: string; scopeId: string }) => {
        reconciles++;
        await host.admin.grantToSystem(staff, {
          moduleId: TICK,
          permission: 'tick:run' as PermissionKey,
          node: { tenantId: t, scopeId: scopeId.parse(input.scopeId) },
          grantedBy: staff,
        });
        return { tenantId: input.tenantId, scopeId: input.scopeId, owner: ulid() };
      },
    }) as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-repair-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    await host.admin.createTenant(staff, { id: t, slug: 'acme-repair', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a wiped scope that the deployment re-seats comes back OFF, and its twin with no record stays on', async () => {
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'tick-vertical': reseatingDeployment() },
    });
    const scopeWithSwitch = async (switchedOff: boolean) => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
      await host.admin.activateScope(staff, t, s);
      if (switchedOff) {
        await host.admin.revokeFromSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: s }, reason: 'incident' });
      }
      // Wiped: the marker and the grants are gone; the directory's record is not.
      await host.restoreScope(staff, t, s, { tenantId: t, scopeId: s, capturedAt: new Date().toISOString(), tables: [], stores: [] });
      return s;
    };
    const repair = (s: string) => app.request(`/tenants/${t}/scopes/${s}/provision`, { method: 'POST', headers: asStaff });

    const off = await scopeWithSwitch(true);
    const before = reconciles;
    expect((await repair(off)).status).toBe(200);
    expect(reconciles).toBe(before + 1);
    expect(await host.runDueSchedules(TICK, t, off)).toMatchObject({ fired: 0, switchedOff: true });

    const twin = await scopeWithSwitch(false);
    expect((await repair(twin)).status).toBe(200);
    expect(await host.runDueSchedules(TICK, t, twin)).toMatchObject({ fired: 1 });
  });
});

/**
 * The install route (`POST /verticals/:slug/instances`, #1674): `provisionInstance` runs the
 * deployment's own provision, and its seat recreates a wiped scope's system grants live
 * exactly as a reconcile's does. The route is idempotent (K-31), so an already-bound scope
 * can come back through it, and it writes the provisioned receipt, so no sweep follows. The
 * directory's OFF has to be re-asserted here too. A first install is recorded and not yet
 * active, with nothing switched off, and nothing is re-asserted for it.
 */
describe('the install route re-asserts the switch after the deployment provisions (#1674)', () => {
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;

  /** The deployment's provision: seats `tick:run` on a scope the directory knows. */
  const reseatingDeployment = {
    // An installed app keeps its owner of record, apart from the scope's own storage.
    ownerSeat: async () => ({ state: 'claimed', owner: null, firstSignIn: null, claimLink: null }),
    provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string }) => {
      const s = scopeId.parse(input.scopeId);
      if (await host.admin.getScopeRecord(staff, t, s)) {
        await host.admin.grantToSystem(staff, {
          moduleId: TICK,
          permission: 'tick:run' as PermissionKey,
          node: { tenantId: t, scopeId: s },
          grantedBy: staff,
        });
      }
      return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-install-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    await host.admin.createTenant(staff, { id: t, slug: 'acme-install', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const app = () =>
    createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'tick-vertical': reseatingDeployment },
    });
  const install = (s: string) =>
    app().request('/verticals/tick-vertical/instances', {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ tenantId: t, scopeId: s, owner: ulid(), slug: `s-${s.slice(-8).toLowerCase()}`, name: 'Install' }),
    });
  const boundScope = async (switchedOff: boolean) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    if (switchedOff) {
      await host.admin.revokeFromSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: s }, reason: 'incident' });
    }
    // Wiped: the marker and the grants are gone; the directory's record is not.
    await host.restoreScope(staff, t, s, { tenantId: t, scopeId: s, capturedAt: new Date().toISOString(), tables: [], stores: [] });
    return s;
  };

  it('a wiped, already-bound scope re-provisioned through the install path comes back OFF', async () => {
    const s = await boundScope(true);
    expect((await install(s)).status).toBe(201);
    expect(await host.runDueSchedules(TICK, t, s)).toMatchObject({ fired: 0, switchedOff: true });
  });

  it('twin: the same path with no record leaves the module on', async () => {
    const s = await boundScope(false);
    expect((await install(s)).status).toBe(201);
    expect(await host.runDueSchedules(TICK, t, s)).toMatchObject({ fired: 1 });
  });

  it('twin: a first install, recorded and not yet active, re-asserts nothing and still succeeds', async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    expect((await install(s)).status).toBe(201);
    expect(await host.admin.auditLog(staff, { scopeId: s, action: ['reassertSystemSwitch'] })).toEqual([]);
  });
});

/**
 * #1742: the record rides INTO the deployment's call, so the deployment switches the module
 * off inside the unit that re-seats it and its own sweeper cannot land in between. What is
 * proven here is the platform's half: what each call carries, for which scope, and what the
 * re-assert after it audits. The deployment's half (the switch in the seat's unit) is proven
 * on workerd in adapter-cloudflare's `#1742` describe.
 *
 * The fake deployments model a deployment that honours the list: a wiped scope's seat plus
 * the in-unit OFF leaves nothing live for the module, so they seat nothing and report the
 * move, which is the one case the platform's own re-assert cannot see to audit.
 */
describe('the record is carried into the deployment and its in-unit move audited (#1742)', () => {
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const FORGED = moduleId.parse('@test/never-switched');
  let dir: string;
  let host: SqliteScopeHost;
  const bodies: {
    verb: string;
    scopeId: string;
    switchedOff?: unknown;
    tenantHeld?: unknown;
    switchedOffPeers?: unknown;
    tenantHeldPeers?: unknown;
  }[] = [];
  /** #1869: where each restore was told its tables came from. */
  const restoreSources: { sourceScopeId?: string; exact?: boolean }[] = [];
  /** A move per module the platform sent, plus one the record never switched off. */
  const report = (switchedOff: string[] | undefined, peers?: string[]) =>
    switchedOff || peers
      ? {
          switchedOff: [
            ...[...(switchedOff ?? []), FORGED].map((m) => ({ moduleId: m, held: true, changed: true, permissions: ['tick:run'] })),
            // #2029: a peer's in-unit move names `vertical`.
            ...(peers ?? []).map((v) => ({ vertical: v, held: true, changed: true, permissions: [] })),
          ],
        }
      : {};

  const deployment = {
    reconcileInstance: async (input: {
      tenantId: string;
      scopeId: string;
      switchedOff?: string[];
      tenantHeld?: string[];
      switchedOffPeers?: string[];
      tenantHeldPeers?: string[];
    }) => {
      bodies.push({
        verb: 'reconcile',
        scopeId: input.scopeId,
        switchedOff: input.switchedOff,
        tenantHeld: input.tenantHeld,
        switchedOffPeers: input.switchedOffPeers,
        tenantHeldPeers: input.tenantHeldPeers,
      });
      return { tenantId: input.tenantId, scopeId: input.scopeId, owner: ulid(), ...report(input.switchedOff, input.switchedOffPeers) };
    },
    // An installed app keeps its owner of record, apart from the scope's own storage.
    ownerSeat: async () => ({ state: 'claimed', owner: null, firstSignIn: null, claimLink: null }),
    provisionInstance: async (input: { tenantId: string; scopeId: string; owner: string; switchedOff?: string[] }) => {
      bodies.push({ verb: 'provision', scopeId: input.scopeId, switchedOff: input.switchedOff });
      return { tenantId: input.tenantId, scopeId: input.scopeId, owner: input.owner, ...report(input.switchedOff) };
    },
    restoreScope: async (
      _t: string,
      s: string,
      _tables: unknown,
      opts?: { switchedOff?: string[]; tenantHeld?: string[]; sourceScopeId?: string; exact?: boolean },
    ) => {
      bodies.push({ verb: 'restore', scopeId: s, switchedOff: opts?.switchedOff, tenantHeld: opts?.tenantHeld });
      restoreSources.push({ sourceScopeId: opts?.sourceScopeId, exact: opts?.exact });
      return { tables: 0, ...report(opts?.switchedOff) };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-carry-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    await host.admin.createTenant(staff, { id: t, slug: 'acme-carry', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const app = () =>
    createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'tick-vertical': deployment } });
  /** A bound scope, switched off or not, then wiped: the marker gone, the record kept. */
  const wipedScope = async (switchedOff: boolean) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    if (switchedOff) {
      await host.admin.revokeFromSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: s }, reason: 'incident' });
    }
    await host.restoreScope(staff, t, s, { tenantId: t, scopeId: s, capturedAt: new Date().toISOString(), tables: [], stores: [] });
    bodies.length = 0;
    return s;
  };
  const reasserts = async (s: string) =>
    (await host.admin.auditLog(staff, { scopeId: scopeId.parse(s), action: ['reassertSystemSwitch'] })).map((e) => e.after);
  const inUnitRow = expect.objectContaining({ moduleId: TICK, changed: true, inUnit: true, permissions: ['tick:run'] });

  it('the repair route carries the scope its own list, and audits the move, never one the record does not hold', async () => {
    const off = await wipedScope(true);
    const on = await wipedScope(false);
    expect((await app().request(`/tenants/${t}/scopes/${off}/provision`, { method: 'POST', headers: asStaff })).status).toBe(200);
    expect((await app().request(`/tenants/${t}/scopes/${on}/provision`, { method: 'POST', headers: asStaff })).status).toBe(200);
    // Each call carries its own scope's record: the list for `off`, nothing for `on`.
    expect(bodies).toEqual([
      { verb: 'reconcile', scopeId: off, switchedOff: [TICK] },
      { verb: 'reconcile', scopeId: on, switchedOff: undefined },
    ]);
    // The move the deployment reported is audited once, as in-unit; the forged one is not.
    expect(await reasserts(off)).toEqual([inUnitRow]);
    expect(JSON.stringify(await reasserts(off))).not.toContain(FORGED);
    expect(await reasserts(on)).toEqual([]);
  });

  it('a recorded-off module held only by a tenant-level grant rides as tenantHeld, the others do not (#1823)', async () => {
    const TENANT_ONLY = moduleId.parse('@test/tenant-only');
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.grantToSystem(staff, {
      moduleId: TENANT_ONLY,
      permission: permissionKey.parse('x:run'),
      node: { tenantId: t, scopeId: null },
      grantedBy: staff,
    });
    for (const moduleId of [TICK, TENANT_ONLY]) {
      await host.admin.revokeFromSystem(staff, { moduleId, node: { tenantId: t, scopeId: s }, reason: 'incident' });
    }
    bodies.length = 0;
    expect((await app().request(`/tenants/${t}/scopes/${s}/provision`, { method: 'POST', headers: asStaff })).status).toBe(200);
    const dump = { tenantId: t, scopeId: s, capturedAt: new Date().toISOString(), tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], objects: [], rows: [] }] };
    expect((await app().request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: asStaff, body: JSON.stringify(dump) })).status).toBe(200);
    expect(bodies).toEqual([
      { verb: 'reconcile', scopeId: s, switchedOff: [TICK, TENANT_ONLY], tenantHeld: [TENANT_ONLY] },
      { verb: 'restore', scopeId: s, switchedOff: [TICK, TENANT_ONLY], tenantHeld: [TENANT_ONLY] },
    ]);
  });

  it('a recorded-off peer rides as switchedOffPeers (tenant-held ones as tenantHeldPeers), and its move is audited (#2029)', async () => {
    const PEER = 'acme/board-room';
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    // A tenant-level `vertical:` grant, written as the directory holds one (no verb writes it yet).
    (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): void } } }).directory
      .prepare(`INSERT OR REPLACE INTO _substrat_tenant_tuples (tenant_id, subject, relation, object, expires_at) VALUES (?, ?, ?, ?, NULL)`)
      .run(t, `vertical:${PEER}`, 'granted:x:read', `tenant:${t}`);
    await host.admin.revokeFromPeer(staff, { vertical: PEER, node: { tenantId: t, scopeId: s }, reason: 'incident' });
    // The scope loses its marker, the record keeps it.
    await host.restoreScope(staff, t, s, { tenantId: t, scopeId: s, capturedAt: new Date().toISOString(), tables: [], stores: [] });
    bodies.length = 0;
    expect((await app().request(`/tenants/${t}/scopes/${s}/provision`, { method: 'POST', headers: asStaff })).status).toBe(200);
    expect(bodies).toEqual([
      { verb: 'reconcile', scopeId: s, switchedOff: undefined, tenantHeld: undefined, switchedOffPeers: [PEER], tenantHeldPeers: [PEER] },
    ]);
    const peerRows = (await host.admin.auditLog(staff, { scopeId: s, action: ['reassertPeerSwitch'] })).map((e) => e.after);
    expect(peerRows).toContainEqual(expect.objectContaining({ vertical: PEER, calls: 'off', changed: true, inUnit: true }));
  });

  it('the install route carries the record, never the caller: a switchedOff in its body is dropped', async () => {
    const install = (s: string, extra: Record<string, unknown> = {}) =>
      app().request('/verticals/tick-vertical/instances', {
        method: 'POST',
        headers: asStaff,
        body: JSON.stringify({ tenantId: t, scopeId: s, owner: ulid(), slug: `c-${s.slice(-8).toLowerCase()}`, name: 'I', ...extra }),
      });
    const off = await wipedScope(true);
    expect((await install(off, { switchedOff: [FORGED] })).status).toBe(201);
    const fresh = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: fresh, vertical: 'tick-vertical' });
    expect((await install(fresh, { switchedOff: [TICK] })).status).toBe(201);
    expect(bodies).toEqual([
      { verb: 'provision', scopeId: off, switchedOff: [TICK] },
      { verb: 'provision', scopeId: fresh, switchedOff: undefined },
    ]);
    expect(await reasserts(off)).toEqual([inUnitRow]);
  });

  it('the staff restore route carries the record into the deployment restore, and audits its move', async () => {
    const off = await wipedScope(true);
    const dump = { tenantId: t, scopeId: off, capturedAt: new Date().toISOString(), tables: [{ name: 't', ddl: 'CREATE TABLE t (x)', columns: ['x'], objects: [], rows: [] }] };
    const res = await app().request(`/tenants/${t}/scopes/${off}/restore`, { method: 'POST', headers: asStaff, body: JSON.stringify(dump) });
    expect(res.status).toBe(200);
    expect(bodies).toEqual([{ verb: 'restore', scopeId: off, switchedOff: [TICK] }]);
    expect(await reasserts(off)).toEqual(expect.arrayContaining([inUnitRow]));
    // #1869: a backup is a caller-supplied dump, so its stated origin rides along, never as
    // `exact`: the deployment may fall back when that origin names none of its rows.
    const origin = scopeId.parse(ulid());
    const moved = await app().request(`/tenants/${t}/scopes/${off}/restore`, {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ ...dump, scopeId: origin }),
    });
    expect(moved.status).toBe(200);
    expect(restoreSources.slice(-2)).toEqual([
      { sourceScopeId: off, exact: false },
      { sourceScopeId: origin, exact: false },
    ]);
    // A separate `sourceScopeId` hint (an upload's own scope) wins for the re-point only; the
    // dump's own ids, which pick the keys that open sealed payloads, are not replaced by it.
    const hint = scopeId.parse(ulid());
    const hinted = await app().request(`/tenants/${t}/scopes/${off}/restore`, {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ ...dump, sourceScopeId: hint }),
    });
    expect(hinted.status).toBe(200);
    expect(restoreSources.at(-1)).toEqual({ sourceScopeId: hint, exact: false });
    // A hint that is not a scope id is refused, and nothing is restored.
    const before = restoreSources.length;
    const bad = await app().request(`/tenants/${t}/scopes/${off}/restore`, {
      method: 'POST',
      headers: asStaff,
      body: JSON.stringify({ ...dump, sourceScopeId: 'scope:x' }),
    });
    expect(bad.status).toBe(400);
    expect(restoreSources).toHaveLength(before);
  });
});

/**
 * #1742 review: a retried restore reads the record again on each attempt, as the staff restore
 * route always did, so the retry carries the record as it stands after the failed attempt.
 */
describe('a retried restore carries the record as it stands on that attempt (#1742 review)', () => {
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-retry-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    await host.admin.createTenant(staff, { id: t, slug: 'acme-retry', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A deployment whose first restore attempt fails transiently; `between` runs before the retry. */
  const flaky = (between: () => Promise<void>) => {
    const carried: unknown[] = [];
    const client = {
      restoreScope: async (_t: string, _s: string, _tables: unknown, opts?: { switchedOff?: string[] }) => {
        carried.push(opts?.switchedOff);
        if (carried.length === 1) {
          await between();
          throw new ControlPlaneError(503, 'restore: a transient storage blip');
        }
        return { tables: 0 };
      },
    } as unknown as VerticalClient;
    return { client, carried };
  };
  const restoreThrough = async (between: (s: string) => Promise<void>) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    // A backup from before the switch: the co-located copy it restores holds the grants, so
    // an operator can still restore the switch in the middle of the call.
    const dump = await host.admin.exportScope(staff, t, s);
    await host.admin.revokeFromSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: s }, reason: 'incident' });
    const { client, carried } = flaky(() => between(s));
    const app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      verticals: { 'tick-vertical': client },
      provisionRetryDelaysMs: [0],
    });
    const res = await app.request(`/tenants/${t}/scopes/${s}/restore`, { method: 'POST', headers: asStaff, body: JSON.stringify(dump) });
    expect(res.status).toBe(200);
    return carried;
  };

  it('an ON between attempts: the retry carries no list', async () => {
    const carried = await restoreThrough((s) =>
      host.admin
        .restoreToSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: scopeId.parse(s) }, reason: 'resolved' })
        .then(() => undefined),
    );
    expect(carried).toEqual([[TICK], undefined]);
  });

  it('twin: nothing between attempts, and the retry carries the list again', async () => {
    const carried = await restoreThrough(async () => undefined);
    expect(carried).toEqual([[TICK], [TICK]]);
  });
});

/**
 * #1742 review — the interleaving itself, through the repair route. The platform reads the
 * record, and an operator's ON lands before the deployment applies the list it was handed.
 * The fake deployment plays that call: the operator's `restoreToSystem` runs first, then
 * the stale list is applied. The in-unit OFF is played by a restore of a dump taken while
 * the module was off, which re-creates the marker without touching the record. The re-assert
 * after the call must leave the operator's ON standing, and say so on the admin log.
 */
describe('an ON between the record read and the deployment unit is not undone (#1742 review)', () => {
  const t = tenantId.parse(ulid());
  const staff = platformActorId.parse(ulid());
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  /** Per scope: the dump taken while off, and whether the operator's ON lands mid-call. */
  const plan = new Map<string, { whileOff: Awaited<ReturnType<SqliteScopeHost['admin']['exportScope']>>; onMidCall: boolean }>();

  const deployment = {
    reconcileInstance: async (input: { tenantId: string; scopeId: string; switchedOff?: string[] }) => {
      const s = scopeId.parse(input.scopeId);
      const p = plan.get(s)!;
      if (p.onMidCall) {
        await host.admin.restoreToSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: s }, reason: 'resolved mid-call' });
      }
      // The deployment's unit, applying the list it was handed: back off, a move it reports.
      const moved = (input.switchedOff ?? []).includes(TICK);
      if (moved) await host.restoreScope(staff, t, s, p.whileOff);
      return {
        tenantId: input.tenantId,
        scopeId: input.scopeId,
        owner: ulid(),
        ...(input.switchedOff
          ? { switchedOff: input.switchedOff.map((m) => ({ moduleId: m, held: true, changed: moved, permissions: ['tick:run'] })) }
          : {}),
      };
    },
  } as unknown as VerticalClient;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-schedule-switch-stale-'));
    host = new SqliteScopeHost({ dir });
    host.registerModule(tickModule);
    await host.admin.createTenant(staff, { id: t, slug: 'acme-stale', name: 'Acme' });
    await host.admin.grantEntitlement(staff, t, 'tick');
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const switchedOffScope = async (onMidCall: boolean) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'tick-vertical' });
    await host.admin.activateScope(staff, t, s);
    await host.admin.revokeFromSystem(staff, { moduleId: TICK, node: { tenantId: t, scopeId: s }, reason: 'incident' });
    plan.set(s, { whileOff: await host.admin.exportScope(staff, t, s), onMidCall });
    return s;
  };
  const repair = (s: string) =>
    createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { 'tick-vertical': deployment } }).request(
      `/tenants/${t}/scopes/${s}/provision`,
      { method: 'POST', headers: asStaff },
    );
  const rows = async (s: string) =>
    (await host.admin.auditLog(staff, { scopeId: scopeId.parse(s), action: ['reassertSystemSwitch'] })).map((e) => e.after);

  it("the operator's ON stands, and the revert of the stale move is audited", async () => {
    const s = await switchedOffScope(true);
    expect((await repair(s)).status).toBe(200);
    expect(await host.runDueSchedules(TICK, t, s)).toMatchObject({ fired: 1 });
    expect(await rows(s)).toEqual([expect.objectContaining({ moduleId: TICK, schedules: 'on', changed: true, staleCarry: true })]);
  });

  it('twin: with no ON mid-call, the carried list keeps the module off', async () => {
    const s = await switchedOffScope(false);
    expect((await repair(s)).status).toBe(200);
    expect(await host.runDueSchedules(TICK, t, s)).toMatchObject({ fired: 0, switchedOff: true });
    expect(JSON.stringify(await rows(s))).not.toContain('staleCarry');
  });
});
