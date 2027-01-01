import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { retryOwedDependentErasures, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, scopeId, substratError, tenantId, type DependentNotReached, type ScopeId, type SubjectShredReceipt } from '@substrat-run/contracts';
import {
  ControlPlaneError,
  createControlPlaneApi,
  dependentsOf,
  DEV_ACTOR_HEADER,
  erasePersonAtScope,
  UNSAFE_devPlatformActorAuth,
  type VerticalClient,
} from '../src/index.js';
import { expectOwed } from './helpers/owed.js';

/**
 * K-63 (#3624): an erasure at a master reaches every dependent. Erasing a person in Todo's scope
 * asks the door of every scope of the tenant whose running version takes its people from Todo
 * (Notes, here), and no other app. A dependent that does not answer is on the receipt as
 * outstanding, kept, and asked again by the scheduled pass until it answers.
 */
describe('an erasure at the master reaches every dependent (K-63)', () => {
  let dir: string;
  let host: SqliteScopeHost;
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  let todo: ScopeId;
  let notes: ScopeId;
  let crm: ScopeId;

  /** A door that records what it is asked, and answers while `reachable` says so. */
  const door = (state: { reachable: boolean; asked: unknown[] }) =>
    ({
      erasePerson: async (input: unknown) => {
        state.asked.push(input);
        if (!state.reachable) throw new Error('the deployment did not answer');
        return { logins: 1, seats: 1 };
      },
    }) as unknown as VerticalClient;

  const install = async (vertical: string, manifest: object | null): Promise<ScopeId> => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical });
    await host.admin.activateScope(staff, t, s);
    if (manifest) {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: vertical, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `${vertical}-${id.toLowerCase()}`, manifestJson: JSON.stringify(manifest),
      });
      await host.admin.admitVersion(staff, id).catch(() => undefined);
      await host.admin.bindScopeVersion(staff, t, s, id);
    }
    return s;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-dependents-'));
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    await host.admin.createTenant(staff, { id: t, slug: `dependents-${t.toLowerCase()}`, name: 'Dependents' });
    for (const slug of ['todo', 'notes', 'crm']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
    todo = await install('todo', null);
    notes = await install('notes', { calls: ['todo'], people: { master: 'todo' } });
    crm = await install('crm', { calls: ['todo'] });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const apiWith = (notesDoor: VerticalClient, crmDoor: VerticalClient) =>
    createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { notes: notesDoor, crm: crmDoor } });
  const shred = async (api: ReturnType<typeof apiWith>, subject: string): Promise<SubjectShredReceipt> => {
    const res = await api.request(`/tenants/${t}/scopes/${todo}/subjects/${subject}/shred`, { method: 'POST', headers: auth });
    expect(res.status, await res.clone().text()).toBe(200);
    return (await res.json()) as SubjectShredReceipt;
  };

  it("removes the person's login and seat at the dependent, says so on the receipt, and asks no other app", async () => {
    const subject = dataSubjectId.parse(ulid());
    const notesState = { reachable: true, asked: [] as unknown[] };
    const crmState = { reachable: true, asked: [] as unknown[] };
    const receipt = await shred(apiWith(door(notesState), door(crmState)), subject);

    // Its own data is tried after the door, and this fake deployment answers no redaction: owed (dependent-own-data.test.ts).
    expect(receipt.dependents).toEqual([{
      vertical: 'notes', scopeId: notes, outcome: 'erased', logins: 1, seats: 1, attempts: 1,
      ownData: { outcome: 'owed', kind: 'erasure', reason: expect.stringMatching(/^502: /) },
    }]);
    expect(notesState.asked).toEqual([{ tenantId: t, scopeId: notes, principal: subject }]);
    expect(crmState.asked).toEqual([]);
    expect(crm).toBeDefined();
    expect((await host.admin.dueDependentErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject)).toEqual([]);
  });

  it('keeps a dependent that does not answer as outstanding, and the scheduled pass reaches it later', async () => {
    const subject = dataSubjectId.parse(ulid());
    const notesState = { reachable: false, asked: [] as unknown[] };
    const receipt = await shred(apiWith(door(notesState), door({ reachable: true, asked: [] })), subject);

    expect(receipt.dependents).toEqual([
      {
        vertical: 'notes', scopeId: notes, outcome: 'outstanding', attempts: 1, error: 'the deployment did not answer',
        ownData: { outcome: 'owed', kind: 'door-down', reason: "door-down: waiting for the app's people door, which goes first: the deployment did not answer" },
      },
    ]);
    const owed = async () => (await host.admin.dueDependentErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject);
    expect(await owed()).toEqual([{ tenantId: t, subjectId: subject, vertical: 'notes', scopeId: notes, attempts: 1, nextAt: expect.any(String) }]);

    // The pass, as `apps/control-plane` runs it: still unreachable keeps it owed, reachable settles it.
    const pass = () =>
      retryOwedDependentErasures({
        admin: host.admin,
        actor: staff,
        now: '9999-01-01T00:00:00.000Z',
        erase: erasePersonAtScope({ admin: host.admin, actor: staff, deploymentOf: async () => door(notesState) }),
      });
    expect(await pass()).toMatchObject({ outstanding: 1 });
    expect(await owed()).toMatchObject([{ attempts: 2 }]);
    notesState.reachable = true;
    expect(await pass()).toMatchObject({ erased: 1 });
    expect(await owed()).toEqual([]);
    expect(notesState.asked).toHaveLength(3);
  });

  // K-63: a deployment with no door route is told from a door that answered it holds no one, so neither stays owed wrongly.
  // Every 404 is a missing door, a problem document too: the door's own 'no one here' is its 200 with zero counts.
  it.each<[string, number, string, 'missing' | 'done' | 'down']>([
    ['a 501 from a version that wires no door', 501, 'application/problem+json', 'missing'],
    ['a plain 404 from a deployment pushed before the route', 404, 'text/plain', 'missing'],
    ['a 404 problem document', 404, 'application/problem+json', 'missing'],
    ["the door's 200 with zero counts", 200, 'application/json', 'done'],
    ['a 503', 503, 'application/problem+json', 'down'],
  ])('reads %s', async (_name, status, type, read) => {
    const answering = { erasePerson: async () => {
      if (status === 200) return { logins: 0, seats: 0 };
      throw new ControlPlaneError(status, 'refused', undefined, { body: '', statusText: '', headers: new Headers({ 'content-type': type }) });
    } } as unknown as VerticalClient;
    const erase = erasePersonAtScope({ admin: host.admin, actor: staff, deploymentOf: async () => answering });
    const asked = erase({ tenantId: t, scopeId: notes }, dataSubjectId.parse(ulid()));
    if (read === 'done') await expect(asked).resolves.toEqual({ logins: 0, seats: 0 });
    else if (read === 'missing') await expect(asked).rejects.toThrow(/^door-missing: /);
    else await expect(asked).rejects.toThrow(/^refused$/);
  });

  it("moves the dependent scope's own erasure epoch after the rows, and a bump that fails leaves it owed until the retry bumps", async () => {
    const subject = dataSubjectId.parse(ulid());
    const notesState = { reachable: true, asked: [] as unknown[] };
    const before = await host.admin.scopeErasureEpoch(staff, t, notes);
    const todoBefore = await host.admin.scopeErasureEpoch(staff, t, todo);
    // The process dies between the rows changing and the bump: the first bump throws.
    let failBump = true;
    const admin = {
      getScopeRecord: host.admin.getScopeRecord.bind(host.admin),
      bumpScopeErasureEpoch: async (...a: Parameters<typeof host.admin.bumpScopeErasureEpoch>) => {
        if (failBump) { failBump = false; throw new Error('died before the bump'); }
        return host.admin.bumpScopeErasureEpoch(...a);
      },
    };
    const erase = erasePersonAtScope({ admin, actor: staff, deploymentOf: async () => door(notesState) });
    const receipt = await shred(apiWith(door(notesState), door({ reachable: true, asked: [] })), subject);
    // Through the route (the real admin) the dependent's epoch moved once, after its rows.
    expect(receipt.dependents).toMatchObject([{ outcome: 'erased' }]);
    expect(await host.admin.scopeErasureEpoch(staff, t, notes)).toBe(before + 1);
    expect(await host.admin.scopeErasureEpoch(staff, t, todo)).toBeGreaterThan(todoBefore);
    // The retry path: the rows were erased already (the door finds nothing) and it still bumps.
    await expect(erase({ tenantId: t, scopeId: notes }, subject)).rejects.toThrow('died before the bump');
    expect(await host.admin.scopeErasureEpoch(staff, t, notes)).toBe(before + 1);
    await erase({ tenantId: t, scopeId: notes }, subject);
    expect(await host.admin.scopeErasureEpoch(staff, t, notes)).toBe(before + 2);
  });

  it('records a dependent whose epoch bump failed as outstanding, and the next pass bumps it', async () => {
    const subject = dataSubjectId.parse(ulid());
    const state = { reachable: false, asked: [] as unknown[] };
    await shred(apiWith(door(state), door({ reachable: true, asked: [] })), subject);
    state.reachable = true;
    const before = await host.admin.scopeErasureEpoch(staff, t, notes);
    let failBump = true;
    const admin = {
      getScopeRecord: host.admin.getScopeRecord.bind(host.admin),
      bumpScopeErasureEpoch: async (...a: Parameters<typeof host.admin.bumpScopeErasureEpoch>) => {
        if (failBump) throw new Error('died before the bump');
        return host.admin.bumpScopeErasureEpoch(...a);
      },
    };
    const pass = () => retryOwedDependentErasures({
      admin: host.admin, actor: staff, now: '9999-01-01T00:00:00.000Z',
      erase: erasePersonAtScope({ admin, actor: staff, deploymentOf: async () => door(state) }),
    });
    expect(await pass()).toMatchObject({ outstanding: 1 });
    expect(await host.admin.scopeErasureEpoch(staff, t, notes)).toBe(before);
    failBump = false;
    expect(await pass()).toMatchObject({ erased: 1 });
    expect(await host.admin.scopeErasureEpoch(staff, t, notes)).toBe(before + 1);
  });

  it('owes a dependent nothing when the erasure is refused before anything is erased', async () => {
    const subject = dataSubjectId.parse(ulid());
    const notesState = { reachable: true, asked: [] as unknown[] };
    // A copy move in flight is one of the refusals that come after the dependents are found (412).
    const ref = `todo-copy-${ulid().toLowerCase()}`;
    const move = ulid();
    await host.admin.recordScopeScriptCopy(staff, t, todo, ref, move, { role: 'destination' });
    try {
      const res = await apiWith(door(notesState), door({ reachable: true, asked: [] })).request(
        `/tenants/${t}/scopes/${todo}/subjects/${subject}/shred`,
        { method: 'POST', headers: auth },
      );
      await expectOwed(res, 412);
    } finally {
      await host.admin.settleScopeScriptCopy(staff, t, todo, ref, move, 'done');
    }
    // Nothing held for the scheduled pass, which asks a dependent's door without checking the master erased.
    expect((await host.admin.dueDependentErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject)).toEqual([]);
    expect(notesState.asked).toEqual([]);
  });
});

describe('an erasure owed to a dependent survives a failure after the master erased (K-63)', () => {
  it('is held before the master erases, so a failed write of the outcomes leaves it owed for the pass', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cp-dependents-held-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(5)) });
    try {
      const staff = platformActorId.parse(ulid());
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `held-${t.toLowerCase()}`, name: 'Held' });
      for (const slug of ['todo', 'notes']) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const todo = scopeId.parse(ulid());
      const notes = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t, scopeId: todo, vertical: 'todo' });
      await host.provisionScope(staff, { tenantId: t, scopeId: notes, vertical: 'notes' });
      for (const s of [todo, notes]) await host.admin.activateScope(staff, t, s);
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: 'notes', version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: `notes-${id.toLowerCase()}`, manifestJson: JSON.stringify({ calls: ['todo'], people: { master: 'todo' } }),
      });
      await host.admin.admitVersion(staff, id).catch(() => undefined);
      await host.admin.bindScopeVersion(staff, t, notes, id);

      // The outcomes' write fails after the master erased and the door was asked.
      host.admin.recordDependentErasures = async () => {
        throw new Error('directory unavailable');
      };
      const notesDoor = { erasePerson: async () => { throw new Error('the deployment did not answer'); } } as unknown as VerticalClient;
      const api = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth(), verticals: { notes: notesDoor } });
      const subject = dataSubjectId.parse(ulid());
      const res = await api.request(`/tenants/${t}/scopes/${todo}/subjects/${subject}/shred`, {
        method: 'POST', headers: { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' },
      });
      // The master erased: the receipt, each dependent outstanding and held for its own pass.
      expect(res.status, await res.clone().text()).toBe(200);
      expect(((await res.json()) as SubjectShredReceipt).dependents).toMatchObject([{ vertical: 'notes', scopeId: notes, outcome: 'outstanding' }]);

      const owed = (await host.admin.dueDependentErasures!(staff, '9999-01-01T00:00:00.000Z', 100)).filter((o) => o.subjectId === subject);
      expect(owed).toEqual([{ tenantId: t, subjectId: subject, vertical: 'notes', scopeId: notes, attempts: 0, nextAt: expect.any(String) }]);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('finding dependents never drops a scope it cannot place (K-63)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const master = { id: scopeId.parse(ulid()), tenantId: t, vertical: 'todo' };
  const scope = (over: Record<string, unknown>) => ({ id: scopeId.parse(ulid()), tenantId: t, vertical: 'notes', status: 'active', ...over });
  /** The serving pointer names `notes-new`; `declaring` are the versions whose manifest takes its people from Todo. */
  const admin = (scopes: unknown[], declaring: readonly string[]) => ({
    listScopes: async () => scopes,
    getTenant: async () => undefined,
    verticalServing: async () => ({ ref: 'notes-new', versionId: 'v-new', doClasses: [], migrationTag: null }),
    listVersions: async () => [{ id: 'v-old' }, { id: 'v-new' }],
    versionManifest: async (_a: unknown, _s: string, id: string) =>
      JSON.stringify(declaring.includes(id) ? { people: { master: 'todo' } } : {}),
  }) as never;

  it('a scope served by a script that names no version is a dependent when any version of its app declared Todo', async () => {
    const stale = scope({ servingRef: 'notes-old', verticalVersionId: null });
    expect(await dependentsOf(admin([stale], ['v-old']), staff, master)).toEqual([{ vertical: 'notes', scopeId: stale.id }]);
  });

  it('and is not one when no version of its app ever did', async () => {
    expect(await dependentsOf(admin([scope({ servingRef: 'notes-old', verticalVersionId: null })], []), staff, master)).toEqual([]);
  });

  // K-63: every scope a link leads to, live or past, is either reached or named in notReached, whatever the order the
  // scopes are listed in. The master is todo. `notes@?` is a notes install whose running version cannot be read, judged by
  // every version notes ever declared; `@reaped` an uninstalled one, judged by its last version; `@gone` an uninstalled one
  // whose version is gone.
  type Node = { id: string; vertical: string; master?: string; kind?: 'unreadable' | 'reaped' | 'gone' };
  const graphs: { name: string; nodes: Node[]; notesVersions?: string[]; reached: string[]; notReached: string[] }[] = [
    {
      name: 'an uninstalled link a live install contradicts: the app behind it is named',
      nodes: [{ id: 'B0', vertical: 'notes', master: 'todo', kind: 'reaped' }, { id: 'B1', vertical: 'notes', master: 'zed' }, { id: 'C', vertical: 'board', master: 'notes' }],
      reached: [], notReached: ['C'],
    },
    {
      name: 'an uninstalled link no live install contradicts: followed',
      nodes: [{ id: 'B0', vertical: 'notes', master: 'todo', kind: 'reaped' }, { id: 'C', vertical: 'board', master: 'notes' }],
      reached: ['C'], notReached: [],
    },
    {
      name: 'a direct dependent judged by its past, contradicted: not reached, and named with the app behind it',
      nodes: [{ id: 'S', vertical: 'notes', kind: 'unreadable' }, { id: 'L', vertical: 'notes', master: 'zed' }, { id: 'X', vertical: 'board', master: 'notes' }],
      notesVersions: ['todo'], reached: [], notReached: ['S', 'X'],
    },
    {
      name: 'a direct dependent judged by its past, uncontradicted: reached, and the app behind it too',
      nodes: [{ id: 'S', vertical: 'notes', kind: 'unreadable' }, { id: 'X', vertical: 'board', master: 'notes' }],
      notesVersions: ['todo'], reached: ['S', 'X'], notReached: [],
    },
    {
      name: 'a contradicted direct dependent whose app another link walks: the app behind it reached',
      nodes: [{ id: 'S', vertical: 'notes', kind: 'unreadable' }, { id: 'L', vertical: 'notes', master: 'todo' }, { id: 'L2', vertical: 'notes', master: 'zed' }, { id: 'X', vertical: 'board', master: 'notes' }],
      notesVersions: ['todo'], reached: ['L', 'X'], notReached: ['S'],
    },
    {
      name: 'a past scope whose versions name two chain apps, one link holding: reached',
      nodes: [{ id: 'A', vertical: 'tock', master: 'todo' }, { id: 'C', vertical: 'board', master: 'todo' }, { id: 'S', vertical: 'notes', kind: 'unreadable' }, { id: 'L', vertical: 'notes', master: 'board' }],
      notesVersions: ['tock', 'board'], reached: ['A', 'C', 'S', 'L'], notReached: [],
    },
    {
      name: 'a past scope below the master whose only link is contradicted: named',
      nodes: [{ id: 'A', vertical: 'tock', master: 'todo' }, { id: 'S', vertical: 'notes', kind: 'unreadable' }, { id: 'L', vertical: 'notes', master: 'zed' }],
      notesVersions: ['tock'], reached: ['A'], notReached: ['S'],
    },
    {
      name: 'a contradicted uninstalled link while another live install still names the chain app: nothing named',
      nodes: [{ id: 'A', vertical: 'tock', master: 'todo' }, { id: 'R', vertical: 'notes', master: 'tock', kind: 'reaped' }, { id: 'L1', vertical: 'notes', master: 'tock' }, { id: 'L2', vertical: 'notes', master: 'zed' }, { id: 'X', vertical: 'board', master: 'notes' }],
      reached: ['A', 'L1', 'X'], notReached: [],
    },
    {
      name: 'an uninstalled link whose version is gone: each app behind it is named, and the other dependents are reached',
      nodes: [{ id: 'A', vertical: 'tock', master: 'todo' }, { id: 'R', vertical: 'notes', kind: 'gone' }, { id: 'X', vertical: 'board', master: 'notes' }, { id: 'Y', vertical: 'ticket0', master: 'board' }],
      reached: ['A'], notReached: ['X', 'Y'],
    },
    {
      name: 'two uninstalled links whose versions are gone: the app behind each is named',
      nodes: [{ id: 'R1', vertical: 'notes', kind: 'gone' }, { id: 'R2', vertical: 'shelf', kind: 'gone' }, { id: 'X', vertical: 'board', master: 'notes' }, { id: 'Y', vertical: 'ticket0', master: 'shelf' }],
      reached: [], notReached: ['X', 'Y'],
    },
    {
      name: 'an uninstalled link whose version is gone and that no live app names: nothing to say',
      nodes: [{ id: 'A', vertical: 'tock', master: 'todo' }, { id: 'R', vertical: 'notes', kind: 'gone' }, { id: 'X', vertical: 'board', master: 'zed' }],
      reached: ['A'], notReached: [],
    },
    {
      name: 'a version gone, and a live install of an app by the same name taking its people from the master: the app behind is reached',
      nodes: [{ id: 'R', vertical: 'notes', kind: 'gone' }, { id: 'L', vertical: 'notes', master: 'todo' }, { id: 'X', vertical: 'board', master: 'notes' }],
      reached: ['L', 'X'], notReached: [],
    },
    {
      name: 'a version gone, and a live install of an app by the same name taking its people from elsewhere: the app behind is named',
      nodes: [{ id: 'R', vertical: 'notes', kind: 'gone' }, { id: 'L', vertical: 'notes', master: 'zed' }, { id: 'X', vertical: 'board', master: 'notes' }],
      reached: [], notReached: ['X'],
    },
  ];
  const orders = <T,>(items: T[]): T[][] =>
    items.length <= 1 ? [items] : items.flatMap((item, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
  it.each(graphs)('reaches or names every linked scope, in any order: $name', async ({ nodes, notesVersions, reached, notReached: named }) => {
    const ids = new Map(nodes.map((n) => [n.id, scopeId.parse(ulid())]));
    const scopes = nodes.map((n) => scope({
      id: ids.get(n.id), vertical: n.vertical,
      ...(n.kind === 'unreadable' ? { servingRef: `${n.vertical}-old`, verticalVersionId: null } : { servingRef: null, verticalVersionId: `v-${n.id}` }),
      ...(n.kind === 'reaped' || n.kind === 'gone' ? { status: 'reaped' } : {}),
    }));
    const masterOf = new Map<string, string | undefined>(nodes.map((n) => [`v-${n.id}`, n.master]));
    (notesVersions ?? []).forEach((m, i) => masterOf.set(`p-${i}`, m));
    const directory = (listed: unknown[]) => ({
      listScopes: async () => listed,
      getTenant: async () => undefined,
      verticalServing: async (_a: unknown, vertical: string) => ({ ref: `${vertical}-new`, versionId: 'none', doClasses: [], migrationTag: null }),
      listVersions: async (_a: unknown, vertical: string) => (vertical === 'notes' ? (notesVersions ?? []).map((_m, i) => ({ id: `p-${i}` })) : []),
      versionManifest: async (_a: unknown, _s: string, id: string) => {
        if (nodes.some((n) => n.kind === 'gone' && id === `v-${n.id}`)) throw substratError('not_found', `unknown version ${id}`);
        return JSON.stringify(masterOf.get(id) ? { people: { master: masterOf.get(id) } } : {});
      },
    }) as never;
    const name = (id: string) => [...ids].find(([, v]) => v === id)![0];
    for (const listed of orders(scopes)) {
      const out: DependentNotReached[] = [];
      const found = await dependentsOf(directory(listed), staff, master, out);
      expect(found.map((d) => name(d.scopeId)).sort()).toEqual([...reached].sort());
      expect(out.map((d) => name(d.scopeId)).sort()).toEqual([...named].sort());
    }
  });

  it.each([
    ["an uninstalled install's version that could not be read for another reason", 'reaped', 'unavailable', { code: 'unavailable' }],
    ["a live install's version that is gone: the install may hold the person", 'active', 'not_found', { status: 404, message: expect.stringContaining('is not on record') }],
  ] as const)('still refuses whole on %s', async (_name, status, code, refusal) => {
    const directory = {
      listScopes: async () => [scope({ status, servingRef: null, verticalVersionId: 'v' })],
      getTenant: async () => undefined,
      versionManifest: async () => { throw substratError(code, 'the read failed'); },
    } as never;
    await expect(dependentsOf(directory, staff, master, [])).rejects.toMatchObject(refusal);
  });

  it('names, in each reason, the install whose past link the chain reaches it only through', async () => {
    // todo → an uninstalled notes → board → ticket0, while the live notes takes its people from zed.
    const [b0, b1, c, d] = [0, 1, 2, 3].map(() => scopeId.parse(ulid()));
    const scopes = [
      scope({ id: b0, vertical: 'notes', status: 'reaped', servingRef: null, verticalVersionId: 'v-b0' }),
      scope({ id: b1, vertical: 'notes', servingRef: null, verticalVersionId: 'v-b1' }),
      scope({ id: c, vertical: 'board', servingRef: null, verticalVersionId: 'v-c' }),
      scope({ id: d, vertical: 'ticket0', servingRef: null, verticalVersionId: 'v-d' }),
    ];
    const masterOf: Record<string, string> = { 'v-b0': 'todo', 'v-b1': 'zed', 'v-c': 'notes', 'v-d': 'board' };
    const out: DependentNotReached[] = [];
    await dependentsOf({
      listScopes: async () => scopes,
      getTenant: async () => undefined,
      verticalServing: async (_a: unknown, vertical: string) => ({ ref: `${vertical}-new`, versionId: 'none', doClasses: [], migrationTag: null }),
      listVersions: async () => [],
      versionManifest: async (_a: unknown, _s: string, id: string) => JSON.stringify(masterOf[id] ? { people: { master: masterOf[id] } } : {}),
    } as never, staff, master, out);
    expect(out.map((l) => l.scopeId).sort()).toEqual([c, d].sort());
    for (const line of out) {
      expect(line.reason).toContain(`a past link of notes (scope ${b0}:`);
      expect(line.reason).toContain('a live install of notes takes them from zed');
      expect(line.reason).not.toContain('a live install of board');
    }
  });

  it('skips a scope never bound to a version: no door has run there', async () => {
    expect(await dependentsOf(admin([scope({ servingRef: null, verticalVersionId: null })], ['v-old', 'v-new']), staff, master)).toEqual([]);
  });
});
