import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { CARRIED_AWAY_KEY, ulid } from '@substrat-run/kernel';
import { platformActorId, scopeId, tenantId } from '@substrat-run/contracts';
import { ControlPlaneError, createControlPlaneApi, DEV_ACTOR_HEADER, SERVICE_TOKEN_HEADER, tenantTokenAuth, UNSAFE_devPlatformActorAuth, type VerticalClient } from '../src/index.js';

/**
 * `GET /tenants/:t/scopes/:s/copies`: a scope's whole copy ledger (#1722, #3353), read by staff before
 * any script it names is deleted. It answers every entry in every state and writes nothing.
 */
describe('a scope’s copy ledger, read by staff', () => {
  const SECRET = 'test-tenant-token-secret';
  const staff = platformActorId.parse(ulid());
  const headers = { [DEV_ACTOR_HEADER]: staff };
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const move = ulid();
  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;

  const read = (scope: string, h: Record<string, string> = headers) => app.request(`/tenants/${t}/scopes/${scope}/copies`, { headers: h });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-copies-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      authenticateBuilder: (req) => (req.headers.get('x-test-builder') ? { actor: staff, tenantId: t, tenantSlug: 'acme' } : null),
      authenticateTenantService: tenantTokenAuth(SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: SECRET,
    });
    await host.admin.createTenant(staff, { id: t, slug: 'acme', name: 'acme' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'todo' });
    await host.admin.recordScopeScriptCopy(staff, t, s, 'todo-old', move, { role: 'source' });
    await host.admin.backfillScopeScriptCopy(staff, t, s, 'todo-older');
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('answers every entry with its script and state, and changes none of them', async () => {
    const before = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: s });
    const res = await read(s);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scopeId: string; copies: { scriptRef: string; state: string; role: string | null }[] };
    expect(body.scopeId).toBe(s);
    expect(body.copies.map(({ scriptRef, state, role }) => ({ scriptRef, state, role }))).toEqual([
      { scriptRef: 'todo-old', state: 'pending', role: 'source' },
      { scriptRef: 'todo-older', state: 'retained', role: null },
    ]);
    expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: s })).toEqual(before);
  });

  it('refuses an unknown scope', async () => {
    expect((await read(ulid())).status).toBe(404);
  });

  it('is not open to a tenant credential', async () => {
    const minted = await app.request('/tenant-tokens', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ tenantId: t }),
    });
    const { token } = (await minted.json()) as { token: string };
    expect((await read(s, { [SERVICE_TOKEN_HEADER]: token })).status).toBe(403);
    // Nor is the fleet's list of kept copies, to it or to a builder.
    const kept = async (h: Record<string, string>) => (await app.request('/scope-copies/kept', { headers: h })).status;
    expect([await kept(headers), await kept({ [SERVICE_TOKEN_HEADER]: token }), await kept({ 'x-test-builder': '1' })]).toEqual([200, 403, 403]);
    const settled = async (h: Record<string, string>) => (await app.request('/scope-copies/settled-in-facets', { headers: h })).status;
    expect([await settled(headers), await settled({ [SERVICE_TOKEN_HEADER]: token }), await settled({ 'x-test-builder': '1' })]).toEqual([200, 403, 403]);
  });

  it('lists the settled copies whose script has the rows in a facet, a page at a time, and changes none', async () => {
    const mark = (to: string) => ({ rows: [[CARRIED_AWAY_KEY, JSON.stringify({ to, at: '2026-12-01T00:00:00.000Z' })]] });
    /** By script: what it answers of the scope, and its store's mark. */
    const scripts: Record<string, { state?: object; mark?: { rows: unknown[][] }; status?: number }> = {
      held: { state: { class: 'supervised', registration: null, keptCopy: null } },
      'not-reached': { state: { class: 'supervised', registration: null, keptCopy: null }, mark: mark('scope-class:supervised') },
      'really-wiped': { state: { class: 'supervised', registration: null, keptCopy: null }, mark: mark('todo-new') },
      'object-form': { state: { class: 'object', registration: null, keptCopy: null }, mark: mark('todo-new') },
      'left-in-facet': { state: { class: 'object', registration: null, keptCopy: 'facet' } },
      'too-old': { status: 501 },
      'says-no-mark': { state: { class: 'object', registration: null } },
      silent: { status: 502 },
      'still-open': { state: { class: 'supervised', registration: null, keptCopy: null } },
      'served-here': { state: { class: 'supervised', registration: null, keptCopy: null } },
    };
    const reader = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVerticalRef: async (ref) => ({
        facetMoveState: async () => {
          const at = scripts[ref]!;
          if (at.status) throw new ControlPlaneError(at.status, 'no');
          return at.state;
        },
        readTombstoneTable: async () => ({ table: '_substrat_meta', columns: ['key', 'value'], rows: scripts[ref]!.mark?.rows ?? [] }),
      }) as unknown as VerticalClient,
    });
    const moved = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: moved, vertical: 'todo' });
    await host.admin.setScopeServingRef(staff, t, moved, 'served-here');
    for (const ref of Object.keys(scripts)) {
      const id = ulid();
      await host.admin.recordScopeScriptCopy(staff, t, moved, ref, id, { role: 'source' });
      await host.admin.settleScopeScriptCopy(staff, t, moved, ref, id, 'done', { loadStamp: null, revision: null });
    }
    await host.admin.recordScopeScriptCopy(staff, t, moved, 'still-open', ulid(), { role: 'source' });
    const before = await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: moved });
    const found: Record<string, string> = {};
    let asked = 0;
    let cursor: string | null = null;
    do {
      const res = await reader.request(`/scope-copies/settled-in-facets?limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { headers });
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { asked: number; copies: { scriptRef: string; rows: string }[]; nextCursor: string | null };
      for (const row of body.copies) found[row.scriptRef] = row.rows;
      asked += body.asked;
      cursor = body.nextCursor;
    } while (cursor);
    expect(found).toEqual({ held: 'held', 'not-reached': 'not-reached', 'left-in-facet': 'held', 'too-old': 'unknown', 'says-no-mark': 'unknown', silent: 'unread' });
    expect(asked).toBe(Object.keys(scripts).length);
    expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t, scopeId: moved })).toEqual(before);
  });
});
