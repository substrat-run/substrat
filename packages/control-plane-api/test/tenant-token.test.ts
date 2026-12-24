import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { ulid } from '@substrat-run/kernel';
import { platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import {
  createControlPlaneApi,
  firstBuilderAuth,
  mintPushToken,
  mintTenantToken,
  pushActorFor,
  pushTokenBuilderAuth,
  tenantTokenAuth,
  verifyTenantToken,
  DEV_ACTOR_HEADER,
  SERVICE_TOKEN_HEADER,
  TENANT_HEADER,
  UNSAFE_devPlatformActorAuth,
} from '../src/index.js';

/**
 * Tenant tokens (tenant-token.ts) — the dashboard's tenant-scoped service credential,
 * #977.
 *
 * The property under test is NOT "the dashboard sends the right tenant id". That was
 * already true, and it is exactly what the issue says is worth nothing: the narrowing
 * was the caller's promise about itself. What these assert is that **the credential
 * cannot reach another tenant even when the request asks it to** — the refusal comes
 * from the control plane, on a request the dashboard would never make.
 *
 * So every cross-tenant case below is paired with its POSITIVE twin on the same route.
 * Without the twin, deleting the route would pass the negative.
 */
describe('tenant tokens', () => {
  const SECRET = 'test-tenant-token-secret';
  const PUSH_SECRET = 'test-push-token-secret';
  const tA = tenantId.parse(ulid());
  const tB = tenantId.parse(ulid());
  const serviceActor = platformActorId.parse('01JZ00000000000000000000SV');

  it('mints, verifies, and round-trips the claim', async () => {
    const token = await mintTenantToken(SECRET, { tenantId: tA });
    expect(token.startsWith('stt1.')).toBe(true);
    const claim = await verifyTenantToken(SECRET, token);
    expect(claim).not.toBeNull();
    expect(claim!.tenantId).toBe(tA);
  });

  it('carries no actor — a minted token cannot name its own audit subject', async () => {
    const token = await mintTenantToken(SECRET, { tenantId: tA });
    const claim = (await verifyTenantToken(SECRET, token)) as Record<string, unknown>;
    expect(Object.keys(claim).sort()).toEqual(['iat', 'tenantId', 'v']);
    // The audited subject is the host's, handed to the reader — never the token's.
    const identity = await tenantTokenAuth(SECRET, serviceActor)(
      new Request('http://cp/tenants', { headers: { [SERVICE_TOKEN_HEADER]: token } }),
    );
    expect(identity).toEqual({ actor: serviceActor, tenantId: tA });
  });

  it('may carry the PERSON beside the pin — attribution, handed back as onBehalfOf (#977)', async () => {
    const person = principalId.parse(ulid());
    const by = platformActorId.parse(ulid());
    const token = await mintTenantToken(SECRET, {
      tenantId: tA,
      principal: person,
      impersonation: { session: 'imp-1', by } as never,
    });
    const identity = await tenantTokenAuth(SECRET, serviceActor)(
      new Request('http://cp/tenants', { headers: { [SERVICE_TOKEN_HEADER]: token } }),
    );
    // The actor is still the host's. The person rides beside it, never in its place.
    expect(identity).toEqual({
      actor: serviceActor,
      tenantId: tA,
      onBehalfOf: { principal: person, tenantId: tA, impersonation: { session: 'imp-1', by } },
    });
    // A stamp with nobody impersonated is dropped at the mint, and refused if forged.
    const bare = await mintTenantToken(SECRET, { tenantId: tA, impersonation: { session: 'imp-1', by } as never });
    expect(Object.keys((await verifyTenantToken(SECRET, bare))!).sort()).toEqual(['iat', 'tenantId', 'v']);
  });

  it('refuses a tampered payload, a wrong secret, and a foreign prefix', async () => {
    const token = await mintTenantToken(SECRET, { tenantId: tA });
    const [prefix, payload, sig] = token.split('.') as [string, string, string];

    // Another tenant's payload under this one's signature: must not verify.
    const other = await mintTenantToken(SECRET, { tenantId: tB });
    expect(await verifyTenantToken(SECRET, `${prefix}.${other.split('.')[1]!}.${sig}`)).toBeNull();

    expect(await verifyTenantToken('some-other-secret', token)).toBeNull();
    expect(await verifyTenantToken(SECRET, `stt2.${payload}.${sig}`)).toBeNull();
    expect(await verifyTenantToken(SECRET, 'not-even-a-token')).toBeNull();
  });

  it('cannot be replayed as a push token, nor a push token as one — the prefix is signed', async () => {
    // The two credentials share the wire codec, so the thing that keeps them apart is
    // that the prefix is INSIDE the signed input. Under one shared secret (which is
    // exactly what the dedicated-secret rule forbids, and therefore what this proves
    // would not save you) the payloads still do not cross.
    const tenant = await mintTenantToken(SECRET, { tenantId: tA });
    const push = await mintPushToken(SECRET, {
      actor: await pushActorFor(tA),
      tenantId: tA,
      tenantSlug: 'acme',
    });
    const swapped = `stt1.${push.split('.')[1]!}.${push.split('.')[2]!}`;
    expect(await verifyTenantToken(SECRET, swapped)).toBeNull();
    expect(tenant.split('.')[0]).toBe('stt1');
  });

  it('the reader handles only stt1 values in x-service-token, else declines', async () => {
    const auth = tenantTokenAuth(SECRET, serviceActor);
    const withHeader = (v?: string) =>
      new Request('http://cp/tenants', { headers: v ? { [SERVICE_TOKEN_HEADER]: v } : {} });

    // A random-hex platform service token and a CI push token both fall through.
    expect(await auth(withHeader('a'.repeat(64)))).toBeNull();
    expect(
      await auth(
        withHeader(
          await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(tA), tenantId: tA, tenantSlug: 'acme' }),
        ),
      ),
    ).toBeNull();
    expect(await auth(withHeader())).toBeNull();
  });

  describe('over the API', () => {
    let dir: string;
    let host: SqliteScopeHost;
    let app: ReturnType<typeof createControlPlaneApi>;

    const staff = platformActorId.parse(ulid());
    const staffHeaders = { [DEV_ACTOR_HEADER]: staff, 'content-type': 'application/json' };
    const scopeA = scopeId.parse(ulid());
    const scopeB = scopeId.parse(ulid());
    let asA: Record<string, string>;
    let asB: Record<string, string>;

    // A stub script-grain reader that answers for BOTH tenants' services, so the
    // narrowing is the plane's and not the backend's.
    const reader = {
      serviceMetrics: async () => [
        { service: 'acme-app', namespace: null, requests: 10, errors: 0, subrequests: 0, cpuTimeP50: 1, cpuTimeP99: 2 },
        { service: 'rival-app', namespace: null, requests: 99, errors: 9, subrequests: 0, cpuTimeP50: 1, cpuTimeP99: 2 },
      ],
      serviceMetricsSeries: async (input: { services?: string[] }) =>
        (input.services ?? ['acme-app', 'rival-app']).map((service) => ({
          service,
          start: '2026-09-20T00:00:00.000Z',
          bucketMinutes: 60,
          requests: 1,
          errors: 0,
        })),
      recentLogs: async (input: { services?: string[] }) => ({
        events: (input.services ?? ['acme-app', 'rival-app']).map((service) => ({ service, message: 'hi' })),
        incomplete: false,
      }),
    };

    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'cp-tenant-token-'));
      host = new SqliteScopeHost({ dir });
      app = createControlPlaneApi({
        host,
        authenticate: UNSAFE_devPlatformActorAuth(),
        authenticateTenantService: tenantTokenAuth(SECRET, serviceActor),
        authenticateBuilder: firstBuilderAuth(pushTokenBuilderAuth(PUSH_SECRET)),
        tenantTokenSecret: SECRET,
        pushTokenSecret: PUSH_SECRET,
        observability: reader as never,
      });

      await host.admin.createTenant(staff, { id: tA, slug: 'acme', name: 'Acme' });
      await host.admin.createTenant(staff, { id: tB, slug: 'rival', name: 'Rival' });
      await host.provisionScope(staff, { tenantId: tA, scopeId: scopeA, vertical: null });
      await host.provisionScope(staff, { tenantId: tB, scopeId: scopeB, vertical: null });
      await host.admin.registerVertical(staff, {
        slug: 'acme/app', name: 'Acme App', source: 'cli', ownerTenant: tA,
      });
      await host.admin.registerVertical(staff, {
        slug: 'rival/app', name: 'Rival App', source: 'cli', ownerTenant: tB,
      });
      // One admitted version each, so the service map has a ref per tenant.
      for (const [slug, ref] of [['acme/app', 'acme-app'], ['rival/app', 'rival-app']] as const) {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version: '1.0.0',
          manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: ref,
        });
        await host.admin.admitVersion(staff, id);
      }

      const mintFor = async (t: string): Promise<Record<string, string>> => {
        const res = await app.request('/tenant-tokens', {
          method: 'POST', headers: staffHeaders, body: JSON.stringify({ tenantId: t }),
        });
        expect(res.status).toBe(201);
        const { token } = (await res.json()) as { token: string };
        return { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' };
      };
      asA = await mintFor(tA);
      asB = await mintFor(tB);
    });

    afterAll(async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    });

    it('lets a tenant read environments only for its own vertical', async () => {
      const path = '/verticals/acme%2Fapp/environments';
      const own = await app.request(path, { headers: asA });
      expect(own.status).toBe(200);
      expect(await own.json()).toEqual([expect.objectContaining({ name: 'prod', production: true, tenantId: tA })]);
      expect((await app.request(path, { headers: asB })).status).toBe(403);
      expect((await app.request(path, { method: 'POST', headers: asA })).status).toBe(403);
    });

    it('lets a tenant toggle its own email sender, refusing foreign and unknown verticals', async () => {
      const own = '/verticals/acme%2Fapp/email-sender';
      for (const granted of [true, false]) {
        const result = await app.request(own, { method: 'POST', headers: asA, body: JSON.stringify({ granted }) });
        expect(result.status).toBe(200);
        expect(await result.json()).toEqual({ slug: 'acme/app', emailSender: granted });
        const read = await app.request(own, { headers: asA });
        expect(read.status).toBe(200);
        expect(await read.json()).toEqual({ slug: 'acme/app', emailSender: granted });
      }
      for (const slug of ['rival%2Fapp', 'missing']) {
        for (const method of ['GET', 'POST']) {
          const result = await app.request(`/verticals/${slug}/email-sender`, {
            method, headers: asA, ...(method === 'POST' ? { body: JSON.stringify({ granted: true }) } : {}),
          });
          expect(result.status).toBe(403);
        }
      }
      expect((await host.admin.listVerticals(staff)).find((v) => v.slug === 'rival/app')?.emailSender).toBeFalsy();
      const malformed = await app.request(own, { method: 'POST', headers: asA, body: JSON.stringify({ granted: 'true' }) });
      expect(malformed.status).toBe(400);
    });

    it('lets a tenant read and set its own app’s trace rates, refusing a foreign one (#3358)', async () => {
      const rates = { serving: 0.05, previews: 1 };
      const own = await app.request('/verticals/acme%2Fapp/trace-sampling', { method: 'POST', headers: asA, body: JSON.stringify(rates) });
      expect(own.status).toBe(200);
      expect(await own.json()).toMatchObject({ slug: 'acme/app', asked: rates });
      for (const method of ['GET', 'POST']) {
        const foreign = await app.request('/verticals/rival%2Fapp/trace-sampling', {
          method, headers: asA, ...(method === 'POST' ? { body: JSON.stringify(rates) } : {}),
        });
        expect(foreign.status).toBe(403);
      }
      expect((await host.admin.listVerticals(staff)).find((v) => v.slug === 'rival/app')?.traceSampling).toBe(0);
    });

    // -- the property: the plane refuses, not the dashboard ------------------

    it('REFUSES a request naming another tenant in the path — and allows its own', async () => {
      // The whole issue in two lines. Tenant A's credential, asked for tenant B's
      // directory row: refused HERE, by the control plane, on a request no correct
      // dashboard would send. Before #977 this was a 200 with B's row in it.
      const foreign = await app.request(`/tenants/${tB}`, { headers: asA });
      expect(foreign.status).toBe(403);

      // The positive twin: the same credential, the same route, its own tenant.
      const own = await app.request(`/tenants/${tA}`, { headers: asA });
      expect(own.status).toBe(200);
      expect((await own.json()).slug).toBe('acme');
    });

    it('REFUSES a foreign tenant on a scope read — and allows its own', async () => {
      expect((await app.request(`/tenants/${tB}/scopes/${scopeB}`, { headers: asA })).status).toBe(403);
      const own = await app.request(`/tenants/${tA}/scopes/${scopeA}`, { headers: asA });
      expect(own.status).toBe(200);
    });

    it("REFUSES a foreign tenant on an app's machine client (#3134) — and lets its own reach the handler", async () => {
      const del = (t: string, s: string) => app.request(`/tenants/${t}/scopes/${s}/machine-client`, {
        method: 'DELETE', headers: asA, body: JSON.stringify({ issuerScopeId: scopeB }),
      });
      const settle = (t: string, s: string) => app.request(`/tenants/${t}/scopes/${s}/machine-client`, { method: 'POST', headers: asA, body: '{}' });
      expect((await settle(tB, scopeB)).status).toBe(403);
      expect((await del(tB, scopeB)).status).toBe(403);
      // Its own path passes the pin; the handler then finds no active app (404), and B's issuer is no auth-server of A.
      expect((await settle(tA, scopeA)).status).toBe(404);
      expect((await del(tA, scopeA)).status).toBe(404);
    });

    it('REFUSES a foreign tenant on a destructive write — and allows its own', async () => {
      // Retire (#1593) reaps a scope, which wipes storage. Its tenant narrowing lived
      // entirely in the dashboard worker; this is the plane refusing it.
      const foreign = await app.request(`/tenants/${tB}/scopes/${scopeB}/archive`, {
        method: 'POST', headers: asA,
      });
      expect(foreign.status).toBe(403);
      expect((await host.admin.getScopeRecord(staff, tB, scopeB))!.status).not.toBe('archived');

      const own = await app.request(`/tenants/${tA}/scopes/${scopeA}/archive`, {
        method: 'POST', headers: asA,
      });
      expect(own.status).toBe(200);
      expect((await host.admin.getScopeRecord(staff, tA, scopeA))!.status).toBe('archived');
    });

    it('deletes only its own tenant, one way, and keeps the first deletingAt on a repeat', async () => {
      const mine = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: mine, slug: 'ending', name: 'Ending' });
      const asMine = { [SERVICE_TOKEN_HEADER]: await mintTenantToken(SECRET, { tenantId: mine }), 'content-type': 'application/json' };
      const push = await mintPushToken(PUSH_SECRET, { actor: await pushActorFor(mine), tenantId: mine, tenantSlug: 'ending' });
      const asCi = { [SERVICE_TOKEN_HEADER]: push, 'content-type': 'application/json' };
      const publish = () => app.request('/verticals', { method: 'POST', headers: asCi, body: JSON.stringify({ slug: 'app', name: 'App', source: 'cli' }) });
      const del = (t: string, headers: Record<string, string>) => app.request(`/tenants/${t}/delete`, { method: 'POST', headers });

      expect((await del(tB, asMine)).status).toBe(403);
      expect((await del(mine, asCi)).status).toBe(403);
      expect((await host.admin.getTenant(staff, tB))!.status).toBe('active');
      expect((await host.admin.getTenant(staff, mine))!.status).toBe('active');
      expect((await publish()).status).toBe(201);

      const first = await del(mine, asMine);
      expect(first.status).toBe(200);
      const { status, deletingAt } = (await first.json()) as { status: string; deletingAt: string };
      expect(status).toBe('deleting');
      await new Promise((r) => setTimeout(r, 5));
      expect(await (await del(mine, asMine)).json()).toMatchObject({ status: 'deleting', deletingAt });

      // Taking it back is staff's, and its CI publishes nothing more.
      expect((await app.request(`/tenants/${mine}/status`, { method: 'PATCH', headers: asMine, body: JSON.stringify({ status: 'active' }) })).status).toBe(403);
      const refused = await publish();
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ detail: 'this workspace has been deleted' });
    });

    it('REFUSES a foreign tenant in a QUERY — and allows its own', async () => {
      expect((await app.request(`/admin-log?tenantId=${tB}`, { headers: asA })).status).toBe(403);
      expect((await app.request(`/admin-log?tenantId=${tA}`, { headers: asA })).status).toBe(200);
    });

    it('lists only its own installs — the Data tab and Move/Retire read this', async () => {
      // `GET /scopes` is the seam's busiest read and the only scope route that names
      // its tenant in a query rather than the path. The plane forces the filter from
      // the principal, so the query cannot widen it — and naming another tenant is
      // refused outright rather than quietly narrowed.
      const own = await app.request(`/scopes?tenantId=${tA}`, { headers: asA });
      expect(own.status).toBe(200);
      const ids = (await own.json()).entries.map((s: { id: string }) => s.id);
      expect(ids).toContain(scopeA);
      expect(ids).not.toContain(scopeB);

      expect((await app.request(`/scopes?tenantId=${tB}`, { headers: asA })).status).toBe(403);
      expect((await app.request('/scopes', { headers: asA })).status).toBe(403);
    });

    it('REFUSES an unnarrowed read — a missing filter is not a fleet answer', async () => {
      // The forced-filter routes answer fleet-wide when `tenantId` is absent. For this
      // credential absent is a refusal, not a default, because "I forgot the filter"
      // and "give me everything" are the same request on the wire.
      expect((await app.request('/admin-log', { headers: asA })).status).toBe(403);
      expect((await app.request('/ops-failures', { headers: asA })).status).toBe(403);
      expect((await app.request(`/ops-failures?tenantId=${tA}`, { headers: asA })).status).toBe(200);
    });

    it('REFUSES a foreign tenant in a BODY — and allows its own', async () => {
      const foreign = await app.request('/scopes', {
        method: 'POST', headers: asA,
        body: JSON.stringify({ tenantId: tB, scopeId: ulid(), slug: 'stolen' }),
      });
      expect(foreign.status).toBe(403);

      const mine = scopeId.parse(ulid());
      const own = await app.request('/scopes', {
        method: 'POST', headers: asA,
        body: JSON.stringify({ tenantId: tA, scopeId: mine, slug: 'mine' }),
      });
      expect(own.status).toBe(201);
    });

    it('REFUSES a caller-asserted tenant header that disagrees with the credential', async () => {
      // The pre-#977 shape: a fleet credential plus `x-substrat-tenant`. Presenting the
      // header is fine — the CLI and the dashboard both send it — but it can only ever
      // repeat what the credential already says.
      const lying = await app.request(`/tenants/${tA}`, { headers: { ...asA, [TENANT_HEADER]: tB } });
      expect(lying.status).toBe(403);
      const honest = await app.request(`/tenants/${tA}`, { headers: { ...asA, [TENANT_HEADER]: tA } });
      expect(honest.status).toBe(200);
    });

    // -- it is not staff -----------------------------------------------------

    it('is NOT staff: the fleet list and every unlisted route are refused', async () => {
      // The fleet tenant list is the one-line version of what a staff token is.
      expect((await app.request('/tenants', { headers: asA })).status).toBe(403);
      // Admission, the marketplace listing flip, members — none of them are on the
      // allowlist, so forgetting one costs a dashboard feature and never reach.
      const admit = await app.request(`/verticals/${encodeURIComponent('acme/app')}/versions/${ulid()}/admit`, {
        method: 'POST', headers: asA,
      });
      expect(admit.status).toBe(403);
    });

    it('cannot mint another credential — not for anyone, not for itself', async () => {
      // The mint is staff-only on BOTH allowlists. If it were not, the confinement
      // would be advisory: a token could hand itself a different tenant's.
      for (const t of [tB, tA]) {
        const res = await app.request('/tenant-tokens', {
          method: 'POST', headers: asA, body: JSON.stringify({ tenantId: t }),
        });
        expect(res.status).toBe(403);
      }
    });

    it('CAN mint the CI push token for its own tenant, and not for another', async () => {
      const own = await app.request('/push-tokens', {
        method: 'POST', headers: asA, body: JSON.stringify({ tenantId: tA }),
      });
      expect(own.status).toBe(201);
      const foreign = await app.request('/push-tokens', {
        method: 'POST', headers: asA, body: JSON.stringify({ tenantId: tB }),
      });
      expect(foreign.status).toBe(403);
    });

    // -- ownership narrowing, where the tenant is a registry fact -------------

    it('reads its own vertical and hides another tenant’s as absent', async () => {
      const own = await app.request(`/verticals/${encodeURIComponent('acme/app')}/versions`, { headers: asA });
      expect(own.status).toBe(200);
      expect((await own.json()).entries).toHaveLength(1);

      // 404, not 403: a slug this tenant does not own reads as absent (K-3).
      const foreign = await app.request(`/verticals/${encodeURIComponent('rival/app')}/versions`, { headers: asA });
      expect(foreign.status).toBe(404);
    });

    it('reads what it runs of a LISTED vertical another tenant published — and nothing narrowed on purpose', async () => {
      // A listed vertical is installable by every tenant, so a tenant running it must see
      // its versions and prod channel (the app page's "Running"); owning it decides who may
      // push or promote, not who may read. Before this, the app page of every tenant but
      // the publisher's showed "no version".
      const slug = 'rival/listed';
      await host.admin.registerVertical(staff, { slug, name: 'Rival Listed', source: 'cli', ownerTenant: tB });
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id, verticalSlug: slug, version: '2.0.0',
        manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: 'rival-listed',
      });
      await host.admin.admitVersion(staff, id);
      await host.admin.promoteVersion(staff, slug, 'prod', id);
      const path = `/verticals/${encodeURIComponent(slug)}`;

      // Unlisted: absent, exactly like any other tenant's vertical.
      expect((await app.request(`${path}/versions`, { headers: asA })).status).toBe(404);
      expect((await app.request(`${path}/channels`, { headers: asA })).status).toBe(404);

      expect((await app.request(`${path}/versions/${id}/concept`, { headers: asA })).status).toBe(404);

      await host.admin.setVerticalListed(staff, slug, true);
      const versions = await app.request(`${path}/versions`, { headers: asA });
      expect(versions.status).toBe(200);
      expect((await versions.json()).entries.map((v: { id: string }) => v.id)).toEqual([id]);
      const channels = await app.request(`${path}/channels`, { headers: asA });
      expect(channels.status).toBe(200);
      expect((await channels.json()).entries.find((c: { channel: string }) => c.channel === 'prod')?.versionId).toBe(id);
      for (const read of ['registry', 'schedules', 'flow', 'model', 'assets', 'concept']) {
        expect((await app.request(`${path}/versions/${id}/${read}`, { headers: asA })).status, read).not.toBe(404);
      }

      // Still owner-only: migration SQL, the prod history, and every write.
      expect((await app.request(`${path}/versions/${id}/migrations`, { headers: asA })).status).toBe(404);
      expect((await app.request(`${path}/channels/prod/history`, { headers: asA })).status).toBe(404);
      expect((await app.request(path, { method: 'DELETE', headers: asA })).status).toBe(404);
      expect((await app.request(`${path}/channels/prod/promote`, {
        method: 'POST', headers: asA, body: JSON.stringify({ versionId: id }),
      })).status).not.toBe(200);
    });

    it('cannot DELETE another tenant’s vertical', async () => {
      const foreign = await app.request(`/verticals/${encodeURIComponent('rival/app')}`, {
        method: 'DELETE', headers: asA,
      });
      expect(foreign.status).toBe(404);
      expect((await host.admin.listVerticals(staff)).some((v) => v.slug === 'rival/app')).toBe(true);
    });

    it('lists only its own registry slice, and the published catalog', async () => {
      const mine = await app.request(`/verticals?ownerTenant=${tA}`, { headers: asA });
      expect(mine.status).toBe(200);
      expect((await mine.json()).entries.map((v: { slug: string }) => v.slug)).toEqual(['acme/app']);
      const batch = await app.request(`/verticals?ownerTenant=${tA}&deployments=1`, { headers: asA });
      expect(await batch.json()).toMatchObject({ deployments: true, entries: [{ slug: 'acme/app', ownerTenant: tA }] });
      expect((await app.request(`/verticals?ownerTenant=${tB}&deployments=1`, { headers: asA })).status).toBe(403);
      // Asking for the whole registry, or for the rival's slice, is refused rather
      // than quietly narrowed — the dashboard used to page everything and filter.
      expect((await app.request('/verticals', { headers: asA })).status).toBe(403);
      expect((await app.request(`/verticals?ownerTenant=${tB}`, { headers: asA })).status).toBe(403);
    });

    // -- script-grain observability: a fleet read, narrowed on the plane ------

    it('sees only its own services’ telemetry, on a route that takes no tenant', async () => {
      const metrics = await app.request('/observability/metrics?hours=1', { headers: asA });
      expect(metrics.status).toBe(200);
      expect((await metrics.json()).map((r: { service: string }) => r.service)).toEqual(['acme-app']);

      // The rival's credential sees the mirror image — so the filter is the pin, not
      // a constant that happens to match.
      const theirs = await app.request('/observability/metrics?hours=1', { headers: asB });
      expect((await theirs.json()).map((r: { service: string }) => r.service)).toEqual(['rival-app']);

      // Naming someone else's script explicitly answers nothing, not their lines.
      const logs = await app.request('/observability/logs?service=rival-app', { headers: asA });
      expect(logs.status).toBe(200);
      expect(await logs.json()).toEqual([]);

      const series = await app.request('/observability/metrics-series?service=rival-app&service=acme-app', {
        headers: asA,
      });
      expect((await series.json()).map((r: { service: string }) => r.service)).toEqual(['acme-app']);
    });

    // -- the mint route ------------------------------------------------------

    it('mints for a tenant that does not exist yet — that IS the sign-up bootstrap', async () => {
      // The dashboard's FIRST call for a new team is `ensureTenant`, over this same
      // seam. A mint that required the directory row would make that unreachable: no
      // row, no credential, no way to create the row. So it mints, and what the
      // credential can do until the row exists is create exactly that row.
      const fresh = tenantId.parse(ulid());
      const minted = await app.request('/tenant-tokens', {
        method: 'POST', headers: staffHeaders, body: JSON.stringify({ tenantId: fresh }),
      });
      expect(minted.status).toBe(201);
      const asFresh = {
        [SERVICE_TOKEN_HEADER]: ((await minted.json()) as { token: string }).token,
        'content-type': 'application/json',
      };

      // It reaches nothing — including the tenant it is FOR, which has no rows yet.
      expect((await app.request(`/tenants/${fresh}`, { headers: asFresh })).status).toBe(404);
      // …and it still cannot name anybody else's.
      expect((await app.request(`/tenants/${tA}`, { headers: asFresh })).status).toBe(403);
      const stealing = await app.request('/tenants', {
        method: 'POST', headers: asFresh,
        body: JSON.stringify({ id: tenantId.parse(ulid()), slug: 'not-mine', name: 'Not Mine' }),
      });
      expect(stealing.status).toBe(403);

      // What it CAN do: bootstrap its own row, and then act inside it.
      const bootstrap = await app.request('/tenants', {
        method: 'POST', headers: asFresh,
        body: JSON.stringify({ id: fresh, slug: 'fresh-co', name: 'Fresh Co' }),
      });
      expect(bootstrap.status).toBe(201);
      expect((await app.request(`/tenants/${fresh}`, { headers: asFresh })).status).toBe(200);
    });

    // -- #977's second half: the allowlist names acts, and rows name the person ----

    const mintPerson = async (t: string, principal: string): Promise<Record<string, string>> => {
      const res = await app.request('/tenant-tokens', {
        method: 'POST', headers: staffHeaders, body: JSON.stringify({ tenantId: t, principal }),
      });
      expect(res.status).toBe(201);
      const { token } = (await res.json()) as { token: string };
      return { [SERVICE_TOKEN_HEADER]: token, 'content-type': 'application/json' };
    };
    const put = (path: string, headers: Record<string, string>, body?: unknown) =>
      app.request(path, { method: 'PUT', headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

    it('writes the person beside the service actor — and two people at once each get their own row', async () => {
      const ann = principalId.parse(ulid());
      const bo = principalId.parse(ulid());
      const [asAnn, asBo] = await Promise.all([mintPerson(tA, ann), mintPerson(tA, bo)]);
      // Interleaved on ONE app: the person is per request, never a mode the app is left in.
      // Each rename names a value no other request sets, so neither is a no-op (which is
      // not audited) whichever order the three land in (#2138).
      const [renamed, granted, bare] = await Promise.all([
        app.request(`/tenants/${tA}`, { method: 'PATCH', headers: asAnn, body: JSON.stringify({ name: 'Acme, renamed' }) }),
        put(`/tenants/${tA}/entitlements/app`, asBo),
        app.request(`/tenants/${tA}`, { method: 'PATCH', headers: asA, body: JSON.stringify({ name: 'Acme, by nobody' }) }),
      ]);
      expect([renamed.status, granted.status, bare.status]).toEqual([200, 200, 200]);

      const log = await host.admin.auditLog(staff, { tenantId: tA });
      const of = (p: string) => log.filter((r) => r.onBehalfOf?.principal === p);
      expect(of(ann).map((r) => [r.action, r.after])).toEqual([['setTenantName', { name: 'Acme, renamed' }]]);
      expect(of(bo).map((r) => r.action)).toEqual(['grantEntitlement']);
      for (const r of [...of(ann), ...of(bo)]) {
        expect(r.actor).toBe(serviceActor);
        expect(r.onBehalfOf?.tenantId).toBe(tA);
      }
      // A token minted for nobody still writes an unattributed row, as before #977.
      expect(
        log.filter((r) => r.action === 'setTenantName' && r.onBehalfOf == null).map((r) => [r.actor, r.after]),
      ).toEqual([[serviceActor, { name: 'Acme, by nobody' }]]);
    });

    it('names the person on the access rows a route reads through its helpers too (#2860)', async () => {
      const cy = principalId.parse(ulid());
      // The route reads the registry row through its readability check before it lists versions.
      const res = await app.request(`/verticals/${encodeURIComponent('acme/app')}/versions`, { headers: await mintPerson(tA, cy) });
      expect(res.status).toBe(200);
      const rows = (await host.admin.accessLog(staff, { method: 'listVerticals' }))
        .filter((r) => r.method === 'listVerticals' && r.onBehalfOf?.principal === cy);
      expect(rows.map((r) => [r.actor, r.onBehalfOf])).toEqual([[serviceActor, { principal: cy, tenantId: tA }]]);
    });

    it('refuses a mint whose impersonation names nobody', async () => {
      const res = await app.request('/tenant-tokens', {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({ tenantId: tA, impersonation: { session: 's', by: staff } }),
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    });

    it('grants itself only what an install would — never `builder`, never a plan', async () => {
      // `acme/app` declares nothing, so it gates on its bare slug: an install grants `app`.
      expect((await put(`/tenants/${tA}/entitlements/app`, asA)).status).toBe(200);
      // The escalation the catch-all allowed: any key, `builder` included.
      expect((await put(`/tenants/${tA}/entitlements/builder`, asA)).status).toBe(403);
      // Pricing is the platform's, even on a key the tenant may hold.
      expect((await put(`/tenants/${tA}/entitlements/app`, asA, { plan: 'pro' })).status).toBe(403);
      // Staff still grant anything — the rule is the tenant credential's, not the route's.
      expect((await put(`/tenants/${tA}/entitlements/builder`, staffHeaders)).status).toBe(200);
      await app.request(`/tenants/${tA}/entitlements/builder`, { method: 'DELETE', headers: staffHeaders });
    });

    it('reads only its own entitlement grants, without gaining another tenant route', async () => {
      expect((await put(`/tenants/${tA}/entitlements/app`, asA)).status).toBe(200);
      const own = await app.request(`/tenants/${tA}/entitlements`, { headers: asA });
      expect(own.status).toBe(200);
      expect((await own.json()).map((g: { entitlementKey: string }) => g.entitlementKey)).toContain('app');
      expect((await app.request(`/tenants/${tB}/entitlements`, { headers: asA })).status).toBe(403);
      expect((await app.request('/tenants', { headers: asA })).status).toBe(403);
    });

    it('does not reach the tenant-level acts the dashboard never issues', async () => {
      const refused = [
        ['PATCH', `/tenants/${tA}/status`, { status: 'suspended' }],
        ['DELETE', `/tenants/${tA}/entitlements/app`, undefined],
        ['POST', `/tenants/${tA}/scopes/${scopeA}/redrain-events`, {}],
        ['POST', `/tenants/${tA}/scopes/${scopeA}/redrain-count`, {}],
        ['POST', `/tenants/${tA}/scopes/${scopeA}/unsuspend`, undefined],
      ] as const;
      for (const [method, path, body] of refused) {
        const res = await app.request(path, {
          method,
          headers: asA,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        expect(`${method} ${path} → ${res.status}`).toBe(`${method} ${path} → 403`);
      }
      // The twin: its own tenant row, on the route it does issue.
      expect((await app.request(`/tenants/${tA}`, { headers: asA })).status).toBe(200);
    });

    it('cannot rebind its scope onto another tenant’s PRIVATE vertical — which reads as absent', async () => {
      const foreign = await app.request(`/tenants/${tA}/scopes/${scopeA}/rebind-vertical`, {
        method: 'POST', headers: asA, body: JSON.stringify({ vertical: 'rival/app' }),
      });
      expect(foreign.status).toBe(404);
      // The twin: its own vertical passes this check (whatever the rebind then decides).
      const own = await app.request(`/tenants/${tA}/scopes/${scopeA}/rebind-vertical`, {
        method: 'POST', headers: asA, body: JSON.stringify({ vertical: 'acme/app' }),
      });
      expect(own.status).not.toBe(404);
      expect(own.status).not.toBe(403);
    });

    it('501s the mint when no secret is configured', async () => {
      const bare = createControlPlaneApi({ host, authenticate: UNSAFE_devPlatformActorAuth() });
      const res = await bare.request('/tenant-tokens', {
        method: 'POST', headers: staffHeaders, body: JSON.stringify({ tenantId: tA }),
      });
      expect(res.status).toBe(501);
    });

    it('leaves staff and builder principals exactly as they were', async () => {
      // The fleet list, the whole registry, another tenant's row: all still staff's.
      expect((await app.request('/tenants', { headers: staffHeaders })).status).toBe(200);
      expect((await app.request(`/tenants/${tB}`, { headers: staffHeaders })).status).toBe(200);
      expect((await app.request('/observability/metrics?hours=1', { headers: staffHeaders })).status).toBe(200);
      expect(
        ((await (await app.request('/observability/metrics?hours=1', { headers: staffHeaders })).json()) as unknown[])
          .length,
      ).toBe(2);

      // A CI push token is still a builder: its own verticals, nothing else.
      const ci = await mintPushToken(PUSH_SECRET, {
        actor: await pushActorFor(tA), tenantId: tA, tenantSlug: 'acme',
      });
      const asCi = { [SERVICE_TOKEN_HEADER]: ci, 'content-type': 'application/json' };
      expect((await app.request('/tenants', { headers: asCi })).status).toBe(403);
      const owned = await app.request('/verticals', { headers: asCi });
      expect(owned.status).toBe(200);
      expect((await owned.json()).entries.map((v: { slug: string }) => v.slug)).toEqual(['acme/app']);
    });
  });
});
