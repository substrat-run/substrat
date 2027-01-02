/**
 * Track B, the end form (scope-facets.md §7): the door that empties the second copy of a scope an unfinished way back
 * left in its old object, over the fixture's two classes. Each scope here began in its facet and was begun again in the
 * object form, as such a way back does it.
 */
import { runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { LEFT_COPY_BEGUN, LEFT_COPY_KEYED, scopeId, tenantId, type PermissionKey, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { importWireSigningKey, signWireEnvelope, WIRE_AUDIENCE_VAR, WIRE_ENVELOPE_HEADER, WIRE_PLATFORM_KEYS_VAR, WIRE_SIGNATURE_HEADER, WIRE_STATE_VAR } from '@substrat-run/contracts/wire-signing';
import { VerticalClient } from '@substrat-run/control-plane-api';
import { ulid, WIRE_NONCE_LEDGER } from '@substrat-run/kernel';
import { mountPlatformSurface } from '@substrat-run/vertical-host';
import { nonceStoreOf } from '../../control-plane-api/platform-entry/nonce-store.js';
import { withWireGate } from '../../control-plane-api/platform-entry/wire-gate.js';
import { CloudflareScopeHost } from '../src/host.js';
import { supervisedScopesFrom } from '../src/index.js';
import hostSource from '../src/host.ts?raw';
import { MODULES, OWNER_ROLE_KEY, ROLES, WRITE, permissions } from './fixture/module.js';
import { SIGNED_RELAY_AUDIENCE, type SignedRelayEnv } from './fixture/worker.js';
import { count, e, invoke, owner } from './move-fixture.js';

const hostOn = (options: Pick<ConstructorParameters<typeof CloudflareScopeHost>[0], 'scope' | 'leftObjectScope' | 'supervisedScope' | 'newScopes'>) => {
  const h = new CloudflareScopeHost({ permissions, ...options });
  for (const m of MODULES) h.registerModule(m);
  return h;
};
/** The script's bindings once it is turned, read as its host reads them. */
const end = hostOn({ scope: e.SCOPE, ...supervisedScopesFrom({ SCOPE: e.SCOPE, SCOPE_OBJECT: e.OBJECT_SCOPE }) });
const object = hostOn({ scope: e.OBJECT_SCOPE });
type Provision = Parameters<CloudflareScopeHost['provisionScopeLocal']>[0];
const begin = (h: CloudflareScopeHost, t: TenantId, s: ScopeId, directory: Partial<Provision> = {}) =>
  h.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY, ...directory });
const old = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));
/** In the old object, with the bindings of a turned script: nothing names the supervisor beside it. */
const inOld = <T>(s: ScopeId, work: (state: DurableObjectState) => T | Promise<T>) =>
  runInDurableObject(old(s), async (i, state) => {
    delete (i as unknown as { env: { SCOPE_SUPERVISED?: unknown } }).env.SCOPE_SUPERVISED;
    return work(state);
  });
const left = async (directory: Partial<Provision> = {}) => {
  const at = { tenantId: tenantId.parse(ulid()), scopeId: scopeId.parse(ulid()) };
  await begin(end, at.tenantId, at.scopeId, directory);
  await invoke(end, at.tenantId, at.scopeId, 'facets/touch', { noteId: 'kept' });
  await begin(object, at.tenantId, at.scopeId, directory);
  await inOld(at.scopeId, () => undefined);
  return at;
};

describe('a left copy in an old object', () => {
  it('is read as what it is, emptied whole, and can be begun there again by a later way back', async () => {
    const at = await left();
    await inOld(at.scopeId, (state) => state.storage.setAlarm(Date.now() + 3_600_000));
    const read = await end.leftCopyLocal(at);
    expect(read).toMatchObject({ empty: false, refused: null, other: [] });
    expect(read.keyed.map((k) => [k.table, k.value]).sort()).toEqual([['_substrat_roles', null], ['_substrat_tuples', 'null']]);
    // Reading writes nothing: the mark is the same.
    expect(await end.leftCopyLocal(at)).toEqual(read);

    const emptied = { empty: true, tables: [], other: [], keyed: [], refused: null };
    expect(await end.emptyLeftCopyLocal({ ...at, expect: read })).toMatchObject(emptied);
    await inOld(at.scopeId, async (state) => {
      expect(await state.storage.getAlarm()).toBeNull();
      expect([...state.storage.kv.list()]).toEqual([]);
    });
    // Asked again, with the reading of before: done already, and no refusal.
    expect(await end.emptyLeftCopyLocal({ ...at, expect: read })).toMatchObject(emptied);
    expect(await count(end, at.tenantId, at.scopeId)).toBe(1);

    const both = hostOn({ scope: e.OBJECT_SCOPE, supervisedScope: e.SCOPE, newScopes: 'supervised' });
    await begin(both, at.tenantId, at.scopeId);
    expect(await both.facetMoveStateLocal(at.scopeId)).toMatchObject({ class: 'supervised', registration: null });
    expect(await count(both, at.tenantId, at.scopeId)).toBe(1);
  });

  it.each<[string, { table: string; rows: number }[], (at: Awaited<ReturnType<typeof left>>) => Promise<unknown>]>([
    ['a row the app wrote, and its event', [{ table: '_substrat_outbox', rows: 1 }, { table: 'fixture_notes', rows: 1 }], (at) => invoke(object, at.tenantId, at.scopeId, 'facets/touch', { noteId: 'lost' })],
    ['a grant on one record', [{ table: '_substrat_tuples', rows: 1 }], (at) => inOld(at.scopeId, (state) => {
      state.storage.sql.exec(`INSERT INTO _substrat_tuples (subject, relation, object) VALUES ('principal:${ulid()}', 'perm:${WRITE as PermissionKey}', 'note:kept')`);
    })],
    ['a row of a table nobody placed', [{ table: '_substrat_later', rows: 1 }], (at) => inOld(at.scopeId, (state) => {
      state.storage.sql.exec('CREATE TABLE _substrat_later (id TEXT)');
      state.storage.sql.exec(`INSERT INTO _substrat_later VALUES ('x')`);
    })],
  ])('is not emptied with %s in it', async (_name, other, write) => {
    const at = await left();
    await write(at);
    const read = await end.leftCopyLocal(at);
    expect(read.other).toEqual(other);
    await inOld(at.scopeId, () => undefined);
    await expect(end.emptyLeftCopyLocal({ ...at, expect: read })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(`${other[0]!.table}: 1`) });
    expect(await end.leftCopyLocal(at)).toEqual(read);
  });

  it('holds nothing of a person\'s in the rows the directory has taken back since, which the facet then lacks', async () => {
    const directory = {
      entitlements: [{ entitlementKey: 'facets', expiresAt: null, quota: null, plan: null, grantedAt: null, grantedBy: null }],
      identityLinks: [{ provider: 'oidc', externalId: 'sub-1', principal: owner }],
    } as unknown as Partial<Provision>;
    const at = await left(directory);
    await begin(end, at.tenantId, at.scopeId, { entitlements: [], identityLinks: [] } as Partial<Provision>);
    for (const table of ['_substrat_entitlements', '_substrat_identity_links']) expect((await end.introspectScopeTable(at.scopeId, { table, limit: 5, offset: 0 })).rows, table).toEqual([]);
    const read = await end.leftCopyLocal(at);
    expect(read.tables).toEqual(expect.arrayContaining([{ table: '_substrat_entitlements', rows: 1 }, { table: '_substrat_identity_links', rows: 1 }]));
    expect([read.other, read.keyed.map((k) => k.table).sort()]).toEqual([[], ['_substrat_roles', '_substrat_tuples']]);
    await inOld(at.scopeId, () => undefined);
    expect(await end.emptyLeftCopyLocal({ ...at, expect: read })).toMatchObject({ empty: true });
  });

  it('has those rows from the directory\'s projection alone', () => {
    // What makes an absent row in the facet the directory's taking back: nothing else of a scope's store writes them.
    // By the names as the source spells them. A statement that computes its table's name is not seen here. Read by hand,
    // the only ones that reach these four are a load's and a wipe's, which take a whole store and are the platform's.
    const sources = {
      ...import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
      ...import.meta.glob('../../kernel/src/**/*.ts', { query: '?raw', import: 'default', eager: true }),
    } as Record<string, string>;
    const writes = Object.entries(sources).flatMap(([file, text]) =>
      [...text.matchAll(/\b(INTO|UPDATE(?: OR \w+)?|DELETE FROM)\s+"?(_substrat_(?:tenant_tuples|entitlements|identity_links|connection_keys))\b/g)].map((m) => ({ file: file.replace(/.*\/src\//, ''), write: `${m[1]} ${m[2]}` })));
    // The directory's own tables of the same names, in its own objects.
    const own = /^(?:directory-tenant-(?:tuples|entitlements|connections)|control-plane-do|spine-restore)\.ts$/;
    const tables = ['_substrat_tenant_tuples', '_substrat_entitlements', '_substrat_identity_links', '_substrat_connection_keys'];
    expect(writes.filter((w) => !own.test(w.file)).map((w) => `${w.file}: ${w.write}`).sort()).toEqual(tables.flatMap((t) => [`scope-do.ts: DELETE FROM ${t}`, `scope-do.ts: INTO ${t}`]).sort());
    // Each through the one function that makes a tenant's rows what the directory says.
    const scope = Object.entries(sources).find(([file]) => file.endsWith('/src/scope-do.ts') && !file.includes('kernel'))![1];
    expect(scope.match(/\bPROJECTED_[A-Z_]+\b(?!:)/g)).toHaveLength(tables.length);
    expect(scope.match(/convergeTenantRows\(this\.sql, PROJECTED_/g)).toHaveLength(tables.length);
  });

  it('holds a connection\'s key on a record as the directory\'s, and never somebody\'s grant or a link there', async () => {
    const connectionId = ulid();
    const at = await left({ connectionEntityGrants: [{ connectionId, permission: WRITE, entity: { entityType: 'note', entityId: 'kept' } }] } as unknown as Partial<Provision>);
    const key = JSON.stringify([`connection:${connectionId}`, `granted:${WRITE}`, 'note:kept']);
    const read = await end.leftCopyLocal(at);
    // To be looked up in the facet, which the same provision gave it.
    expect(JSON.stringify((await end.introspectScopeTable(at.scopeId, { table: '_substrat_tuples', limit: 50, offset: 0 })).rows)).toContain(`connection:${connectionId}`);
    expect([read.other, read.keyed.filter((k) => k.key === key)]).toEqual([[], [{ table: '_substrat_tuples', key, value: null, gone: false }]]);
    for (const [subject, relation] of [[`principal:${ulid()}`, `granted:${WRITE}`], [`connection:${connectionId}`, 'parent']] as const) {
      await inOld(at.scopeId, (state) => void state.storage.sql.exec(`INSERT INTO _substrat_tuples (subject, relation, object) VALUES ('${subject}', '${relation}', 'note:kept')`));
      expect((await end.leftCopyLocal(at)).other).toEqual([{ table: '_substrat_tuples', rows: 1 }]);
      await inOld(at.scopeId, (state) => void state.storage.sql.exec(`DELETE FROM _substrat_tuples WHERE subject = '${subject}' AND relation = '${relation}'`));
    }
  });

  it('is not emptied after it changed, for another team, as a store a move has to do with, or where both classes are bound', async () => {
    const at = await left();
    const read = await end.leftCopyLocal(at);
    const refused = (text: string, ask: object = {}) =>
      expect(end.emptyLeftCopyLocal({ ...at, expect: read, ...ask })).rejects.toMatchObject({ code: 'conflict', message: expect.stringContaining(text) });
    await refused('another team', { tenantId: tenantId.parse(ulid()) });
    await refused('changed since it was read', { expect: { ...read, revision: '1' } });
    await refused('changed since it was read', { expect: { ...read, loadStamp: 'another' } });
    await inOld(at.scopeId, (state) => state.storage.kv.put('substrat:object-copy', at.scopeId));
    await refused('the mark of a rollback');
    await inOld(at.scopeId, (state) => void state.storage.kv.delete('substrat:object-copy'));
    await runInDurableObject(old(at.scopeId), (i) => { (i as unknown as { env: { SCOPE_SUPERVISED?: unknown } }).env.SCOPE_SUPERVISED = e.SCOPE; });
    await refused('binds both scope classes');
    expect(await end.leftCopyLocal(at)).toEqual(read);
  });

  it('is left with no record and no alarm by what the object was running as it was emptied', async () => {
    const at = await left();
    const read = await end.leftCopyLocal(at);
    // As an alarm run goes on once a call it waits for has answered. The sync takes as long as it may, so the run gets its turn.
    await inOld(at.scopeId, (state) => {
      const { storage } = state;
      const sync = storage.sync.bind(storage);
      let emptied = false;
      Object.defineProperty(storage, 'sync', { value: async () => { emptied = true; await scheduler.wait(50); await sync(); } });
      const late = async () => {
        while (!emptied) await scheduler.wait(1);
        storage.kv.put('late', 1);
        await storage.setAlarm(Date.now() + 3_600_000);
      };
      void late().catch(() => undefined);
    });
    expect(await end.emptyLeftCopyLocal({ ...at, expect: read })).toMatchObject({ empty: true });
    await inOld(at.scopeId, async (state) => {
      expect([[...state.storage.kv.list()], await state.storage.getAlarm()]).toEqual([[], null]);
    });
  });

  it('is empty to the control plane\'s signed calls, whose nonces are spent in the store that serves the scope', async () => {
    const at = await left();
    const keys = e as unknown as SignedRelayEnv;
    const key = await importWireSigningKey(keys.SIGNED_PLATFORM_PRIVATE);
    const app = new Hono<{ Bindings: object }>();
    mountPlatformSurface(app, { platformSecret: () => 'secret', hostFor: () => end as never, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY } as never);
    // As the platform's entry wraps an app, taking nothing but a signed call.
    const gate = withWireGate({ fetch: (r: Request, v: unknown) => app.fetch(r, v as never) } as never, {
      routedNode: () => null, routerSecret: () => undefined, platformSecret: () => 'secret', nonceCache: nonceStoreOf(() => () => end), log: () => undefined,
    });
    const client = new VerticalClient({
      platformSecret: 'secret',
      fetch: (async (url: string, init: RequestInit = {}) => {
        const { pathname, search } = new URL(url);
        const method = (init.method ?? 'GET') as 'GET' | 'POST';
        const issued = await signWireEnvelope(key, {
          iss: 'platform', kind: 'call', aud: SIGNED_RELAY_AUDIENCE, ...at, actor: 'platform' as const, method, target: pathname + search, body: (init.body as string | undefined) ?? '',
        });
        const headers = new Headers(init.headers);
        headers.set(WIRE_ENVELOPE_HEADER, issued.header);
        headers.set(WIRE_SIGNATURE_HEADER, issued.signature);
        return gate.fetch!(new Request(url, { ...init, headers }), { [WIRE_PLATFORM_KEYS_VAR]: keys.SIGNED_PLATFORM_PUBLIC, [WIRE_AUDIENCE_VAR]: SIGNED_RELAY_AUDIENCE, [WIRE_STATE_VAR]: 'signed-only' } as never, undefined);
      }) as unknown as typeof fetch,
    });
    const spent = vi.spyOn(end, 'claimWireNonceLocal');
    const read = await client.leftCopy(at);
    for (const _call of ['emptied', 'asked again']) {
      await inOld(at.scopeId, () => undefined);
      expect(await client.emptyLeftCopy({ ...at, expect: { loadStamp: read.loadStamp, revision: read.revision } })).toMatchObject({ empty: true, tables: [] });
    }
    expect(await Promise.all(spent.mock.results.map((r) => r.value))).toEqual([true, true]);
    spent.mockRestore();
    expect(await inOld(at.scopeId, (state) => state.storage.sql.exec(`SELECT * FROM ${WIRE_NONCE_LEDGER}`).toArray())).toEqual([]);
  });

  it('is reached by these two calls alone, and only where the script binds the object form for it', async () => {
    const at = await left();
    await expect(hostOn({ scope: e.SCOPE }).leftCopyLocal(at)).rejects.toMatchObject({ code: 'precondition_failed' });
    // Taken from the options, and read in the one function both calls go through.
    expect(hostSource.match(/\bleftNs\b/g)).toHaveLength(5);
    expect(hostSource.match(/this\.leftCopyStub\(/g)).toHaveLength(2);
    // With the supervisor bound beside the object form, no second name is taken up.
    expect(supervisedScopesFrom({ SCOPE_SUPERVISED: e.SCOPE, SCOPE_OBJECT: e.OBJECT_SCOPE })).toEqual({ supervisedScope: e.SCOPE, newScopes: 'supervised' });
  });

  it('is sorted by tables a scope\'s store has, each keyed by what names a row there', async () => {
    const at = await left();
    await inOld(at.scopeId, (state) => {
      const columns = (table: string) => state.storage.sql.exec(`SELECT name, pk FROM pragma_table_info('${table}')`).toArray() as { name: string; pk: number }[];
      for (const table of LEFT_COPY_BEGUN) expect(columns(table), table).not.toEqual([]);
      for (const [table, key] of Object.entries(LEFT_COPY_KEYED)) {
        expect(columns(table).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name), table).toEqual(key);
      }
    });
  });
});
