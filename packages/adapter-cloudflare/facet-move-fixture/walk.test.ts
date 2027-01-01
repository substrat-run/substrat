/**
 * `examples/facet-move/RUNBOOK.md`, as far as local workerd can run it: the fixture's own releases on one
 * deployment, promoted in the runbook's order, its data moved into a facet, back and in again.
 *
 * What it does not show is listed in the runbook: the control plane's half (the promote, its review and its
 * refusal of `c`), a rewind, and how long any of it takes.
 */
import { principalId, scopeId, SUPERVISED_SCOPE_CLASS, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deployment, OWNER, releases, type Release, type Version } from './harness.js';

let built: { of: Record<Version, Release>; remove(): void };
// Four releases, each a whole wrangler build.
beforeAll(async () => {
  built = await releases();
}, 240_000);
afterAll(() => built?.remove());

interface State {
  release: string;
  notes: number;
  fingerprint: string;
  beats: number;
  stamped: boolean;
}

describe('examples/facet-move', () => {
  it("carries the supervisor's class in b and b2 alone, which is what the control plane judges a promote of c by", () => {
    const carries = (v: Version) => built.of[v].manifest.doClasses.includes(SUPERVISED_SCOPE_CLASS);
    expect({ a: carries('a'), b: carries('b'), b2: carries('b2'), c: carries('c') }).toEqual({ a: false, b: true, b2: true, c: false });
  });

  // One test, because each step stands on the one before, as the runbook's do.
  it('keeps its rows, file, schedule and sign-in through a move, a rollback, a second move, a restore and a migration', async () => {
    const at = { tenant: tenantId.parse(ulid()), scope: scopeId.parse(ulid()) };
    const owner = principalId.parse(ulid());
    const on = await deployment(built.of.a, at);
    onStop = on.stop;
    const ok = async <T>(answer: Promise<Response>, status = 200): Promise<T> => {
      const res = await answer;
      const text = await res.text();
      expect(res.status, text).toBe(status);
      return JSON.parse(text) as T;
    };

    // Install on a, and fill.
    await ok(on.platform('/internal/provision', { tenantId: at.tenant, scopeId: at.scope, owner, ownerEmail: OWNER.email }), 201);
    await ok(on.platform('/internal/configure', { tenantId: at.tenant, scopeId: at.scope, entries: [{ key: 'substrat:auth', value: JSON.stringify(on.issuer) }] }));
    const cookie = await on.signIn();
    const state = () => ok<State>(on.app('/api/state', { cookie }));
    const addNote = (text: string) => ok<{ id: string }>(on.app('/api/notes', { method: 'POST', cookie, body: JSON.stringify({ text }) }));
    const note = await addNote('first');
    await addNote('second');
    const file = await ok<{ id: string }>(on.app(`/api/notes/${note.id}/file`, { method: 'POST', cookie, body: 'the bytes of the file' }), 201);
    await on.sweep();
    const filled = await state();
    expect(filled).toMatchObject({ release: 'a', notes: 2, beats: 1, stamped: false });

    /** The same person, still signed in by the cookie they got on a, reading the same file. */
    const sameAsEver = async () => {
      expect(await ok(on.app('/api/me', { cookie }))).toMatchObject({ principal: owner, email: OWNER.email });
      const res = await on.app(`/api/attachments/${file.id}`, { cookie });
      expect([res.status, await res.text()]).toEqual([200, 'the bytes of the file']);
    };
    const standing = () => ok<{ class: string; registration: unknown; progress?: unknown }>(on.platform(`/internal/facet-move?scopeId=${at.scope}`));
    /** Register a move and let the scope's own alarm run it, as the platform does. */
    const move = async () => {
      await ok(on.platform('/internal/facet-move', { scopeId: at.scope }));
      await vi.waitFor(async () => expect(await standing()).toMatchObject({ class: 'supervised', registration: null }), { timeout: 20_000, interval: 100 });
    };
    await sameAsEver();

    // Promote b: nothing moves by itself.
    await on.promote(built.of.b);
    expect(await standing()).toMatchObject({ class: 'object', registration: null });
    expect(await state()).toEqual({ ...filled, release: 'b' });

    // Move, read, write.
    await move();
    expect(await state()).toEqual({ ...filled, release: 'b' });
    await sameAsEver();
    await addNote('written in the facet');
    const inFacet = await state();
    expect(inFacet.notes).toBe(3);

    // Roll back: what was written in the facet comes along.
    expect(await ok(on.platform('/internal/facet-rollback', { scopeId: at.scope, tenantId: at.tenant }))).toMatchObject({ class: 'object' });
    expect(await standing()).toMatchObject({ class: 'object', registration: null });
    expect(await state()).toEqual(inFacet);
    await sameAsEver();
    await addNote('written after the rollback');
    const back = await state();

    // Move again.
    await move();
    expect(await state()).toEqual(back);
    await sameAsEver();

    // Export, write one more note, restore: the note is gone again. The schedule's last run is put an hour
    // back in the dump, so it is due and its next pass shows it running in the facet, without a wait.
    const tables = await ok<{ name: string; columns: string[]; rows: unknown[][] }[]>(on.platform(`/internal/export?scopeId=${at.scope}`));
    const schedules = tables.find((t) => t.name === '_substrat_schedule_state')!;
    const lastRun = schedules.columns.indexOf('last_run_at');
    for (const row of schedules.rows) row[lastRun] = new Date(Date.parse(String(row[lastRun])) - 3_600_000).toISOString();
    await addNote('not in the export');
    await ok(on.platform('/internal/restore', { tenantId: at.tenant, scopeId: at.scope, tables }));
    expect(await state()).toMatchObject({ notes: back.notes, fingerprint: back.fingerprint });
    await on.sweep();
    const restored = await state();
    expect(restored).toMatchObject({ notes: back.notes, fingerprint: back.fingerprint, beats: 2 });
    expect(await standing()).toMatchObject({ class: 'supervised' });
    await sameAsEver();

    // Promote with a migration: it runs in the facet.
    await on.promote(built.of.b2);
    expect(await state()).toEqual({ ...restored, release: 'b2', stamped: true });
    await sameAsEver();

    // c, with no control plane to refuse it (facet-scopes-serve-refusal.test.ts holds that it does, before
    // anything is uploaded): the scope fails closed, its data untouched, and b2 put back serves it whole.
    await on.promote(built.of.c);
    const refused = await on.app('/api/state', { cookie });
    expect([refused.status, await refused.text()]).toEqual([400, expect.stringContaining('scope fails closed')]);
    await on.promote(built.of.b2);
    const migrated = await state();
    expect(migrated).toEqual({ ...restored, release: 'b2', stamped: true });

    // The way out: rolled back, no facet holds the scope, and c serves it.
    await ok(on.platform('/internal/facet-rollback', { scopeId: at.scope, tenantId: at.tenant }));
    await on.promote(built.of.c);
    expect(await state()).toEqual({ ...migrated, release: 'c' });
    await sameAsEver();
    // Over the 2 s a workerd test is given: six starts of the script, two moves and two rollbacks, about 5 s here.
  }, 120_000);
});

let onStop: (() => Promise<void>) | undefined;
afterAll(() => onStop?.());
