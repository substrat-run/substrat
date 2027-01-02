import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, webCryptoSecretBox, type HostAdmin } from '@substrat-run/kernel';
import { dataSubjectId, EARLIER_STORAGE_NOT_RECORDED_NOTE, platformActorId, scopeId, tenantId, type ScopeId, type SubjectShredReceipt, type SubjectShredStatus } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';
import { earlierStorageOf } from '../src/earlier-storage.js';
import { heldVersion, SCOPE_STORE_BINDING } from './held-manifest.js';

/** A store an app's earlier version shared between its teams stays when a later version drops it, so the receipt names it. */
describe('the shared stores of the versions a scope has run', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const d1 = (name: string) => ({ type: 'd1', name, id: 'x' });
  const line = (vertical: string, binding: string) => ({ vertical, kind: 'd1', binding });

  const publish = async (slug: string, bindings: unknown[] | null, more: Record<string, unknown> = {}): Promise<string> => {
    const id = ulid();
    await host.admin.publishVersion(staff, await heldVersion({
      id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: `${slug}-${id.toLowerCase()}`,
      // One whose bindings cannot be read stands for a version from before they were kept.
      manifestJson: JSON.stringify({ bindings: bindings ? [SCOPE_STORE_BINDING, ...bindings] : [{ type: 'd1' }], ...more }),
    }));
    await host.admin.admitVersion(staff, id);
    return id;
  };
  /** Released, and served in place, as a promote of an app that is served so does. */
  const release = async (slug: string, versionId: string) => {
    await host.admin.promoteVersion(staff, slug, 'prod', versionId);
    await host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' }, await host.admin.verticalServing(staff, slug));
  };
  const install = async (slug: string): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const app = async (slug: string, ...versions: (unknown[] | null)[]): Promise<string[]> => {
    await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    const ids: string[] = [];
    for (const bindings of versions) ids.push(await publish(slug, bindings));
    return ids;
  };
  const record = async (s: ScopeId) => (await host.admin.getScopeRecord(staff, t, s))!;
  const erasureOf = (s: ScopeId, earlierVersionsPerErasure?: number) => {
    const deployment = {
      signInRecords: async () => ({ rows: {}, digest: '0'.repeat(64), empty: true, marks: { arrived: null, left: null }, ended: [], sites: [] }),
      redactSubject: async () => ({ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [], vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }),
    } as unknown as VerticalClient;
    const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), resolveVerticalRef: async () => deployment, ...(earlierVersionsPerErasure ? { earlierVersionsPerErasure } : {}) });
    const path = `/tenants/${t}/scopes/${s}/subjects/${dataSubjectId.parse(ulid())}/shred`;
    return {
      ask: async () => {
        const res = await api.request(path, { method: 'POST', headers: auth });
        expect(res.status, await res.clone().text()).toBe(200);
        return (await res.json()) as SubjectShredReceipt;
      },
      status: async () => (await (await api.request(path, { headers: auth })).json()) as SubjectShredStatus,
    };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-earlier-storage-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'Acme' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('names one a version dropped since the scope was made, none from before, and is done once the app says it holds no people', async () => {
    const [never, had, now] = await app('todo', [d1('BEFORE')], [d1('OLD')], []);
    await release('todo', never!);
    await release('todo', had!);
    const s = await install('todo');
    await release('todo', now!);
    const erasure = erasureOf(s);

    const receipt = await erasure.ask();
    expect(receipt.earlierStorage).toEqual({ bindings: [line('todo', 'OLD')] });
    expect(receipt.unreachedStores).toEqual([expect.objectContaining(line('todo', 'OLD'))]);
    const open = await erasure.status();
    expect(open.state === 'done-here' && open.stillOwed.unreachedStores).toEqual([expect.objectContaining(line('todo', 'OLD'))]);
    expect(open.note).not.toContain(EARLIER_STORAGE_NOT_RECORDED_NOTE);

    await release('todo', await publish('todo', [], { holdsNoPeople: { bindings: { OLD: 'Exchange rates.' } } }));
    expect(await erasure.status()).toMatchObject({ state: 'done', receipt: { saidToHoldNoPeople: [{ vertical: 'todo', name: 'OLD', reason: 'Exchange rates.' }] } });
  });

  it('reads at most so many versions, and asked again reads on, with what was put to use since', async () => {
    const versions = await app('ticket0', [d1('A')], [d1('B')], [d1('C')], []);
    await release('ticket0', versions[0]!);
    const s = await install('ticket0');
    for (const v of versions.slice(1)) await release('ticket0', v);
    const erasure = erasureOf(s, 2);

    const first = await erasure.ask();
    expect(first.earlierStorage).toMatchObject({ bindings: [line('ticket0', 'C')], readOn: {} });
    const open = await erasure.status();
    expect(open.state === 'done-here' && open.stillOwed.unreachedStoresUnread).toContain('ask the same erasure again to read on');
    // Newer than where the first read began, and never read by it.
    await release('ticket0', await publish('ticket0', [d1('D')]));
    await release('ticket0', versions[3]!);
    // A try that finds something put to use since reads from there, so a part is read again. Each try gets further.
    let last = first.earlierStorage;
    for (let tries = 0; last?.readOn && tries < 5; tries += 1) last = (await erasure.ask()).earlierStorage;
    expect(last).toEqual({ bindings: ['A', 'B', 'C', 'D'].map((b) => line('ticket0', b)) });
  });

  it('reads what the scope was bound to, and a release into an earlier major it has run on', async () => {
    const [bound, back, later, now] = await app('manyfold', [d1('BOUND')], [d1('BACK')], [d1('LATER')], []);
    await release('manyfold', now!);
    const s = await install('manyfold');
    await host.admin.bindScopeVersion(staff, t, s, bound!);
    await host.admin.bindScopeVersion(staff, t, s, now!);
    const release1 = { id: ulid(), at: new Date().toISOString(), before: { versionId: back }, after: { versionId: later, earlierMajor: 1 } };
    const of = (ranOn: string | null) => earlierStorageOf(new Proxy(host.admin, {
      get: (target, name) => name === 'listVerticals' ? async () => (await target.listVerticals(staff)).map((v) => (v.slug === 'manyfold' ? { ...v, earlierMajors: [{ major: 1, ref: 'manyfold-1', versionId: later }] } : v))
        : name === 'auditLog' ? async (actor: never, filter: { vertical?: string }) => (filter.vertical ? [release1] : target.auditLog(actor, filter as never))
          : Reflect.get(target, name),
    }) as HostAdmin, staff, { ...scope, servingRef: ranOn });
    const scope = await record(s);
    expect(await of(null)).toEqual({ bindings: [line('manyfold', 'BOUND')] });
    expect(await of('manyfold-1')).toEqual({ bindings: ['BACK', 'BOUND', 'LATER'].map((b) => line('manyfold', b)) });
  });

  it('says what it could not read, and the erasure lands all the same', async () => {
    const [old, now] = await app('tock', null, []);
    await release('tock', old!);
    const s = await install('tock');
    await release('tock', now!);
    expect((await erasureOf(s).ask()).earlierStorage).toEqual({ bindings: [], unread: expect.stringContaining('is not on record') });

    const broken = new Proxy(host.admin, { get: (target, name) => (name === 'listStoredChannelHistory' ? async () => { throw new Error('down'); } : Reflect.get(target, name)) }) as HostAdmin;
    const before = { bindings: [line('tock', 'KEPT') as never], readOn: { from: 'b', to: 'a' } };
    expect(await earlierStorageOf(broken, staff, await record(s), before)).toEqual({ ...before, unread: expect.stringContaining('could not be read') });
  });
});
