import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import {
  platformActorId, principalId, scopeId, tenantId,
  type IssuerRewindOverview, type IssuerRewindSettled, type ScopeId, type TenantId,
} from '@substrat-run/contracts';
import {
  ControlPlaneError, DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, UNSAFE_devPlatformActorAuth, createControlPlaneApi, tenantTokenAuth, type VerticalClient,
} from '../src/index.js';
import { heldManifest, heldVersion } from './held-manifest.js';
import { createControlPlaneApi as servingApi } from './setup/build-fixtures.js';

/**
 * Staff take an auth-server back (`src/issuer-rewind.ts`): the order it is asked in, the rows it leaves
 * and what they hold back. The issuer is a fake that answers as told; the real one is
 * `demos/auth-server/test/workerd/issuer-rewind.test.ts`'s.
 */
describe('/tenants/:t/scopes/:s/issuer-rewind', () => {
  const SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const staffHeaders = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const team = tenantId.parse(ulid());
  const managed = tenantId.parse(ulid());
  const stranger = tenantId.parse(ulid());
  const takenAt = new Date(Date.now() - 1).toISOString();
  const point = (id: string, reason = 'staff') => ({ id, takenAt, reason, refusal: null });
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let issuer: ScopeId;

  /** What the issuer answers next, and what it was asked. */
  let asked: string[];
  let fail: Record<string, ControlPlaneError>;
  let settles: IssuerRewindSettled['outcome'][];
  let started: string[];
  /** Run once, before the issuer's next answer to a settle arrives. */
  let meanwhile: (() => Promise<unknown>) | undefined;
  let kept: unknown;
  const verb = <T>(name: string, answer: (input: { rewindId: string; pointId: string }) => T) => async (input: { rewindId: string; pointId: string }): Promise<T> => {
    asked.push(name);
    if (name === 'start') started.push(input.rewindId);
    if (fail[name]) throw fail[name];
    return answer(input);
  };
  const fakeIssuer = {
    issuerRewindState: verb('state', () => ({ state: 'open', endFrom: null, returned: null, points: [point('p1')] })),
    checkIssuerRewind: verb('check', ({ pointId }) => point(pointId)),
    takeIssuerPoint: verb('point', () => point('u1', 'undo')),
    startIssuerRewind: verb('start', ({ rewindId }) => ({ rewindId, point: point('p1') })),
    settleIssuerRewind: async (input: { rewindId: string; pointId: string }) => {
      const answer = await verb('settle', () => ({ outcome: settles.length > 1 ? settles.shift()! : settles[0]! }))(input);
      const other = meanwhile;
      meanwhile = undefined;
      await other?.();
      return answer;
    },
    endIssuerRewind: verb('end', (input) => (kept = (input as { keep?: unknown }).keep, {
      rewindIds: started, endedAt: takenAt, signInsEnded: 3, mailCancelled: 1, shutOutAgain: 1,
      administratorsRemoved: ['person-a'], clientsStopped: [], kept: { administrators: [], clients: ['app-1'] },
      passwordsCleared: ['person-b'], accountsRemoved: 0, shutOutForAddress: [], clientsLost: [], administratorsLost: [], shutOutByRewind: [],
    })),
  } as unknown as VerticalClient;

  const scope = async (t: TenantId, vertical: string) => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-issuer-rewind-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), authenticateTenantService: tenantTokenAuth(SECRET, staff), tenantTokenSecret: SECRET, settingsMoveWaitMs: 0,
      verticals: { 'team-auth': fakeIssuer, 'acme/auth': fakeIssuer, desk: {} as VerticalClient }, issuerRewindWaitMs: 1,
    });
    await host.admin.registerVertical(staff, { slug: 'team-auth', name: 'Auth', source: 'builtin', provides: ['oidc-issuer'] });
    await host.admin.registerVertical(staff, { slug: 'desk', name: 'Desk', source: 'builtin' });
    await host.admin.createTenant(staff, { id: team, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: managed, slug: 'tenant-a', name: 'A', provisionedByTenant: team });
    await host.admin.registerVertical(staff, { slug: 'acme/auth', name: 'Own auth', source: 'cli', ownerTenant: team, provides: ['oidc-issuer'] });
    await host.admin.createTenant(staff, { id: stranger, slug: 'tenant-b', name: 'B' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    [asked, fail, settles, started, meanwhile] = [[], {}, ['rewound'], [], undefined];
    issuer = await scope(team, 'team-auth');
  });

  const call = async (path: string, body?: unknown, headers: Record<string, string> = staffHeaders, s: ScopeId = issuer) => {
    const res = await app.request(`/tenants/${team}/scopes/${s}/${path}`, body === undefined ? { headers } : { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> & Partial<IssuerRewindOverview> };
  };
  const ask = { pointId: 'p1', note: 'a wrong setting' };
  const rows = async () => (await host.admin.auditLog(staff, { scopeId: issuer, action: ['rewindIssuer', 'endIssuerRewind', 'rewindScope'] }))
    .map((r) => `${r.action} ${(r.after as { phase?: string }).phase}`);

  it('goes back once it is suspended, and serves again only after everything that came back has ended', async () => {
    expect(await call('issuer-rewind', ask)).toMatchObject({ status: 409 });
    expect((await call('suspend', {})).status).toBe(200);
    expect(await call('issuer-rewind', ask)).toMatchObject({ status: 200, body: { rewindId: started[0], outcome: 'rewound', undo: { id: 'u1' } } });
    expect(asked).toEqual(['check', 'point', 'start', 'settle']);

    // It is told of neither while it is closed; a stranger's is not its business.
    const mine = await scope(managed, 'desk');
    await scope(stranger, 'desk');
    expect(await call('unsuspend', {})).toMatchObject({ status: 409 });
    expect((await call('archive', {})).status).toBe(200);
    expect(await call('unarchive', {})).toMatchObject({ status: 409 });

    fail.end = new ControlPlaneError(409, 'not before then');
    expect(await call('issuer-rewind/end-everything', {})).toMatchObject({ status: 409 });
    expect(await call('unarchive', {})).toMatchObject({ status: 409 });
    fail = {};
    expect((await call('issuer-rewind/end-everything', { keep: {}, clients: ['app-1'] })).status).toBe(400);
    expect(await call('issuer-rewind/end-everything', { clients: ['app-1'] })).toMatchObject({ status: 200, body: { administratorsRemoved: ['person-a'] } });
    expect(kept).toEqual({ administrators: [], clients: ['app-1'] });
    // Who was named is in the row, and of everybody else a count.
    const [row] = await host.admin.auditLog(staff, { scopeId: issuer, action: 'endIssuerRewind', order: 'desc' });
    expect(row!.after).toMatchObject({ phase: 'applied', kept, administratorsRemoved: 1, passwordsCleared: 1 });
    expect(await rows()).toEqual([
      'rewindIssuer intent', 'rewindIssuer applied', 'endIssuerRewind intent', 'endIssuerRewind refused', 'endIssuerRewind intent', 'endIssuerRewind applied',
    ]);
    const { body } = await call('issuer-rewind');
    expect(body.rewinds).toMatchObject([{ rewindId: started[0], status: 'ended', undo: { id: 'u1' }, note: ask.note }]);
    expect(body.todo!.since).toBe(takenAt);
    expect(body.todo!.done.map((d) => d.scopeId)).toContain(mine);
    expect(body.todo!.done.filter((d) => d.tenantId === stranger || d.scopeId === issuer)).toEqual([]);
    expect((await call('unarchive', {})).status).toBe(200);
  });

  it('leaves no row for a point the issuer refuses, and a refused one where the rewind is', async () => {
    await call('suspend', {});
    fail.check = new ControlPlaneError(409, 'a person was deleted after it');
    expect(await call('issuer-rewind', ask)).toMatchObject({ status: 409 });
    expect(await rows()).toEqual([]);
    fail = { start: new ControlPlaneError(409, 'a person was deleted after it') };
    expect(await call('issuer-rewind', ask)).toMatchObject({ status: 409 });
    expect(await rows()).toEqual(['rewindIssuer intent', 'rewindIssuer refused']);
    expect((await call('unsuspend', {})).status).toBe(200);
  });

  it('with the answer lost, stays suspended until the issuer says what became of it', async () => {
    await call('suspend', {});
    fail = { start: new ControlPlaneError(502, 'lost'), settle: new ControlPlaneError(502, 'lost') };
    expect(await call('issuer-rewind', ask)).toMatchObject({ status: 200, body: { outcome: 'unknown' } });
    expect(await rows()).toEqual(['rewindIssuer intent']);
    expect(await call('unsuspend', {})).toMatchObject({ status: 409 });
    [fail, settles] = [{}, ['restarting', 'not-rewound']];
    expect(await call('issuer-rewind', ask)).toMatchObject({ status: 409 });
    const end = await call('issuer-rewind/end-everything', {});
    expect(end.status).toBe(409);
    expect(JSON.stringify(end.body)).toContain(`issuer-rewind/${started[0]}/settle`);
    expect(asked).not.toContain('end');
    expect(await rows()).toEqual(['rewindIssuer intent']);
    expect(started).toHaveLength(1);
    expect(await call(`issuer-rewind/${started[0]}/settle`, {})).toMatchObject({ status: 200, body: { outcome: 'not-rewound' } });
    expect(await rows()).toEqual(['rewindIssuer intent', 'rewindIssuer refused']);
    expect(await call('issuer-rewind')).toMatchObject({ body: { todo: null } });
    expect((await call('unsuspend', {})).status).toBe(200);
  });

  describe('in a directory that marks its scopes', () => {
    let to: { moving: boolean; servingRef: string | null };
    beforeEach(() => {
      to = { moving: false, servingRef: null };
      host.admin.markScopeSettings = async () => (to.moving ? null : { mark: ulid(), versionId: null, servingRef: to.servingRef });
      host.admin.releaseScopeSettings = async () => {};
    });
    afterEach(() => {
      delete host.admin.markScopeSettings;
      delete host.admin.releaseScopeSettings;
    });

    it('does not go back, and leaves no row, while it is being moved or once it was', async () => {
      await call('suspend', {});
      to.moving = true;
      expect(await call('issuer-rewind', ask)).toMatchObject({ status: 409, body: { detail: expect.stringContaining('being moved') } });
      to = { moving: false, servingRef: 'elsewhere' };
      expect(await call('issuer-rewind', ask)).toMatchObject({ status: 409, body: { detail: expect.stringContaining('moved meanwhile') } });
      expect([started, await rows()]).toEqual([[], []]);
      to.servingRef = null;
      expect(await call('issuer-rewind', ask)).toMatchObject({ status: 200, body: { outcome: 'rewound' } });
      expect((await call('issuer-rewind/end-everything', {})).status).toBe(200);
    });

    it('is asked neither what became of it nor to end it while it is being moved', async () => {
      await call('suspend', {});
      await call('issuer-rewind', ask);
      asked = [];
      to.moving = true;
      expect(await call(`issuer-rewind/${started[0]}/settle`, {})).toMatchObject({ status: 409 });
      expect(await call('issuer-rewind/end-everything', {})).toMatchObject({ status: 409 });
      expect(asked).toEqual([]);
      to.moving = false;
      expect((await call('issuer-rewind/end-everything', {})).status).toBe(200);
    });
  });

  it('writes one outcome when two ask at the same time what became of it', async () => {
    await call('suspend', {});
    fail = { start: new ControlPlaneError(502, 'lost'), settle: new ControlPlaneError(502, 'lost') };
    await call('issuer-rewind', ask);
    fail = {};
    const settle = () => call(`issuer-rewind/${started[0]}/settle`, {});
    let other: unknown;
    meanwhile = async () => { other = await settle(); };
    expect(await settle()).toMatchObject({ status: 200, body: { outcome: 'rewound' } });
    expect(other).toMatchObject({ status: 200, body: { outcome: 'rewound' } });
    expect(await rows()).toEqual(['rewindIssuer intent', 'rewindIssuer applied']);
    // Every install of the app is judged at a promote, so none is left open.
    expect((await call('issuer-rewind/end-everything', {})).status).toBe(200);
  });

  it('moves to no other version until it has ended, unless staff name the rewind in the promote', async () => {
    const own = await scope(team, 'acme/auth');
    const version = async (slug: string) => {
      const id = ulid();
      await host.admin.publishVersion(staff, await heldVersion({ id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null }));
      await host.admin.admitVersion(staff, id);
      return id;
    };
    const promote = async (slug: string, versionId: string, openRewinds?: string[], headers = staffHeaders) => {
      const res = await app.request(`/verticals/${encodeURIComponent(slug)}/channels/prod/promote`, {
        method: 'POST', headers, body: JSON.stringify({ versionId, acknowledge: { permissionChange: true, migrationChange: true, ...(openRewinds ? { openRewinds } : {}) } }),
      });
      return { status: res.status, text: await res.text() };
    };
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: staffHeaders, body: JSON.stringify({ tenantId: team, principal: principalId.parse(ulid()) }) });
    const asTeam = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    const next = await version('acme/auth');
    await call('suspend', {}, staffHeaders, own);
    expect((await call('issuer-rewind', ask, staffHeaders, own)).status).toBe(200);
    const [rewindId] = started;

    for (const [path, body] of [['version', { versionId: next }], ['adopt-serving', {}], ['adopt-major', { major: 1 }], ['rebind-vertical', { vertical: 'team-auth' }]] as const) {
      expect(await call(path, body, staffHeaders, own), path).toMatchObject({ status: 409, body: { detail: expect.stringContaining(`nothing was moved: this auth server was taken back`) } });
    }
    const refused = await promote('acme/auth', next);
    expect(refused).toMatchObject({ status: 409, text: expect.stringContaining(rewindId!) });
    expect((await promote('acme/auth', next, [ulid()])).status).toBe(409);
    // Its team is told that staff are at work, and not on whose; and cannot pass it.
    const theirs = await promote('acme/auth', next, undefined, asTeam);
    expect(theirs).toMatchObject({ status: 409, text: expect.stringContaining('staff are working on') });
    expect(theirs.text).not.toMatch(new RegExp(`${rewindId}|issuer_rewind_open`));
    expect((await promote('acme/auth', next, [rewindId!], asTeam)).status).toBe(403);
    // Another auth server's app is not held by it.
    expect((await promote('team-auth', await version('team-auth'))).status).toBe(200);

    expect((await promote('acme/auth', next, [rewindId!])).status).toBe(200);
    const [row] = await host.admin.auditLog(staff, { action: 'promoteVersion', order: 'desc' });
    expect(JSON.stringify(row!.after)).toContain(rewindId);
    expect((await call('issuer-rewind/end-everything', {}, staffHeaders, own)).status).toBe(200);
    expect((await promote('acme/auth', await version('acme/auth'))).status).toBe(200);
  });

  it('is seen by a promote that began before it, right before the upload', async () => {
    const uploads: string[] = [];
    const serving = servingApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVerticalRef: async () => fakeIssuer,
      deployVertical: async (ref: string) => { uploads.push(ref); },
      fetchVerticalModules: async () => [{ name: 'worker.js', content: new TextEncoder().encode('export default {}'), contentType: 'application/javascript+module' }],
    });
    const push = async (version: string) => {
      const form = new FormData();
      form.set('manifest', JSON.stringify(await heldManifest({
        version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], provides: ['oidc-issuer'],
        bindings: [{ type: 'durable_object_namespace', name: 'SCOPE', class_name: 'ScopeDO' }],
        digests: { manifest: `m-${version}`, permission: 'p', migration: 'g' }, registry: { permissions: [], roles: [], entityGrants: [] },
      })));
      form.set('tenant', 'acme');
      form.set('worker.js', new Blob(['export default {}'], { type: 'application/javascript+module' }), 'worker.js');
      const res = await serving.request('/verticals/issuer/deploy', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff }, body: form });
      expect(res.status, await res.clone().text()).toBe(201);
      return (await res.json()) as { id: string; verticalSlug: string };
    };
    const promote = ({ id, verticalSlug }: { id: string; verticalSlug: string }) => serving.request(`/verticals/${encodeURIComponent(verticalSlug)}/channels/prod/promote`, {
      method: 'POST', headers: staffHeaders, body: JSON.stringify({ versionId: id }),
    });
    const [first, next] = [await push('1.0.0'), await push('1.1.0')];
    expect((await promote(first)).status).toBe(200);
    const s = await scope(team, first.verticalSlug);
    const real = host.admin.promoteVersion.bind(host.admin);
    const spy = vi.spyOn(host.admin, 'promoteVersion').mockImplementation(async (...args) => {
      const moved = await real(...args);
      const at = { id: 'p1', takenAt };
      if (!args[5]?.judgeOnly) await host.admin.recordIssuerRewind(staff, { change: 'rewind', phase: 'intent', tenantId: team, scopeId: s, operationId: ulid(), point: at, undo: at, note: '' });
      return moved;
    });
    const before = uploads.length;
    const res = await promote(next);
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect(await res.text()).toContain('nothing was uploaded');
    expect(uploads).toHaveLength(before);
    expect((await host.admin.verticalServing(staff, next.verticalSlug))?.versionId).toBe(first.id);
  });

  it('is staff’s, is an auth-server’s, and is the only way one goes back', async () => {
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: staffHeaders, body: JSON.stringify({ tenantId: team, principal: principalId.parse(ulid()) }) });
    const asTeam = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    for (const [path, body] of [['', undefined], ['', ask], ['/point', {}], [`/${ulid()}/settle`, {}], ['/end-everything', {}]] as const) {
      expect((await call(`issuer-rewind${path}`, body, asTeam)).status).toBe(403);
    }
    for (const headers of [staffHeaders, asTeam]) {
      expect(await call('rewind', { bookmark: 'b', force: true }, headers)).toMatchObject({ status: 409 });
    }
    expect(await call('issuer-rewind', undefined, staffHeaders, await scope(team, 'desk'))).toMatchObject({ status: 409 });
    expect(asked).toEqual([]);
    expect(await rows()).toEqual([]);

    // Why staff did it is staff's.
    await call('suspend', {});
    await call('issuer-rewind', ask);
    const log = await app.request(`/admin-log?tenantId=${team}&action=rewindIssuer`, { headers: asTeam });
    expect(log.status).toBe(200);
    const text = await log.text();
    expect(text).toContain(started[0]);
    expect(text).not.toContain(ask.note);
  });
});
