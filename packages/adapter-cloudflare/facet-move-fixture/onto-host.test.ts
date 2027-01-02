/**
 * An app that has data, onto the platform's own host (scope-facets.md §7 and §9): installed in the object form,
 * its scopes moved into facets, its script turned so `SCOPE` binds the supervisor class, and then the version
 * whose main module is the platform's host. Everything the app holds is there after each step.
 */
import { principalId, PROVISION_CHILD_KIND, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { deployment, OWNER, releases, type Release, type Version } from './harness.js';

let built: { of: Record<Version, Release>; remove(): void };
let stop: (() => Promise<void>) | undefined;
beforeAll(async () => {
  built = await releases(['a', 'b2', 'h']);
}, 240_000);
afterAll(async () => {
  await stop?.();
  built?.remove();
});

it('keeps its rows, file, schedule, sign-in and child, and begins new scopes, once it runs on the platform host', async () => {
  const at = { tenant: tenantId.parse(ulid()), scope: scopeId.parse(ulid()) };
  const owner = principalId.parse(ulid());
  const on = await deployment(built.of.a, at);
  stop = on.stop;
  const ok = async <T>(answer: Promise<Response>, status = 200): Promise<T> => {
    const res = await answer;
    const text = await res.text();
    expect(res.status, text).toBe(status);
    return JSON.parse(text) as T;
  };
  await ok(on.platform('/internal/provision', { tenantId: at.tenant, scopeId: at.scope, owner, ownerEmail: OWNER.email }), 201);
  await ok(on.platform('/internal/configure', { tenantId: at.tenant, scopeId: at.scope, entries: [{ key: 'substrat:auth', value: JSON.stringify(on.issuer) }] }));
  const cookie = await on.signIn();
  const state = () => ok<{ release: string; notes: number; fingerprint: string; beats: number }>(on.app('/api/state', { cookie }));
  const addNote = (text: string) => ok<{ id: string }>(on.app('/api/notes', { method: 'POST', cookie, body: JSON.stringify({ text }) }));
  const note = await addNote('from before the move');
  const file = await ok<{ id: string }>(on.app(`/api/notes/${note.id}/file`, { method: 'POST', cookie, body: 'the bytes' }), 201);
  await on.sweep();
  await ok(on.app('/api/children', { method: 'POST', cookie, body: JSON.stringify({ slug: 'desk-1' }) }));
  const asked = (await ok<{ id: string; kind: string; payload: object }[]>(on.platform(`/internal/platform-requests?tenantId=${at.tenant}&scopeId=${at.scope}`))).find((r) => r.kind === PROVISION_CHILD_KIND)!;
  const child = scopeId.parse(ulid());
  await ok(on.platform('/internal/provision', { ...asked.payload, tenantId: at.tenant, scopeId: child, parentScopeId: at.scope, childOf: at.scope }), 201);
  await ok(on.platform('/internal/platform-requests/settle', { tenantId: at.tenant, scopeId: at.scope, id: asked.id, status: 'done', result: { scopeId: child } }));
  await ok(on.app(`/api/children/${child}/notes`, { method: 'POST', cookie, body: JSON.stringify({ text: 'in the child' }) }));
  const childState = () => ok<{ notes: number; fingerprint: string }>(on.app(`/api/children/${child}/state`, { cookie }));
  const [before, childBefore] = [await state(), await childState()];
  expect([before.notes, before.beats, childBefore.notes]).toEqual([1, 1, 1]);

  const whole = async (release: string, notes = 1, fingerprint = before.fingerprint, beats = before.beats) => {
    expect(await state()).toMatchObject({ release, notes, fingerprint, beats });
    expect(await childState()).toMatchObject({ notes: 1, fingerprint: childBefore.fingerprint });
    expect(await ok(on.app('/api/me', { cookie }))).toMatchObject({ principal: owner, email: OWNER.email });
    const res = await on.app(`/api/attachments/${file.id}`, { cookie });
    expect([res.status, await res.text()]).toEqual([200, 'the bytes']);
  };

  await on.promote(built.of.b2);
  for (const scope of [child, at.scope]) {
    await ok(on.platform('/internal/facet-move', { scopeId: scope }));
    await vi.waitFor(async () => expect(await ok(on.platform(`/internal/facet-move?scopeId=${scope}`))).toMatchObject({ class: 'supervised', registration: null }), { timeout: 20_000, interval: 100 });
  }
  await whole('b2');

  // Turned, by the version with both forms; then the host in its place.
  await on.promote({ ...built.of.b2, turned: true });
  await whole('b2');
  const signIn = Object.keys(on.stores('IdentityDO'));
  const left = on.stores('ScopeDO');
  await on.promote({ ...built.of.h, turned: true });
  await whole('b2');
  // An object a scope was moved out of, woken late: no facet of it, nothing written, its record as it was.
  const woken = [await on.wakeOld(child), await on.wakeOld(at.scope)];
  expect(on.stores('ScopeDO')).toEqual(left);
  expect(woken).toEqual([expect.stringContaining('were moved out of this class'), expect.stringContaining('were moved out of this class')]);
  expect(Object.keys(on.stores('IdentityDO'))).toEqual(signIn);
  await addNote('written on the host');
  const after = await state();
  expect(after.notes).toBe(2);
  // Work that is due runs there too: the schedule's last run is put back in a dump, and restored.
  const tables = await ok<{ name: string; columns: string[]; rows: unknown[][] }[]>(on.platform(`/internal/export?scopeId=${at.scope}`));
  const schedules = tables.find((t) => t.name === '_substrat_schedule_state')!;
  for (const row of schedules.rows) row[schedules.columns.indexOf('last_run_at')] = '2026-01-01T00:00:00.000Z';
  await ok(on.platform('/internal/restore', { tenantId: at.tenant, scopeId: at.scope, tables }));
  await on.sweep();
  expect(await state()).toMatchObject({ notes: 2, fingerprint: after.fingerprint, beats: 2 });
  // A new install begins in a facet of the same class, which the version with both forms finds again.
  const born = scopeId.parse(ulid());
  await ok(on.platform('/internal/provision', { tenantId: at.tenant, scopeId: born, owner: principalId.parse(ulid()) }), 201);
  await on.promote({ ...built.of.b2, turned: true });
  expect(await ok(on.platform(`/internal/facet-move?scopeId=${born}`))).toMatchObject({ class: 'supervised' });
  expect(await state()).toMatchObject({ notes: 2, fingerprint: after.fingerprint });
  // And its binding back: what each old object kept is what sends the scope's calls to its facet again.
  await on.promote(built.of.b2);
  await whole('b2', 2, after.fingerprint, 2);
  // Three release builds and seven starts of the script: over the 2 s a workerd test is given.
}, 120_000);
