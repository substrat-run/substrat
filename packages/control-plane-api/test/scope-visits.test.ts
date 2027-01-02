import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid, type HostAdmin } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type Scope } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, readScopeVisits, UNSAFE_devPlatformActorAuth, type ScopeVisitsReading } from '../src/index.js';

/** `GET /scope-visits` (K-69, #3540): the active scopes the pass has not reached for more than 30 hours. */
const staff = platformActorId.parse(ulid());
const T = tenantId.parse(ulid());
const HOUR = 3_600_000;

describe('readScopeVisits', () => {
  const now = Date.UTC(2027, 0, 10, 12);
  const ago = (hours: number) => new Date(now - hours * HOUR).toISOString();

  it('lists a scope by its last answered reading, says why, and never takes an attempt that got none for a visit', async () => {
    type Case = { name: string; created?: number; vertical?: string | null; read?: number; tried?: number; error?: string; code?: string; why?: string };
    const cases: Case[] = [
      { name: 'visited a day ago', read: 24, tried: 24 },
      { name: 'at 30 hours to the minute', read: 30, tried: 30 },
      { name: 'missed its hour', read: 31, tried: 31, why: 'not-tried' },
      { name: 'never tried', why: 'not-tried' },
      { name: 'its drain reached no deployment', read: 50, tried: 2, code: 'no-deployment', why: 'no-answer' },
      { name: 'its read failed', read: 40, tried: 2, error: 'down', code: 'unreachable', why: 'failed' },
      { name: 'its size was read and only a store failed', read: 2, tried: 2, error: 'store' },
      { name: 'made yesterday evening', created: 20 },
      { name: 'of no app', vertical: null },
    ];
    const rows = cases.map((c) => ({ ...c, id: scopeId.parse(ulid()) }));
    const admin = {
      listScopes: async () => rows.map((r) => ({ id: r.id, tenantId: T, vertical: r.vertical === undefined ? 'acme/todo' : r.vertical, createdAt: ago(r.created ?? 500) }) as unknown as Scope),
      listScopeStorage: async () => rows.flatMap((r) => (r.read === undefined ? [] : [{ tenantId: T, scopeId: r.id, day: ago(r.read).slice(0, 10), bytes: 1, readAt: ago(r.read) }])),
      listScopeStorageAttempts: async () => rows.flatMap((r) => (r.tried === undefined ? [] : [{ tenantId: T, scopeId: r.id, attemptedAt: ago(r.tried), error: r.error ?? null, code: r.code ?? null }])),
    } as unknown as HostAdmin;
    const reading = (await readScopeVisits(admin, staff, now))!;
    const named = Object.fromEntries(reading.named.map((n) => [rows.find((r) => r.id === n.scopeId)!.name, n.why]));
    expect(named).toEqual(Object.fromEntries(cases.flatMap((c) => (c.why ? [[c.name, c.why]] : []))));
    // The code is the attempt's; the app's own words are not repeated.
    expect(reading.named.map((n) => n.code)).toEqual([null, 'no-deployment', 'unreachable', null]);
    expect(JSON.stringify(reading)).not.toContain('down');
    // Longest since a visit first, a scope never visited before them all.
    expect(reading.named.map((n) => n.lastVisitAt)).toEqual([null, ago(50), ago(40), ago(31)]);
    expect(reading).toMatchObject({ scopes: 7, late: 4, why: { 'not-tried': 2, 'no-answer': 1, failed: 1 }, namedTruncated: false });
  });
});

describe('GET /scope-visits', () => {
  const BUILDER = 'x-test-builder';
  const s = scopeId.parse(ulid());
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-visits-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req: Request) => (req.headers.get(BUILDER) === T ? { actor: staff, tenantId: T, tenantSlug: 'acme' } : null),
    });
    await host.admin.createTenant(staff, { id: T, slug: 'acme', name: 'Acme' });
    await host.provisionScope(staff, { tenantId: T, scopeId: s, vertical: 'acme/todo' });
    await host.admin.activateScope(staff, T, s);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers staff from the real directory, and refuses a builder', async () => {
    const res = await app.request('/scope-visits', { headers: { [DEV_ACTOR_HEADER]: staff } });
    expect(res.status).toBe(200);
    // Made just now, so it is not judged yet.
    expect((await res.json()) as ScopeVisitsReading).toMatchObject({ lateAfterHours: 30, scopes: 0, late: 0, named: [] });
    // The same rows read two days on: nothing visited it.
    expect(await readScopeVisits(host.admin, staff, Date.now() + 48 * HOUR)).toMatchObject({ scopes: 1, late: 1, named: [{ scopeId: s, why: 'not-tried' }] });
    expect((await app.request('/scope-visits', { headers: { [BUILDER]: T } })).status).toBe(403);
  });
});
