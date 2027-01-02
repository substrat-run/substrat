import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { previewScopeSlug, ulid } from '@substrat-run/kernel';
import {
  facetUsagePage, platformActorId, scopeId, substratError, SUPERVISED_SCOPE_CLASS, tenantId,
  type FacetUsageApp, type FacetUsageVersion, type Scope, type ScopeId, type Vertical,
} from '@substrat-run/contracts';
import {
  createControlPlaneApi, DEV_ACTOR_HEADER, firstBuilderAuth, mintPushToken, pushTokenBuilderAuth, SERVICE_TOKEN_HEADER,
  tenantTokenAuth, UNSAFE_devPlatformActorAuth,
} from '../src/index.js';
import { BROKER_FACET_PUSHES_SINCE, facetFormsOf, LOOKUPS_PER_PAGE, readFacetUsage, SCOPE_FACET_PUSHES_SINCE, type FacetUsageAdmin } from '../src/facet-usage.js';

/** `GET /facet-usage`: per app, which form its versions in use declare, and the scopes on each. */
const staff = platformActorId.parse(ulid());

/** Follow the cursor to its end and add the counts up per app and version, as the contract says to. */
async function whole(page: (cursor: string | null) => Promise<{ apps: FacetUsageApp[]; nextCursor: string | null }>) {
  const apps = new Map<string, Map<string | null, FacetUsageVersion>>();
  let cursor: string | null = null;
  let pages = 0;
  do {
    const read: { apps: FacetUsageApp[]; nextCursor: string | null } = await page(cursor);
    pages += 1;
    for (const { vertical, versions } of read.apps) {
      const rows = apps.get(vertical) ?? apps.set(vertical, new Map()).get(vertical)!;
      for (const v of versions) {
        const held = rows.get(v.versionId);
        if (!held) { rows.set(v.versionId, structuredClone(v)); continue; }
        expect([v.serves, v.scopes, v.broker]).toEqual([held.serves, held.scopes, held.broker]);
        for (const at of ['active', 'inactive'] as const) for (const how of ['running', 'bound'] as const) held[at][how] += v[at][how];
      }
    }
    cursor = read.nextCursor;
  } while (cursor !== null);
  return { apps, pages };
}

describe('the forms a version declares', () => {
  const json = (manifest: Record<string, unknown>) => JSON.stringify({ doClasses: ['ScopeDO'], ...manifest });
  const both = { doClasses: ['ScopeDO', SUPERVISED_SCOPE_CLASS] };
  const late = '2026-12-20T00:00:00.000Z';
  it.each<[string, string | null, string | undefined, string, string]>([
    ['recorded: neither facet', json({ platformScopeFacet: false, platformBrokerFacet: false }), late, 'object/recorded', 'no-facet/recorded'],
    ['recorded: the scope facet alone', json({ platformScopeFacet: true, platformBrokerFacet: false }), late, 'supervised/recorded', 'no-facet/recorded'],
    ['recorded: both', json({ platformScopeFacet: true, platformBrokerFacet: true }), late, 'supervised/recorded', 'facet/recorded'],
    ['recorded, with both scope classes', json({ ...both, platformScopeFacet: true, platformBrokerFacet: true }), late, 'new-supervised/classes', 'facet/recorded'],
    ['recorded none, the class left in its history', json({ ...both, platformScopeFacet: false }), late, 'object/recorded', 'no-facet/recorded'],
    ['both classes, from before the record', json(both), late, 'new-supervised/classes', 'unknown/not-recorded'],
    ['the broker record alone, which needs a scope facet', json({ platformBrokerFacet: true }), late, 'supervised/recorded', 'facet/recorded'],
    ['the broker record alone, saying none', json({ platformBrokerFacet: false }), late, 'unknown/not-recorded', 'no-facet/recorded'],
    ['no record', json({}), late, 'unknown/not-recorded', 'unknown/not-recorded'],
    ['no record, pushed before a broker facet could be', json({}), '2026-12-15T23:59:59.999Z', 'unknown/not-recorded', 'no-facet/pushed-before'],
    ['no record, pushed the day a broker facet could be', json({}), BROKER_FACET_PUSHES_SINCE, 'unknown/not-recorded', 'unknown/not-recorded'],
    ['no record, pushed before any facet could be', json({}), '2026-12-02T23:59:59.999Z', 'object/pushed-before', 'no-facet/pushed-before'],
    ['no record, pushed the day a scope facet could be', json({}), SCOPE_FACET_PUSHES_SINCE, 'unknown/not-recorded', 'no-facet/pushed-before'],
    ['no record and no push date', json({}), undefined, 'unknown/not-recorded', 'unknown/not-recorded'],
    ['no record and a push date that does not read', json({}), 'yesterday', 'unknown/not-recorded', 'unknown/not-recorded'],
    ['no stored manifest', null, late, 'unknown/not-recorded', 'unknown/not-recorded'],
    ['a manifest that does not read', '{', late, 'unknown/unreadable', 'unknown/unreadable'],
  ])('%s', (_, manifest, pushedAt, scopes, broker) => {
    const forms = facetFormsOf(manifest, pushedAt);
    expect([`${forms.scopes.form}/${forms.scopes.from}`, `${forms.broker.form}/${forms.broker.from}`]).toEqual([scopes, broker]);
  });
});

describe('GET /facet-usage', () => {
  const SECRET = 'test-tenant-token-secret';
  const headers = { [DEV_ACTOR_HEADER]: staff };
  const t = tenantId.parse(ulid());
  const id = () => scopeId.parse(ulid());
  const v: Record<string, string> = {};
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const publish = async (slug: string, manifest: Record<string, unknown>) => {
    const versionId = ulid();
    await host.admin.publishVersion(staff, {
      id: versionId, verticalSlug: slug, version: `1.0.${versionId.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
      migrationDigest: 'g', deploymentRef: `${slug}-${versionId.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
    });
    await host.admin.admitVersion(staff, versionId);
    return versionId;
  };
  const serve = (slug: string, versionId: string) =>
    host.admin.setVerticalServing(staff, slug, { ref: `${slug}-serving`, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
  const install = async (vertical: string, more: Record<string, unknown> = {}) => {
    const s = id();
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical, ...more });
    await host.admin.activateScope(staff, t, s);
    return s;
  };
  const read = async (query = '') => {
    const res = await app.request(`/facet-usage${query}`, { headers });
    expect(res.status).toBe(200);
    return facetUsagePage.parse(await res.json());
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-facet-usage-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: firstBuilderAuth(
        pushTokenBuilderAuth(SECRET),
        async (req) => (req.headers.get('x-test-builder') ? { actor: staff, tenantId: t, tenantSlug: 'acme' } : null),
      ),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
      pushTokenSecret: SECRET,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    for (const slug of ['shop', 'idle', 'never-served']) {
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t });
    }
    v.old = await publish('shop', { doClasses: ['ScopeDO'] });
    v.now = await publish('shop', { doClasses: ['ScopeDO', SUPERVISED_SCOPE_CLASS], platformScopeFacet: true, platformBrokerFacet: true });
    v.pushedOnly = await publish('shop', { doClasses: ['ScopeDO'], platformScopeFacet: true, platformBrokerFacet: false });
    v.staging = await publish('shop', { doClasses: ['ScopeDO'], platformScopeFacet: false, platformBrokerFacet: false });
    v.idle = await publish('idle', { doClasses: ['ScopeDO'], platformScopeFacet: true, platformBrokerFacet: false });
    await serve('idle', v.idle);

    await serve('shop', v.old);
    const served = await install('shop');
    await host.admin.bindScopeVersion(staff, t, served, v.old, { servingRef: 'shop-serving' });
    await serve('shop', v.now); // served in place: the install's record still names the old version
    const pinned = await install('shop', { kind: 'preview', forkedFrom: served, forkedAt: new Date().toISOString(), slug: previewScopeSlug('shop', 'pr-1') });
    await host.admin.bindScopeVersion(staff, t, pinned, v.old, { servingRef: null });
    const suspended = await install('shop', { kind: 'preview', forkedFrom: served, forkedAt: new Date().toISOString(), slug: previewScopeSlug('shop', 'pr-2') });
    await host.admin.bindScopeVersion(staff, t, suspended, v.old, { servingRef: null });
    await host.admin.suspendScope(staff, t, suspended);
    const staging = await install('shop', { kind: 'preview', forkedFrom: served, forkedAt: new Date().toISOString(), slug: previewScopeSlug('shop', 'staging') });
    await host.admin.defineEnvironment(staff, { tenantId: t, vertical: 'shop', name: 'staging' });
    await host.admin.setEnvironmentServing(staff, { tenantId: t, vertical: 'shop', name: 'staging' },
      { ref: 'shop-staging', versionId: v.staging, doClasses: ['ScopeDO'], migrationTag: 'v1' }, null);
    await host.admin.bindScopeVersion(staff, t, staging, v.staging, { servingRef: 'shop-staging' });
    await install('never-served');
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const none = { running: 0, bound: 0 };

  it('names each app’s versions in use, what each declares, and the scopes that run and name it', async () => {
    const { apps, nextCursor } = await read();
    expect(nextCursor).toBeNull();
    expect(apps.map((a) => a.vertical)).toEqual(['idle', 'never-served', 'shop']);
    const of = (slug: string) => Object.fromEntries(apps.find((a) => a.vertical === slug)!.versions.map(({ versionId, ...rest }) => [String(versionId), rest]));
    expect(of('shop')).toEqual({
      [v.now!]: {
        serves: 'app', scopes: { form: 'new-supervised', from: 'classes' }, broker: { form: 'facet', from: 'recorded' },
        active: { running: 1, bound: 0 }, inactive: none,
      },
      [v.old!]: {
        serves: null, scopes: { form: 'unknown', from: 'not-recorded' }, broker: { form: 'unknown', from: 'not-recorded' },
        active: { running: 1, bound: 2 }, inactive: { running: 1, bound: 1 },
      },
      [v.staging!]: {
        serves: null, scopes: { form: 'object', from: 'recorded' }, broker: { form: 'no-facet', from: 'recorded' },
        active: { running: 1, bound: 1 }, inactive: none,
      },
    });
    expect(of('idle')).toEqual({
      [v.idle!]: { serves: 'app', scopes: { form: 'supervised', from: 'recorded' }, broker: { form: 'no-facet', from: 'recorded' }, active: none, inactive: none },
    });
    expect(of('never-served')).toEqual({
      null: { serves: null, scopes: { form: 'unknown', from: 'no-version' }, broker: { form: 'unknown', from: 'no-version' }, active: { running: 1, bound: 0 }, inactive: none },
    });
  });

  it('says which version a turned script runs, whatever it declares', async () => {
    const wire = { envelope: 1, streamMarker: 1, entrySkipped: null, state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld: 'unconfigured', upCalls: [] };
    await host.admin.recordWireAuth!(staff, { verticalSlug: 'idle', deploymentRef: 'idle-serving', versionId: v.idle!, recordedAt: new Date().toISOString(), record: wire } as never);
    const of = async () => (await read()).apps.flatMap((a) => a.versions.filter((x) => x.supervisorAlone).map((x) => x.versionId));
    expect(await of()).toEqual([]);
    const at = new Date().toISOString() as never;
    await host.admin.setScriptScopeForm!(staff, { deploymentRef: 'idle-serving', verticalSlug: 'idle', expected: null, next: { state: 'turning', at } });
    expect(await of()).toEqual([]);
    await host.admin.setScriptScopeForm!(staff, { deploymentRef: 'idle-serving', verticalSlug: 'idle', expected: 'turning', next: { state: 'supervised', at } });
    expect(await of()).toEqual([v.idle]);
    await host.admin.setScriptScopeForm!(staff, { deploymentRef: 'idle-serving', verticalSlug: 'idle', expected: 'supervised', next: { state: 'returning', at } });
    await host.admin.setScriptScopeForm!(staff, { deploymentRef: 'idle-serving', verticalSlug: 'idle', expected: 'returning', next: null });
  });

  it('adds up to the same answer a row at a time', async () => {
    const one = await whole((cursor) => read(cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''));
    const many = await whole((cursor) => read(`?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
    expect(many.pages).toBeGreaterThan(one.pages);
    expect(many.apps).toEqual(one.apps);
  });

  it('refuses a limit or a cursor it does not know', async () => {
    for (const query of ['?limit=101', '?limit=0', '?cursor=shop', '?cursor=scope:shop', '?vertical=shop']) {
      const res = await app.request(`/facet-usage${query}`, { headers });
      expect([query, res.status, res.headers.get('content-type')]).toEqual([query, 400, expect.stringContaining('application/problem+json')]);
    }
  });

  it('is refused to a tenant token, a push token and a builder', async () => {
    const minted = await app.request('/tenant-tokens', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: t }),
    });
    const { token } = (await minted.json()) as { token: string };
    const push = await mintPushToken(SECRET, { actor: staff, tenantId: t, tenantSlug: 'acme' });
    const status = async (h: Record<string, string>) => (await app.request('/facet-usage', { headers: h })).status;
    expect([
      await status({ [SERVICE_TOKEN_HEADER]: token }), await status({ [SERVICE_TOKEN_HEADER]: push }), await status({ 'x-test-builder': '1' }),
    ]).toEqual([403, 403, 403]);
  });
});

/** A directory of `count` apps, each serving a version with one install on it, that counts the rows it hands out. */
function directory(count: number, manifest: string) {
  const slugs = Array.from({ length: count }, (_, i) => `app-${String(i).padStart(5, '0')}`);
  const scopes = slugs.map((slug) => ({ id: ulid(), tenantId: ulid(), vertical: slug, status: 'active', servingRef: `${slug}-serving`, verticalVersionId: `v-${slug}` }));
  const rows = { total: 0, page: 0, most: 0 };
  const handed = <T>(answer: T, n = 1): Promise<T> => {
    rows.total += n;
    rows.page += n;
    return Promise.resolve(answer);
  };
  const after = <T>(all: T[], key: (x: T) => string, page: { cursor?: string; limit?: number } | undefined) => {
    const found = all.filter((x) => !page?.cursor || key(x) > page.cursor).slice(0, page?.limit);
    return handed(found, found.length);
  };
  const admin = {
    listVerticals: (_: unknown, page) => after(slugs, (s) => s, page).then((l) => l.map((slug) => ({ slug, servingRef: `${slug}-serving`, servingVersionId: `v-${slug}` }) as Vertical)),
    listScopes: (_: unknown, page) => {
      expect(page).not.toHaveProperty('vertical');
      return after(scopes, (s) => s.id, page as { cursor?: ScopeId; limit?: number }) as unknown as Promise<Scope[]>;
    },
    verticalServing: (_: unknown, slug: string) => handed({ ref: `${slug}-serving`, versionId: `v-${slug}`, doClasses: [], migrationTag: 'v1' }),
    versionManifest: () => handed(manifest),
    getVersion: () => handed({ createdAt: '2026-12-20T00:00:00.000Z' }),
    listEnvironments: () => { throw new Error('no scope here is on an environment'); },
  } as unknown as FacetUsageAdmin;
  const walk = () => whole(async (cursor) => {
    rows.page = 0;
    const page = await readFacetUsage(admin, staff, { limit: 100, ...(cursor ? { cursor } : {}) });
    rows.most = Math.max(rows.most, rows.page);
    return page;
  });
  return { admin, rows, walk };
}

describe('the version a scope runs', () => {
  const scope = (servingRef: string, status = 'active') => ({ id: ulid(), tenantId: 't', vertical: 'shop', status, servingRef, verticalVersionId: 'v-bound' });
  const earlier = (ref: string, versionId: string) => [{ major: 1, ref, versionId }];
  const world = (scopes: ReturnType<typeof scope>[]) => ({
    listVerticals: async () => [{ slug: 'shop', servingRef: 'shop-serving', servingVersionId: 'v-now', earlierMajors: earlier('shop_m1', 'v-major') }],
    listScopes: async () => scopes,
    listEnvironments: async () => [{ name: 'staging', serving: { ref: 'shop_e1', versionId: 'v-staging' }, earlierMajors: earlier('shop_e1_m1', 'v-staging-major') }],
    versionManifest: async () => JSON.stringify({ platformScopeFacet: false, platformBrokerFacet: false }),
  }) as unknown as FacetUsageAdmin;
  it.each([
    ['the script of an earlier major', scope('shop_m1'), { 'v-major': 1 }, 1],
    ['the script of an environment', scope('shop_e1'), { 'v-staging': 1 }, 1],
    ['the script an environment left for a newer major', scope('shop_e1_m1'), { 'v-staging-major': 1 }, 1],
    ['a script nothing names', scope('gone'), { null: 1 }, 1],
    ['a reaped scope, which counts nowhere', scope('shop-serving', 'reaped'), {}, 0],
  ])('%s', async (_, one, running, bound) => {
    const { apps } = await readFacetUsage(world([one]), staff, { limit: 100 });
    const versions = apps[0]!.versions;
    const total = (v: FacetUsageVersion, how: 'running' | 'bound') => v.active[how] + v.inactive[how];
    expect(Object.fromEntries(versions.filter((v) => total(v, 'running')).map((v) => [String(v.versionId), total(v, 'running')]))).toEqual(running);
    expect(versions.reduce((n, v) => n + total(v, 'bound'), 0)).toBe(bound);
  });
});

describe('the rows one page and one walk read', () => {
  const recorded = JSON.stringify({ doClasses: [], platformScopeFacet: false, platformBrokerFacet: false });
  it.each([
    // apps + scopes + one manifest an app; the full page's cursor leads to an empty one.
    [50, 'recorded', recorded, 150, 2],
    // Each app's version and pointer are read again on the page its scope is on.
    [2000, 'recorded', recorded, 10_000, 41],
    // One more row a version whose manifest does not say: its push date.
    [50, 'not recorded', '{}', 200, 2],
    [2000, 'not recorded', '{}', 14_000, 41],
  ])('%i apps with one install each, %s', async (count, _, manifest, total, pages) => {
    const { rows, walk } = directory(count, manifest);
    const read = await walk();
    expect(read.apps.size).toBe(count);
    expect([...read.apps.values()].every((versions) => [...versions.values()].every((x) => x.active.running === 1 && x.active.bound === 1))).toBe(true);
    expect([rows.total, read.pages]).toEqual([total, pages]);
    expect(rows.most).toBeLessThanOrEqual(100 + LOOKUPS_PER_PAGE);
  });

  it('fails the page on a directory read that fails, and reads a version it does not hold as unknown', async () => {
    const { admin } = directory(1, recorded);
    const failing = (e: unknown) => readFacetUsage({ ...admin, versionManifest: () => Promise.reject(e) } as FacetUsageAdmin, staff, { limit: 10 });
    await expect(failing(new Error('no answer'))).rejects.toThrow('no answer');
    const gone = await failing(substratError('not_found', 'unknown version'));
    expect(gone.apps[0]!.versions[0]!.scopes).toEqual({ form: 'unknown', from: 'not-recorded' });
  });
});
