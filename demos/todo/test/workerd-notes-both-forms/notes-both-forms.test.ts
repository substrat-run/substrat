/**
 * #3466: an install of Notes from before its entry ran both scope classes still starts, as the object it is,
 * keeps its rows and takes a write, while a new install starts in a facet (`vitest.notes-both-forms.config.ts`).
 */
import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { MODULES, permissions } from 'notes-provision';
import { expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';

const e = env as unknown as { SCOPE: DurableObjectNamespace; SCOPE_SUPERVISED: DurableObjectNamespace; PLATFORM_SECRET: string };
const host = new CloudflareScopeHost({ scope: e.SCOPE, supervisedScope: e.SCOPE_SUPERVISED, permissions });
for (const m of MODULES) host.registerModule(m);

const at = () => ({ t: tenantId.parse(ulid()), s: scopeId.parse(ulid()), owner: principalId.parse(ulid()) });
type At = ReturnType<typeof at>;
const provision = async (app: string, { t, s, owner }: At) => {
  const res = await SELF.fetch(`https://${app}/internal/provision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-substrat-platform': e.PLATFORM_SECRET },
    body: JSON.stringify({ tenantId: t, scopeId: s, owner }),
  });
  expect(res.status).toBe(201);
};
const add = async ({ t, s, owner }: At, text: string) => (await host.getScope(owner, t, s)).invoke('notes/add-note', { text });
const texts = async ({ t, s, owner }: At) =>
  (await (await host.getScope(owner, t, s)).invoke<{ entries: { text: string }[] }>('notes/list-notes', {})).entries.map((n) => n.text).sort();
const notesTables = (ns: DurableObjectNamespace, { s }: At) =>
  runInDurableObject(ns.get(ns.idFromName(s)), (_i, state) => state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE name LIKE 'notes_%'`).toArray().length);

it('starts an install from before the second class as the object it is, and a new one in a facet', async () => {
  const [old, fresh] = [at(), at()];
  await provision('before.test', old);
  await add(old, 'before');
  // The release that brings the second class restarts the object: what follows is its first start under it.
  await runInDurableObject(e.SCOPE.get(e.SCOPE.idFromName(old.s)), (_i, state) => state.abort('both forms: release')).catch(() => undefined);

  for (const scope of [old, fresh]) await provision('notes.test', scope);
  expect([await host.scopeClassLocal(old.s), await host.scopeClassLocal(fresh.s)]).toEqual(['object', 'supervised']);
  for (const scope of [old, fresh]) await add(scope, 'after');
  expect([await texts(old), await texts(fresh)]).toEqual([['after', 'before'], ['after']]);
  expect(await notesTables(e.SCOPE, old)).toBeGreaterThan(0);
  // The new install's rows are the facet's: neither of its objects holds one of Notes' tables.
  expect([await notesTables(e.SCOPE_SUPERVISED, old), await notesTables(e.SCOPE, fresh), await notesTables(e.SCOPE_SUPERVISED, fresh)]).toEqual([0, 0, 0]);
});
