/**
 * The subject access read's walk over the scope's runs (kernel `subject-access.ts`, source (c)) where
 * a node SQLite can plant the run table: the rows a page reads at most (the host's `subjectScanRows`),
 * a run's end event listed with it only when no other source lists it, a run the person is both
 * subject and starter of, an app as starter, what a run holds and does not show, an erased run whose
 * older end event is still held, and the plans the walk takes.
 * What the walk lists is held on both adapters by `subjectRunAccessContractSuite`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  dataSubjectId,
  platformActorId,
  scopeId,
  tenantId,
  type ScopeId,
  type SubjectReadPage,
  type TenantId,
} from '@substrat-run/contracts';
import { jobsMod } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-subject-run-access-'));
const staff = platformActorId.parse(ulid());
const carol = dataSubjectId.parse(ulid());
const someone = dataSubjectId.parse(ulid());
const t: TenantId = tenantId.parse(ulid());

type Db = { prepare(q: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): Record<string, unknown>[] } };
const hosts: SqliteScopeHost[] = [];
const world = async (subjectScanRows?: number) => {
  const host = new SqliteScopeHost({ dir, ...(subjectScanRows === undefined ? {} : { subjectScanRows }) });
  host.registerModule(jobsMod);
  hosts.push(host);
  const s: ScopeId = scopeId.parse(ulid());
  if (hosts.length === 1) {
    await host.admin.createTenant(staff, { id: t, slug: `sra-${t.toLowerCase()}`, name: 'Subject run walks' });
    await host.admin.grantEntitlement(staff, t, 'jobs');
  }
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'jobs-vertical' });
  await host.admin.activateScope(staff, t, s);
  const db = (host as unknown as { runtime(t: unknown, s: unknown): { db: Db } }).runtime(t, s).db;
  /** A run of `subject`, started at second `i` (by `startedBy`, when given), as the host's run table holds it. */
  const plantRun = (i: number, subject: string | null, status = 'done', startedBy: string | null = null) => {
    const id = ulid();
    const at = `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`;
    db.prepare(`INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, subject_id, status, cursor, started_at, updated_at, ended_at, definition_version, started_by)
      VALUES (?, '@test/jobs', 'walk', ?, 'null', ?, ?, '{"sent":1}', ?, ?, ?, 1, ?)`)
      .run(id, `i${i}`, subject, status, at, at, status === 'running' ? null : at, startedBy);
    return id;
  };
  /** The run's `job.run-ended` row, keyed to `subject` (null: as a run that predates classification wrote it). */
  const plantEnded = (runId: string, subject: string | null) =>
    db.prepare(`INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, subject_id, payload)
      VALUES (?, 'job.run-ended', 1, '2026-12-01T00:01:00.000Z', ?, ?, '{"system":"kernel"}', 'job-run', ?, ?, ?, ?)`)
      .run(ulid(), t, s, runId, subject === null ? 'none' : 'direct', subject, JSON.stringify({ runId, status: 'done', result: { sent: 1 } }));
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
  return { host, s, db, plantRun, plantEnded, walk };
};

afterAll(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  rmSync(dir, { recursive: true, force: true });
});

describe("the subject access read's walk over the scope's runs", () => {
  it('reads at most the host number of runs a page, and a page that found none says how far it got', async () => {
    const w = await world(2);
    for (let i = 0; i < 5; i++) w.plantRun(i, someone);
    const mine = w.plantRun(5, carol);
    const pages = await w.walk(carol);
    expect(pages.flatMap((p) => p.scans ?? []).filter((x) => x.source === 'runs').map((x) => [x.rowsRead, x.done, x.reachedAt])).toEqual([
      [2, false, '2026-12-01T00:00:01.000Z'],
      [2, false, '2026-12-01T00:00:03.000Z'],
      [2, false, '2026-12-01T00:00:05.000Z'],
      [0, true, undefined],
    ]);
    expect(pages.flatMap((p) => p.runs ?? []).map((r) => r.id)).toEqual([mine]);
  });

  it("lists a run's end event with it only when no other source lists it", async () => {
    const w = await world();
    const older = w.plantRun(0, carol);
    const keyed = w.plantRun(1, carol);
    w.plantEnded(older, null);
    w.plantEnded(keyed, carol);
    const pages = await w.walk(carol);
    const runs = pages.flatMap((p) => p.runs ?? []);
    expect(runs.map((r) => [r.id, (r.via === 'subject' && r.ended?.type) || null])).toEqual([
      [older, 'job.run-ended'],
      [keyed, null],
    ]);
    // The keyed one is in the events, once.
    expect(pages.flatMap((p) => p.events).map((e) => e.entity.entityId)).toEqual([keyed]);
  });

  it('lists a run once, as subject, when the person is also its starter; an app as starter is not a person', async () => {
    const w = await world();
    const both = w.plantRun(0, carol, 'done', carol);
    const started = w.plantRun(1, someone, 'done', carol);
    w.plantRun(2, null, 'done', `vertical:jobs-vertical@${w.s}`);
    const runs = (await w.walk(carol)).flatMap((p) => p.runs ?? []);
    expect(runs.map((r) => [r.id, r.via])).toEqual([[both, 'subject'], [started, 'started']]);
    // The app's run names no person, so nobody's read finds it.
    expect((await w.walk(`vertical:jobs-vertical@${w.s}`)).flatMap((p) => p.runs ?? [])).toEqual([]);
  });

  it('names what a run holds and does not show: its steps, and a running run’s progress', async () => {
    const w = await world();
    const done = w.plantRun(0, carol);
    const running = w.plantRun(1, carol, 'running');
    w.db.prepare(`INSERT INTO _substrat_job_steps (run_id, step, result, recorded_at) VALUES (?, 'send', '{"to":"x"}', '2026-12-01T00:00:01.000Z')`).run(running);
    const runs = (await w.walk(carol)).flatMap((p) => p.runs ?? []);
    expect(runs.map((r) => r.via === 'subject' && [r.id, r.notShown])).toEqual([
      [done, ['start-input']],
      [running, ['start-input', 'steps', 'progress']],
    ]);
  });

  it('marks an erased run whose older end event is still held, and lists that event', async () => {
    const w = await world();
    const run = w.plantRun(0, carol);
    w.plantEnded(run, null);
    await w.host.admin.shredSubject(staff, t, w.s, carol);
    const [entry] = (await w.walk(carol)).flatMap((p) => p.runs ?? []);
    expect(entry).toMatchObject({ via: 'subject', id: run, erased: true, review: 'run-output' });
    expect(entry!.via === 'subject' && entry!.ended?.payload).toEqual(expect.objectContaining({ result: { sent: 1 } }));
  });

  it('walks the runs on the rowid and reads a run’s end on the entity index', async () => {
    const w = await world();
    const plan = (q: string, ...p: unknown[]) => w.db.prepare(`EXPLAIN QUERY PLAN ${q}`).all(...p).map((r) => String(r['detail'])).join(' | ');
    const walked = plan('SELECT rowid AS rid, subject_id, started_by, started_at FROM _substrat_job_runs WHERE rowid > ? ORDER BY rowid LIMIT ?', 0, 2000);
    expect(walked).toContain('USING INTEGER PRIMARY KEY (rowid>?)');
    expect(walked).not.toContain('TEMP B-TREE');
    expect(plan(`SELECT * FROM _substrat_outbox WHERE entity_type = ? AND entity_id = ? AND id > ? AND +type = ? ORDER BY id LIMIT 1`, 'job-run', 'x', '0', 'job.run-ended'))
      .toContain('INDEX _substrat_outbox_entity (entity_type=? AND entity_id=? AND id>?)');
  });
});
