import { createControlPlaneApi } from './setup/build-fixtures.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type PendingPlatformRequest } from '@substrat-run/kernel';
import { ARCHIVE_SCOPE_KIND, migrationDigestOf, platformActorId, scopeId, substratError, tenantId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { boundUseBreakRefusal, boundUseBreaksOf } from '../src/install-preflight.js';
import { INSTALLS_READ_ATTEMPTS } from '../src/installs-mark.js';
import { liveVersionScripts } from '../src/wire-walk.js';
import {
  archiveScopeHandler,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  stableDeploymentRefFor,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * #3611, the read half: before a tenant installs an app, the apps the version it would bind names in
 * `calls` and `people.master`, and the tenant's live installs of each. It refuses nothing, so what is
 * asserted is the answer, and who may read it.
 */
describe('the install preflight (#3611)', () => {
  const SECRET = 'install-preflight-tenant-secret';
  const staff = platformActorId.parse(ulid());
  const service = platformActorId.parse('01JZ00000000000000000000SV');
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const installer = tenantId.parse(ulid());
  const publisher = tenantId.parse(ulid());

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  let asInstaller: Record<string, string>;
  let asPublisher: Record<string, string>;
  let todo100: string;
  let notes100: string;

  /** Register `slug` as `publisher`'s app and serve one admitted version of it in place, carrying `manifest`. */
  const served = async (slug: string, version: string, manifest: Record<string, unknown>, listed = true): Promise<string> => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: publisher, listed });
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version, manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: `${slug}-${id.toLowerCase()}`, manifestJson: JSON.stringify({ doClasses: ['ScopeDO'], ...manifest }),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined);
    await host.admin.setVerticalServing(staff, slug, { ref: stableDeploymentRefFor(slug), versionId: id, doClasses: ['ScopeDO'], migrationTag: 'v1' });
    return id;
  };
  /** An install of `slug` in `t`, on the script `slug` serves now, bound to `bound`. */
  const install = async (t: TenantId, slug: string, bound: string): Promise<ScopeId> => {
    const id = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: id, vertical: slug });
    await host.admin.activateScope(staff, t, id);
    await host.admin.bindScopeVersion(staff, t, id, bound);
    return id;
  };
  const preflight = (vertical: string, headers: Record<string, string> = asInstaller, t: TenantId = installer) =>
    app.request(`/tenants/${t}/install-preflight?vertical=${encodeURIComponent(vertical)}`, { headers });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-install-preflight-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateTenantService: tenantTokenAuth(SECRET, service),
      tenantTokenSecret: SECRET,
    });
    for (const [id, name] of [[installer, 'installer'], [publisher, 'publisher']] as const) {
      await host.admin.createTenant(staff, { id, slug: name, name });
    }
    const token = async (t: TenantId) => {
      const minted = await app.request('/tenant-tokens', { method: 'POST', headers: { ...asStaff, 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: t }) });
      return { [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token };
    };
    asInstaller = await token(installer);
    asPublisher = await token(publisher);

    todo100 = await served('todo', '1.0.0', { calls: [] });
    // A plugin-shaped app as it is declared today: it calls todo and takes its people from it.
    notes100 = await served('notes', '1.2.0', { calls: ['todo', 'notes'], people: { master: 'todo' } });
    // A version pushed before `calls` existed says nothing of the apps it calls.
    await served('legacy', '0.1.0', {});
    await served('hidden', '1.0.0', { calls: ['todo'] }, false);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names the apps the version calls or takes its people from, and finds only live, primary installs of them', async () => {
    const before = await preflight('notes');
    expect(before.status, await before.clone().text()).toBe(200);
    expect(await before.json()).toEqual({
      vertical: 'notes',
      version: { versionId: notes100, version: '1.2.0', major: 1 },
      declared: true,
      // Its own slug in `calls` is not a dependency.
      named: [{ app: 'todo', via: ['calls', 'people'], installs: [] }],
      missing: ['todo'],
      // It declares no contract, so there is nothing to bind, and offers none, so it binds no other install's use.
      contracts: null,
      hostUses: [],
    });

    // An archived install, and another tenant's live one, are not this tenant's live install.
    await host.admin.archiveScope(staff, installer, await install(installer, 'todo', todo100));
    await install(publisher, 'todo', todo100);
    expect((await (await preflight('notes')).json()).missing).toEqual(['todo']);

    const live = await install(installer, 'todo', todo100);
    expect(await (await preflight('notes')).json()).toMatchObject({
      named: [{ app: 'todo', installs: [{ scopeId: live, status: 'active', major: 1, versionId: todo100 }] }],
      missing: [],
    });
  });

  it("finds the tenant's pinned install of an app it names by the bare slug, as the peer call resolves it", async () => {
    // A push pinned to the tenant registers `<tenantSlug>/<slug>`, and the app naming it says `crm`.
    const crm100 = await served('installer/crm', '1.0.0', { calls: [] });
    await served('installer/board', '1.0.0', { calls: ['crm'], people: { master: 'crm' } });
    const pinned = await install(installer, 'installer/crm', crm100);
    // The major is the one the pinned app serves, read under its registered name.
    expect(await (await preflight('installer/board')).json()).toMatchObject({
      named: [{ app: 'crm', via: ['calls', 'people'], installs: [{ scopeId: pinned, status: 'active', major: 1, versionId: crm100 }] }],
      missing: [],
    });
  });

  it("plans which live install each contract a plugin uses would bind to, from the offers the tenant's installs run", async () => {
    const shape = (fields: string[]) => ({
      type: 'object',
      properties: Object.fromEntries(fields.map((f) => [f, { type: 'string' }])),
      required: fields,
    });
    const resolve = { input: shape(['sub']), output: shape(['id']) };
    const host100 = await served('host', '1.0.0', {
      calls: [],
      model: { entities: {}, offers: { '@substrat/identity.person@1': { operations: { resolve: { operation: 'host/resolve', ...resolve } } } } },
    });
    await served('widget', '1.0.0', {
      calls: [],
      model: { entities: {}, plugin: true, uses: { '@substrat/identity.person@1': { operations: { resolve } } } },
    });
    const refused = (await (await preflight('widget')).json()).contracts;
    expect(refused).toMatchObject({ plugin: true, hosts: [], refusals: [{ code: 'contract_not_offered', contract: '@substrat/identity.person@1' }] });

    const hostInstall = await install(installer, 'host', host100);
    expect((await (await preflight('widget')).json()).contracts).toEqual({
      plugin: true,
      uses: [{ contract: '@substrat/identity.person@1', candidates: [{ scopeId: hostInstall, app: 'host', plugin: false, misfits: [] }] }],
      hosts: [hostInstall],
      refusals: [],
    });
  });

  it('binds a plugin built for one scope to that scope, with another fitting host beside it, and to no other (D-94)', async () => {
    const contract = '@acme/rack.tags@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const resolve = { input: shape, output: shape };
    const v = await served('crate', '1.0.0', { calls: [], model: { entities: {}, offers: { [contract]: { operations: { resolve: { operation: 'crate/resolve', ...resolve } } } } } });
    const [other, own] = [await install(installer, 'crate', v), await install(installer, 'crate', v)];
    await host.admin.registerVertical(staff, { slug: 'sticker', name: 'sticker', source: 'cli', ownerTenant: publisher, builtForScope: own });
    const tag = await install(installer, 'sticker', await served('sticker', '1.0.0', { calls: [], model: { entities: {}, plugin: true, uses: { [contract]: { operations: { resolve } } } } }));
    const bind = (body: Record<string, unknown>) =>
      app.request(`/tenants/${installer}/scopes/${tag}/contract-bindings`, { method: 'POST', headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    expect((await bind({ host: other })).status).toBe(409);
    expect(await host.admin.peerBinding(staff, installer, tag, 'crate')).toBeUndefined();
    // No choice is asked: only the scope it was built for is a candidate.
    expect(await (await bind({})).json()).toMatchObject({ outcome: 'bound', bindings: [{ targetScopeId: own, contracts: [contract] }] });
  });

  it('binds a plugin to its host as its peer binding, keeps it, never replaces it, and guards the host against retire', async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const resolve = { input: shape, output: shape };
    const v = await served('shelf', '1.0.0', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'shelf/resolve', ...resolve } } } } } });
    const pv = await served('label', '1.0.0', { calls: [], model: { entities: {}, plugin: true, uses: { [person]: { operations: { resolve } } } } });
    const shelf = await install(installer, 'shelf', v);
    const label = await install(installer, 'label', pv);
    const bind = (body: Record<string, unknown> = {}, scope: ScopeId = label) =>
      app.request(`/tenants/${installer}/scopes/${scope}/contract-bindings`, {
        method: 'POST',
        headers: { ...asInstaller, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    // An install that uses nothing binds nothing: what the install's step meets for most apps.
    expect(await (await bind({}, shelf)).json()).toEqual({ outcome: 'no-uses', bindings: [] });
    // A people binding to the same host, made first, records no contracts: the contract binding writes them onto it.
    await host.admin.setPeerBinding(staff, installer, label, 'shelf', shelf);
    const bound = await bind();
    expect(bound.status, await bound.clone().text()).toBe(200);
    expect(await bound.json()).toMatchObject({
      outcome: 'bound',
      bindings: [{
        app: 'shelf', targetScopeId: shelf, contracts: [person], written: { app: 'shelf' },
        // Step 5b: no deployment serves this host here, so its markers wait for its next reconcile.
        seated: { scopeId: shelf, outcome: 'pending', reason: 'no-deployment' },
      }],
    });
    expect(await host.admin.peerBinding(staff, installer, label, 'shelf')).toMatchObject({ targetScopeId: shelf, invalidated: false, contracts: [person] });
    expect(await host.admin.contractBindingsTo(staff, installer, shelf)).toEqual([{ callerScopeId: label, vertical: 'label', tenantSlug: 'installer', contracts: [person] }]);
    // Asked again, the row it holds is kept and nothing is written.
    expect(await (await bind()).json()).toMatchObject({ outcome: 'bound', bindings: [{ targetScopeId: shelf, written: null }] });

    // A second host is a choice, and the row already held is never replaced by it.
    const other = await install(installer, 'shelf', v);
    const held = await bind({ host: other });
    expect([held.status, JSON.stringify(await held.json())]).toEqual([409, expect.stringContaining('binding_held')]);
    // Nor when the row was written by another bind after this one read none: the write itself refuses.
    const early = vi.spyOn(host.admin, 'peerBinding').mockResolvedValueOnce(undefined);
    const raced = await bind({ host: other });
    expect([raced.status, JSON.stringify(await raced.json())]).toEqual([409, expect.stringContaining(`binding_held: this app is already bound to ${shelf}`)]);
    early.mockRestore();
    expect(await host.admin.peerBinding(staff, installer, label, 'shelf')).toMatchObject({ targetScopeId: shelf });

    // The bound host is not retired from under the plugin; the unbound one is.
    const archive = (s: ScopeId) => app.request(`/tenants/${installer}/scopes/${s}/archive`, { method: 'POST', headers: asStaff });
    // What the archive would answer, readable before a removal's first write; the tenant's own alone.
    const boundInstalls = async (s: ScopeId, headers = asInstaller) =>
      app.request(`/tenants/${installer}/scopes/${s}/bound-installs`, { headers });
    expect(await (await boundInstalls(shelf)).json()).toEqual({ installs: [label], refusal: expect.stringContaining(`install_bound: ${label} is bound`) });
    expect(await (await boundInstalls(other)).json()).toEqual({ installs: [], refusal: null });
    expect((await boundInstalls(shelf, asPublisher)).status).toBe(403);
    // The same binding from the plugin's side: the dashboard shows it under its host.
    const pluginHosts = (headers: Record<string, string>) => app.request(`/tenants/${installer}/plugin-hosts`, { headers });
    // The tenant is shared with the other cases in this file, so read this plugin's row alone.
    const { plugins } = (await (await pluginHosts(asInstaller)).json()) as { plugins: { scopeId: string }[] };
    expect(plugins.filter((p) => p.scopeId === label)).toEqual([{ scopeId: label, hostScopeId: shelf }]);
    expect((await pluginHosts(asPublisher)).status).toBe(403);
    // `installs` is every plugin short of reaped, bound or not: the export prompt of a delete reads it.
    const installsOf = async () => ((await (await pluginHosts(asInstaller)).json()) as { installs: string[] }).installs;
    expect(await installsOf()).toContain(label);
    expect(await installsOf()).not.toContain(shelf);
    const guarded = await archive(shelf);
    expect([guarded.status, JSON.stringify(await guarded.json())]).toEqual([409, expect.stringContaining(`install_bound: ${label}`)]);
    // Nor by the app's own request to archive an install of itself, nor moved onto another app.
    const asked = { id: ulid(), kind: ARCHIVE_SCOPE_KIND, payload: { scopeId: shelf } } as PendingPlatformRequest;
    expect(await archiveScopeHandler({ host, actor: staff })({ tenantId: installer, scopeId: other, vertical: 'shelf' }, asked)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining(`install_bound: ${label}`),
    });
    // #4401: a bind that lands after the guard has read is refused by the archive's own write, asked by the
    // route or by the app. The drain keeps the thrown request pending, and its next pass gets the guard's sentence.
    const unread = [vi.spyOn(host.admin, 'contractBindingsTo').mockResolvedValue([]), vi.spyOn(host.admin, 'peerBindings').mockResolvedValue([])];
    const late = await archive(shelf);
    expect([late.status, JSON.stringify(await late.json())]).toEqual([409, expect.stringContaining(`install_bound: ${label} was bound`)]);
    await expect(archiveScopeHandler({ host, actor: staff })({ tenantId: installer, scopeId: other, vertical: 'shelf' }, asked))
      .rejects.toMatchObject({ code: 'conflict' });
    for (const spy of unread) spy.mockRestore();
    const moved = await app.request(`/tenants/${installer}/scopes/${shelf}/rebind-vertical`, {
      method: 'POST',
      headers: { ...asStaff, 'content-type': 'application/json' },
      body: JSON.stringify({ vertical: 'todo' }),
    });
    expect([moved.status, JSON.stringify(await moved.json())]).toEqual([409, expect.stringContaining(`install_bound: ${label}`)]);
    expect((await host.admin.getScopeRecord(staff, installer, shelf))!).toMatchObject({ status: 'active', vertical: 'shelf' });
    expect((await archive(other)).status).toBe(200);

    // Nor is the parent of a child scope the plugin is bound to: archiving it archives the child (D-94).
    const home = await install(installer, 'shelf', v);
    const db = new Database(join(dir, '_directory.sqlite'));
    db.prepare('UPDATE scopes SET parent_scope_id = ? WHERE scope_id = ?').run(home, shelf);
    const parent = await archive(home);
    expect([parent.status, JSON.stringify(await parent.json())]).toEqual([409, expect.stringContaining(`install_bound: ${label}`)]);
    db.prepare('UPDATE scopes SET parent_scope_id = NULL WHERE scope_id = ?').run(shelf);
    db.close();
    expect((await archive(home)).status).toBe(200);

    // Only an active install takes a row, so a suspended one is no candidate here or in the preflight,
    // and a suspended caller is refused too. It still holds its row, so it still guards its host.
    const refusal = async (res: Response) => [res.status, ((await res.json()) as { detail: string }).detail];
    await host.admin.suspendScope(staff, installer, shelf);
    expect((await (await preflight('label')).json()).contracts.refusals).toEqual([{ code: 'contract_not_offered', contract: person }]);
    expect(await refusal(await bind())).toEqual([409, expect.stringContaining('contract_not_offered')]);
    await host.admin.unsuspendScope(staff, installer, shelf);
    await host.admin.suspendScope(staff, installer, label);
    expect(await refusal(await bind())).toEqual([409, expect.stringContaining('app_not_active: this app is suspended')]);
    expect((await (await boundInstalls(shelf)).json()).installs).toEqual([label]);

    // An archived plugin holds its host no longer, and holds it again when it comes back.
    await archive(label);
    // Archived, it is still a plugin whose data a delete would wipe.
    expect(await installsOf()).toContain(label);
    expect((await (await boundInstalls(shelf)).json()).installs).toEqual([]);
    await host.admin.unarchiveScope(staff, installer, label);
    expect((await (await boundInstalls(shelf)).json()).installs).toEqual([label]);

    // Archived with its plugin gone first, the host leaves the row naming it but not working. With both
    // back, binding again makes it work: the same install, so no choice is replaced.
    await archive(label);
    expect((await archive(shelf)).status).toBe(200);
    for (const s of [shelf, label]) await host.admin.unarchiveScope(staff, installer, s);
    const row = () => host.admin.peerBinding(staff, installer, label, 'shelf');
    expect(await row()).toMatchObject({ targetScopeId: shelf, invalidated: true });

    // A host that stops being active between the plan and the write: refused, and not as a 404, which
    // an install reads as a control plane without this route.
    const write = vi.spyOn(host.admin, 'setPeerBinding').mockRejectedValueOnce(substratError('not_found', 'target is not live'));
    expect(await refusal(await bind())).toEqual([409, expect.stringContaining(`binding_unavailable: shelf (${shelf})`)]);
    write.mockRestore();

    expect(await (await bind()).json()).toMatchObject({ outcome: 'bound', bindings: [{ targetScopeId: shelf, written: { app: 'shelf' } }] });
    expect(await row()).toMatchObject({ targetScopeId: shelf, invalidated: false });
    expect((await (await boundInstalls(shelf)).json()).installs).toEqual([label]);

    // Step 4: a new version of the host is held to the use bound to it. A narrowed shape or a dropped
    // offer is refused, naming the bound install and the field; one that still fits is published.
    const push = (offers: Record<string, unknown> | undefined) => {
      const id = ulid();
      return app.request('/verticals/shelf/versions', {
        method: 'POST',
        headers: { ...asStaff, 'content-type': 'application/json' },
        body: JSON.stringify({
          id, verticalSlug: 'shelf', version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm-shelf', permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef: `shelf-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({
            version: `1.0.${id.toLowerCase()}`, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [],
            digests: { manifest: 'm-shelf', permission: 'p', migration: 'g' }, calls: [],
            model: { entities: {}, ...(offers ? { offers } : {}) },
          }),
        }),
      });
    };
    const loose = { type: 'object', properties: { sub: { type: 'string' } } };
    const narrowed = await push({ [person]: { operations: { resolve: { operation: 'shelf/resolve', input: shape, output: loose } } } });
    expect([narrowed.status, await narrowed.json()]).toEqual([409, expect.objectContaining({
      detail: expect.stringContaining(`${label} uses ${person}, bound to ${shelf} (resolve.`),
      contractBreaks: { affected: [expect.objectContaining({ tenantId: installer, scopeId: label, targetScopeId: shelf, contract: person })] },
    })]);
    const dropped = await push(undefined);
    expect([dropped.status, JSON.stringify(await dropped.json())]).toEqual([409, expect.stringContaining('the new version no longer offers it')]);
    // The studio's release and an accepted build's are staff calls for a workspace, which reads the
    // refusal: another workspace's install is a count there, never named.
    const deployVertical = vi.fn(async () => {});
    const digests = { manifest: 'm', permission: 'p', migration: await migrationDigestOf({ doClasses: [], migrations: [] }) };
    const result = { projectId: 'p1', revision: 'a'.repeat(40), dataLoss: { status: 'passed', authored: 0 } } as const;
    const release = () => {
      const form = new FormData();
      form.set('manifest', JSON.stringify({
        version: '9.0.0', entry: 'worker.js', compatibilityDate: '2026-06-01', doClasses: [], bindings: [], migrations: [],
        registry: { permissions: [], roles: [], entityGrants: [] }, digests,
        build: { id: 'b1', projectId: 'p1', revision: result.revision, toolchain: 't' },
      }));
      return form;
    };
    const accepted = release();
    accepted.set('tenant', publisher);
    accepted.set('buildResult', JSON.stringify(result));
    const platform = createControlPlaneApi({
      host, authenticate: UNSAFE_devPlatformActorAuth(), deployVertical,
      sourceBuilds: { build: async () => ({ form: release(), ...result }), projects: vi.fn(), record: vi.fn(), changes: vi.fn() },
    });
    const json = { ...asStaff, 'content-type': 'application/json' };
    for (const [path, init] of [
      ['deploy', { headers: json, body: JSON.stringify({ version: '9.0.0', revision: result.revision, tenant: publisher }) }],
      ['builds/b1/release', { headers: asStaff, body: accepted }],
    ] as const) {
      const refused = await platform.request(`/verticals/shelf/${path}`, { method: 'POST', ...init });
      const told = await refused.json();
      expect([path, refused.status, told]).toEqual([path, 409, expect.objectContaining({
        detail: expect.stringContaining('bound uses in 1 other workspace'), contractBreaks: { affected: [], otherTenants: 1 },
      })]);
      expect(JSON.stringify(told)).not.toContain(label);
    }
    expect(deployVertical).not.toHaveBeenCalled();

    const unchanged = { [person]: { operations: { resolve: { operation: 'shelf/resolve', ...resolve } } } };
    expect((await push(unchanged)).status).toBe(201);

    // The plugin moves to a version whose use needs what the host never offered. That is not the
    // host's doing, so the host's next push goes through, and no plugin can hold up another's pushes.
    const wants = { ...shape, properties: { sub: { type: 'string' }, email: { type: 'string' } }, required: ['sub', 'email'] };
    const misfit = await served('label', '1.1.0', { calls: [], model: { entities: {}, plugin: true, uses: { [person]: { operations: { resolve: { input: shape, output: wants } } } } } });
    await host.admin.bindScopeVersion(staff, installer, label, misfit);
    expect((await push(unchanged)).status).toBe(201);
  });

  it("moves a plugin to another app's install as its one host, and binds it to no second one", async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const resolve = { input: shape, output: shape };
    const offering = async (slug: string) =>
      install(installer, slug, await served(slug, '1.0.0', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: `${slug}/resolve`, ...resolve } } } } } }));
    const [cabinet, bookcase] = [await offering('cabinet'), await offering('bookcase')];
    const tag = await install(installer, 'tag', await served('tag', '1.0.0', { calls: ['cabinet', 'bookcase'], model: { entities: {}, plugin: true, uses: { [person]: { operations: { resolve } } } } }));
    const send = (path: string, method: string, body: unknown) =>
      app.request(`/tenants/${installer}/scopes/${path}`, { method, headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const hosts = async () => {
      const bound = [];
      for (const s of [cabinet, bookcase]) if ((await host.admin.contractBindingsTo(staff, installer, s)).length > 0) bound.push(s);
      return bound;
    };

    expect((await send(`${tag}/contract-bindings`, 'POST', { host: cabinet })).status).toBe(200);
    // The install's binding never replaces a host, another app's install included.
    const second = await send(`${tag}/contract-bindings`, 'POST', { host: bookcase });
    expect([second.status, JSON.stringify(await second.json())]).toEqual([409, expect.stringContaining(`binding_held: this app is already bound to ${cabinet}`)]);
    expect(await hosts()).toEqual([cabinet]);

    // The panel does: the old host admits it no longer and is free to go, with the pick for calls kept.
    expect((await send(`${tag}/peer-bindings`, 'PUT', { vertical: 'bookcase', targetScopeId: bookcase })).status).toBe(200);
    expect(await hosts()).toEqual([bookcase]);
    expect(await host.admin.peerBinding(staff, installer, tag, 'cabinet')).toMatchObject({ targetScopeId: cabinet, invalidated: false });
    // A suspended host takes no write, so its row is cleared and it is the host no longer.
    await host.admin.suspendScope(staff, installer, bookcase);
    expect((await send(`${tag}/peer-bindings`, 'PUT', { vertical: 'cabinet', targetScopeId: cabinet })).status).toBe(200);
    expect(await hosts()).toEqual([cabinet]);
    const archive = (s: ScopeId) => app.request(`/tenants/${installer}/scopes/${s}/archive`, { method: 'POST', headers: asStaff });
    expect([(await archive(cabinet)).status, (await archive(bookcase)).status]).toEqual([409, 200]);
  });

  it('binds a use its dependency names to that app alone, and refuses a push that names it under another (D-89 Q2)', async () => {
    const lists = '@acme/lists@1';
    const shape = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
    const read = { input: shape, output: shape };
    const offering = async (slug: string) =>
      install(installer, slug, await served(slug, '1.0.0', { calls: [], model: { entities: {}, offers: { [lists]: { operations: { read: { operation: `${slug}/read`, ...read } } } } } }));
    const [drawer, chest] = [await offering('drawer'), await offering('chest')];
    const model = { entities: {}, uses: { [lists]: { operations: { read } } } };
    const desk = await install(installer, 'desk', await served('desk', '1.0.0', {
      calls: ['chest', 'drawer'], dependencies: [{ app: 'drawer', uses: [lists] }, { app: 'chest' }], model,
    }));

    // Both installs offer the contract with a fitting shape, but the entry names drawer: chest does not fit.
    const { contracts } = (await (await preflight('desk')).json()) as { contracts: { uses: { candidates: { scopeId: string; misfits: { path: string }[] }[] }[] } };
    expect(contracts.uses[0]!.candidates.map((c) => [c.scopeId, c.misfits.map((m) => m.path)]).sort()).toEqual(
      [[chest, ['dependencies']], [drawer, []]].sort(),
    );
    const bind = (body: Record<string, unknown>) =>
      app.request(`/tenants/${installer}/scopes/${desk}/contract-bindings`, { method: 'POST', headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const chosen = await bind({ uses: { [lists]: chest } });
    expect([chosen.status, JSON.stringify(await chosen.json())]).toEqual([409, expect.stringContaining('choice_invalid')]);
    expect(await (await bind({})).json()).toMatchObject({ outcome: 'bound', bindings: [{ app: 'drawer', targetScopeId: drawer, contracts: [lists] }] });

    // A version that names the bound use under chest takes it off the install it is bound to: refused before upload.
    const push = (dependencies: unknown[], slug = 'desk') => {
      const id = ulid();
      const version = `1.0.${id.toLowerCase()}`;
      return app.request(`/verticals/${slug}/versions`, {
        method: 'POST',
        headers: { ...asStaff, 'content-type': 'application/json' },
        body: JSON.stringify({
          id, verticalSlug: slug, version, manifestDigest: `m-${slug}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-${id.toLowerCase()}`,
          manifestJson: JSON.stringify({
            version, entry: 'worker.js', compatibilityDate: '2025-01-01', doClasses: ['ScopeDO'], bindings: [],
            digests: { manifest: `m-${slug}`, permission: 'p', migration: 'g' }, calls: ['chest', 'drawer'], dependencies, model,
          }),
        }),
      });
    };
    const moved = await push([{ app: 'drawer' }, { app: 'chest', uses: [lists] }]);
    expect([moved.status, await moved.json()]).toEqual([409, expect.objectContaining({
      detail: expect.stringContaining(`${desk} uses ${lists}, bound to ${drawer} (the new version names it under 'chest', and it is bound to an install of 'drawer')`),
      contractBreaks: { affected: [expect.objectContaining({ tenantId: installer, scopeId: desk, targetScopeId: drawer, contract: lists })] },
    })]);
    // Named under the app it is bound to, or not named at all, the version is published.
    expect((await push([{ app: 'drawer', uses: [lists] }, { app: 'chest' }])).status).toBe(201);
    expect((await push([{ app: 'drawer' }, { app: 'chest' }])).status).toBe(201);

    // A mismatch the push did not cause holds up no push. An install bound to chest under a version that
    // named nothing, then updated to one naming the use under drawer (published while nothing was bound),
    // runs that naming already; a push that keeps it is not this push's doing, and one that changes it is.
    const named = (app: string) => [{ app: 'drawer', ...(app === 'drawer' ? { uses: [lists] } : {}) }, { app: 'chest', ...(app === 'chest' ? { uses: [lists] } : {}) }];
    const stool = await install(installer, 'stool', await served('stool', '1.0.0', { calls: ['chest', 'drawer'], dependencies: named('none'), model }));
    expect((await app.request(`/tenants/${installer}/scopes/${stool}/contract-bindings`, {
      method: 'POST', headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify({ uses: { [lists]: chest } }),
    })).status).toBe(200);
    await host.admin.bindScopeVersion(staff, installer, stool, await served('stool', '1.1.0', { calls: ['chest', 'drawer'], dependencies: named('drawer'), model }));
    expect((await push(named('drawer'), 'stool')).status).toBe(201);
    expect((await push(named('chest'), 'stool')).status).toBe(201);
    await host.admin.bindScopeVersion(staff, installer, stool, await served('stool', '1.2.0', { calls: ['chest', 'drawer'], dependencies: named('none'), model }));
    expect((await push(named('drawer'), 'stool')).status).toBe(409);
  });

  it("names another workspace's bound uses to a confined pusher only as a count", () => {
    const own = { tenantId: publisher, scopeId: 'S1', targetScopeId: 'T1', contract: '@x/c@1', misfits: ['op.out: gone'] };
    expect(boundUseBreakRefusal('shelf', [own], 2)).toBe(
      "this version of 'shelf' breaks contract uses bound to its installs: S1 uses @x/c@1, bound to T1 (op.out: gone); " +
        'bound uses in 2 other workspaces. Offer each contract with a shape every bound use fits, or offer the change under the next major of the contract',
    );
  });

  it('binds the second of two installs of an offering app under the name the calling app declares, and calls reach it', async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const resolve = { input: shape, output: shape };
    // The workspace's own app is registered `<tenantSlug>/<slug>`; the app using it calls and is peopled by the bare name.
    const v = await served('installer/rack', '1.0.0', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'rack/resolve', ...resolve } } } } } });
    const cv = await served('reader', '1.0.0', { calls: ['rack'], people: { master: 'rack' }, model: { entities: {}, uses: { [person]: { operations: { resolve } } } } });
    const [first, second] = [await install(installer, 'installer/rack', v), await install(installer, 'installer/rack', v)];
    const reader = await install(installer, 'reader', cv);
    const send = (path: string, method: string, body: unknown) =>
      app.request(`/tenants/${installer}/scopes/${reader}/${path}`, { method, headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const bind = (to: ScopeId) => send('contract-bindings', 'POST', { uses: { [person]: to } });
    const rows = async () => (await host.admin.peerBindings(staff, installer, reader)).map((b) => [b.vertical, b.targetScopeId]);
    const called = async () => {
      const r = await host.admin.resolvePeerInstance(installer, reader, 'rack');
      return r.outcome === 'resolved' ? r.instance.scopeId : r.outcome;
    };

    // Step 5b: the contract is admitted at the install the row names, and nowhere else.
    const admitted = async () => {
      const at = [];
      for (const s of [first, second]) if ((await host.admin.contractBindingsTo(staff, installer, s)).some((b) => b.contracts.includes(person))) at.push(s);
      return at;
    };

    expect((await bind(second)).status).toBe(200);
    expect([await rows(), await called(), await admitted()]).toEqual([[['rack', second]], second, [second]]);
    expect(await boundUseBreaksOf({ admin: host.admin, actor: staff }, 'installer/rack', undefined)).toMatchObject([{ scopeId: reader, targetScopeId: second }]);

    // Every other reader finds that row by the registered name: the held check, the people step and the retire guard.
    expect((await bind(first)).status).toBe(409);
    expect(await (await send('people-master', 'POST', {})).json()).toMatchObject({ outcome: 'kept', targetScopeId: second });
    const archive = (s: ScopeId) => app.request(`/tenants/${installer}/scopes/${s}/archive`, { method: 'POST', headers: asStaff });
    expect([(await archive(second)).status, (await archive(first)).status]).toEqual([409, 200]);

    // A row already held under the registered name is renamed, not kept beside a second one.
    await host.admin.setPeerBinding(staff, installer, reader, 'installer/rack', second);
    expect((await bind(second)).status).toBe(200);
    expect([await rows(), await called(), await admitted()]).toEqual([[['rack', second]], second, [second]]);

    // The panel writes by the same rule, and clears the one row under either name, as a removal of the host does.
    await host.admin.unarchiveScope(staff, installer, first);
    expect(await (await send('peer-bindings', 'PUT', { vertical: 'installer/rack', targetScopeId: first })).json()).toMatchObject({ changed: true, previous: second });
    expect([await rows(), await called(), await admitted()]).toEqual([[['rack', first]], first, [first]]);
    const uses = (await host.admin.peerBindings(staff, installer, reader))[0]!.contracts!;
    expect((await send('peer-bindings', 'PUT', { vertical: 'installer/rack', targetScopeId: null })).status).toBe(200);
    expect([await rows(), await admitted()]).toEqual([[], []]);

    // D-84: a contract a plugin inside the app answers is bound to no install until the plugin is taken out.
    const inside = { plugin: 'rack@1', scopeId: scopeId.parse(ulid()), app: 'installer/rack', contracts: uses, resolve: 'reader/who', state: 'installed' as const };
    await host.admin.recordScopePlugin(staff, installer, reader, 'rack@1', null, inside);
    const taken = await send('peer-bindings', 'PUT', { vertical: 'installer/rack', targetScopeId: first });
    expect([taken.status, await taken.text(), await rows()]).toEqual([409, expect.stringContaining("the plugin 'rack@1' inside this app"), []]);
    await host.admin.recordScopePlugin(staff, installer, reader, 'rack@1', inside, { ...inside, state: 'removed' });
    expect((await send('peer-bindings', 'PUT', { vertical: 'installer/rack', targetScopeId: first })).status).toBe(200);
    expect((await send('peer-bindings', 'PUT', { vertical: 'installer/rack', targetScopeId: null })).status).toBe(200);

    // The people step writes by it too.
    expect(await (await send('people-master', 'POST', { targetScopeId: second })).json()).toMatchObject({ outcome: 'bound', master: 'rack' });
    expect([await rows(), await called()]).toEqual([[['rack', second]], second]);
  });

  it('binding again without a choice keeps the install already held, of two that fit (#4401)', async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const resolve = { input: shape, output: shape };
    const v = await served('installer/stand', '1.0.0', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'stand/resolve', ...resolve } } } } } });
    const cv = await served('viewer', '1.0.0', { calls: ['stand'], model: { entities: {}, uses: { [person]: { operations: { resolve } } } } });
    const [first, second] = [await install(installer, 'installer/stand', v), await install(installer, 'installer/stand', v)];
    const viewer = await install(installer, 'viewer', cv);
    const bind = (body: unknown) =>
      app.request(`/tenants/${installer}/scopes/${viewer}/contract-bindings`, { method: 'POST', headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const rows = async () => (await host.admin.peerBindings(staff, installer, viewer)).map((b) => [b.targetScopeId, b.contracts]);

    // A plain pick for calls carries no contract, so it chooses none: the use is still the tenant's to choose.
    await host.admin.setPeerBinding(staff, installer, viewer, 'installer/stand', second);
    expect(await (await bind({})).json()).toMatchObject({ detail: expect.stringContaining('choice_required') });
    expect((await bind({ uses: { [person]: second } })).status).toBe(200);
    const again = await bind({});
    expect([again.status, await rows()]).toEqual([200, [[second, [person]]]]);
    // A choice in the body still wins over the held one, and is refused as a move.
    expect((await bind({ uses: { [person]: first } })).status).toBe(409);
  });

  it("a pick under one app's name leaves the row of another app with the same bare name alone", async () => {
    const [listed, own] = [await served('tray', '1.0.0', { calls: [] }), await served('installer/tray', '1.0.0', { calls: [] })];
    const x = await install(installer, 'tray', listed);
    const [y, y2] = [await install(installer, 'installer/tray', own), await install(installer, 'installer/tray', own)];
    const caller = async (slug: string, calls: string[]) => {
      const id = await install(installer, slug, await served(slug, '1.0.0', { calls }));
      await host.admin.setPeerBinding(staff, installer, id, 'tray', x);
      await host.admin.setPeerBinding(staff, installer, id, 'installer/tray', y);
      return id;
    };
    const pick = async (from: ScopeId, vertical: string, targetScopeId: ScopeId) => {
      const res = await app.request(`/tenants/${installer}/scopes/${from}/peer-bindings`, {
        method: 'PUT', headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify({ vertical, targetScopeId }),
      });
      expect(res.status).toBe(200);
      return Object.fromEntries((await host.admin.peerBindings(staff, installer, from)).map((b) => [b.vertical, b.targetScopeId]));
    };

    expect(await pick(await caller('picker', ['tray']), 'installer/tray', y2)).toEqual({ tray: x, 'installer/tray': y2 });
    // Picked under the bare name itself, that name is what the person decides, also where the caller calls both.
    expect(await pick(await caller('picker-of-both', ['tray', 'installer/tray']), 'tray', y2)).toEqual({ tray: y2 });
  });

  it('a name another live app is registered as stays that app, bound or not, unless a person picks by it', async () => {
    const person = '@substrat/identity.person@1';
    const shape = { type: 'object', properties: { sub: { type: 'string' } }, required: ['sub'] };
    const resolve = { input: shape, output: shape };
    const x = await install(installer, 'shed', await served('shed', '1.0.0', { calls: [] }));
    const y = await install(installer, 'installer/shed', await served('installer/shed', '1.0.0', { calls: [], model: { entities: {}, offers: { [person]: { operations: { resolve: { operation: 'shed/resolve', ...resolve } } } } } }));
    const cv = await served('shed-user', '1.0.0', { calls: ['shed'], model: { entities: {}, uses: { [person]: { operations: { resolve } } } } });
    const ask = async (from: ScopeId, path: string, method: string, body: unknown) => {
      const res = await app.request(`/tenants/${installer}/scopes/${from}/${path}`, { method, headers: { ...asInstaller, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      expect(res.status).toBe(200);
      const called = await host.admin.resolvePeerInstance(installer, from, 'shed');
      return [(await host.admin.peerBindings(staff, installer, from)).map((b) => [b.vertical, b.targetScopeId]), called.outcome === 'resolved' ? called.instance.scopeId : called.outcome];
    };
    const [picked, bound] = [await install(installer, 'shed-user', cv), await install(installer, 'shed-user', cv)];
    const own = [[['installer/shed', y]], x];
    expect(await ask(picked, 'peer-bindings', 'PUT', { vertical: 'installer/shed', targetScopeId: y })).toEqual(own);
    expect(await ask(bound, 'contract-bindings', 'POST', { uses: { [person]: y } })).toEqual(own);
    // Picked by the bare name, that name is the person's, and the contract binding after it leaves it so.
    expect(await ask(picked, 'peer-bindings', 'PUT', { vertical: 'shed', targetScopeId: y })).toEqual([[['shed', y]], y]);
    expect(await ask(picked, 'contract-bindings', 'POST', { uses: { [person]: y } })).toEqual([[['shed', y]], y]);
  });

  it('says a version pushed before `calls` declared nothing, and names nothing for an app that names none', async () => {
    expect(await (await preflight('legacy')).json()).toMatchObject({ version: { version: '0.1.0', major: 0 }, declared: false, named: [], missing: [] });
    expect(await (await preflight('todo')).json()).toMatchObject({ declared: true, named: [], missing: [] });
  });

  it("answers another tenant's private app as it answers an unknown one, and refuses another tenant's path", async () => {
    const hidden = await preflight('hidden');
    const unknown = await preflight('nope');
    expect([hidden.status, unknown.status]).toEqual([404, 404]);
    expect(await hidden.text()).toBe(await unknown.text());
    // Its owner and staff read it.
    expect((await preflight('hidden', asPublisher, publisher)).status).toBe(200);
    expect((await preflight('hidden', asStaff)).status).toBe(200);
    expect((await preflight('notes', asPublisher)).status).toBe(403);
  });
});

describe('a walk over one app\'s installs in pages (K-68 step 3f)', () => {
  const walker = (marks: (string | null)[]) => {
    const reads: string[] = [];
    const admin = {
      listScopes: async (_actor: unknown, filter: { unsettled?: string }) => {
        reads.push(filter.unsettled === undefined ? 'settled' : 'unsettled');
        return [];
      },
      getVersion: async () => null,
      appInstallsMark: async () => marks.shift() ?? null,
    };
    return { admin, reads };
  };

  it('reads the pages again while the mark moves, and refuses after the last attempt in words that say it is no fault', async () => {
    const settles = walker(['3:0', '4:0', '4:0', '4:0']);
    const deps = { admin: settles.admin, actor: 'staff' } as unknown as Parameters<typeof boundUseBreaksOf>[0];
    expect(await boundUseBreaksOf(deps, 'rack', undefined)).toEqual([]);
    expect(settles.reads).toEqual(['settled', 'settled']);

    const busy = walker(['1:0', '2:0', '3:0', '4:0', '5:0', '6:0']);
    const error = await boundUseBreaksOf({ ...deps, admin: busy.admin } as never, 'rack', undefined).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unavailable', message: expect.stringContaining(`${INSTALLS_READ_ATTEMPTS} times in a row; try again. This is not a fault`) });
    expect(busy.reads).toHaveLength(INSTALLS_READ_ATTEMPTS);

    const unmarked = walker([]);
    expect(await boundUseBreaksOf({ ...deps, admin: { ...unmarked.admin, appInstallsMark: undefined } } as never, 'rack', undefined)).toEqual([]);
    expect(unmarked.reads).toEqual(['settled']);
  });

  it('gives the fleet walk\'s inventory, which the readiness report judges by, the same settled, bracketed read', async () => {
    const busy = walker(['1:0', '2:0', '3:0', '4:0', '5:0', '6:0']);
    await expect(liveVersionScripts(busy.admin as never, 'staff' as never, 'rack', null)).rejects.toMatchObject({ code: 'unavailable' });
    expect(busy.reads).toEqual(Array(INSTALLS_READ_ATTEMPTS).fill('settled'));
  });
});
