import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { platformActorId, principalId, scopeId, SUBJECT_SCAN_ROWS_DEFAULT, tenantId, type SubjectScan } from '@substrat-run/contracts';
import { uploadLinkMod } from '@substrat-run/contract-tests';
import { ulid, UNSAFE_allowAllChecker } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The subject access read's walk over the scope's file events, on a Durable Object: it reads the
 * default number of rows a page and no more, and both of its walks seek an index. What it lists is
 * held by `subjectFileAccessContractSuite`; the small-bound pages by adapter-sqlite's own test.
 */
describe("the subject access read's bounded walks on a Durable Object", () => {
  const staff = platformActorId.parse(ulid());
  const alice = principalId.parse(ulid());
  const someone = principalId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  let host: CloudflareScopeHost;
  const stub = () => env.SCOPE.get(env.SCOPE.idFromName(s));

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, checker: UNSAFE_allowAllChecker });
    host.registerModule(uploadLinkMod);
    await host.admin.createTenant(staff, { id: t, slug: `sfa-walks-${ulid().toLowerCase()}`, name: 'Subject file walks' });
    await host.admin.grantEntitlement(staff, t, 'upl');
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'upl-vertical' });
    await host.admin.activateScope(staff, t, s);
    await (await host.getScope(alice, t, s)).invoke('upl/id');
    await runInDurableObject(stub(), (_i, state) => {
      for (let i = 0; i < SUBJECT_SCAN_ROWS_DEFAULT + 20; i++) {
        state.storage.sql.exec(
          `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
           VALUES (?, 'attachment.added', 1, '2026-12-01T00:00:00.000Z', ?, ?, '{"system":"kernel"}', 'unote', ?, 'none', NULL, ?)`,
          ulid(), t, s, `n${i}`, JSON.stringify({ attachment: { id: ulid(), filename: 'x.txt', createdBy: someone } }),
        );
      }
    });
  });

  it(`reads ${SUBJECT_SCAN_ROWS_DEFAULT} of the scope's file events a page by default, and seeks both walks on an index`, async () => {
    const scans: SubjectScan[] = [];
    let cursor: string | undefined;
    do {
      const page = await host.admin.readSubject(staff, t, s, alice, cursor ? { cursor } : {});
      scans.push(...(page.scans ?? []));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(scans.filter((x) => x.source === 'named-files').map((x) => [x.rowsRead, x.done])).toEqual([
      [SUBJECT_SCAN_ROWS_DEFAULT, false],
      [20, true],
    ]);
    const plans = await runInDurableObject(stub(), (_i, state) => {
      const plan = (q: string, ...p: (string | number)[]) =>
        state.storage.sql.exec(`EXPLAIN QUERY PLAN ${q}`, ...p).toArray().map((r) => String(r['detail'])).join(' | ');
      return [
        plan(`SELECT rowid AS rid, id, occurred_at, entity_type, entity_id, pii_class, subject_id, payload FROM _substrat_outbox
            WHERE type = ? AND (occurred_at, rowid) > (?, ?) ORDER BY occurred_at, rowid LIMIT ?`, 'attachment.added', 'a', 1, 500),
        plan(`SELECT * FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ? AND id > ? ORDER BY id LIMIT ?`, 'udoc', 'x', '0', 500),
      ];
    });
    expect(plans[0]).toContain('INDEX _substrat_outbox_type_at (type=? AND occurred_at>?)');
    // One seek and no sort, however many events share one time.
    expect(plans[0]).not.toContain('TEMP B-TREE');
    expect(plans[1]).toContain('INDEX _substrat_outbox_entity (entity_type=? AND entity_id=? AND id>?)');
  });

  it("walks the scope's runs on the rowid, reads a run's end on the entity index, and walks the stored requests by id", async () => {
    const plans = await runInDurableObject(stub(), (_i, state) => {
      const plan = (q: string, ...p: (string | number)[]) =>
        state.storage.sql.exec(`EXPLAIN QUERY PLAN ${q}`, ...p).toArray().map((r) => String(r['detail'])).join(' | ');
      return [
        plan('SELECT rowid AS rid, subject_id, started_by, started_at FROM _substrat_job_runs WHERE rowid > ? ORDER BY rowid LIMIT ?', 0, 2000),
        plan(`SELECT * FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ? AND id > ? AND +type = ? ORDER BY id LIMIT 1`, 'job-run', 'x', '0', 'job.run-ended'),
        plan(`SELECT id, kind, status, attempts, last_error, requested_at, settled_at, CASE WHEN kind IN (?, ?) THEN payload END AS payload
            FROM _substrat_platform_requests WHERE id > ? ORDER BY id LIMIT ?`, 'send-email', 'connect-link-send', '', 2000),
      ];
    });
    expect(plans[0]).toContain('USING INTEGER PRIMARY KEY (rowid>?)');
    expect(plans[0]).not.toContain('TEMP B-TREE');
    expect(plans[1]).toContain('INDEX _substrat_outbox_entity (entity_type=? AND entity_id=? AND id>?)');
    // The stored requests, on their primary key: no index has the kind first, so every row the window passes is read.
    expect(plans[2]).toContain('USING INDEX sqlite_autoindex__substrat_platform_requests_1 (id>?)');
    expect(plans[2]).not.toContain('TEMP B-TREE');
  });
});
