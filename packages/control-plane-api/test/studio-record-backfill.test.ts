import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import {
  backfillStudioRecords,
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  mintPushToken,
  pushActorFor,
  pushTokenBuilderAuth,
  studioAdmittedScopesFor,
  studioRecordBackfillService,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * #4379's staff door for the backfill of studio projects removed before removals were marked: the
 * control plane pages the studio's candidates, hands each team's admitted scopes on (D-94: a scope's
 * own studio workspace is an agent the studio cannot find alone), and writes one admin-log row a page.
 * The studio's own judging is apps/builder/test/record-backfill.test.ts.
 */
describe("the studio's backfill of removed projects, behind a staff door", () => {
  let root: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const staff = platformActorId.parse(ulid());
  const team = tenantId.parse(ulid());
  const quiet = tenantId.parse(ulid());
  const store = scopeId.parse(ulid());
  const secret = 'studio-record-backfill-test';
  /** The studio's side of the binding: what it was asked, and what it answers. */
  const builder = vi.fn<(request: Request) => Promise<Response>>();
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const post = (body: unknown, headers: Record<string, string> = asStaff) =>
    app.request('/builder-studio/removed-projects/backfill', { method: 'POST', headers, body: JSON.stringify(body) });
  const judged: unknown[] = [];

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'studio-record-backfill-'));
    host = new SqliteScopeHost({ dir: root });
    await host.admin.createTenant(staff, { id: team, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(staff, { id: quiet, slug: 'tenant-a', name: 'Tenant A' });
    await host.provisionScope(staff, { tenantId: team, scopeId: store, vertical: 'todo' });
    await host.admin.activateScope(staff, team, store);
    await host.admin.admitStudioBuilder!(staff, { tenantId: team, scopeId: store, vertical: 'todo', versionId: 'v1', issuer: 'https://login.example.test', sub: 'person-1' });
    judged.length = 0;
    builder.mockReset();
    builder.mockImplementation(async (request) => {
      if (request.method === 'GET') {
        expect(new URL(request.url).searchParams.get('limit')).toBe('20');
        return Response.json({
          projects: [{ projectId: 'P1', tenantId: team }, { projectId: 'P2', tenantId: quiet }, { projectId: 'P3', tenantId: null }],
          nextCursor: 'P3',
        });
      }
      const body = (await request.json()) as { dryRun: boolean };
      judged.push(body);
      return Response.json({
        dryRun: body.dryRun,
        removed: [{ projectId: 'P1', tenantId: team, ...(body.dryRun ? {} : { purgeAfter: '2027-01-23T10:00:00.000Z' }) }],
        unreadable: [],
        already: [{ projectId: 'P4', tenantId: team }],
        counts: { judged: 2, removed: 1, listed: 1, unreadable: 0, already: 0 },
      });
    });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: pushTokenBuilderAuth(secret),
      studioRecordBackfill: studioRecordBackfillService({ fetch: builder }, 'service-token'),
    });
  });
  afterEach(async () => {
    await host.close();
    rmSync(root, { recursive: true, force: true });
  });

  const rows = () => host.admin.auditLog(staff, { action: ['backfillStudioRemovedProjects'] });

  it('is a dry run unless told, hands each team its admitted scopes, and writes a row naming ids and counts', async () => {
    const dry = await post({});
    expect(dry.status, await dry.clone().text()).toBe(200);
    expect(await dry.json()).toEqual({
      dryRun: true,
      cursor: null,
      nextCursor: 'P3',
      removed: [{ projectId: 'P1', tenantId: team }],
      unreadable: [{ projectId: 'P3', tenantId: null, reason: 'the turn rows do not name one team' }],
      already: [{ projectId: 'P4', tenantId: team }],
      counts: { judged: 3, removed: 1, listed: 1, unreadable: 1, already: 0 },
    });
    expect(judged).toEqual([{
      dryRun: true,
      projects: [{ projectId: 'P1', tenantId: team, scopeIds: [store] }, { projectId: 'P2', tenantId: quiet, scopeIds: [] }],
    }]);
    expect(builder.mock.calls.every(([r]) => r.headers.get('x-service-token') === 'service-token')).toBe(true);

    const run = await post({ dryRun: false, cursor: 'P0' });
    expect(await run.json()).toMatchObject({ dryRun: false, cursor: 'P0', removed: [{ projectId: 'P1', purgeAfter: '2027-01-23T10:00:00.000Z' }] });
    expect(new URL(builder.mock.calls[2]![0].url).searchParams.get('after')).toBe('P0');

    const audit = await rows();
    expect(audit.map((r) => ({ actor: r.actor, tenantId: r.tenantId, after: r.after }))).toEqual([
      { actor: staff, tenantId: null, after: { dryRun: true, cursor: null, nextCursor: 'P3', judged: 3, removed: 1, listed: 1, unreadable: 1, already: 0, projectIds: ['P1'], alreadyIds: ['P4'], answered: true, askedIds: ['P1', 'P2'] } },
      // A run names what it sends to be judged before the studio marks anything, then writes the answer.
      { actor: staff, tenantId: null, after: { dryRun: false, cursor: 'P0', nextCursor: 'P3', judged: 0, removed: 0, listed: 0, unreadable: 0, already: 0, projectIds: [], alreadyIds: [], answered: false, askedIds: ['P1', 'P2'] } },
      { actor: staff, tenantId: null, after: { dryRun: false, cursor: 'P0', nextCursor: 'P3', judged: 3, removed: 1, listed: 1, unreadable: 1, already: 0, projectIds: ['P1'], alreadyIds: ['P4'], answered: true, askedIds: ['P1', 'P2'] } },
    ]);
  });

  it('refuses anyone but staff, and a malformed body, before asking the studio', async () => {
    const token = await mintPushToken(secret, { actor: await pushActorFor(team), tenantId: team, tenantSlug: 'acme' });
    const builderCall = await post({}, { 'x-service-token': token, 'content-type': 'application/json' });
    expect(builderCall.status).toBe(403);
    expect((await post({ dryRun: 'no' })).status).toBe(400);
    expect((await post({ limit: 21 })).status).toBe(400);
    expect(builder).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it('a run names every project it may mark before the studio marks any, so a page that dies halfway leaves none unnamed', async () => {
    // A studio whose candidates leave a marked project out, as `studio/unmarked-turn-projects` does.
    const marked = new Set<string>();
    let dies = true;
    builder.mockImplementation(async (request) => {
      if (request.method === 'GET') {
        const all = [{ projectId: 'P1', tenantId: team }, { projectId: 'P2', tenantId: quiet }];
        return Response.json({ projects: all.filter((p) => !marked.has(p.projectId)), nextCursor: null });
      }
      const { projects } = (await request.json()) as { projects: { projectId: string; tenantId: string }[] };
      // It marks the first project, then the worker dies before it answers.
      marked.add(projects[0]!.projectId);
      if (dies) return new Response('worker died', { status: 500 });
      return Response.json({
        dryRun: false,
        removed: projects.map((p) => ({ ...p, purgeAfter: '2027-01-23T10:00:00.000Z' })),
        unreadable: [],
        already: [],
        counts: { judged: projects.length, removed: projects.length, listed: 0, unreadable: 0, already: 0 },
      });
    });
    const asked = { dryRun: false, cursor: null, nextCursor: null, judged: 0, removed: 0, listed: 0, unreadable: 0, already: 0, projectIds: [], alreadyIds: [], answered: false };

    expect((await post({ dryRun: false })).status).toBeGreaterThanOrEqual(500);
    expect((await rows()).map((r) => r.after)).toEqual([{ ...asked, askedIds: ['P1', 'P2'] }]);

    // The retry's page no longer holds P1: only the row written before the first call names it.
    dies = false;
    expect((await post({ dryRun: false })).status).toBe(200);
    expect((await rows()).map((r) => r.after)).toEqual([
      { ...asked, askedIds: ['P1', 'P2'] },
      { ...asked, askedIds: ['P2'] },
      { ...asked, judged: 1, removed: 1, projectIds: ['P2'], answered: true, askedIds: ['P2'] },
    ]);
  });

  it('the way back: staff drop a mark, deleting nothing, and each call writes a row under the mark\'s team', async () => {
    builder.mockImplementation(async (request) => {
      expect(new URL(request.url).pathname).toBe('/internal/record-backfill/keep');
      const { projectId } = (await request.json()) as { projectId: string };
      return Response.json(projectId === 'P1' ? { dropped: true, tenantId: team } : { dropped: false, tenantId: null });
    });
    const keep = (projectId: string, headers: Record<string, string> = asStaff) =>
      app.request(`/builder-studio/removed-projects/${projectId}/keep`, { method: 'POST', headers });
    expect(await (await keep('P1')).json()).toEqual({ projectId: 'P1', dropped: true, tenantId: team });
    expect(await (await keep('P9')).json()).toEqual({ projectId: 'P9', dropped: false, tenantId: null });
    const audit = await host.admin.auditLog(staff, { action: ['keepStudioRemovedProject'] });
    // Each call writes its attempt before it asks, then the answer under the mark's team.
    expect(audit.map((r) => ({ actor: r.actor, tenantId: r.tenantId, after: r.after }))).toEqual([
      { actor: staff, tenantId: null, after: { projectId: 'P1', dropped: false, answered: false } },
      { actor: staff, tenantId: team, after: { projectId: 'P1', dropped: true, answered: true } },
      { actor: staff, tenantId: null, after: { projectId: 'P9', dropped: false, answered: false } },
      { actor: staff, tenantId: null, after: { projectId: 'P9', dropped: false, answered: true } },
    ]);
    const token = await mintPushToken(secret, { actor: await pushActorFor(team), tenantId: team, tenantSlug: 'acme' });
    builder.mockClear();
    expect((await keep('P1', { 'x-service-token': token })).status).toBe(403);
    expect(builder).not.toHaveBeenCalled();
  });

  it('a keep whose answer is lost after the drop is still named by its attempt row, which a retry cannot recover', async () => {
    const marks = new Map([['P1', team]]);
    builder.mockImplementation(async (request) => {
      const { projectId } = (await request.json()) as { projectId: string };
      const tenant = marks.get(projectId) ?? null;
      marks.delete(projectId);
      // The studio drops the mark, then the answer is lost.
      return tenant ? new Response('lost', { status: 500 }) : Response.json({ dropped: false, tenantId: null });
    });
    const keep = () => app.request('/builder-studio/removed-projects/P1/keep', { method: 'POST', headers: asStaff });
    expect((await keep()).status).toBeGreaterThanOrEqual(500);
    expect(await (await keep()).json()).toEqual({ projectId: 'P1', dropped: false, tenantId: null });
    const audit = await host.admin.auditLog(staff, { action: ['keepStudioRemovedProject'] });
    expect(audit.map((r) => r.after)).toEqual([
      { projectId: 'P1', dropped: false, answered: false },
      { projectId: 'P1', dropped: false, answered: false },
      { projectId: 'P1', dropped: false, answered: true },
    ]);
  });

  describe('when a row cannot be written', () => {
    /** The host's admin, whose backfill rows fail from the `failAt`-th on. */
    const failing = (failAt: number) => {
      let n = 0;
      return Object.assign(Object.create(host.admin) as typeof host.admin, {
        recordStudioRecordBackfill: async (...args: Parameters<NonNullable<typeof host.admin.recordStudioRecordBackfill>>) => {
          n += 1;
          if (n >= failAt) throw new Error('the admin log is unavailable');
          return host.admin.recordStudioRecordBackfill!(...args);
        },
      });
    };
    const studio = () => studioRecordBackfillService({ fetch: builder }, 'service-token');
    const judging = () => builder.mock.calls.filter(([r]) => r.method === 'POST').length;

    it('the attempt row fails: the studio is not asked, and nothing is marked', async () => {
      await expect(backfillStudioRecords({ admin: failing(1), actor: staff, studio: studio() }, { dryRun: false, limit: 20 })).rejects.toThrow('the admin log is unavailable');
      expect(judging()).toBe(0);
      expect(await rows()).toEqual([]);
    });

    it('the result row fails: the call fails, and the attempt row names every project the run may have marked', async () => {
      await expect(backfillStudioRecords({ admin: failing(2), actor: staff, studio: studio() }, { dryRun: false, limit: 20 })).rejects.toThrow('the admin log is unavailable');
      expect(judging()).toBe(1);
      expect((await rows()).map((r) => r.after)).toEqual([expect.objectContaining({ answered: false, askedIds: ['P1', 'P2'] })]);
    });
  });

  it("names a tenant's admitted scopes for the purge, and refuses rather than cuts a list over its bound", async () => {
    const deps = { admin: host.admin, actor: staff };
    expect(await studioAdmittedScopesFor(deps, team)).toEqual({ scopeIds: [store] });
    expect(await studioAdmittedScopesFor(deps, quiet)).toEqual({ scopeIds: [] });
    const many = { admin: { studioAdmittedScopes: async () => Array.from({ length: 101 }, () => scopeId.parse(ulid())) }, actor: staff };
    await expect(studioAdmittedScopesFor(many, team)).rejects.toMatchObject({ status: 409 });
    await expect(studioAdmittedScopesFor({ admin: {}, actor: staff }, team)).rejects.toMatchObject({ status: 501 });
  });
});
