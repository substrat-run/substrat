/**
 * Track B (scope-facets.md §7): the host of an app whose entry is written by hand and ships both scope
 * forms, as the documentation spells it (`supervisedScopesFrom`), over the fixture's two classes. Beside
 * them stands a data class of the app's own, which no door of a move reads or writes.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost, supervisedScopesFrom } from '../src/index.js';
import { count, e, existingScope, invoke, owner } from './move-fixture.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';

const hostFor = (env: { SCOPE: DurableObjectNamespace }) => {
  const host = new CloudflareScopeHost({ scope: env.SCOPE, permissions, ...supervisedScopesFrom(env) });
  for (const m of MODULES) host.registerModule(m);
  return host;
};
const app = hostFor({ SCOPE: e.OBJECT_SCOPE, SCOPE_SUPERVISED: e.SCOPE } as { SCOPE: DurableObjectNamespace });
/** The app's own class: a plain object with a table of its own, in the same script. */
const own = (env as unknown as { SCRATCH: DurableObjectNamespace }).SCRATCH;

describe('an entry written by hand that ships both scope forms', () => {
  it('serves a scope with rows before, in and after a facet, and its own class the same throughout', async () => {
    const { t, s } = await existingScope();
    const calls = own.get(own.idFromName(s));
    await runInDurableObject(calls, (_i, state) => void state.storage.sql.exec("CREATE TABLE calls (id TEXT); INSERT INTO calls VALUES ('kept')"));
    const ownRows = () => runInDurableObject(calls, (_i, state) => state.storage.sql.exec('SELECT id FROM calls').toArray());
    const before = await count(app, t, s);

    expect(await app.scopeClassLocal(s)).toBe('object');
    expect(await ownRows()).toEqual([{ id: 'kept' }]);

    await app.moveScopeIntoFacetLocal(s);
    expect(await app.scopeClassLocal(s)).toBe('supervised');
    expect(await count(app, t, s)).toEqual(before);
    await invoke(app, t, s, 'facets/touch', { noteId: 'written-in-the-facet' });
    const inFacet = await count(app, t, s);
    expect(inFacet).not.toEqual(before);
    expect(await ownRows()).toEqual([{ id: 'kept' }]);

    await app.rollbackScopeFromFacetLocal(s);
    expect(await app.scopeClassLocal(s)).toBe('object');
    expect(await count(app, t, s)).toEqual(inFacet);
    expect(await ownRows()).toEqual([{ id: 'kept' }]);
  });

  it('starts a new scope in a facet with the class bound, and as an object without it', async () => {
    const start = async (host: CloudflareScopeHost) => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
      return host.scopeClassLocal(s);
    };
    expect(await start(app)).toBe('supervised');
    expect(supervisedScopesFrom({ SCOPE: e.OBJECT_SCOPE })).toEqual({});
    expect(await start(hostFor({ SCOPE: e.OBJECT_SCOPE }))).toBe('object');
  });
});
