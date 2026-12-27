import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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

/**
 * `examples/environment-signing` (D-83, #3530 step 6): the proof a person runs on a deployed TEST, run here as
 * far as a SQLite host goes. The fixture's own module and model are copied under this package (so they resolve
 * the workspace's engine, not an npm one) and driven through the operations the page's two buttons call:
 * `signing/ask` asks for ONE signature in a named environment given connections of its own, the platform's drain
 * sends it through the connector over the mock, and the document is in the ENVIRONMENT's account, never the
 * tenant's. It does not run what a push deploys: the entry, the routes, the page, the sign-in and the router.
 */
describe("environment-signing fixture: one signing request lands in the environment's own account (#3530 step 6)", () => {
  const SLUG = 'environment-signing';
  const ENV = 'sandbox';
  const KIND = 'connector:scrive';
  const BASE = 'https://api-testbed.scrive.test';
  const PROD_SECRET = { clientId: 'ci-prod', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' };
  const ENV_SECRET = { clientId: 'ci-env', clientSecret: 'cs', tokenId: 'ti', tokenSecret: 'ts' };
  const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/environment-signing');
  const copyDir = join(dirname(fileURLToPath(import.meta.url)), '.environment-signing-copy');

  let fixtureModule: ModuleRegistration;
  let SIGNER_EMAIL: string;
  let FIXTURE_PERM: { ask: PermissionKey; read: PermissionKey };

  beforeAll(async () => {
    // Under this package, so `@substrat-run/engine-protocol` and the rest resolve to the workspace's.
    rmSync(copyDir, { recursive: true, force: true });
    mkdirSync(join(copyDir, 'src'), { recursive: true });
    cpSync(join(fixtureDir, 'spec'), join(copyDir, 'spec'), { recursive: true });
    cpSync(join(fixtureDir, 'src/module.ts'), join(copyDir, 'src/module.ts'));
    const loaded = (await import(/* @vite-ignore */ pathToFileURL(join(copyDir, 'src/module.ts')).href)) as {
      fixtureModule: ModuleRegistration;
      SIGNER_EMAIL: string;
      FIXTURE_PERM: { ask: PermissionKey; read: PermissionKey };
    };
    ({ fixtureModule, SIGNER_EMAIL, FIXTURE_PERM } = loaded);
  });
  afterAll(() => rmSync(copyDir, { recursive: true, force: true }));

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

  /** The page's first button, in `s`: the fixture's own operation. */
  const ask = async (s: ScopeId) => (await stubOf(s)).invoke<{ agreementId: string; instanceId: string; requestId: string }>('signing/ask', {});
  /** The page's second button. */
  const read = async (s: ScopeId) =>
    (await stubOf(s)).invoke<{
      signatures: { requestId: string; instanceId: string; protocol: string; status: string; externalRef: string | null }[];
      deliveries: unknown[];
    }>('signing/read', {});

  /** The routed envelope of the event the engine emitted, as a CP-less host routes it: read off the outbox. */
  const requestedEvent = async (s: ScopeId, instanceId: string) => (await (await stubOf(s)).invoke<DomainEvent[]>('test/requested', { instanceId }))[0]!;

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
  const drain = async (s: ScopeId, pending: PlatformRequest[]) => {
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
      { [KIND]: connectorDispatchHandler({ host, connector: onDelivery(scrive()), ownConnector: onDelivery(scrive(), { own: true }) }) },
      { ownConnectionKind: (k) => k === KIND },
    );
    return pending.map((p) => settled.get(p.id));
  };

  const emailsAt = (mock: ScriveMock) => [...mock.documents.values()].flatMap((d) => d.parties.map((p) => p.email));

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'environment-signing-fixture-'));
    production = new ScriveMock();
    sandbox = new ScriveMock();
    calls = { production: 0, sandbox: 0 };
    actor = platformActorId.parse(ulid());
    principal = principalId.parse(ulid());
    host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('k', new Uint8Array(32).fill(5)), fetch: fetchFor() });
    host.registerModule(protocolModule);
    host.registerModule(fixtureModule);
    host.registerModule({
      manifest: moduleManifest.parse({
        id: '@test/requested', version: '1.0.0', kernelContract: '^0.0.1', permissions: [],
        events: { emits: [], consumes: [] }, migrations: { journalDir: './migrations', compatibleFrom: '1.0.0' }, attachmentTargets: [], entitlementKey: 'environment-signing',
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
    await host.admin.createTenant(actor, { id: t, slug: `acme-${t.slice(-6).toLowerCase()}`, name: 'Acme' });
    for (const key of ['protocol', 'environment-signing']) await host.admin.grantEntitlement(actor, t, key);
    await host.admin.registerVertical(actor, { slug: SLUG, name: 'Signing fixture', source: 'builtin' });
    // An install provisioned the way one is today, and a named environment over a pinned preview forked from
    // it, the way `preview create --tag sandbox --ttl none` and `environment add` make one.
    await host.provisionScope(actor, { tenantId: t, scopeId: install, jurisdiction: 'eu', vertical: SLUG });
    await host.provisionScope(actor, {
      tenantId: t, scopeId: env, jurisdiction: 'eu', vertical: SLUG, kind: 'preview', slug: previewScopeSlug(SLUG, ENV), forkedFrom: install, forkedAt: new Date().toISOString(),
    });
    await host.admin.defineRole(actor, t, { key: 'operator', permissions: [FIXTURE_PERM.ask, FIXTURE_PERM.read] as PermissionKey[], source: 'vertical' });
    for (const s of [install, env]) {
      await host.admin.activateScope(actor, t, s);
      await host.admin.assignRole(actor, { principalId: principal, roleKey: 'operator', node: { tenantId: t, scopeId: s } });
    }
    await host.admin.defineEnvironment(actor, { tenantId: t, vertical: SLUG, name: ENV });
    // The tenant's own account, connected through the relay the way a tenant connects it today.
    await relay(install, false);
  });

  afterEach(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("asks ONE signature through the environment's own account, reads it back signed from there, and never touches the tenant's", async () => {
    // Given connections of its own and holding an account of its own: the steps a person does before the page.
    await host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, 'own-connections');
    const own = (await relay(env, true)).connectionId as ConnectionId;

    // The page's Ask.
    const asked = await ask(env);
    expect(await drain(env, [intent(await requestedEvent(env, asked.instanceId))])).toEqual([expect.objectContaining({ status: 'done' })]);

    // ONE document, in the environment's account, for the fixture's invented signer; none in the tenant's.
    expect(sandbox.documents.size).toBe(1);
    expect(emailsAt(sandbox)).toEqual(expect.arrayContaining([SIGNER_EMAIL]));
    expect(production.documents.size).toBe(0);
    expect(calls.production).toBe(0);

    // The page's Read: still pending (the scope learns the provider's document only when it is read back).
    const [documentId] = [...sandbox.documents.keys()];
    expect((await read(env)).signatures).toEqual([expect.objectContaining({ requestId: asked.requestId, status: 'pending', protocol: 'pending_signature', externalRef: null })]);

    // The signer signs at the provider; the platform reads it back through the same account into the same scope.
    // The one signatory is the fixture's signer; the account itself is an author that signs nothing.
    const signer = sandbox.documents.get(documentId!)!.parties.findIndex((p) => p.isSignatory && p.email === SIGNER_EMAIL);
    expect(signer).toBeGreaterThanOrEqual(0);
    sandbox.sign(documentId!, signer, '2026-12-01T09:00:00.000Z');
    const reconciled = await reconcileOwnableOn(host, own, asked.instanceId, { fetch: fetchFor(), baseUrl: BASE, actor });
    expect(reconciled.recorded).toHaveLength(1);
    expect((await read(env)).signatures).toEqual([expect.objectContaining({ requestId: asked.requestId, status: 'signed', protocol: 'signed', externalRef: `scrive:document:${documentId}` })]);

    // The install beside it never saw any of it, and the tenant's account was never asked.
    expect((await read(install)).signatures).toEqual([]);
    expect(calls.production).toBe(0);
    expect(production.documents.size).toBe(0);
  });

  it("waits for an account of its own rather than falling back to the tenant's", async () => {
    await host.admin.setEnvironmentEffects(actor, { tenantId: t, vertical: SLUG, name: ENV }, 'own-connections');
    const asked = await ask(env);
    expect(await drain(env, [intent(await requestedEvent(env, asked.instanceId))])).toEqual([
      expect.objectContaining({ status: 'pending', lastError: expect.stringContaining("owns no live 'scrive' connection") }),
    ]);
    expect(calls.production).toBe(0);
    expect(production.documents.size).toBe(0);
    expect(sandbox.documents.size).toBe(0);
  });

  it('keeps its page, module and template to the one signer the test asserts', () => {
    // A drift check: the fixture's source is what the page presses, and it names the invented signer once.
    expect(SIGNER_EMAIL).toBe('signer@example.invalid');
    expect(readFileSync(join(fixtureDir, 'public/index.html'), 'utf8')).toContain(SIGNER_EMAIL);
    // The app cannot tell an install from an environment (the platform gives it no such fact), and an install
    // sends through the tenant's account: both places a person reads say never to press Ask there, and that the
    // workspace holds no Scrive connection of its own.
    for (const file of ['public/index.html', 'README.md']) {
      const text = readFileSync(join(fixtureDir, file), 'utf8').replace(/&#39;/g, "'");
      expect(text, file).toContain("Never press Ask at the install's address: it would use the tenant's account.");
      expect(text, file).toContain('the TEST workspace holds NO Scrive connection of its own');
    }
  });
});
