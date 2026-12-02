import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  moduleManifest,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  tenantId,
  type ConnectionId,
  type DomainEvent,
  type PermissionKey,
  type PlatformRequest,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import {
  INERT_SCOPE_REASON,
  isPrimaryScope,
  previewScopeSlug,
  ulid,
  undeclaredOperations,
  webCryptoSecretBox,
  type FetchLike,
  type ModuleRegistration,
  type OperationHandler,
  type ScopeStub,
} from '@substrat-run/kernel';
import { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { PROTOCOL_PERM as PERM, protocolModule } from '@substrat-run/engine-protocol';
import {
  ConnectionRelayError,
  ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL,
  connectorDispatchHandler,
  drainScopePlatformRequests,
  relayConnectionUpsert,
  type VerticalClient,
} from '@substrat-run/control-plane-api';
import { SCRIVE_CONNECTION_GRANTS, ScriveMock, scriveCallbackPath, scriveConnector, sweepScriveReconciliations } from '../src/index.js';
import { onDelivery, ownableDoorOn, reconcileOwnableOn } from './on-host.js';

/**
 * D-83, #3530 step 6: Scrive's routed delivery (`connector:scrive`) through a named environment's OWN
 * Scrive account. An install's request is sealed to and sent through the tenant's account exactly as
 * before. The scope of an environment given connections of its own holds an account of its own (the
 * relay admits it there and nowhere in an install), seals its parties' addresses to it, is sent
 * through it, and has its signatures read back through it into its own scope; production's account
 * is never asked. Held against a real directory, whose `connectionReach` decides the reach the drain
 * hands the handler, with the control plane's wiring: the drain admits the kind for `own`, and the
 * handler picks the delivery.
 */
describe("Scrive's routed delivery through a named environment's own account (#3530 step 6)", () => {
  const SLUG = 'meridian';
  const ENV = 'sandbox';
  const KIND = 'connector:scrive';
  const BASE = 'https://api-testbed.scrive.test';
  const PROD_SECRET = { clientId: 'ci-prod', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' };
  const ENV_SECRET = { clientId: 'ci-env', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' };

  let dir: string;
  let host: SqliteScopeHost;
  let actor = platformActorId.parse(ulid());
  let principal = principalId.parse(ulid());
  let t: TenantId;
  let install: ScopeId;
  let env: ScopeId;
  let production: ScriveMock;
  let sandbox: ScriveMock;
  /** Which account each provider call was signed by. */
  let calls: { production: number; sandbox: number };

  /** One `fetch` for both accounts, routed by the consumer key the call is signed with. */
  const fetchFor = (): FetchLike =>
    (async (input: string, init?: RequestInit) => {
      const sandboxed = (new Headers(init?.headers).get('authorization') ?? '').includes('oauth_consumer_key="ci-env"');
      calls[sandboxed ? 'sandbox' : 'production'] += 1;
      return (sandboxed ? sandbox : production).fetch(input, init as never);
    }) as unknown as FetchLike;

  const scrive = () => scriveConnector({ baseUrl: BASE, callbackUrl: (ref) => `https://cp.substrat.test${scriveCallbackPath(ref)}` });

  /** The relay as the control plane wires it: Scrive is no install's own, and an environment's alone. */
  const relay = (s: ScopeId, owner: boolean) =>
    relayConnectionUpsert(
      host,
      actor,
      {
        tenantId: t, scopeId: s, provider: 'scrive', label: 'Scrive', secret: owner ? ENV_SECRET : PROD_SECRET,
        grants: [...SCRIVE_CONNECTION_GRANTS], createdBy: principal, ...(owner ? { owner: 'scope' } : {}),
      },
      {
        scopeOwned: {
          proven: true,
          scopeOwnable: () => false,
          environmentOwnable: (p) => p === 'scrive',
          readLandings: async () => {
            throw new Error('Scrive declares no landing, and none is read for it');
          },
        },
      },
    );

  const stubOf = (s: ScopeId): Promise<ScopeStub> => host.getScope(principal, t, s);

  /** Instantiate, bind and request signatures in `s`; the second party's address is sealed. */
  const issue = async (s: ScopeId) => {
    const stub = await stubOf(s);
    // One open protocol per employee: each request is a new hire's.
    const inst = await stub.invoke<{ id: string }>('protocol/instantiate', { templateKey: 'anstallningsavtal', entityType: 'employee', entityId: ulid() });
    await stub.invoke('protocol/bind-document', {
      instanceId: inst.id,
      contentRef: { entityType: 'employment-terms', entityId: '01JTERMS000000000000000000' },
      contentHash: 'ab'.repeat(32),
    });
    await stub.invoke('protocol/request-signatures', {
      instanceId: inst.id,
      method: 'scrive',
      parties: [
        { label: 'Arbetsgivare', kind: 'principal', ref: principal, signatureKind: 'primary', contact: { email: `arbetsgivare@${s.toLowerCase()}.se` } },
        { label: 'Anställd', kind: 'external', contact: { email: `anstalld@${s.toLowerCase()}.se` } },
      ],
    });
    const [event] = await stub.invoke<DomainEvent[]>('test/requested', { instanceId: inst.id });
    return { instanceId: inst.id, event: event! };
  };

  /** The intent a CP-less host writes for the delivery: the kernel's own envelope, read off the outbox. */
  const intent = (event: DomainEvent): PlatformRequest => ({
    id: platformRequestId.parse(ulid()),
    kind: KIND,
    payload: { executorId: 'scrive', event },
    requestedBy: principal,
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
  const drain = async (s: ScopeId, pending: PlatformRequest[], opts: { own?: boolean } = {}) => {
    const rec = (await host.admin.getScopeRecord(actor, t, s))!;
    const reach = isPrimaryScope(rec) ? undefined : await host.admin.connectionReach(actor, t, s);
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
          connector: onDelivery(scrive()),
          ...((opts.own ?? true) ? { ownConnector: onDelivery(scrive(), { own: true }) } : {}),
        }),
      },
      { ownConnectionKind: (k) => k === KIND },
    );
    return pending.map((p) => settled.get(p.id));
  };

  const choose = (value: 'none' | 'own-connections') => host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, value);
  const emailsAt = (mock: ScriveMock) => [...mock.documents.values()].flatMap((d) => d.parties.map((p) => p.email));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'scrive-environment-dispatch-'));
    production = new ScriveMock();
    sandbox = new ScriveMock();
    calls = { production: 0, sandbox: 0 };
    actor = platformActorId.parse(ulid());
    principal = principalId.parse(ulid());
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)), fetch: fetchFor() });
    host.registerModule(protocolModule);
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/hr', version: '1.0.0', kernelContract: '^0.0.1', permissions: [],
        events: { emits: [], consumes: [] }, migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [],
        entityRelations: [{ entityType: 'protocol', parentType: 'employee' }], entitlementKey: 'hr',
      }),
      ...undeclaredOperations('a test fixture reading the routed envelope off the outbox, as a CP-less host routes it', {
        'test/requested': (async (ctx, input: { instanceId: string }) =>
          ctx.sql
            .query<{ id: string; type: string; schema_version: number; occurred_at: string; tenant_id: string; scope_id: string; actor: string; entity_type: string; entity_id: string; pii_class: string; payload: string }>(
              `SELECT id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class, payload
               FROM _substrat_outbox WHERE type = 'protocol.signatures-requested' AND entity_id = ?`,
              [input.instanceId],
            )
            .map((r) => ({
              id: r.id, type: r.type, schemaVersion: r.schema_version, occurredAt: r.occurred_at, tenantId: r.tenant_id, scopeId: r.scope_id,
              actor: JSON.parse(r.actor), entity: { entityType: r.entity_type, entityId: r.entity_id }, piiClass: r.pii_class, payload: JSON.parse(r.payload),
            }))) as OperationHandler<never, unknown>,
      }),
    } satisfies ModuleRegistration);
    t = tenantId.parse(ulid());
    install = scopeId.parse(ulid());
    env = scopeId.parse(ulid());
    await host.admin.createTenant(actor, { id: t, slug: `nordljus-${t.slice(-6).toLowerCase()}`, name: 'Nordljus' });
    for (const key of ['protocol', 'hr']) await host.admin.grantEntitlement(actor, t, key);
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Meridian', source: 'builtin' });
    // An install provisioned the way one is today, and a named environment over a pinned preview
    // forked from it, the way `preview create --tag sandbox --ttl none` and `environment add` make one.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, jurisdiction: 'eu', vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, jurisdiction: 'eu', vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    await host.admin.defineRole(actor, t, { key: 'hr', permissions: [PERM.create, PERM.bind, PERM.requestSignature, PERM.read] as PermissionKey[], source: 'vertical' });
    for (const s of [install, env]) {
      await host.admin.activateScope(actor, t, s);
      await host.admin.assignRole(actor, { principalId: principal, roleKey: 'hr', node: { tenantId: t, scopeId: s } });
      await (await stubOf(s)).invoke('protocol/define-template', {
        key: 'anstallningsavtal', title: 'Anställningsavtal',
        content: { kind: 'document', documentType: 'anstallningsavtal', hashRecipe: 'sha256 over the terms row, fields in fixed order' },
      });
    }
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    // Production's account, connected through the relay the way a tenant connects it today.
    await relay(install, false);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("seals and sends an install's request through the tenant's account, as before, whatever an environment beside it was given", async () => {
    expect(await host.admin.connectionReach(actor, t, install)).toBe('all');
    // No install may hold a Scrive account of its own: its connection is the tenant's, as it always was.
    await expect(relay(install, true)).rejects.toMatchObject({ status: 409 });

    const before = await issue(install);
    expect(await drain(install, [intent(before.event)])).toEqual([expect.objectContaining({ status: 'done' })]);
    await choose('own-connections');
    await relay(env, true);
    // An environment's own account beside it changes nothing an install seals or sends.
    const after = await issue(install);
    expect(await drain(install, [intent(after.event)], { own: false })).toEqual([expect.objectContaining({ status: 'done' })]);

    expect(production.documents.size).toBe(2);
    expect(emailsAt(production)).toEqual(expect.arrayContaining([`anstalld@${install.toLowerCase()}.se`]));
    expect(sandbox.documents.size).toBe(0);
    expect(calls.sandbox).toBe(0);
  });

  it("seals, sends and reads back an environment's request through its own account alone once it was given connections of its own, never production's", async () => {
    // No choice made: inert, as every preview, and no account of its own may be stored.
    expect(await host.admin.connectionReach(actor, t, env)).toBe('none');
    await expect(relay(env, true)).rejects.toBeInstanceOf(ConnectionRelayError);
    const inert = await issue(env);
    expect(await drain(env, [intent(inert.event)])).toEqual([expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON })]);

    await choose('own-connections');
    expect(await host.admin.connectionReach(actor, t, env)).toBe('own');
    // Given connections of its own but holding no Scrive account yet: its delivery opens no other, so
    // production's is never asked, and it waits for one rather than falling back.
    const waiting = await issue(env);
    expect(await drain(env, [intent(waiting.event)])).toEqual([expect.objectContaining({ status: 'pending', lastError: expect.stringContaining("owns no live 'scrive' connection") })]);
    expect(calls.production).toBe(0);

    // Its own account: stored as the environment's scope's, granted there alone.
    const own = (await relay(env, true)).connectionId as ConnectionId;
    const sent = await issue(env);
    expect(await drain(env, [intent(sent.event)])).toEqual([expect.objectContaining({ status: 'done' })]);
    // Sent through its own account, and the addresses opened with its own key: production's would not.
    expect(sandbox.documents.size).toBe(1);
    expect(emailsAt(sandbox)).toEqual(expect.arrayContaining([`anstalld@${env.toLowerCase()}.se`]));

    // Read back through its own account into its own scope, once a party signed at Scrive.
    const [documentId] = [...sandbox.documents.keys()];
    sandbox.sign(documentId!, 1, '2026-12-01T09:00:00.000Z');
    const read = await reconcileOwnableOn(host, own, sent.instanceId, { fetch: fetchFor(), baseUrl: BASE, actor });
    expect(read.recorded).toHaveLength(1);

    // A drain wired without the own-connection delivery is refused, never sent through production's.
    expect(await drain(env, [intent((await issue(env)).event)], { own: false })).toEqual([
      expect.objectContaining({ status: 'failed', lastError: ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL }),
    ]);

    // Taken back: inert again at once, its account kept and not reached, on the way out or back.
    await choose('none');
    const after = await issue(env);
    expect(await drain(env, [intent(after.event)])).toEqual([expect.objectContaining({ status: 'failed', lastError: INERT_SCOPE_REASON })]);
    const asked = calls.sandbox;
    await expect(reconcileOwnableOn(host, own, sent.instanceId, { fetch: fetchFor(), baseUrl: BASE, actor })).rejects.toThrow(INERT_SCOPE_REASON);
    // Its sweep (#3377: one `reconcile` call per row) refuses the open for every row, and asks its account nothing.
    const swept = await sweepScriveReconciliations(ownableDoorOn(host, own, { fetch: fetchFor(), baseUrl: BASE, actor }));
    expect(swept).toMatchObject({ polled: 0, failed: [{ instanceId: sent.instanceId, error: expect.stringContaining(INERT_SCOPE_REASON) }] });
    expect(calls.sandbox).toBe(asked);
    expect(sandbox.documents.size).toBe(1);

    // Production's account was never asked, and nothing reached the install.
    expect(calls.production).toBe(0);
    expect(production.documents.size).toBe(0);
  });
});
