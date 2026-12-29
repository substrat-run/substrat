/**
 * The subject access read's walk over the scope's stored requests (kernel `subject-requests.ts`, source
 * (d)) where a node SQLite can plant rows no kernel writes: a payload that does not parse or fails its
 * kind's schema (held, not readable here), a mail that holds only HTML, the rows a page reads counting
 * every kind, and the plan. What the walk lists is held on both adapters by
 * `subjectRequestAccessContractSuite`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { dataSubjectId, platformActorId, scopeId, tenantId, type ScopeId, type SubjectReadPage, type TenantId } from '@substrat-run/contracts';
import { jobsMod } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { SqliteScopeHost } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'substrat-subject-request-access-'));
const staff = platformActorId.parse(ulid());
const eve = dataSubjectId.parse(ulid());
const t: TenantId = tenantId.parse(ulid());

type Db = { prepare(q: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): Record<string, unknown>[] } };
const hosts: SqliteScopeHost[] = [];
const world = async (subjectScanRows?: number) => {
  const host = new SqliteScopeHost({ dir, ...(subjectScanRows === undefined ? {} : { subjectScanRows }) });
  host.registerModule(jobsMod);
  hosts.push(host);
  const s: ScopeId = scopeId.parse(ulid());
  if (hosts.length === 1) {
    await host.admin.createTenant(staff, { id: t, slug: `sreq-${t.toLowerCase()}`, name: 'Subject request walks' });
    await host.admin.grantEntitlement(staff, t, 'jobs');
  }
  await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'jobs-vertical' });
  await host.admin.activateScope(staff, t, s);
  const db = (host as unknown as { runtime(t: unknown, s: unknown): { db: Db } }).runtime(t, s).db;
  /** A stored request as the journal holds it, its payload exactly as given. */
  const plant = (kind: string, payload: string, i = 0) => {
    const id = ulid();
    db.prepare(`INSERT INTO _substrat_platform_requests (id, kind, payload, requested_by, status, requested_at)
      VALUES (?, ?, ?, 'app', 'pending', ?)`).run(id, kind, payload, `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`);
    return id;
  };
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
  return { db, plant, walk };
};

afterAll(async () => {
  await Promise.all(hosts.map((h) => h.close()));
  rmSync(dir, { recursive: true, force: true });
});

describe("the subject access read's walk over the scope's stored requests", () => {
  it('says a request it cannot open is held and not readable here, and an HTML-only mail is held and not shown', async () => {
    const w = await world();
    const broken = w.plant('send-email', `{"to":"eve@example.test","subjectId":"${eve}"`);
    const wrongShape = w.plant('send-email', JSON.stringify({ to: 'eve@example.test', subject: 7, text: 'x', html: 'x', subjectId: eve }));
    const htmlOnly = w.plant('send-email', JSON.stringify({ to: 'eve@example.test', subject: 'Hi', html: '<p>https://a.example.test</p>', subjectId: eve }));
    const requests = (await w.walk(eve)).flatMap((p) => p.requests ?? []);
    // An unreadable row shows no free text, so it is not marked; the HTML-only mail shows its address and names its HTML.
    expect(requests.map((r) => [r.id, r.content, r.review ?? null, r.notShown ?? null])).toEqual([
      [broken, 'unreadable', null, null],
      [wrongShape, 'unreadable', null, null],
      [htmlOnly, 'html-only', 'message', ['html']],
    ]);
    // Nothing of an unreadable row, and no HTML, reaches the page.
    expect(requests[0]).not.toHaveProperty('to');
    expect(JSON.stringify(requests)).not.toContain('a.example.test');
  });

  it('reads at most the host number of rows a page, counting every kind it passes over', async () => {
    const w = await world(2);
    for (let i = 0; i < 4; i++) w.plant('provision-sibling', '{}', i);
    const mine = w.plant('send-email', JSON.stringify({ to: 'eve@example.test', subject: 'Hi', html: 'x', text: 'x', subjectId: eve }), 4);
    const pages = await w.walk(eve);
    expect(pages.flatMap((p) => p.scans ?? []).filter((x) => x.source === 'requests').map((x) => [x.rowsRead, x.done, x.reachedAt])).toEqual([
      [2, false, '2026-12-01T00:00:01.000Z'],
      [2, false, '2026-12-01T00:00:03.000Z'],
      [1, true, undefined],
    ]);
    expect(pages.flatMap((p) => p.requests ?? []).map((r) => r.id)).toEqual([mine]);
  });

  it('walks the stored requests on their primary key', async () => {
    const w = await world();
    const plan = w.db.prepare(`EXPLAIN QUERY PLAN SELECT id, kind, status, attempts, last_error, requested_at, settled_at,
        CASE WHEN kind IN (?, ?) THEN payload END AS payload FROM _substrat_platform_requests WHERE id > ? ORDER BY id LIMIT ?`)
      .all('send-email', 'connect-link-send', '', 2000).map((r) => String(r['detail'])).join(' | ');
    expect(plan).toContain('USING INDEX sqlite_autoindex__substrat_platform_requests_1 (id>?)');
    expect(plan).not.toContain('TEMP B-TREE');
  });
});
