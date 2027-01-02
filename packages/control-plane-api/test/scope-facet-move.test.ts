import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  AUDITED_CALL_DEADLINE_MS,
  ControlPlaneError,
  createControlPlaneApi,
  DEV_ACTOR_HEADER,
  FACET_ROLLBACK_DEADLINE_MS,
  mintTenantToken,
  SERVICE_TOKEN_HEADER,
  tenantTokenAuth,
  UNSAFE_devPlatformActorAuth,
  VerticalClient,
} from '../src/index.js';
import { SCOPE_STORE_BINDING } from './held-manifest.js';

/**
 * Track B (scope-facets.md §6): staff move one scope into a facet and back. The scope's own deployment
 * does the move (`adapter-cloudflare`'s `scope-facets/move.test.ts` and `move-load-rollback.test.ts`, and the
 * door in vertical-host's `surface.test.ts`); this is the route in front of it: a registration only for an app the selection
 * names, reading, withdrawing and rolling back whatever it says, and every write in the admin log with
 * the scope's own answer.
 */
describe('/tenants/:tenantId/scopes/:scopeId/facet-move (Track B)', () => {
  const staff = platformActorId.parse(ulid());
  const t = tenantId.parse(ulid());
  const t2 = tenantId.parse(ulid());
  const named = scopeId.parse(ulid());
  const other = scopeId.parse(ulid());
  const named2 = scopeId.parse(ulid());
  const preview2 = scopeId.parse(ulid());
  const auth = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
  const TENANT_SECRET = 'test-tenant-token-secret';
  /** The tenant's own credential, confined to `t`: the doors are staff-only. */
  let asTenant: Record<string, string>;
  const calls: string[] = [];
  /** The deployment's registrations, by scope: the attempts each has had. */
  const registered = new Map<string, number>();
  /** The scopes a facet serves now. */
  const moved = new Set<string>();
  /** Scopes whose deployment cannot be resolved (a directory read that throws), and those whose deployment refuses. */
  const unresolvable = new Set<string>();
  const refusing = new Set<string>();
  /** Scopes whose move is past its seal: a withdrawal is refused, and the move finishes. */
  const sealed = new Set<string>();
  /** Scopes whose move stopped by itself, and scopes too large to move. */
  const stopped = new Set<string>();
  const tooLarge = new Set<string>();
  /** The rollbacks by wakes registered, how many were registered afresh, and the scope's refusal when it gives one. */
  const rollingBack = new Map<string, Record<string, unknown>>();
  let asks = 0;
  let rollbackRefused: string | null = null;
  /** Scopes served by a version built before the rollback by wakes. */
  const older = new Set<string>();
  const STOP = { at: '2026-12-16T01:00:00.000Z', reason: 'tries', detail: 'ask again in a quiet hour, or withdraw the move', rows: 1_000, bytes: 1_000_000 } as const;
  const registration = (s: string) => ({
    scopeId: s,
    requestedAt: '2026-12-16T00:00:00.000Z',
    attempts: registered.get(s)!,
    ...(stopped.has(s) ? { copiedTries: 3, stopped: STOP } : {}),
  });
  const deployment = {
    requestFacetMove: async (s: string) => {
      calls.push(`request ${s}`);
      if (refusing.has(s)) throw new ControlPlaneError(503, 'the scope could not arm its wake');
      if (tooLarge.has(s)) return { refused: 'too-large', detail: 'the scope holds 6.0 GB, over the 10.0 GB object limit' };
      registered.set(s, 0);
      return { registered: registration(s) };
    },
    facetMoveState: async (s: string) => ({
      class: moved.has(s) ? 'supervised' : 'object',
      registration: registered.has(s) ? registration(s) : null,
      // A version built before the rollback by wakes says nothing of one.
      ...(older.has(s) ? {} : { rollback: rollingBack.has(s) ? { registration: rollingBack.get(s), progress: { phase: 'copying', run: 'idle', try: 1, copy: 1, pages: 4 } } : null }),
    }),
    requestFacetRollback: async (s: string) => {
      calls.push(`request rollback ${s}`);
      if (rollbackRefused) return { refused: rollbackRefused };
      if (!rollingBack.has(s)) rollingBack.set(s, { scopeId: s, requestedAt: `2026-12-16T00:00:0${asks++}.000Z`, attempts: 0 });
      return { registered: rollingBack.get(s) };
    },
    withdrawFacetRollback: async (s: string) => {
      calls.push(`withdraw rollback ${s}`);
      return rollbackRefused ? { refused: rollbackRefused } : { withdrawn: rollingBack.delete(s) };
    },
    withdrawFacetMove: async (s: string) => {
      calls.push(`withdraw ${s}`);
      if (sealed.has(s)) return { refused: 'sealed' };
      return { withdrawn: registered.delete(s), class: 'object' };
    },
    rollbackScopeFromFacet: async (_t: string, s: string) => {
      calls.push(`rollback ${s}`);
      moved.delete(s);
      return { class: 'object', attempt: 1, pages: 3, batches: 1 };
    },
  } as unknown as VerticalClient;

  let dir: string;
  let host: SqliteScopeHost;
  let app: ReturnType<typeof createControlPlaneApi>;
  const post = (s: string, path: string) => app.request(`/tenants/${t}/scopes/${s}/${path}`, { method: 'POST', headers: auth });
  const audited = async (s: string, tenant = t) =>
    (await host.admin.auditLog(staff, { tenantId: tenant, scopeId: s }))
      .filter((r) => ['requestScopeFacetMove', 'withdrawScopeFacetMove', 'rollBackScopeFacet', 'requestScopeFacetRollback', 'withdrawScopeFacetRollback'].includes(r.action))
      .map((r) => [r.action, r.after]);
  /** The same rows as a set: two rows of one request share a timestamp, so their order is not asserted. */
  const auditedSet = async (s: string, tenant = t) => (await audited(s, tenant)).map((r) => JSON.stringify(r)).sort();
  const rowsOf = (...rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cp-scope-facet-move-'));
    host = new SqliteScopeHost({ dir });
    app = createControlPlaneApi({
      host,
      authenticate: UNSAFE_devPlatformActorAuth(),
      resolveVertical: async (_slug, _actor, on) => {
        if (on && unresolvable.has(on.id)) throw new Error('the directory read failed');
        return deployment;
      },
      scopeFacetMoveApps: new Set(['acme/named']),
      authenticateTenantService: tenantTokenAuth(TENANT_SECRET, platformActorId.parse('01JZ00000000000000000000SV')),
      tenantTokenSecret: TENANT_SECRET,
    });
    asTenant = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(TENANT_SECRET, { tenantId: t, principal: principalId.parse(ulid()) }), 'content-type': 'application/json' };
    await host.admin.createTenant(staff, { id: t, slug: 'facet-co', name: 'Facet Co' });
    await host.admin.createTenant(staff, { id: t2, slug: 'facet-two', name: 'Facet Two' });
    const scopes = [
      [t, named, 'acme/named', undefined],
      [t, other, 'acme/other', undefined],
      [t2, named2, 'acme/named', undefined],
      [t2, preview2, 'acme/named', 'preview'],
    ] as const;
    // Each scope runs a version that has the supervisor class, as every scope a move is registered on does.
    const versions = new Map<string, string>();
    for (const slug of ['acme/named', 'acme/other']) {
      const id = ulid();
      versions.set(slug, id);
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g',
        deploymentRef: null, manifestJson: JSON.stringify({ doClasses: ['ScopeDO', 'SupervisedScopeDO'], bindings: [SCOPE_STORE_BINDING] }),
      });
      await host.admin.admitVersion(staff, id);
    }
    for (const [tenant, s, vertical, kind] of scopes) {
      await host.provisionScope(staff, { tenantId: tenant, scopeId: s, vertical, ...(kind ? { kind } : {}) });
      await host.admin.bindScopeVersion(staff, tenant, s, versions.get(vertical)!);
      await host.admin.activateScope(staff, tenant, s);
    }
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("registers, withdraws and rolls back a named app's scope, each audited with the scope's answer", async () => {
    const registered = await post(named, 'facet-move');
    expect(registered.status).toBe(202);
    expect(await registered.json()).toMatchObject({ registered: { scopeId: named, attempts: 0 } });
    expect((await post(named, 'facet-move/withdraw')).status).toBe(200);
    moved.add(named);
    expect(await (await post(named, 'facet-rollback')).json()).toEqual({ class: 'object', attempt: 1, pages: 3, batches: 1 });
    const state = await app.request(`/tenants/${t}/scopes/${named}/facet-move`, { headers: auth });
    expect(await state.json()).toEqual({ class: 'object', registration: null, rollback: null });
    expect(calls).toEqual([`request ${named}`, `withdraw ${named}`, `rollback ${named}`]);
    expect(await audited(named)).toEqual(
      expect.arrayContaining([
        ['requestScopeFacetMove', { outcome: 'registered' }],
        ['withdrawScopeFacetMove', { outcome: 'withdrawn', class: 'object' }],
        ['rollBackScopeFacet', { outcome: 'rolled-back', class: 'object' }],
      ]),
    );
  });

  it("refuses to register an app the selection does not name, asking nothing, and still withdraws and rolls back", async () => {
    calls.length = 0;
    const refused = await post(other, 'facet-move');
    expect(refused.status).toBe(409);
    expect((await refused.json()).detail).toMatch(/not selected for scope moves into a facet/);
    expect((await post(other, 'facet-move/withdraw')).status).toBe(200);
    // Moved while the app was named, then taken out of the selection: the way back stays open.
    moved.add(other);
    expect(await (await post(other, 'facet-rollback')).json()).toEqual({ class: 'object', attempt: 1, pages: 3, batches: 1 });
    expect(calls).toEqual([`withdraw ${other}`, `rollback ${other}`]);
    // An `asked` row before each call, then the scope's answer.
    expect(await auditedSet(other)).toEqual(
      rowsOf(
        ['withdrawScopeFacetMove', { outcome: 'asked' }],
        ['withdrawScopeFacetMove', { outcome: 'not-registered', class: 'object' }],
        ['rollBackScopeFacet', { outcome: 'asked' }],
        ['rollBackScopeFacet', { outcome: 'rolled-back', class: 'object' }],
      ),
    );
  });

  it('answers a rollback of a scope no facet serves without asking it, naming a move still registered, and registers nothing', async () => {
    calls.length = 0;
    moved.delete(other);
    registered.delete(other);
    const before = (await audited(other)).length;
    const notMoved = await post(other, 'facet-rollback');
    expect(notMoved.status).toBe(409);
    expect(await notMoved.json()).toMatchObject({ reason: 'not-moved', detail: expect.stringMatching(/nothing to roll back/) });
    registered.set(other, 0);
    const pending = await post(other, 'facet-rollback');
    expect(pending.status).toBe(409);
    expect(await pending.json()).toMatchObject({ reason: 'move-registered', detail: expect.stringMatching(/has not finished: withdraw it/) });
    expect(calls).toEqual([]);
    expect(registered.get(other)).toBe(0);
    expect(await audited(other)).toHaveLength(before);
    registered.delete(other);
  });

  it('refuses a withdrawal past the seal in words that say the move finishes and a rollback is the way back, alone and in a wave', async () => {
    registered.set(named, 0);
    sealed.add(named);
    const refused = await post(named, 'facet-move/withdraw');
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'sealed', detail: expect.stringMatching(/past its seal.*will finish.*nothing was withdrawn.*Roll the scope back/) });
    expect(await audited(named)).toContainEqual(['withdrawScopeFacetMove', { outcome: 'sealed' }]);
    const answer = await (await wave({ vertical: 'acme/named', tenantIds: [t], action: 'withdraw' })).json();
    expect(answer.scopes).toEqual([{ tenantId: t, scopeId: named, outcome: 'sealed' }]);
    sealed.delete(named);
    registered.delete(named);
  });

  const wave = (body: object) => app.request('/facet-moves', { method: 'POST', headers: auth, body: JSON.stringify(body) });
  const progress = async (query: string) => (await app.request(`/facet-moves/progress?vertical=acme%2Fnamed&${query}`, { headers: auth })).json();

  it("registers a wave over its tenants' primary scopes, reads it page by page, and pauses it by withdrawing", async () => {
    calls.length = 0;
    const asked = await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'request' });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ action: 'request', counts: { registered: 2 } });
    // The preview is not a scope a wave moves: it is never asked.
    expect(calls.sort()).toEqual([`request ${named}`, `request ${named2}`].sort());
    expect(await auditedSet(named2, t2)).toEqual(rowsOf(['requestScopeFacetMove', { outcome: 'asked' }], ['requestScopeFacetMove', { outcome: 'registered' }]));

    registered.set(named2, 2); // a wake tried it twice
    const first = await progress(`tenantId=${t}&tenantId=${t2}&limit=1`);
    expect(first.scopes).toHaveLength(1);
    const second = await progress(`tenantId=${t}&tenantId=${t2}&limit=1&cursor=${first.nextCursor}`);
    expect([...first.scopes, ...second.scopes].map((s: { scopeId: string; standing: string }) => [s.scopeId, s.standing]).sort()).toEqual(
      [[named, 'registered'], [named2, 'retrying']].sort(),
    );
    expect(second.nextCursor).toBeNull();

    expect(await (await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'withdraw' })).json()).toMatchObject({ counts: { withdrawn: 2 } });
    expect((await progress(`tenantId=${t}&tenantId=${t2}`)).counts).toEqual({ object: 2, registered: 0, retrying: 0, stopped: 0, supervised: 0, unreachable: 0 });
  });

  it('shows staff a move that stopped by itself, with its reason and rows, and relays a size refusal in its own words', async () => {
    registered.set(named2, 3);
    stopped.add(named2);
    const page = await progress(`tenantId=${t2}`);
    expect(page.scopes).toEqual([
      { tenantId: t2, scopeId: named2, standing: 'stopped', attempts: 3, stopped: { reason: 'tries', detail: STOP.detail, rows: 1_000 } },
    ]);
    expect(page.counts).toMatchObject({ stopped: 1 });
    stopped.delete(named2);
    registered.delete(named2);

    tooLarge.add(named2);
    const refused = await app.request(`/tenants/${t2}/scopes/${named2}/facet-move`, { method: 'POST', headers: auth });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ reason: 'too-large', detail: expect.stringMatching(/too-large: the scope holds 6\.0 GB.*nothing was registered/) });
    tooLarge.delete(named2);
  });

  it('rolls back only the moved scopes of a wave, and tells a still-registered move apart, auditing only the rollback', async () => {
    calls.length = 0;
    moved.add(named2);
    registered.set(named, 0);
    const before = (await audited(named)).length;
    const answer = await (await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'rollback' })).json();
    expect(answer.counts).toEqual({ 'rolled-back': 1, 'move-registered': 1 });
    expect(calls).toEqual([`rollback ${named2}`]);
    expect(await audited(named2, t2)).toContainEqual(['rollBackScopeFacet', { outcome: 'rolled-back', class: 'object' }]);
    expect(await audited(named)).toHaveLength(before);

    registered.delete(named);
    expect((await (await wave({ vertical: 'acme/named', tenantIds: [t], action: 'rollback' })).json()).scopes).toEqual([
      { tenantId: t, scopeId: named, outcome: 'not-moved', class: 'object' },
    ]);
  });

  it("keeps one scope's failure in its own entry, audits a failed call, and refuses a malformed wave with 400", async () => {
    calls.length = 0;
    registered.clear();
    unresolvable.add(named);
    refusing.add(named2);
    const answer = await (await wave({ vertical: 'acme/named', tenantIds: [t, t2], action: 'request' })).json();
    expect(answer.counts).toEqual({ failed: 1, 'failed-503': 1 });
    // A failed call may have changed the scope, so it leaves a row; an unresolved deployment was never asked.
    expect(await auditedSet(named2, t2)).toEqual(
      expect.arrayContaining(rowsOf(['requestScopeFacetMove', { outcome: 'asked' }], ['requestScopeFacetMove', { outcome: 'failed-503' }])),
    );
    expect(calls).toEqual([`request ${named2}`]);
    const page = await progress(`tenantId=${t}&tenantId=${t2}`);
    expect(page.counts).toMatchObject({ unreachable: 1, object: 1 });
    unresolvable.clear();
    refusing.clear();

    calls.length = 0;
    const malformed = await app.request('/facet-moves', { method: 'POST', headers: auth, body: '{"vertical":' });
    expect(malformed.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it('refuses a wave of new moves for an app the selection does not name, asking nothing, and still rolls one back', async () => {
    calls.length = 0;
    moved.delete(other);
    registered.set(other, 0);
    expect((await wave({ vertical: 'acme/other', tenantIds: [t], action: 'request' })).status).toBe(409);
    expect(calls).toEqual([]);
    // Registered and not yet moved: listed as such, and the rollback wave starts no move.
    expect((await (await wave({ vertical: 'acme/other', tenantIds: [t], action: 'rollback' })).json()).scopes).toEqual([
      { tenantId: t, scopeId: other, outcome: 'move-registered', class: 'object' },
    ]);
    registered.delete(other);
    moved.add(other);
    expect(await (await wave({ vertical: 'acme/other', tenantIds: [t], action: 'rollback' })).json()).toMatchObject({ counts: { 'rolled-back': 1 } });
    expect(calls).toEqual([`rollback ${other}`]);
    moved.delete(other);
  });

  it("refuses the tenant's own credential at every write door, asking nothing", async () => {
    calls.length = 0;
    moved.add(other);
    for (const path of ['facet-move', 'facet-rollback', 'facet-rollback/request', 'facet-rollback/withdraw']) {
      expect((await app.request(`/tenants/${t}/scopes/${other}/${path}`, { method: 'POST', headers: asTenant })).status).toBe(403);
    }
    for (const action of ['request', 'rollback']) {
      const res = await app.request('/facet-moves', { method: 'POST', headers: asTenant, body: JSON.stringify({ vertical: 'acme/other', tenantIds: [t], action }) });
      expect(res.status).toBe(403);
    }
    expect(calls).toEqual([]);
    moved.delete(other);
  });

  it("registers one rollback by the scope's own wakes however often it is asked, shows how far it came, and withdraws it, for an app the selection does not name", async () => {
    calls.length = 0;
    moved.add(other);
    const before = (await auditedSet(other)).length;
    const first = await post(other, 'facet-rollback/request');
    expect(first.status).toBe(202);
    const asked = await first.json();
    expect(asked).toMatchObject({ registered: { scopeId: other, attempts: 0 } });
    expect(await (await post(other, 'facet-rollback/request')).json()).toEqual(asked);
    const state = await (await app.request(`/tenants/${t}/scopes/${other}/facet-move`, { headers: auth })).json();
    expect(state).toMatchObject({ class: 'supervised', rollback: { registration: asked.registered, progress: { phase: 'copying', pages: 4 } } });
    rollingBack.set(other, { ...asked.registered, attempts: 3, lastError: 'busy', stopped: STOP });
    const page = await (await app.request(`/facet-moves/progress?vertical=acme%2Fother&tenantId=${t}`, { headers: auth })).json();
    expect(page.scopes).toEqual([{ tenantId: t, scopeId: other, standing: 'supervised', rollback: { attempts: 3, lastError: 'busy', stopped: STOP.detail } }]);
    expect(await (await post(other, 'facet-rollback/withdraw')).json()).toEqual({ withdrawn: true });
    expect(await (await post(other, 'facet-rollback/withdraw')).json()).toEqual({ withdrawn: false });
    expect(calls).toEqual([...Array(2).fill(`request rollback ${other}`), ...Array(2).fill(`withdraw rollback ${other}`)]);
    const rows = await auditedSet(other);
    expect(rows).toHaveLength(before + 8);
    expect(rows).toEqual(expect.arrayContaining(rowsOf(
      ['requestScopeFacetRollback', { outcome: 'asked' }],
      ['requestScopeFacetRollback', { outcome: 'registered' }],
      ['withdrawScopeFacetRollback', { outcome: 'asked' }],
      ['withdrawScopeFacetRollback', { outcome: 'withdrawn' }],
      ['withdrawScopeFacetRollback', { outcome: 'not-registered' }],
    )));
    moved.delete(other);
  });

  it('refuses a rollback by wakes in words where none can run, asking nothing and leaving no row', async () => {
    calls.length = 0;
    const before = (await audited(other)).length;
    const refusal = async (path: string) => {
      const res = await post(other, `facet-rollback/${path}`);
      return [res.status, await res.json()] as const;
    };
    expect(await refusal('request')).toMatchObject([409, { reason: 'not-moved', detail: expect.stringMatching(/nothing to roll back/) }]);
    registered.set(other, 0);
    expect(await refusal('request')).toMatchObject([409, { reason: 'move-registered', detail: expect.stringMatching(/has not finished: withdraw it/) }]);
    registered.delete(other);
    // A version built before the door, which answers the older calls and would not run a rollback by wakes.
    moved.add(other);
    older.add(other);
    for (const path of ['request', 'withdraw']) {
      expect(await refusal(path)).toMatchObject([409, { reason: 'rollback-by-wakes-unsupported', detail: expect.stringMatching(/built before that was possible/) }]);
    }
    older.delete(other);
    expect(calls).toEqual([]);
    expect(await audited(other)).toHaveLength(before);

    // The scope's own refusals, each in words and in the log.
    for (const [path, reason, words] of [
      ['request', 'not-moved', /has not finished/],
      ['request', 'no-class', /no supervisor class/],
      ['withdraw', 'sealed', /past its seal.*will finish/],
      ['withdraw', 'held', /holds the scope now/],
    ] as const) {
      rollbackRefused = reason;
      expect(await refusal(path)).toMatchObject([409, { reason, detail: expect.stringMatching(words) }]);
      expect(await audited(other)).toContainEqual([path === 'request' ? 'requestScopeFacetRollback' : 'withdrawScopeFacetRollback', { outcome: reason }]);
    }
    rollbackRefused = null;
    moved.delete(other);
  });

  it('bounds the short calls at the audited deadline and a rollback, which copies, at its own', async () => {
    // A deployment that never answers: each exchange ends only when its signal aborts.
    const aborted: string[] = [];
    const client = new VerticalClient({
      platformSecret: 'secret',
      fetch: ((url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => {
            aborted.push(new URL(url).pathname);
            reject(init!.signal!.reason);
          });
        })) as unknown as typeof fetch,
    });
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const read = client.facetMoveState(s).catch((e: unknown) => e);
      const rollback = client.rollbackScopeFromFacet(t, s).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(AUDITED_CALL_DEADLINE_MS);
      expect(await read).toMatchObject({ status: 504 });
      expect(aborted).toEqual(['/internal/facet-move']);
      await vi.advanceTimersByTimeAsync(FACET_ROLLBACK_DEADLINE_MS - AUDITED_CALL_DEADLINE_MS - 1);
      expect(aborted).toEqual(['/internal/facet-move']);
      await vi.advanceTimersByTimeAsync(1);
      expect(await rollback).toMatchObject({ status: 504 });
      expect(aborted).toEqual(['/internal/facet-move', '/internal/facet-rollback']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('registers nothing on a scope with neither a script nor a version on record, and asks it nothing', async () => {
    const s = scopeId.parse(ulid());
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: 'acme/named' });
    await host.admin.activateScope(staff, t, s);
    calls.length = 0;
    const refused = await post(s, 'facet-move');
    expect(refused.status).toBe(409);
    expect((await refused.json()).detail).toMatch(/no version is on record as serving this scope.*serve the scope first.*nothing was registered/);
    expect(calls).toEqual([]);
    expect(await audited(s)).toEqual([]);
  });
});
