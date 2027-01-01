/**
 * #37, on the pure host: a load owes every subject the scope's erasure log holds, in its own transaction.
 * Modelled by an erasure whose tombstone is taken out again.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite from 'better-sqlite3';
import type Database from 'better-sqlite3';
import { afterAll, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { erasureMod } from '@substrat-run/contract-tests';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-restore-race-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it('erases the person again before the scope serves, though the tombstones the restore read did not name them', async () => {
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(erasureMod);
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const who = dataSubjectId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `race-${t.toLowerCase()}`, name: 'Race' });
  await host.admin.grantEntitlement(staff, t, 'erasure');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
  await host.admin.activateScope(staff, t, s);
  const scope = () => host.getScope(principalId.parse(ulid()), t, s);
  await (await scope()).invoke('erasure/put', { sql: 'INSERT INTO er_people (id, email, name) VALUES (?, ?, ?)', params: [who, 'p@example.test', 'Pat Person'] });
  const before = await host.admin.exportScope(staff, t, s);

  await host.admin.shredSubject(staff, t, s, who);
  // The tombstone not written yet: what a restore reading the directory between the redaction and it would find.
  const directory = (host as unknown as { directory: Database.Database }).directory;
  directory.prepare('DELETE FROM _substrat_subject_keys WHERE scope_id = ? AND subject_id = ?').run(s, who);
  expect((await host.admin.listShreddedSubjects(staff, t, s, undefined, { owed: true })).subjects).not.toContain(who);

  await host.restoreScope(staff, t, s, before);

  expect(await (await scope()).invoke('erasure/read', { sql: 'SELECT email, name FROM er_people WHERE id = ?', params: [who] })).toEqual([{ email: null, name: '' }]);
  // The load's pass changed rows, so it is an erasure of its own: logged beside the first.
  expect(logged(directory, s)).toHaveLength(2);
  await host.close();
});

it('logs nothing for a load whose pass changed nothing, so the log keeps the erasure its own time', async () => {
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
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
  const directory = (host as unknown as { directory: Database.Database }).directory;
  const erased = logged(directory, s);
  expect(erased).toHaveLength(1);

  // A copy taken after the erasure: the load owes the person and its pass finds nothing of them.
  await host.restoreScope(staff, t, s, await host.admin.exportScope(staff, t, s));
  expect(logged(directory, s)).toEqual(erased);
  await host.close();
});

it("logs a load whose pass changed only text the counts leave out: a failed delivery's error about an event already erased", async () => {
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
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
  const file = new BetterSqlite(join(dir, `${t}__${s}.sqlite`));
  file
    .prepare(
      `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
       VALUES (?, 'er.person', 1, '2026-09-25T00:00:00.000Z', ?, ?, 'a', 'person', ?, 'direct', ?, NULL)`,
    )
    .run(event, t, s, who, who);
  file.prepare("INSERT INTO _substrat_deliveries (event_id, consumer_module, delivered_at, error) VALUES (?, 'mailer', '2026-09-25T00:00:00.000Z', 'refused p@example.test')").run(event);
  file.close();
  const copy = await host.admin.exportScope(staff, t, s);
  await host.admin.shredSubject(staff, t, s, who);
  const directory = (host as unknown as { directory: Database.Database }).directory;
  expect(logged(directory, s)).toHaveLength(1);

  await host.restoreScope(staff, t, s, copy);

  // The pass rewrote that error, so the scope before it held the person: an erasure of its own, logged.
  expect(logged(directory, s)).toHaveLength(2);
  expect(await (await host.getScope(principalId.parse(ulid()), t, s)).invoke('erasure/read', { sql: 'SELECT error FROM _substrat_deliveries WHERE event_id = ?', params: [event] })).not.toContainEqual({ error: 'refused p@example.test' });
  await host.close();
});

it('logs a load whose pass only ended a link the person had made', async () => {
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(erasureMod);
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const who = dataSubjectId.parse(ulid());
  await host.admin.createTenant(staff, { id: t, slug: `race-${t.toLowerCase()}`, name: 'Race' });
  await host.admin.grantEntitlement(staff, t, 'erasure');
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'erasure-vertical' });
  await host.admin.activateScope(staff, t, s);
  const file = new BetterSqlite(join(dir, `${t}__${s}.sqlite`));
  file
    .prepare(
      `INSERT INTO _substrat_download_links (id, token_hash, attachment_id, entity_type, entity_id, minted_by, minted_at, expires_at)
       VALUES (?, ?, 'a', 'person', 'e', ?, '2026-12-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z')`,
    )
    .run(ulid(), ulid(), who);
  file.close();
  const copy = await host.admin.exportScope(staff, t, s);
  await host.admin.shredSubject(staff, t, s, who);
  const directory = (host as unknown as { directory: Database.Database }).directory;
  expect(logged(directory, s)).toHaveLength(1);
  await host.restoreScope(staff, t, s, copy);
  expect(logged(directory, s)).toHaveLength(2);
  await host.close();
});

const logged = (directory: Database.Database, s: string) =>
  directory.prepare('SELECT subject_id, at FROM private_scope_erasure_log WHERE scope_id = ? ORDER BY at').all(s);
