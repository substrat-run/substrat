/**
 * #3535 (D-84): Notes as a plugin's scope whose host, supervisor and facet come from two releases
 * (`vitest.plugin-releases.config.ts`): `floor` is the published release it names, `now` this checkout.
 *
 * What it holds, for every pair a plugin inside a host would meet:
 *   - a person seated nowhere is admitted for one call through the contract the host is bound for, and
 *     is refused with no role, outside the contract, and through a host that is not bound;
 *   - the platform's own calls answer: provision again, read and erase a subject, export, restore, delete;
 *   - a scope that holds rows keeps them when its facet moves to the other release, and when it moves back.
 * And Notes runs in Todo's own script, under the class a plugin's scopes run in and Todo's own scope host, which
 * holds none of Notes' modules (what that class withholds is the adapter's `scope-facets/plugin-scope.test.ts`).
 *
 * Not held here: a wake, a live read, a call the control plane signs, and anything on the edge.
 */
import { env } from 'cloudflare:test';
import { facetOf, MODULES, NOTEPAD_CONTRACT, permissions, ROLES, sides, TODO_MODULES, todoPermissions } from 'plugin-releases';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { scopeNotHeldRefusal, ulid, type ScopeDelegation } from '@substrat-run/kernel';

type Release = 'now' | 'floor';
const e = env as unknown as Record<`SUPERVISOR_${Release}`, DurableObjectNamespace>;

/** A fresh plugin scope bound to a host's home scope, and a person the plugin has never seated. */
async function pluginScope(at: { host: Release; supervisor: Release; facet: Release }) {
  const host = new sides[at.host].CloudflareScopeHost({ scope: e[`SUPERVISOR_${at.supervisor}`], permissions });
  for (const m of MODULES) host.registerModule(m);
  const [t, s, home] = [tenantId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
  const [owner, person] = [principalId.parse(ulid()), principalId.parse(ulid())];
  facetOf.set(s, at.facet);
  const provision = () =>
    host.provisionScopeLocal({
      tenantId: t,
      scopeId: s,
      owner,
      roles: ROLES,
      ownerRoleKey: 'writer',
      contractBindings: [{ callerScopeId: home, vertical: 'todo', contracts: [NOTEPAD_CONTRACT], person: [NOTEPAD_CONTRACT] }],
    });
  await provision();
  const invoke = async (operation: string, input: unknown, over: Partial<ScopeDelegation> = {}) => {
    const delegation: ScopeDelegation = {
      actor: 'todo',
      scope: ['note:read', 'note:write', 'item-note:read'],
      via: { vertical: 'todo', scope: home },
      roles: ['writer'],
      ...over,
    };
    return (await host.getScope(person, t, s, { delegation })).invoke(operation, input);
  };
  const texts = async () => ((await invoke('notes/list-notes', {})) as { entries: { text: string }[] }).entries.map((n) => n.text).sort();
  /** The supervisor's release and the facet's, as each written event carries them. */
  const ranUnder = async () => {
    const out = (await host.exportScopeLocal(s)).find((table) => table.name === '_substrat_outbox')!;
    return out.rows.map((row) => row[out.columns.indexOf('version')]);
  };
  return { host, t, s, person, provision, invoke, texts, ranUnder };
}

const PAIRS: { host: Release; supervisor: Release; facet: Release }[] = [
  // The plugin is the oldest of the three.
  { host: 'now', supervisor: 'now', facet: 'floor' },
  // The host app is: the platform's supervisor and the plugin were released since.
  { host: 'floor', supervisor: 'now', facet: 'now' },
  // Both apps are.
  { host: 'floor', supervisor: 'now', facet: 'floor' },
  // A plugin newer than all it runs on.
  { host: 'floor', supervisor: 'floor', facet: 'now' },
];

describe.each(PAIRS)('host $host, supervisor $supervisor, facet $facet', (at) => {
  it('admits the person the bound host speaks for, and nobody else', async () => {
    const { person, invoke, texts, ranUnder } = await pluginScope(at);
    await expect(invoke('notes/add-note', { text: 'hello' })).resolves.toMatchObject({ author_id: person });
    expect(await texts()).toEqual(['hello']);
    expect(sides.floor.RELEASE).not.toBe(sides.now.RELEASE);
    expect((await ranUnder()).at(-1)).toBe(`${sides[at.supervisor].RELEASE} ${sides[at.facet].RELEASE}`);
    await expect(invoke('notes/list-notes', {}, { roles: [] })).rejects.toThrow(/permission denied: note:read/);
    await expect(invoke('notes/add-item-note', { itemId: ulid(), listId: ulid(), text: 'x' })).rejects.toThrow(/permission denied: item-note:write/);
    const stranger = { via: { vertical: 'todo', scope: scopeId.parse(ulid()) } };
    await expect(invoke('notes/list-notes', {}, stranger)).rejects.toThrow(/not a declared peer/);
  });

  it("answers the platform's own calls, and a restore brings the rows back", async () => {
    const { host, t, s, person, provision, invoke, texts } = await pluginScope(at);
    await invoke('notes/add-note', { text: 'kept' });
    await provision();
    expect(await texts()).toEqual(['kept']);
    expect(await host.readSubjectLocal(s, person)).toBeDefined();
    const page = await host.exportScopePageLocal(s, null);
    expect(page.tables.map((table) => table.name)).toContain('notes_notes');
    const dump = await host.exportScopeLocal(s);
    await invoke('notes/add-note', { text: 'after the copy' });
    await host.restoreScopeLocal(s, dump);
    // A load drops the host's binding, whatever the releases: the directory holds it, and a provision writes it again.
    await expect(texts()).rejects.toThrow(/not a declared peer/);
    await provision();
    expect(await texts()).toEqual(['kept']);
    expect(await host.redactSubjectLocal(s, person)).toBeDefined();
    expect((await host.introspectScopeTables(s)).map((table) => table.name)).toContain('notes_notes');
    await host.deleteScopeLocal(s, t);
    await expect(host.introspectScopeTables(s)).rejects.toThrow(scopeNotHeldRefusal(s));
  });
});

describe.each(['now', 'floor'] as const)('a scope that holds rows, its host from %s', (release) => {
  it('keeps them when its facet moves to the other release and back', async () => {
    const { s, invoke, texts, ranUnder } = await pluginScope({ host: release, supervisor: 'now', facet: 'floor' });
    await invoke('notes/add-note', { text: '1 floor' });
    facetOf.set(s, 'now');
    await invoke('notes/add-note', { text: '2 now' });
    facetOf.set(s, 'floor');
    await invoke('notes/add-note', { text: '3 floor again' });
    expect(await texts()).toEqual(['1 floor', '2 now', '3 floor again']);
    const [n, f] = [sides.now.RELEASE, sides.floor.RELEASE];
    expect((await ranUnder()).slice(-3)).toEqual([`${n} ${f}`, `${n} ${n}`, `${n} ${f}`]);
  });
});

describe("Notes inside Todo's own script", () => {
  const script = env as unknown as { TODO_SCOPE: DurableObjectNamespace; PLUGIN_SCOPE: DurableObjectNamespace; FACET_now: string; FACET_floor: string };
  const carry = (release: Release) => {
    (globalThis as Record<symbol, unknown>)[Symbol.for('substrat.plugins')] = {
      'notes@1': { version: sides[release].RELEASE, digest: release, protocol: 1, text: script[`FACET_${release}`] },
    };
  };

  it('is opened for the person Todo speaks for and nobody else, through a copy, a restore and an update', async () => {
    const todo = new sides.now.CloudflareScopeHost({ scope: script.TODO_SCOPE, pluginScope: script.PLUGIN_SCOPE, permissions: todoPermissions });
    for (const m of TODO_MODULES) todo.registerModule(m);
    const host = todo.forPlugin('notes@1');
    const [t, s, home] = [tenantId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
    const [owner, person] = [principalId.parse(ulid()), principalId.parse(ulid())];
    const provision = (existing?: true) =>
      host.provisionScopeLocal({
        ...(existing ? { existing } : {}),
        tenantId: t,
        scopeId: s,
        owner,
        roles: ROLES,
        ownerRoleKey: 'writer',
        contractBindings: [{ callerScopeId: home, vertical: 'todo', contracts: [NOTEPAD_CONTRACT], person: [NOTEPAD_CONTRACT] }],
      });
    const invoke = async (operation: string, input: unknown, scope = home) =>
      (
        await host.getScope(person, t, s, {
          delegation: { actor: 'todo', scope: ['note:read', 'note:write'], via: { vertical: 'todo', scope }, roles: ['writer'] },
        })
      ).invoke(operation, input);
    carry('floor');
    await provision();
    await expect(invoke('notes/add-note', { text: 'hello' })).resolves.toMatchObject({ author_id: person });
    await expect(invoke('notes/list-notes', {}, scopeId.parse(ulid()))).rejects.toThrow(/not a declared peer/);
    const copy = await host.exportScopeLocal(s);
    await invoke('notes/add-note', { text: 'after the copy' });
    await host.restoreScopeLocal(s, copy);
    await provision(true);
    carry('now');
    await expect(invoke('notes/list-notes', {})).resolves.toMatchObject({ entries: [{ text: 'hello' }] });
    await invoke('notes/add-note', { text: 'updated' });
    const out = (await host.exportScopeLocal(s)).find((table) => table.name === '_substrat_outbox')!;
    const versions = out.rows.map((row) => row[out.columns.indexOf('version')]);
    expect([versions[0], versions.at(-1)]).toEqual([sides.floor.RELEASE, sides.now.RELEASE]);
  });
});
