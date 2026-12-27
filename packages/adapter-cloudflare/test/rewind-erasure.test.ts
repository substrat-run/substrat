/**
 * A rewind across a subject erasure is refused on the Durable Object host (#37), at both judges and so at
 * every door: the control plane's `rewindScope` (local and delegated) reading the admin log and the owed
 * ledgers, and the scope object's own `rewindToBookmark`, reached here through `rewindScopeLocal` as the
 * vertical's `/internal/rewind` reaches it. `force` reaches past neither, and an ordinary rewind passes both.
 * workerd has no point-in-time recovery, so a rewind is armed through `armRewind` (pitr-emulation.ts): one
 * both judges let through ends at its stand-in's "the rewind was reached".
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, errorCodeOf, platformActorId, principalId, scopeId, tenantId, type ScopeId } from '@substrat-run/contracts';
import { erasureMod } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { armRewind, restartNow } from './pitr-emulation.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

const REACHED = 'the rewind was reached';
const failure = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: unknown) => e as Error,
  );

/** A scope holding one person, and a bookmark it recorded at `takenAt` (more can be planted). */
async function world() {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    checker: UNSAFE_allowAllChecker,
  });
  host.registerModule(erasureMod);
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const who = dataSubjectId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `rewind-${t.toLowerCase()}`, name: 'Rewind' });
  await host.admin.grantEntitlement(staff, t, 'erasure');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
  await host.admin.activateScope(staff, t, s);
  await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('erasure/put', {
    sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)',
    params: [who, 'p@example.test', 'Pat Person'],
  });
  const bookmark = (name: string, takenAt: string) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (_i, state) => {
      state.storage.sql.exec('INSERT INTO _substrat_migration_bookmarks (bookmark, taken_at, pending) VALUES (?, ?, ?)', name, takenAt, '[]');
    });
  /** Arm a stand-in for the restore, then the rewind through one door; restarted after, so nothing stays armed. */
  const through = async (door: () => Promise<unknown>) => {
    await armRewind(env.SCOPE, s, { throwing: REACHED });
    try {
      return await failure(door());
    } finally {
      await restartNow(env.SCOPE, s);
    }
  };
  return { host, staff, t, s, who, bookmark, through };
}

const hour = 3_600_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

describe('a rewind across a subject erasure is refused, whatever force says', () => {
  it('lets an ordinary rewind through both judges, and refuses every door once it would cross an erasure', async () => {
    const { host, staff, t, s, who, bookmark, through } = await world();
    await bookmark('bm-before', iso(-hour));
    // No erasure yet: through the control plane and the scope, locally, and delegated.
    expect((await through(() => host.admin.rewindScope(staff, t, s, 'bm-before', { force: true }))).message).toContain(REACHED);
    expect((await through(() => host.rewindScopeLocal(s, 'bm-before', { force: true, tenantId: t }))).message).toContain(REACHED);
    expect(await host.admin.rewindScope(staff, t, s, 'bm-before', { force: true, localApply: false })).toEqual({ rewindingTo: 'bm-before' });

    await host.admin.shredSubject(staff, t, s, who);

    // The control plane's judge: a local and a delegated rewind, forced.
    for (const localApply of [true, false]) {
      const refused = await failure(host.admin.rewindScope(staff, t, s, 'bm-before', { force: true, localApply }));
      expect(errorCodeOf(refused)).toBe('conflict');
      expect(refused.message).toMatch(/subject erasure reached this scope at, after or shortly before.*restore the copy taken before the promote.*promote a new version/);
    }
    // The scope's own judge, past the control plane: the recorded bookmark, and a raw one only force admits.
    for (const name of ['bm-before', 'raw-bookmark']) {
      expect((await failure(host.rewindScopeLocal(s, name, { force: true, tenantId: t }))).message).toMatch(/subject erasure reached this scope/);
    }
    // A bookmark taken an hour after the erasure crosses nothing: both judges let it through again.
    await bookmark('bm-after', iso(hour));
    expect((await through(() => host.admin.rewindScope(staff, t, s, 'bm-after', { force: true }))).message).toContain(REACHED);
    expect((await through(() => host.rewindScopeLocal(s, 'bm-after', { force: true, tenantId: t }))).message).toContain(REACHED);
    await host.close();
  });

  it('refuses at the control plane on a tombstone whose erasure row the restored directory no longer holds', async () => {
    const { host, staff, t, s, who, bookmark } = await world();
    await bookmark('bm-before', iso(-hour));
    await host.admin.shredSubject(staff, t, s, who);
    // A directory restored from a copy taken before the erasure keeps the newer tombstone and loses the row:
    // the row is dropped here, the tombstone stays.
    await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_i, state) => {
      state.storage.sql.exec(`DELETE FROM _substrat_admin_log WHERE action = 'shredSubject' AND scope_id = ?`, s);
    });
    expect(await host.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'shredSubject' })).toEqual([]);
    expect((await host.admin.listShreddedSubjects(staff, t, s)).subjects).toEqual([who]);
    // Delegated, so only the control plane judges: the scope is never reached.
    const refused = await failure(host.admin.rewindScope(staff, t, s, 'bm-before', { force: true, localApply: false }));
    expect(errorCodeOf(refused)).toBe('conflict');
    expect(refused.message).toMatch(/subject erasure reached this scope/);
    await host.close();
  });

  it('refuses at the control plane after the directory is restored from a copy taken before the erasure', async () => {
    const { host, staff, t, s, who, bookmark } = await world();
    await bookmark('bm-before', iso(-hour));
    const copy = await host.admin.exportDirectory(staff);
    await host.admin.shredSubject(staff, t, s, who);
    await host.admin.restoreDirectory(staff, copy);
    // The restore brought back a log from before the erasure, and kept the newer tombstone.
    expect(await host.admin.auditLog(staff, { tenantId: t, scopeId: s, action: 'shredSubject' })).toEqual([]);
    expect((await host.admin.listShreddedSubjects(staff, t, s)).subjects).toEqual([who]);
    // Delegated, so only the control plane judges: the scope is never reached.
    const refused = await failure(host.admin.rewindScope(staff, t, s, 'bm-before', { force: true, localApply: false }));
    expect(errorCodeOf(refused)).toBe('conflict');
    expect(refused.message).toMatch(/subject erasure reached this scope/);
    await host.close();
  });

  it('refuses an erasure while a rewind is armed, at the erasure and at the owed pass, so it stays to be done', async () => {
    const { host, staff, t, s, who, bookmark } = await world();
    await bookmark('bm-before', iso(-hour));
    // Armed, the restart held back: everything this instance writes from here is discarded at it.
    await armRewind(env.SCOPE, s, { holdAbort: true });
    await host.rewindScopeLocal(s, 'bm-before', { force: true, tenantId: t });
    const refused = await failure(host.admin.shredSubject(staff, t, s, who));
    expect(errorCodeOf(refused)).toBe('unavailable');
    expect(refused.message).toContain('this scope is being rewound');
    // The person owed as a load owes them (`oweErasures`), then the pass, on the armed instance.
    const pass = await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (instance) => {
      const scope = instance as unknown as { oweErasures(subjects: string[], stage: undefined): void; finishOwedErasures(): number };
      scope.oweErasures([who], undefined);
      try {
        scope.finishOwedErasures();
        return 'ran';
      } catch (e) {
        return (e as Error).message;
      }
    });
    expect(pass).toContain('this scope is being rewound');
    await restartNow(env.SCOPE, s as ScopeId);
    await host.close();
  });

  it('refuses an erasure while the restore call is still in flight, before the rewind is armed', async () => {
    const { host, staff, t, s, who, bookmark } = await world();
    await bookmark('bm-before', iso(-hour));
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    await armRewind(env.SCOPE, s, { holdAbort: true, gate });
    const rewinding = host.rewindScopeLocal(s, 'bm-before', { force: true, tenantId: t });
    const stub = env.SCOPE.get(env.SCOPE.idFromName(s));
    const arming = () => runInDurableObject(stub, (i) => (i as unknown as { rewindArming: boolean }).rewindArming);
    for (let n = 0; !(await arming()); n++) {
      if (n > 100) throw new Error('the rewind never reached its restore call');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const refused = await failure(host.admin.shredSubject(staff, t, s, who));
    expect(errorCodeOf(refused)).toBe('unavailable');
    expect(refused.message).toContain('this scope is being rewound');
    open();
    await rewinding;
    await restartNow(env.SCOPE, s as ScopeId);
    await host.close();
  });
});
