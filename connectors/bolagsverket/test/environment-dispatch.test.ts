import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  moduleManifest,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  type ConnectionId,
  type DomainEvent,
  type PlatformRequest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { INERT_SCOPE_REASON, assertAllowed, isPrimaryScope, previewScopeSlug, ulid, webCryptoSecretBox, type FetchLike, type OperationHandler } from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { heldVersion, testOperations } from '@substrat-run/contract-tests';
import {
  ConnectionRelayError,
  ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL,
  connectorDispatchHandler,
  drainScopePlatformRequests,
  relayConnectionBind,
  relayConnectionUpsert,
  type VerticalClient,
} from '@substrat-run/control-plane-api';
import { BOLAGSVERKET_CONNECTION_GRANTS, BOLAGSVERKET_LOOKUP_REQUESTED, bolagsverketLookupLanding } from '../src/index.js';
import { ACTIVE, API_BASE, TOKEN, TOKEN_URL } from './fixture.js';
import { bolagsverketBinder, bolagsverketDispatch } from './on-host.js';

/**
 * D-83, #3530 step 6: Bolagsverket's routed lookup (`connector:bolagsverket`) through a named
 * environment's OWN connection. An install's lookup goes through the tenant's connection and lands in
 * the install exactly as before. The scope of an environment given connections of its own holds a
 * Bolagsverket connection of its own (the relay admits it there and nowhere in an install), binds it
 * through the binding relay, and its lookups go through it and land in its own scope; the tenant's
 * client, which is production's, is never asked. Held against a real directory, whose
 * `connectionReach` decides the reach the drain hands the handler, with the control plane's wiring.
 *
 * Two Bolagsverket clients: every token is minted for the client id it was asked with, and every
 * lookup is counted against the client whose token it carries, so a lookup through the wrong
 * credential shows in the count.
 */
describe("Bolagsverket's routed lookup through a named environment's own connection (#3530 step 6)", () => {
  const SLUG = 'crm';
  const ENV = 'sandbox';
  const KIND = 'connector:bolagsverket';
  const LAND = permissionKey.parse('organisation:record');
  const LOOKUP = permissionKey.parse('crm:lookup');
  const OPERATION = 'crm/record-organisation-lookup';
  const CONFIG = { environment: 'test' as const, tokenUrl: TOKEN_URL, apiBase: API_BASE };
  const CLIENTS = { production: 'production-client', sandbox: 'sandbox-client' } as const;
  const secretOf = (which: keyof typeof CLIENTS) => ({ clientId: CLIENTS[which], clientSecret: `${which}-secret` });

  let dir: string;
  let host: SqliteScopeHost;
  let actor = platformActorId.parse(ulid());
  let author = principalId.parse(ulid());
  let t: TenantId;
  let install: ScopeId;
  let env: ScopeId;
  let tenants: ConnectionId;
  /** Each provider call, by the client it was made as. */
  let calls: { client: string; path: string }[];
  /** What each scope's landing operation was handed, by scope. */
  let landed: { scopeId: string; connectionId: string; outcome: string }[];

  const router: FetchLike = (async (input: string, init?: Parameters<FetchLike>[1]) => {
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (input === TOKEN_URL) {
      const client = new URLSearchParams(String(init?.body ?? '')).get('client_id') ?? 'none';
      calls.push({ client, path: 'token' });
      return json({ ...TOKEN, access_token: `TOKEN-${client}` });
    }
    const auth = new Headers(init?.headers as ConstructorParameters<typeof Headers>[0]).get('authorization') ?? '';
    calls.push({ client: auth.replace('Bearer TOKEN-', ''), path: new URL(input).pathname });
    return json(ACTIVE);
  }) as FetchLike;

  /** The upsert relay as the control plane wires it: Bolagsverket is no install's own, and an environment's alone. */
  const relay = (s: ScopeId, owner: boolean) =>
    relayConnectionUpsert(
      host,
      actor,
      {
        tenantId: t, scopeId: s, provider: 'bolagsverket', label: 'Bolagsverket', secret: secretOf(owner ? 'sandbox' : 'production'),
        grants: [...BOLAGSVERKET_CONNECTION_GRANTS], createdBy: author, ...(owner ? { owner: 'scope' as const } : {}),
      },
      {
        scopeOwned: {
          proven: true,
          scopeOwnable: () => false,
          environmentOwnable: (p) => p === 'bolagsverket',
          readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
        },
      },
    );

  const landings = () => ({ read: (slug: string, versionId: string) => host.versionConnectionLandings(slug, versionId), binders: { bolagsverket: bolagsverketBinder } });
  const bindOwn = (s: ScopeId, connectionId: ConnectionId) =>
    relayConnectionBind(host, actor, { tenantId: t, scopeId: s, connectionId, options: {}, boundBy: author }, { proven: true, landings: landings() });

  /** Ask for a lookup in `s`; answers the routed event, read off the outbox. */
  const lookup = async (s: ScopeId) => {
    const stub = await host.getScope(author, t, s);
    await stub.invoke('crm/lookup', { requestId: ulid(), organisationNumber: '556000-0001', subject: { entityType: 'customer', entityId: 'c1' } });
    return (await stub.invoke<DomainEvent>('test/sent', {}))!;
  };

  const intent = (event: DomainEvent): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind: KIND,
    payload: { executorId: 'bolagsverket', event },
    requestedBy: author,
    status: 'pending',
    attempts: 0,
    lastError: null,
    failure: null,
    impersonation: null,
    result: null,
    requestedAt: new Date().toISOString() as PlatformRequest['requestedAt'],
    settledAt: null,
  });

  /** One drain of `s` as the control plane runs it: the reach read from the directory for a non-install. */
  const drain = async (s: ScopeId, event: DomainEvent, opts: { own?: boolean } = {}) => {
    const rec = (await host.admin.getScopeRecord(actor, t, s))!;
    const reach = isPrimaryScope(rec) ? undefined : await host.admin.connectionReach(actor, t, s);
    const pending = [intent(event)];
    const settled = new Map<string, { status: string; lastError?: string | null }>();
    await drainScopePlatformRequests(
      {
        listPlatformRequests: async () => pending,
        settlePlatformRequest: async (_t: unknown, _s: unknown, id: string, o: { status: string; lastError?: string | null }) => void settled.set(id, o),
      } as unknown as Pick<VerticalClient, 'listPlatformRequests' | 'settlePlatformRequest'>,
      {
        tenantId: t, scopeId: s, vertical: SLUG, scope: { kind: rec.kind, forkedFrom: rec.forkedFrom },
        lifecycle: { scope: 'active', tenant: 'active' }, ...(reach ? { reach } : {}),
      },
      {
        [KIND]: connectorDispatchHandler({
          host,
          connector: bolagsverketDispatch(host, CONFIG),
          ...((opts.own ?? true) ? { ownConnector: bolagsverketDispatch(host, CONFIG, { own: true }) } : {}),
        }),
      },
      { ownConnectionKind: (k) => k === KIND },
    );
    return settled.get(pending[0]!.id);
  };

  const choose = (value: 'none' | 'own-connections') => host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, value);
  const asked = (client: string) => calls.filter((c) => c.client === client).length;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'bolagsverket-environment-dispatch-'));
    calls = [];
    landed = [];
    actor = platformActorId.parse(ulid());
    author = principalId.parse(ulid());
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)), fetch: router });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/crm', version: '1.0.0', kernelContract: '^0.0.1',
        permissions: [
          { key: 'organisation:record', description: 'land a lookup' },
          { key: 'crm:lookup', description: 'ask for a lookup' },
        ],
        events: { emits: [{ type: BOLAGSVERKET_LOOKUP_REQUESTED, schemaVersion: 1 }], consumes: [] },
        migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
        attachmentTargets: [],
        entitlementKey: 'crm',
      }),
      ...testOperations({
        [OPERATION]: (async (ctx, input: unknown) => {
          assertAllowed(await ctx.check(LAND));
          const landing = bolagsverketLookupLanding.parse(input);
          landed.push({ scopeId: ctx.scopeId, connectionId: landing.connectionId, outcome: landing.outcome });
          return { ok: true };
        }) as OperationHandler<never, unknown>,
        'crm/lookup': (async (ctx, input: unknown) => {
          assertAllowed(await ctx.check(LOOKUP));
          ctx.emit({ type: BOLAGSVERKET_LOOKUP_REQUESTED, schemaVersion: 1, entity: { entityType: 'customer', entityId: 'c1' }, piiClass: 'none', payload: input });
          return { ok: true };
        }) as OperationHandler<never, unknown>,
        // The routed envelope, read off the outbox as a CP-less host routes it.
        'test/sent': (async (ctx) =>
          ctx.sql
            .query<{ id: string; type: string; schema_version: number; occurred_at: string; tenant_id: string; scope_id: string; actor: string; entity_type: string; entity_id: string; pii_class: string; payload: string }>(
              `SELECT id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload
               FROM _substrat_outbox WHERE type = ? ORDER BY id DESC LIMIT 1`,
              [BOLAGSVERKET_LOOKUP_REQUESTED],
            )
            .map((r) => ({
              id: r.id, type: r.type, schemaVersion: r.schema_version, occurredAt: r.occurred_at, tenantId: r.tenant_id, scopeId: r.scope_id,
              actor: JSON.parse(r.actor), entity: { entityType: r.entity_type, entityId: r.entity_id }, piiClass: r.pii_class, payload: JSON.parse(r.payload),
            }))[0]) as OperationHandler<never, unknown>,
      }),
    });
    t = tenantId.parse(ulid());
    install = scopeId.parse(ulid());
    env = scopeId.parse(ulid());
    await host.admin.createTenant(actor, { id: t, slug: `acme-${t.slice(-6).toLowerCase()}`, name: 'Acme' });
    await host.admin.grantEntitlement(actor, t, 'crm');
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'CRM', source: 'builtin' });
    // An install provisioned the way one is today, and a named environment over a pinned preview
    // forked from it, the way `preview create --tag sandbox --ttl none` and `environment add` make one.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    await host.admin.defineRole(actor, t, { key: 'author', permissions: [LOOKUP], source: 'vertical' });
    for (const s of [install, env]) {
      await host.admin.activateScope(actor, t, s);
      await host.admin.assignRole(actor, { principalId: author, roleKey: 'author', node: { tenantId: t, scopeId: s } });
    }
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    // A version landing Bolagsverket on request, run by both scopes.
    const id = ulid();
    await host.admin.publishVersion(actor, await heldVersion({
      id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        registry: {
          permissions: [{ key: LAND, description: 'land a lookup', declaredBy: ['@test/crm'] }],
          roles: [],
          entityGrants: [],
          connections: [{ provider: 'bolagsverket', operation: OPERATION, permission: LAND, bind: 'on-request', declaredBy: ['@test/crm'] }],
        },
      }),
    }));
    await host.admin.admitVersion(actor, id);
    for (const s of [install, env]) await host.admin.bindScopeVersion(actor, t, s, id);
    // Production's Bolagsverket, connected and landing in the install the way a tenant's is today.
    tenants = (await relay(install, false)).connectionId as ConnectionId;
    await host.admin.grantToConnection(actor, { connectionId: tenants, permission: LAND, node: { tenantId: t, scopeId: install }, grantedBy: actor });
    const row = (await host.admin.listConnections(actor, { tenantId: t, vertical: SLUG })).find((c) => c.id === tenants)!;
    await bolagsverketBinder.bind(host, row, { tenantId: t, scopeId: install, vertical: SLUG, operation: OPERATION, permission: LAND });
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("looks an install's numbers up through the tenant's connection and lands them there, as before, whatever an environment beside it was given", async () => {
    expect(await host.admin.connectionReach(actor, t, install)).toBe('all');
    // No install may hold a Bolagsverket connection of its own: its connection is the tenant's, as it always was.
    await expect(relay(install, true)).rejects.toMatchObject({ status: 409 });

    expect(await drain(install, await lookup(install))).toMatchObject({ status: 'done' });
    await choose('own-connections');
    await bindOwn(env, (await relay(env, true)).connectionId as ConnectionId);
    // An environment's own connection beside it changes nothing an install looks up.
    expect(await drain(install, await lookup(install), { own: false })).toMatchObject({ status: 'done' });

    expect(landed).toEqual([
      { scopeId: install, connectionId: tenants, outcome: 'found' },
      { scopeId: install, connectionId: tenants, outcome: 'found' },
    ]);
    expect(asked(CLIENTS.production)).toBe(4);
    expect(asked(CLIENTS.sandbox)).toBe(0);
  });

  it("looks an environment's numbers up through its own connection alone once it was given connections of its own, never production's", async () => {
    // No choice made: inert, as every preview, and no connection of its own may be stored.
    expect(await host.admin.connectionReach(actor, t, env)).toBe('none');
    await expect(relay(env, true)).rejects.toBeInstanceOf(ConnectionRelayError);
    expect(await drain(env, await lookup(env))).toMatchObject({ status: 'failed', lastError: INERT_SCOPE_REASON });

    await choose('own-connections');
    expect(await host.admin.connectionReach(actor, t, env)).toBe('own');
    // Given connections of its own but holding no Bolagsverket yet: its lookup opens no other, so
    // production's is never asked, and it waits for one rather than falling back.
    expect(await drain(env, await lookup(env))).toMatchObject({ status: 'pending', lastError: expect.stringContaining("owns no live 'bolagsverket' connection") });

    // Its own connection: stored as the environment's scope's, and bound there alone.
    const own = (await relay(env, true)).connectionId as ConnectionId;
    const row = (await host.admin.listConnections(actor, { tenantId: t, ownerScopeId: env })).find((c) => c.id === own)!;
    await expect(bolagsverketBinder.bind(host, row, { tenantId: t, scopeId: install, vertical: SLUG, operation: OPERATION, permission: LAND })).rejects.toThrow(
      `binds that scope alone, not ${install}`,
    );
    await bindOwn(env, own);
    expect(await drain(env, await lookup(env))).toMatchObject({ status: 'done' });
    expect(landed).toEqual([{ scopeId: env, connectionId: own, outcome: 'found' }]);
    expect(asked(CLIENTS.sandbox)).toBe(2);

    // A drain wired without the own-connection lookup is refused, never sent through production's.
    expect(await drain(env, await lookup(env), { own: false })).toMatchObject({ status: 'failed', lastError: ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL });

    // Taken back: inert again at once, its connection kept and not reached.
    await choose('none');
    expect(await drain(env, await lookup(env))).toMatchObject({ status: 'failed', lastError: INERT_SCOPE_REASON });
    expect(asked(CLIENTS.sandbox)).toBe(2);

    // Production's client was never asked, and nothing reached the install.
    expect(asked(CLIENTS.production)).toBe(0);
    expect(landed.filter((l) => l.scopeId === install)).toEqual([]);
  });
});
