import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, tenantId, type ScopeId, type SubjectShredReceipt, type SubjectShredStatus } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { holdsNoPeopleWarning, unaskedStorageOf } from '../src/unasked-storage.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';

/**
 * An app may keep storage of its own beside its scopes': classes, and stores its config binds. An erasure asks none of
 * it, so it names each, and is done only where the app says that one holds no people.
 */
describe("an erasure names the app's own storage it does not ask", () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const cls = (name: string, class_name: string, script_name?: string) => ({ type: 'durable_object_namespace', name, class_name, ...(script_name ? { script_name } : {}) });
  const classLine = (vertical: string, className: string) => ({ vertical, kind: 'class', className, reason: expect.stringContaining('does not ask') });

  const publish = async (slug: string, storage: Record<string, unknown> | null, ref?: string): Promise<string> => {
    const id = ulid();
    await host.admin.publishVersion(staff, {
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
      deploymentRef: ref ?? `${slug}-${id.toLowerCase()}`,
      ...(storage ? { manifestJson: JSON.stringify({ version: '1.0.0', entry: 'worker.js', digests: { manifest: 'm', permission: 'p', migration: 'g' }, bindings: [SCOPE_STORE_BINDING], ...storage }) } : {}),
    });
    await host.admin.admitVersion(staff, id);
    return id;
  };
  const serve = async (slug: string, versionId: string, doClasses: string[]) =>
    host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId, doClasses, migrationTag: 'v1' }, await host.admin.verticalServing(staff, slug));
  /** An app of its own, served in place by a version declaring `storage`, and an install of it. */
  const install = async (slug: string, storage: Record<string, unknown> | null, recorded: string[] = ['ScopeDO']): Promise<ScopeId> => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const version = await publish(slug, storage);
    await serve(slug, version, recorded);
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.bindScopeVersion(staff, t, s, version);
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const unasked = async (s: ScopeId, gone?: string[]) => unaskedStorageOf(host.admin, staff, (await host.admin.getScopeRecord(staff, t, s))!, gone);
  const left = async (s: ScopeId, ref: string) => {
    const move = ulid();
    await host.admin.recordScopeScriptCopy(staff, t, s, ref, move, { role: 'source' });
    await host.admin.settleScopeScriptCopy(staff, t, s, ref, move, 'done');
  };

  let app: ReturnType<typeof createControlPlaneApi>;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-unasked-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
    const deployment = {
      signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
      redactSubject: async () => ({ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }),
    } as unknown as VerticalClient;
    app = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVerticalRef: async () => deployment });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is done-here with each named, until the app says they hold no people, and then done for the same erasure', async () => {
    const storage = { bindings: [SCOPE_STORE_BINDING, cls('CONFIG', 'ConfigDO'), { type: 'kv_namespace', name: 'cache', id: 'secret-id' }, { type: 'plain_text', name: 'MODE', text: 'x' }] };
    const s = await install('todo', storage);
    const path = `/tenants/${t}/scopes/${s}/subjects/${dataSubjectId.parse(ulid())}/shred`;
    const status = async () => (await (await app.request(path, { headers: auth })).json()) as SubjectShredStatus;
    const named = [classLine('todo', 'ConfigDO'), { vertical: 'todo', kind: 'kv_namespace', binding: 'cache', reason: expect.stringContaining('every team of the app shares') }];

    const res = await app.request(path, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(((await res.json()) as SubjectShredReceipt).unreachedStores).toEqual(named);
    expect(await status()).toMatchObject({ state: 'done-here', stillOwed: { unreachedStores: named }, note: expect.stringContaining('ConfigDO of todo, cache of todo') });

    const holdsNoPeople = { classes: { ConfigDO: 'settings of the install' }, bindings: { cache: 'rendered pages' } };
    const next = await publish('todo', { ...storage, holdsNoPeople });
    await serve('todo', next, ['ScopeDO', 'ConfigDO']);
    await host.admin.bindScopeVersion(staff, t, s, next);
    const done = await status();
    expect(done).toMatchObject({ state: 'done', receipt: { saidToHoldNoPeople: [
      { vertical: 'todo', name: 'ConfigDO', reason: 'settings of the install' }, { vertical: 'todo', name: 'cache', reason: 'rendered pages' },
    ] } });
    expect(JSON.stringify(done)).not.toContain('unreachedStores');
  });

  it("leaves out what is asked or is the platform's: the scopes' own store, the sign-in store, the app's sweeper, another script's class", async () => {
    const s = await install('ticket0', {
      bindings: [SCOPE_STORE_BINDING, cls('AUTH', 'IdentityDO'), cls('TIMER', 'TimerDO'), cls('PEER', 'PeerDO', 'another-script')], sweeperClasses: ['TimerDO'],
    }, ['ScopeDO', 'IdentityDO', 'TimerDO']);
    expect(await unasked(s)).toEqual({ stores: [], said: [], unread: [] });
    // Bound twice, the sign-in store may hold objects under names nothing asks for; so may the scopes' own class.
    const twice = await install('manyfold', { bindings: [SCOPE_STORE_BINDING, cls('MORE', 'ScopeDO'), cls('AUTH', 'IdentityDO'), cls('AUTH2', 'IdentityDO')] });
    expect((await unasked(twice)).stores).toEqual([classLine('manyfold', 'IdentityDO'), classLine('manyfold', 'ScopeDO')]);
  });

  it('names a class only an earlier version gave the script, which the running one can answer for', async () => {
    const s = await install('notes', {}, ['ScopeDO', 'PeopleDO']);
    expect((await unasked(s)).stores).toEqual([classLine('notes', 'PeopleDO')]);
    const said = await publish('notes', { holdsNoPeople: { classes: { PeopleDO: 'never written to' } } });
    await serve('notes', said, ['ScopeDO', 'PeopleDO']);
    await host.admin.bindScopeVersion(staff, t, s, said);
    expect(await unasked(s)).toMatchObject({ stores: [], said: [{ name: 'PeopleDO' }] });
  });

  it('counts a script the scope left, wiped or not, under the app that owned it, and not one that was deleted', async () => {
    const s = await install('tock', {});
    await host.admin.registerVertical(staff, { slug: 'start', name: 'start', source: 'cli' });
    const before = await publish('start', { bindings: [SCOPE_STORE_BINDING, cls('VISITORS', 'VisitorsDO')] });
    await left(s, `start-${before.toLowerCase()}`);
    expect((await unasked(s)).stores).toEqual([classLine('start', 'VisitorsDO')]);
    expect((await unasked(s, [`start-${before.toLowerCase()}`])).stores).toEqual([]);
    // That version can say nothing more: the one its app serves now speaks for it.
    const now = await publish('start', { holdsNoPeople: { classes: { VisitorsDO: 'counts alone' } } });
    await serve('start', now, ['ScopeDO']);
    expect(await unasked(s)).toMatchObject({ stores: [], said: [{ vertical: 'start', name: 'VisitorsDO' }], unread: [] });
    await host.admin.markVersionBundlePruned(staff, 'start', before);
    expect(await unasked(s)).toEqual({ stores: [], said: [], unread: [] });
  });

  it("is not done for a class only a fork's own version has, at the scope the fork was made from", async () => {
    const s = await install('acme-a', {});
    const drafts = await publish('acme-a', { bindings: [SCOPE_STORE_BINDING, cls('DRAFTS', 'DraftsDO'), { type: 'queue', name: 'JOBS' }] });
    const fork = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: fork, vertical: 'acme-a', forkedFrom: s, forkedAt: new Date().toISOString() });
    await host.admin.bindScopeVersion(staff, t, fork, drafts);
    await host.admin.activateScope(staff, t, fork);
    await host.admin.setScopeServingRef(staff, t, fork, `acme-a-${drafts.toLowerCase()}`);
    const path = `/tenants/${t}/scopes/${s}/subjects/${dataSubjectId.parse(ulid())}/shred`;
    const named = [classLine('acme-a', 'DraftsDO'), { vertical: 'acme-a', kind: 'queue', binding: 'JOBS', reason: expect.any(String) }];
    const receipt = (await (await app.request(path, { method: 'POST', headers: auth })).json()) as SubjectShredReceipt;
    expect(receipt.unreachedStores).toEqual(named);
    expect(await (await app.request(path, { headers: auth })).json()).toMatchObject({ state: 'done-here', stillOwed: { unreachedStores: named } });
  });

  it('says so where a script has run versions no record of its classes is kept for, as an earlier major of an environment', async () => {
    const s = await install('acme-b', {});
    const version = await publish('acme-b', {});
    await host.admin.setScopeServingRef(staff, t, s, 'acme-b-old-major');
    const environments = vi.spyOn(host.admin, 'listEnvironments').mockResolvedValue([{ earlierMajors: [{ major: 1, ref: 'acme-b-old-major', versionId: version }] }] as never);
    try {
      expect(await unasked(s)).toEqual({ stores: [], said: [], unread: ["the storage 'acme-b' declares could not be read"] });
    } finally {
      environments.mockRestore();
    }
  });

  it('warns a push of a name neither the version nor its script has', () => {
    const manifest = { doClasses: ['ScopeDO'], bindings: [cls('CONFIG', 'ConfigDO')], holdsNoPeople: { classes: { ConfigDO: 'a', OldDO: 'b', Typo: 'c' }, bindings: { CONFIG: 'd', ConfigDO: 'e' } } };
    expect(holdsNoPeopleWarning(manifest, ['OldDO'])).toContain('names Typo, ConfigDO, which neither');
    expect(holdsNoPeopleWarning({ ...manifest, holdsNoPeople: { classes: { OldDO: 'b' } } }, ['OldDO'])).toBeNull();
  });

  it('says so, and never nothing, where a manifest is missing or a script belongs to no app on record', async () => {
    const s = await install('bare', null);
    expect(await unasked(s)).toEqual({ stores: [], said: [], unread: ["the storage 'bare' declares could not be read"] });
    await left(s, 'a-script-nobody-owns');
    expect((await unasked(s)).unread).toContain('which app a script the scope has run on belongs to could not be read');
  });
});
