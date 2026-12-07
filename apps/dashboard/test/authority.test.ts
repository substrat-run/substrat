import { describe, it, expect } from 'vitest';
import { PLATFORM_IDENTITY_PROVIDER, principalId, scopeId, substratError, tenantId, toProblem } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { TenantNarrowedControlPlane, ControlPlaneError } from '../src/authority.js';
import { LOGS_INCOMPLETE_HEADER } from '@substrat-run/control-plane-api';

/**
 * The §4 seam (docs/architecture/dashboard.md): the Dashboard effects provisioning on the
 * shared control plane, but ONLY inside the caller's own tenant. The tenant is pinned
 * at construction, so operation code cannot name another. These tests exercise that the
 * pinned tenant is injected on every write, the routes/headers are right, and idempotent
 * creates tolerate a conflict.
 *
 * What they do NOT prove, and what #977 is about: that the plane would refuse this seam
 * if it asked for a different tenant. That property belongs to the credential and is
 * asserted where it is enforced — `packages/control-plane-api/test/tenant-token.test.ts`.
 * A test here can only ever show the dashboard sending the id it meant to send.
 */
describe('TenantNarrowedControlPlane — the tenant-narrowed authority seam', () => {
  const T = tenantId.parse(ulid());
  const S = scopeId.parse(ulid());
  const owner = principalId.parse(ulid());

  interface Call { url: string; method: string; body: unknown; token: string | null }

  function harness(status = 200, payload: unknown = {}) {
    const calls: Call[] = [];
    const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(url),
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(init.body as string) : undefined,
        token: headers.get('x-service-token'),
      });
      return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 'secret-token',
      tenantId: T,
      fetch,
    });
    return { cp, calls };
  }

  it('injects the pinned tenant + service token on every write, at the right routes', async () => {
    const { cp, calls } = harness();
    await cp.ensureTenant('t-acme', 'Acme');
    await cp.grantEntitlement('callout');
    await cp.provisionScope({ scopeId: S, slug: 'acme-hr', name: 'Acme HR', vertical: 'callout', jurisdiction: 'global' });
    await cp.provisionInstance('callout', { scopeId: S, owner, slug: 'acme-hr', name: 'Acme HR' });
    await cp.activateScope(S);
    await cp.bindHostname({ hostname: 'acme-hr.global.substrat.run', scopeId: S, surface: 'app', canonical: true });
    await cp.setHostnameStatus('acme-hr.global.substrat.run', 'active');

    // Every request carried the service credential.
    expect(calls.every((c) => c.token === 'secret-token')).toBe(true);

    // The tenant is the pinned one, everywhere it appears — in the path or the body.
    const tenantCreate = calls[0]!;
    expect(tenantCreate.url).toBe('https://cp/api/tenants');
    expect((tenantCreate.body as { id: string }).id).toBe(T);

    expect(calls[1]!.url).toBe(`https://cp/api/tenants/${T}/entitlements/callout`);
    expect(calls[1]!.method).toBe('PUT');

    const provScope = calls[2]!;
    expect(provScope.url).toBe('https://cp/api/scopes');
    expect((provScope.body as { tenantId: string }).tenantId).toBe(T);

    const provInstance = calls[3]!;
    expect(provInstance.url).toBe('https://cp/api/verticals/callout/instances');
    expect((provInstance.body as { tenantId: string; owner: string }).tenantId).toBe(T);
    expect((provInstance.body as { owner: string }).owner).toBe(owner);

    expect(calls[4]!.url).toBe(`https://cp/api/tenants/${T}/scopes/${S}/activate`);

    const bind = calls[5]!;
    expect(bind.url).toBe('https://cp/api/hostnames');
    expect((bind.body as { tenantId: string; region: null; canonical: boolean }).tenantId).toBe(T);
    expect((bind.body as { region: null }).region).toBe(null);
    expect((bind.body as { canonical: boolean }).canonical).toBe(true);

    expect(calls[6]!.url).toBe('https://cp/api/hostnames/acme-hr.global.substrat.run/status');
    expect(calls[6]!.method).toBe('PATCH');
  });

  it('connection methods stay pinned to the tenant and never send a vertical', async () => {
    const { cp, calls } = harness(200, []);
    await cp.listConnections({ vertical: 'acme-crm', provider: 'scrive' });
    await cp.upsertConnection({
      scopeId: S,
      provider: 'scrive',
      label: 'Scrive (testbed)',
      secret: { clientId: 'a', clientSecret: 'b', tokenId: 'c', tokenSecret: 'd' },
      grants: ['protocol:record-signature'],
      createdBy: owner,
    });
    await cp.revokeConnection('01JZ00000000000000000000CN');

    expect(calls[0]!.url).toBe(`https://cp/api/tenants/${T}/connections?vertical=acme-crm&provider=scrive`);
    expect(calls[0]!.method).toBe('GET');

    const upsert = calls[1]!;
    expect(upsert.url).toBe(`https://cp/api/tenants/${T}/connections`);
    expect(upsert.method).toBe('POST');
    // The vertical is re-derived plane-side from the scope record — the body names the
    // scope, never a tenant or a vertical.
    expect(upsert.body).toEqual({
      scopeId: S,
      provider: 'scrive',
      label: 'Scrive (testbed)',
      secret: { clientId: 'a', clientSecret: 'b', tokenId: 'c', tokenSecret: 'd' },
      grants: ['protocol:record-signature'],
      createdBy: owner,
    });
    expect(calls[2]!.url).toBe(`https://cp/api/tenants/${T}/connections/01JZ00000000000000000000CN`);
    expect(calls[2]!.method).toBe('DELETE');
    expect(calls.every((c) => c.token === 'secret-token')).toBe(true);
  });

  it('reads connector calls only through the pinned tenant path', async () => {
    const { cp, calls } = harness(200, { buckets: [{ provider: 'mail', start: '2026-09-22T10:00:00Z', bucketMinutes: 15, calls: 2, errors: 1, durationP95: 80 }] });
    const rows = await cp.connectorCallsSeries({ hours: 1, since: '2026-09-22T10:00:00Z', until: '2026-09-22T11:00:00Z' });
    expect(calls[0]!.url).toBe(`https://cp/api/tenants/${T}/connections/calls?hours=1&since=2026-09-22T10%3A00%3A00Z&until=2026-09-22T11%3A00%3A00Z`);
    expect(rows[0]).toMatchObject({ provider: 'mail', calls: 2, errors: 1, durationP95: 80 });
  });

  it('reads public reads (D-86) only through the pinned tenant path, a missing count as 0', async () => {
    const { cp, calls } = harness(200, { rows: [{ app: 'shop', host: 'example.org', reads: 3, bytes: 900 }] });
    const rows = await cp.publicReads({ hours: 24 });
    expect(calls[0]!.url).toBe(`https://cp/api/tenants/${T}/public-reads?hours=24`);
    expect(rows).toEqual([{ app: 'shop', host: 'example.org', reads: 3, bytes: 900, capped: 0, overBudget: 0 }]);
  });

  it('the inspection reads (#605) are tenant-pinned, and only ask for live state when told to', async () => {
    const { cp, calls } = harness(200, []);
    const CN = '01JZ00000000000000000000CN';
    await cp.verifyConnection(CN);
    await cp.connectionActivity(CN);
    await cp.connectionActivity(CN, { live: true });
    await cp.connectionActivity(CN, { source: 'provider' });
    await cp.connectionCredential(CN);
    await cp.listConnectionGrants();

    // Verify REACHES OUT (it spends a call at the provider and writes health), so it is
    // a POST — not the safe, cacheable read a GET promises.
    expect(calls[0]!).toMatchObject({ url: `https://cp/api/tenants/${T}/connections/${CN}/verify`, method: 'POST' });
    // The ledger's own view by default; the provider is only read when asked.
    expect(calls[1]!).toMatchObject({ url: `https://cp/api/tenants/${T}/connections/${CN}/activity`, method: 'GET' });
    expect(calls[2]!.url).toBe(`https://cp/api/tenants/${T}/connections/${CN}/activity?live=1`);
    // The other question: the provider's own archive, not what we sent.
    expect(calls[3]!.url).toBe(`https://cp/api/tenants/${T}/connections/${CN}/activity?source=provider`);
    expect(calls[4]!.url).toBe(`https://cp/api/tenants/${T}/connections/${CN}/credential`);
    expect(calls[5]!.url).toBe(`https://cp/api/tenants/${T}/connection-grants`);
    // #1232: the sweep record is tenant-pinned like every read on this seam.
    await cp.listSweepRuns({ kind: 'connector', connectionId: CN, limit: 20 });
    expect(calls[calls.length - 1]!.url).toBe(
      `https://cp/api/sweep-runs?tenantId=${T}&kind=connector&connectionId=${CN}&limit=20`,
    );
    // …and the schedule-health reads carry their narrowing the same way.
    await cp.listSweepRuns({ kind: 'freshness', unit: 'sc1:receipt.landed', limit: 20 });
    expect(calls[calls.length - 1]!.url).toBe(
      `https://cp/api/sweep-runs?tenantId=${T}&kind=freshness&unit=${encodeURIComponent('sc1:receipt.landed')}&limit=20`,
    );
    await cp.listSweepRuns({ kind: 'schedule', unit: 'sc1:op/tick', outcome: 'ok', limit: 20 });
    expect(calls[calls.length - 1]!.url).toBe(
      `https://cp/api/sweep-runs?tenantId=${T}&kind=schedule&unit=${encodeURIComponent('sc1:op/tick')}&outcome=ok&limit=20`,
    );
    expect(calls.every((c) => c.token === 'secret-token')).toBe(true);
  });

  it('listSweepRuns walks capped pages — an ask past LIST_PAGE_MAX is a cursor walk, never one oversized request', async () => {
    // The route refuses limit > LIST_PAGE_MAX with a 400 the skew guard would
    // swallow into [] — so the regression this pins is: page-sized requests,
    // cursor threaded, all rows kept, including the one beyond the first page.
    const pageA = Array.from({ length: 200 }, (_, i) => ({ id: `A${String(i).padStart(4, '0')}` }));
    const pageB = [{ id: 'BEYOND-THE-FIRST-PAGE' }];
    const urls: string[] = [];
    const fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      urls.push(u);
      const body = urls.length === 1 ? { entries: pageA, nextCursor: pageA[199]!.id } : { entries: pageB, nextCursor: null };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 'secret-token',
      tenantId: T,
      fetch,
    });

    const rows = await cp.listSweepRuns({ kind: 'connector', since: '2026-09-06T00:00:00.000Z', limit: 500 });
    expect(rows).toHaveLength(201);
    expect(rows[200]!.id).toBe('BEYOND-THE-FIRST-PAGE');
    // Every request stayed inside the cap, and the second carried the cursor.
    expect(urls[0]).toContain('limit=200');
    expect(urls[0]).not.toContain('cursor=');
    expect(urls[1]).toContain('limit=200');
    expect(urls[1]).toContain(`cursor=${pageA[199]!.id}`);
  });

  it('deadLetters hands back both call ids untouched, null included (#1525)', async () => {
    // The dashboard worker relays this page as-is, so the seam must not narrow a row to
    // the fields it knew about: `attemptInvocationId` arrived after the list did, and a
    // dropped one reads in the browser as "no call recorded" — a null that is a lie.
    const row = (n: string, attemptInvocationId: string | null) => ({
      eventId: `E${n}`,
      eventType: 'order.completed',
      occurredAt: '2026-09-20T10:00:00.000Z',
      entity: { entityType: 'order', entityId: `O${n}` },
      invocationId: 'inv_emit',
      attemptInvocationId,
      consumer: 'executor:x',
      at: '2026-09-20T10:05:00.000Z',
      error: 'boom',
      attempts: 3,
    });
    const page = { entries: [row('1', 'inv_drain'), row('2', null)], nextCursor: null };
    const fetch = (async () =>
      new Response(JSON.stringify(page), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof globalThis.fetch;
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 'secret-token',
      tenantId: T,
      fetch,
    });
    const got = await cp.deadLetters(scopeId.parse(ulid()));
    expect(got).toEqual(page);
    expect(got.entries.map((e) => e.attemptInvocationId)).toEqual(['inv_drain', null]);
  });

  it('a bounded list read says whether it reached the end — the fact the rollup ranks on (#1238)', async () => {
    // `listOpsFailures`/`listSweepRuns` return rows and swallow a skew error, so zero
    // rows has three causes a caller cannot tell apart: an empty window, a window
    // with older rows behind it, and no read at all. The fleet rollup turns each into
    // a different verdict, so the read has to state which one happened.
    const page = (n: number, cursor: string | null) => ({
      entries: Array.from({ length: n }, (_, i) => ({ id: `F${String(i).padStart(4, '0')}` })),
      nextCursor: cursor,
    });

    // Reached the end: the plane answered with no cursor left.
    const done = harness(200, page(3, null));
    await expect(done.cp.readOpsFailures({ since: '2026-09-10T00:00:00.000Z', until: '2026-09-11T00:00:00.000Z', limit: 400 })).resolves.toMatchObject({
      complete: true,
      failed: false,
    });
    // `since` is forwarded — the window the rollup asked for, not the whole record.
    expect(done.calls[0]!.url).toBe(
      `https://cp/api/ops-failures?tenantId=${T}&since=${encodeURIComponent('2026-09-10T00:00:00.000Z')}&until=${encodeURIComponent('2026-09-11T00:00:00.000Z')}&limit=200`,
    );

    // Stopped at the cap with a cursor still pending: a window, not the record.
    const truncated = harness(200, page(200, 'MORE'));
    const cut = await truncated.cp.readOpsFailures({ limit: 400 });
    expect(cut.entries).toHaveLength(400);
    expect(cut).toMatchObject({ complete: false, failed: false });

    // The read did not happen at all (a plane predating the route) — still no throw,
    // but never mistakable for an empty window.
    const broken = harness(404, { error: 'not found' });
    await expect(broken.cp.readSweepRuns({ limit: 400 })).resolves.toEqual({
      entries: [],
      complete: false,
      failed: true,
    });
  });

  // #618: the platform runs a hosted vertical's connectors, so the record of what it sent
  // and what came back is an INTENT journal on the scope — not anything the connection row
  // holds. This is the read that reaches it, pinned to the tenant like every other.
  it('the intent journal is tenant-pinned and narrowed to one provider (#618)', async () => {
    const { cp, calls } = harness(200, []);
    await cp.scopeIntents(S);
    await cp.scopeIntents(S, { kind: 'connector:scrive', limit: 20 });
    expect(calls[0]!).toMatchObject({ url: `https://cp/api/tenants/${T}/scopes/${S}/intents`, method: 'GET' });
    expect(calls[1]!.url).toBe(`https://cp/api/tenants/${T}/scopes/${S}/intents?kind=connector%3Ascrive&limit=20`);
    expect(calls.every((c) => c.token === 'secret-token')).toBe(true);
  });

  it('listScopes reads GET /scopes narrowed to the pinned tenant + vertical (Data-tab switcher)', async () => {
    const { cp, calls } = harness(200, {
      entries: [{ id: S, tenantId: T, name: 'Cafe', status: 'active', vertical: 'manyfold' }],
      nextCursor: null,
    });
    const scopes = await cp.listScopes('manyfold');

    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.token).toBe('secret-token');
    // Complete-list semantics: the wrapper walks max-size pages until the cursor runs out.
    expect(calls[0]!.url).toBe(`https://cp/api/scopes?tenantId=${T}&vertical=manyfold&limit=200`);
    expect(scopes).toEqual([{ id: S, tenantId: T, name: 'Cafe', status: 'active', vertical: 'manyfold' }]);
  });

  it('list reads WALK the CP’s `{entries, nextCursor}` pages to completion (the #458 envelope)', async () => {
    // Two pages: the first hands back a cursor, the second ends the walk. The wrapper
    // must follow it — internal callers rely on complete-list semantics.
    const pages = [
      { entries: [{ id: 'h1', tenantId: T, name: 'One', status: 'active', vertical: 'manyfold' }], nextCursor: 'h1' },
      { entries: [{ id: 'h2', tenantId: T, name: 'Two', status: 'active', vertical: 'manyfold' }], nextCursor: null },
    ];
    const calls: string[] = [];
    const fetch = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(JSON.stringify(pages[calls.length - 1] ?? { entries: [], nextCursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 'secret-token',
      tenantId: T,
      fetch,
    });
    const scopes = await cp.listScopes('manyfold');
    expect(scopes.map((s) => s.id)).toEqual(['h1', 'h2']);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('cursor=h1');
  });

  it('listVersionsPage returns the page envelope VERBATIM (the per-app Deployments walk)', async () => {
    const { cp, calls } = harness(200, {
      entries: [{ id: 'v2', version: '0.2.0', admission: 'admitted', admissionNote: null, deploymentRef: null, createdAt: 'now' }],
      nextCursor: 'v2',
    });
    const page = await cp.listVersionsPage('acme/helpdesk', { limit: 1, order: 'desc' });
    expect(calls[0]!.url).toBe('https://cp/api/verticals/acme%2Fhelpdesk/versions?limit=1&order=desc');
    expect(page.nextCursor).toBe('v2');
    expect(page.entries.map((v) => v.id)).toEqual(['v2']);

    // An unknown/unowned slug (404) reads as an exhausted empty page, mirroring listVersions' [].
    const missing = harness(404, { error: 'not found' });
    expect(await missing.cp.listVersionsPage('ghost', { limit: 1 })).toEqual({ entries: [], nextCursor: null });
  });

  it('the tenant is not a parameter of any method — op code cannot name another', () => {
    const { cp } = harness();
    // The pinned tenant is exposed read-only; nothing accepts a tenantId argument.
    expect(cp.tenantId).toBe(T);
    // provisionScope/provisionInstance/bindHostname take a scope + details, never a tenant.
    const provisionScopeArg: Parameters<typeof cp.provisionScope>[0] = { scopeId: S, slug: 'x', name: 'X', vertical: 'callout', jurisdiction: 'global' };
    expect('tenantId' in provisionScopeArg).toBe(false);
  });

  it('idempotent creates tolerate a 409 (tenant/entitlement already exists)', async () => {
    const { cp } = harness(409, { error: 'already exists' });
    await expect(cp.ensureTenant('t-acme', 'Acme')).resolves.toBeUndefined();
    await expect(cp.grantEntitlement('callout')).resolves.toBeUndefined();
  });

  it('a non-idempotent failure surfaces as ControlPlaneError', async () => {
    const { cp } = harness(500, { error: 'boom' });
    await expect(cp.provisionScope({ scopeId: S, slug: 'x', name: 'X', vertical: 'callout', jurisdiction: 'global' })).rejects.toBeInstanceOf(ControlPlaneError);
  });

  it('listChannels returns [] for a static-binding vertical (no versions) instead of throwing', async () => {
    const { cp } = harness(404, { error: 'not found' });
    await expect(cp.listChannels('callout')).resolves.toEqual([]);
  });

  it('reads and renames the pinned tenant at its own directory row', async () => {
    const { cp, calls } = harness();
    await cp.getTenant();
    await cp.setTenantName('Acme');
    expect(calls[0]!.url).toBe(`https://cp/api/tenants/${T}`);
    expect(calls[0]!.method).toBe('GET');
    expect(calls[1]!.url).toBe(`https://cp/api/tenants/${T}`);
    expect(calls[1]!.method).toBe('PATCH');
    expect(calls[1]!.body).toEqual({ name: 'Acme' });

    // Not yet mirrored (404) reads as null, not a throw.
    const missing = harness(404, { error: 'unknown tenant' });
    await expect(missing.cp.getTenant()).resolves.toBeNull();
  });

  it('bindScopeVersion pins the scope under the pinned tenant', async () => {
    const { cp, calls } = harness();
    await cp.bindScopeVersion(S, '01JVERSION');
    expect(calls[0]!.url).toBe(`https://cp/api/tenants/${T}/scopes/${S}/version`);
    expect((calls[0]!.body as { versionId: string }).versionId).toBe('01JVERSION');
    // #1756: no acknowledgement unless asked, and then exactly the one a bind has.
    expect(calls[0]!.body).toEqual({ versionId: '01JVERSION' });
    await cp.bindScopeVersion(S, '01JVERSION', { acknowledge: { exportBreak: true } });
    expect(calls[1]!.body).toEqual({ versionId: '01JVERSION', acknowledge: { exportBreak: true } });
  });

  it('bindingImpact asks the pinned tenant\'s scope, and a plane without the route answers nothing broken (#1756)', async () => {
    const row = { tenantId: T, scopeId: '01JDESK', vertical: 'acme/desk', version: 'v', type: 'x.y', schemaVersion: 1, incoming: null };
    const { cp, calls } = harness(200, { affected: [row] });
    expect(await cp.bindingImpact(S, '01JVERSION')).toEqual([row]);
    expect(calls[0]).toMatchObject({ method: 'GET', url: `https://cp/api/tenants/${T}/scopes/${S}/binding-impact?versionId=01JVERSION` });
    // Deploy skew: an older plane has no such route. The bind itself is still the gate there.
    expect(await harness(404, { error: 'not found' }).cp.bindingImpact(S, '01JVERSION')).toEqual([]);
    // …but a scope or version the plane does not know is its answer, not skew: the plane's
    // `not_found` (#113), as its `mapError` renders a typed refusal.
    const unknownScope = toProblem(substratError('not_found', `unknown scope ${S} in tenant ${T}`));
    await expect(harness(404, unknownScope).cp.bindingImpact(S, '01JVERSION')).rejects.toThrow(/unknown scope/);
    // The code decides, not the sentence: the same words with no code are a route miss.
    expect(await harness(404, { error: `unknown scope ${S} in tenant ${T}` }).cp.bindingImpact(S, '01JVERSION')).toEqual([]);
  });

  it('unbindHostname refuses a hostname outside the pinned tenant\'s scope as a not_found, sending no DELETE (#113)', async () => {
    const { cp, calls } = harness(200, []);
    await expect(cp.unbindHostname(S, 'foreign.example.com')).rejects.toMatchObject({
      code: 'not_found',
      message: "hostname 'foreign.example.com' is not bound to this app",
    });
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('createPreview posts to the vertical previews route with the version + pin/empty flags (#509)', async () => {
    const { cp, calls } = harness(201, { scopeId: '01JPREVIEW', hostname: 'crm--test.example', url: 'https://crm--test.example', versionId: '01JVERSION', reused: false });
    const out = await cp.createPreview('crm', { tag: 'test', versionId: '01JVERSION', ttlHours: null, empty: true });
    // The bare slug — the seam's x-substrat-tenant header resolves it to the tenant's registry id.
    expect(calls[0]!.url).toBe('https://cp/api/verticals/crm/previews');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.body).toEqual({ tag: 'test', versionId: '01JVERSION', ttlHours: null, empty: true });
    expect(out).toMatchObject({ scopeId: '01JPREVIEW', reused: false });
  });

  it('mirrors identity links under the pinned tenant, idempotently', async () => {
    const { cp, calls } = harness();
    await cp.linkIdentity({ provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'auth0|u1', principal: owner, scopeId: S });
    await cp.unlinkIdentity(owner);

    expect(calls[0]!.url).toBe(`https://cp/api/tenants/${T}/identities`);
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.body).toEqual({ provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'auth0|u1', principal: owner, scopeId: S });

    expect(calls[1]!.url).toBe(`https://cp/api/tenants/${T}/identities/${owner}`);
    expect(calls[1]!.method).toBe('DELETE');

    // Re-mirroring an existing link (the /api/me self-heal) tolerates a conflict.
    const conflicted = harness(409, { error: 'already linked' });
    await expect(
      conflicted.cp.linkIdentity({ provider: PLATFORM_IDENTITY_PROVIDER, externalId: 'auth0|u1', principal: owner }),
    ).resolves.toBeUndefined();
  });

  // -- observability narrowing (design/observability.md §5, view 2) ----------
  // The plane's observability routes are staff-wide over the service token, so the
  // owner filter HERE is the entire tenant boundary for metrics and logs.

  const OTHER = tenantId.parse(ulid());

  /** A fetch harness with per-path payloads, for reads that fan out. */
  function routedHarness(routes: Record<string, unknown>, headers: Record<string, string> = {}) {
    const calls: string[] = [];
    const fetch = (async (url: string | URL | Request) => {
      const u = String(url);
      calls.push(u);
      const path = u.replace('https://cp/api', '');
      const hit = Object.entries(routes).find(([p]) => path === p || path.startsWith(`${p}?`));
      return new Response(JSON.stringify(hit ? hit[1] : []), {
        status: 200,
        headers: { 'content-type': 'application/json', ...headers },
      });
    }) as unknown as typeof globalThis.fetch;
    const cp = new TenantNarrowedControlPlane({
      baseUrl: 'https://cp/api',
      credential: 'secret-token',
      tenantId: T,
      fetch,
    });
    return { cp, calls };
  }

  const registry = {
    // The join lives behind the plane now (#1231): one /service-refs answer, already
    // forced-filtered to the pinned tenant — a rival's services simply are not in it.
    '/service-refs': {
      entries: [
        {
          service: 'acme-helpdesk-v1',
          role: 'archive',
          stamp: { vertical: 'acme/helpdesk', version: 'v1' },
          versionLabel: '0.1.0',
        },
        // A serving ref whose version the registry could not label — the UI's '—' case.
        {
          service: 'acme-helpdesk',
          role: 'serving',
          stamp: { vertical: 'acme/helpdesk', version: 'v0' },
          versionLabel: null,
        },
      ],
      verticalsTruncated: false,
    },
  };

  it('observabilityMetrics keeps only rows for OWNED services, mapped back to (vertical, version)', async () => {
    const { cp, calls } = routedHarness({
      ...registry,
      '/observability/metrics': [
        { service: 'acme-helpdesk-v1', requests: 10, errors: 1, subrequests: 20, cpuTimeP50: 900, cpuTimeP99: 4000 },
        // Another tenant's service in the staff-wide answer — must be dropped, and
        // never surfaced even as an opaque ref.
        { service: 'rival-crm-v9', requests: 99, errors: 0, subrequests: 0, cpuTimeP50: 1, cpuTimeP99: 2 },
      ],
    });
    const rows = await cp.observabilityMetrics(24);
    expect(rows).toEqual([
      {
        service: 'acme-helpdesk-v1',
        vertical: 'acme/helpdesk',
        version: '0.1.0',
        versionId: 'v1',
        requests: 10,
        errors: 1,
        subrequests: 20,
        cpuTimeP50: 900,
        cpuTimeP99: 4000,
      },
    ]);
    // Nothing rival-shaped was ever requested, and the resolver was asked for
    // exactly the pinned tenant's view — the forced filter, spelled out.
    expect(calls.some((u) => u.includes('rival'))).toBe(false);
    expect(calls.some((u) => u.includes(`/service-refs?tenantId=${T}`))).toBe(true);
  });

  it('refuses LOUDLY when the resolver reports a truncated map — never a silently partial chart', async () => {
    const truncated = {
      '/service-refs': { entries: registry['/service-refs'].entries, verticalsTruncated: true },
      '/observability/metrics': [
        { service: 'acme-helpdesk-v1', requests: 10, errors: 1, subrequests: 20, cpuTimeP50: 900, cpuTimeP99: 4000 },
      ],
    };
    // A partial ownership map would render the missing verticals as "no traffic" —
    // the exact silent drop the resolver reports truncation to prevent.
    await expect(routedHarness(truncated).cp.observabilityMetrics(24)).rejects.toThrow(/truncated/);
    const logs = routedHarness(truncated);
    await expect(logs.cp.observabilityLogs({ services: ['acme-helpdesk-v1'] })).rejects.toThrow(/truncated/);
    // And the staff-wide telemetry routes were never asked on the way to the refusal.
    expect(logs.calls.some((u) => u.includes('/observability/'))).toBe(false);
  });

  it('observabilityLogs answers [] for an unowned service WITHOUT asking the plane', async () => {
    const { cp, calls } = routedHarness(registry);
    expect(await cp.observabilityLogs({ services: ['rival-crm-v9'] })).toEqual({ events: [], incomplete: false });
    // The ownership check runs first — the staff-wide log query was never issued.
    expect(calls.some((u) => u.includes('/observability/logs'))).toBe(false);
  });

  it('observabilityLogs drops unowned refs from a multi-service ask, keeping the owned ones', async () => {
    const { cp, calls } = routedHarness({ ...registry, '/observability/logs': [] });
    // The "all versions" ask: a rival ref mixed in must not reach the staff-wide query,
    // and must not poison the owned half of the request either.
    await cp.observabilityLogs({ services: ['acme-helpdesk-v1', 'rival-crm-v9'] });
    const logCall = calls.find((u) => u.includes('/observability/logs'))!;
    expect(logCall).toContain('service=acme-helpdesk-v1');
    expect(logCall).not.toContain('rival');
  });

  it('observabilityLogs queries an owned service with the narrowing params', async () => {
    const { cp, calls } = routedHarness({ ...registry, '/observability/logs': [] });
    await cp.observabilityLogs({ services: ['acme-helpdesk-v1'], level: 'error', search: 'TypeError', hours: 24, limit: 50 });
    const logCall = calls.find((u) => u.includes('/observability/logs'));
    expect(logCall).toContain('service=acme-helpdesk-v1');
    expect(logCall).toContain('level=error');
    expect(logCall).toContain('search=TypeError');
    expect(logCall).toContain('hours=24');
    expect(logCall).toContain('limit=50');
  });

  it('observabilityLogs carries the enriched neutral fields and the `raw` event through (owned service ⇒ own telemetry)', async () => {
    const { cp } = routedHarness({
      ...registry,
      '/observability/logs': [
        {
          timestamp: 1722700000000,
          level: 'error',
          message: 'boom',
          service: 'acme-helpdesk-v1',
          outcome: 'exception',
          trigger: 'default.closeTicket',
          invocation: 'rpc',
          entrypoint: 'ScopeDO',
          requestId: 'YAU1U795U1IUWWRM',
          cpuTimeMs: 3.2,
          wallTimeMs: 5,
          // `raw` is the provider event verbatim. The ownership gate above already
          // proved this service is THIS tenant's, so the event is the tenant's own
          // telemetry — passing it through powers the per-row drill-down, not a leak.
          raw: { $metadata: { trigger: 'default.closeTicket' }, $workers: { outcome: 'exception' } },
        },
      ],
    });
    const { events, incomplete } = await cp.observabilityLogs({ services: ['acme-helpdesk-v1'] });
    expect(incomplete).toBe(false);
    expect(events).toEqual([
      {
        timestamp: 1722700000000,
        level: 'error',
        message: 'boom',
        service: 'acme-helpdesk-v1',
        outcome: 'exception',
        trigger: 'default.closeTicket',
        invocation: 'rpc',
        entrypoint: 'ScopeDO',
        requestId: 'YAU1U795U1IUWWRM',
        cpuTimeMs: 3.2,
        wallTimeMs: 5,
        raw: { $metadata: { trigger: 'default.closeTicket' }, $workers: { outcome: 'exception' } },
      },
    ]);
  });

  it('observabilityLogs reports the plane’s logs-incomplete header, and only when it is set (#2520)', async () => {
    const owned = { ...registry, '/observability/logs': [{ message: 'a line' }] };
    const short = routedHarness(owned, { [LOGS_INCOMPLETE_HEADER]: '1' });
    const page = await short.cp.observabilityLogs({ services: ['acme-helpdesk-v1'] });
    expect(page.incomplete).toBe(true);
    // The events are the body, whatever the header says.
    expect(page.events).toHaveLength(1);
    const whole = await routedHarness(owned).cp.observabilityLogs({ services: ['acme-helpdesk-v1'] });
    expect(whole.incomplete).toBe(false);
    expect(whole.events).toEqual(page.events);
  });

  it('observabilityMetrics with a vertical filter keeps that vertical only; an unowned slug never reaches the plane', async () => {
    const twoOwned = {
      '/service-refs': {
        entries: [
          ...registry['/service-refs'].entries,
          {
            service: 'acme-portal-p1',
            role: 'archive',
            stamp: { vertical: 'acme/portal', version: 'p1' },
            versionLabel: '1.2.0',
          },
        ],
        verticalsTruncated: false,
      },
      '/observability/metrics': [
        { service: 'acme-helpdesk-v1', requests: 10, errors: 1, subrequests: 20, cpuTimeP50: 900, cpuTimeP99: 4000 },
        { service: 'acme-portal-p1', requests: 5, errors: 0, subrequests: 2, cpuTimeP50: 100, cpuTimeP99: 200 },
      ],
    };

    // The per-app tab's filter: the OTHER owned vertical's rows drop out too.
    const filtered = await routedHarness(twoOwned).cp.observabilityMetrics(24, 'acme/portal');
    expect(filtered.map((r) => r.service)).toEqual(['acme-portal-p1']);

    // A vertical this tenant doesn't own (someone else's, or nonsense) narrows the
    // ownership map to nothing — [] without the staff-wide metrics query ever issuing.
    const unowned = routedHarness(twoOwned);
    expect(await unowned.cp.observabilityMetrics(24, 'rival/crm')).toEqual([]);
    expect(unowned.calls.some((u) => u.includes('/observability/metrics'))).toBe(false);
  });

  // The bucketed twin (#1236). Same tenant boundary as the aggregate read above, and
  // it needs its own cases because this one pushes the owned service names DOWN to the
  // staff-wide plane as the filter — so "which names left this worker" is itself part
  // of the boundary, not only which rows came back.
  describe('observabilityMetricsSeries (#1236)', () => {
    const twoOwned = {
      '/service-refs': {
        entries: [
          ...registry['/service-refs'].entries,
          {
            service: 'acme-portal-p1',
            role: 'archive',
            stamp: { vertical: 'acme/portal', version: 'p1' },
            versionLabel: '1.2.0',
          },
        ],
        verticalsTruncated: false,
      },
    };

    it('sends ONLY owned service names, and drops an unowned row that came back anyway', async () => {
      const { cp, calls } = routedHarness({
        ...twoOwned,
        '/observability/metrics-series': [
          { service: 'acme-helpdesk-v1', start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 10, errors: 1 },
          // The serving ref, whose version the registry could not label — '—' is the
          // UI's placeholder contract, and the row still belongs on the chart.
          { service: 'acme-helpdesk', start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 4, errors: 0 },
          // A rival's row in the staff-wide answer: the request never named it, so its
          // presence is the plane misbehaving — and the filter on the way back is what
          // keeps it off a tenant's chart.
          { service: 'rival-crm-v9', start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 99, errors: 9 },
        ],
      });
      const rows = await cp.observabilityMetricsSeries(24, 'acme/helpdesk');
      expect(rows).toEqual([
        { versionId: 'v1', version: '0.1.0', start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 10, errors: 1 },
        { versionId: 'v0', version: '—', start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 4, errors: 0 },
      ]);
      const seriesCall = calls.find((u) => u.includes('/observability/metrics-series'))!;
      expect(seriesCall).toContain('hours=24');
      expect(seriesCall).toContain('service=acme-helpdesk-v1');
      expect(seriesCall).toContain('service=acme-helpdesk');
      // The other OWNED vertical is out of scope for this chart, and a rival's name
      // never reaches a staff-wide route at all.
      expect(seriesCall).not.toContain('acme-portal');
      expect(calls.some((u) => u.includes('rival'))).toBe(false);
    });

    it('splits a long service list across requests so no URL can exceed the Workers cap', async () => {
      // A vertical's owned refs grow with every push it ever made, and a Workers request
      // URL is capped at 16 KB — so the ask batches by bytes and the rows are merged.
      const entries = Array.from({ length: 400 }, (_, i) => ({
        service: `acme-helpdesk-01ARZ3NDEKTSV4RRFFQ69G5F${String(i).padStart(3, '0')}`,
        role: 'archive',
        stamp: { vertical: 'acme/helpdesk', version: `v${i}` },
        versionLabel: `0.1.${i}`,
      }));
      const calls: string[] = [];
      const fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        calls.push(u);
        const path = u.replace('https://cp/api', '');
        if (path.startsWith('/service-refs')) {
          return new Response(JSON.stringify({ entries, verticalsTruncated: false }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        // Answer one bucket per service this batch actually asked for.
        const asked = new URL(u).searchParams.getAll('service');
        return new Response(
          JSON.stringify(
            asked.map((service) => ({ service, start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 1, errors: 0 })),
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as unknown as typeof globalThis.fetch;
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'https://cp/api',
        credential: 'secret-token',
        tenantId: T,
        fetch,
      });

      const rows = await cp.observabilityMetricsSeries(24, 'acme/helpdesk');
      const seriesCalls = calls.filter((u) => u.includes('/observability/metrics-series'));
      expect(seriesCalls.length).toBeGreaterThan(1);
      // Every URL stays well inside the 16 KB cap…
      expect(Math.max(...seriesCalls.map((u) => u.length))).toBeLessThan(16_384);
      // …every service was asked for exactly once, across the batches…
      const askedAll = seriesCalls.flatMap((u) => new URL(u).searchParams.getAll('service'));
      expect(new Set(askedAll).size).toBe(400);
      // …and the pages are merged, so no version silently loses its traffic.
      expect(rows).toHaveLength(400);
      expect(seriesCalls.every((u) => u.includes('hours=24'))).toBe(true);
    });

    it('refuses a truncated ownership map BEFORE asking the plane for telemetry', async () => {
      // A partial map would send a partial service filter, and the chart would draw the
      // unresolved verticals' traffic as zero — an outage that never happened.
      const { cp, calls } = routedHarness({
        '/service-refs': { entries: registry['/service-refs'].entries, verticalsTruncated: true },
        '/observability/metrics-series': [
          { service: 'acme-helpdesk-v1', start: '2026-09-08T11:00:00Z', bucketMinutes: 60, requests: 10, errors: 1 },
        ],
      });
      await expect(cp.observabilityMetricsSeries(24)).rejects.toThrow(/truncated/);
      expect(calls.some((u) => u.includes('/observability/'))).toBe(false);
    });

    it('answers [] for a vertical this tenant does not own, WITHOUT a telemetry request', async () => {
      const { cp, calls } = routedHarness(twoOwned);
      expect(await cp.observabilityMetricsSeries(24, 'rival/crm')).toEqual([]);
      expect(calls.some((u) => u.includes('/observability/'))).toBe(false);
    });
  });

  // #3709: the size fields are carried as the plane answered them, and a plane that predates them
  // leaves them absent rather than 0, so the dashboard says "—" instead of "0 bytes served".
  it('tenantMetrics carries the response size fields, and leaves them absent when the plane does', async () => {
    const row = { scopeId: S, vertical: 'v', surface: 'app', requests: 9, errors: 0, durationP50: 1, durationP95: 2 };
    const { cp } = routedHarness({
      '/observability/tenant-metrics': [{ ...row, responseBytes: 4096, sizedRequests: 6, unsizedRequests: 2 }, { ...row, surface: 'api' }],
    });
    const [sized, older] = await cp.tenantMetrics({ hours: 24 });
    expect(sized).toMatchObject({ responseBytes: 4096, sizedRequests: 6, unsizedRequests: 2 });
    expect(older!.responseBytes).toBeUndefined();
    expect(older!.unsizedRequests).toBeUndefined();
  });

  // The tenant grain, bucketed (#1447). No ownership map here — the narrowing IS the
  // constructor-pinned tenant, sent on every ask and unwidenable from the call — so what
  // is worth pinning is that it is sent, that the scope list reaches the plane whole and
  // in batches the plane will accept, and that every bucket field survives the projection.
  describe('tenantMetricsSeries (#1447)', () => {
    const bucket = (scopeId: string, hour: number, n: number) => ({
      scopeId,
      start: `2026-09-13T${String(hour).padStart(2, '0')}:00:00Z`,
      bucketMinutes: 60,
      requests: n,
      errors: n % 3,
      durationP50: n * 1.5,
      durationP95: n * 4,
    });

    it('sends the pinned tenant and every scope, and projects every bucket field', async () => {
      const { cp, calls } = routedHarness({
        '/observability/tenant-metrics-series': [bucket(S, 10, 12), bucket(S, 11, 9), bucket('01OTHER', 10, 4)],
      });
      const rows = await cp.tenantMetricsSeries({ scopeIds: [S, '01OTHER'], hours: 6 });
      expect(rows).toEqual([
        { scopeId: S, start: '2026-09-13T10:00:00Z', bucketMinutes: 60, requests: 12, errors: 0, durationP50: 18, durationP95: 48 },
        { scopeId: S, start: '2026-09-13T11:00:00Z', bucketMinutes: 60, requests: 9, errors: 0, durationP50: 13.5, durationP95: 36 },
        { scopeId: '01OTHER', start: '2026-09-13T10:00:00Z', bucketMinutes: 60, requests: 4, errors: 1, durationP50: 6, durationP95: 16 },
      ]);
      const ask = new URL(calls.find((u) => u.includes('/observability/tenant-metrics-series'))!);
      // The tenant is the one fixed at construction — there is no parameter that could
      // name another — and the scopes repeat rather than join.
      expect(ask.searchParams.get('tenantId')).toBe(T);
      expect(ask.searchParams.getAll('scopeId')).toEqual([S, '01OTHER']);
      expect(ask.searchParams.get('hours')).toBe('6');
    });

    it('answers an empty scope list with no rows and no request', async () => {
      const { cp, calls } = routedHarness({ '/observability/tenant-metrics-series': [bucket(S, 10, 1)] });
      expect(await cp.tenantMetricsSeries({ scopeIds: [], hours: 24 })).toEqual([]);
      expect(calls.some((u) => u.includes('/observability/'))).toBe(false);
    });

    it('batches a long scope list at the cap the plane refuses past, and merges the pages', async () => {
      // "All my apps" is every app a team installed, and nothing caps that; the plane
      // takes 50 per ask. So 120 scopes is three asks, none over 50, every scope named
      // exactly once, and the merged answer holds every bucket that came back.
      const scopes = Array.from({ length: 120 }, (_, i) => `01SCOPE${String(i).padStart(3, '0')}`);
      const calls: string[] = [];
      const fetch = (async (url: string | URL | Request) => {
        const u = String(url);
        calls.push(u);
        const asked = new URL(u).searchParams.getAll('scopeId');
        return new Response(JSON.stringify(asked.map((id) => bucket(id, 10, 1))), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof globalThis.fetch;
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'https://cp/api',
        credential: 'secret-token',
        tenantId: T,
        fetch,
      });
      const rows = await cp.tenantMetricsSeries({ scopeIds: [...scopes, scopes[0]!], hours: 24 });
      const asks = calls.map((u) => new URL(u));
      expect(asks).toHaveLength(3);
      expect(asks.every((u) => u.searchParams.getAll('scopeId').length <= 50)).toBe(true);
      expect(asks.every((u) => u.searchParams.get('tenantId') === T)).toBe(true);
      const askedAll = asks.flatMap((u) => u.searchParams.getAll('scopeId'));
      expect(askedAll).toHaveLength(120); // the duplicate was folded before batching
      expect(new Set(askedAll).size).toBe(120);
      expect(rows.map((r) => r.scopeId)).toEqual(scopes);
    });
  });

  // The tenant grain's log read, and the one thing step 3c added to it: the chart's time
  // cursor. `hours` can only end at now, so the window a marker or a bar names — minutes
  // in the past — reaches the plane as two instants or not at all.
  describe('tenantLogs window (#1447)', () => {
    const since = '2026-09-13T10:00:00.000Z';
    const until = '2026-09-13T10:10:00.000Z';

    it('puts the cursor’s instants on the wire beside the pinned tenant', async () => {
      const { cp, calls } = routedHarness({ '/observability/tenant-logs': [] });
      await cp.tenantLogs({ scopeId: S, hours: 24, limit: 100, since, until });
      const ask = new URL(calls.find((u) => u.includes('/observability/tenant-logs'))!);
      expect(ask.searchParams.get('tenantId')).toBe(T);
      expect(ask.searchParams.get('since')).toBe(since);
      expect(ask.searchParams.get('until')).toBe(until);
    });

    it('sends neither when the caller has no cursor — the trailing window is the plane’s default', async () => {
      const { cp, calls } = routedHarness({ '/observability/tenant-logs': [] });
      await cp.tenantLogs({ scopeId: S, hours: 24, limit: 100 });
      const ask = new URL(calls.find((u) => u.includes('/observability/tenant-logs'))!);
      expect(ask.searchParams.has('since')).toBe(false);
      expect(ask.searchParams.has('until')).toBe(false);
      expect(ask.searchParams.get('hours')).toBe('24');
    });
  });

  // One call's lines (#1525). The route's half is in app-logs-by-invocation.test.ts.
  describe('tenantLogs invocationId (#1525)', () => {
    const CALL = '01J8Z3KX0Q5R7T9V1W2Y4A6B8C';

    it('puts the id on the wire beside the pinned tenant', async () => {
      const { cp, calls } = routedHarness({ '/observability/tenant-logs': [] });
      await cp.tenantLogs({ scopeId: S, hours: 24, limit: 100, invocationId: CALL });
      const ask = new URL(calls.find((u) => u.includes('/observability/tenant-logs'))!);
      expect(ask.searchParams.get('invocationId')).toBe(CALL);
      expect(ask.searchParams.get('tenantId')).toBe(T);
    });

    it('sends none when the caller has none', async () => {
      const { cp, calls } = routedHarness({ '/observability/tenant-logs': [] });
      await cp.tenantLogs({ scopeId: S, hours: 24, limit: 100 });
      const ask = new URL(calls.find((u) => u.includes('/observability/tenant-logs'))!);
      expect(ask.searchParams.has('invocationId')).toBe(false);
    });
  });

  // The permission-registry read (D-39, #336) the Permissions tab consumes.
  it('versionRegistry reads one version’s declared surface at the right route', async () => {
    const reg = {
      permissions: [{ key: 'helpdesk:ticket-create', description: 'Open a ticket', declaredBy: ['helpdesk'] }],
      roles: [{ key: 'agent', permissions: ['helpdesk:ticket-create'], source: 'vertical' }],
      entityGrants: [],
    };
    const { cp, calls } = harness(200, { registry: reg });
    const out = await cp.versionRegistry('acme/helpdesk', 'ver-1');
    expect(out).toEqual(reg);
    expect(calls[0]!.url).toBe('https://cp/api/verticals/acme%2Fhelpdesk/versions/ver-1/registry');
  });

  it('versionRegistry returns null on a non-200 (unknown/unreadable) rather than throwing', async () => {
    const { cp } = harness(404, { error: 'not found' });
    expect(await cp.versionRegistry('acme/helpdesk', 'ghost')).toBeNull();
  });

  // -- the credential provider (#977) ---------------------------------------

  describe('the credential is resolved per call, not baked in', () => {
    const drive = (
      credential: string | ((opts?: { fresh?: boolean }) => Promise<string>),
      status: (n: number) => number = () => 200,
    ) => {
      const tokens: (string | null)[] = [];
      const fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
        tokens.push(new Headers(init?.headers).get('x-service-token'));
        return new Response(JSON.stringify({ entries: [], nextCursor: null }), {
          status: status(tokens.length), headers: { 'content-type': 'application/json' },
        });
      }) as unknown as typeof globalThis.fetch;
      const cp = new TenantNarrowedControlPlane({
        baseUrl: 'https://cp/api', credential, tenantId: T, fetch,
      });
      return { cp, tokens };
    };

    it('presents what the provider resolves, on every call', async () => {
      let n = 0;
      const { cp, tokens } = drive(async () => `stt1.minted-${++n}`);
      await cp.listScopes('acme/app');
      await cp.listScopes('acme/app');
      // Two calls, two resolutions: the seam holds no copy of its own. Caching is the
      // provider's business, which is what lets the worker mint once per isolate
      // without any of the ~90 call sites knowing a mint exists.
      expect(tokens).toEqual(['stt1.minted-1', 'stt1.minted-2']);
    });

    it('a provider that cannot mint fails the call — it never falls back', async () => {
      class NotConfigured extends Error {}
      const { cp, tokens } = drive(() => Promise.reject(new NotConfigured('no tenant credential')));
      // The provider's own error, NOT rewrapped as a transport failure: the worker
      // answers 503 naming what is unconfigured, and burying that under "control plane
      // unreachable" would send an operator looking at the wrong thing.
      await expect(cp.listScopes('acme/app')).rejects.toBeInstanceOf(NotConfigured);
      // Nothing reached the plane: there is no second, fleet-wide credential to try.
      // A fallback here would make #977's fix optional in practice, which is the whole
      // reason the dashboard 503s on a plane that cannot mint.
      expect(tokens).toEqual([]);
    });

    it('re-mints once on a 401 — the rotation blip, not 401s until the isolate recycles', async () => {
      // The plane refuses the first credential (its signing secret was rotated under
      // this isolate) and accepts the re-minted one.
      let minted = 0;
      const { cp, tokens } = drive(
        async (opts) => {
          if (opts?.fresh) minted += 1;
          return `stt1.mint-${minted}`;
        },
        (n) => (n === 1 ? 401 : 200),
      );
      await cp.listScopes('acme/app');
      expect(tokens).toEqual(['stt1.mint-0', 'stt1.mint-1']);
    });

    it('does not retry forever — a second 401 is the answer', async () => {
      const { cp, tokens } = drive(async () => 'stt1.dead', () => 401);
      await expect(cp.listScopes('acme/app')).rejects.toThrow();
      expect(tokens).toHaveLength(2);
    });

    it('still accepts a plain string — the shape the tests and self-host use', async () => {
      const { cp, tokens } = drive('a-literal-token');
      await cp.listScopes('acme/app');
      expect(tokens).toEqual(['a-literal-token']);
    });
  });
});
