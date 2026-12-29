import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, tenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  mintTenantToken,
  tenantTokenAuth,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  UNSAFE_devPlatformActorAuth,
  type TenantDueEvidenceQuery,
  type TenantDueEvidenceReading,
  type DirectoryArmedWorkReading,
  type TenantDueObjectReading,
} from '../src/index.js';

/**
 * `GET /tenant-due/evidence` (K-69's safety net, #3540): the route over the reader the control plane
 * passes in (its tenant due index). The reader is a stand-in here: what the index keeps is held by
 * adapter-cloudflare's own suite. This holds who may read it, the range it asks for, and 501 unwired.
 */
describe('GET /tenant-due/evidence (K-69 safety net)', () => {
  const SECRET = 'tenant-due-evidence-secret';
  const staff = platformActorId.parse(ulid());
  const T = tenantId.parse(ulid());
  const BUILDER_HEADER = 'x-test-builder';
  const asStaff = { [DEV_ACTOR_HEADER]: staff };
  const asked: TenantDueEvidenceQuery[] = [];
  const reading = (q: TenantDueEvidenceQuery): TenantDueEvidenceReading => ({
    ...q, days: [{ day: q.since, source: 'reap', counts: { rescued: 1, missed: 1 } }], totals: { reap: { rescued: 1, missed: 1 } },
    reserve: { rescued: 1, covered: 0, late: 0, missed: 1, unread: 0 },
    named: [{ day: q.since, source: 'reap', tenantId: 't-1', verdict: 'missed', dueAt: 1, indexedAt: 'absent', firstAt: 2, lastAt: 2, times: 1 }],
    namedTruncated: false,
  });

  let dir: string;
  let host: SqliteScopeHost;
  const objectsAsked: (readonly string[])[] = [];
  let indexDown = false;
  const appWith = (wired: boolean, objects = false, directory = false) => createControlPlaneApi({
    host,
    authenticate: UNSAFE_devPlatformActorAuth(),
    authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
    authenticateBuilder: (req: Request) =>
      req.headers.get(BUILDER_HEADER) === T ? { actor: platformActorId.parse(ulid()), tenantId: T, tenantSlug: 'due-co' } : null,
    ...(wired ? { tenantDueEvidence: async (q: TenantDueEvidenceQuery) => { if (indexDown) throw new Error('the index is down'); return (asked.push(q), reading(q)); } } : {}),
    ...(directory
      ? {
          directoryArmedWork: async (): Promise<DirectoryArmedWorkReading> => ({
            read: 'read', alarmAt: null, readAt: 5, startedAt: 1,
            kinds: { cutover: { waiting: false, count: 'not counted', dueAt: 'no due time kept', pastDue: 'no due time kept' } },
          }),
        }
      : {}),
    ...(objects
      ? {
          tenantDueObjects: async (ids: readonly string[]): Promise<TenantDueObjectReading[]> => (
            objectsAsked.push(ids),
            ids.map((id, i): TenantDueObjectReading => (i === 0
              ? { tenantId: id, read: 'read', rows: 0, pastDue: 0, oldestDueAt: null, byKind: {}, alarmAt: null, readAt: 5 }
              : { tenantId: id, read: 'unread', reason: 'the object did not answer' }))
          ),
        }
      : {}),
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-tenant-due-evidence-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(staff, { id: T, slug: 'due-co', name: 'Due Co' });
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the range a staff member asks for, today by default, and refuses one the index cannot answer', async () => {
    const app = appWith(true);
    const today = new Date().toISOString().slice(0, 10);
    const res = await app.request('/tenant-due/evidence?since=2026-11-01&until=2026-11-30', { headers: asStaff });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(reading({ since: '2026-11-01', until: '2026-11-30' }));
    expect((await app.request('/tenant-due/evidence', { headers: asStaff })).status).toBe(200);
    expect((await app.request('/tenant-due/evidence?until=2026-11-02', { headers: asStaff })).status).toBe(200);
    expect(asked).toEqual([
      { since: '2026-11-01', until: '2026-11-30' },
      { since: today, until: today },
      { since: '2026-11-02', until: '2026-11-02' },
    ]);

    for (const q of ['since=2026-02-30', 'since=yesterday', 'since=2026-12-02&until=2026-12-01', 'since=2026-01-01&until=2026-12-01']) {
      const refused = await app.request(`/tenant-due/evidence?${q}`, { headers: asStaff });
      expect(refused.status).toBe(400);
      expect(refused.headers.get('content-type')).toMatch(/problem\+json/);
    }
    expect(asked).toHaveLength(3);
  });

  it('is staff-only, and answers 501 on a control plane with no index', async () => {
    const app = appWith(true);
    expect((await app.request('/tenant-due/evidence', { headers: { [BUILDER_HEADER]: T } })).status).toBe(403);
    const token = await mintTenantToken(SECRET, { tenantId: T });
    expect((await app.request('/tenant-due/evidence', { headers: { [SERVICE_TOKEN_HEADER]: token } })).status).toBe(403);
    expect((await app.request('/tenant-due/evidence')).status).toBe(401);

    const unwired = await appWith(false).request('/tenant-due/evidence', { headers: asStaff });
    expect(unwired.status).toBe(501);
    expect(unwired.headers.get('content-type')).toMatch(/problem\+json/);
  });

  it('adds the named tenants\' due-work objects, an unread one as unread, and refuses what it cannot read', async () => {
    const app = appWith(true, true);
    const [a, b] = [ulid(), ulid()];
    const res = await app.request(`/tenant-due/evidence?since=2026-11-01&until=2026-11-01&tenant=${a}&tenant=${b},${a}`, { headers: asStaff });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { objects: TenantDueObjectReading[] };
    expect(body.objects.map((o) => [o.tenantId, o.read])).toEqual([[a, 'read'], [b, 'unread']]);
    expect(objectsAsked).toEqual([[a, b]]);
    // No tenant named: the evidence alone, and the objects reader is not asked.
    expect(((await (await app.request('/tenant-due/evidence', { headers: asStaff })).json()) as object)).not.toHaveProperty('objects');
    expect(objectsAsked).toHaveLength(1);
    for (const q of ['tenant=not-an-id', `tenant=${Array.from({ length: 26 }, () => ulid()).join(',')}`]) {
      const refused = await app.request(`/tenant-due/evidence?${q}`, { headers: asStaff });
      expect(refused.status).toBe(400);
    }
    expect((await appWith(true).request(`/tenant-due/evidence?tenant=${a}`, { headers: asStaff })).status).toBe(501);
    expect((await app.request(`/tenant-due/evidence?tenant=${a}`, { headers: { [BUILDER_HEADER]: T } })).status).toBe(403);
    expect(objectsAsked).toHaveLength(1);
  });

  it('adds the directory object\'s alarm and waiting work on `directory=1`, 501 where it cannot, and staff only', async () => {
    const app = appWith(true, true, true);
    const body = (await (await app.request('/tenant-due/evidence?directory=1', { headers: asStaff })).json()) as { directory: DirectoryArmedWorkReading };
    expect(body.directory).toMatchObject({ read: 'read', alarmAt: null, kinds: { cutover: { dueAt: 'no due time kept' } } });
    expect(await (await app.request('/tenant-due/evidence', { headers: asStaff })).json()).not.toHaveProperty('directory');
    expect((await appWith(true).request('/tenant-due/evidence?directory=1', { headers: asStaff })).status).toBe(501);
    expect((await app.request('/tenant-due/evidence?directory=1', { headers: { [BUILDER_HEADER]: T } })).status).toBe(403);
  });

  it('shows the objects and the directory when the index read fails, and still fails a read that asked for nothing else', async () => {
    const app = appWith(true, true, true);
    const a = ulid();
    indexDown = true;
    try {
      const res = await app.request(`/tenant-due/evidence?tenant=${a}&directory=1`, { headers: asStaff });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toMatchObject({ evidence: 'unread', reason: 'the index is down', objects: [{ tenantId: a, read: 'read' }], directory: { read: 'read' } });
      expect((await app.request('/tenant-due/evidence', { headers: asStaff })).status).toBe(500);
    } finally {
      indexDown = false;
    }
  });
});
