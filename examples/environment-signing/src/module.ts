/**
 * The fixture's one module. Every module rule holds: `ctx.sql` only, the permission check first, the
 * clock is `ctx.now()`, inputs parsed by the host against `spec/model.ts`, and each mutation emits.
 *
 * `signing/ask` composes the protocol engine BY CALL, in its own transaction: it makes an agreement,
 * defines the engine's one document template the first time, instantiates and binds it, and asks for ONE
 * signature (`requestSignatures`, method `scrive`). The engine seals the signer's address to the scope's
 * connection key and emits `protocol.signatures-requested`; the platform's drain turns that into a
 * `connector:scrive` intent and runs the Scrive connector's own dispatch through the account this scope
 * owns. The engine's own operations are registered (by `provision.ts`) but never called here.
 */
import { isPlatformRequest, listsDeclaredBy, manifestEntities, manifestOperations, moduleManifest, permissionKey } from '@substrat-run/contracts';
import { assertAllowed, operationsFor, ulid, type ModuleRegistration, type OperationContext, type SqlMigration } from '@substrat-run/kernel';
import { bindDocument, getProtocol, instantiateProtocol, listProtocolsForEntity, listTemplates, defineTemplate, requestSignatures } from '@substrat-run/engine-protocol';
import { fixtureEntities, fixtureOperations } from '../spec/model.js';

export const FIXTURE_PERM = {
  ask: permissionKey.parse('signing:ask'),
  read: permissionKey.parse('signing:read'),
};

/** The one template this fixture asks signatures on, and the invented address the invitation goes to. */
export const TEMPLATE_KEY = 'fixture-agreement';
export const SIGNER_LABEL = 'Fixture signer';
export const SIGNER_EMAIL = 'signer@example.invalid';

/** Append-only and ordered: once a version has shipped, add a new one, never edit it. */
const migrations: SqlMigration[] = [
  {
    version: '0001-init',
    sql: `CREATE TABLE fixture_agreements (
      id         TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    );`,
  },
];

const manifest = moduleManifest.parse({
  id: '@fixture/environment-signing',
  version: '0.0.1',
  kernelContract: '^0.0.1',
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  ...manifestOperations(fixtureOperations, {
    permissions: {
      'signing:ask': 'Ask for one signature on a new agreement',
      'signing:read': 'Read what became of the signature requests',
    },
  }),
  ...manifestEntities(fixtureEntities, {}),
  lists: listsDeclaredBy(fixtureOperations, fixtureEntities),
  // The engine's protocols hang off the agreement, so the permission walk and the parent link have an edge.
  entityRelations: [{ entityType: 'protocol', parentType: 'agreement' }],
  // The SKU flag that gates loading (D-20): a tenant without this entitlement loads none of these operations.
  entitlementKey: 'environment-signing',
});

/** The hash the agreement is bound by: the attestation sheet's identity, over the agreement's id. */
async function hashOf(agreementId: string): Promise<string> {
  const bytes = new TextEncoder().encode(`environment-signing fixture agreement ${agreementId}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const bound = operationsFor(fixtureOperations)({
  'signing/ask': async (ctx: OperationContext) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.ask));
    const agreementId = `agr-${ulid()}`;
    ctx.sql.exec('INSERT INTO fixture_agreements (id, created_at) VALUES (?, ?)', [agreementId, ctx.now()]);
    if (!listTemplates(ctx, { limit: 50 }).entries.some((t) => t.key === TEMPLATE_KEY)) {
      defineTemplate(ctx, {
        key: TEMPLATE_KEY,
        title: 'Fixture agreement',
        content: { kind: 'document', documentType: 'fixture-agreement', hashRecipe: 'sha256 over the agreement id' },
      });
    }
    const instance = instantiateProtocol(ctx, { templateKey: TEMPLATE_KEY, entity: { entityType: 'agreement', entityId: agreementId } });
    bindDocument(ctx, {
      instanceId: instance.id,
      contentRef: { entityType: 'agreement', entityId: agreementId },
      contentHash: await hashOf(agreementId),
    });
    // ONE party, an invented address: the engine seals it to this scope's own connection key.
    const result = await requestSignatures(ctx, {
      instanceId: instance.id,
      method: 'scrive',
      // The signer is the person who pressed Ask (an external one would need a personal-number ref to be
      // attributed when the provider reports the signature back); only the address is invented.
      parties: [{ label: SIGNER_LABEL, kind: 'principal', ref: ctx.principal, signatureKind: 'primary', contact: { email: SIGNER_EMAIL } }],
    });
    return { agreementId, instanceId: instance.id, requestId: result.requests[0]!.id };
  },

  'signing/read': async (ctx: OperationContext) => {
    assertAllowed(await ctx.check(FIXTURE_PERM.read));
    const agreements = ctx.sql.query('SELECT id FROM fixture_agreements ORDER BY id DESC LIMIT 20') as unknown as { id: string }[];
    const signatures = agreements.flatMap((a) =>
      listProtocolsForEntity(ctx, { entityType: 'agreement', entityId: a.id }, { limit: 20 }).entries.flatMap((p) => {
        const detail = getProtocol(ctx, p.instance.id);
        return detail.requests.map((r) => ({
          agreementId: a.id,
          instanceId: p.instance.id,
          requestId: r.id,
          protocol: detail.instance.status,
          status: r.status,
          externalRef: r.external_ref,
        }));
      }),
    );
    const deliveries = ctx
      .platformRequests({ kind: 'connector:scrive', limit: 50 })
      .filter(isPlatformRequest)
      .map((r) => ({ id: r.id, status: r.status, attempts: r.attempts, lastError: r.lastError, requestedAt: r.requestedAt, settledAt: r.settledAt }));
    return { signatures, deliveries };
  },
});

export const fixtureModule: ModuleRegistration = { manifest, migrations, ...bound };
