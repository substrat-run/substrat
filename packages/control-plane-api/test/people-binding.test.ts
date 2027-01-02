import { besideParent } from './support/family.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * K-63, target §4: an install binds a dependent to its master. Notes takes its people from Todo
 * (`people: { master: 'todo' }` on its running version), and the install records WHICH Todo, as
 * the Notes scope's peer binding for `todo`: the binding the router's peer resolution reads for
 * the person question. What matters is what is never done: a second master install, or a bound
 * one going away, never moves a dependent to another master's people.
 */
describe('the install binding a dependent to its master (K-63)', () => {
  const TENANT_SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const newTenant = async () => {
    const t = tenantId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `people-${t.toLowerCase()}`, name: 'People' });
    const minted = await app.request('/tenant-tokens', { method: 'POST', headers: asStaff, body: JSON.stringify({ tenantId: t }) });
    expect(minted.status).toBe(201);
    const headers = { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token, 'content-type': 'application/json' };
    return { t, headers };
  };
  const install = async (t: TenantId, vertical: string, manifest: object): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${vertical}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.bindScopeVersion(staff, t, s, id);
    return s;
  };
  const todo = (t: TenantId) => install(t, 'todo', { calls: ['notes'] });
  const notes = (t: TenantId) => install(t, 'notes', { calls: ['todo'], people: { master: 'todo' } });
  const bind = async (t: TenantId, s: ScopeId, headers: Record<string, string>, chosen?: string) => {
    const res = await app.request(`/tenants/${t}/scopes/${s}/people-master`, {
      method: 'POST', headers, ...(chosen ? { body: JSON.stringify({ targetScopeId: chosen }) } : {}),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-people-binding-'));
    host = new SqliteScopeHost({
      dir,
      permissions: { modules: [], scopeTypes: [{ name: 'home', modules: [], children: ['record'] }, { name: 'record', modules: [] }] },
    });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
    });
    for (const slug of ['todo', 'notes', 'jot']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('marks a held master once without replacing its binding', async () => {
    const { t, headers } = await newTenant();
    const master = await todo(t);
    const dependent = await notes(t);
    await host.admin.setPeerBinding(staff, t, dependent, 'todo', master);
    const kept = { outcome: 'kept', master: 'todo', targetScopeId: master };
    expect((await bind(t, dependent, headers)).body).toEqual({ ...kept, operationId: expect.any(String) });
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: master, people: true });
    expect((await bind(t, dependent, headers)).body).toEqual(kept);
  });

  it("binds the tenant's one master install, audited, and keeps it when a second master is installed", async () => {
    const { t, headers } = await newTenant();
    const master = await todo(t);
    const dependent = await notes(t);
    // The tenant's choice alone: staff may read a binding, never make one.
    expect((await bind(t, dependent, asStaff)).status).toBe(403);

    expect(await bind(t, dependent, headers)).toEqual({
      status: 200,
      body: { outcome: 'bound', master: 'todo', targetScopeId: master, changed: true, operationId: expect.any(String) },
    });
    // K-63: the row records that it is the master's, which is what the directory reads.
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: master, invalidated: false, people: true });
    const log = await app.request(`/admin-log?tenantId=${t}&scopeId=${dependent}&action=setPeerBinding`, { headers: asStaff });
    expect(((await log.json()) as { entries: { after: { phase: string } }[] }).entries.map((r) => r.after.phase)).toEqual(['intent', 'applied']);

    // A second Todo would make slug resolution ambiguous; the binding is what keeps Notes' master.
    await todo(t);
    expect((await bind(t, dependent, headers)).body).toEqual({ outcome: 'kept', master: 'todo', targetScopeId: master });
    // The master itself declares no master, and a run on it writes nothing.
    expect((await bind(t, master, headers)).body).toEqual({ outcome: 'no-master' });
    expect(await host.admin.peerBindings(staff, t, master)).toEqual([]);
  });

  it('never moves a dependent whose master went away to the master installed after it', async () => {
    const { t, headers } = await newTenant();
    const first = await todo(t);
    const dependent = await notes(t);
    await bind(t, dependent, headers);
    await host.admin.archiveScope(staff, t, first);
    await todo(t);
    expect((await bind(t, dependent, headers)).body).toEqual({ outcome: 'bound-unavailable', master: 'todo', targetScopeId: first });
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: first, invalidated: true });
  });

  it('binds nothing when the tenant has no master install, or several to choose between', async () => {
    const { t, headers } = await newTenant();
    const dependent = await notes(t);
    expect((await bind(t, dependent, headers)).body).toEqual({ outcome: 'not-installed', master: 'todo' });

    const a = await todo(t);
    const b = await todo(t);
    const answer = (await bind(t, dependent, headers)).body;
    expect(answer).toMatchObject({ outcome: 'ambiguous', master: 'todo' });
    expect([...(answer.candidates as string[])].sort()).toEqual([a, b].sort());
    expect(await host.admin.peerBindings(staff, t, dependent)).toEqual([]);
  });

  it("binds the master install the tenant chose among several, refuses one that is not a live install of it, and keeps a held binding over a choice", async () => {
    const { t, headers } = await newTenant();
    const dependent = await notes(t);
    const a = await todo(t);
    const b = await todo(t);
    const other = await install(t, 'notes', { calls: ['todo'] });

    // A choice naming no install of the master is refused, writing nothing, and not as 404,
    // which the dashboard reads as a control plane without the route.
    for (const wrong of [other, scopeId.parse(ulid())]) {
      const refused = await bind(t, dependent, headers, wrong);
      expect(refused.status).toBe(409);
      expect(refused.body.detail).toEqual(expect.stringMatching(/not a live install of 'todo'/));
    }
    expect(await host.admin.peerBindings(staff, t, dependent)).toEqual([]);

    expect(await bind(t, dependent, headers, b)).toEqual({
      status: 200,
      body: { outcome: 'bound', master: 'todo', targetScopeId: b, changed: true, operationId: expect.any(String) },
    });
    // The held binding is the tenant's earlier choice: a later one does not replace it.
    expect((await bind(t, dependent, headers, a)).body).toEqual({ outcome: 'kept', master: 'todo', targetScopeId: b });
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: b });
  });

  it("records the master on a person's pick of it on the peers panel, and on no other pick", async () => {
    const { t, headers } = await newTenant();
    const master = await todo(t);
    const dependent = await notes(t);
    const pick = (caller: ScopeId, vertical: string, target: ScopeId) =>
      app.request(`/tenants/${t}/scopes/${caller}/peer-bindings`, { method: 'PUT', headers, body: JSON.stringify({ vertical, targetScopeId: target }) });
    expect((await pick(dependent, 'todo', master)).status).toBe(200);
    expect(await host.admin.peerBinding(staff, t, dependent, 'todo')).toMatchObject({ targetScopeId: master, people: true });
    // Todo calls Notes, and takes its people from nobody.
    expect((await pick(master, 'notes', dependent)).status).toBe(200);
    expect((await host.admin.peerBinding(staff, t, master, 'notes'))?.people).toBeUndefined();
  });

  it('keeps an explicit pick made after the install planned an initial binding', async () => {
    const { t, headers } = await newTenant();
    await todo(t);
    const name = `people-${t.toLowerCase()}/todo`;
    await host.admin.registerVertical(staff, { slug: name, name, source: 'cli' });
    const pinned = await install(t, name, { calls: ['notes'] });
    const dependent = await notes(t);
    const write = host.admin.setPeerBinding.bind(host.admin);
    const race = vi.spyOn(host.admin, 'setPeerBinding').mockImplementationOnce(async (...args) => {
      await write(staff, t, dependent, name, pinned, undefined, { people: true });
      return write(...args);
    });
    try {
      expect((await bind(t, dependent, headers)).status).toBe(409);
      expect(await host.admin.peerBindings(staff, t, dependent)).toMatchObject([{ vertical: name, targetScopeId: pinned, people: true }]);
    } finally {
      race.mockRestore();
    }
  });

  it('keeps the explicit master under either registered name and never falls back from an archived pick', async () => {
    const { t, headers } = await newTenant();
    const exact = await todo(t);
    const name = `people-${t.toLowerCase()}/todo`;
    await host.admin.registerVertical(staff, { slug: name, name, source: 'cli' });
    const pinned = await install(t, name, { calls: ['notes'] });
    const dependent = await notes(t);
    for (const [vertical, targetScopeId] of [['todo', exact], [name, pinned], ['todo', exact], [name, pinned]] as const) {
      const res = await app.request(`/tenants/${t}/scopes/${dependent}/peer-bindings`, {
        method: 'PUT', headers, body: JSON.stringify({ vertical, targetScopeId }),
      });
      expect(res.status).toBe(200);
      const marked = (await host.admin.peerBindings(staff, t, dependent)).filter((row) => row.people);
      expect(marked).toMatchObject([{ vertical, targetScopeId }]);
      expect((await bind(t, dependent, headers)).body).toMatchObject({ outcome: 'kept', targetScopeId });
    }
    await host.admin.archiveScope(staff, t, pinned);
    expect((await bind(t, dependent, headers)).body).toMatchObject({ outcome: 'bound-unavailable', targetScopeId: pinned });
  });

  // K-63: rows written before a binding recorded the master. Jot takes its people from Todo, as Notes does.
  it('backfills the master record on held rows and the one-install binds, dry by default, and writes only where switched on', async () => {
    const jot = (t: TenantId) => install(t, 'jot', { calls: ['todo'], people: { master: 'todo' } });
    const held = await newTenant();
    const heldMaster = await todo(held.t);
    const heldJot = await jot(held.t);
    await host.admin.setPeerBinding(staff, held.t, heldJot, 'todo', heldMaster);
    const single = await newTenant();
    const singleMaster = await todo(single.t);
    const singleJot = await jot(single.t);
    const several = await newTenant();
    await todo(several.t);
    await todo(several.t);
    const severalJot = await jot(several.t);
    // A preview of Jot is no install: it holds no binding, and the backfill leaves it out.
    const preview = scopeId.parse(ulid());
    await host.provisionScope(staff, {
      tenantId: single.t, scopeId: preview, kind: 'preview', slug: `jot--${preview.toLowerCase()}`, vertical: 'jot',
      expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
    });
    await host.admin.activateScope(staff, single.t, preview);
    // It runs the same Jot version as the install beside it, so only its being a preview keeps it out.
    await host.admin.bindScopeVersion(staff, single.t, preview, (await host.admin.getScopeRecord(staff, single.t, singleJot))!.verticalVersionId!);
    const marked = await newTenant();
    const markedMaster = await todo(marked.t);
    const markedJot = await jot(marked.t);
    await host.admin.setPeerBinding(staff, marked.t, markedJot, 'todo', markedMaster, undefined, { people: true });

    const childTenant = await newTenant();
    const parent = await todo(childTenant.t);
    const child = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: childTenant.t, scopeId: child, vertical: 'todo', parentScopeId: parent, scopeType: 'record' });
    await besideParent(host, staff, childTenant.t, child);
    await host.admin.activateScope(staff, childTenant.t, child);
    const childJot = await jot(childTenant.t);
    await host.admin.setPeerBinding(staff, childTenant.t, childJot, 'todo', child, ['@todo/lists@1']);
    const childRows = await host.admin.peerBindings(staff, childTenant.t, childJot);

    const backfill = async (api: typeof app, body: object) => {
      const res = await api.request('/people-bindings/backfill', { method: 'POST', headers: asStaff, body: JSON.stringify({ vertical: 'jot', ...body }) });
      return { status: res.status, body: (await res.json()) as { installs?: { scopeId: string; outcome: string }[] } };
    };
    const outcomes = (b: { installs?: { scopeId: string; outcome: string }[] }) => Object.fromEntries((b.installs ?? []).map((i) => [i.scopeId, i.outcome]));
    const rows = async () => Promise.all([[held.t, heldJot], [single.t, singleJot], [several.t, severalJot]].map(async ([t, s]) =>
      host.admin.peerBindings(staff, t as TenantId, s as ScopeId)));

    const before = await rows();
    const dry = await backfill(app, {});
    expect(dry.status).toBe(200);
    expect(outcomes(dry.body)).toEqual({ [heldJot]: 'would-mark', [singleJot]: 'would-bind', [severalJot]: 'undecided', [markedJot]: 'current', [childJot]: 'undecided' });
    expect(await rows()).toEqual(before);
    // A tenant's token never reaches it, and a real run is refused where it is not switched on.
    expect((await app.request('/people-bindings/backfill', { method: 'POST', headers: held.headers, body: JSON.stringify({ vertical: 'jot' }) })).status).toBe(403);
    expect((await backfill(app, { dryRun: false })).status).toBe(501);
    expect(await rows()).toEqual(before);

    const switched = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, serviceActor),
      tenantTokenSecret: TENANT_SECRET,
      peopleBindingBackfill: 'on',
    });
    // Every page of a real run, two installs at a time.
    const seen: Record<string, string> = {};
    let cursor: string | null = null;
    do {
      const page = await backfill(switched, { dryRun: false, limit: 2, ...(cursor ? { cursor } : {}) });
      Object.assign(seen, outcomes(page.body));
      cursor = (page.body as { nextCursor: string | null }).nextCursor;
    } while (cursor);
    expect(seen).toEqual({ [heldJot]: 'marked', [singleJot]: 'bound', [severalJot]: 'undecided', [markedJot]: 'current', [childJot]: 'undecided' });
    expect(await host.admin.peerBinding(staff, held.t, heldJot, 'todo')).toMatchObject({ targetScopeId: heldMaster, people: true });
    expect(await host.admin.peerBinding(staff, single.t, singleJot, 'todo')).toMatchObject({ targetScopeId: singleMaster, people: true });
    expect(await host.admin.peerBindings(staff, several.t, severalJot)).toEqual([]);
    expect(await host.admin.peerBindings(staff, childTenant.t, childJot)).toEqual(childRows);
    expect(Object.values(outcomes((await backfill(switched, {})).body)).sort()).toEqual(['current', 'current', 'current', 'undecided', 'undecided']);
  });
});
