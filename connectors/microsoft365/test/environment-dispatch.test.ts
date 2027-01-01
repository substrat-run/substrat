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
import {
  INERT_SCOPE_REASON,
  assertAllowed,
  isPrimaryScope,
  previewScopeSlug,
  ulid,
  webCryptoSecretBox,
  type FetchLike,
  type OperationHandler,
} from '@substrat-run/kernel';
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
import { MICROSOFT365_CONNECTION_GRANTS, MICROSOFT365_FILES_EVENT, microsoft365ChannelChange, type Microsoft365FilesRequested } from '../src/index.js';
import { bindMicrosoft365Scope, microsoft365Binder, microsoft365Dispatch, sweepMicrosoft365Files } from './on-host.js';
import { APP_ID, FakeDrive, GRAPH, LOGIN } from './fake-drive.js';

/**
 * D-83, #3530 step 6: Microsoft 365's routed channel-file write (`connector:microsoft365`) through a
 * named environment's OWN connection. An install's write goes through the tenant's connection into
 * its folder exactly as before. The scope of an environment given connections of its own holds a
 * connection of its own (the relay admits it there and nowhere in an install), binds its own folder
 * through the binding relay, writes through it, and has what lands in that folder read back into its
 * own scope; the tenant's Microsoft 365, which is production's, is never asked. Held against a real
 * directory, whose `connectionReach` decides the reach the drain hands the handler, with the control
 * plane's wiring: the drain admits the kind for `own`, and the handler picks the delivery.
 *
 * Two Microsoft tenants, each its own drive: every call is routed by the Entra tenant it signed in to,
 * so a write that went through the wrong credential lands in the wrong drive and the count shows it.
 */
describe("Microsoft 365's routed write through a named environment's own connection (#3530 step 6)", () => {
  const SLUG = 'docs';
  const ENV = 'sandbox';
  const KIND = 'connector:microsoft365';
  const LAND = permissionKey.parse('docs:land');
  const ATTACH = permissionKey.parse('docs:attach');
  const READ = permissionKey.parse('docs:read');
  const SEND = permissionKey.parse('docs:send');
  const PROD_ENTRA = '11111111-2222-3333-4444-555555555555';
  const ENV_ENTRA = '99999999-8888-7777-6666-555555555555';
  const secretOf = (entra: string) => ({
    tenantId: entra,
    clientId: APP_ID,
    senders: 'office@acme.example',
    siteUrl: 'https://acme.sharepoint.com/sites/Team',
    clientSecret: 'test-client-secret-value',
  });

  let dir: string;
  let host: SqliteScopeHost;
  let actor = platformActorId.parse(ulid());
  let author = principalId.parse(ulid());
  let t: TenantId;
  let install: ScopeId;
  let env: ScopeId;
  let drives: { production: FakeDrive; sandbox: FakeDrive };
  let folders: { production: string; sandbox: string };
  let tenants: ConnectionId;
  /** What each scope's landing operation was handed, by scope. */
  let landed: { scopeId: string; name: string }[];

  /**
   * One `fetch` for both Microsoft tenants: a sign-in goes to the drive of the Entra tenant in its URL
   * and is answered a token naming that drive, and a Graph call goes to the drive its token names.
   */
  const router: FetchLike = (async (input: string, init?: Parameters<FetchLike>[1]) => {
    if (input.includes('/oauth2/v2.0/token')) {
      const which = input.includes(ENV_ENTRA) ? 'sandbox' : 'production';
      const res = await drives[which].fetch(input, init);
      const body = (await res.json()) as Record<string, unknown>;
      return new Response(JSON.stringify({ ...body, access_token: `TOKEN-${which}` }), { status: res.status, headers: { 'content-type': 'application/json' } });
    }
    const headers = { ...((init?.headers ?? {}) as Record<string, string>) };
    const which = headers.authorization === 'Bearer TOKEN-sandbox' ? 'sandbox' : 'production';
    if (headers.authorization) headers.authorization = 'Bearer TOKEN';
    return drives[which].fetch(input, { ...init, headers });
  }) as FetchLike;

  const options = () => ({ fetch: router, loginBase: LOGIN, graphBase: GRAPH, now: () => drives.production.now });

  /** The upsert relay as the control plane wires it: Microsoft 365 is no install's own, and an environment's alone. */
  const relay = (s: ScopeId, owner: boolean) =>
    relayConnectionUpsert(
      host,
      actor,
      {
        tenantId: t, scopeId: s, provider: 'microsoft365', label: 'Microsoft 365', secret: secretOf(owner ? ENV_ENTRA : PROD_ENTRA),
        grants: [...MICROSOFT365_CONNECTION_GRANTS], createdBy: author, ...(owner ? { owner: 'scope' as const } : {}),
      },
      {
        scopeOwned: {
          proven: true,
          scopeOwnable: () => false,
          environmentOwnable: (p) => p === 'microsoft365',
          readLandings: (slug, versionId) => host.versionConnectionLandings(slug, versionId),
        },
      },
    );

  /** The binding relay as the control plane wires it, with the landing binder `connectionBindersFor` builds. */
  const landings = () => ({ read: (slug: string, versionId: string) => host.versionConnectionLandings(slug, versionId), binders: { microsoft365: microsoft365Binder(options()) } });
  const bindOwn = (s: ScopeId, connectionId: ConnectionId, folder: string) =>
    relayConnectionBind(host, actor, { tenantId: t, scopeId: s, connectionId, options: { folder }, boundBy: author }, { proven: true, landings: landings() });

  /** Attach a file to a doc in `s` and ask for it in the channel; answers the routed event, read off the outbox. */
  const send = async (s: ScopeId, name: string) => {
    const attachments = await host.attachments(author, t, s);
    const a = await attachments.upload({
      entity: { entityType: 'doc', entityId: 'd1' }, filename: name, contentType: 'text/plain', visibility: 'internal', body: new TextEncoder().encode(`${name} from ${s}`),
    });
    const stub = await host.getScope(author, t, s);
    await stub.invoke('docs/send', { files: [{ attachmentId: a.id, size: a.size }], conflict: 'fail' } satisfies Partial<Microsoft365FilesRequested>);
    return (await stub.invoke<DomainEvent>('test/sent', {}))!;
  };

  /** The intent a CP-less host writes for the delivery: the kernel's own envelope. */
  const intent = (event: DomainEvent): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind: KIND,
    payload: { executorId: 'microsoft365', event },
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
          connector: microsoft365Dispatch(options()),
          ...((opts.own ?? true) ? { ownConnector: microsoft365Dispatch(options(), { own: true }) } : {}),
        }),
      },
      { ownConnectionKind: (k) => k === KIND },
    );
    return settled.get(pending[0]!.id);
  };

  const choose = (value: 'none' | 'own-connections') => host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, value);
  const calls = () => ({ production: drives.production.calls.length, sandbox: drives.sandbox.calls.length });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'm365-environment-dispatch-'));
    drives = { production: new FakeDrive(), sandbox: new FakeDrive() };
    folders = { production: drives.production.mkdir('root', 'General'), sandbox: drives.sandbox.mkdir('root', 'Sandbox') };
    landed = [];
    actor = platformActorId.parse(ulid());
    author = principalId.parse(ulid());
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)), fetch: router });
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/docs', version: '1.0.0', kernelContract: '^0.0.1',
        permissions: [
          { key: 'docs:land', description: 'land a channel change' },
          { key: 'docs:attach', description: 'attach bytes to a doc' },
          { key: 'docs:read', description: 'read a doc and its attachments' },
          { key: 'docs:send', description: 'put a doc in the channel' },
        ],
        events: { emits: [{ type: 'attachment.added', schemaVersion: 1 }, { type: MICROSOFT365_FILES_EVENT, schemaVersion: 1 }], consumes: [] },
        migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' },
        attachmentTargets: [{ entityType: 'doc', readPermission: 'docs:read', writePermission: 'docs:attach' }],
        entitlementKey: 'docs',
      }),
      ...testOperations({
        'docs/land': (async (ctx, input: unknown) => {
          assertAllowed(await ctx.check(LAND));
          const change = microsoft365ChannelChange.parse(input);
          if (change.change === 'upsert') landed.push({ scopeId: ctx.scopeId, name: change.name });
          return { ok: true };
        }) as OperationHandler<never, unknown>,
        'docs/send': (async (ctx, input: Microsoft365FilesRequested) => {
          assertAllowed(await ctx.check(SEND));
          ctx.emit({ type: MICROSOFT365_FILES_EVENT, schemaVersion: 1, entity: { entityType: 'doc', entityId: 'd1' }, piiClass: 'none', payload: input });
          return { ok: true };
        }) as OperationHandler<never, unknown>,
        // The routed envelope, read off the outbox as a CP-less host routes it.
        'test/sent': (async (ctx) =>
          ctx.sql
            .query<{ id: string; type: string; schema_version: number; occurred_at: string; tenant_id: string; scope_id: string; actor: string; entity_type: string; entity_id: string; pii_class: string; payload: string }>(
              `SELECT id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload
               FROM _substrat_outbox WHERE type = ? ORDER BY id DESC LIMIT 1`,
              [MICROSOFT365_FILES_EVENT],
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
    await host.admin.grantEntitlement(actor, t, 'docs');
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Docs', source: 'builtin' });
    // An install provisioned the way one is today, and a named environment over a pinned preview
    // forked from it, the way `preview create --tag sandbox --ttl none` and `environment add` make one.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    await host.provisionBlobStore(actor, { tenantId: t, vertical: SLUG, binding: 'ATTACHMENTS' });
    await host.admin.defineRole(actor, t, { key: 'author', permissions: [READ, ATTACH, SEND], source: 'vertical' });
    for (const s of [install, env]) {
      await host.admin.activateScope(actor, t, s);
      await host.admin.assignRole(actor, { principalId: author, roleKey: 'author', node: { tenantId: t, scopeId: s } });
    }
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    // A version landing Microsoft 365 on request, run by both scopes.
    const id = ulid();
    await host.admin.publishVersion(actor, await heldVersion({
      id, verticalSlug: SLUG, version: `1.0.${id.toLowerCase()}`, manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null,
      manifestJson: JSON.stringify({
        registry: {
          permissions: [{ key: LAND, description: 'land a channel change', declaredBy: ['@test/docs'] }],
          roles: [],
          entityGrants: [],
          connections: [{ provider: 'microsoft365', operation: 'docs/land', permission: LAND, bind: 'on-request', declaredBy: ['@test/docs'] }],
        },
      }),
    }));
    await host.admin.admitVersion(actor, id);
    for (const s of [install, env]) await host.admin.bindScopeVersion(actor, t, s, id);
    // Production's Microsoft 365, connected and bound to the install's channel folder the way a tenant's is today.
    tenants = (await relay(install, false)).connectionId as ConnectionId;
    await host.admin.grantToConnection(actor, { connectionId: tenants, permission: LAND, node: { tenantId: t, scopeId: install }, grantedBy: actor });
    await bindMicrosoft365Scope(
      host,
      { connectionId: tenants, tenantId: t, scopeId: install, vertical: SLUG, operation: 'docs/land', permission: 'docs:land', folder: 'General' },
      options(),
    );
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes an install's files through the tenant's connection into its folder, as before, whatever an environment beside it was given", async () => {
    expect(await host.admin.connectionReach(actor, t, install)).toBe('all');
    // No install may hold a Microsoft 365 connection of its own: its connection is the tenant's, as it always was.
    await expect(relay(install, true)).rejects.toMatchObject({ status: 409 });

    expect(await drain(install, await send(install, 'before.txt'))).toMatchObject({ status: 'done' });
    await choose('own-connections');
    const own = (await relay(env, true)).connectionId as ConnectionId;
    await bindOwn(env, own, 'Sandbox');
    // An environment's own connection beside it changes nothing an install writes or reads back.
    expect(await drain(install, await send(install, 'after.txt'), { own: false })).toMatchObject({ status: 'done' });
    drives.production.put(folders.production, 'from-teams.txt', 'a person put this in the channel');
    expect((await sweepMicrosoft365Files(host, tenants, options())).failed).toEqual([]);

    expect(drives.production.childrenNamed(folders.production)).toEqual(expect.arrayContaining(['before.txt', 'after.txt', 'from-teams.txt']));
    expect(drives.sandbox.childrenNamed(folders.sandbox)).toEqual([]);
    expect(landed.filter((l) => l.scopeId === install).map((l) => l.name)).toEqual(expect.arrayContaining(['from-teams.txt']));
    expect(landed.filter((l) => l.scopeId !== install)).toEqual([]);
  });

  it("writes and reads back an environment's files through its own connection alone once it was given connections of its own, never production's", async () => {
    const production = calls().production;
    // No choice made: inert, as every preview, and no connection of its own may be stored.
    expect(await host.admin.connectionReach(actor, t, env)).toBe('none');
    await expect(relay(env, true)).rejects.toBeInstanceOf(ConnectionRelayError);
    expect(await drain(env, await send(env, 'inert.txt'))).toMatchObject({ status: 'failed', lastError: INERT_SCOPE_REASON });

    await choose('own-connections');
    expect(await host.admin.connectionReach(actor, t, env)).toBe('own');
    // Given connections of its own but holding no Microsoft 365 yet: its write opens no other, so
    // production's is never asked, and it waits for one rather than falling back.
    expect(await drain(env, await send(env, 'waiting.txt'))).toMatchObject({ status: 'pending', lastError: expect.stringContaining("owns no live 'microsoft365' connection") });

    // Its own connection: stored as the environment's scope's, and bound to its own folder there alone.
    const own = (await relay(env, true)).connectionId as ConnectionId;
    const row = (await host.admin.listConnections(actor, { tenantId: t, ownerScopeId: env })).find((c) => c.id === own)!;
    await expect(microsoft365Binder(options()).bind(host, row, { tenantId: t, scopeId: install, vertical: SLUG, operation: 'docs/land', permission: LAND, folder: 'General' })).rejects.toThrow(
      `binds that scope alone, not ${install}`,
    );
    await bindOwn(env, own, 'Sandbox');
    expect(await drain(env, await send(env, 'sent.txt'))).toMatchObject({ status: 'done' });
    expect(drives.sandbox.childrenNamed(folders.sandbox)).toEqual(['sent.txt']);
    expect(drives.sandbox.text(folders.sandbox, 'sent.txt')).toBe(`sent.txt from ${env}`);

    // Read back through its own connection into its own scope, once a person put a file in its folder.
    drives.sandbox.put(folders.sandbox, 'from-teams.txt', 'a person put this in the sandbox channel');
    expect((await sweepMicrosoft365Files(host, own, options())).failed).toEqual([]);
    expect(landed.filter((l) => l.name === 'from-teams.txt').map((l) => l.scopeId)).toEqual([env]);

    // A drain wired without the own-connection write is refused, never sent through production's.
    expect(await drain(env, await send(env, 'unwired.txt'), { own: false })).toMatchObject({ status: 'failed', lastError: ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL });

    // Taken back: inert again at once, its connection kept and not reached, on the way out or back.
    await choose('none');
    const sandbox = calls().sandbox;
    expect(await drain(env, await send(env, 'after.txt'))).toMatchObject({ status: 'failed', lastError: INERT_SCOPE_REASON });
    expect((await sweepMicrosoft365Files(host, own, options())).failed).toEqual([{ scopeId: env, error: expect.stringContaining(INERT_SCOPE_REASON), whole: true }]);
    expect(calls().sandbox).toBe(sandbox);
    expect(drives.sandbox.childrenNamed(folders.sandbox)).toEqual(expect.not.arrayContaining(['after.txt', 'unwired.txt', 'inert.txt', 'waiting.txt']));

    // Production's Microsoft 365 was never asked, and nothing reached the install.
    expect(calls().production).toBe(production);
    expect(drives.production.childrenNamed(folders.production)).toEqual([]);
    expect(landed.filter((l) => l.scopeId === install)).toEqual([]);
  });
});
