import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId, type ScopeSignIn } from '@substrat-run/contracts';
import { createControlPlaneApi, DEV_ACTOR_HEADER, UNSAFE_devPlatformActorAuth } from '../src/index.js';

/**
 * K-67 (W5b): which of an app's instances have a recorded sign-in, read by a person, a page at a time.
 * The app is listed in VERTICAL_STORE_CALL_PERSON only once no page names one missing.
 */
describe('POST /sign-in-records/readiness (K-67, W5b)', () => {
  const person = platformActorId.parse(ulid());
  const [tA, tB] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
  const [withRecord, without, suspended, archived, unreadable, otherApp] = Array.from({ length: 6 }, () => scopeId.parse(ulid()));
  const records = new Map<string, ScopeSignIn>([
    [withRecord, { issuer: 'https://auth.acme.test', clientId: 'app-client' }],
    [suspended, { issuer: 'https://auth.acme.test', clientId: 'app-client' }],
  ]);
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-sign-in-readiness-'));
    host = new SqliteScopeHost({ dir });
    await host.admin.createTenant(person, { id: tA, slug: 'acme', name: 'Acme' });
    await host.admin.createTenant(person, { id: tB, slug: 'tenant-b', name: 'Tenant B' });
    const scopes: [typeof tA, typeof withRecord, string][] = [
      [tA, withRecord, 'demo-vert'],
      [tA, without, 'demo-vert'],
      [tB, suspended, 'demo-vert'],
      [tB, archived, 'demo-vert'],
      [tB, unreadable, 'demo-vert'],
      [tA, otherApp, 'other-vert'],
    ];
    for (const [t, s, vertical] of scopes) {
      await host.provisionScope(person, { tenantId: t, scopeId: s, vertical });
      await host.admin.activateScope(person, t, s);
    }
    await host.admin.suspendScope(person, tB, suspended);
    await host.admin.suspendScope(person, tB, archived);
    await host.admin.archiveScope(person, tB, archived);
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      humanStaffActor: async (r) => (r.headers.get(DEV_ACTOR_HEADER) === person ? person : null),
    });
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const read = (body: unknown) =>
    app.request('/sign-in-records/readiness', { method: 'POST', headers: { [DEV_ACTOR_HEADER]: person, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('answers 501 on a host that records no sign-ins', async () => {
    expect((await read({ vertical: 'demo-vert' })).status).toBe(501);
  });

  it('pages the app’s active and suspended scopes, counting those recorded and naming those missing or unread, never an issuer', async () => {
    Object.assign(host.admin, {
      scopeSignIn: async (_actor: unknown, _t: string, s: string) => {
        if (s === unreadable) throw new Error('not_found');
        return records.get(s) ?? null;
      },
    });
    try {
      const pages: { recorded: number; missing: { scopeId: string; status: string }[]; unread: { scopeId: string }[]; next: string | null }[] = [];
      let cursor: string | null = null;
      do {
        const res = await read({ vertical: 'demo-vert', limit: 2, ...(cursor ? { cursor } : {}) });
        expect(res.status).toBe(200);
        const page = (await res.json()) as (typeof pages)[number];
        pages.push(page);
        cursor = page.next;
      } while (cursor);
      // The archived scope and the other app's are not read.
      expect(pages.reduce((n, p) => n + p.recorded, 0)).toBe(2);
      expect(pages.flatMap((p) => p.missing.map((m) => [m.scopeId, m.status]))).toEqual([[without, 'active']]);
      expect(pages.flatMap((p) => p.unread.map((m) => m.scopeId))).toEqual([unreadable]);
      expect(JSON.stringify(pages)).not.toContain('auth.acme.test');
      // A limit past the page's bound is refused, not clamped.
      expect((await read({ vertical: 'demo-vert', limit: 51 })).status).toBe(400);
    } finally {
      delete (host.admin as { scopeSignIn?: unknown }).scopeSignIn;
    }
  });
});
