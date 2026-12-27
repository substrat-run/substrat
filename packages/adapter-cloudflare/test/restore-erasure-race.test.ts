/**
 * #37: a load owes every subject the scope redacted lately, beside the list its restore read. Modelled by the
 * scope half of an erasure alone (`redactSubject`), with nothing yet recorded in the directory.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { UNSAFE_allowAllChecker, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { erasureMod } from '@substrat-run/contract-tests';
import { warmControlPlane } from './do-warmup.js';
import { armRewind, restartNow } from './pitr-emulation.js';
import { CloudflareScopeHost } from './test-host.js';

beforeAll(() => warmControlPlane(env.CONTROL_PLANE));

describe('a restore whose list predates an erasure in flight', () => {
  it('erases the person again before the scope serves, though the list it read did not name them', async () => {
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
    await host.admin.createTenant(staff, { id: t, slug: `race-${t.toLowerCase()}`, name: 'Race' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    const scope = async () => host.getScope(principalId.parse(ulid()), t, s);
    await (await scope()).invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
    const before = await host.admin.exportScope(staff, t, s);

    // The erasure's scope half: redacted here, nothing yet in the directory (its claim and the key come after).
    const stub = env.SCOPE.get(env.SCOPE.idFromName(s)) as unknown as { redactSubject(subject: string): Promise<unknown> };
    expect(await stub.redactSubject(who)).not.toHaveProperty('failure');
    const markOf = () => runInDurableObject(stub as never, (_i, state) => state.storage.kv.get<string>('last-erasure-at'));
    const redactedAt = await markOf();
    expect((await host.admin.listShreddedSubjects(staff, t, s, undefined, { owed: true })).subjects).not.toContain(who);

    await host.restoreScope(staff, t, s, before);

    // Served after the load: the person is not back.
    const person = await (await scope()).invoke('erasure/read', { sql: 'SELECT email, name FROM er_people WHERE id = ?', params: [who] });
    expect(person).toEqual([{ email: null, name: '' }]);
    // The load's pass changed rows, so it is an erasure of its own: marked.
    expect((await markOf())! > redactedAt!).toBe(true);
    await host.close();
  });

  it('marks nothing for a load that changed nothing, so a rewind to after the erasure is judged by its own time', async () => {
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
    await host.admin.createTenant(staff, { id: t, slug: `race-${t.toLowerCase()}`, name: 'Race' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
    await host.admin.shredSubject(staff, t, s, who);
    const after = await host.admin.exportScope(staff, t, s);

    // The erasure two hours back, and below a bookmark one hour back, after it: real time in a test is milliseconds.
    const hour = 3_600_000;
    const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
    const erasedAt = iso(-2 * hour);
    const stub = env.SCOPE.get(env.SCOPE.idFromName(s));
    await runInDurableObject(stub, (_i, state) => state.storage.kv.put('last-erasure-at', erasedAt));

    // A copy taken after the erasure: the load owes the person and its pass finds nothing of them.
    await host.restoreScope(staff, t, s, after);
    expect(await runInDurableObject(stub, (_i, state) => state.storage.kv.get<string>('last-erasure-at'))).toBe(erasedAt);
    // The bookmark planted after the load, which replaces the table, with its time before it.
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec('INSERT INTO _substrat_migration_bookmarks (bookmark, taken_at, pending) VALUES (?, ?, ?)', 'bm-after', iso(-hour), '[]');
    });

    // The scope's own judge lets the rewind through, to the stand-in for the restore.
    await armRewind(env.SCOPE, s, { throwing: 'the rewind was reached' });
    try {
      await expect(() => host.rewindScopeLocal(s, 'bm-after', { force: true, tenantId: t })).rejects.toThrow('the rewind was reached');
    } finally {
      await restartNow(env.SCOPE, s);
    }
    await host.close();
  });

  it("marks a load whose pass changed only text the counts leave out: a failed delivery's error about an event already erased", async () => {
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
    await host.admin.createTenant(staff, { id: t, slug: `race-${t.toLowerCase()}`, name: 'Race' });
    await host.admin.grantEntitlement(staff, t, 'erasure');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
    await host.admin.activateScope(staff, t, s);
    // The person's only trace: a delivery that failed naming them, of an event whose payload is already gone.
    const event = ulid();
    const stub = env.SCOPE.get(env.SCOPE.idFromName(s));
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
         VALUES (?, 'er.person', 1, '2026-09-25T00:00:00.000Z', ?, ?, 'a', 'person', ?, 'direct', ?, NULL)`,
        event, t, s, who, who,
      );
      state.storage.sql.exec("INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, error) VALUES (?, 'mailer', '2026-09-25T00:00:00.000Z', 'refused p@example.test')", event);
    });
    const copy = await host.admin.exportScope(staff, t, s);
    await host.admin.shredSubject(staff, t, s, who);
    // The erasure two hours back: real time in a test is milliseconds.
    const erasedAt = new Date(Date.now() - 2 * 3_600_000).toISOString();
    await runInDurableObject(stub, (_i, state) => state.storage.kv.put('last-erasure-at', erasedAt));

    await host.restoreScope(staff, t, s, copy);

    // The pass rewrote that error, so the storage before it held the person: an erasure of its own, marked.
    const after = await runInDurableObject(stub, (_i, state) => ({
      mark: state.storage.kv.get<string>('last-erasure-at'),
      errors: state.storage.sql.exec('SELECT error FROM _substrat_deliveries WHERE event_id = ?', event).toArray(),
    }));
    expect(after.mark! > erasedAt).toBe(true);
    expect(after.errors).not.toContainEqual({ error: 'refused p@example.test' });
    await host.close();
  });
});

