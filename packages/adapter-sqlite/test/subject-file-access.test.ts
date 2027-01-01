/**
 * The bounded walks of the subject access read (kernel `subject-access.ts`, sources (a) and (b)) where a
 * node SQLite can plant the outbox: the rows a page reads at most (the host's `subjectScanRows`,
 * `SUBJECT_SCAN_ROWS_DEFAULT` by default), a page that read rows and found none, an older unclassified file event, and the plans the
 * walks take. What each source lists is held on both adapters by `subjectFileAccessContractSuite`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  principalId,
  scopeId,
  SUBJECT_SCAN_ROWS_DEFAULT,
  tenantId,
  type ScopeId,
  type SubjectReadPage,
  type TenantId,
} from '@substrat-run/contracts';
import { UPL_READ, UPL_WRITE, uploadLinkMod } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-subject-file-access-'));
const staff = platformActorId.parse(ulid());
const alice = principalId.parse(ulid());
const carol = dataSubjectId.parse(ulid());
const someone = dataSubjectId.parse(ulid());
const t: TenantId = tenantId.parse(ulid());

type Db = { prepare(q: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): Record<string, unknown>[] } };
const hosts: SqliteScopeHost[] = [];
const world = async (subjectScanRows?: number) => {
  const host = new SqliteScopeHost({ dir, ...(subjectScanRows === undefined ? {} : { subjectScanRows }) });
  host.registerModule(uploadLinkMod);
  hosts.push(host);
  const s: ScopeId = scopeId.parse(ulid());
  if (hosts.length === 1) {
    await host.admin.createTenant(staff, { id: t, slug: `sfa-${t.toLowerCase()}`, name: 'Subject file access walks' });
    await host.admin.grantEntitlement(staff, t, 'upl');
    await host.admin.defineRole(staff, t, { key: 'owner', permissions: [UPL_READ, UPL_WRITE], source: 'vertical' });
    await host.admin.assignRole(staff, { principalId: alice, roleKey: 'owner', node: { tenantId: t, scopeId: null } });
  }
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'upl-vertical' });
  await host.admin.activateScope(staff, t, s);
  await (await host.getScope(alice, t, s)).invoke('upl/id');
  const db = (host as unknown as { runtime(t: unknown, s: unknown): { db: Db } }).runtime(t, s).db;
  const insert = db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
    VALUES (?, 'attachment.added', 1, ?, ?, ?, '{"system":"kernel"}', ?, ?, ?, ?, ?)`);
  // A file added to a record, uploaded by `by`: an outbox row as an older kernel, or the classification, wrote it.
  const plant = (entity: [string, string], by: string, subject: string | null = null, at = '2026-12-01T00:00:00.000Z') =>
    insert.run(ulid(), at, t, s, entity[0], entity[1], subject === null ? 'none' : 'direct', subject,
      JSON.stringify({ attachment: { id: ulid(), entity: { entityType: entity[0], entityId: entity[1] }, filename: `${entity[1]}.txt`, createdBy: by } }));
  const walk = async (subject: string) => {
    const pages: SubjectReadPage[] = [];
    let cursor: string | undefined;
    do {
      const page = await host.admin.readSubject(staff, t, s, subject, cursor ? { cursor } : {});
      pages.push(page);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return pages;
  };
  return { host, s, db, plant, walk };
};

afterAll(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  rmSync(dir, { recursive: true, force: true });
});

describe("the subject access read's bounded walks over file events", () => {
  it('reads at most the host number of rows a page, and a page that found nothing says how far it got', async () => {
    const w = await world(3);
    for (let i = 0; i < 7; i++) w.plant(['unote', `n${i}`], someone, null, `2026-12-01T00:00:0${i}.000Z`);
    w.plant(['unote', 'mine'], alice, null, '2026-12-01T00:00:08.000Z');
    const pages = await w.walk(alice);
    const named = pages.flatMap((p) => p.scans ?? []).filter((x) => x.source === 'named-files');
    expect(named.map((x) => x.rowsRead)).toEqual([3, 3, 2]);
    // The first two pages read rows and found nothing: not the end, and they say where they stopped.
    expect(pages.slice(0, 2).map((p) => [p.fileEvents, p.nextCursor !== null])).toEqual([[[], true], [[], true]]);
    expect(named.map((x) => [x.done, x.reached, x.reachedAt])).toEqual([
      [false, 'attachment.added', '2026-12-01T00:00:02.000Z'],
      [false, 'attachment.added', '2026-12-01T00:00:05.000Z'],
      [true, undefined, undefined],
    ]);
    expect(pages.flatMap((p) => p.fileEvents ?? []).map((e) => [e.via, e.type])).toEqual([['named', 'attachment.added']]);
  });

  it(`reads ${SUBJECT_SCAN_ROWS_DEFAULT} rows a page by default`, async () => {
    const w = await world();
    // Every event at one time, as one invocation writes them: the second page resumes inside that group.
    for (let i = 0; i < SUBJECT_SCAN_ROWS_DEFAULT + 20; i++) w.plant(['unote', `n${i}`], someone);
    const pages = await w.walk(alice);
    expect(pages.flatMap((p) => p.scans ?? []).filter((x) => x.source === 'named-files').map((x) => [x.rowsRead, x.done])).toEqual([
      [SUBJECT_SCAN_ROWS_DEFAULT, false],
      [20, true],
    ]);
  });

  it("lists an older unclassified file event on the person's record, whole", async () => {
    const w = await world();
    await (await w.host.getScope(alice, t, w.s)).invoke('upl/doc', { id: 'carols', owner: carol });
    w.plant(['udoc', 'carols'], someone);
    const fileEvents = (await w.walk(carol)).flatMap((p) => p.fileEvents ?? []);
    expect(fileEvents).toEqual([
      expect.objectContaining({ via: 'record', type: 'attachment.added', piiClass: 'none', subjectId: null, entity: { entityType: 'udoc', entityId: 'carols' }, erased: false }),
    ]);
    // No classification reached it: not marked for review.
    expect(fileEvents[0]).not.toHaveProperty('review');
  });

  it("walks the scope's file events on the type index and a record's events on the entity index", async () => {
    const w = await world();
    const plan = (q: string, ...p: unknown[]) => w.db.prepare(`EXPLAIN QUERY PLAN ${q}`).all(...p).map((r) => String(r['detail'])).join(' | ');
    const named = plan(`SELECT rowid AS rid, id, occurred_at, entity_type, entity_id, pii_class, subject_id, payload FROM _substrat_outbox
        WHERE type = ? AND (occurred_at, rowid) > (?, ?) ORDER BY occurred_at, rowid LIMIT ?`, 'attachment.added', 'a', 1, 500);
    expect(named).toContain('INDEX _substrat_outbox_type_at (type=? AND occurred_at>?)');
    // One seek and no sort, however many events share one time.
    expect(named).not.toContain('TEMP B-TREE');
    expect(plan(`SELECT * FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ? AND id > ? ORDER BY id LIMIT ?`, 'udoc', 'x', '0', 500))
      .toContain('INDEX _substrat_outbox_entity (entity_type=? AND entity_id=? AND id>?)');
  });
});
