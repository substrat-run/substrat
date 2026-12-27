/**
 * A load runs the recorded erasures again before the scope serves, on the Durable Object host: the
 * subjects are owed in the object's key-value storage before the load, and the scope's call path
 * finishes them after its migration pass. `erasureMod` is in `contractTestModules`, so the ScopeDO
 * carries it, and its hook, at code time.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OWED_ERASURE_REFUSAL, OWED_ERASURE_RETRY_GAP_MS, UNSAFE_allowAllChecker, owedErasureBackoffMs, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CAPTURE_REFUSALS, dataSubjectId, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { erasureMod, erasureOtherMod, restoreErasureContractSuite } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

restoreErasureContractSuite('adapter-cloudflare', async () => {
  const host = new CloudflareScopeHost({
    scope: env.SCOPE,
    controlPlane: env.CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    checker: UNSAFE_allowAllChecker,
  });
  return { host, cleanup: async () => host.close() };
}, {
  // The marks live in the object's own key-value storage, counted from inside it.
  owed: (_tenantId, scopeId) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(scopeId)), (_instance, state) =>
      [...state.storage.kv.list({ prefix: 'owed-erasure:' })].length,
    ),
  // Into the control plane's own subject keys, the table `listShreddedSubjects` pages.
  plantTombstones: (tenantId, scopeId, subjects) =>
    runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_instance, state) => {
      const at = new Date().toISOString();
      for (const subject of subjects) {
        state.storage.sql.exec(
          'INSERT INTO _substrat_subject_keys (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)',
          scopeId, subject, tenantId, at, at,
        );
      }
    }),
  // The gap between tries is the instance's own (not stored: a new instance tries at once).
  failedAt: (_tenantId, scopeId) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(scopeId)), (instance) => (instance as unknown as { owedFailedAt?: number }).owedFailedAt),
  ageFailure: (_tenantId, scopeId) =>
    runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(scopeId)), (instance) => {
      (instance as unknown as { owedFailedAt: number }).owedFailedAt -= OWED_ERASURE_RETRY_GAP_MS;
    }),
});

describe('a scope whose owed erasures keep failing retries on a capped back-off, counted per code', () => {
  it('waits 60 s after the first failure, doubles to the hour, and starts over at 60 s under other code', async () => {
    expect([0, 1, 2, 6, 40].map(owedErasureBackoffMs)).toEqual([60_000, 120_000, 240_000, 3_600_000, 3_600_000]);
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      checker: UNSAFE_allowAllChecker,
    });
    host.registerModule(erasureMod);
    host.registerModule(erasureOtherMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const who = dataSubjectId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `backoff-${t.toLowerCase()}`, name: 'Back-off' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    const put = async (sql: string, params: string[]) =>
      (await host.getScope(principalId.parse(ulid()), t, s)).invoke('erasure/put', { sql, params });
    await put('INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', [who, 'p@example.test', 'Pat Person']);
    // The copy carries the hook's failure for this subject, so every pass over it throws.
    await put('INSERT INTO er_bombs (subject, kind) VALUES (?, ?)', [who, 'throw']);
    const poisoned = await host.admin.exportScope(staff, t, s);
    await put('DELETE FROM er_bombs WHERE subject = ?', [who]);
    await host.admin.shredSubject(staff, t, s, who);
    expect(await host.restoreScope(staff, t, s, poisoned)).toMatchObject({ erasureIncomplete: true });

    const obj = env.SCOPE.get(env.SCOPE.idFromName(s));
    const retry = () => runInDurableObject(obj, (_i, state) => state.storage.kv.get<{ code: string; failures: number }>('owed-erasure-retry'));
    // The failed load armed the first retry.
    expect(await retry()).toMatchObject({ failures: 1 });
    /** One alarm run, made now, and the wait it then armed. Nothing else arms between: the run stops at the failed pass. */
    const failOnce = async (): Promise<number> => {
      // Far ahead, so it waits for the run below rather than firing by itself.
      await runInDurableObject(obj, (_i, state) => state.storage.setAlarm(Date.now() + 24 * 3_600_000));
      const before = Date.now();
      expect(await runDurableObjectAlarm(obj)).toBe(true);
      const at = await runInDurableObject(obj, (_i, state) => state.storage.getAlarm());
      return at! - before;
    };
    const near = (ms: number, want: number) => {
      expect(ms).toBeGreaterThan(want - 2_000);
      expect(ms).toBeLessThan(want + 2_000);
    };
    // Each failed try writes one line, counts and the wait only; nothing logged carries the hook's words.
    const logged = vi.spyOn(console, 'error');
    try {
      near(await failOnce(), 120_000);
      near(await failOnce(), 240_000);
      const retries = logged.mock.calls.filter(([line]) => String(line).includes('retried on the alarm'));
      expect(retries.map(([, fields]) => fields)).toEqual([
        { failures: 2, backoffMs: 120_000 },
        { failures: 3, backoffMs: 240_000 },
      ]);
      expect(JSON.stringify(logged.mock.calls)).not.toContain('half-way');
    } finally {
      logged.mockRestore();
    }
    expect(await retry()).toMatchObject({ failures: 3 });
    // A request is told the one fixed sentence, whatever the pass failed on.
    const refused = await obj.fetch('https://scope.test/anything');
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ code: 'unavailable', detail: OWED_ERASURE_REFUSAL });
    // Long failing: held at the hour.
    await runInDurableObject(obj, (_i, state) => state.storage.kv.put('owed-erasure-retry', { ...(state.storage.kv.get<object>('owed-erasure-retry')), failures: 10 }));
    near(await failOnce(), 3_600_000);
    // Other code (what a fix arrives as) starts over at the first wait.
    await runInDurableObject(obj, (_i, state) => state.storage.kv.put('owed-erasure-retry', { code: 'an-older-version', failures: 11 }));
    near(await failOnce(), 60_000);
    expect(await retry()).toMatchObject({ failures: 1 });
    await host.close();
  });
});

describe('an entry that arrives while a load awaits something outside the object is still held', () => {
  // The load's own migration pass can reach the broker (reconcile-on-wake hands an intent off, a call
  // to another object), and that opens the object's input gate before the erasures run. Here the
  // hand-off is a timer, which opens it the same way, and the ask is forced on.
  it('an export and an operation sent then both wait for the erasures, and neither returns the person', async () => {
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      checker: UNSAFE_allowAllChecker,
    });
    host.registerModule(erasureMod);
    host.registerModule(erasureOtherMod);
    const staff = platformActorId.parse(ulid());
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    const who = dataSubjectId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `interleave-${t.toLowerCase()}`, name: 'Interleave' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    const scope = async () => host.getScope(principalId.parse(ulid()), t, s);
    await (await scope()).invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
    const before = await host.admin.exportScope(staff, t, s);
    await host.admin.shredSubject(staff, t, s, who);

    const obj = env.SCOPE.get(env.SCOPE.idFromName(s));
    await runInDurableObject(obj, (instance) => {
      const i = instance as unknown as Record<string, unknown>;
      i.askReconcileOnWake = () => true;
      i.wakeForPlatformIntent = async () => {
        i.awaitingOutside = true;
        await new Promise((r) => setTimeout(r, 300));
      };
    });
    const restoring = host.restoreScope(staff, t, s, before);
    // Until the load is inside its outward await (a flag, since a promise cannot cross into the object).
    while (!(await runInDurableObject(obj, (instance) => (instance as unknown as { awaitingOutside?: boolean }).awaitingOutside))) {
      await new Promise((r) => setTimeout(r, 5));
    }
    // Sent while the load awaits outside the object, with the subject owed and not yet erased again.
    const [exported, read] = await Promise.all([
      host.admin.exportScope(staff, t, s).then((d) => JSON.stringify(d)),
      (await scope()).invoke<{ name: string }[]>('erasure/read', { sql: 'SELECT name FROM er_people WHERE id = ?', params: [who] }),
    ]);
    await restoring;
    expect(exported).not.toContain('Pat Person');
    expect(read).toEqual([{ name: '' }]);
    await host.close();
  });
});

describe('a copy of the scope cannot carry a restored person out between the load and its erasures', () => {
  // A capture opened before the load is ended by it; one opened while the load's own pass is pending (the
  // hand-off held on a timer, as above) is a held entry, so its first page is read only after the pass.
  it('a capture open before the load is gone, and one opened during it pages only after the erasures', async () => {
    const host = new CloudflareScopeHost({
      scope: env.SCOPE,
      controlPlane: env.CONTROL_PLANE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      checker: UNSAFE_allowAllChecker,
    });
    host.registerModule(erasureMod);
    host.registerModule(erasureOtherMod);
    const t = tenantId.parse(ulid());
    const staff = platformActorId.parse(ulid());
    const alice = principalId.parse(ulid());
    await host.admin.createTenant(staff, { id: t, slug: `capture-${t.toLowerCase()}`, name: 'Capture' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    const who = dataSubjectId.parse(ulid());
    await (await host.getScope(alice, t, s)).invoke('erasure/put', {
      sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)',
      params: [who, 'p@example.test', 'Pat Person'],
    });
    const before = await host.admin.exportScope(staff, t, s);
    await host.admin.shredSubject(staff, t, s, who);
    const early = ulid();
    await host.exportScopePageLocal(s, null, { capture: early });

    let gateOutAt = 0;
    // The late open is made once the load has reached its hand-off, never on a timer, so a slow runner
    // cannot open it before the load starts.
    let entered!: () => void;
    const atHandOff = new Promise<void>((r) => (entered = r));
    await runInDurableObject(env.SCOPE.get(env.SCOPE.idFromName(s)), (instance) => {
      const i = instance as unknown as Record<string, unknown>;
      i.askReconcileOnWake = () => true;
      i.wakeForPlatformIntent = async () => {
        entered();
        await new Promise((r) => setTimeout(r, 400));
        gateOutAt = Date.now();
      };
    });
    const restoring = host.restoreScope(staff, t, s, before);
    await atHandOff;
    const asText = (p: Promise<unknown>) => p.then((d) => JSON.stringify(d), (e: unknown) => `refused: ${(e as Error).message}`);
    const late = ulid();
    let openedAt = 0;
    const [changes, opened] = await Promise.all([
      asText(host.exportScopeChangesLocal(s, early, 10)),
      asText(host.exportScopePageLocal(s, null, { capture: late }).finally(() => (openedAt = Date.now()))),
    ]);
    await restoring;
    // The early capture: ended by the load, so nothing it would page is served.
    expect(changes).toContain(CAPTURE_REFUSALS.gone);
    // The late one: answered only once the load's pass is through, and holding no one it erased.
    expect(gateOutAt).toBeGreaterThan(0);
    expect(openedAt).toBeGreaterThanOrEqual(gateOutAt);
    expect(opened).not.toContain('Pat Person');
    expect(await asText(host.exportScopeChangesLocal(s, late, 10))).not.toContain('Pat Person');
    await host.close();
  });
});
