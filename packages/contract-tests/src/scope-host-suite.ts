import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { connectorCalls, connectorTestFetch, resetConnectorCalls } from './connector-fixture.js';
import {
  DUMP_OBJECT_KINDS,
  MARKUP_SEED,
  markupPercentFor,
  connectionId,
  dataSubjectId,
  domainEvent,
  errorCodeOf,
  moduleId,
  SCOPE_GATE_REASONS,
  type SubstratError,
  type WireAuthRecord,
  eventId,
  instant,
  moduleManifest,
  orgId,
  AUTO_ADMISSION_NOTE,
  PLATFORM_BUILD_ADMISSION_NOTE,
  permissionKey,
  platformActorId,
  platformRequestId,
  principalId,
  scopeId,
  scopePlugin,
  tenantId,
  SCOPE_QUERY_ROW_MAX,
  LIST_PAGE_MAX,
  type EntityRef,
  type ErrorCode,
  type LifecycleFlowResult,
  type OperationSeriesResult,
  KERNEL_AUTHORED_EVENT_TYPES,
  EMAIL_SENT,
  MAIL_IN_ADDRESS_APPLIED,
  MAIL_IN_ADDRESS_KIND,
  PLATFORM_REQUEST_ENTITY_TYPE,
  CONNECT_LINK_SEND_KIND,
  SEND_EMAIL_KIND,
  type OrgId,
  isUndecodablePlatformRequest,
  platformRequestEntry,
  type PlatformRequest,
  type PlatformRequestEntry,
  type PlatformOutcomeEvent,
  type PlatformRequestId,
  type PrincipalId,
  type ScopeDump,
  SWEEP_RUNS_KIND,
  PROVISION_RECONCILE_KIND,
  MAX_PLATFORM_REQUEST_KIND_BYTES,
  SCOPE_TABLE_PAGE_MAX,
  type ScopeId,
  type ConnectionId,
  type TenantId,
  type ModelUsageLine,
  unheldMigrationDigest,
  withUpstreamReference,
  type Page,
  type ScopeTimelineEntry,
  lakeSealedPayload,
  type DrainedEvent,
  type OutsideConnectorManifest,
  type OutsideConnectorReleaseAudit,
  MAIL_IN_PROVIDER,
  MASKED_DUMP_MARKER,
} from '@substrat-run/contracts';
import {
  INERT_SCOPE_REASON,
  BACKFILL_MOVE_ID,
  SCOPE_COPY_LEASE_MS,
  isSearchIndexTable,
  isWireNonceTable,
  platformIntentFailureMessage,
  withheldOpsFailure,
  withheldStaffFailure,
  REDACTED_DELIVERY_NOTE,
  REDACTED_FAILURE_NOTE,
  REDACTED_INTENT_MARKER,
  runPlatformSweep,
  runConnectorSweep,
  drainScopeEvents,
  startPlatformSweeper,
  promoteReviewDigest,
  recordedStoreClasses,
  promoteReviewRefusalOf,
  rebindReviewRefusalOf,
  createUlid,
  ulid,
  CONNECTOR_SWEEP_STREAK_MAX,
  STRANDED_MOVE_ID,
  SIGN_IN_RECORDS_MOVE_ID,
  PRE_PROMOTE_SNAPSHOT_TTL_MS,
  WIRE_AUTH_FILTER_TEXT_MAX,
  type AuditLogFilter,
  type OperationHandler,
  type ScopeHost,
  type ScopeWalkPage,
  STORE_LOCAL_META_KEYS,
} from '@substrat-run/kernel';
import {
  CONNECTOR_DELIVERY_REDACTED_NOTE,
  CONNECTOR_DELIVERY_SETTLED_NOTE,
  CONNECTOR_DELIVERY_SETTLED_REDACTED_NOTE,
} from '@substrat-run/kernel/testing';
import {
  billedMod,
  contractTestBareOps,
  contractTestInitialModules,
  gateModManifest,
  lateMod,
  TEST_LIFECYCLE,
  testModManifest,
  victimModManifest,
} from './modules.js';
import { testOperations } from './test-operations.js';
import { derivedDigestOf, heldMigrations } from './held-migrations.js';
import { fixtureVersion } from './fixture-version.js';

export interface ScopeHostFixture {
  host: ScopeHost;
  /**
   * The version identity the fixture configured (#1242) — the sqlite `versionId`
   * option / the CF harness's SUBSTRAT_VERSION_ID var. Declare it and the shared
   * suites assert stamped reads carry exactly it; leave it unset and they assert
   * the honest NULL.
   */
  versionId?: string;
  cleanup(): Promise<void>;
}

/** The adapter fixture installs a directory trigger, so failures exercise the real audit insert. */
export function scopeAdminAuditTransactionSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture & {
    refuseAdminAction(scope: string, action: string): Promise<() => Promise<void>>;
  }>,
): void {
  describe(`HostAdmin directory audit transaction: ${adapterName}`, () => {
    it.each(['setScopeExpiresAt', 'bindScopeVersion', 'markScopeProvisioned', 'keepAlivePendingScopeCopy',
      'setScopeServingRef'] as const)(
      '%s rolls back on audit failure and writes one row on retry', async (operation) => {
        const fixture = await makeFixture();
        const { host } = fixture;
        const staff = platformActorId.parse(ulid());
        const tenant = tenantId.parse(ulid());
        const scope = scopeId.parse(ulid());
        const slug = `audit-${ulid().toLowerCase()}`;
        const version = ulid();
        let lift: (() => Promise<void>) | undefined;
        try {
          await host.admin.createTenant(staff, { id: tenant, slug, name: 'Audit transaction test' });
          await host.admin.registerVertical(staff, { slug, name: 'Audit test', source: 'builtin' });
          await host.admin.publishVersion(staff, { id: version, verticalSlug: slug,
            version: `1.0.${version.toLowerCase()}`, manifestDigest: 'm', permissionDigest: 'p',
            migrationDigest: 'g', deploymentRef: null });
          await host.admin.admitVersion(staff, version);
          const oldExpiry = new Date(Date.now() + 60_000).toISOString();
          await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: slug,
            ...(operation === 'keepAlivePendingScopeCopy' ? { kind: 'preview' as const, expiresAt: oldExpiry } : {}) });
          if (operation !== 'keepAlivePendingScopeCopy') await host.admin.activateScope(staff, tenant, scope);
          const nextExpiry = new Date(Date.now() + 3_600_000).toISOString();
          const servingRef = `version-${ulid().toLowerCase()}`;
          const move = ulid();
          if (operation === 'keepAlivePendingScopeCopy') {
            await host.admin.recordScopeScriptCopy(staff, tenant, scope, `version-${ulid().toLowerCase()}`, move,
              { role: 'destination', leaseMs: 60_000 });
          }
          const action = operation === 'keepAlivePendingScopeCopy' ? 'setScopeExpiresAt' : operation;
          const call = () => {
            switch (operation) {
              case 'setScopeExpiresAt': return host.admin.setScopeExpiresAt(staff, tenant, scope, nextExpiry);
              case 'bindScopeVersion': return host.admin.bindScopeVersion(staff, tenant, scope, version);
              case 'markScopeProvisioned': return host.admin.markScopeProvisioned(staff, tenant, scope, version);
              case 'keepAlivePendingScopeCopy':
                return host.admin.keepAlivePendingScopeCopy(staff, tenant, scope, move, 'provisioning', oldExpiry, nextExpiry);
              case 'setScopeServingRef': return host.admin.setScopeServingRef(staff, tenant, scope, servingRef);
            }
          };
          const state = async () => {
            const row = (await host.admin.getScopeRecord(staff, tenant, scope))!;
            return [row.expiresAt, row.verticalVersionId, row.provisionedVersionId, row.servingRef];
          };
          const before = await state();
          const rows = () => host.admin.auditLog(staff, { scopeId: scope, action });
          expect(await rows()).toEqual([]);
          lift = await fixture.refuseAdminAction(scope, action);
          await expect(call()).rejects.toThrow();
          expect(await state()).toEqual(before);
          expect(await rows()).toEqual([]);
          await lift();
          lift = undefined;
          expect(await call()).not.toBe(false);
          const after = await state();
          const column = operation === 'bindScopeVersion' ? 1 : operation === 'markScopeProvisioned' ? 2
            : operation === 'setScopeServingRef' ? 3 : 0;
          expect(after[column]).toBe(operation === 'bindScopeVersion' || operation === 'markScopeProvisioned'
            ? version : operation === 'setScopeServingRef' ? servingRef : nextExpiry);
          expect(await rows()).toHaveLength(1);
        } finally {
          if (lift) await lift();
          await fixture.cleanup();
        }
      },
    );

    it('private promotion rolls back its scope bind when the audit insert fails', async () => {
      const fixture = await makeFixture();
      const { host } = fixture;
      const staff = platformActorId.parse(ulid());
      const tenant = tenantId.parse(ulid());
      const scope = scopeId.parse(ulid());
      const slug = `tenant-a/audit-${ulid().toLowerCase()}`;
      let lift: (() => Promise<void>) | undefined;
      try {
        await host.admin.createTenant(staff, { id: tenant, slug: `audit-${ulid().toLowerCase()}`, name: 'Audit promotion test' });
        await host.admin.registerVertical(staff, { slug, name: 'Audit promotion test', source: 'cli', ownerTenant: tenant });
        const publish = async () => {
          const id = ulid();
          await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`,
            manifestDigest: 'm', permissionDigest: 'p', ...(await heldMigrations('g')), deploymentRef: null });
          return id;
        };
        const first = await publish();
        const second = await publish();
        const third = await publish();
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: slug });
        await host.admin.activateScope(staff, tenant, scope);
        await host.admin.bindScopeVersion(staff, tenant, scope, first);
        await host.admin.promoteVersion(staff, slug, 'prod', first);
        const rows = () => host.admin.auditLog(staff, { scopeId: scope, action: 'bindScopeVersion' });
        expect(await rows()).toHaveLength(1);
        lift = await fixture.refuseAdminAction(scope, 'bindScopeVersion');
        await expect(host.admin.promoteVersion(staff, slug, 'prod', second)).rejects.toThrow();
        expect((await host.admin.getScopeRecord(staff, tenant, scope))?.verticalVersionId).toBe(first);
        expect(await rows()).toHaveLength(1);
        await lift();
        lift = undefined;
        await host.admin.promoteVersion(staff, slug, 'prod', third);
        expect((await host.admin.getScopeRecord(staff, tenant, scope))?.verticalVersionId).toBe(third);
        expect(await rows()).toHaveLength(2);
        expect((await rows()).some((row) => (row.after as { via?: string }).via === 'promoteVersion')).toBe(true);
      } finally {
        if (lift) await lift();
        await fixture.cleanup();
      }
    });
  });
}

interface OutboxRow {
  id: string;
  type: string;
  actor: unknown;
  occurred_at: string;
  tenant_id: string;
  scope_id: string;
  pii_class: string;
  subject_id: string | null;
  operation?: string | null;
}

/**
 * A journal read whose every row is whole. A test that planted nothing has no business meeting
 * an `UndecodablePlatformRequest` (#1637), so one fails here, naming why, rather than being
 * narrowed away — the read a vertical makes is held to the same union, and must narrow too.
 */
function whole(entries: PlatformRequestEntry[]): PlatformRequest[] {
  return entries.map((e) => {
    if (isUndecodablePlatformRequest(e)) throw new Error(`unexpected undecodable intent row: ${e.decodeError}`);
    return e;
  });
}

interface PlatformRequestRow {
  id: string;
  kind: string;
  payload: string;
  requested_by: string;
  status: string;
  attempts: number;
  last_error: string | null;
  result: string | null;
  requested_at: string;
  settled_at: string | null;
}

/**
 * Assert a refusal by the CODE it declared, not by the sentence it happens to carry
 * (#113 phase 5).
 *
 * `errorCodeOf` is the same reading the control plane's `mapError` does, so what this
 * pins and the problem document a transport renders agree by construction. A `/message/`
 * match agreed with it only by coincidence — and that coincidence was load-bearing:
 * `CODE_PATTERNS` in `packages/control-plane-api/src/errors.ts` guessed the code by
 * regex, so rewording a throw silently changed a 404 into a 500, and the suite's own
 * message assertion was the only thing standing in the way. Moving the assertion here
 * makes the message free to change and the TYPE the thing that cannot.
 *
 * A promise that RESOLVES fails this too: `errorCodeOf(undefined)` is `undefined`, which
 * is never a code — so it cannot pass by not throwing at all.
 *
 * `message` is for the minority of refusals where the sentence carries something the code
 * cannot: WHICH branch fired, when two branches share one code. `deleteVertical` refuses a
 * live scope with "delete or rebind" and an archived one with "reap or restore" — both
 * `conflict`, and an adapter that answered the wrong one would send an operator to a button
 * that is not there. Pass it only for that; a code is the contract everywhere else.
 */
export const expectRefusal = async (
  p: Promise<unknown>,
  code: ErrorCode,
  message?: RegExp,
): Promise<void> => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(errorCodeOf(err)).toBe(code);
  if (message !== undefined) expect((err as Error | undefined)?.message).toMatch(message);
};

/** Adapter capability flags — everything an adapter cannot honor identically. */
export interface ScopeHostSuiteOptions {
  /**
   * Whether the adapter supports registering a module AFTER a scope was first
   * accessed (runtime registration). The pure adapter does; the Cloudflare
   * adapter closes its ScopeDO over a code-time module set, so it does not. When
   * `false`, the single late-registration test is skipped — every other test is
   * shared unchanged (D-14).
   */
  supportsRuntimeRegistration?: boolean;
}

/**
 * The scope-host contract suite (design doc §11). Every adapter — pure SQLite,
 * Cloudflare, and any future one — must pass this unchanged (D-14). If an
 * adapter needs the suite modified, the contract changed and that is a
 * decision, not a patch.
 */
export function scopeHostContractSuite(
  adapterName: string,
  makeFixture: () => Promise<ScopeHostFixture>,
  opts: ScopeHostSuiteOptions = {},
): void {
  const supportsRuntimeRegistration = opts.supportsRuntimeRegistration !== false;

  describe(`scope-host contract: ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    /** Tags the flaky executor successfully effected — the delivery evidence. */
    const effected: string[] = [];
    const t1 = tenantId.parse(ulid());
    const t2 = tenantId.parse(ulid());
    const t3 = tenantId.parse(ulid()); // control-plane §4.1 tenant-lifecycle fixture
    const t4 = tenantId.parse(ulid()); // §4.3 entitlement-gate fixture
    const t5 = tenantId.parse(ulid()); // §3.2/§4.5 directory-read fixture
    const s1 = scopeId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    const s3 = scopeId.parse(ulid()); // scope under t3
    const s4 = scopeId.parse(ulid()); // scope under t4
    const alice: PrincipalId = principalId.parse(ulid());
    const staff = platformActorId.parse(ulid());

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;

      // Bare operations (no manifest) and the initial module set, registered in
      // the order the contract fixes (see contractTestInitialModules).
      for (const [name, handler] of Object.entries(contractTestBareOps)) {
        host.defineOperation(name, handler);
      }
      for (const reg of contractTestInitialModules) {
        host.registerModule(reg);
      }

      // The connector seam's out-of-band half (K-22 §4.2). Host code, not module
      // code: it holds platform authority, which is exactly what a module must
      // never have. Idempotent because delivery is at-least-once.
      host.registerExecutor('member-adder', 'member.add-requested', async (admin, event) => {
        const p = event.payload as { principal: string; orgId: string; tenantId: string };
        await admin.addMember(
          staff,
          p.tenantId as TenantId,
          p.principal as PrincipalId,
          p.orgId as OrgId,
        );
      });

      // #100 fixtures. `flaky` fails only for `poison*` tags and backs off far
      // enough that a retry cannot happen inside a test; `doomed` exhausts almost
      // immediately so the dead-letter path is reachable without waiting.
      host.registerExecutor(
        'flaky-effector',
        'effect.requested',
        async (_admin, event) => {
          const p = event.payload as { tag: string };
          if (p.tag.startsWith('poison')) throw new Error(`boom:${p.tag}`);
          effected.push(p.tag);
        },
        { maxAttempts: 5, baseDelayMs: 60_000 },
      );
      // The connector under test. maxAttempts 1 so a failure is terminal at once
      // and the dead-letter is observable without waiting.
      host.registerConnector(
        'outbound-caller',
        'outbound.requested',
        async (ctx, event) => {
          const p = event.payload as { tag: string };
          const conn = await ctx.connection('provider');
          const res = await conn.fetch('https://provider.test/v1/things', {
            method: 'POST',
            headers: { Authorization: `Bearer ${conn.secret.accessToken}` },
            body: JSON.stringify({ tag: p.tag }),
          });
          if (!res.ok) throw new Error(`provider said ${res.status}`);
        },
        { maxAttempts: 1 },
      );
      host.registerExecutor(
        'doomed-effector',
        'effect.doomed',
        async () => {
          throw new Error('always fails');
        },
        { maxAttempts: 2, baseDelayMs: 0 },
      );

      // A scope requires an existing active tenant (§4.1) — create then provision.
      await host.admin.createTenant(staff, { id: t1, slug: 'tenant-one', name: 'Tenant One' });
      await host.admin.createTenant(staff, { id: t2, slug: 'tenant-two', name: 'Tenant Two' });
      // Entitlements are default-deny (§4.3): t1 invokes these modules' operations,
      // so it must hold their SKU flags. (t2 only exercises bare, ungated ops.)
      for (const key of ['testmod', 'flow', 'guarded', 'victim', 'late', 'connector']) {
        await host.admin.grantEntitlement(staff, t1, key);
      }
      // t2 holds the connector SKU but connects nothing — "entitled but not
      // configured" is the state the no-connection test needs, and it is the
      // state every tenant is in the moment before an admin connects a provider.
      await host.admin.grantEntitlement(staff, t2, 'connector');
      // Bound to a vertical: a connection is keyed on (tenant, VERTICAL, provider),
      // so a scope with no vertical has no connection namespace at all.
      await host.provisionScope(staff, {
        tenantId: t1,
        scopeId: s1,
        jurisdiction: 'eu',
        vertical: 'connector-vertical',
      });
      await host.admin.activateScope(staff, t1, s1);
      await host.provisionScope(staff, {
        tenantId: t2,
        scopeId: s2,
        jurisdiction: 'eu',
        vertical: 'connector-vertical',
      });
      await host.admin.activateScope(staff, t2, s2);
    });

    afterAll(async () => {
      await fixture.cleanup();
    });

    it('provisioning is idempotent', async () => {
      await expect(
        host.provisionScope(staff, { tenantId: t1, scopeId: s1, jurisdiction: 'eu' }),
      ).resolves.toBeUndefined();
    });

    it('refuses to provision a scope under a tenant with no record (§4.1)', async () => {
      // `conflict`, not `not_found`: POST /scopes exists, and what is missing is its precondition.
      await expectRefusal(
        host.provisionScope(staff, {
          tenantId: tenantId.parse(ulid()),
          scopeId: scopeId.parse(ulid()),
        }),
        'conflict',
      );
    });

    describe('provisioning takes a vertical slug and a non-empty kind and name', () => {
      const tenant = tenantId.parse(ulid());
      beforeAll(async () => {
        await host.admin.createTenant(staff, { id: tenant, slug: 'vertical-grammar', name: 'Vertical grammar' });
      });

      it.each(['', '   ', '\t', 'Todo', 'my_vertical', 'a/b/c', '/todo', 'todo/', '-todo', 'todo-', 'to do'])(
        'refuses %j as validation_failed and stores nothing',
        async (vertical) => {
          const scope = scopeId.parse(ulid());
          await expectRefusal(host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical }), 'validation_failed', /vertical/);
          expect(await host.admin.getScopeRecord(staff, tenant, scope)).toBeUndefined();
          // The directory still reads whole: nothing unparsable was written.
          await expect(host.admin.listScopes(staff, { tenantId: tenant })).resolves.toBeInstanceOf(Array);
        },
      );

      it.each([
        ['a bare slug', 'todo', 'todo'],
        ['digits', 'ticket0', 'ticket0'],
        ['a leading digit', '2do', '2do'],
        ['an owner prefix', 'acme/todo', 'acme/todo'],
        ['null', null, null],
        ['no vertical at all', undefined, null],
      ] as const)('provisions with %s and stores it as given', async (_name, vertical, stored) => {
        const scope = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, ...(vertical === undefined ? {} : { vertical }) });
        expect((await host.admin.getScopeRecord(staff, tenant, scope))?.vertical).toBe(stored);
      });

      it.each([
        ['kind', ''],
        ['kind', '   '],
        ['kind', '\t'],
        ['name', ''],
        ['name', '   '],
        ['name', '\n'],
      ] as const)('refuses %s %j as validation_failed naming the field, and stores nothing', async (field, value) => {
        const scope = scopeId.parse(ulid());
        await expectRefusal(
          host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'todo', [field]: value }),
          'validation_failed',
          new RegExp(`^provisionScope: ${field} `),
        );
        expect(await host.admin.getScopeRecord(staff, tenant, scope)).toBeUndefined();
      });

      it.each([
        ['given', { kind: 'brf', name: 'Brf Vasastan' }, { kind: 'brf', name: 'Brf Vasastan' }],
        ['given with spaces around them, as sent', { kind: ' brf ', name: ' Brf ' }, { kind: ' brf ', name: ' Brf ' }],
        ['absent, as the defaults', {}, { kind: 'scope' }],
      ] as const)('provisions with kind and name %s', async (_case, given, stored) => {
        const scope = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'todo', ...given });
        const row = await host.admin.getScopeRecord(staff, tenant, scope);
        expect(row).toMatchObject(stored);
        // An absent name defaults to the slug, which defaults to the lowercased id.
        if (!('name' in given)) expect(row?.name).toBe(scope.toLowerCase());
      });

      it('refuses an invalid vertical on a re-provision of an existing scope too', async () => {
        const scope = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: 'todo' });
        await expectRefusal(host.provisionScope(staff, { tenantId: tenant, scopeId: scope, vertical: '' }), 'validation_failed');
        expect((await host.admin.getScopeRecord(staff, tenant, scope))?.vertical).toBe('todo');
      });
    });

    it('fails closed on a mismatched (tenantId, scopeId) pair (K-3)', async () => {
      await expect(host.getScope(alice, t2, s1)).rejects.toThrow();
      await expect(host.getScope(alice, t1, scopeId.parse(ulid()))).rejects.toThrow();
    });

    it('serializes operations strictly per scope (K-6)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('test/init-counter');
      await Promise.all(Array.from({ length: 10 }, () => stub.invoke('test/slow-increment')));
      await expect(stub.invoke('test/read-counter')).resolves.toBe(10);
    });

    it('clones inputs and results across the stub boundary (K-6)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const input = { items: ['a'] };
      await stub.invoke('test/stash', input);
      input.items.push('MUTATED-AFTER-CALL');
      const first = await stub.invoke<{ items: string[] }>('test/read-stash');
      expect(first.items).toEqual(['a']);
      first.items.push('MUTATED-RESULT');
      const second = await stub.invoke<{ items: string[] }>('test/read-stash');
      expect(second.items).toEqual(['a']);
    });

    it('stamps the event envelope kernel-side (§6.1)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('test/emit-event');
      const rows = await stub.invoke<OutboxRow[]>('test/read-outbox');
      expect(rows.length).toBeGreaterThan(0);
      const row = rows[rows.length - 1]!;
      expect(row.tenant_id).toBe(t1);
      expect(row.scope_id).toBe(s1);
      expect(row.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(new Date(row.occurred_at).getTime()).not.toBeNaN();
      expect(row.pii_class).toBe('none');
      // #1231: the signals `operation` dimension — the exact invoke() string,
      // stamped kernel-side so module code can neither forge nor suppress it.
      expect(row.operation).toBe('test/emit-event');
    });

    it('ctx.now() is one instant for the whole operation, and the envelope agrees (#812)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const { first, second } = await stub.invoke<{ first: string; second: string }>('test/now');

      // A valid instant, and the SAME one on both reads. Two rows written in one
      // transaction cannot disagree about when they were written — that is the
      // promise a frozen clock rests on, not an implementation detail.
      expect(instant.safeParse(first).success).toBe(true);
      expect(second).toBe(first);

      // And the event announcing the work carries the same instant as the work.
      const rows = await stub.invoke<OutboxRow[]>('test/read-outbox');
      const row = rows[rows.length - 1]!;
      expect(row.occurred_at).toBe(first);
    });

    it('ctx.now() advances between operations — stable is not frozen (#812)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const a = await stub.invoke<{ first: string }>('test/now');
      await new Promise((r) => setTimeout(r, 5));
      const b = await stub.invoke<{ first: string }>('test/now');
      // Held within an operation, re-read for the next one. A host that stamped
      // once per process would pass every assertion above and be useless.
      expect(Date.parse(b.first)).toBeGreaterThanOrEqual(Date.parse(a.first));
      expect(b.first).not.toBe(a.first);
    });

    it('rejects PII-classed events without a subjectId (§6.1)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke('test/emit-unclassified-pii')).rejects.toThrow(/subjectId/);
    });

    it('accepts PII-classed events with a subjectId', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke('test/emit-event', { subject: ulid() })).resolves.toBeUndefined();
    });

    it('requestPlatform enqueues a durable, kernel-stamped platform intent (platform-intents.md)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'cafe' } });
      expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/); // returns the new request id

      const rows = await stub.invoke<PlatformRequestRow[]>('platform/read-requests');
      const row = rows.find((r) => r.id === id)!;
      expect(row).toBeDefined();
      expect(row.kind).toBe('provision-sibling');
      expect(JSON.parse(row.payload)).toEqual({ slug: 'cafe' });
      expect(row.status).toBe('pending'); // awaits the platform drain
      expect(row.attempts).toBe(0);
      expect(JSON.parse(row.requested_by)).toBe(alice); // stamped from the operation's actor
      expect(new Date(row.requested_at).getTime()).not.toBeNaN();
    });

    it('refuses a platform-authored intent kind from module code — sweep-runs is the sweeper’s alone (#1474), provision-reconcile the scope host’s (K-69)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const before = (await stub.invoke<PlatformRequestRow[]>('platform/read-requests')).length;
      await expect(
        stub.invoke('platform/request', {
          kind: 'sweep-runs',
          payload: { entries: [{ kind: 'schedule', operation: 'x/y', outcome: 'ok' }] },
        }),
      ).rejects.toThrow(/platform authors that intent kind/);
      await expect(stub.invoke('platform/request', { kind: PROVISION_RECONCILE_KIND, payload: { wokeOn: 'v9' } })).rejects.toThrow(
        /platform authors that intent kind/,
      );
      // Refused before the insert: nothing reached the journal the drain reads.
      const after = await stub.invoke<PlatformRequestRow[]>('platform/read-requests');
      expect(after.length).toBe(before);
      expect(after.some((r) => r.kind === 'sweep-runs' || r.kind === PROVISION_RECONCILE_KIND)).toBe(false);
      // A vertical-raised kind still goes through.
      await expect(stub.invoke<string>('platform/request', { kind: 'provision-sibling', payload: {} })).resolves.toMatch(
        /^[0-9A-HJKMNP-TV-Z]{26}$/,
      );
    });

    it('refuses a kind longer than MAX_PLATFORM_REQUEST_KIND_BYTES UTF-8 bytes before the insert (B18)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const before = (await stub.invoke<PlatformRequestRow[]>('platform/read-requests')).length;
      // Bytes, not characters: 'é' is two, so 128 of them fill the bound and 129 pass it.
      const atBound = 'é'.repeat(MAX_PLATFORM_REQUEST_KIND_BYTES / 2);
      await expect(stub.invoke<string>('platform/request', { kind: atBound, payload: {} })).resolves.toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      await expect(stub.invoke('platform/request', { kind: `${atBound}é`, payload: {} })).rejects.toThrow(
        new RegExp(`kind is at most ${MAX_PLATFORM_REQUEST_KIND_BYTES} UTF-8 bytes`),
      );
      const after = await stub.invoke<PlatformRequestRow[]>('platform/read-requests');
      expect(after.length).toBe(before + 1);
    });

    it('rolls back a platform intent with its operation when the handler throws (K-4)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const before = (await stub.invoke<PlatformRequestRow[]>('platform/read-requests')).length;
      await expect(stub.invoke('platform/request-then-throw', { kind: 'provision-sibling' })).rejects.toThrow('boom');
      // The intent write is atomic with the operation — nothing survives the rollback.
      const after = await stub.invoke<PlatformRequestRow[]>('platform/read-requests');
      expect(after.length).toBe(before);
      expect(after.every((r) => r.kind !== 'provision-sibling' || r.payload !== JSON.stringify({ rolled: 'back' }))).toBe(true);
    });

    it('reports committed platform intents to the stub minter — the drain-hint feed (#458)', async () => {
      const counts: number[] = [];
      const scopes: string[] = [];
      const stub = await host.getScope(alice, t1, s1, {
        onPlatformRequests: (n, scope) => {
          counts.push(n);
          scopes.push(scope);
        },
      });
      await stub.invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'gym' } });
      expect(counts).toEqual([1]); // fired once, with how many intents that invoke enqueued
      expect(scopes).toEqual([s1]); // and the scope they went into: the router kick drains it

      // An operation that enqueues nothing stays silent…
      await stub.invoke('test/emit-event');
      expect(counts).toEqual([1]);

      // …and a rolled-back intent is no signal: it did not survive its transaction (K-4).
      await expect(stub.invoke('platform/request-then-throw', { kind: 'provision-sibling' })).rejects.toThrow('boom');
      expect(counts).toEqual([1]);
    });

    it('the platform lists pending intents and settles them done (drain surface, Phase B)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'provision-sibling', payload: { slug: 'padel' } });

      const pending = whole(await host.listPlatformRequests(t1, s1));
      const mine = pending.find((r) => r.id === id)!;
      expect(mine).toBeDefined();
      expect(mine.kind).toBe('provision-sibling');
      expect(mine.status).toBe('pending');
      expect(mine.payload).toEqual({ slug: 'padel' }); // JSON parsed back to the contract shape
      // #4183: the drain's paged read answers the same rows (in insertion order, which two ids minted
      // in one millisecond need not share), with the scope's count.
      const page = await host.listPlatformRequestPage(t1, s1, null);
      expect(page).toEqual({ requests: expect.arrayContaining(pending), next: null, pending: pending.length });
      expect(page.requests).toHaveLength(pending.length);
      // One request by id, as a connect door reads it; an id nothing is pending under is null.
      expect(await host.getPendingPlatformRequest(t1, s1, id)).toEqual(mine);
      expect(await host.getPendingPlatformRequest(t1, s1, ulid())).toBeNull();

      await host.settlePlatformRequest(t1, s1, mine.id, { status: 'done', result: { scopeId: 'NEWSITE' } });

      // A settled intent drops out of the pending list, on every read…
      expect((whole(await host.listPlatformRequests(t1, s1))).some((r) => r.id === id)).toBe(false);
      expect((await host.listPlatformRequestPage(t1, s1, null)).requests.some((r) => r.id === id)).toBe(false);
      expect(await host.getPendingPlatformRequest(t1, s1, id)).toBeNull();
      // …and the row now reads done with its handler result recorded.
      const rows = await stub.invoke<PlatformRequestRow[]>('platform/read-requests');
      const settled = rows.find((r) => r.id === id)!;
      expect(settled.status).toBe('done');
      expect(JSON.parse(settled.result as unknown as string)).toEqual({ scopeId: 'NEWSITE' });
    });

    it('a settle carrying an outcome event writes it once, as the kernel, with the settle (#2102)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const mail = { to: 'ada@example.com', subject: 'Hej', html: '<p>Hej</p>', text: 'Hej' };
      const id = await stub.invoke<string>('platform/request', { kind: SEND_EMAIL_KIND, payload: mail });
      type OutcomeRow = { type: string; actor: string; entity_type: string; entity_id: string; payload: string };
      const mine = () =>
        stub
          .invoke<OutcomeRow[]>('platform/outcome-events')
          .then((rows) => rows.filter((r) => (JSON.parse(r.payload) as { request: string }).request === id));
      const event = (request: string): PlatformOutcomeEvent => ({
        type: EMAIL_SENT,
        entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: id },
        payload: {
          request: platformRequestId.parse(request),
          about: null,
          sender: 'platform',
          messageId: 'msg-1',
          attempts: 1,
          code: null,
          status: null,
        },
      });

      // Refused before anything is written: an event on a `pending` settle, or one naming
      // another request. The row stays exactly as it was.
      await expect(host.settlePlatformRequest(t1, s1, platformRequestId.parse(id), { status: 'pending', event: event(id) })).rejects.toThrow();
      await expect(
        host.settlePlatformRequest(t1, s1, platformRequestId.parse(id), { status: 'done', event: event(ulid()) }),
      ).rejects.toThrow();
      expect((whole(await host.listPlatformRequests(t1, s1))).find((r) => r.id === id)?.attempts).toBe(0);
      expect(await mine()).toEqual([]);

      await host.settlePlatformRequest(t1, s1, platformRequestId.parse(id), { status: 'done', event: event(id) });
      const written = await mine();
      expect(written).toHaveLength(1);
      expect(written[0]!.type).toBe(EMAIL_SENT);
      expect(JSON.parse(written[0]!.actor)).toEqual({ system: '@substrat-run/kernel' });
      expect([written[0]!.entity_type, written[0]!.entity_id]).toEqual([PLATFORM_REQUEST_ENTITY_TYPE, id]);
      expect(JSON.parse(written[0]!.payload)).toMatchObject({ request: id, messageId: 'msg-1', sender: 'platform' });

      // A repeated settle finds the row terminal: it moves nothing, so it writes nothing.
      await host.settlePlatformRequest(t1, s1, platformRequestId.parse(id), { status: 'failed', event: event(id) });
      expect(await mine()).toHaveLength(1);
      const row = (await stub.invoke<PlatformRequestRow[]>('platform/read-requests')).find((r) => r.id === id)!;
      expect(row.status).toBe('done');
    });

    /**
     * #3568: a mail loses its message in the transaction that settles it — sent, refused,
     * dead-lettered, inert, or not carried by a copy — and keeps its envelope. Pending, it is whole:
     * the platform reads it to send. The twins that did not ask (`plain`, a connect link mail) lose
     * theirs too; what only the flag does is `clearAlso`.
     */
    describe('an intent that clears is cleared once it settles: a mail (#3568), an allowlist (#3374)', () => {
      let s: ScopeId;
      const asked = {
        to: 'ada@example.com',
        subject: 'Confirm your address',
        html: '<a href="https://desk.example/confirm?t=capability-123">Confirm</a>',
        text: 'https://desk.example/confirm?t=capability-123',
        fromName: 'Ada Desk',
        clearOnSettle: true,
        clearAlso: ['fromName'],
      };
      const request = async (payload: unknown, kind: string = SEND_EMAIL_KIND): Promise<PlatformRequestId> =>
        platformRequestId.parse(await (await host.getScope(alice, t1, s)).invoke<string>('platform/request', { kind, payload }));
      const payloadAt = async (scope: ScopeId, id: string) =>
        whole(await host.listPlatformRequestHistory(t1, scope)).find((r) => r.id === id)?.payload as Record<string, unknown>;
      const outcome = (id: PlatformRequestId): PlatformOutcomeEvent => ({
        type: EMAIL_SENT,
        entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: id },
        payload: { request: id, about: null, sender: 'platform', messageId: null, attempts: 1, code: null, status: null },
      });
      const cleared = (payload: Record<string, unknown>) => {
        expect(JSON.stringify(payload)).not.toContain('capability-123');
        expect(payload).not.toHaveProperty('subject');
        expect(payload).not.toHaveProperty('fromName');
        expect(payload).toMatchObject({
          to: 'ada@example.com',
          clearOnSettle: true,
          _substratCleared: { reason: 'settled', at: expect.any(String), fields: ['subject', 'html', 'text', 'fromName'] },
        });
      };

      beforeAll(async () => {
        s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, s);
      });

      it('pending it is whole; a settle with its outcome event, or without one, clears it, asked or not', async () => {
        const sent = await request(asked);
        const refused = await request(asked);
        const plain = await request({ ...asked, clearOnSettle: undefined, clearAlso: undefined });
        const connect = await request({ provider: 'fortnox', to: 'ada@example.com', subject: 'Connect', message: asked.text }, CONNECT_LINK_SEND_KIND);

        // A transient settle leaves it pending, and whole.
        await host.settlePlatformRequest(t1, s, sent, { status: 'pending', lastError: 'try later' });
        expect(await payloadAt(s, sent)).toMatchObject({ subject: 'Confirm your address', text: asked.text });

        await host.settlePlatformRequest(t1, s, sent, { status: 'done', event: outcome(sent) });
        // No event: the inert, unknown-kind and undecodable settles take this path.
        await host.settlePlatformRequest(t1, s, refused, { status: 'failed', lastError: 'not sent' });
        await host.settlePlatformRequest(t1, s, plain, { status: 'done', event: outcome(plain) });
        await host.settlePlatformRequest(t1, s, connect, { status: 'done' });

        cleared(await payloadAt(s, sent));
        cleared(await payloadAt(s, refused));
        expect(whole(await host.listPlatformRequestHistory(t1, s)).find((r) => r.id === refused)).toMatchObject({
          status: 'failed',
          lastError: 'not sent',
        });
        expect(await payloadAt(s, plain)).toEqual({
          to: 'ada@example.com',
          fromName: 'Ada Desk',
          _substratCleared: { reason: 'settled', at: expect.any(String), fields: ['subject', 'html', 'text'] },
        });
        expect(await payloadAt(s, connect)).toEqual({
          provider: 'fortnox',
          to: 'ada@example.com',
          _substratCleared: { reason: 'settled', at: expect.any(String), fields: ['subject', 'message'] },
        });
      });

      /**
       * #3374: a mail-in address request's allowlist is cleared by every settle, with no flag: the
       * platform's address book is where the list is kept. A request carrying no list keeps its payload.
       */
      const allowlist = ['ada@example.com', '@example.org'];
      const listCleared = (payload: Record<string, unknown>, action: string) =>
        expect(payload).toEqual({ action, _substratCleared: { reason: 'settled', at: expect.any(String), fields: ['allowlist'] } });

      it("a mail-in address request's allowlist goes with every settle; one with no list keeps its payload", async () => {
        const applied = await request({ action: 'request', allowlist }, MAIL_IN_ADDRESS_KIND);
        const refused = await request({ action: 'rotate', allowlist }, MAIL_IN_ADDRESS_KIND);
        const bare = await request({ action: 'revoke' }, MAIL_IN_ADDRESS_KIND);

        await host.settlePlatformRequest(t1, s, applied, { status: 'pending', lastError: 'try later' });
        expect(await payloadAt(s, applied)).toEqual({ action: 'request', allowlist });

        await host.settlePlatformRequest(t1, s, applied, {
          status: 'done',
          event: {
            type: MAIL_IN_ADDRESS_APPLIED,
            entity: { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: applied },
            payload: { request: applied, attempts: 2, code: null, status: null, gaveUp: false, action: 'request', active: true },
          },
        });
        await host.settlePlatformRequest(t1, s, refused, { status: 'failed', lastError: 'refused' });
        await host.settlePlatformRequest(t1, s, bare, { status: 'done' });

        listCleared(await payloadAt(s, applied), 'request');
        listCleared(await payloadAt(s, refused), 'rotate');
        expect(await payloadAt(s, bare)).toEqual({ action: 'revoke' });
      });

      it("a copy settles the source's pending mail not carried, and that clears it; the source keeps it pending", async () => {
        const pending = await request(asked);
        const listed = await request({ action: 'rotate', allowlist }, MAIL_IN_ADDRESS_KIND);
        const fork = scopeId.parse(ulid());
        await host.importScope(
          staff,
          { tenantId: t1, scopeId: fork, jurisdiction: 'eu', vertical: 'connector-vertical' },
          await host.admin.exportScope(staff, t1, s),
        );
        cleared(await payloadAt(fork, pending));
        listCleared(await payloadAt(fork, listed), 'rotate');
        expect(await payloadAt(s, pending)).toMatchObject({ text: asked.text });
        expect(await payloadAt(s, listed)).toEqual({ action: 'rotate', allowlist });
        await host.settlePlatformRequest(t1, s, pending, { status: 'failed', lastError: 'done with it' });
        await host.settlePlatformRequest(t1, s, listed, { status: 'failed', lastError: 'done with it' });
      });
    });

    it('a transient failure keeps the intent pending and preserves a two-phase result (retry)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'provision-sibling', payload: {} });
      const mine = (whole(await host.listPlatformRequests(t1, s1))).find((r) => r.id === id)!;

      // Two-phase: record a minted id but keep the intent pending (crash-safe pre-write).
      await host.settlePlatformRequest(t1, s1, mine.id, { status: 'pending', result: { scopeId: 'MINTED' } });
      const still = (whole(await host.listPlatformRequests(t1, s1))).find((r) => r.id === id)!;
      expect(still.status).toBe('pending'); // still drainable
      expect(still.result).toEqual({ scopeId: 'MINTED' });
      expect(still.attempts).toBe(1);

      // A later settle that omits the result keeps the earlier one (COALESCE) — idempotent retry.
      await host.settlePlatformRequest(t1, s1, mine.id, { status: 'done' });
      const rows = await stub.invoke<PlatformRequestRow[]>('platform/read-requests');
      const row = rows.find((r) => r.id === id)!;
      expect(row.status).toBe('done');
      expect(JSON.parse(row.result as unknown as string)).toEqual({ scopeId: 'MINTED' });
    });

    it('reads back settled intents — the journal both the platform and the vertical see (#618)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'connector:test', payload: { doc: 1 } });
      const row = (whole(await host.listPlatformRequests(t1, s1))).find((r) => r.id === id)!;

      // The failure this issue is about: a provider's own sentence, journaled and then
      // unreachable from anywhere a builder would look.
      const refusal = 'HTTP 409 requires valid personal number field';
      await host.settlePlatformRequest(t1, s1, row.id, { status: 'failed', lastError: refusal });

      // Settled, so it is gone from the DRAIN's read…
      expect((whole(await host.listPlatformRequests(t1, s1))).some((r) => r.id === id)).toBe(false);
      // …and present, with the whole error, in the JOURNAL's.
      const history = whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'connector:test' }));
      const settled = history.find((r) => r.id === id)!;
      expect(settled.status).toBe('failed');
      expect(settled.lastError).toBe(refusal); // verbatim, never truncated
      expect(settled.payload).toEqual({ doc: 1 }); // what was SENT, beside what came back
      expect(settled.settledAt).not.toBeNull();

      // `kind` is an exact match, so one provider's traffic reads alone.
      await stub.invoke('platform/request', { kind: 'provision-sibling', payload: {} });
      expect(
        (whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'connector:test' }))).every(
          (r) => r.kind === 'connector:test',
        ),
      ).toBe(true);
      // …as does `status`, and `limit` bounds the window.
      expect(
        (whole(await host.listPlatformRequestHistory(t1, s1, { status: 'failed' }))).every((r) => r.status === 'failed'),
      ).toBe(true);
      expect((whole(await host.listPlatformRequestHistory(t1, s1, { limit: 1 }))).length).toBe(1);
    });

    /**
     * #841. `lastError` says WHAT happened; this says WHO refused — and until it existed the
     * dashboard assumed the provider every time, so a `permission denied: protocol:read`
     * raised by our own check, before a byte left the platform, was rendered as the provider's
     * own words. Pinned in the shared suite because both adapters store it in their own spine
     * table, and a read-back that disagreed between them would be worse than no read at all.
     */
    it('journals WHO refused beside what was refused, and survives the round trip (#841)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'connector:test', payload: { doc: 9 } });
      const row = (whole(await host.listPlatformRequests(t1, s1))).find((r) => r.id === id)!;

      await host.settlePlatformRequest(t1, s1, row.id, {
        status: 'failed',
        lastError: 'permission denied: protocol:read',
        failure: { origin: 'platform', code: 'permission_denied', permission: 'protocol:read' },
      });

      const settled = (whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'connector:test' }))).find(
        (r) => r.id === id,
      )!;
      expect(settled.failure).toEqual({
        origin: 'platform',
        code: 'permission_denied',
        permission: 'protocol:read',
      });
    });

    /**
     * A caller that does not attribute leaves the column NULL, and NULL must read back as
     * "nobody classified this" rather than as an origin nobody decided. This is the shape a
     * control plane older than the field produces, and the drawer renders it by saying
     * nothing about origin at all.
     */
    it('leaves attribution null when the settling caller did not attribute (#841)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'connector:test', payload: { doc: 10 } });
      const row = (whole(await host.listPlatformRequests(t1, s1))).find((r) => r.id === id)!;

      await host.settlePlatformRequest(t1, s1, row.id, { status: 'failed', lastError: 'something broke' });

      const settled = (whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'connector:test' }))).find(
        (r) => r.id === id,
      )!;
      expect(settled.lastError).toBe('something broke');
      expect(settled.failure).toBeNull();
    });

    it('newest first, so a limit is a recency window rather than an arbitrary page (#618)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const first = await stub.invoke<string>('platform/request', { kind: 'order-check', payload: { n: 1 } });
      const second = await stub.invoke<string>('platform/request', { kind: 'order-check', payload: { n: 2 } });
      const rows = whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'order-check' }));
      expect(rows.map((r) => r.id)).toEqual([second, first]);
      expect((whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'order-check', limit: 1 })))[0]!.id).toBe(second);
      // `before` is the next page: only rows older than the id, still newest first.
      expect(whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'order-check', before: second })).map((r) => r.id)).toEqual([first]);
      expect(whole(await host.listPlatformRequestHistory(t1, s1, { kind: 'order-check', before: first }))).toEqual([]);
    });

    it('a vertical reads the outcome of its OWN intents in scope — ctx.platformRequests (#618)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const id = await stub.invoke<string>('platform/request', { kind: 'connector:mine', payload: { contract: 'c1' } });

      // Before the drain runs, the app's own screen can already say "queued".
      const queued = await stub.invoke<PlatformRequest[]>('platform/intents', { kind: 'connector:mine' });
      expect(queued.find((r) => r.id === id)?.status).toBe('pending');

      await host.settlePlatformRequest(t1, s1, id as PlatformRequestId, {
        status: 'failed',
        lastError: 'scrive start failed: HTTP 409 requires valid personal number field',
      });

      // …and afterwards it can say what actually happened, in the provider's words —
      // instead of showing a document that appears to be out for signature and is not.
      const settled = (await stub.invoke<PlatformRequest[]>('platform/intents', { kind: 'connector:mine' })).find(
        (r) => r.id === id,
      )!;
      expect(settled.status).toBe('failed');
      expect(settled.lastError).toMatch(/personal number field/);
      expect(settled.payload).toEqual({ contract: 'c1' });
    });

    /**
     * #1686. The platform's drain walks every active scope, and a fork, a snapshot or a preview
     * is one, so an intent copied while still pending would be executed a second time from the
     * copy: an email sent twice, a connector delivery repeated. `listPlatformRequests` is the
     * drain's one read, so what it returns on the copy is exactly what a drain would run.
     */
    describe("a copy never runs the source's pending intents (#1686)", () => {
      let source: ScopeId;
      let id: string;
      const pendingAt = async (s: ScopeId) => (whole(await host.listPlatformRequests(t1, s))).map((r) => r.id);
      const historyAt = async (s: ScopeId) => (whole(await host.listPlatformRequestHistory(t1, s))).find((r) => r.id === id);
      /** The copy: the intent is not drainable there, and its journal says why. */
      const notCarriedAt = async (copy: ScopeId) => {
        expect(await pendingAt(copy)).not.toContain(id);
        expect(await historyAt(copy)).toMatchObject({
          status: 'failed',
          failure: { origin: 'platform', code: 'precondition_failed', permission: null },
          lastError: expect.stringMatching(new RegExp(`^not carried: copied from scope ${source}`)),
          settledAt: expect.any(String),
        });
        // The twin: the source still holds it pending, for its own drain.
        expect(await pendingAt(source)).toContain(id);
      };

      beforeAll(async () => {
        source = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: source, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, source);
        id = await (await host.getScope(alice, t1, source)).invoke<string>('platform/request', {
          kind: 'provision-sibling',
          payload: { slug: 'copied' },
        });
        expect(await pendingAt(source)).toContain(id);
      });

      it('a fork (importScope) settles it not-carried; the source keeps it pending', async () => {
        const fork = scopeId.parse(ulid());
        await host.importScope(
          staff,
          { tenantId: t1, scopeId: fork, jurisdiction: 'eu', vertical: 'connector-vertical' },
          await host.admin.exportScope(staff, t1, source),
        );
        await notCarriedAt(fork);
      });

      it('a snapshot (snapshotScope): the same', async () => {
        await notCarriedAt(await host.snapshotScope(staff, t1, source, { kind: 'preview' }));
      });

      it("a restore of the source's backup onto another scope: the same", async () => {
        const other = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: other, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, other);
        await host.restoreScope(staff, t1, other, await host.admin.exportScope(staff, t1, source));
        await notCarriedAt(other);
      });

      it('a restore into the scope the backup came from keeps it pending, payload and all', async () => {
        await host.restoreScope(staff, t1, source, await host.admin.exportScope(staff, t1, source));
        const back = (whole(await host.listPlatformRequests(t1, source))).find((r) => r.id === id);
        expect(back).toMatchObject({ status: 'pending', payload: { slug: 'copied' }, lastError: null, settledAt: null });
      });
    });

    /**
     * #1686, the rest of the queue. Delivery is "no delivery row yet", so an event the source
     * emitted and nobody reached is owed work in the copy too, and an executor retry is due work.
     * The dump below is the source's own export with the journal set back: the consumer's row
     * for one event removed (never delivered), one executor delivery made due for a retry, and
     * another removed (never attempted).
     */
    describe('a copy never runs work the source queued (#1686)', () => {
      type Dump = Awaited<ReturnType<ScopeHost['admin']['exportScope']>>;
      let source: ScopeId;
      let queued: Dump;
      let step1: string;
      const count = (tag: string) => effected.filter((e) => e === tag).length;
      const logOf = async (s: ScopeId) =>
        (await (await host.getScope(alice, t1, s)).invoke<{ event_id: string }[]>('flow/log')).map((r) => r.event_id);
      /**
       * The events whose executor delivery a copy journaled INERT (#2005): its own work, which
       * reached dispatch — so `emittedHere` let it through — and was then held, because a copy
       * causes no outbound effects. The source's work never reaches dispatch at all.
       */
      const inertIn = async (s: ScopeId) =>
        (await host.executorDeadLetters(t1, s)).filter((d) => d.error === INERT_SCOPE_REASON).map((d) => d.eventId);
      const eventIdOf = async (s: ScopeId, entityId: string) => {
        const outbox = (await host.admin.exportScope(staff, t1, s)).tables.find((t) => t.name === '_substrat_outbox')!;
        return String(outbox.rows.find((r) => r[outbox.columns.indexOf('entity_id')] === entityId)![outbox.columns.indexOf('id')]);
      };
      const activeScope = async () => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, s);
        return s;
      };

      beforeAll(async () => {
        source = await activeScope();
        const stub = await host.getScope(alice, t1, source);
        await stub.invoke('flow/produce');
        await stub.invoke('connector/request-effect', { tag: 'copy-retry' });
        await stub.invoke('connector/request-effect', { tag: 'copy-unattempted' });
        // The source ran all three: the consumer logged step1, the executor effected both.
        expect(count('copy-retry')).toBe(1);
        expect(count('copy-unattempted')).toBe(1);
        const dump = await host.admin.exportScope(staff, t1, source);
        const outbox = dump.tables.find((t) => t.name === '_substrat_outbox')!;
        const col = (name: string) => outbox.columns.indexOf(name);
        const idOf = (type: string, entityId: string) =>
          String(outbox.rows.find((r) => r[col('type')] === type && r[col('entity_id')] === entityId)![col('id')]);
        step1 = idOf('flow.step1', 'f1');
        const retry = idOf('effect.requested', 'copy-retry');
        const unattempted = idOf('effect.requested', 'copy-unattempted');
        expect(await logOf(source)).toContain(step1);
        queued = {
          ...dump,
          tables: dump.tables.map((t) => {
            // The consumer's own record of the delivery goes with the delivery row.
            if (t.name === 'flow_log') return { ...t, rows: [] };
            if (t.name !== '_substrat_deliveries') return t;
            const at = (name: string) => t.columns.indexOf(name);
            const rows = t.rows
              .filter((r) => !(r[at('event_id')] === step1 && r[at('consumer_module')] === '@test/flow'))
              .filter((r) => r[at('event_id')] !== unattempted)
              .map((r) => {
                if (r[at('event_id')] !== retry) return r;
                const due = [...r];
                due[at('error')] = 'boom';
                due[at('attempts')] = 1;
                due[at('next_attempt_at')] = '2000-01-01T00:00:00.000Z';
                return due;
              });
            return { ...t, rows };
          }),
        };
      });

      it('a fork: no consumer reaches the copied event and no executor runs, on dispatch or on drainDue', async () => {
        const fork = scopeId.parse(ulid());
        await host.importScope(staff, { tenantId: t1, scopeId: fork, jurisdiction: 'eu', vertical: 'connector-vertical' }, queued);
        const stub = await host.getScope(alice, t1, fork);
        await stub.invoke('flow/log'); // an invocation in the copy dispatches
        await host.drainDue(t1, fork);
        expect(count('copy-retry')).toBe(1);
        expect(count('copy-unattempted')).toBe(1);
        // The consumer never ran on the copied event.
        expect(await logOf(fork)).toEqual([]);
        expect(whole(await host.listPlatformRequests(t1, fork))).toEqual([]);
        // The retry reads settled, saying why, rather than vanishing.
        const settled = (await host.executorDeadLetters(t1, fork)).find((d) => d.executorId === 'flaky-effector');
        expect(settled?.error).toMatch(new RegExp(`^not carried: copied from scope ${source}`));

        // Nor does it ship the source's events to Tier 2 again: the drain's read is empty here,
        // while the source's own read still holds them.
        expect(await host.admin.readUndrainedEvents(staff, t1, fork, 200)).toHaveLength(0);
        expect((await host.admin.readUndrainedEvents(staff, t1, source, 200)).map((e) => e.id)).toContain(step1);

        // The twin: work the copy creates itself flows as it always did, to Tier 2 included.
        await stub.invoke('flow/produce');
        expect((await host.admin.readUndrainedEvents(staff, t1, fork, 200)).map((e) => e.type)).toContain('flow.step1');
        const own = await logOf(fork);
        expect(own).toHaveLength(2); // its own step1, and the step2 that consumer emitted
        expect(own).not.toContain(step1);
        // Its own executor work reaches dispatch too, and is held there: a fork is inert (#2005).
        await stub.invoke('connector/request-effect', { tag: 'fork-own' });
        expect(count('fork-own')).toBe(0);
        expect(await inertIn(fork)).toEqual([await eventIdOf(fork, 'fork-own')]);
      });

      it("the copy's own events still sort above a copied event stamped by a clock that ran ahead", async () => {
        // A copied event from a source whose clock was ahead: without the loader re-seeding the
        // copy's id floor from the outbox it brought, the copy's next event would sort below the
        // mark and be withheld as if it were the source's.
        const ahead = createUlid()(Date.parse('2099-01-01T00:00:00.000Z'));
        const withAhead = {
          ...queued,
          tables: queued.tables.map((t) => {
            if (t.name !== '_substrat_outbox') return t;
            const at = (name: string) => t.columns.indexOf(name);
            const template = t.rows.find((r) => r[at('type')] === 'effect.requested')!;
            const future = [...template];
            future[at('id')] = ahead;
            future[at('entity_id')] = 'copy-ahead';
            future[at('payload')] = JSON.stringify({ tag: 'copy-ahead' });
            return { ...t, rows: [...t.rows, future] };
          }),
        };
        const fork = scopeId.parse(ulid());
        await host.importScope(staff, { tenantId: t1, scopeId: fork, jurisdiction: 'eu', vertical: 'connector-vertical' }, withAhead);
        await (await host.getScope(alice, t1, fork)).invoke('connector/request-effect', { tag: 'fork-after-ahead' });
        // The copy's own event reached dispatch (held inert there, #2005); the copied one did not.
        expect(await inertIn(fork)).toEqual([await eventIdOf(fork, 'fork-after-ahead')]);
        expect(count('fork-after-ahead')).toBe(0);
        expect(count('copy-ahead')).toBe(0);
      });

      it('a snapshot: the same', async () => {
        const snap = scopeId.parse(ulid());
        await host.importScope(staff, { tenantId: t1, scopeId: snap, jurisdiction: 'eu', vertical: 'connector-vertical' }, queued);
        await host.drainDue(t1, snap);
        await (await host.getScope(alice, t1, snap)).invoke('flow/log');
        expect(count('copy-retry')).toBe(1);
        expect(count('copy-unattempted')).toBe(1);
        expect(await logOf(snap)).toEqual([]);
      });

      /** A scope's export with one executor delivery removed, so that event is owed again. */
      const owing = async (s: ScopeId, entityId: string): Promise<Dump> => {
        const dump = await host.admin.exportScope(staff, t1, s);
        const outbox = dump.tables.find((t) => t.name === '_substrat_outbox')!;
        const id = outbox.rows.find((r) => r[outbox.columns.indexOf('entity_id')] === entityId)![outbox.columns.indexOf('id')];
        return {
          ...dump,
          tables: dump.tables.map((t) =>
            t.name === '_substrat_deliveries' ? { ...t, rows: t.rows.filter((r) => r[t.columns.indexOf('event_id')] !== id) } : t,
          ),
        };
      };

      it("a copy of a copy runs neither source's work; the copy's own backup, returned, runs only its own", async () => {
        const first = scopeId.parse(ulid());
        await host.importScope(staff, { tenantId: t1, scopeId: first, jurisdiction: 'eu', vertical: 'connector-vertical' }, queued);
        await (await host.getScope(alice, t1, first)).invoke('connector/request-effect', { tag: 'first-own' });
        // A copy's own work reaches dispatch and is held inert there (#2005), never effected.
        const firstOwn = await eventIdOf(first, 'first-own');
        expect(await inertIn(first)).toEqual([firstOwn]);
        const firstsBackup = await owing(first, 'first-own');

        // copy → copy: the second copy's mark is above the first copy's own events too.
        const second = scopeId.parse(ulid());
        await host.importScope(staff, { tenantId: t1, scopeId: second, jurisdiction: 'eu', vertical: 'connector-vertical' }, firstsBackup);
        await (await host.getScope(alice, t1, second)).invoke('flow/log');
        await host.drainDue(t1, second);
        expect(count('copy-retry')).toBe(1);
        expect(count('copy-unattempted')).toBe(1);
        // The first copy's own event is the second's INHERITED work: it never reaches dispatch.
        expect(await inertIn(second)).toEqual([]);
        await (await host.getScope(alice, t1, second)).invoke('connector/request-effect', { tag: 'second-own' });
        expect(await inertIn(second)).toEqual([await eventIdOf(second, 'second-own')]);

        // The first copy's backup returned to it: its own owed event runs, and the source's
        // still do not, because the copy's origin came back with its backup.
        await host.restoreScope(staff, t1, first, firstsBackup);
        expect(await inertIn(first)).toEqual([]); // the backup had its delivery row removed
        await (await host.getScope(alice, t1, first)).invoke('flow/log');
        await host.drainDue(t1, first);
        // Owed again and the first copy's own, so it reaches dispatch again: held inert (#2005).
        expect(await inertIn(first)).toEqual([firstOwn]);
        expect(count('first-own')).toBe(0);
        expect(count('copy-retry')).toBe(1);
        expect(count('copy-unattempted')).toBe(1);
        expect(await logOf(first)).toEqual([]);
      });

      it('a return (the same dump restored into its own scope) runs all of it — from a dump that predates the origin table too', async () => {
        // A backup taken before `_substrat_copy_origin` existed: the loader builds the table from
        // the kernel's DDL, as every wake does on an existing scope, and no row means nothing here
        // was copied.
        const legacy = { ...queued, tables: queued.tables.filter((t) => t.name !== '_substrat_copy_origin') };
        expect(legacy.tables.length).toBe(queued.tables.length - 1);
        await host.restoreScope(staff, t1, source, legacy);
        expect((await host.admin.listScopeTables(staff, t1, source)).map((t) => t.name)).toContain('_substrat_copy_origin');
        await (await host.getScope(alice, t1, source)).invoke('flow/log');
        await host.drainDue(t1, source);
        expect(count('copy-retry')).toBe(2);
        expect(count('copy-unattempted')).toBe(2);
        expect(await logOf(source)).toContain(step1);
      });
    });

    /**
     * #1588. Every read of the intent journal returns a LIST, and the row decode behind all
     * three was strict — so ONE row whose JSON would not parse threw out of the map and took
     * the scope's every other intent with it. The drain could not read its own queue, and the
     * history read, which exists so a failed intent explains itself (#618), was switched off
     * by exactly the row that failed.
     *
     * Nothing module code can do produces such a row (`ctx.sql` refuses `_substrat_*` writes,
     * #954). A restore does: `importDump` replays rows verbatim, so a dump from another world
     * or edited by hand is the whole reproduction — the lever #1587's run-driver test uses.
     * The dump is the scope's OWN export with only the journal's rows replaced, so the rest of
     * the spine comes back as it was and the in-scope read can still be invoked.
     */
    describe('one undecodable intent row (#1588)', () => {
      /** Sorts before every ULID, so the pending read (ORDER BY id) meets it FIRST. */
      const brokenPendingId = platformRequestId.parse('00000000000000000000000000');
      const brokenSettledId = platformRequestId.parse('00000000000000000000000001');
      const at = '2026-09-01T00:00:00.000Z';
      const healthyPending = {
        id: ulid(),
        kind: 'connector:test',
        payload: JSON.stringify({ doc: 1 }),
        requested_by: JSON.stringify({ system: 'connector-dispatch' }),
        status: 'pending',
        attempts: 0,
        requested_at: at,
      };
      const healthySettled = {
        id: ulid(),
        kind: 'connector:test',
        payload: JSON.stringify({ doc: 2 }),
        requested_by: JSON.stringify(alice),
        status: 'failed',
        attempts: 1,
        last_error: 'HTTP 409 requires valid personal number field',
        last_failure: JSON.stringify({ origin: 'provider', code: null, permission: null }),
        result: JSON.stringify({ eventId: 'E1' }),
        requested_at: at,
        settled_at: at,
      };
      /** The queue's bad row: a payload nothing could act on. */
      const brokenPending = { ...healthyPending, id: brokenPendingId, payload: 'not json at all' };
      /** The journal's bad row: the failure is on record, beside two columns that are not. */
      const brokenSettled = {
        ...healthySettled,
        id: brokenSettledId,
        last_error: 'HTTP 422 the evidence an operator came here to read',
        last_failure: 'nope',
        result: '{"eventId":',
      };

      /** A fresh scope whose journal holds exactly `rows`, planted by a restore. */
      const restoredWith = async (rows: Record<string, unknown>[]): Promise<ScopeId> => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: s,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, s);
        const backup = await host.admin.exportScope(staff, t1, s);
        const journal = backup.tables.find((t) => t.name === '_substrat_platform_requests');
        // Without the table in the export this test would plant nothing and pass vacuously.
        expect(journal).toBeDefined();
        await host.restoreScope(staff, t1, s, {
          ...backup,
          tables: backup.tables.map((t) =>
            t === journal ? { ...t, rows: rows.map((r) => t.columns.map((c) => r[c] ?? null)) } : t,
          ),
        });
        return s;
      };

      /** All three reads, so each of the three decode sites is on the hook. */
      const readAll = async (s: ScopeId) => ({
        pending: whole(await host.listPlatformRequests(t1, s)),
        history: whole(await host.listPlatformRequestHistory(t1, s)),
        inScope: await (await host.getScope(alice, t1, s)).invoke<PlatformRequest[]>('platform/intents'),
      });
      const byId = (rows: PlatformRequest[], id: string) => rows.find((r) => r.id === id);

      it('a clean journal reads as before, and every row beside a bad one still reads', async () => {
        const clean = await readAll(await restoredWith([healthyPending, healthySettled]));
        expect(clean.pending.map((r) => r.id)).toEqual([healthyPending.id]);
        expect(clean.history.map((r) => r.id).sort()).toEqual([healthyPending.id, healthySettled.id].sort());
        expect(clean.inScope.map((r) => r.id).sort()).toEqual([healthyPending.id, healthySettled.id].sort());
        for (const row of [...clean.pending, ...clean.history, ...clean.inScope]) {
          // ABSENT rather than null, so a healthy list is the shape it always was.
          expect(row).not.toHaveProperty('decodeError');
          expect(row).not.toHaveProperty('undecodable');
        }
        expect(byId(clean.history, healthySettled.id)).toMatchObject({
          payload: { doc: 2 },
          requestedBy: alice,
          failure: { origin: 'provider', code: null, permission: null },
          result: { eventId: 'E1' },
        });
        const s = await restoredWith([brokenPending, healthyPending, brokenSettled, healthySettled]);
        const { pending, history, inScope } = await readAll(s);

        // The healthy rows are all there, and read EXACTLY as they do with no bad neighbour.
        expect(byId(pending, healthyPending.id)).toEqual(byId(clean.pending, healthyPending.id));
        for (const [read, twin] of [
          [history, clean.history],
          [inScope, clean.inScope],
        ] as const) {
          expect(read).toHaveLength(4);
          expect(byId(read, healthyPending.id)).toEqual(byId(twin, healthyPending.id));
          expect(byId(read, healthySettled.id)).toEqual(byId(twin, healthySettled.id));
        }

        // The drain's queue: the bad row is listed — it was listed first — and flagged, with
        // an EMPTY payload rather than the raw text, which would read as a string payload.
        expect(pending.map((r) => r.id)).toEqual([brokenPendingId, healthyPending.id]);
        const queued = byId(pending, brokenPendingId)!;
        expect(queued.decodeError).toMatch(/^payload: .*JSON/);
        expect(queued.payload).toBeNull();
        expect(queued.kind).toBe('connector:test');

        // The journal: the failure the row records is READABLE, which is the whole point of
        // the read — and every column that did not decode is named, not only the first.
        for (const read of [history, inScope]) {
          const settled = byId(read, brokenSettledId)!;
          expect(settled.lastError).toBe('HTTP 422 the evidence an operator came here to read');
          expect(settled.status).toBe('failed');
          expect(settled.decodeError).toMatch(/^last_failure: .*; result: /);
          // `null` beside a reason, never a silent `null` that reads as "unclassified".
          expect(settled.failure).toBeNull();
          expect(settled.result).toBeNull();
        }
      });

      it('lets the drain settle the bad row failed — out of the queue, the evidence kept', async () => {
        // The drain lives in control-plane-api and refuses any row carrying `decodeError`
        // without running a handler (tested there, against this adapter's pure twin). What
        // BOTH adapters owe it is that the refusal lands: a bad row can be settled like any
        // other, leaves the queue, and still reads back with its reason.
        const s = await restoredWith([brokenPending, healthyPending]);
        const refusal = 'not executed: the intent row could not be decoded (payload: …)';
        await host.settlePlatformRequest(t1, s, brokenPendingId, {
          status: 'failed',
          lastError: refusal,
          failure: { origin: 'platform', code: 'validation_failed', permission: null },
        });

        expect((whole(await host.listPlatformRequests(t1, s))).map((r) => r.id)).toEqual([healthyPending.id]);
        const after = byId(whole(await host.listPlatformRequestHistory(t1, s)), brokenPendingId)!;
        expect(after.status).toBe('failed');
        expect(after.lastError).toBe(refusal);
        expect(after.failure).toEqual({ origin: 'platform', code: 'validation_failed', permission: null });
        // The stored payload is untouched by the settle, so the row still says it is not whole.
        expect(after.decodeError).toMatch(/^payload: /);
      });

      /**
       * #1637: the columns #1588 could not tolerate — id, kind, status, attempts, requested_at —
       * have no value the contract accepts that would not be fabricated, so such a row still
       * threw, and took every read of the journal with it. It now reads as the OTHER half of
       * the entry: those five columns as stored, as text, and why. One column at a time, each
       * beside a healthy twin, because a restored dump can only show a column at a time.
       */
      describe('a row whose identity does not decode (#1637)', () => {
        /** The healthy pending row's identity, as the variant names it: stored, as text. */
        const asStored = {
          undecodable: true,
          id: brokenPendingId as string | null,
          kind: 'connector:test' as string | null,
          status: 'pending' as string | null,
          attempts: '0' as string | null,
          requestedAt: at as string | null,
        };
        /** One broken column each: what is planted, and the field it reads back as — written out. */
        const broken: { column: string; over: Record<string, unknown>; reads: Partial<typeof asStored> }[] = [
          { column: 'id', over: { id: 'not-a-ulid' }, reads: { id: 'not-a-ulid' } },
          { column: 'id', over: { id: null }, reads: { id: null } },
          // Oversized: read back capped, the way the decoder caps any value it quotes, so it cannot
          // ride whole into the drain's report, the sweep log on every tick, or the dashboard card.
          { column: 'id', over: { id: 'x'.repeat(5000) }, reads: { id: `${'x'.repeat(200)}…` } },
          { column: 'kind', over: { kind: '' }, reads: { kind: '' } },
          { column: 'status', over: { status: 'queued' }, reads: { status: 'queued' } },
          { column: 'attempts', over: { attempts: -1 }, reads: { attempts: '-1' } },
          { column: 'attempts', over: { attempts: 'abc' }, reads: { attempts: 'abc' } },
          // An epoch, the shape a dump from another world would carry — as text, since a restore
          // binds a JSON number as REAL and TEXT affinity would store it as `1756684800.0`.
          { column: 'requested_at', over: { requested_at: '1756684800' }, reads: { requestedAt: '1756684800' } },
        ];
        /** The raw reads — no `whole`, since meeting the variant is the point. */
        const readEntries = async (s: ScopeId) => ({
          pending: await host.listPlatformRequests(t1, s),
          history: await host.listPlatformRequestHistory(t1, s),
          inScope: await (await host.getScope(alice, t1, s)).invoke<PlatformRequestEntry[]>('platform/intents'),
        });

        for (const { column, over, reads } of broken) {
          it(`${column} = ${JSON.stringify(over[column])}: named as stored, beside the row that is whole`, async () => {
            const clean = await readAll(await restoredWith([healthyPending]));
            const row = { ...healthyPending, id: brokenPendingId, ...over };
            const { pending, history, inScope } = await readEntries(await restoredWith([row, healthyPending]));

            const expected = {
              ...asStored,
              ...reads,
              decodeError: expect.stringMatching(new RegExp(`^${column}: `)),
            };
            // A stored `queued` is not pending, so the drain's queue never meets that one.
            const queued = column === 'status' ? [] : [expected];
            for (const [read, entries, twin, also] of [
              ['pending', pending, clean.pending, queued],
              ['history', history, clean.history, [expected]],
              ['in-scope', inScope, clean.inScope, [expected]],
            ] as const) {
              expect(entries, read).toHaveLength(1 + also.length);
              // The healthy row reads EXACTLY as it does with no bad neighbour.
              const healthy = entries.filter((e) => !isUndecodablePlatformRequest(e));
              expect(healthy, read).toEqual(twin);
              expect(entries.filter(isUndecodablePlatformRequest), read).toEqual(also);
              // Every entry satisfies the published union — the variant claims no branded type.
              for (const e of entries) expect(() => platformRequestEntry.parse(e), read).not.toThrow();
            }
          });
        }

        it('several broken columns at once are all named, and the JSON beside them too', async () => {
          const row = { ...healthyPending, id: 'not-a-ulid', status: 'queued', payload: 'nope' };
          const { history } = await readEntries(await restoredWith([row, healthyPending]));
          const variant = history.find(isUndecodablePlatformRequest)!;
          expect(variant.decodeError.split('; ').map((part) => part.split(':')[0])).toEqual(['id', 'status', 'payload']);
          // Named, never quoted: the payload's stored text does not travel in the reason.
          expect(variant.decodeError).not.toContain('nope');
        });

        it('a clean journal carries no variant marker at all (the positive twin)', async () => {
          const { pending, history, inScope } = await readEntries(await restoredWith([healthyPending, healthySettled]));
          for (const e of [...pending, ...history, ...inScope]) {
            expect(e).not.toHaveProperty('undecodable');
            expect(isUndecodablePlatformRequest(e)).toBe(false);
          }
        });

        it('a variant whose stored id is still an id can be refused: settled, out of the queue, still named', async () => {
          // The drain's case (a) — tested there against a fake; what BOTH adapters owe it is that
          // the settle lands on a row the read could not decode.
          const s = await restoredWith([{ ...healthyPending, id: brokenPendingId, kind: '' }, healthyPending]);
          const refusal = 'not executed: the intent row could not be decoded (kind: …)';
          await host.settlePlatformRequest(t1, s, brokenPendingId, {
            status: 'failed',
            lastError: refusal,
            failure: { origin: 'platform', code: 'validation_failed', permission: null },
          });
          const { pending, history } = await readEntries(s);
          expect(pending.map((e) => e.id)).toEqual([healthyPending.id]);
          // Settled — and the settle's `attempts + 1` left a number where text was — but the kind
          // is still not a kind, so the row is still the variant, and says so.
          expect(history.find(isUndecodablePlatformRequest)).toEqual({
            undecodable: true,
            id: brokenPendingId,
            kind: '',
            status: 'failed',
            attempts: '1',
            requestedAt: healthyPending.requested_at,
            decodeError: expect.stringMatching(/^kind: /),
          });
        });
      });
    });

    /**
     * #1636 — #1588's shape everywhere else it lived. One outbox or denial row whose JSON
     * would not parse still took a WHOLE list with it: an entity's history and its walks,
     * the denial log and its summary — and, worse, the outbox's executed paths, where the
     * decode sat above each loop's per-event containment, so one bad event halted every
     * event behind it on every pass.
     *
     * Planted the #1588 way: a fresh scope's OWN export, restored with one table's rows
     * rewritten, because `importDump` replays rows verbatim and nothing else can write a
     * spine row that module code did not (#954). The bad row's id sorts before every ULID,
     * so each read and each loop meets it FIRST — the position that used to halt it.
     */
    describe('one undecodable spine row (#1636)', () => {
      type Row = Record<string, unknown>;
      type Dump = Awaited<ReturnType<ScopeHost['admin']['exportScope']>>;
      /** Sorts before every ULID; `n` keeps several of them distinct and in order. */
      const badId = (n = 0) => `0000000000000000000000${String(n).padStart(4, '0')}`;
      const UNDECODED = { system: 'undecodable' };

      /** A fresh scope, seeded through real operations, and its export. */
      const seeded = async (
        vertical: string,
        seed: (stub: Awaited<ReturnType<ScopeHost['getScope']>>) => Promise<unknown>,
      ): Promise<{ s: ScopeId; dump: Dump }> => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, jurisdiction: 'eu', vertical });
        await host.admin.activateScope(staff, t1, s);
        await seed(await host.getScope(alice, t1, s));
        return { s, dump: await host.admin.exportScope(staff, t1, s) };
      };
      const rowsOf = (dump: Dump, table: string): Row[] => {
        const t = dump.tables.find((x) => x.name === table);
        // Without the table in the export these tests would plant nothing and pass vacuously.
        expect(t).toBeDefined();
        return t!.rows.map((r) => Object.fromEntries(t!.columns.map((c, i) => [c, (r as unknown[])[i]])));
      };
      /** Restore `s` from `dump` with each named table's rows replaced by `replace[table]`. */
      const restore = async (s: ScopeId, dump: Dump, replace: Record<string, Row[]>) => {
        for (const name of Object.keys(replace)) expect(dump.tables.some((t) => t.name === name)).toBe(true);
        await host.restoreScope(staff, t1, s, {
          ...dump,
          tables: dump.tables.map((t) =>
            t.name in replace ? { ...t, rows: replace[t.name]!.map((r) => t.columns.map((c) => r[c] ?? null)) } : t,
          ),
        });
      };

      describe('pure reads: the bad row comes back beside its neighbours, saying why', () => {
        it('history, timeline, both walks and an invocation read (the outbox)', async () => {
          const call = ulid();
          const { s, dump } = await seeded('connector-vertical', async (stub) => {
            for (let i = 0; i < 3; i++) await stub.invoke('test/emit-event');
          });
          // One call's worth, so `invocationEvents` has something to read.
          const outbox = rowsOf(dump, '_substrat_outbox').map((r) =>
            r.type === 'test.happened' ? { ...r, invocation_id: call } : r,
          );
          const target = outbox.filter((r) => r.type === 'test.happened')[1]!;
          const targetId = eventId.parse(target.id);
          const readAll = async () => ({
            history: (await host.admin.entityHistory(staff, t1, s, { entityType: 'test-thing', entityId: 'x1' })).entries,
            timeline: (
              await (await host.getScope(alice, t1, s)).invoke<{ entries: Row[] }>('test/timeline', {
                entityType: 'test-thing',
                entityId: 'x1',
              })
            ).entries,
            cause: await host.admin.eventCause(staff, t1, s, { eventId: targetId }),
            effects: await host.admin.eventEffects(staff, t1, s, { eventId: targetId }),
            call: (await host.admin.invocationEvents(staff, t1, s, { invocationId: call })).events,
          });

          // The positive twin: the scope's own rows, untouched — nothing says it is not whole.
          await restore(s, dump, { _substrat_outbox: outbox });
          const clean = await readAll();
          expect(clean.history).toHaveLength(3);
          for (const entry of [...clean.history, ...clean.timeline, ...clean.cause.chain, ...clean.call]) {
            expect(entry).not.toHaveProperty('decodeError');
          }
          expect(clean.effects.root!.event).not.toHaveProperty('decodeError');

          // The same scope with ONE row's actor and payload unreadable.
          await restore(s, dump, {
            _substrat_outbox: outbox.map((r) => (r.id === target.id ? { ...r, actor: '{', payload: 'not json at all' } : r)),
          });
          const planted = await readAll();
          const reason = 'actor: not valid JSON; payload: not valid JSON';

          // Every row comes back, and every healthy one reads EXACTLY as with no bad neighbour.
          expect(planted.history.map((e) => e.id)).toEqual(clean.history.map((e) => e.id));
          planted.history.forEach((entry, i) => {
            if (entry.id === target.id) return;
            expect(entry).toEqual(clean.history[i]);
          });
          const bad = planted.history.find((e) => e.id === target.id)!;
          expect(bad.decodeError).toBe(reason);
          expect(bad.actor).toEqual(UNDECODED);
          // Null beside a reason — the one thing that keeps it from reading as an erasure.
          expect(bad.payload).toBeNull();
          expect(bad.type).toBe('test.happened');

          expect(planted.timeline).toHaveLength(3);
          expect(planted.timeline.find((e) => e.id === target.id)).toMatchObject({
            actor: UNDECODED,
            decodeError: 'actor: not valid JSON',
          });
          // The walks read it rather than ending in an exception, and end where they did.
          expect(planted.cause.chain[0]).toMatchObject({ id: target.id, decodeError: reason });
          expect(planted.cause.terminal).toBe(clean.cause.terminal);
          expect(planted.effects.root!.event.decodeError).toBe(reason);
          expect(planted.call.map((e) => e.id)).toEqual(clean.call.map((e) => e.id));
          expect(planted.call.find((e) => e.id === target.id)!.decodeError).toBe(reason);
        });

        it('the denial log and its summary', async () => {
          const at = '2026-09-01T00:00:00.000Z';
          const { s, dump } = await seeded('connector-vertical', async () => undefined);
          const denial = (id: string, over: Row = {}): Row => ({
            id,
            actor: JSON.stringify(alice),
            permission: 'test:read',
            tenant_id: t1,
            scope_id: s,
            operation: 'test/read',
            impersonation: null,
            invocation_id: null,
            at,
            drained_at: null,
            ...over,
          });
          const healthy = [
            denial(ulid()),
            denial(ulid(), { actor: JSON.stringify({ system: '@test/flow' }), permission: 'test:write' }),
          ];
          const readAll = async () => ({
            rows: await host.admin.listDenials(staff, t1, s),
            summary: await host.admin.summarizeDenials(staff, t1, s),
          });

          await restore(s, dump, { _substrat_denials: healthy });
          const clean = await readAll();
          expect(clean.rows).toHaveLength(2);
          for (const row of clean.rows) expect(row).not.toHaveProperty('decodeError');
          for (const bucket of clean.summary.buckets) expect(bucket).not.toHaveProperty('decodeError');

          const bad = denial(badId(), { actor: '{', impersonation: 'nope' });
          // A key a module CAST rather than declared — reachable from live code, since nothing
          // validates a checked key at runtime. The key is the evidence, so it is kept.
          const badKey = denial(ulid(), { permission: 'Workorder:Read' });
          await restore(s, dump, { _substrat_denials: [bad, badKey, ...healthy] });
          const planted = await readAll();

          expect(planted.rows).toHaveLength(4);
          for (const row of clean.rows) expect(planted.rows.find((r) => r.id === row.id)).toEqual(row);
          const refused = planted.rows.find((r) => r.id === bad.id)!;
          expect(refused.decodeError).toBe('actor: not valid JSON; impersonation: not valid JSON');
          expect(refused.actor).toEqual(UNDECODED);
          // Null beside a reason, never a silent null that reads as "nobody was impersonating".
          expect(refused.impersonation).toBeNull();
          expect(refused.permission).toBe('test:read');
          // The malformed key is listed under the marker, the stored key quoted verbatim.
          const castKey = planted.rows.find((r) => r.id === badKey.id)!;
          expect(castKey.permission).toBe('undecodable:permission');
          expect(castKey.decodeError).toMatch(/^permission: .* \(stored "Workorder:Read"\)$/);
          expect(castKey.actor).toBe(alice);

          // The summary — "the read a console opens first" — keeps both buckets, counted.
          expect(planted.summary.total).toBe(4);
          expect(planted.summary.groupBy).toBe('actor-permission');
          const buckets = planted.summary.groupBy === 'actor-permission' ? planted.summary.buckets : [];
          expect(buckets).toHaveLength(4);
          expect(buckets.find((b) => b.decodeError === 'actor: not valid JSON')).toMatchObject({
            actor: UNDECODED,
            permission: 'test:read',
            count: 1,
          });
          expect(buckets.find((b) => b.permission === 'undecodable:permission')).toMatchObject({
            actor: alice,
            count: 1,
            decodeError: expect.stringContaining('(stored "Workorder:Read")'),
          });
          for (const bucket of clean.summary.buckets) expect(planted.summary.buckets).toContainEqual(bucket);
        });
      });

      describe('the three mappers #1641 left casting (#1643): decoded, or thrown naming the column', () => {
        const at = '2026-09-01T00:00:00.000Z';

        it('dead letters and deliveries: a healthy row reads whole; a broken `attempts` is refused, never typed as valid', async () => {
          const { s, dump } = await seeded('connector-vertical', async (stub) => {
            for (let i = 0; i < 2; i++) await stub.invoke('test/emit-event');
          });
          const [first, second] = rowsOf(dump, '_substrat_outbox').filter((r) => r.type === 'test.happened');
          const delivery = (event: Row, over: Row = {}): Row => ({
            event_id: event!.id,
            consumer_module: '@test/doomed',
            delivered_at: at,
            error: 'gave up',
            attempts: 3,
            next_attempt_at: null,
            invocation_id: null,
            ...over,
          });
          const readAll = async (event: Row) => ({
            letters: (await host.admin.deadLetters(staff, t1, s, {})).entries,
            effects: (await host.admin.eventEffects(staff, t1, s, { eventId: eventId.parse(event.id) })).root!.deliveries,
          });

          // The positive twin: two dead letters, one of them an EXECUTOR's — whose id is not a
          // module id, and which a decode against a bare `moduleId` would have refused.
          await restore(s, dump, {
            _substrat_deliveries: [delivery(first!), delivery(second!, { consumer_module: 'executor:mailer' })],
          });
          const clean = await readAll(second!);
          expect(clean.letters).toHaveLength(2);
          expect(clean.letters.map((l) => l.consumer).sort()).toEqual(['@test/doomed', 'executor:mailer']);
          for (const l of clean.letters) expect(l).not.toHaveProperty('decodeError');
          expect(clean.effects).toMatchObject([{ consumer: 'executor:mailer', state: 'dead', attempts: 3 }]);
          expect(clean.effects[0]).not.toHaveProperty('decodeError');

          // The same rows with one `attempts` that cannot be decoded as a non-negative integer (a
          // negative number, or text). It has no honest empty value, so the read names the column —
          // on both reads, on both adapters.
          for (const attempts of [-1, 'many']) {
            await restore(s, dump, { _substrat_deliveries: [delivery(first!), delivery(second!, { attempts })] });
            await expect(host.admin.deadLetters(staff, t1, s, {})).rejects.toThrow(/DeadLetter — attempts: /);
            await expect(
              host.admin.eventEffects(staff, t1, s, { eventId: eventId.parse(second!.id) }),
            ).rejects.toThrow(/valid EventDelivery — attempts: /);
          }
          // …and the row that is fine is still fine once the bad one is repaired.
          await restore(s, dump, { _substrat_deliveries: [delivery(first!), delivery(second!, { attempts: 2 })] });
          expect((await readAll(second!)).letters.map((l) => l.attempts).sort()).toEqual([2, 3]);
        });

        it('an executor delivery is read whatever id registration let through — the reader matches the writer', async () => {
          // `registerExecutor` accepts any string and both adapters persist `executor:${id}`, so the
          // kernel can itself write an empty id or one with a newline. Refusing those would throw
          // the whole page on a delivery the kernel wrote.
          const { s, dump } = await seeded('connector-vertical', (stub) => stub.invoke('test/emit-event'));
          const [event] = rowsOf(dump, '_substrat_outbox').filter((r) => r.type === 'test.happened');
          const consumers = ['executor:mailer', 'executor:', 'executor:line\nbreak', 'executor:a b/ç'];
          await restore(s, dump, {
            _substrat_deliveries: consumers.map(
              (consumer_module): Row => ({
                event_id: event!.id,
                consumer_module,
                delivered_at: at,
                error: 'gave up',
                attempts: 3,
                next_attempt_at: null,
                invocation_id: null,
              }),
            ),
          });
          const letters = (await host.admin.deadLetters(staff, t1, s, {})).entries;
          expect(letters.map((l) => l.consumer).sort()).toEqual([...consumers].sort());
          const effects = (await host.admin.eventEffects(staff, t1, s, { eventId: eventId.parse(event!.id) })).root!.deliveries;
          expect(effects.map((d) => d.consumer).sort()).toEqual([...consumers].sort());
          for (const row of [...letters, ...effects]) expect(row).not.toHaveProperty('decodeError');
        });

        it('the operation summary: healthy buckets read whole; a broken time is refused naming its column', async () => {
          const { s, dump } = await seeded('connector-vertical', async () => undefined);
          const denial = (over: Row = {}): Row => ({
            id: ulid(),
            actor: JSON.stringify(alice),
            permission: 'test:read',
            tenant_id: t1,
            scope_id: s,
            operation: 'test/read',
            impersonation: null,
            invocation_id: null,
            at,
            drained_at: null,
            ...over,
          });
          const summarize = () => host.admin.summarizeDenials(staff, t1, s, { groupBy: 'operation' });

          await restore(s, dump, {
            _substrat_denials: [denial(), denial(), denial({ operation: 'test/write' }), denial({ operation: null })],
          });
          const clean = await summarize();
          expect(clean.groupBy).toBe('operation');
          expect(clean.buckets).toHaveLength(3);
          const byOp = (op: string | null) => (clean.buckets as { operation: string | null; count: number }[]).find((b) => b.operation === op);
          expect(byOp('test/read')).toMatchObject({ count: 2, firstAt: at, lastAt: at });
          expect(byOp('test/write')).toMatchObject({ count: 1 });
          // The refusal outside any operation is a bucket of its own — and that null is a fact.
          expect(byOp(null)).toMatchObject({ count: 1 });
          for (const b of clean.buckets) expect(b).not.toHaveProperty('decodeError');

          // One denial with an empty time: the bucket it lands in cannot state when it began.
          await restore(s, dump, {
            _substrat_denials: [denial({ operation: 'test/write', at: '' }), denial()],
          });
          await expect(summarize()).rejects.toThrow(/DenialOperationBucket — first_at: /);
        });
      });

      describe('executed rows: the bad event is dead-lettered, and the one behind it runs', () => {
        it('consumer delivery', async () => {
          const { s, dump } = await seeded('flow-vertical', (stub) => stub.invoke('flow/produce'));
          const step1 = rowsOf(dump, '_substrat_outbox').find((r) => r.type === 'flow.step1')!;
          const healthy = { ...step1, id: ulid() };
          const deliveredIds = async () => {
            const stub = await host.getScope(alice, t1, s);
            // Any invoke drains the scope's consumers in its tail.
            await stub.invoke('flow/produce');
            return {
              log: (await stub.invoke<{ event_id: string }[]>('flow/log')).map((r) => r.event_id),
              deliveries: await stub.invoke<{ event_id: string; error: string | null }[]>('flow/deliveries'),
            };
          };
          // Undelivered, the both of them: no deliveries and no consumer-side rows.
          const fresh = { _substrat_deliveries: [], flow_log: [] };

          await restore(s, dump, { ...fresh, _substrat_outbox: [healthy] });
          const clean = await deliveredIds();
          expect(clean.log).toContain(healthy.id);
          expect(clean.deliveries.every((d) => d.error === null)).toBe(true);

          await restore(s, dump, { ...fresh, _substrat_outbox: [{ ...step1, id: badId(), actor: '{' }, healthy] });
          const planted = await deliveredIds();
          // The event BEHIND the bad one is delivered — the handler ran on it — and the bad
          // one never reached the handler at all.
          expect(planted.log).toContain(healthy.id);
          expect(planted.log).not.toContain(badId());
          const dead = planted.deliveries.find((d) => d.event_id === badId())!;
          expect(dead.error).toMatch(/cannot be decoded — actor: not valid JSON/);
          expect(planted.deliveries.find((d) => d.event_id === healthy.id)!.error).toBeNull();
          // …and it is a dead letter like any other, readable where operators look.
          const letters = await host.admin.deadLetters(staff, t1, s, {});
          expect(letters.entries.find((d) => d.eventId === badId())).toMatchObject({ consumer: '@test/flow' });
        });

        it('executor dispatch', async () => {
          const tag = `after-bad-${ulid()}`;
          const { s, dump } = await seeded('connector-vertical', (stub) =>
            stub.invoke('connector/request-effect', { tag: `seed-${ulid()}` }),
          );
          const template = rowsOf(dump, '_substrat_outbox').find((r) => r.type === 'effect.requested')!;
          const healthy = { ...template, id: ulid(), payload: JSON.stringify({ tag }) };
          const fresh = { _substrat_deliveries: [] };

          // The positive twin: one healthy event, delivered, nothing dead.
          await restore(s, dump, { ...fresh, _substrat_outbox: [healthy] });
          const cleanReport = await host.drainDue(t1, s);
          expect(cleanReport).toMatchObject({ attempted: 1, delivered: 1, deadLettered: 0 });
          expect(effected).toContain(tag);

          const next = `after-bad-${ulid()}`;
          const behind = { ...template, id: ulid(), payload: JSON.stringify({ tag: next }) };
          await restore(s, dump, {
            ...fresh,
            _substrat_outbox: [{ ...template, id: badId(), payload: 'not json at all' }, behind],
          });
          const report = await host.drainDue(t1, s);
          // Both attempted; the bad one dead at once — `flaky-effector` allows five attempts,
          // and a decode that failed once can never succeed.
          expect(report).toMatchObject({ attempted: 2, delivered: 1, deadLettered: 1, retrying: 0 });
          expect(effected).toContain(next);
          const dead = (await host.admin.deadLetters(staff, t1, s, {})).entries.find((d) => d.eventId === badId())!;
          expect(dead).toMatchObject({ consumer: 'executor:flaky-effector', attempts: 1 });
          expect(dead.error).toMatch(/cannot be decoded — payload: not valid JSON/);
          // Terminal: the next pass does not attempt it again.
          expect(await host.drainDue(t1, s)).toMatchObject({ attempted: 0 });
        });

        it('the Tier-2 read steps over it, ships nothing built from stand-ins, and says so', async () => {
          const { s, dump } = await seeded('connector-vertical', async (stub) => {
            await stub.invoke('test/emit-event');
            await stub.invoke('test/emit-event');
          });
          const rows = rowsOf(dump, '_substrat_outbox');
          const events = rows.filter((r) => r.type === 'test.happened');

          // The positive twin: a clean read carries no `skipped` at all.
          await restore(s, dump, { _substrat_outbox: rows });
          const clean = await host.admin.readUndrainedEvents(staff, t1, s, 200);
          expect(clean.map((e) => e.id)).toEqual(expect.arrayContaining(events.map((e) => e.id)));
          expect(clean.skipped).toBeUndefined();

          const bad = { ...events[0]!, id: badId(), actor: '{' };
          await restore(s, dump, { _substrat_outbox: [bad, ...rows] });
          const read = await host.admin.readUndrainedEvents(staff, t1, s, 200);
          // Every healthy row, exactly as the clean read had it; the bad one nowhere in it.
          expect(read.map((e) => e.id)).toEqual(clean.map((e) => e.id));
          expect([...read]).toEqual([...clean]);
          expect(read.skipped).toEqual({ count: 1, eventIds: [bad.id] });

          // The cost of the skip, pinned: it is never stamped, so it is still undrained — and
          // still reported — once everything behind it has shipped. The lake never has it.
          await host.admin.markEventsDrained(staff, t1, s, read.map((e) => e.id));
          const after = await host.admin.readUndrainedEvents(staff, t1, s, 200);
          expect(after).toHaveLength(0);
          expect(after.skipped).toEqual({ count: 1, eventIds: [bad.id] });
        });

        // #1641 review. Two shapes the first cut let through: an optional column stored as
        // `''` was tested for truthiness and read as ABSENT, skipping validation; and the
        // drain's lifted columns were copied onto a validated envelope unparsed. Both are
        // values the published schema refuses, and both must be contained like any other.
        it('an empty optional column, or a corrupt lifted one, is contained too', async () => {
          const tag = `behind-${ulid()}`;
          const { s, dump } = await seeded('connector-vertical', (stub) =>
            stub.invoke('connector/request-effect', { tag: `seed-${ulid()}` }),
          );
          const template = rowsOf(dump, '_substrat_outbox').find((r) => r.type === 'effect.requested')!;
          const behind = { ...template, id: ulid(), payload: JSON.stringify({ tag }) };
          const planted = [
            // Envelope columns — every path: delivery, dispatch and the drain.
            { ...template, id: badId(0), impersonation: '' },
            { ...template, id: badId(1), authorization: '' },
            // Lifted columns — the drain's alone.
            { ...template, id: badId(2), version: '' },
            { ...template, id: badId(3), caused_by: 'not-an-event-id' },
          ];
          await restore(s, dump, { _substrat_deliveries: [], _substrat_outbox: [...planted, behind] });

          // The drain: none of the four ships; the event behind them does; all four counted.
          const read = await host.admin.readUndrainedEvents(staff, t1, s, 200);
          expect(read.map((e) => e.id)).toEqual([behind.id]);
          expect(read.skipped).toEqual({ count: 4, eventIds: planted.map((r) => r.id) });

          // Dispatch: the two envelope-broken rows are dead at once and never handled; the
          // lifted columns are not part of an executor's event, so those two deliver as before.
          const report = await host.drainDue(t1, s);
          expect(report).toMatchObject({ attempted: 5, delivered: 3, deadLettered: 2 });
          expect(effected).toContain(tag);
          const dead = (await host.admin.deadLetters(staff, t1, s, {})).entries.map((d) => d.eventId).sort();
          expect(dead).toEqual([badId(0), badId(1)]);
        });

        it('the Tier-2 read is bounded: past limit × 10 bad rows in a row, a pass ships nothing', async () => {
          const { s, dump } = await seeded('connector-vertical', (stub) => stub.invoke('test/emit-event'));
          const rows = rowsOf(dump, '_substrat_outbox');
          const event = rows.find((r) => r.type === 'test.happened')!;
          const others = rows.filter((r) => r !== event);
          const bad = (n: number) => Array.from({ length: n }, (_, i) => ({ ...event, id: badId(i), payload: '{' }));
          // Already-drained, so the only undrained rows are the planted ones and `event`.
          const drainedOthers = others.map((r) => ({ ...r, drained_at: '2026-09-01T00:00:00.000Z' }));

          // One under the bound (limit 1 → ten rows looked at): the healthy row still ships.
          await restore(s, dump, { _substrat_outbox: [...bad(9), event, ...drainedOthers] });
          const under = await host.admin.readUndrainedEvents(staff, t1, s, 1);
          expect(under.map((e) => e.id)).toEqual([event.id]);
          expect(under.skipped?.count).toBe(9);

          // At the bound: nothing ships, this pass or the next — the known limit. A spine
          // this broken is a restore to repair; the count is what makes it visible.
          await restore(s, dump, { _substrat_outbox: [...bad(10), event, ...drainedOthers] });
          for (let pass = 0; pass < 2; pass++) {
            const stalled = await host.admin.readUndrainedEvents(staff, t1, s, 1);
            expect(stalled).toHaveLength(0);
            expect(stalled.skipped?.count).toBe(10);
          }
          // A larger budget reaches past it.
          const wider = await host.admin.readUndrainedEvents(staff, t1, s, 2);
          expect(wider.map((e) => e.id)).toEqual([event.id]);
          // So does a read started past them (#4479), which says where it started.
          const stepped = await host.admin.readUndrainedEvents(staff, t1, s, 1, { offset: 10 });
          expect(stepped.map((e) => e.id)).toEqual([event.id]);
          expect(stepped.offset).toBe(10);
          expect(stepped.skipped).toBeUndefined();
        });
      });
    });

    it('an attributed host records who the actor acted for, and only on its own rows (#977)', async () => {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'attribution', name: 'Attribution' });
      const person = principalId.parse(ulid());
      const impersonator = platformActorId.parse(ulid());
      const viewed = host.attributed!({ principal: person, tenantId: t }).admin;
      const impersonated = host.attributed!({
        principal: person,
        tenantId: t,
        impersonation: { session: 'imp-977', by: impersonator } as never,
      }).admin;
      // Interleaved on purpose: a view is not a mode the host is switched into.
      await Promise.all([
        viewed.grantEntitlement(staff, t, 'attr-a'),
        host.admin.grantEntitlement(staff, t, 'attr-b'),
        impersonated.grantEntitlement(staff, t, 'attr-c'),
      ]);
      const rows = await host.admin.auditLog(staff, { tenantId: t });
      const byKey = (key: string) =>
        rows.find((r) => r.action === 'grantEntitlement' && JSON.stringify(r.after ?? '').includes(key));
      // The actor stays the credential that executed; the person is beside it.
      expect(byKey('attr-a')?.actor).toBe(staff);
      expect(byKey('attr-a')?.onBehalfOf).toEqual({ principal: person, tenantId: t });
      expect(byKey('attr-b')?.onBehalfOf ?? null).toBeNull();
      expect(byKey('attr-c')?.onBehalfOf).toEqual({
        principal: person,
        tenantId: t,
        impersonation: { session: 'imp-977', by: impersonator },
      });
      // The view reads the same log the host does.
      expect((await viewed.auditLog(staff, { tenantId: t })).length).toBe(rows.length);

      // A HOST-level write is attributed too, not only the `admin` surface: the dashboard's
      // provisioning, restore and snapshot routes reach the host directly.
      const sc = scopeId.parse(ulid());
      await host.attributed!({ principal: person, tenantId: t }).provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });
      const provisioned = (await host.admin.auditLog(staff, { tenantId: t })).find(
        (r) => r.action === 'provisionScope' && r.scopeId === sc,
      );
      expect(provisioned?.onBehalfOf).toEqual({ principal: person, tenantId: t });
    });

    it('an attributed host names the person on its access rows too, co-located and delegated (#2860)', async () => {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: 'access-attribution', name: 'Access attribution' });
      await host.admin.registerIdentityPool(staff, { provider: 'oidc:access-attribution', topology: 'central', tenantId: null });
      const person = principalId.parse(ulid());
      const impersonator = platformActorId.parse(ulid());
      // Impersonated, so the K-42 stamp is held to the round trip too, as the admin log's twin is.
      const onBehalfOf = { principal: person, tenantId: t, impersonation: { session: 'imp-2860', by: impersonator } };
      const sc = scopeId.parse(ulid());
      const delegated = { method: 'readScopeTable', tenantId: t, scopeId: sc, params: null, resultCount: 0 } as const;
      const viewed = host.attributed!(onBehalfOf as never).admin;
      await viewed.getTenant(staff, t);
      await viewed.recordDelegatedRead(staff, delegated);
      // The one access row the control plane writes on the host's behalf rather than through
      // its own `recordAccess` (the hosted directory's identity read).
      await viewed.listIdentityMemberships(staff, 'oidc:access-attribution', `ext-${t}`);
      await host.admin.getTenant(staff, t);
      await host.admin.recordDelegatedRead(staff, delegated);
      const rows = (await host.admin.accessLog(staff, { tenantId: t }))
        .filter((r) => r.method === 'getTenant' || r.method === 'readScopeTable');
      expect(rows.map((r) => [r.method, r.onBehalfOf ?? null])).toEqual([
        ['getTenant', onBehalfOf],
        ['readScopeTable', onBehalfOf],
        ['getTenant', null],
        ['readScopeTable', null],
      ]);
      const memberships = (await host.admin.accessLog(staff, { method: 'listIdentityMemberships' }))
        .filter((r) => r.method === 'listIdentityMemberships' && r.onBehalfOf?.principal === person);
      expect(memberships.map((r) => r.onBehalfOf)).toEqual([onBehalfOf]);
    });

    it('isolates scope storage: a write in one scope is invisible in another', async () => {
      const stub1 = await host.getScope(alice, t1, s1);
      const stub2 = await host.getScope(alice, t2, s2);
      await stub1.invoke('test/write-marker', { v: 'only-in-s1' });
      await expect(stub2.invoke('test/read-markers')).resolves.toEqual([]);
      await expect(stub1.invoke('test/read-markers')).resolves.toEqual(['only-in-s1']);
    });

    it('rejects unknown operations', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke('test/does-not-exist')).rejects.toThrow(/unknown operation/);
    });

    it('rolls back the entire operation when the handler throws (K-4)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('test/atomic-init');
      await expect(stub.invoke('test/atomic-fail')).rejects.toThrow('boom');
      // Neither the write NOR its emitted event survive — one transaction.
      await expect(stub.invoke('test/atomic-read')).resolves.toEqual({ rows: 0, events: 0 });
    });

    it('applies module migrations lazily and journals them per (module, version)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const journal = await stub.invoke<{ module_id: string; version: string }[]>(
        'testmod/read-journal',
      );
      expect(journal).toContainEqual({ module_id: '@test/mod', version: '0001-init' });
      // Idempotent: another wake applies nothing twice.
      const again = await host.getScope(alice, t1, s1);
      const journal2 = await again.invoke<{ module_id: string; version: string }[]>(
        'testmod/read-journal',
      );
      expect(journal2.filter((r) => r.module_id === '@test/mod')).toHaveLength(1);
    });

    it('drains events at-least-once, and a re-mark cannot rewrite when they shipped (#1334)', async () => {
      // Tier 2 (master-plan §5.3) is fed exclusively by this stream, and
      // `drained_at` has been on the outbox since it shipped with nothing writing
      // it. These two verbs are what a drain is built from.
      //
      // Its OWN scope, not the shared `s1`. A drain read is "everything undrained,
      // up to a limit", so every event any earlier test left behind is part of this
      // test's input — and the closing assertion, that exactly one event is
      // undrained after a new emit, is only true while that backlog stays under the
      // page size. Nothing about this test's subject needs the shared fixture, and
      // depending on how full it is makes the failure arrive later, in someone
      // else's PR.
      const sDrain = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t1,
        scopeId: sDrain,
        jurisdiction: 'eu',
        vertical: 'connector-vertical',
      });
      await host.admin.activateScope(staff, t1, sDrain);

      const stub = await host.getScope(alice, t1, sDrain);
      const subject = ulid();
      await stub.invoke('test/emit-event');
      await stub.invoke('test/emit-event', { subject });

      const first = await host.admin.readUndrainedEvents(staff, t1, sDrain, 200);
      expect(first.length).toBeGreaterThanOrEqual(2);
      // Oldest first and stable — a drain resumes where it stopped rather than
      // re-reading from the top.
      expect([...first].sort((a, b) => (a.id < b.id ? -1 : 1)).map((e) => e.id)).toEqual(first.map((e) => e.id));
      // The dimensions the lake exists to carry ride along: the emitting operation
      // and the version, which #1250 deliberately keeps OFF the envelope.
      const emitted = first.find((e) => e.type === 'test.happened')!;
      expect(emitted.operation).toBe('test/emit-event');
      expect('version' in emitted).toBe(true);
      // And the erasure key rides along, so a shred can still reach the copy that
      // left the scope. Absent on an event with no data subject — the key is a
      // fact about the event, not a field the drain invents.
      expect(first.find((e) => e.subjectId === subject)).toBeDefined();

      // Reading does NOT mark: a sink that fails must leave the events replayable,
      // which is the whole reason read and mark are separate verbs.
      const again = await host.admin.readUndrainedEvents(staff, t1, sDrain, 200);
      expect(again.map((e) => e.id)).toEqual(first.map((e) => e.id));

      const marked = await host.admin.markEventsDrained(staff, t1, sDrain, first.map((e) => e.id));
      expect(marked).toBe(first.length);
      const afterMark = await host.admin.readUndrainedEvents(staff, t1, sDrain, 200);
      expect(afterMark.map((e) => e.id)).not.toEqual(expect.arrayContaining(first.map((e) => e.id)));

      // K-24's rule one tier down: domain payloads leaving the platform are an
      // EGRESS, so the admin log carries a receipt naming who declared it and how
      // many rows it covered. Without one there is no durable record of who shipped
      // a customer's events off the platform.
      const receipt = (await host.admin.auditLog(staff, { tenantId: t1 })).find(
        (r) => r.action === 'drainEvents' && r.scopeId === sDrain,
      );
      expect(receipt?.actor).toBe(staff);
      expect((receipt?.after as { drained: number }).drained).toBe(first.length);

      // Marking is idempotent, and a replayed batch must not move an earlier
      // drain's timestamp forward — a lake row's "when did this ship" would
      // otherwise drift every time a retry passed over it.
      await expect(
        host.admin.markEventsDrained(staff, t1, sDrain, first.map((e) => e.id)),
      ).resolves.toBe(0);

      // …and the re-mark writes NO second receipt. An admin log that grows a row
      // per retry claims egresses that never happened, which is worse than silence:
      // the log is the evidence, and inflated evidence is not evidence.
      const receipts = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
        (r) => r.action === 'drainEvents' && r.scopeId === sDrain,
      );
      expect(receipts).toHaveLength(1);

      // A new event after the drain is picked up; the drained ones are not.
      await stub.invoke('test/emit-event');
      const next = await host.admin.readUndrainedEvents(staff, t1, sDrain, 200);
      expect(next.length).toBe(1);
      expect(first.map((e) => e.id)).not.toContain(next[0]!.id);

      // REDRAIN (#1334) — the stamp's inverse, and the rebuild path for a dropped lake table.
      // Deterministic rather than timed: one mark call stamps every row with ONE instant (the
      // receipt names it), so the boundary can be probed exactly instead of by sleeping.
      const stampedAt = (receipt!.after as { drainedAt: string }).drainedAt;
      // STRICTLY before. At exactly the stamp instant nothing reopens — a row stamped at the
      // rebuild instant went to the new table, and reopening it would write it there twice.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, { drainedBefore: stampedAt }),
      ).resolves.toBe(0);
      const justAfter = new Date(Date.parse(stampedAt) + 1).toISOString();
      // COUNT ONLY (#1545) — the same window asked read-only, which is what a dry run needs
      // and what nothing could answer before: the verb only ever reopened, so a caller could
      // learn the number by changing the rows or not at all.
      const redrainRows = async () =>
        (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
          (r) => r.action === 'redrainEvents' && r.scopeId === sDrain,
        ).length;
      const receiptsBefore = await redrainRows();
      const undrainedBefore = await host.admin.readUndrainedEvents(staff, t1, sDrain, 200);
      // Strictly before, on the same boundary the reopen holds: a count that included the
      // instant would rehearse a different window from the one the real run touches.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, { drainedBefore: stampedAt, countOnly: true }),
      ).resolves.toBe(0);
      // Asked TWICE on purpose: a "count" that reopened its own window would answer
      // differently the second time, which is the one failure a rehearsal must not have.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, { drainedBefore: justAfter, countOnly: true }),
      ).resolves.toBe(first.length);
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, { drainedBefore: justAfter, countOnly: true }),
      ).resolves.toBe(first.length);
      // …and it moved nothing: the stamped rows are still stamped, so the drain has exactly
      // the same work in front of it as before the count.
      expect((await host.admin.readUndrainedEvents(staff, t1, sDrain, 200)).map((e) => e.id)).toEqual(
        undrainedBefore.map((e) => e.id),
      );
      // …and wrote no receipt. The intent row exists because a reopen that crashed before
      // its outcome row would leave a second egress with no trace; a count egresses nothing,
      // and a row claiming a redrain on a scope that was only counted is a false statement
      // in the one log that is evidence.
      expect(await redrainRows()).toBe(receiptsBefore);
      // It is still a READ, and K-24 takes all reads rather than a chosen subset — so the
      // access log carries a row per count, naming the window and the number it found.
      // "Nobody can tell who counted every tenant's outbox" is the hole that would be.
      const counts = (await host.admin.accessLog(staff, { tenantId: t1, method: 'redrainEvents' })).filter(
        (r) => r.scopeId === sDrain,
      );
      expect(counts).toHaveLength(3);
      expect(counts.map((r) => r.resultCount)).toEqual(
        expect.arrayContaining([0, first.length]),
      );
      // The future refusal is the verb's, not the reopen's alone — the window rule is
      // checked before the two branches part.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, {
          drainedBefore: new Date(Date.now() + 60_000).toISOString(),
          countOnly: true,
        }),
      ).rejects.toThrow(/future/);
      // K-3 holds for the count as for the reopen: a foreign pair is refused, never answered
      // 0 — "nothing to reopen" would read as a finished rehearsal of a scope never touched.
      await expect(
        host.admin.redrainEvents(staff, t2, sDrain, { drainedBefore: justAfter, countOnly: true }),
      ).rejects.toThrow(/unknown scope/);
      // The number the count gave IS the number the reopen changes — the property that makes
      // a dry run a rehearsal rather than a second, differently-shaped question.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, { drainedBefore: justAfter }),
      ).resolves.toBe(first.length);
      // The reopened rows come back through the ordinary read, unchanged — nothing about the
      // event moves except that it may leave again.
      const reopened = await host.admin.readUndrainedEvents(staff, t1, sDrain, 200);
      expect(reopened.map((e) => e.id)).toEqual(expect.arrayContaining(first.map((e) => e.id)));
      const again1 = reopened.find((e) => e.id === first[0]!.id)!;
      expect(again1).toEqual(first[0]);
      // A second egress of the same payloads is evidence on K-24's rule — and the receipt is
      // written in two halves, because the mutation and the row are separate writes: the
      // INTENT goes down before anything is reopened, so a crash in between cannot leave a
      // reopen with no trace (the retry could not repair it — the stamps are already clear,
      // so it would return 0 and record nothing). The OUTCOME follows only when something
      // moved, so a re-run over an already reopened window claims nothing.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, { drainedBefore: justAfter }),
      ).resolves.toBe(0);
      const redrains = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
        (r) => r.action === 'redrainEvents' && r.scopeId === sDrain,
      );
      const intents = redrains.filter((r) => (r.after as { intent?: string }).intent === 'redrain');
      const outcomes = redrains.filter((r) => (r.after as { intent?: string }).intent !== 'redrain');
      // Three calls above, each on the record before it touched anything.
      expect(intents).toHaveLength(3);
      // …and exactly one of them reopened rows.
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]!.after).toEqual({ redrained: first.length, drainedBefore: justAfter });
      // The instant is the guard, so no instant is not "everything".
      await expect(host.admin.redrainEvents(staff, t1, sDrain, {} as never)).rejects.toThrow();
      // …and neither is an instant in the future. Enforced at the HostAdmin boundary rather
      // than at the control-plane route alone: this verb is public, so the fleet script and
      // any other in-process caller reach the adapters without passing that door. A future
      // cutoff clears the stamps on rows the drain shipped AFTER the rebuild, which is the
      // double-write the required instant exists to prevent.
      await expect(
        host.admin.redrainEvents(staff, t1, sDrain, {
          drainedBefore: new Date(Date.now() + 60_000).toISOString(),
        }),
      ).rejects.toThrow(/future/);
      // And K-3 holds here as on the stamp: another tenant's pair is refused, never answered 0,
      // since "nothing to reopen" would read as a successful rebuild of a scope it never touched.
      await expect(
        host.admin.redrainEvents(staff, t2, sDrain, { drainedBefore: justAfter }),
      ).rejects.toThrow(/unknown scope/);

      // An empty mark is a no-op, not an error — a drain with nothing to ship.
      await expect(host.admin.markEventsDrained(staff, t1, sDrain, [])).resolves.toBe(0);
      // But "nothing to mark" and "you may not address this scope" stay different
      // answers. The empty batch must not become a shortcut past K-3: a mismatched
      // pair that quietly returns 0 makes a caller's typo read as a successful drain.
      await expect(host.admin.markEventsDrained(staff, t2, sDrain, [])).rejects.toThrow(
        /unknown scope/,
      );
      await expect(
        host.admin.markEventsDrained(staff, t1, scopeId.parse(ulid()), []),
      ).rejects.toThrow(/unknown scope/);
    });

    it('prunes a drained row nothing here still needs, and a walk resumed below it refuses (#1334)', async () => {
      // Its own scope, for the drain test's reason: every row in it is this test's input.
      const sPrune = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sPrune, jurisdiction: 'eu', vertical: 'connector-vertical' });
      await host.admin.activateScope(staff, t1, sPrune);
      const stub = await host.getScope(alice, t1, sPrune);
      const walk = async (page: ScopeWalkPage = {}) =>
        (await stub.invoke<Page<ScopeTimelineEntry>>('test/scope-timeline', { limit: 100, ...page })).entries.map((e) => e.id);
      const about = (entityId: string, entityType?: string) =>
        stub.invoke('test/emit-about', { entityId, ...(entityType ? { entityType } : {}) });

      // One row per case, each but the newest-of-entity case given a newer sibling about the same entity.
      await stub.invoke('connector/request-effect', { tag: 'ok-prune' }); // delivered: goes
      await stub.invoke('connector/request-effect', { tag: 'poison-prune' }); // retrying: kept
      await host.drainDue(t1, sPrune);
      await about('ok-prune', 'effect');
      await about('poison-prune', 'effect');
      await about('pair'); // no subscriber, superseded: goes
      await about('pair');
      await about('late'); // never drained: kept
      await about('late');
      const [ok, poison, okNewest, poisonNewest, pairOld, pairNewest, lateOld, lateNewest] = await walk();
      const drained = [ok!, poison!, okNewest!, poisonNewest!, pairOld!, pairNewest!, lateNewest!];
      expect(await host.admin.markEventsDrained(staff, t1, sPrune, drained)).toBe(drained.length);
      const stampedAt = (
        (await host.admin.auditLog(staff, { tenantId: t1 })).find((r) => r.action === 'drainEvents' && r.scopeId === sPrune)!
          .after as { drainedAt: string }
      ).drainedAt;
      const prune = (drainedBefore: string) => host.admin.pruneDrainedEvents!(staff, t1, sPrune, { drainedBefore, limit: 100 });

      // Inside retention (strictly before the stamp) nothing goes.
      await expect(prune(stampedAt)).resolves.toBe(0);
      await expect(prune(new Date(Date.now() + 60_000).toISOString())).rejects.toThrow(/future/);
      // A horizon in the future is refused, so let the clock pass the stamp first (a millisecond).
      const justAfter = new Date(Date.parse(stampedAt) + 1).toISOString();
      while (Date.now() <= Date.parse(justAfter)) await new Promise((r) => setTimeout(r, 1));
      await expect(prune(justAfter)).resolves.toBe(2);
      const kept = [poison, okNewest, poisonNewest, pairNewest, lateOld, lateNewest];
      expect(await walk()).toEqual(kept);
      // A walk that began after the prune pages through the rows still kept below the floor, in
      // pages small enough that its cursor sits under it; both scope walks.
      for (const op of ['test/scope-timeline', 'test/scope-history']) {
        const paged: string[] = [];
        let cursor: string | null = null;
        for (let guard = 0; guard < 10; guard++) {
          const page: Page<ScopeTimelineEntry> = await stub.invoke(op, { limit: 2, ...(cursor ? { cursor } : {}) });
          paged.push(...page.entries.map((e) => e.id));
          cursor = page.nextCursor;
          if (cursor === null) break;
        }
        expect(paged).toEqual(kept);
      }
      // The delivered row's journal went with it; the retrying one's stays.
      const deliveries = await host.admin.readScopeTable(staff, t1, sPrune, { table: '_substrat_deliveries', limit: 50, offset: 0 });
      const journaled = deliveries.rows.map((r) => r[deliveries.columns.indexOf('event_id')]);
      expect(journaled).not.toContain(ok);
      expect(journaled).toContain(poison);
      const receipt = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
        (r) => r.action === 'pruneEvents' && r.scopeId === sPrune,
      );
      expect(receipt.map((r) => (r.after as { pruned: number }).pruned)).toEqual([2]);

      // A mirror holding a watermark below what went is told to resync; one above it resumes.
      await expect(walk({ cursor: ok })).rejects.toThrow(/resync from the start/);
      expect(await walk({ cursor: pairOld })).toEqual([pairNewest, lateOld, lateNewest]);

      // The floor travels in the dump with the outbox it describes, so a restore still refuses
      // below it; a dump from before the table restores cleanly with no floor, and refuses nothing.
      const dump = await host.admin.exportScope(staff, t1, sPrune);
      await host.restoreScope(staff, t1, sPrune, dump);
      await expect(walk({ cursor: ok })).rejects.toThrow(/resync from the start/);
      await host.restoreScope(staff, t1, sPrune, {
        ...dump,
        tables: dump.tables.filter((t) => t.name !== '_substrat_outbox_pruned'),
      });
      expect(await walk({ cursor: ok })).toEqual(kept);
    });

    it('stamps and reopens more events than a Durable Object binds parameters (#1776)', async () => {
      // A DO's SQLite refuses the 101st bound parameter (#1741), and the drain batch is 200
      // by default. A statement binding one `?` per event id therefore failed every default
      // drain of a busy scope on the hosted host, while node, which allows far more, stayed
      // green. Its own scope, so the counts below are this test's events and nothing else.
      const sBig = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sBig, vertical: 'connector-vertical' });
      await host.admin.activateScope(staff, t1, sBig);
      const stub = await host.getScope(alice, t1, sBig);
      await stub.invoke('test/emit-burst', { entityId: ulid(), count: 350 });

      const pending = await host.admin.readUndrainedEvents(staff, t1, sBig, 1000);
      expect(pending).toHaveLength(350);
      const ids = pending.map((e) => e.id);
      // 150: past the limit. Then 200, the default batch, overlapping the first so the
      // count has to tell a stamped row from an unstamped one inside one oversized list.
      await expect(host.admin.markEventsDrained(staff, t1, sBig, ids.slice(0, 150))).resolves.toBe(150);
      // The two batches must carry different instants for the reopen below to tell them apart.
      const firstMarked = Date.now();
      while (Date.now() <= firstMarked + 1) await new Promise((r) => setTimeout(r, 1));
      await expect(host.admin.markEventsDrained(staff, t1, sBig, ids.slice(100, 350))).resolves.toBe(200);
      await expect(host.admin.readUndrainedEvents(staff, t1, sBig, 1000)).resolves.toHaveLength(0);
      const stamps = (await host.admin.auditLog(staff, { tenantId: t1 }))
        .filter((r) => r.action === 'drainEvents' && r.scopeId === sBig)
        .map((r) => r.after as { drained: number; requested: number; drainedAt: string })
        .sort((a, b) => (a.drainedAt < b.drainedAt ? -1 : 1));
      expect(stamps.map((s) => [s.drained, s.requested])).toEqual([[150, 150], [200, 250]]);

      // The reopen, past the limit the same way. Just after the FIRST instant it reopens exactly
      // the first 150, which is what shows the overlap kept its first stamp: a stamp that
      // re-marked rows 100–149 would have moved them out of this window.
      const justAfter = (at: string) => new Date(Date.parse(at) + 1).toISOString();
      await expect(
        host.admin.redrainEvents(staff, t1, sBig, { drainedBefore: justAfter(stamps[0]!.drainedAt) }),
      ).resolves.toBe(150);
      expect((await host.admin.readUndrainedEvents(staff, t1, sBig, 1000)).map((e) => e.id)).toEqual(ids.slice(0, 150));
      await expect(
        host.admin.redrainEvents(staff, t1, sBig, { drainedBefore: justAfter(stamps[1]!.drainedAt) }),
      ).resolves.toBe(200);
      expect((await host.admin.readUndrainedEvents(staff, t1, sBig, 1000)).map((e) => e.id)).toEqual(ids);
    });

    it('facets the outbox, and keeps an ERASED payload out of the null bucket (#1239)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const subject = ulid();
      // Three events: two whose payload carries `secret` — both classed pseudonymous,
      // since they name a subject — and one that never had it.
      await stub.invoke('test/emit-event', { subject, secret: 'kept' });
      await stub.invoke('test/emit-event', { subject: ulid(), secret: 'kept' });
      await stub.invoke('test/emit-event');

      const byType = await host.admin.facetEvents(staff, t1, s1, { groupBy: { kind: 'type' } });
      const happened = byType.buckets.find((b) => b.value === 'test.happened')!;
      expect(happened.count).toBeGreaterThanOrEqual(3);
      // An envelope grouping cannot be erased, so the count is structurally zero.
      expect(byType.erased).toBe(0);

      const before = await host.admin.facetEvents(staff, t1, s1, {
        groupBy: { kind: 'payload', field: 'secret' },
        type: 'test.happened',
      });
      expect(before.erased).toBe(0);
      // #1762: a classified event is withheld from a payload grouping, so the two
      // `kept` events are counted apart rather than bucketed.
      expect(before.buckets.find((b) => b.value === 'kept')).toBeUndefined();
      expect(before.withheldPersonal).toBeGreaterThanOrEqual(2);
      // The event that never carried the field is a genuine null bucket — an
      // absence in the data, which is a different fact from an erasure.
      expect(before.buckets.find((b) => b.value === null)!.count).toBeGreaterThanOrEqual(1);

      // Now erase one subject: the shred keeps the row and drops the payload.
      await host.admin.shredSubject(staff, t1, s1, dataSubjectId.parse(subject));

      const after = await host.admin.facetEvents(staff, t1, s1, {
        groupBy: { kind: 'payload', field: 'secret' },
        type: 'test.happened',
      });
      // THE RULE: the erased event is counted apart, and did NOT join the null
      // bucket. Folding it in would show a reader a clean distribution with no
      // hint that part of the history was redacted. It moves from withheld to
      // erased — counted once, in the one place that says what happened to it.
      expect(after.erased).toBe(1);
      expect(after.withheldPersonal).toBe(before.withheldPersonal - 1);
      expect(after.buckets.find((b) => b.value === null)?.count ?? 0).toBe(
        before.buckets.find((b) => b.value === null)!.count,
      );
      // And the denominator still counts it: the event happened, whatever it said.
      expect(after.total).toBe(before.total);
      expect(after.truncated).toBe(false);
      expect(after.buckets.reduce((n, b) => n + b.count, 0) + after.erased + after.withheldPersonal).toBe(after.total);
    });

    it('withholds personal-data events from a payload grouping, and only there (#1762)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const shredded = ulid();
      // One payload field under every class. Grouped by it, only the `none` events may
      // produce buckets: a bucket per address is a search for a person.
      await stub.invoke('test/emit-classified', { pii: 'none', email: 'ops@acme.test' });
      await stub.invoke('test/emit-classified', { pii: 'none', email: 'ops@acme.test' });
      await stub.invoke('test/emit-classified', { pii: 'pseudonymous', email: 'anna@acme.test' });
      await stub.invoke('test/emit-classified', { pii: 'pseudonymous', email: 'anna@acme.test' });
      await stub.invoke('test/emit-classified', { pii: 'direct', email: 'bo@acme.test' });
      await stub.invoke('test/emit-classified', { pii: 'direct', email: 'cy@acme.test', subject: shredded });
      await host.admin.shredSubject(staff, t1, s1, dataSubjectId.parse(shredded));

      const byEmail = await host.admin.facetEvents(staff, t1, s1, {
        groupBy: { kind: 'payload', field: 'email' },
        type: 'test.classified',
      });
      expect(byEmail.buckets.map((b) => [b.value, b.count])).toEqual([['ops@acme.test', 2]]);
      // Three classified events still carry their payload; the fourth was shredded and
      // is counted as erased, not twice.
      expect(byEmail.withheldPersonal).toBe(3);
      expect(byEmail.erased).toBe(1);
      expect(byEmail.total).toBe(6);
      expect(byEmail.buckets.reduce((n, b) => n + b.count, 0) + byEmail.erased + byEmail.withheldPersonal).toBe(
        byEmail.total,
      );
      // The access row says what the read held back, on this co-located branch as on the
      // delegated one — `delegatedReadParams.facetEvents` is the one projection.
      const rows = (await host.admin.accessLog(staff, { method: 'facetEvents' }))
        .filter((e) => e.scopeId === s1)
        .map((e) => (typeof e.params === 'string' ? JSON.parse(e.params) : e.params) as Record<string, unknown>)
        .filter((p) => (p.groupBy as { field?: string } | undefined)?.field === 'email');
      expect(rows.at(-1)).toMatchObject({ withheldPersonal: 3 });
      expect(rows.at(-1)).not.toHaveProperty('withheldReason');

      // The row's params are cut at 500 chars, and `type` is unbounded: what was withheld
      // must survive a request long enough to be cut.
      const long = `test.${'x'.repeat(600)}`;
      await host.admin.facetEvents(staff, t1, s1, { groupBy: { kind: 'payload', field: 'email' }, type: long });
      const cut = (await host.admin.accessLog(staff, { method: 'facetEvents' }))
        .filter((e) => e.scopeId === s1)
        .map((e) => (typeof e.params === 'string' ? e.params : JSON.stringify(e.params)))
        .filter((text) => text.includes('x'.repeat(100)));
      expect(cut).toHaveLength(1);
      expect(cut[0]!.startsWith('{"withheldPersonal":0,')).toBe(true);

      // An envelope grouping is not payload content: every class is counted, and the
      // class itself stays available as a dimension.
      const byClass = await host.admin.facetEvents(staff, t1, s1, {
        groupBy: { kind: 'piiClass' },
        type: 'test.classified',
      });
      expect(Object.fromEntries(byClass.buckets.map((b) => [b.value, b.count]))).toEqual({
        none: 2,
        pseudonymous: 2,
        direct: 2,
      });
      expect([byClass.erased, byClass.withheldPersonal, byClass.total]).toEqual([0, 0, 6]);
    });

    it('carries WHEN each bucket last saw an event, not only how many (#1234)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('test/emit-event');
      await stub.invoke('test/emit-event');

      const byType = await host.admin.facetEvents(staff, t1, s1, { groupBy: { kind: 'type' } });
      const happened = byType.buckets.find((b) => b.value === 'test.happened')!;
      // Recency is the question a count cannot answer, and the one the flow map asks:
      // a consumer with a big number that stopped months ago is the failure volume hides.
      expect(happened.lastSeen).toEqual(expect.any(String));

      // And it is genuinely the MAXIMUM, not just some row's timestamp. `until` is
      // exclusive, so faceting up to `lastSeen` must drop every event that carries it —
      // which is a property of the query rather than a hope about the clock, and needs
      // no control over time to assert.
      const upTo = await host.admin.facetEvents(staff, t1, s1, {
        groupBy: { kind: 'type' },
        until: happened.lastSeen!,
      });
      const earlier = upTo.buckets.find((b) => b.value === 'test.happened');
      expect(earlier?.count ?? 0).toBeLessThan(happened.count);
      // Whatever survives is strictly older, so its own recency moved back with it.
      if (earlier?.lastSeen) expect(earlier.lastSeen < happened.lastSeen!).toBe(true);
    });

    it('renders one bucket per rendered value, and does not invent an erasure (#1239)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      // SQLite keeps these in separate storage classes: `json_extract` hands back an
      // INTEGER for the first and TEXT for the second, so grouping the raw result and
      // stringifying afterwards produces two buckets both labelled "1".
      await stub.invoke('test/emit-facet-edge', { code: 1 });
      await stub.invoke('test/emit-facet-edge', { code: '1' });
      // Legal and ordinary: an event with no payload at all. It is stored as the same
      // SQL NULL a shred writes, and nothing about it has been erased.
      await stub.invoke('test/emit-facet-edge', { omit: true });

      const facet = await host.admin.facetEvents(staff, t1, s1, {
        groupBy: { kind: 'payload', field: 'code' },
        type: 'test.facet-edge',
      });

      // ONE bucket for "1", carrying both events — not two that split the count.
      const ones = facet.buckets.filter((b) => b.value === '1');
      expect(ones).toHaveLength(1);
      expect(ones[0]!.count).toBe(2);

      // The payload-less event is an extraction-null, NOT a redaction. Reporting it
      // as erased would tell a reader that history was withheld from them when it
      // was simply never written.
      expect(facet.erased).toBe(0);
      expect(facet.withheldPersonal).toBe(0);
      expect(facet.buckets.find((b) => b.value === null)!.count).toBe(1);
      expect(facet.total).toBe(3);
    });

    it('answers one record’s history through the platform (#1235)', async () => {
      // `readHistory` has been the sanctioned read since #800 and, until this
      // verb, nothing above the scope could call it — the whole point of #1235.
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('test/emit-event');
      await stub.invoke('test/emit-event', { subject: ulid(), secret: 'shh' });

      const page = await host.admin.entityHistory(staff, t1, s1, {
        entityType: 'test-thing',
        entityId: 'x1',
      });
      expect(page.entries.length).toBeGreaterThanOrEqual(2);
      expect(page.entries.every((e) => e.type === 'test.happened')).toBe(true);

      // The fields a timeline exists to show, decoded rather than hand-parsed: the
      // payload, the operation that emitted it, and the PII class that says whether
      // the payload is personal at all.
      const withSecret = page.entries.find(
        (e) => (e.payload as { secret?: string } | null)?.secret === 'shh',
      )!;
      expect(withSecret).toBeDefined();
      expect(withSecret.operation).toBe('test/emit-event');
      expect(withSecret.piiClass).toBe('pseudonymous');
      expect(withSecret.subjectId).not.toBeNull();
      // Nobody was impersonating — a fact, not a gap, and the contract keeps the
      // two apart.
      expect(withSecret.impersonation).toBeNull();

      // Another entity's history is a different story, never this one's.
      const other = await host.admin.entityHistory(staff, t1, s1, {
        entityType: 'test-thing',
        entityId: 'no-such-record',
      });
      expect(other.entries).toEqual([]);

      // Cursor-paged like every other list read: the page carries its own continuation.
      const first = await host.admin.entityHistory(staff, t1, s1, {
        entityType: 'test-thing',
        entityId: 'x1',
        limit: 1,
      });
      expect(first.entries).toHaveLength(1);
      expect(first.nextCursor).toBe(first.entries[0]!.id);
      const next = await host.admin.entityHistory(staff, t1, s1, {
        entityType: 'test-thing',
        entityId: 'x1',
        limit: 1,
        cursor: first.nextCursor!,
      });
      expect(next.entries[0]!.id).not.toBe(first.entries[0]!.id);
    });

    it('answers WHEN each migration ran, newest first (#1236)', async () => {
      // `applied_at` has been written since this table shipped and read by
      // nothing — every reader wanted the frontier. This is the read that makes
      // "when did my schema change" answerable.
      await host.getScope(alice, t1, s1);
      const applied = await host.admin.scopeAppliedMigrations(staff, t1, s1);
      const mine = applied.filter((m) => m.moduleId === '@test/mod');
      expect(mine.length).toBeGreaterThanOrEqual(1);
      expect(mine.map((m) => m.version)).toContain('0001-init');
      // The instant is a real one — the fact the frontier readers threw away.
      const init = mine.find((m) => m.version === '0001-init')!;
      expect(init.appliedAt).not.toBeNull();
      expect(Number.isNaN(Date.parse(init.appliedAt!))).toBe(false);
      expect(init.durationMs).toEqual(expect.any(Number));
      expect(init.durationMs).toBeGreaterThanOrEqual(0);
      // The fixture inserts and deletes one row. DDL and the journal stamp do not count.
      expect(init.rowsChanged).toBe(2);
      // Newest first: a caller renders a history without re-sorting it.
      const stamped = applied.filter((m) => m.appliedAt !== null).map((m) => m.appliedAt!);
      expect([...stamped].sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))).toEqual(stamped);
    });

    // -- the migration frontier + deliberate wake (kernel-design §5.3, #49) --
    // The reconciliation sweep's two host affordances, held to their contract on
    // every adapter: the frontier is what "up to date" means for this build, and
    // `migrateScope` is a fresh, structured-outcome attempt. The failure paths
    // (a scope that CANNOT migrate) live in each adapter's own broken-module
    // fixture — a broken migration in the shared set would fail every suite.

    it('reports a migration frontier a woken scope is never behind (§5.3, #49)', async () => {
      const frontier = host.migrationFrontier();
      expect(frontier.total).toBeGreaterThan(0);
      await host.getScope(alice, t1, s1); // wake — applies anything pending
      const record = await host.admin.getScopeRecord(staff, t1, s1);
      // ≥, not =: a deployment may carry modules beyond the ones this host
      // registered (the CF test DO does) — "behind" must still never be reported.
      expect(Number(record?.schemaVersion)).toBeGreaterThanOrEqual(frontier.total);
    });

    it('migrateScope on an up-to-date scope is a noop that touches nothing', async () => {
      await host.getScope(alice, t1, s1);
      const before = await host.admin.getScopeRecord(staff, t1, s1);
      await expect(host.migrateScope(t1, s1)).resolves.toEqual({ status: 'noop' });
      const after = await host.admin.getScopeRecord(staff, t1, s1);
      expect(after?.schemaVersion).toBe(before?.schemaVersion);
      expect(after?.migrationFailure).toBeNull();
    });

    it('migrateScope cross-checks the (tenant, scope) pair and fails closed (K-3)', async () => {
      await expect(host.migrateScope(t2, s1)).rejects.toThrow(/unknown scope/);
    });

    it.runIf(supportsRuntimeRegistration)(
      'applies migrations of modules registered after a scope was first accessed',
      async () => {
        host.registerModule(lateMod);
        const stub = await host.getScope(alice, t1, s1);
        await expect(stub.invoke('late/check')).resolves.toBe(1);
        const journal = await stub.invoke<{ module_id: string; version: string }[]>(
          'testmod/read-journal',
        );
        expect(journal).toContainEqual({ module_id: '@test/late', version: '0001-init' });
      },
    );

    // -- the connector seam (K-22 §4.2) --------------------------------------
    // A module asks, inside its transaction, for an effect it cannot perform:
    // membership is tenant-wide and lives in the directory, outside this scope's
    // serialization domain. A privileged executor effects it through HostAdmin.

    it('effects a module\'s request through an executor, and correlates the trail', async () => {
      const org = orgId.parse(ulid());
      const joiner = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: org, tenantId: t1, slug: 'seam', name: 'Seam' });

      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('connector/request-member', { principal: joiner, orgId: org });

      // Prompt dispatch: effected by the time the request returns, not on a timer.
      const members = await host.admin.listMembers(staff, t1, org);
      expect(members.map((m) => m.principal)).toEqual([joiner]);

      // The two halves join. The executor's admin row carries the id of the event
      // that caused it, which is what stops the split trail being unreadable —
      // control-plane.md §3 named that as the main cost of this pattern.
      const added = (await host.admin.auditLog(staff, { tenantId: t1 })).find(
        (e) => e.action === 'addMember' && JSON.stringify(e.after).includes(joiner),
      );
      expect(added?.causedBy).toEqual(expect.any(String));

      // A staff member acting directly caused nothing but themselves.
      const orgRow = (await host.admin.auditLog(staff, { tenantId: t1 })).find(
        (e) => e.action === 'createOrg',
      );
      expect(orgRow?.causedBy).toBeNull();
    });

    it('effects nothing when the emitting transaction rolls back', async () => {
      // The property the connector is chosen FOR. `ctx.emit` commits with the
      // domain write, so a rollback leaves no event and nothing to effect. An
      // in-scope cross-DO write could not offer this: it could land in the
      // directory and then be orphaned by the scope's rollback.
      const org = orgId.parse(ulid());
      const ghost = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: org, tenantId: t1, slug: 'ghost', name: 'Ghost' });

      const stub = await host.getScope(alice, t1, s1);
      await expect(
        stub.invoke('connector/request-and-throw', { principal: ghost, orgId: org }),
      ).rejects.toThrow(/deliberate failure/);

      expect(await host.admin.listMembers(staff, t1, org)).toEqual([]);
    });

    it('delivers each event to an executor exactly once', async () => {
      // At-least-once with a journal, so a second dispatch pass must not re-effect.
      // Membership is idempotent anyway; the audit trail is what would show a
      // double-run, and it must not.
      const org = orgId.parse(ulid());
      const once = principalId.parse(ulid());
      await host.admin.createOrg(staff, { id: org, tenantId: t1, slug: 'once', name: 'Once' });

      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('connector/request-member', { principal: once, orgId: org });
      // Another operation on the same scope drains the outbox again.
      await stub.invoke('connector/requests');

      const rows = (await host.admin.auditLog(staff, { tenantId: t1 })).filter(
        (e) => e.action === 'addMember' && JSON.stringify(e.after).includes(once),
      );
      expect(rows).toHaveLength(1);
    });

    // -- executor failure is contained (#100) ---------------------------------
    //
    // The seam's whole value is that an effect outside the scope cannot corrupt
    // the scope. Before this, a throwing executor escaped `invoke()` AFTER the
    // transaction committed — so the caller was told their work failed when it
    // had not, and the failing event re-ran on every later dispatch forever.

    it('a failing executor does not fail the operation that emitted the event', async () => {
      const stub = await host.getScope(alice, t1, s1);
      // The executor throws for `poison*`. The operation must still resolve: its
      // transaction committed, and the delivery is a separate fact. A rejection
      // here fails the test — which is exactly what the old behaviour did.
      await stub.invoke('connector/request-effect', { tag: 'poison-a' });

      // And it is now BACKED OFF, not hammering. Nothing else has work due at
      // this point in the suite, so an empty pass is a real statement about the
      // 60s backoff: the old code re-ran the failing effect on every dispatch.
      const report = await host.drainDue(t1, s1);
      expect(report.attempted).toBe(0);
      expect(report.deadLettered).toBe(0);
    });

    it('one poison delivery does not block the deliveries behind it', async () => {
      // `poison-a` from the previous test is failing and backed off. A later
      // event for the SAME executor must still be attempted — the old loop
      // stopped at the first throw and never reached it.
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('connector/request-effect', { tag: 'ok-1' });
      expect(effected).toContain('ok-1');
      // The poison delivery is still pending, not dead — it is being retried,
      // not skipped, and it did not take `ok-1` down with it.
      expect(await host.executorDeadLetters(t1, s1)).toEqual([]);
    });

    it('exhausting attempts dead-letters the delivery, with the evidence kept', async () => {
      const stub = await host.getScope(alice, t1, s1);
      // maxAttempts: 2, baseDelayMs: 0 — attempt one on emit, attempt two on drain.
      await stub.invoke('connector/request-doomed', { tag: 'doomed-1' });
      const report = await host.drainDue(t1, s1);
      expect(report.deadLettered).toBe(1);

      const dead = await host.executorDeadLetters(t1, s1);
      const entry = dead.find((d) => d.executorId === 'doomed-effector');
      expect(entry).toBeDefined();
      expect(entry!.eventType).toBe('effect.doomed');
      expect(entry!.attempts).toBe(2);
      expect(entry!.error).toContain('always fails');
    });

    it('a dead-lettered delivery is terminal — it is not retried again', async () => {
      const before = await host.executorDeadLetters(t1, s1);
      const report = await host.drainDue(t1, s1);
      // Nothing new attempted for the doomed executor: the row is terminal.
      expect(report.deadLettered).toBe(0);
      const after = await host.executorDeadLetters(t1, s1);
      expect(after).toHaveLength(before.length);
    });

    it('lists the scope\'s dead letters through the platform verb, and not a retrying one (#1525)', async () => {
      // `readDeadLetters`' own suite pins the predicate and the paging over a hand-built
      // table; this proves the wiring — that a delivery a real drain gave up on comes back
      // through `deadLetters` on both adapters, and one still being retried does not.
      const page = await host.admin.deadLetters(staff, t1, s1, {});
      const doomed = page.entries.find((d) => d.consumer === 'executor:doomed-effector');
      expect(doomed).toBeDefined();
      expect(doomed!.eventType).toBe('effect.doomed');
      expect(doomed!.attempts).toBe(2);
      expect(doomed!.error).toContain('always fails');
      // `poison-a` failed and is backed off: an error on the row, but a retry still due.
      expect(page.entries.some((d) => d.consumer === 'executor:flaky-effector')).toBe(false);
    });

    it('replays a declared lifecycle over the outbox through the platform verb (#1744)', async () => {
      // `readLifecycleFlow`'s own suite pins the replay over a hand-built outbox; this
      // proves the wiring — real emits, on both adapters, read back through `lifecycleFlow`.
      const stub = await host.getScope(alice, t1, s1);
      const since = new Date(Date.now() - 60_000).toISOString();
      await stub.invoke('test/move', { entityId: 'l1', state: 'draft' });
      await stub.invoke('test/move', { entityId: 'l1', state: 'live' });
      // No state in the payload: the declared edge says where it went.
      await stub.invoke('test/move', { entityId: 'l1' });
      const flow = await host.admin.lifecycleFlow(staff, t1, s1, {
        entityType: 'test-lifecycle',
        lifecycle: TEST_LIFECYCLE,
        since,
        until: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(flow.edges.find((e) => e.from === 'draft' && e.to === 'live')!.count).toBe(1);
      expect(flow.edges.find((e) => e.from === 'live' && e.to === 'done')!.count).toBe(1);
      expect(flow.states.find((s) => s.state === 'done')!.current).toBe(1);
      expect(flow.observation).toMatchObject({ entities: 1, events: 3, inferred: 1, complete: true });
      expect(flow.totals.finished).toBe(1);
    });

    describe('lifecycleFlow on both adapters (#1744)', () => {
      let stub: Awaited<ReturnType<ScopeHost['getScope']>>;
      beforeAll(async () => {
        stub = await host.getScope(alice, t1, s1);
      });
      /** One move, as its own call, returning the instant the outbox stamped on it. */
      const move = async (entityId: string, state: string): Promise<string> => {
        const invocationId = ulid();
        await stub.invoke('test/move', { entityId, state }, { invocationId });
        const { events } = await host.admin.invocationEvents(staff, t1, s1, { invocationId });
        expect(events).toHaveLength(1);
        const at = events[0]!.occurredAt;
        // The boundaries below are exact instants, so no two moves may share one.
        while (Date.now() <= Date.parse(at)) await new Promise((r) => setTimeout(r, 2));
        return at;
      };
      const edge = (flow: LifecycleFlowResult, from: string, to: string) =>
        flow.edges.find((e) => e.from === from && e.to === to && e.declared);
      const state = (flow: LifecycleFlowResult, name: string) => flow.states.find((s) => s.state === name);

      it('counts an event at `since` and not one at `until`: the window is half-open', async () => {
        const a = await move('w1', 'draft');
        const b = await move('w1', 'live');
        const c = await move('w1', 'done');
        expect(a < b && b < c).toBe(true);
        const read = (since: string, until: string) =>
          host.admin.lifecycleFlow(staff, t1, s1, { entityType: 'test-lifecycle', lifecycle: TEST_LIFECYCLE, since, until });

        // [b, c): the move AT `since` is in; the move AT `until` is not replayed at all,
        // so "now" is still `live` — and the declared edge it would have taken reads 0.
        const mid = await read(b, c);
        expect(edge(mid, 'draft', 'live')!.count).toBe(1);
        expect(edge(mid, 'live', 'done')!.count).toBe(0);
        expect(state(mid, 'live')!.current).toBe(1);

        // [a, b): history before `since` is replayed, never counted, and `b` is outside.
        const before = await read(a, b);
        expect(edge(before, 'draft', 'live')!.count).toBe(0);
        expect(state(before, 'draft')!.current).toBeGreaterThanOrEqual(1);

        // The twin: one millisecond past `c` and the same move is counted.
        const after = await read(b, new Date(Date.parse(c) + 1).toISOString());
        expect(edge(after, 'draft', 'live')!.count).toBe(1);
        expect(edge(after, 'live', 'done')!.count).toBe(1);
        expect(state(after, 'live')!.current).toBe(0);
      });

      it('lists a move the declaration does not have apart from the declared edges', async () => {
        const since = await move('u1', 'draft');
        await move('u1', 'done'); // `test/move` from draft is declared to lead to `live`
        await move('u2', 'draft');
        await move('u2', 'limbo'); // a state the declaration does not have at all
        const flow = await host.admin.lifecycleFlow(staff, t1, s1, {
          entityType: 'test-lifecycle',
          lifecycle: TEST_LIFECYCLE,
          since,
          until: new Date(Date.now() + 60_000).toISOString(),
        });

        const undeclared = flow.edges.filter((e) => !e.declared);
        expect(undeclared).toHaveLength(2);
        expect(undeclared).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ from: 'draft', to: 'done', operation: 'test/move', count: 1, seenLate: false }),
            expect.objectContaining({ from: 'draft', to: 'limbo', operation: 'test/move', count: 1, seenLate: false }),
          ]),
        );
        // Not folded into the declared edge out of the same state under the same operation.
        expect(edge(flow, 'draft', 'live')!.count).toBe(0);
        expect(state(flow, 'limbo')).toMatchObject({ declared: false, current: 1 });
      });

      it("answers only for the tenant's own scope: a mismatched pair is refused, another tenant's scope sees none of it", async () => {
        const since = await move('i1', 'draft');
        const window = { entityType: 'test-lifecycle', lifecycle: TEST_LIFECYCLE, since, until: new Date(Date.now() + 60_000).toISOString() };
        // The positive twin: t1's own pair sees the instance just started.
        expect((await host.admin.lifecycleFlow(staff, t1, s1, window)).totals.started).toBe(1);
        // K-3: never another tenant's outbox, and never an empty answer for one either.
        await expect(host.admin.lifecycleFlow(staff, t2, s1, window)).rejects.toThrow();
        await expect(host.admin.lifecycleFlow(staff, t1, s2, window)).rejects.toThrow();
        // t2's own scope answers, from its own outbox — in which t1 emitted nothing.
        const own = await host.admin.lifecycleFlow(staff, t2, s2, window);
        expect(own.observation).toMatchObject({ entities: 0, events: 0, complete: true });
        expect(own.edges.every((e) => e.count === 0)).toBe(true);
        // K-24: the read is recorded against the actor.
        expect((await host.admin.accessLog(staff, { tenantId: t1, method: 'lifecycleFlow' })).length).toBeGreaterThan(0);
      });
    });

    describe('operationSeries on both adapters (#1750)', () => {
      // `readOperationSeries`'s own suite pins the counting over a hand-built outbox; this
      // proves the wiring — real emits, with real ids, read back through the platform verb.
      // On the Durable Object it is also the proof that `strftime`, `json_each` and the
      // primary-key seek run in workerd's SQLite.
      const MOVES = [{ entityType: 'test-lifecycle', operation: 'test/move' }];
      /** A window from the current whole second, a minute wide, in one-minute buckets. */
      const window = () => {
        const since = Math.floor(Date.now() / 1000) * 1000;
        return { moves: MOVES, since: new Date(since).toISOString(), until: new Date(since + 60_000).toISOString(), bucketMinutes: 1 };
      };
      const total = (r: OperationSeriesResult) => r.series[0]!.total;

      it('counts every call that made the move, inside the window', async () => {
        const stub = await host.getScope(alice, t1, s1);
        const w = window();
        const earlier = { ...w, since: new Date(Date.parse(w.since) - 120_000).toISOString(), until: w.since };
        const before = total(await host.admin.operationSeries(staff, t1, s1, w));
        const beforeEarlier = total(await host.admin.operationSeries(staff, t1, s1, earlier));
        await stub.invoke('test/move', { entityId: 'v1', state: 'draft' });
        await stub.invoke('test/move', { entityId: 'v1', state: 'live' });
        await stub.invoke('test/move', { entityId: 'v2', state: 'draft' });
        const after = await host.admin.operationSeries(staff, t1, s1, w);
        expect(total(after)).toBe(before + 3);
        expect(after.series[0]!.buckets.every((b) => Date.parse(b.start) >= Date.parse(w.since))).toBe(true);
        // The twin: a window that closed before the calls ran counts none of them. Compared
        // with itself, not with zero: earlier cases in this scope may have moved inside it.
        expect(total(await host.admin.operationSeries(staff, t1, s1, earlier))).toBe(beforeEarlier);
      });

      it("answers only for the tenant's own scope: a mismatched pair is refused, another tenant's scope counts none of it", async () => {
        const stub = await host.getScope(alice, t1, s1);
        const w = window();
        await stub.invoke('test/move', { entityId: 'v3', state: 'draft' });
        // The positive twin: t1's own pair sees the move.
        expect(total(await host.admin.operationSeries(staff, t1, s1, w))).toBeGreaterThanOrEqual(1);
        // K-3: never another tenant's outbox, and never an empty answer for one either.
        await expect(host.admin.operationSeries(staff, t2, s1, w)).rejects.toThrow();
        await expect(host.admin.operationSeries(staff, t1, s2, w)).rejects.toThrow();
        // t2's own scope answers from its own outbox, in which t1 moved nothing.
        expect(total(await host.admin.operationSeries(staff, t2, s2, w))).toBe(0);
        // K-24: the read is recorded against the actor, with the window and no operation names.
        const rows = await host.admin.accessLog(staff, { tenantId: t1, method: 'operationSeries' });
        expect(rows.length).toBeGreaterThan(0);
        expect(rows[0]!.params).toContain('test-lifecycle');
        expect(rows[0]!.params).not.toContain('test/move');
      });
    });

    it('records a refused transition after the rollback, and the replay counts it (#1745)', async () => {
      // The operation throws the platform's conflict, so its transaction rolls back — the
      // refusal is the one write that must survive it, on both adapters.
      const stub = await host.getScope(alice, t1, s1);
      const since = new Date(Date.now() - 60_000).toISOString();
      await expect(stub.invoke('test/refuse', { entityId: 'r1', from: 'done' })).rejects.toThrow(/invalid transition/);
      await expect(stub.invoke('test/refuse', { entityId: 'r1', from: 'done' })).rejects.toThrow(/invalid transition/);
      const flow = await host.admin.lifecycleFlow(staff, t1, s1, {
        entityType: 'test-lifecycle',
        lifecycle: TEST_LIFECYCLE,
        since,
        until: new Date(Date.now() + 60_000).toISOString(),
      });
      // `test/move` leads to two states where it is legal, so the attempt is not one of them.
      expect(flow.refused).toEqual([{ from: 'done', attempted: null, operation: 'test/move', count: 2, actors: { principal: 2 } }]);
    });

    it('reads a refused transition back as a row — record, states, actor, call — like a denial (#1745)', async () => {
      // A record of its own and a call id of its own, so the case above does not leak in.
      const stub = await host.getScope(alice, t1, s1);
      const call = ulid();
      await expect(
        stub.invoke('test/refuse', { entityId: 'r2', from: 'done' }, { invocationId: call }),
      ).rejects.toThrow(/invalid transition/);

      const rows = await host.admin.listRefusals(staff, t1, s1, { entityType: 'test-lifecycle', entityId: 'r2' });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: 'transition',
        reason: 'invalid_transition',
        actor: alice,
        actorKind: 'principal',
        tenantId: t1,
        scopeId: s1,
        entityType: 'test-lifecycle',
        entityId: 'r2',
        fromState: 'done',
        attemptedState: null,
        operation: 'test/move',
        invokedOperation: 'test/refuse',
        impersonation: null,
        invocationId: call,
        drainedAt: null,
      });
      expect(rows[0]!.decodeError).toBeUndefined();
      expect(rows[0]!.guard).toBeNull();

      // A move the lifecycle allows records nothing.
      const allowed = ulid();
      await stub.invoke('test/move', { entityId: 'r2-ok', state: 'draft' }, { invocationId: allowed });
      expect(await host.admin.listRefusals(staff, t1, s1, { invocationId: allowed })).toEqual([]);

      // The row survived the operation's rollback — and the operation itself left nothing
      // behind in the outbox for that call.
      expect((await host.admin.invocationEvents(staff, t1, s1, { invocationId: call })).events).toEqual([]);

      // Narrowed like the denial log: by call, by actor, by window; newest first, bounded.
      expect(await host.admin.listRefusals(staff, t1, s1, { invocationId: call })).toHaveLength(1);
      expect(await host.admin.listRefusals(staff, t1, s1, { invocationId: ulid() })).toEqual([]);
      const all = await host.admin.listRefusals(staff, t1, s1, { actor: alice });
      expect(all.length).toBeGreaterThanOrEqual(3); // r1 twice (the case above) + r2
      expect(all[0]!.entityId).toBe('r2');
      expect(await host.admin.listRefusals(staff, t1, s1, { until: all[all.length - 1]!.at })).toEqual([]);
      expect(await host.admin.listRefusals(staff, t1, s1, { limit: 1 })).toHaveLength(1);

      // K-24: the read is recorded; K-3: a mismatched pair is refused, never another tenant's log.
      const logged = await host.admin.accessLog(staff, { tenantId: t1, method: 'listRefusals' });
      expect(logged.length).toBeGreaterThan(0);
      await expect(host.admin.listRefusals(staff, t2, s1)).rejects.toThrow();

      // A record whose status column holds arbitrary text: the refusal is recorded, with the
      // state as the marker — the lifecycle never vouched for that text, so it is not kept.
      const undeclared = ulid();
      await expect(
        stub.invoke('test/refuse', { entityId: 'r2-odd', from: 'call ada@example.com' }, { invocationId: undeclared }),
      ).rejects.toThrow(/invalid transition/);
      const [oddRow] = await host.admin.listRefusals(staff, t1, s1, { invocationId: undeclared });
      expect(oddRow).toMatchObject({ kind: 'transition', fromState: 'undeclared', entityId: 'r2-odd', operation: 'test/move' });
      expect(JSON.stringify(oddRow)).not.toMatch(/ada@example\.com|call ada/);
    });

    // -- scope data introspection: the §5.4 admin-query RPC --------------------
    //
    // A read-only window into a scope's OWN database (the console/dashboard Data
    // view). The properties that matter: it sees the vertical's tables AND the
    // spine (flagged apart), pages, refuses an unknown table, and fails closed on
    // a mismatched (tenantId, scopeId) pair exactly as getScope does (K-3).

    describe('scope data introspection (§5.4)', () => {
      it('lists the scope tables, flagging the spine as system', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'introspect-me' });
        const tables = await host.admin.listScopeTables(staff, t1, s1);
        const byName = new Map(tables.map((t) => [t.name, t]));
        // The vertical's own table: present, not flagged system, with rows.
        expect(byName.get('marker')?.system).toBe(false);
        expect(byName.get('marker')!.rowCount).toBeGreaterThan(0);
        // The spine: present and flagged system, so the UI can group it apart.
        expect(byName.get('_substrat_outbox')?.system).toBe(true);
      });

      it('counts what is in force apart from what a table keeps as tombstones (#2531)', async () => {
        const key = `introspect-${ulid().toLowerCase()}`;
        await host.admin.defineRole(staff, t1, { key, permissions: [permissionKey.parse('thing:read')], source: 'vertical' });
        const seat = { principalId: principalId.parse(ulid()), roleKey: key, node: { tenantId: t1, scopeId: s1 } };
        const tuples = async () => (await host.admin.listScopeTables(staff, t1, s1)).find((t) => t.name === '_substrat_tuples')!;
        const before = await tuples();
        expect(before.liveRowCount).toBeDefined();
        await host.admin.assignRole(staff, seat);
        expect(await tuples()).toMatchObject({ rowCount: before.rowCount + 1, liveRowCount: before.liveRowCount! + 1 });
        // A revoke tombstones the seat: the row is kept, and it is no longer in force.
        await host.admin.unassignRole(staff, seat);
        expect(await tuples()).toMatchObject({ rowCount: before.rowCount + 1, liveRowCount: before.liveRowCount });
        // A table that keeps no tombstones answers no live count.
        expect((await host.admin.listScopeTables(staff, t1, s1)).find((t) => t.name === '_substrat_outbox')).not.toHaveProperty('liveRowCount');
      });

      it('reads a bounded page of a table', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'page-row' });
        const page = await host.admin.readScopeTable(staff, t1, s1, { table: 'marker', limit: 50, offset: 0 });
        expect(page.columns).toContain('v');
        const vCol = page.columns.indexOf('v');
        expect(page.rows.map((r) => r[vCol])).toContain('page-row');
        expect(page.rowCount).toBeGreaterThanOrEqual(page.rows.length);
      });

      it('respects limit (paging)', async () => {
        const page = await host.admin.readScopeTable(staff, t1, s1, { table: 'marker', limit: 1, offset: 0 });
        expect(page.rows.length).toBeLessThanOrEqual(1);
        expect(page.limit).toBe(1);
      });

      it('rejects an unknown table', async () => {
        await expectRefusal(
          host.admin.readScopeTable(staff, t1, s1, { table: 'no_such_table', limit: 50, offset: 0 }),
          'not_found',
        );
      });

      it('refuses a page bound SQLite would misread, and still clamps to the ceiling (#1632)', async () => {
        // The clamp passed NaN straight through to LIMIT / OFFSET. Refused instead, with the
        // option's name; a large but valid limit is still clamped rather than refused.
        const read = (limit: number, offset: number) =>
          host.admin.readScopeTable(staff, t1, s1, { table: 'marker', limit, offset });
        const refused = (pattern: RegExp) => (err: unknown) =>
          errorCodeOf(err) === 'validation_failed' && pattern.test((err as Error).message);
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 1.5]) {
          await expect(read(bad, 0)).rejects.toSatisfy(refused(/limit must be a positive integer/));
        }
        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
          await expect(read(1, bad)).rejects.toSatisfy(refused(/offset must be a non-negative integer/));
        }
        const clamped = await read(SCOPE_TABLE_PAGE_MAX + 1_000, 0);
        expect(clamped.limit).toBe(SCOPE_TABLE_PAGE_MAX);
        expect((await read(1, 0)).offset).toBe(0);
      });

      // #1524: the size behind the on-demand storage reading. The growth assertion is what
      // separates a real size from a constant. A host that answered a fixed number, or
      // the size of some other database, passes "positive integer" and fails this.
      it('answers the scope database size in bytes, and it grows with what is written (#1524)', async () => {
        const stub = await host.getScope(alice, t1, s1);
        const before = await host.admin.scopeDatabaseSize(staff, t1, s1);
        expect(Number.isInteger(before)).toBe(true);
        expect(before).toBeGreaterThan(0);
        // ~1 MiB of marker rows: far past any page-rounding or free-page slack.
        const chunk = 'x'.repeat(64 * 1024);
        for (let i = 0; i < 16; i += 1) await stub.invoke('test/write-marker', { v: `${i}-${chunk}` });
        const after = await host.admin.scopeDatabaseSize(staff, t1, s1);
        expect(after - before).toBeGreaterThanOrEqual(512 * 1024);
        // A size of ANOTHER scope must not answer for this one.
        const other = await host.admin.scopeDatabaseSize(staff, t2, s2);
        expect(other).toBeLessThan(after);
        const reads = await host.admin.accessLog(staff, { tenantId: t1, method: 'scopeDatabaseSize' });
        expect(reads.some((r) => r.scopeId === s1)).toBe(true);
      });

      it('refuses a database size for a mismatched (tenantId, scopeId) pair (K-3, #1524)', async () => {
        await expect(host.admin.scopeDatabaseSize(staff, t2, s1)).rejects.toThrow();
      });

      it('fails closed on a mismatched (tenantId, scopeId) pair (K-3)', async () => {
        await expect(host.admin.listScopeTables(staff, t2, s1)).rejects.toThrow();
        await expect(
          host.admin.readScopeTable(staff, t2, s1, { table: 'marker', limit: 50, offset: 0 }),
        ).rejects.toThrow();
      });
    });

    // -- the SQL console: queryScope (#219) -----------------------------------
    //
    // The table reads above are safe by construction; here user SQL DOES reach the
    // scope's DB, so what the contract pins is the enforcement: any write shape is
    // refused AND leaves no trace, results are row-capped, and the K-3 cross-check
    // fails closed exactly as the table reads do.

    describe('scope SQL console: queryScope (#219)', () => {
      it('runs a read-only SELECT, joins included', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'console-row' });
        const result = await host.admin.queryScope(staff, t1, s1, {
          sql: `SELECT m.v, count(*) AS n FROM marker m WHERE m.v = 'console-row' GROUP BY m.v`,
        });
        expect(result.columns).toEqual(['v', 'n']);
        expect(result.rows.length).toBe(1);
        expect(result.rows[0]![0]).toBe('console-row');
        expect(result.truncated).toBe(false);
      });

      it('reads the spine (projections read it; only writes forge it)', async () => {
        const result = await host.admin.queryScope(staff, t1, s1, {
          sql: 'SELECT type FROM _substrat_outbox ORDER BY id LIMIT 5',
        });
        expect(result.columns).toEqual(['type']);
        expect(result.rows.length).toBeGreaterThan(0);
      });

      it("a ';' or a write verb inside a string literal does not trip the gate", async () => {
        const result = await host.admin.queryScope(staff, t1, s1, {
          sql: `SELECT 'update t; drop table x' AS s -- comment with; semicolon`,
        });
        expect(result.rows[0]![0]).toBe('update t; drop table x');
      });

      it('caps the result and reports truncation, never an error', async () => {
        const result = await host.admin.queryScope(staff, t1, s1, {
          sql: `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 1000)
                SELECT x FROM n`,
        });
        expect(result.rows.length).toBe(SCOPE_QUERY_ROW_MAX);
        expect(result.truncated).toBe(true);
      });

      it('rejects every write shape — and the refusal leaves no trace', async () => {
        const writes = [
          `INSERT INTO marker (v) VALUES ('forged')`,
          `UPDATE marker SET v = 'forged'`,
          `DELETE FROM marker`,
          `REPLACE INTO marker (v) VALUES ('forged')`,
          `DROP TABLE marker`,
          `CREATE TABLE forged (id TEXT)`,
          `PRAGMA journal_mode = OFF`,
          `SELECT 1; DELETE FROM marker`,
          // The first-keyword check alone would pass this one — SQLite allows a
          // write behind a CTE, which is exactly why write verbs are refused anywhere.
          `WITH x AS (SELECT v FROM marker) INSERT INTO marker (v) SELECT v FROM x`,
        ];
        for (const sql of writes) {
          // The code is what the transport renders (a 400). The prefix stays contract too:
          // a CP-less vertical's console route and the dashboard still recognise it by it.
          await expectRefusal(host.admin.queryScope(staff, t1, s1, { sql }), 'validation_failed', /read-only console/);
        }
        // No write happened and nothing was forged: the marker rows are intact.
        const after = await host.admin.queryScope(staff, t1, s1, {
          sql: `SELECT count(*) FROM marker WHERE v = 'forged'`,
        });
        expect(after.rows[0]![0]).toBe(0);
      });

      it('fails closed on a mismatched (tenantId, scopeId) pair (K-3)', async () => {
        await expect(
          host.admin.queryScope(staff, t2, s1, { sql: 'SELECT 1' }),
        ).rejects.toThrow();
      });
    });

    // -- scope export (preview-and-snapshots.md §3) ---------------------------
    //
    // The privileged sibling of introspection: not a bounded page but the WHOLE
    // scope — every table, its DDL, every row — the source a fork/pull reads. What
    // matters: it is complete (the vertical's tables AND the spine), it is faithful
    // (rows + schema, not blob-as-null), it drops only the un-recreatable sqlite_*
    // internals, and it fails closed on a mismatched pair exactly as the reads do.

    describe('scope export (§3)', () => {
      it('dumps every table — the vertical\'s own AND the spine — with DDL and rows', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'export-me' });

        const dump = await host.admin.exportScope(staff, t1, s1);
        expect(dump.tenantId).toBe(t1);
        expect(dump.scopeId).toBe(s1);
        expect(dump.capturedAt).toBeTruthy();

        const byName = new Map(dump.tables.map((t) => [t.name, t]));
        // The vertical's own table: dumped, with its CREATE statement and its rows.
        const marker = byName.get('marker');
        expect(marker).toBeDefined();
        expect(marker!.ddl.toLowerCase()).toContain('create table');
        const vCol = marker!.columns.indexOf('v');
        expect(vCol).toBeGreaterThanOrEqual(0);
        expect(marker!.rows.map((r) => r[vCol])).toContain('export-me');
        // The `_substrat_*` spine is INCLUDED — a fork must carry event/migration state.
        expect(byName.has('_substrat_outbox')).toBe(true);
        expect(byName.has('_substrat_migrations')).toBe(true);
        // SQLite's own internals are NOT dumped (auto-managed, un-recreatable).
        expect(dump.tables.some((t) => t.name.startsWith('sqlite_'))).toBe(false);
      });

      it('is complete — every introspected table (minus sqlite internals) is present', async () => {
        const tables = await host.admin.listScopeTables(staff, t1, s1);
        const dump = await host.admin.exportScope(staff, t1, s1);
        const dumped = new Set(dump.tables.map((t) => t.name));
        for (const t of tables) {
          if (t.name.startsWith('sqlite_')) continue;
          // A derived search index (#827) is introspectable but deliberately NOT
          // dumped: its shadow tables cannot be replayed, and the import rebuilds
          // the whole index from the content tables it loads. Excluded here, and
          // asserted positively below, so the exemption is a contract rather than
          // a hole this loop happens not to notice.
          if (isSearchIndexTable(t.name)) continue;
          // The wire nonce store is store-local (RFC wire-signing §4): never dumped, asserted below.
          if (isWireNonceTable(t.name)) continue;
          expect(dumped.has(t.name)).toBe(true);
        }
        expect(dump.tables.some((t) => isSearchIndexTable(t.name))).toBe(false);
        expect(dump.tables.some((t) => isWireNonceTable(t.name))).toBe(false);
        // The vertical table's rows are dumped in full (count matches introspection).
        const marker = dump.tables.find((t) => t.name === 'marker')!;
        const introMarker = tables.find((t) => t.name === 'marker')!;
        expect(marker.rows.length).toBe(introMarker.rowCount);
      });

      it('fails closed on a mismatched (tenantId, scopeId) pair (K-3)', async () => {
        await expect(host.admin.exportScope(staff, t2, s1)).rejects.toThrow();
      });
    });

    // -- subject erasure (#37, master-plan §5.3) ------------------------------
    //
    // `piiClass` has been enforced at the type level since the contracts package existed —
    // an event carrying PII cannot be declared without a `subjectId`, because
    // "crypto-shredding must be able to key the erasure". These are that erasure, and
    // every adapter owes all of it.
    //
    // The mechanism splits the way the STORES split. Tier 1 is mutable, so erasing there
    // is redaction: the payload goes, the envelope stays. A platform-retained COPY is not
    // mutable — that is what a backup IS — so erasing there is cryptographic: the copy was
    // sealed per-subject on the way out, and destroying that key reaches backwards into
    // every copy already taken. Both halves are asserted here; what a dump looks like
    // after each is `sealDump`/`openDump`'s job (control-plane-api).

    describe('subject erasure (#37)', () => {
      /** Every outbox row for one subject, read through the module's own projection. */
      const spineFor = async (subject: string) => {
        const stub = await host.getScope(alice, t1, s1);
        const rows = (await stub.invoke('test/read-outbox', undefined)) as {
          id: string;
          subject_id: string | null;
          pii_class: string;
          payload: string | null;
        }[];
        return rows.filter((r) => r.subject_id === subject);
      };

      it('redacts the payload and KEEPS the envelope — and only for the named subject', async () => {
        const alicia = dataSubjectId.parse(ulid());
        const bruno = dataSubjectId.parse(ulid());
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/emit-event', { subject: alicia, secret: 'alicia-was-here' });
        await stub.invoke('test/emit-event', { subject: bruno, secret: 'bruno-was-here' });

        const before = await spineFor(alicia);
        expect(before).toHaveLength(1);
        expect(before[0]!.payload).toContain('alicia-was-here');

        const receipt = await host.admin.shredSubject(staff, t1, s1, alicia);
        expect(receipt.subjectId).toBe(alicia);
        expect(receipt.eventsRedacted).toBe(1);
        expect(receipt.tombstoned).toBe(true);

        // The payload is gone. The ENVELOPE is not: master-plan §5.3 keeps the
        // pseudonymous key and the transaction fact, so a timeline still shows that
        // something happened, to what, and when — it no longer shows what was said.
        const after = await spineFor(alicia);
        expect(after).toHaveLength(1);
        expect(after[0]!.payload).toBeNull();
        expect(after[0]!.id).toBe(before[0]!.id);
        expect(after[0]!.pii_class).toBe('pseudonymous');
        expect(after[0]!.subject_id).toBe(alicia);

        // The other subject is untouched — an erasure that over-reaches is its own bug.
        const others = await spineFor(bruno);
        expect(others[0]!.payload).toContain('bruno-was-here');
      });

      it('is idempotent — a re-run erases nothing and still reports the tombstone', async () => {
        const subject = dataSubjectId.parse(ulid());
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/emit-event', { subject, secret: 'once' });

        const first = await host.admin.shredSubject(staff, t1, s1, subject);
        expect(first.eventsRedacted).toBe(1);
        // A retry after a crash must converge rather than double-count or throw: the
        // payloads are already null and the key is already destroyed.
        const second = await host.admin.shredSubject(staff, t1, s1, subject);
        expect(second.eventsRedacted).toBe(0);
        expect(second.keyDestroyed).toBe(false);
        expect(second.tombstoned).toBe(true);
      });

      it('seals and opens a payload under the subject who owns it', async () => {
        const subject = dataSubjectId.parse(ulid());
        const sealed = await host.admin.sealSubjectPayloads(staff, t1, s1, [
          { subjectId: subject, plaintext: '{"note":"only for them"}' },
        ]);
        expect(sealed[0]).not.toBeNull();
        // Sealed means sealed: the plaintext is not sitting in the envelope.
        expect(sealed[0]!.ciphertext).not.toContain('only for them');

        const opened = await host.admin.openSubjectPayloads(staff, t1, s1, [
          { subjectId: subject, sealed: sealed[0]! },
        ]);
        expect(opened[0]).toBe('{"note":"only for them"}');
      });

      it('after a shred: what was sealed no longer opens, and nothing may be re-sealed', async () => {
        const subject = dataSubjectId.parse(ulid());
        const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s1, [
          { subjectId: subject, plaintext: 'in the backup' },
        ]);

        await host.admin.shredSubject(staff, t1, s1, subject);

        // THE property. The ciphertext is untouched — it is still sitting in whatever copy
        // it was written to — and it is now permanently unreadable. This is the only
        // mechanism that reaches into an immutable store, which is why it exists.
        const opened = await host.admin.openSubjectPayloads(staff, t1, s1, [
          { subjectId: subject, sealed: sealed! },
        ]);
        expect(opened[0]).toBeNull();

        // And the tombstone holds: a LATER export must not mint this subject a fresh
        // working key. Without this, the next backup would quietly undo the erasure.
        const resealed = await host.admin.sealSubjectPayloads(staff, t1, s1, [
          { subjectId: subject, plaintext: 'in the backup' },
        ]);
        expect(resealed[0]).toBeNull();
      });

      it('leaves a different subject in the same scope fully readable', async () => {
        const shredded = dataSubjectId.parse(ulid());
        const spared = dataSubjectId.parse(ulid());
        const [a, b] = await host.admin.sealSubjectPayloads(staff, t1, s1, [
          { subjectId: shredded, plaintext: 'theirs' },
          { subjectId: spared, plaintext: 'not theirs' },
        ]);
        await host.admin.shredSubject(staff, t1, s1, shredded);

        const opened = await host.admin.openSubjectPayloads(staff, t1, s1, [
          { subjectId: shredded, sealed: a! },
          { subjectId: spared, sealed: b! },
        ]);
        // Per-subject keys, not a per-scope one: erasing a person must not cost the
        // backup its ability to restore everyone else.
        expect(opened[0]).toBeNull();
        expect(opened[1]).toBe('not theirs');
      });

      it('an event drained to the lake before an erasure cannot be opened after it, and nothing after it is shipped readable (#3464)', async () => {
        // Its own scope: the drain ships every undrained row, and the redrain reopens them all.
        const sLake = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: sLake, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, sLake);
        const stub = await host.getScope(alice, t1, sLake);
        const subject = dataSubjectId.parse(ulid());
        await stub.invoke('test/emit-event', { subject, secret: 'drained-before-the-erasure' });
        await stub.invoke('test/emit-event');

        const lake: DrainedEvent[] = [];
        const sink = { ship: async (_scope: unknown, batch: DrainedEvent[]) => (lake.push(...batch), { ref: 'lake' }) };
        const drain = () => drainScopeEvents(host, { actor: staff }, sink, { tenantId: t1, scopeId: sLake, budget: 200 });
        const ofSubject = () => lake.filter((e) => e.subjectId === subject);
        expect((await drain()).shipped).toBe(2);

        // Sealed on the way out; the event with no personal data is not.
        const [shipped] = ofSubject();
        expect(JSON.stringify(shipped)).not.toContain('drained-before-the-erasure');
        expect(lake.find((e) => e.subjectId === undefined)!.payload).toEqual({ hello: 'world' });
        const cell = lakeSealedPayload.parse(shipped!.payload).__sealed;
        const open = () => host.admin.openSubjectPayloads(staff, t1, sLake, [{ subjectId: subject, sealed: cell }]);
        expect(JSON.parse((await open())[0]!)).toEqual({ hello: 'world', secret: 'drained-before-the-erasure' });

        await host.admin.shredSubject(staff, t1, sLake, subject);
        // THE property: the lake's copy is untouched and no longer opens.
        expect(await open()).toEqual([null]);

        // After the tombstone: a new event about them, and a redrain re-shipping the old one,
        // both leave with no payload. The sealer refuses rather than minting them a key.
        await stub.invoke('test/emit-event', { subject, secret: 'emitted-after-the-erasure' });
        // Reopened just past the drain's stamp, once the clock is past it too (a future instant is refused).
        const past = Date.now() + 1;
        while (Date.now() <= past) await new Promise((r) => setTimeout(r, 1));
        await host.admin.redrainEvents(staff, t1, sLake, { drainedBefore: new Date(past).toISOString() });
        lake.length = 0;
        expect((await drain()).shipped).toBe(3);
        // The redacted one decodes with no payload, the refused one with null: the sink writes both as null.
        expect(ofSubject().map((e) => e.payload ?? null)).toEqual([null, null]);
        expect(await host.admin.sealSubjectPayloads(staff, t1, sLake, [{ subjectId: subject, plaintext: 'x' }])).toEqual([null]);
      });

      it('fails closed on a mismatched (tenantId, scopeId) pair (K-3)', async () => {
        const subject = dataSubjectId.parse(ulid());
        // Naming another tenant's scope must not reach its keys — or erase in it.
        await expect(host.admin.shredSubject(staff, t2, s1, subject)).rejects.toThrow();
        await expect(
          host.admin.sealSubjectPayloads(staff, t2, s1, [{ subjectId: subject, plaintext: 'x' }]),
        ).rejects.toThrow();
      });

      it('redacts a failed delivery\'s error about the subject\'s event, and only that (#1632)', async () => {
        // A consumer's or executor's throw can quote the payload it choked on, and it lands
        // in `_substrat_deliveries.error` beside the event's id. Keyed by event id, so the
        // outbox's own predicate names exactly the rows to rewrite. Planted through a
        // restore because making a real consumer fail on a chosen event is a different
        // suite's business; the rows are the adapter's own export, plus two deliveries.
        const alicia = dataSubjectId.parse(ulid());
        const bruno = dataSubjectId.parse(ulid());
        const src = await host.getScope(alice, t1, s1);
        await src.invoke('test/emit-event', { subject: alicia, secret: 'alicia-was-here' });
        await src.invoke('test/emit-event', { subject: bruno, secret: 'bruno-was-here' });
        const rows = (await src.invoke('test/read-outbox', undefined)) as { id: string; subject_id: string | null }[];
        const eventOf = (subject: string) => rows.find((r) => r.subject_id === subject)!.id;

        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, s);
        const backup = await host.admin.exportScope(staff, t1, s1);
        const deliveries = backup.tables.find((t) => t.name === '_substrat_deliveries');
        expect(deliveries).toBeDefined();
        const plant = (eventId: string, error: string | null, consumer: string) =>
          deliveries!.columns.map((c) =>
            ({
              event_id: eventId,
              consumer_module: consumer,
              delivered_at: '2026-09-20T00:00:00.000Z',
              error,
              attempts: 1,
            })[c] ?? null,
          );
        await host.restoreScope(staff, t1, s, {
          ...backup,
          scopeId: s,
          tables: backup.tables.map((t) =>
            t === deliveries
              ? {
                  ...t,
                  rows: [
                    ...t.rows,
                    plant(eventOf(alicia), 'consumer choked on alicia-was-here', '@test/dead-a'),
                    plant(eventOf(alicia), null, '@test/delivered-a'),
                    plant(eventOf(bruno), 'consumer choked on bruno-was-here', '@test/dead-b'),
                  ],
                }
              : t,
          ),
        });

        await host.admin.shredSubject(staff, t1, s, alicia);

        const dump = await host.admin.exportScope(staff, t1, s);
        const table = dump.tables.find((t) => t.name === '_substrat_deliveries')!;
        const col = (row: unknown[], c: string) => row[table.columns.indexOf(c)];
        const by = (consumer: string) => table.rows.find((r) => col(r, 'consumer_module') === consumer)!;
        expect(JSON.stringify(table.rows)).not.toContain('alicia-was-here');
        expect(col(by('@test/dead-a'), 'error')).toBe(REDACTED_DELIVERY_NOTE);
        // A delivered row stays delivered — a note there would read as dead-lettered.
        expect(col(by('@test/delivered-a'), 'error')).toBeNull();
        // The other subject's failure still says what it said.
        expect(col(by('@test/dead-b'), 'error')).toBe('consumer choked on bruno-was-here');
      });

      // -- the spine's OTHER copy of an event (#1600) -------------------------
      //
      // `_substrat_platform_requests` holds whole `DomainEvent`s. A CP-less host cannot
      // run a connector, so each delivery becomes a `connector:<provider>` intent whose
      // payload is the entire envelope, payload included — deliberately fat, because the
      // platform's handler needs what the in-process handler would have been handed. And
      // nothing ever deletes those rows: `listPlatformRequestHistory` exists precisely so
      // a settled one stays readable. For a year the redaction reached the outbox and not
      // this, so a shredded subject's name sat in the live scope database, and in every
      // export, backup and PITR window taken from it afterwards.
      //
      // These drive the intent through `ctx.requestPlatform` with the exact payload the
      // CP-less router writes (`{ executorId, event }`, `connectorDispatchPayload`), which
      // is the one shape both adapters can be held to — the routing itself only exists on
      // the Durable-Object host, and `connector-route.test.ts` asserts that what it really
      // writes is a payload this redaction selects.
      describe('the intent journal (#1600)', () => {
        /** The whole spine envelope, as an intent embeds it. Parsed, so the fixture IS one. */
        const envelopeFor = (subject: string, said: string) =>
          domainEvent.parse({
            id: eventId.parse(ulid()),
            type: 'protocol.signatures-requested',
            schemaVersion: 1,
            occurredAt: instant.parse(new Date().toISOString()),
            tenantId: t1,
            scopeId: s1,
            actor: { system: '@substrat-run/engine-protocol' },
            entity: { entityType: 'protocol', entityId: ulid() },
            piiClass: 'direct',
            subjectId: subject,
            payload: { senderParty: { label: said }, parties: [{ label: said }] },
          });

        /** Enqueue one routed-connector-shaped intent and hand back its id. */
        const routeIntent = async (kind: string, subject: string, said: string) => {
          const scope = await host.getScope(alice, t1, s1);
          const id = await scope.invoke<string>('platform/request', {
            kind,
            payload: { executorId: 'signer', event: envelopeFor(subject, said) },
          });
          return id as PlatformRequestId;
        };

        const journal = async (kind: string): Promise<PlatformRequest[]> =>
          whole(await host.listPlatformRequestHistory(t1, s1, { kind }));

        /** A kind that is not a connector delivery: an intent whose payload is the person's data. */
        const copyKind = () => `erasure-copy-${ulid()}`;

        // A connector delivery an erasure empties stays pending (it goes on without the event
        // payload), so each test's are settled after it, or they would hold the scope's pending
        // slots for the rest of the run.
        afterEach(async () => {
          for (const r of whole(await host.listPlatformRequests(t1, s1))) {
            if (r.kind.startsWith('connector:erasure-')) await host.settlePlatformRequest(t1, s1, r.id, { status: 'done' });
          }
        });

        it('redacts the routed copy of the event, and leaves the neighbour intact', async () => {
          // A distinct kind per test: this scope's journal is shared with every other
          // suite that enqueues, and `connector:<provider>` IS a family of kinds.
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const spared = dataSubjectId.parse(ulid());
          const theirs = await routeIntent(kind, erased, 'Anna Ek');
          const neighbour = await routeIntent(kind, spared, 'Bo Lund');

          const before = await journal(kind);
          expect(JSON.stringify(before.find((r) => r.id === theirs))).toContain('Anna Ek');

          const receipt = await host.admin.shredSubject(staff, t1, s1, erased);

          const after = await journal(kind);
          const mine = after.find((r) => r.id === theirs)!;
          // THE property, asserted before the receipt that claims it: no trace of the
          // name, anywhere in the row.
          expect(JSON.stringify(mine)).not.toContain('Anna Ek');
          // And the positive twin, without which a redact-everything bug passes the
          // line above: the intent belonging to somebody else still says what it said,
          // and is still waiting to be drained.
          const other = after.find((r) => r.id === neighbour)!;
          expect(JSON.stringify(other)).toContain('Bo Lund');
          expect(other.status).toBe('pending');
          expect(receipt.intentsRedacted).toBe(1);
          // Settled afterwards so this test does not spend one of the scope's 32 pending
          // slots for the rest of the run.
          await host.settlePlatformRequest(t1, s1, neighbour, { status: 'done' });
        });

        it('keeps the envelope — the row is still there, still listed, still dated', async () => {
          const kind = copyKind();
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          const before = (await journal(kind)).find((r) => r.id === id)!;

          await host.admin.shredSubject(staff, t1, s1, erased);

          const after = (await journal(kind)).find((r) => r.id === id);
          // The retention is intended, so the redaction must not become a delete: what
          // this row proves — that something was asked of the platform, by whom, and
          // when — is the audit trail, and it survives the erasure of what was said.
          expect(after).toBeDefined();
          expect(after!.kind).toBe(kind);
          expect(after!.requestedAt).toBe(before.requestedAt);
          expect(after!.requestedBy).toEqual(before.requestedBy);
          // Obviously redacted rather than plausible data — a reader must not need the
          // kind's schema to see that the content is gone.
          expect(after!.payload).toEqual({
            [REDACTED_INTENT_MARKER]: expect.objectContaining({
              reason: 'subject-erasure',
              subjectId: erased,
            }),
          });
        });

        it('never leaves a redacted intent drainable — a pending one that is not a connector delivery settles failed', async () => {
          const kind = copyKind();
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          expect((whole(await host.listPlatformRequests(t1, s1))).some((r) => r.id === id)).toBe(true);

          await host.admin.shredSubject(staff, t1, s1, erased);

          // Redacting and leaving it pending would hand the drain a tombstone to execute;
          // leaving it pending and intact would keep the name. `failed` is the truthful
          // terminal state — the delivery did not happen and now cannot.
          const settled = (await journal(kind)).find((r) => r.id === id)!;
          expect(settled.status).toBe('failed');
          expect(settled.settledAt).not.toBeNull();
          expect(settled.lastError).toContain('subject erasure');
          const stillPending = whole(await host.listPlatformRequests(t1, s1));
          expect(stillPending.some((r) => r.id === id)).toBe(false);
        });

        it('redacts what the provider said back, not only what we sent', async () => {
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          // #618 made a provider's own sentence readable on the journal, which is exactly
          // why it can quote the person back at us. An erasure that emptied `payload` and
          // left a name two columns over is the same defect, one column to the right.
          await host.settlePlatformRequest(t1, s1, id, {
            status: 'failed',
            lastError: 'HTTP 409: Anna Ek requires a valid personal number field',
          });

          await host.admin.shredSubject(staff, t1, s1, erased);

          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(after.lastError).toBe(CONNECTOR_DELIVERY_SETTLED_REDACTED_NOTE);
          // Already settled, so the redaction does not re-date it or reopen it.
          expect(after.status).toBe('failed');
        });

        it('redacts `result` and `last_failure` too — the provider\'s answer is content (#1632)', async () => {
          // #1600 spared `result` as envelope, reasoning from a routed dispatch whose result
          // is `{ eventId }`. But `result` is whatever the drain's handler returned, and a
          // connector's return is the provider's answer about delivering THIS person's data
          // — `last_error`'s reason, one column over. `last_failure` carries no text, and
          // goes because it is `last_error`'s attribution: kept, `origin: 'provider'` would
          // caption the platform's redaction note as the provider's words.
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          await host.settlePlatformRequest(t1, s1, id, {
            status: 'failed',
            result: { documentId: 'doc-1', signer: 'Anna Ek' },
            lastError: 'HTTP 409: Anna Ek requires a valid personal number field',
            failure: { origin: 'provider', code: null, permission: null },
          });
          const before = (await journal(kind)).find((r) => r.id === id)!;
          expect(JSON.stringify(before.result)).toContain('Anna Ek');
          expect(before.failure?.origin).toBe('provider');

          await host.admin.shredSubject(staff, t1, s1, erased);

          const after = (await journal(kind)).find((r) => r.id === id)!;
          // THE property: no trace of the name anywhere in the row.
          expect(JSON.stringify(after)).not.toContain('Anna Ek');
          // What replaced it says what happened, in the payload's own convention.
          expect(after.result).toEqual({
            [REDACTED_INTENT_MARKER]: expect.objectContaining({
              reason: 'subject-erasure',
              subjectId: erased,
            }),
          });
          expect(after.lastError).toContain('subject erasure');
          expect(after.failure).toBeNull();
          // Envelope survives: still failed, still dated, still decodes whole.
          expect(after.status).toBe('failed');
          expect(after.settledAt).toBe(before.settledAt);
          expect(after.decodeError).toBeUndefined();
        });

        it('leaves a NULL `result` NULL, and a neighbour\'s result and attribution intact', async () => {
          // A tombstone where there was no result would claim an answer nobody gave. And
          // the twin that stops a redact-every-result bug passing the test above.
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const spared = dataSubjectId.parse(ulid());
          const mine = await routeIntent(kind, erased, 'Anna Ek');
          const theirs = await routeIntent(kind, spared, 'Bo Lund');
          await host.settlePlatformRequest(t1, s1, mine, { status: 'failed', lastError: 'no answer' });
          await host.settlePlatformRequest(t1, s1, theirs, {
            status: 'failed',
            result: { signer: 'Bo Lund' },
            lastError: 'HTTP 409: Bo Lund requires a valid personal number field',
            failure: { origin: 'provider', code: null, permission: null },
          });

          await host.admin.shredSubject(staff, t1, s1, erased);

          const after = await journal(kind);
          expect(after.find((r) => r.id === mine)!.result).toBeNull();
          const other = after.find((r) => r.id === theirs)!;
          expect(other.result).toEqual({ signer: 'Bo Lund' });
          expect(other.lastError).toContain('Bo Lund');
          expect(other.failure).toEqual({ origin: 'provider', code: null, permission: null });
        });

        it('refuses a stale drain settling a row the erasure already redacted', async () => {
          // The drain reads pending rows, runs the handler, then settles — so a settle can
          // arrive after the erasure landed, carrying a provider's reply that quotes the
          // person. Settling by id alone wrote that name back into `last_error` on a row
          // whose payload had just been emptied. The settle is a compare-and-set on
          // `pending`, so the stale pass is ignored rather than undoing the erasure.
          //
          // What this does NOT claim to stop is the DELIVERY: a handler that already read
          // the payload has it. Only the writeback onto the redacted row is refused.
          const kind = copyKind();
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');

          await host.admin.shredSubject(staff, t1, s1, erased);

          await host.settlePlatformRequest(t1, s1, id, {
            status: 'done',
            result: { eventId: 'delivered-before-the-shred' },
            lastError: 'HTTP 409: Anna Ek requires a valid personal number field',
          });

          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(JSON.stringify(after)).not.toContain('Anna Ek');
          // The erasure's own settlement stands; the stale pass changed nothing at all.
          expect(after.status).toBe('failed');
          expect(after.result).toBeNull();
          expect(after.attempts).toBe(0);
        });

        it('spares an intent whose embedded event is classified `none`', async () => {
          // The outbox spares such an event even when it names the subject, so a COPY of
          // it judged more harshly than its original would be incoherent, not stricter.
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const scope = await host.getScope(alice, t1, s1);
          const id = (await scope.invoke<string>('platform/request', {
            kind,
            payload: {
              executorId: 'signer',
              event: {
                ...envelopeFor(erased, 'Anna Ek'),
                piiClass: 'none',
                payload: { reference: 'nothing about anybody' },
              },
            },
          })) as PlatformRequestId;

          const receipt = await host.admin.shredSubject(staff, t1, s1, erased);
          expect(receipt.intentsRedacted).toBe(0);
          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(JSON.stringify(after.payload)).toContain('nothing about anybody');
          await host.settlePlatformRequest(t1, s1, id, { status: 'done' });
        });

        for (const [what, kindOf] of [['a tombstone', copyKind], ['an emptied delivery', () => `connector:erasure-${ulid()}`]] as const) {
          it(`is idempotent — a second shred finds ${what} and changes nothing`, async () => {
            const kind = kindOf();
            const erased = dataSubjectId.parse(ulid());
            const id = await routeIntent(kind, erased, 'Anna Ek');

            expect((await host.admin.shredSubject(staff, t1, s1, erased)).intentsRedacted).toBe(1);
            const once = (await journal(kind)).find((r) => r.id === id)!;
            // What is left names the subject, so it survives the candidate read and is
            // declined by the predicate — which is the property, not a lucky shape.
            expect((await host.admin.shredSubject(staff, t1, s1, erased)).intentsRedacted).toBe(0);
            const twice = (await journal(kind)).find((r) => r.id === id)!;
            expect(twice).toEqual(once);
          });
        }

        // -- a routed connector delivery goes on without the event payload ------------
        //
        // The connector is handed the event as any consumer of the emptied outbox row is: the
        // envelope, without the payload. A delivery still pending stays pending, and its text
        // goes; a pass that read it before the erasure, settling after, writes back no text.

        it('keeps a pending connector delivery pending, with the event payload gone and the envelope kept', async () => {
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          await host.settlePlatformRequest(t1, s1, id, {
            status: 'pending',
            lastError: 'HTTP 503: Anna Ek is busy',
            failure: { origin: 'provider', code: null, permission: null },
          });
          const before = (await journal(kind)).find((r) => r.id === id)!;

          const receipt = await host.admin.shredSubject(staff, t1, s1, erased);

          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(JSON.stringify(after)).not.toContain('Anna Ek');
          expect(receipt.intentsRedacted).toBe(1);
          const { payload: _gone, ...envelope } = (before.payload as { event: Record<string, unknown> }).event;
          expect(after.payload).toEqual({ executorId: 'signer', event: { ...envelope, payload: null } });
          expect(after).toMatchObject({ status: 'pending', attempts: before.attempts, settledAt: null, result: null, failure: null });
          expect(after.lastError).toBe(CONNECTOR_DELIVERY_REDACTED_NOTE);
          expect(whole(await host.listPlatformRequests(t1, s1)).some((r) => r.id === id)).toBe(true);
        });

        it('a pass that read the delivery before the erasure settles it once, and writes back no text', async () => {
          // The drain read the row whole, ran the handler, and settles after the erasure landed:
          // the request is over (so nothing runs it again), and the reply, which can quote the
          // person, is not journaled. Nothing a settle writes puts the payload back.
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          await host.admin.shredSubject(staff, t1, s1, erased);
          const emptied = (await journal(kind)).find((r) => r.id === id)!;

          await host.settlePlatformRequest(t1, s1, id, {
            status: 'done',
            result: { eventId: 'delivered-before-the-shred' },
            lastError: 'HTTP 200 with a warning: Anna Ek has no personal number',
          });

          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(JSON.stringify(after)).not.toContain('Anna Ek');
          expect(after).toMatchObject({ status: 'done', attempts: 1, lastError: CONNECTOR_DELIVERY_SETTLED_NOTE, result: null });
          expect(after.payload).toEqual(emptied.payload);
          expect(whole(await host.listPlatformRequests(t1, s1)).some((r) => r.id === id)).toBe(false);
        });

        it('a failed settle of an emptied delivery keeps its status and attribution, and no text', async () => {
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const id = await routeIntent(kind, erased, 'Anna Ek');
          await host.admin.shredSubject(staff, t1, s1, erased);

          await host.settlePlatformRequest(t1, s1, id, {
            status: 'failed',
            lastError: 'invalid payload: expected object, received undefined',
            failure: { origin: 'platform', code: 'validation_failed', permission: null },
          });

          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(after).toMatchObject({ status: 'failed', lastError: CONNECTOR_DELIVERY_SETTLED_NOTE });
          expect(after.failure).toEqual({ origin: 'platform', code: 'validation_failed', permission: null });
          expect(after.settledAt).not.toBeNull();
        });

        it('cleans the text beside a delivery whose event never had a payload, once', async () => {
          // A settle from before this release wrote text onto such a row; this one writes none. The
          // row is planted through a restore, as an older host left it.
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const scope = await host.getScope(alice, t1, s1);
          const id = (await scope.invoke<string>('platform/request', {
            kind,
            payload: { executorId: 'signer', event: { ...envelopeFor(erased, 'x'), payload: null } },
          })) as PlatformRequestId;
          await host.settlePlatformRequest(t1, s1, id, { status: 'pending', result: { signer: 'Anna Ek' }, lastError: 'HTTP 503: Anna Ek is busy' });
          // This release's settle kept no text on it.
          expect(JSON.stringify((await journal(kind)).find((r) => r.id === id))).not.toContain('Anna Ek');

          const s = scopeId.parse(ulid());
          await host.provisionScope(staff, { tenantId: t1, scopeId: s, jurisdiction: 'eu', vertical: 'connector-vertical' });
          await host.admin.activateScope(staff, t1, s);
          const backup = await host.admin.exportScope(staff, t1, s1);
          const requests = backup.tables.find((t) => t.name === '_substrat_platform_requests')!;
          const col = (c: string) => requests.columns.indexOf(c);
          await host.restoreScope(staff, t1, s, {
            ...backup,
            scopeId: s,
            tables: backup.tables.map((t) =>
              t === requests
                ? {
                    ...t,
                    rows: t.rows.map((r) => {
                      if (r[col('id')] !== id) return r;
                      const old = [...r];
                      old[col('last_error')] = 'HTTP 503: Anna Ek is busy';
                      old[col('result')] = JSON.stringify({ signer: 'Anna Ek' });
                      return old;
                    }),
                  }
                : t,
            ),
          });
          const restored = async () =>
            whole(await host.listPlatformRequestHistory(t1, s, { kind })).find((r) => r.id === id)!;
          expect(JSON.stringify(await restored())).toContain('Anna Ek');

          expect((await host.admin.shredSubject(staff, t1, s, erased)).intentsRedacted).toBe(1);
          const once = await restored();
          expect(JSON.stringify(once)).not.toContain('Anna Ek');
          expect(once).toMatchObject({ status: 'pending', lastError: CONNECTOR_DELIVERY_REDACTED_NOTE });
          expect((await host.admin.shredSubject(staff, t1, s, erased)).intentsRedacted).toBe(0);
          expect(await restored()).toEqual(once);
          await host.settlePlatformRequest(t1, s, id, { status: 'done' });
        });

        it('tombstones and cancels a connector-kind intent in any shape but the platform\'s own', async () => {
          const kind = `connector:erasure-${ulid()}`;
          const erased = dataSubjectId.parse(ulid());
          const scope = await host.getScope(alice, t1, s1);
          const id = (await scope.invoke<string>('platform/request', {
            kind,
            payload: { executorId: 'signer', event: envelopeFor(erased, 'x'), note: 'Anna Ek' },
          })) as PlatformRequestId;

          await host.admin.shredSubject(staff, t1, s1, erased);

          const after = (await journal(kind)).find((r) => r.id === id)!;
          expect(JSON.stringify(after)).not.toContain('Anna Ek');
          expect(after.status).toBe('failed');
          expect(after.payload).toEqual({ [REDACTED_INTENT_MARKER]: expect.objectContaining({ subjectId: erased }) });
        });

        it('a settle of a connector delivery nobody erased journals its text as before', async () => {
          const kind = `connector:erasure-${ulid()}`;
          const id = await routeIntent(kind, dataSubjectId.parse(ulid()), 'Bo Lund');
          await host.settlePlatformRequest(t1, s1, id, { status: 'failed', lastError: 'HTTP 409: Bo Lund requires a valid personal number field' });
          expect((await journal(kind)).find((r) => r.id === id)!.lastError).toBe('HTTP 409: Bo Lund requires a valid personal number field');
        });

        // -- the free-text copies (#1632) ---------------------------------------
        //
        // The directory keeps failure text about a scope: an ops failure's message, its
        // issue's newest exemplar, a sweep record's error. The drain's failure row quotes the
        // intent it gave up on, so a row about a tombstoned intent is a copy of redacted text;
        // anything else is reached only when it names the subject's id.
        describe('the directory\'s failure text, and a queued sweep record (#1632)', () => {
          const op = (name: string) => `intent.erasure-${name}-${ulid()}`;
          const fail = (
            operation: string,
            message: string,
            tenant: TenantId | null = t1,
            scope: ScopeId | null = s1,
          ) =>
            host.admin.recordOpsFailure({
              actor: staff,
              operation,
              stage: 'terminal',
              tenantId: tenant,
              scopeId: scope,
              message,
            });
          const failureOf = async (operation: string) =>
            (await host.admin.listOpsFailures(staff, { operation }))[0]!;
          const issueOf = async (operation: string) =>
            (await host.admin.listIssues(staff, { operation }))[0]!;
          const sweepOf = async (unit: string) => (await host.admin.listSweepRuns(staff, { unit }))[0]!;
          const snapshot = async (ops: Record<string, string>, units: Record<string, string>) => {
            const out: Record<string, unknown> = {};
            for (const [k, o] of Object.entries(ops)) {
              out[`failure:${k}`] = await failureOf(o);
              out[`issue:${k}`] = await issueOf(o);
            }
            for (const [k, u] of Object.entries(units)) out[`sweep:${k}`] = await sweepOf(u);
            return out;
          };

          it('redacts the subject\'s failure text, and leaves every other row as it was', async () => {
            const kind = `connector:erasure-${ulid()}`;
            const erased = dataSubjectId.parse(ulid());
            const spared = dataSubjectId.parse(ulid());
            const linked = await routeIntent(kind, erased, 'Anna Ek');
            const unlinked = await routeIntent(kind, spared, 'Bo Lund');
            const ops = {
              linked: op('linked'),
              byId: op('by-id'),
              platform: op('platform'),
              spared: op('spared'),
              otherTenant: op('other-tenant'),
              unlinked: op('unlinked'),
              nameOnly: op('name-only'),
            };
            await fail(ops.linked, platformIntentFailureMessage(linked, 'failed: HTTP 409: Anna Ek needs a personal number'));
            await fail(ops.byId, `schedule threw on contact ${erased} (Anna Ek)`);
            await fail(ops.platform, `digest named contact ${erased}`, null, null);
            await fail(ops.spared, `schedule threw on contact ${spared} (Bo Lund)`);
            await fail(ops.otherTenant, `schedule threw on contact ${erased}`, t2, null);
            await fail(ops.unlinked, platformIntentFailureMessage(unlinked, 'failed: HTTP 409: Bo Lund needs a personal number'));
            await fail(ops.nameOnly, 'schedule threw: Anna Ek has no postal address');
            const units = {
              byId: `${s1}:erasure/by-id-${ulid()}`,
              spared: `${s1}:erasure/spared-${ulid()}`,
              otherTenant: `${s1}:erasure/other-tenant-${ulid()}`,
            };
            const sweep = (unit: string, error: string, tenant: TenantId = t1) =>
              host.admin.recordSweepRun({
                kind: 'schedule',
                unit,
                outcome: 'failed',
                tenantId: tenant,
                scopeId: tenant === t1 ? s1 : null,
                operation: 'erasure/run',
                error,
              });
            await sweep(units.byId, `contact ${erased} (Anna Ek) bounced`);
            await sweep(units.spared, `contact ${spared} (Bo Lund) bounced`);
            await sweep(units.otherTenant, `contact ${erased} bounced`, t2);
            const before = await snapshot(ops, units);

            await host.admin.shredSubject(staff, t1, s1, erased);

            const after = await snapshot(ops, units);
            // Text about the subject: the drain's row about a tombstoned intent, and every row
            // in this tenant (or the platform's own) that names the subject's id.
            for (const k of ['linked', 'byId', 'platform']) {
              expect(after[`failure:${k}`]).toEqual({ ...(before[`failure:${k}`] as object), message: REDACTED_FAILURE_NOTE });
              // The platform's own exemplar is attributed as the platform's, and goes on a
              // direct id match exactly as its ops-failure row does.
              expect(after[`issue:${k}`]).toEqual({ ...(before[`issue:${k}`] as object), lastMessage: REDACTED_FAILURE_NOTE });
            }
            expect(after['sweep:byId']).toEqual({ ...(before['sweep:byId'] as object), error: REDACTED_FAILURE_NOTE });
            // The twins: another subject's text, another tenant's row, a drain row about an
            // intent the erasure did not touch — and the documented residual, a sentence that
            // names the person with neither their id nor an intent link (§13.1).
            for (const k of ['spared', 'otherTenant', 'unlinked', 'nameOnly']) {
              expect(after[`failure:${k}`]).toEqual(before[`failure:${k}`]);
              expect(after[`issue:${k}`]).toEqual(before[`issue:${k}`]);
            }
            expect(after['sweep:spared']).toEqual(before['sweep:spared']);
            expect(after['sweep:otherTenant']).toEqual(before['sweep:otherTenant']);

            // Idempotent: the note names neither the subject nor an intent.
            await host.admin.shredSubject(staff, t1, s1, erased);
            expect(await snapshot(ops, units)).toEqual(after);
            await host.settlePlatformRequest(t1, s1, unlinked, { status: 'done' });
          });

          it('reaches a drain failure recorded after an earlier erasure tombstoned its intent', async () => {
            // An erasure that crashed between its scope half and its directory half, re-run:
            // the intent is already a tombstone, so the link has to come from every tombstone
            // in the journal and not only the ones this pass wrote.
            const kind = `connector:erasure-${ulid()}`;
            const erased = dataSubjectId.parse(ulid());
            const id = await routeIntent(kind, erased, 'Anna Ek');
            await host.admin.shredSubject(staff, t1, s1, erased);
            const operation = op('late');
            await fail(operation, platformIntentFailureMessage(id, 'gave up after 5 drain attempts — last error: Anna Ek'));

            await host.admin.shredSubject(staff, t1, s1, erased);

            expect((await failureOf(operation)).message).toBe(REDACTED_FAILURE_NOTE);
            expect((await issueOf(operation)).lastMessage).toBe(REDACTED_FAILURE_NOTE);
          });

          it('#2540: a pair filed under another tenant, whose staff text names this subject, is redacted on both', async () => {
            // The pair is the other tenant's failure, and its withheld text names this tenant's subject.
            const erased = dataSubjectId.parse(ulid());
            const operation = op('pair');
            await host.admin.recordOpsFailure({
              actor: staff,
              operation,
              stage: 'terminal',
              tenantId: t2,
              message: 'the step failed (reference r)',
              detail: `a store refused while reading contact ${erased}`,
              reference: `erase${ulid().toLowerCase()}`,
            });
            // The issue's sample is the staff text, so it is the platform's.
            expect(await exemplarOwnerOf(operation)).toEqual({ kind: 'platform', tenant: null });
            expect((await issueOf(operation)).lastMessage).toContain(erased);

            await host.admin.shredSubject(staff, t1, s1, erased);

            expect((await issueOf(operation)).lastMessage).toBe(REDACTED_FAILURE_NOTE);
            const rows = await host.admin.listOpsFailures(staff, { operation });
            // Staff's row with no tenant goes on the id match; the other tenant's row never named it.
            expect(rows.map((r) => [r.tenantId, r.message])).toEqual([
              [t2, 'the step failed (reference r)'],
              [null, REDACTED_FAILURE_NOTE],
            ]);
          });

          it("#2554: the drain's pair about a tombstoned intent is redacted on staff's row and the platform's sample too", async () => {
            const kind = `connector:erasure-${ulid()}`;
            const erased = dataSubjectId.parse(ulid());
            const spared = dataSubjectId.parse(ulid());
            const linked = await routeIntent(kind, erased, 'Anna Ek');
            const unlinked = await routeIntent(kind, spared, 'Bo Lund');
            // As the drain files it (`withheldOpsFailure`): the tenant's row says what became of the
            // intent, staff's row (no tenant, the same scope) quotes the error, marker first.
            const pair = (operation: string, id: string, error: string) =>
              host.admin.recordOpsFailure(
                withheldOpsFailure(
                  { actor: staff, operation, stage: 'terminal', tenantId: t1, scopeId: s1 },
                  platformIntentFailureMessage(id, `failed: ${error}; reference = up${ulid().toLowerCase()}`),
                  (r) => platformIntentFailureMessage(id, `failed (reference ${r})`),
                ),
              );
            const ops = { linked: op('pair-linked'), unlinked: op('pair-unlinked'), elsewhere: op('pair-elsewhere') };
            await pair(ops.linked, linked, 'HTTP 409: Anna Ek needs a personal number');
            await pair(ops.unlinked, unlinked, 'HTTP 409: Bo Lund needs a personal number');
            // The twin: a staff row naming the same intent under another scope is not this erasure's.
            await host.admin.recordOpsFailure({
              actor: staff, operation: ops.elsewhere, stage: 'terminal', tenantId: null, scopeId: s2,
              message: platformIntentFailureMessage(linked, 'failed: HTTP 409: Anna Ek'),
            });
            const rowsOf = async (operation: string) =>
              (await host.admin.listOpsFailures(staff, { operation })).map((r) => [r.tenantId, r.message]);
            const before = { linked: await rowsOf(ops.linked), unlinked: await rowsOf(ops.unlinked), elsewhere: await rowsOf(ops.elsewhere) };
            expect(before.linked[1]![1]).toMatch(/^\[upstream reference = up[0-9a-z]+\] platform intent /);
            expect(await exemplarOwnerOf(ops.linked)).toEqual({ kind: 'platform', tenant: null });

            await host.admin.shredSubject(staff, t1, s1, erased);

            // Both rows of the pair: the tenant's by the link it always had, staff's by #2554's.
            expect(await rowsOf(ops.linked)).toEqual([[t1, REDACTED_FAILURE_NOTE], [null, REDACTED_FAILURE_NOTE]]);
            expect((await issueOf(ops.linked)).lastMessage).toBe(REDACTED_FAILURE_NOTE);
            expect(await rowsOf(ops.unlinked)).toEqual(before.unlinked);
            expect((await issueOf(ops.unlinked)).lastMessage).toBe(before.unlinked[1]![1]);
            expect(await rowsOf(ops.elsewhere)).toEqual(before.elsewhere);
            await host.settlePlatformRequest(t1, s1, unlinked, { status: 'done' });
          });

          it("#2556: staff's row alone, for a withheld pass that left a tombstoned intent pending, is redacted too", async () => {
            const kind = `connector:erasure-${ulid()}`;
            const erased = dataSubjectId.parse(ulid());
            const spared = dataSubjectId.parse(ulid());
            const linked = await routeIntent(kind, erased, 'Anna Ek');
            const unlinked = await routeIntent(kind, spared, 'Bo Lund');
            // As the drain files it (`withheldStaffFailure`): no tenant, the drained scope, marker first.
            const transient = (operation: string, id: string, error: string) =>
              host.admin.recordOpsFailure({
                actor: staff,
                ...withheldStaffFailure(
                  { operation, stage: 'transient', scopeId: s1 },
                  `${error}; reference = up${ulid().toLowerCase()}`,
                  ulid(),
                  platformIntentFailureMessage(id, 'pending (the call did not complete at its deployment): '),
                ),
              });
            const ops = { linked: op('transient-linked'), unlinked: op('transient-unlinked') };
            await transient(ops.linked, linked, 'HTTP 500: Anna Ek is not on file');
            await transient(ops.unlinked, unlinked, 'HTTP 500: Bo Lund is not on file');
            const rowsOf = async (operation: string) =>
              (await host.admin.listOpsFailures(staff, { operation })).map((r) => [r.tenantId, r.message]);
            const before = await rowsOf(ops.unlinked);
            expect((await rowsOf(ops.linked))[0]![1]).toMatch(/^\[upstream reference = up[0-9a-z]+\] platform intent .* pending \(the call did not complete at its deployment\): HTTP 500: /);

            await host.admin.shredSubject(staff, t1, s1, erased);

            expect(await rowsOf(ops.linked)).toEqual([[null, REDACTED_FAILURE_NOTE]]);
            expect((await issueOf(ops.linked)).lastMessage).toBe(REDACTED_FAILURE_NOTE);
            expect(await rowsOf(ops.unlinked)).toEqual(before);
            await host.settlePlatformRequest(t1, s1, unlinked, { status: 'done' });
          });

          /** Whose an exemplar is, as the directory stores it — not on the issue read shape. */
          const exemplarOwnerOf = async (operation: string) => {
            const dump = await host.admin.exportDirectory(staff);
            const t = dump.tables.find((x) => x.name === '_substrat_issues')!;
            const row = t.rows.find((r) => r[t.columns.indexOf('operation')] === operation)!;
            return { kind: row[t.columns.indexOf('last_owner_kind')], tenant: row[t.columns.indexOf('last_tenant_id')] };
          };

          it('rewrites an issue exemplar only when its writer attributed it to the erasing tenant', async () => {
            // An issue has no tenant of its own and outlives its ops-failure rows (180 days vs
            // 90), so the writer records whose failure each exemplar copied, and erasure reads
            // that rather than the rows. Expiry is simulated by restoring a directory copy with
            // the source rows taken out — what the 90-day prune leaves behind.
            const erased = dataSubjectId.parse(ulid());
            const ops = {
              otherExpired: op('other-expired'),
              ownExpired: op('own-expired'),
              legacy: op('legacy'),
              legacyPlatform: op('legacy-platform'),
            };
            await fail(ops.otherExpired, `schedule threw on contact ${erased}`, t2, null);
            await fail(ops.ownExpired, `schedule threw on contact ${erased} (Anna Ek)`);
            await fail(ops.legacy, `schedule threw on contact ${erased} (Anna Ek)`);
            await fail(ops.legacyPlatform, `digest named contact ${erased}`, null, null);
            const copy = await host.admin.exportDirectory(staff);
            const expired = new Set(Object.values(ops));
            await host.admin.restoreDirectory(staff, {
              ...copy,
              tables: copy.tables.map((t) => {
                if (t.name === '_substrat_ops_failures') {
                  const col = t.columns.indexOf('operation');
                  return { ...t, rows: t.rows.filter((r) => !expired.has(r[col] as string)) };
                }
                if (t.name === '_substrat_issues') {
                  // Issues from before attribution that nothing could backfill: owner unknown.
                  const op = t.columns.indexOf('operation');
                  const owner = [t.columns.indexOf('last_tenant_id'), t.columns.indexOf('last_owner_kind')];
                  const legacy = new Set([ops.legacy, ops.legacyPlatform]);
                  return {
                    ...t,
                    rows: t.rows.map((r) => (legacy.has(r[op] as string) ? r.map((c, i) => (owner.includes(i) ? null : c)) : r)),
                  };
                }
                return t;
              }),
            });
            expect(await host.admin.listOpsFailures(staff, { operation: ops.ownExpired })).toEqual([]);
            const before = {
              otherExpired: await issueOf(ops.otherExpired),
              ownExpired: await issueOf(ops.ownExpired),
              legacy: await issueOf(ops.legacy),
              legacyPlatform: await issueOf(ops.legacyPlatform),
            };

            await host.admin.shredSubject(staff, t1, s1, erased);

            // Another tenant's exemplar, its rows expired: byte-equal.
            expect(await issueOf(ops.otherExpired)).toEqual(before.otherExpired);
            // This tenant's, its rows expired: the attribution is enough.
            expect(await issueOf(ops.ownExpired)).toEqual({ ...before.ownExpired, lastMessage: REDACTED_FAILURE_NOTE });
            // Owner unknown: skipped — the legacy residual (§13.1 limit 9), never a guess, whether
            // the text was a tenant's or the platform's.
            expect(await issueOf(ops.legacy)).toEqual(before.legacy);
            expect(await issueOf(ops.legacyPlatform)).toEqual(before.legacyPlatform);
          });

          it('attributes each exemplar to the failure it copied, and a newer one takes it over', async () => {
            const erased = dataSubjectId.parse(ulid());
            const shared = op('shared');
            const text = `schedule threw on contact ${erased}`;
            await fail(shared, text);
            expect(await exemplarOwnerOf(shared)).toEqual({ kind: 'tenant', tenant: t1 });
            // The same group, a newer exemplar from another tenant: the attribution moves with it.
            await fail(shared, text, t2, null);
            expect(await exemplarOwnerOf(shared)).toEqual({ kind: 'tenant', tenant: t2 });
            const exemplar = await issueOf(shared);

            await host.admin.shredSubject(staff, t1, s1, erased);

            // This tenant's own row goes; the exemplar is now another tenant's and stays.
            const rows = await host.admin.listOpsFailures(staff, { operation: shared });
            expect(rows.find((r) => r.tenantId === t1)!.message).toBe(REDACTED_FAILURE_NOTE);
            expect(rows.find((r) => r.tenantId === t2)!.message).toBe(text);
            expect(await issueOf(shared)).toEqual(exemplar);
            // And the platform's own failure leaves the platform's exemplar — never "unknown".
            await fail(shared, 'the platform failed', null, null);
            expect(await exemplarOwnerOf(shared)).toEqual({ kind: 'platform', tenant: null });
          });

          it('ages telemetry out on the scheduled pass, not only when something new is written', async () => {
            // Issues, ops failures and sweep runs prune on write, which bounds them only while
            // something is written. Erasure skips an issue of unknown owner on the promise that
            // it ages out within its retention, so a quiet directory must shed it on time too.
            // Aged by restoring a directory copy with the rows' timestamps moved past retention.
            const expired = { op: op('expired'), unit: `${s1}:erasure/expired-${ulid()}` };
            const fresh = { op: op('fresh'), unit: `${s1}:erasure/fresh-${ulid()}` };
            for (const x of [expired, fresh]) {
              await fail(x.op, 'a failure');
              await host.admin.recordSweepRun({ kind: 'schedule', unit: x.unit, outcome: 'failed', tenantId: t1, scopeId: s1, operation: 'erasure/run', error: 'x' });
            }
            const LONG_AGO = '2020-01-01T00:00:00.000Z';
            const copy = await host.admin.exportDirectory(staff);
            const age = (t: (typeof copy.tables)[number], match: string, matchCol: string, cols: string[]) => {
              const m = t.columns.indexOf(matchCol);
              const at = cols.map((c) => t.columns.indexOf(c));
              return { ...t, rows: t.rows.map((r) => (r[m] === match ? r.map((c, i) => (at.includes(i) ? LONG_AGO : c)) : r)) };
            };
            await host.admin.restoreDirectory(staff, {
              ...copy,
              tables: copy.tables.map((t) =>
                t.name === '_substrat_ops_failures' ? age(t, expired.op, 'operation', ['at'])
                : t.name === '_substrat_issues' ? age(t, expired.op, 'operation', ['first_seen', 'last_seen'])
                : t.name === '_substrat_sweep_runs' ? age(t, expired.unit, 'unit', ['at'])
                : t,
              ),
            });
            expect(await host.admin.listIssues(staff, { operation: expired.op })).toHaveLength(1);

            const report = await runPlatformSweep(host, {
              actor: staff,
              fetch: connectorTestFetch,
              sweepers: {},
              drainRetries: false,
            });

            expect(report.errors.filter((e) => e.kind === 'telemetry')).toEqual([]);
            expect(report.telemetry?.opsFailures).toBeGreaterThanOrEqual(1);
            expect(report.telemetry?.issues).toBeGreaterThanOrEqual(1);
            expect(report.telemetry?.sweepRuns).toBeGreaterThanOrEqual(1);
            expect(await host.admin.listOpsFailures(staff, { operation: expired.op })).toEqual([]);
            expect(await host.admin.listIssues(staff, { operation: expired.op })).toEqual([]);
            expect(await host.admin.listSweepRuns(staff, { unit: expired.unit })).toEqual([]);
            // The positive twin: rows inside their retention stay.
            expect(await host.admin.listOpsFailures(staff, { operation: fresh.op })).toHaveLength(1);
            expect(await host.admin.listIssues(staff, { operation: fresh.op })).toHaveLength(1);
            expect(await host.admin.listSweepRuns(staff, { unit: fresh.unit })).toHaveLength(1);
          });

          it('drains a telemetry backlog larger than the batch over passes, oldest first', async () => {
            // After a long pause or a restore the backlog can be months of rows, and one
            // unbounded DELETE over it fails on the Durable Object every tick. Each pass
            // deletes at most `limit` rows per table, so the backlog converges instead.
            await host.admin.pruneTelemetry!(staff, 100_000); // whatever earlier tests left
            const backlog = Array.from({ length: 5 }, (_, i) => ({ op: op(`backlog-${i}`), unit: `${s1}:erasure/backlog-${i}-${ulid()}` }));
            const fresh = { op: op('kept'), unit: `${s1}:erasure/kept-${ulid()}` };
            for (const x of [...backlog, fresh]) {
              await fail(x.op, 'a failure');
              await host.admin.recordSweepRun({ kind: 'schedule', unit: x.unit, outcome: 'failed', tenantId: t1, scopeId: s1, operation: 'erasure/run', error: 'x' });
            }
            const ops = new Set(backlog.map((b) => b.op));
            const units = new Set(backlog.map((b) => b.unit));
            const LONG_AGO = '2020-01-01T00:00:00.000Z';
            const copy = await host.admin.exportDirectory(staff);
            const age = (t: (typeof copy.tables)[number], match: Set<string>, matchCol: string, cols: string[]) => {
              const m = t.columns.indexOf(matchCol);
              const at = cols.map((c) => t.columns.indexOf(c));
              return { ...t, rows: t.rows.map((r) => (match.has(r[m] as string) ? r.map((c, i) => (at.includes(i) ? LONG_AGO : c)) : r)) };
            };
            await host.admin.restoreDirectory(staff, {
              ...copy,
              tables: copy.tables.map((t) =>
                t.name === '_substrat_ops_failures' ? age(t, ops, 'operation', ['at'])
                : t.name === '_substrat_issues' ? age(t, ops, 'operation', ['first_seen', 'last_seen'])
                : t.name === '_substrat_sweep_runs' ? age(t, units, 'unit', ['at'])
                : t,
              ),
            });

            expect(await host.admin.pruneTelemetry!(staff, 3)).toEqual({ opsFailures: 3, issues: 3, sweepRuns: 3 });
            expect(await host.admin.pruneTelemetry!(staff, 3)).toEqual({ opsFailures: 2, issues: 2, sweepRuns: 2 });
            expect(await host.admin.pruneTelemetry!(staff, 3)).toEqual({ opsFailures: 0, issues: 0, sweepRuns: 0 });
            for (const b of backlog) {
              expect(await host.admin.listOpsFailures(staff, { operation: b.op })).toEqual([]);
              expect(await host.admin.listIssues(staff, { operation: b.op })).toEqual([]);
              expect(await host.admin.listSweepRuns(staff, { unit: b.unit })).toEqual([]);
            }
            // Rows inside their retention are never part of a batch.
            expect(await host.admin.listOpsFailures(staff, { operation: fresh.op })).toHaveLength(1);
            expect(await host.admin.listIssues(staff, { operation: fresh.op })).toHaveLength(1);
            expect(await host.admin.listSweepRuns(staff, { unit: fresh.unit })).toHaveLength(1);
          });

          it('refuses a row bound that is not a positive integer, wherever one reaches a LIMIT', async () => {
            // SQLite reads a negative LIMIT as no limit at all, so `-1` turned the bounded
            // telemetry prune into an unbounded one; a fraction or a non-finite value fails
            // inside SQLite on every later call. Each is refused with the option's name, and
            // nothing is deleted on the way.
            const expired = { op: op('bound'), unit: `${s1}:erasure/bound-${ulid()}` };
            await fail(expired.op, 'a failure');
            await host.admin.recordSweepRun({ kind: 'schedule', unit: expired.unit, outcome: 'failed', tenantId: t1, scopeId: s1, operation: 'erasure/run', error: 'x' });
            const LONG_AGO = '2020-01-01T00:00:00.000Z';
            const copy = await host.admin.exportDirectory(staff);
            const age = (t: (typeof copy.tables)[number], match: string, matchCol: string, cols: string[]) => {
              const m = t.columns.indexOf(matchCol);
              const at = cols.map((c) => t.columns.indexOf(c));
              return { ...t, rows: t.rows.map((r) => (r[m] === match ? r.map((c, i) => (at.includes(i) ? LONG_AGO : c)) : r)) };
            };
            await host.admin.restoreDirectory(staff, {
              ...copy,
              tables: copy.tables.map((t) =>
                t.name === '_substrat_ops_failures' ? age(t, expired.op, 'operation', ['at'])
                : t.name === '_substrat_issues' ? age(t, expired.op, 'operation', ['first_seen', 'last_seen'])
                : t.name === '_substrat_sweep_runs' ? age(t, expired.unit, 'unit', ['at'])
                : t,
              ),
            });
            const sweep = { actor: staff, fetch: connectorTestFetch, sweepers: {}, drainRetries: false } as const;
            const refused = (name: string) => (err: unknown) =>
              errorCodeOf(err) === 'validation_failed' && new RegExp(`${name} must be a positive integer`).test((err as Error).message);
            for (const bad of [-1, 0, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
              await expect(host.admin.pruneTelemetry!(staff, bad)).rejects.toSatisfy(refused('limit'));
              await expect(host.admin.pruneAccessLog(staff, bad)).rejects.toSatisfy(refused('limit'));
              await expect(runPlatformSweep(host, { ...sweep, telemetryBatch: bad })).rejects.toSatisfy(refused('telemetryBatch'));
              await expect(runPlatformSweep(host, { ...sweep, accessLogBatch: bad })).rejects.toSatisfy(refused('accessLogBatch'));
              expect(() => startPlatformSweeper(host, { ...sweep, telemetryBatch: bad, intervalMs: 60_000 })).toThrow(/telemetryBatch must be a positive integer/);
              await expect(host.runDueJobs(t1, s1, { limit: bad })).rejects.toThrow(/limit must be a positive integer/);
              await expect(host.admin.readUndrainedEvents(staff, t1, s1, bad)).rejects.toThrow(/limit must be a positive integer/);
              await expect(host.admin.auditLog(staff, { limit: bad })).rejects.toThrow(/limit must be a positive integer/);
            }
            // Nothing went on the way: the expired rows are all still there.
            expect(await host.admin.listOpsFailures(staff, { operation: expired.op })).toHaveLength(1);
            expect(await host.admin.listIssues(staff, { operation: expired.op })).toHaveLength(1);
            expect(await host.admin.listSweepRuns(staff, { unit: expired.unit })).toHaveLength(1);
            // The positive twin: a valid bound drains them.
            while (Object.values(await host.admin.pruneTelemetry!(staff, 1)).some((n) => n > 0));
            expect(await host.admin.listOpsFailures(staff, { operation: expired.op })).toEqual([]);
            expect(await host.admin.listIssues(staff, { operation: expired.op })).toEqual([]);
            expect(await host.admin.listSweepRuns(staff, { unit: expired.unit })).toEqual([]);
          });

          it('rewrites a queued sweep-runs entry\'s error, and keeps the rest of the intent', async () => {
            // A CP-less pass queues its schedule outcomes as one `sweep-runs` intent, and the
            // drain lands each entry's `error` in `_substrat_sweep_runs`. The intent is kept like
            // every other, so the same text is held twice. `sweep-runs` is platform-authored —
            // module code cannot enqueue it — so the rows are planted through a restore.
            const erased = dataSubjectId.parse(ulid());
            const spared = dataSubjectId.parse(ulid());
            // Guarantees the journal has a row to copy the envelope columns from.
            const template = await routeIntent(`connector:erasure-${ulid()}`, spared, 'Bo Lund');
            const backup = await host.admin.exportScope(staff, t1, s1);
            const table = backup.tables.find((t) => t.name === '_substrat_platform_requests')!;
            const idCol = table.columns.indexOf('id');
            const base = table.rows.find((r) => r[idCol] === template)!;
            const at = '2026-09-20T00:00:00.000Z';
            const entry = (operation: string, error: string | null) => ({
              kind: 'schedule',
              operation,
              outcome: error === null ? 'ok' : 'failed',
              at,
              error,
              elapsedMs: 12,
            });
            const payloads = {
              mine: {
                version: null,
                entries: [
                  entry('crm/sync', `contact ${erased} (Anna Ek) bounced`),
                  entry('crm/tidy', 'nothing to tidy'),
                  entry('crm/ok', null),
                ],
              },
              theirs: { version: 'v-1', entries: [entry('crm/sync', `contact ${spared} (Bo Lund) bounced`)] },
            };
            const ids = { mine: ulid(), theirs: ulid() };
            const plant = (id: string, payload: unknown) =>
              table.columns.map((c, i) =>
                c === 'id' ? id
                : c === 'kind' ? SWEEP_RUNS_KIND
                : c === 'payload' ? JSON.stringify(payload)
                : c === 'status' ? 'pending'
                : c === 'attempts' ? 0
                : c === 'settled_at' || c === 'last_error' || c === 'last_failure' || c === 'result' ? null
                : base[i],
              );
            const s = scopeId.parse(ulid());
            await host.provisionScope(staff, { tenantId: t1, scopeId: s, jurisdiction: 'eu', vertical: 'connector-vertical' });
            await host.admin.activateScope(staff, t1, s);
            await host.restoreScope(staff, t1, s, {
              ...backup,
              scopeId: s,
              tables: backup.tables.map((t) =>
                t === table ? { ...t, rows: [...t.rows, plant(ids.mine, payloads.mine), plant(ids.theirs, payloads.theirs)] } : t,
              ),
            });
            await host.settlePlatformRequest(t1, s1, template, { status: 'done' });
            const queued = async () => {
              const rows = whole(await host.listPlatformRequestHistory(t1, s, { kind: SWEEP_RUNS_KIND }));
              return { mine: rows.find((r) => r.id === ids.mine)!, theirs: rows.find((r) => r.id === ids.theirs)! };
            };
            const before = await queued();

            await host.admin.shredSubject(staff, t1, s, erased);

            const after = await queued();
            // Only the error that named the subject; the shape, the other entries, the
            // version and the row's own columns are as they were — still pending, so the
            // drain lands the note instead of the text.
            expect(after.mine).toEqual({
              ...before.mine,
              payload: {
                ...payloads.mine,
                entries: [
                  { ...payloads.mine.entries[0], error: REDACTED_FAILURE_NOTE },
                  payloads.mine.entries[1],
                  payloads.mine.entries[2],
                ],
              },
            });
            expect(after.theirs).toEqual(before.theirs);

            await host.admin.shredSubject(staff, t1, s, erased);
            expect(await queued()).toEqual(after);
          });
        });
      });

      it('records the erasure in BOTH logs — mutation and evidence-destruction', async () => {
        const subject = dataSubjectId.parse(ulid());
        await host.admin.shredSubject(staff, t1, s1, subject);

        // The admin log because it is a mutation, carrying the receipt as `after`: an
        // erasure that leaves no proof it ran cannot answer a DSAR.
        const audit = await host.admin.auditLog(staff, { tenantId: t1 });
        const entry = audit.filter((e) => e.action === 'shredSubject').at(-1);
        expect(entry).toBeDefined();
        expect(JSON.stringify(entry!.after)).toContain(subject);

        // The access log because it DESTROYS evidence — "who asked for this to
        // disappear" is itself part of the record.
        const access = await host.admin.accessLog(staff, { tenantId: t1, method: 'shredSubject' });
        expect(access.length).toBeGreaterThan(0);
      });
    });

    // -- scope import: the fork round-trip (preview-and-snapshots.md §3) -------
    //
    // The write side of exportScope. `importScope` provisions a NEW scope and loads
    // a dump into it — a faithful, INDEPENDENT copy at the source's frontier. What
    // matters: the copy has the source's tables + rows (fidelity), and the two do not
    // share storage (a later write to one is invisible to the other).

    describe('scope import — fork (§3)', () => {
      it('round-trips: import a dump into a new scope, identical to the source', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'fork-me' });
        const dump = await host.admin.exportScope(staff, t1, s1);

        const copy = scopeId.parse(ulid());
        await host.importScope(
          staff,
          { tenantId: t1, scopeId: copy, jurisdiction: 'eu', vertical: 'connector-vertical' },
          dump,
        );

        // Same tables and row counts as the source (the spine came across too), but for the one
        // row every copy adds: where it came from, and the mark (#1686, and #2005: an empty copy
        // holds it too, which is how a host with no directory knows a copy). Nor does a `_substrat_meta`
        // key that is a fact about the storage it is in count, which no dump carries: a store-local key
        // (`STORE_LOCAL_META_KEYS`; a host that binds a version id stamps its migration proof on wake) and
        // the source's executor walk stamps (K-69), which record what its own drains read.
        const tablesOf = async (scope: typeof s1, isCopy: boolean) => {
          const tables = await host.admin.listScopeTables(staff, t1, scope);
          let local = 0;
          if (tables.some((t) => t.name === '_substrat_meta')) {
            const meta = await host.admin.readScopeTable(staff, t1, scope, { table: '_substrat_meta', limit: 200, offset: 0 });
            const keyCol = meta.columns.indexOf('key');
            local = meta.rows.filter((r) => STORE_LOCAL_META_KEYS.includes(String(r[keyCol])) || String(r[keyCol]).startsWith('executor-walk:')).length;
          }
          return tables
            .map((t) =>
              t.name === '_substrat_copy_origin' && !isCopy ? `${t.name}:1`
              : t.name === '_substrat_meta' ? `${t.name}:${t.rowCount - local}`
              : `${t.name}:${t.rowCount}`,
            )
            .sort();
        };
        const src = await tablesOf(s1, false);
        const dst = await tablesOf(copy, true);
        expect(dst).toEqual(src);

        // The vertical's data is present in the copy.
        const page = await host.admin.readScopeTable(staff, t1, copy, {
          table: 'marker',
          limit: 200,
          offset: 0,
        });
        const vCol = page.columns.indexOf('v');
        expect(page.rows.map((r) => r[vCol])).toContain('fork-me');
      });

      it('replays a LEGACY dump and re-applies the additive spine columns — the next emit still lands (#1231)', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/emit-event');
        const dump = await host.admin.exportScope(staff, t1, s1);
        // Doctor the dump into one captured before the `operation` column existed:
        // the DDL loses the column and every row loses that cell — exactly what a
        // dump exported by an older platform carries. The restore builds the outbox
        // from the kernel's DDL, not the dump's (#1883), and inserts the rows by
        // column name, so the missing cell reads NULL and the emit below still has
        // its column.
        const doctored = dump.tables.map((t) => {
          if (t.name !== '_substrat_outbox') return t;
          const idx = t.columns.indexOf('operation');
          expect(idx).toBeGreaterThanOrEqual(0);
          return {
            ...t,
            ddl: t.ddl.replace(/\s*operation TEXT,/, ''),
            columns: t.columns.filter((c) => c !== 'operation'),
            rows: t.rows.map((r) => (r as unknown[]).filter((_, i) => i !== idx)),
          };
        });
        const copy = scopeId.parse(ulid());
        await host.importScope(
          staff,
          { tenantId: t1, scopeId: copy, jurisdiction: 'eu', vertical: 'connector-vertical' },
          { ...dump, tables: doctored },
        );

        const copyStub = await host.getScope(alice, t1, copy);
        await copyStub.invoke('test/emit-event');
        const rows = await copyStub.invoke<OutboxRow[]>('test/read-outbox');
        const last = rows[rows.length - 1]!;
        // Stamped, not merely tolerated — and the imported legacy rows read NULL.
        expect(last.operation).toBe('test/emit-event');
        expect(rows.filter((r) => r.operation === null).length).toBeGreaterThan(0);
      });

      it('is an independent copy — a later write to the source does not reach it', async () => {
        const dump = await host.admin.exportScope(staff, t1, s1);
        const copy = scopeId.parse(ulid());
        await host.importScope(
          staff,
          { tenantId: t1, scopeId: copy, jurisdiction: 'eu', vertical: 'connector-vertical' },
          dump,
        );
        const countMarker = async (sc: typeof copy) =>
          (await host.admin.listScopeTables(staff, t1, sc)).find((t) => t.name === 'marker')
            ?.rowCount ?? 0;
        const before = await countMarker(copy);

        // Write to the SOURCE after the fork; the copy is frozen at capture time.
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'after-fork' });

        expect(await countMarker(copy)).toBe(before);
      });

      it('records fork provenance (forked_from/at + kind) on the new scope', async () => {
        const dump = await host.admin.exportScope(staff, t1, s1);
        const copy = scopeId.parse(ulid());
        await host.importScope(
          staff,
          {
            tenantId: t1,
            scopeId: copy,
            jurisdiction: 'eu',
            vertical: 'connector-vertical',
            kind: 'preview',
          },
          dump,
        );

        const rec = await host.admin.getScopeRecord(staff, t1, copy);
        expect(rec?.kind).toBe('preview');
        expect(rec?.forkedFrom).toBe(s1); // stamped from the dump's source scope
        expect(rec?.forkedAt).toBe(dump.capturedAt);

        // A normally-provisioned scope carries no provenance — the fields are what
        // set a fork apart.
        const src = await host.admin.getScopeRecord(staff, t1, s1);
        expect(src?.forkedFrom).toBeNull();
        expect(src?.forkedAt).toBeNull();
      });

      // -- a dump is untrusted input (#1143) ---------------------------------
      //
      // `importScope` replays a dump's own table names, column names and schema
      // TEXT. All three reach SQL as text — a bind parameter can stand in for a
      // value but never for an identifier, and never for a CREATE TABLE. The route
      // is staff-gated and audited, which narrows who can reach it; it does not make
      // the bytes trustworthy, and "only staff can do this" is not an access
      // control on what the statement then does.
      //
      // These run against EVERY adapter on purpose. The SQLite host could lean on
      // `prepare` compiling a single statement; a Durable Object has no prepare step
      // at all, so the hosted path is the one where the text itself has to be the
      // one statement — and the hosted path is the one that matters.

      describe('scope import — a hostile dump is refused (#1143)', () => {
        const forge = async (tables: unknown[]) => {
          const dump = await host.admin.exportScope(staff, t1, s1);
          return { ...dump, tables: tables as typeof dump.tables };
        };
        const importForged = async (tables: unknown[]) =>
          host.importScope(
            staff,
            { tenantId: t1, scopeId: scopeId.parse(ulid()), jurisdiction: 'eu', vertical: 'connector-vertical' },
            await forge(tables),
          );

        it('refuses a table name that is not a plain SQL identifier', async () => {
          await expect(
            importForged([
              {
                name: 'x") ; ATTACH DATABASE \'/tmp/pwned.db\' AS e; --',
                ddl: 'CREATE TABLE x (id TEXT)',
                columns: ['id'],
                rows: [['1']],
              },
            ]),
          ).rejects.toThrow(/not a plain SQL identifier/);
        });

        it('refuses a column name that is not a plain SQL identifier', async () => {
          await expect(
            importForged([
              {
                name: 'marker',
                ddl: 'CREATE TABLE marker (id TEXT)',
                columns: ['a") , ("b'],
                rows: [['1']],
              },
            ]),
          ).rejects.toThrow(/not a plain SQL identifier/);
        });

        // The hole no identifier check reaches: both names below are perfectly plain,
        // and `exec` would have run the appended statement too.
        it('refuses a second statement appended to a table DDL', async () => {
          await expect(
            importForged([
              {
                name: 'marker',
                ddl: 'CREATE TABLE marker (id TEXT); CREATE TABLE smuggled (id TEXT);',
                columns: ['id'],
                rows: [['1']],
              },
            ]),
          ).rejects.toThrow(/more than one statement/);
        });

        it('refuses a DDL that creates a table other than the one it is listed under', async () => {
          await expect(
            importForged([
              { name: 'marker', ddl: 'CREATE TABLE something_else (id TEXT)', columns: ['id'], rows: [] },
            ]),
          ).rejects.toThrow(/does not begin with/);
        });

        // The repeat is how a crafted entry hides: the honest one creates the table,
        // and every per-entry check still sees a table that exists. Case-folded,
        // because SQLite resolves table names that way.
        it('refuses a table listed twice, including differing only in case', async () => {
          await expect(
            importForged([
              { name: 'marker', ddl: 'CREATE TABLE marker (id TEXT)', columns: ['id'], rows: [] },
              { name: 'MARKER', ddl: 'CREATE TABLE MARKER (id TEXT)', columns: ['id'], rows: [] },
            ]),
          ).rejects.toThrow(/listed twice/);
        });

        // A column listed twice is the same shape one level down: the row insert names it twice,
        // and which of the two cells lands is SQLite's choice, not the dump's. Case-folded, as
        // SQLite resolves column names that way too (#1883 review).
        it('refuses a column listed twice in one table, including differing only in case', async () => {
          await expect(
            importForged([
              { name: 'marker', ddl: 'CREATE TABLE marker (id TEXT, note TEXT)', columns: ['id', 'note', 'ID'], rows: [] },
            ]),
          ).rejects.toThrow(/column "ID" in table "marker" is listed twice/);
        });

        // Non-vacuous: proves the checks do not simply reject everything, and that a
        // `;` inside a string literal is not read as a statement boundary — a DEFAULT
        // of `'a;b'` is legal SQL, and a `split(';')` would refuse it.
        //
        // Appended to the real dump rather than replacing it: a dump listing ONE table
        // is honest input the checks accept, but it also drops everything else in the
        // scope, and the search index left behind then points at a content table that
        // no longer exists. That is a property of the forged dump, not of this fix.
        it('still accepts an honest dump whose DDL contains a quoted semicolon', async () => {
          const dump = await host.admin.exportScope(staff, t1, s1);
          const copy = scopeId.parse(ulid());
          await host.importScope(
            staff,
            { tenantId: t1, scopeId: copy, jurisdiction: 'eu', vertical: 'connector-vertical' },
            {
              ...dump,
              tables: [
                ...dump.tables,
                {
                  name: 'quoted_semi',
                  ddl: "CREATE TABLE quoted_semi (id TEXT, note TEXT DEFAULT 'a;b')",
                  columns: ['id', 'note'],
                  objects: [],
                  objectKinds: [...DUMP_OBJECT_KINDS],
                  rows: [['1', 'ok']],
                },
              ],
            },
          );
          const tables = await host.admin.listScopeTables(staff, t1, copy);
          expect(tables.find((t) => t.name === 'quoted_semi')?.rowCount).toBe(1);
        });
      });
    });

    // -- directory export/restore: the platform's own DR (#40) -----------------
    //
    // Everything above backs up ONE tenant's world. This pair backs up the map that
    // makes every tenant addressable — and is the one part of the platform no
    // per-scope recovery can rebuild. `control-plane.md`: losing it is losing the
    // platform, not losing a cache.
    //
    // The point of running this in the CONTRACT suite, against a live host with real
    // tenants and scopes, is that #40 asks for a REHEARSED restore. A backup story
    // nobody has executed is a belief, not a guarantee — so this executes it: capture,
    // diverge, restore, and then keep using the platform.

    describe('directory export/restore (#40)', () => {
      it('dumps the directory — tenants, scopes and the audit spine, with DDL and rows', async () => {
        const dump = await host.admin.exportDirectory(staff);
        expect(dump.capturedAt).toBeTruthy();

        const byName = new Map(dump.tables.map((t) => [t.name, t]));
        // The directory's own registries — the rows that make a scope addressable.
        expect(byName.has('tenants')).toBe(true);
        expect(byName.has('scopes')).toBe(true);
        // And the audit spine: a directory restored without its history cannot say
        // what the platform did before the restore.
        expect(byName.has('_substrat_admin_log')).toBe(true);
        // SQLite's own internals are not dumped (auto-managed, un-recreatable).
        expect(dump.tables.some((t) => t.name.startsWith('sqlite_'))).toBe(false);

        // Fidelity where it counts: the fixture's tenants are IN the copy.
        const tenants = byName.get('tenants')!;
        const idCol = tenants.columns.indexOf('tenant_id');
        expect(idCol).toBeGreaterThanOrEqual(0);
        const ids = tenants.rows.map((r) => r[idCol]);
        expect(ids).toContain(t1);
        expect(ids).toContain(t2);
      });

      it('restores: a directory diverged past the copy is rewound, and still serves', async () => {
        const ownRestores: AuditLogFilter = { actor: staff, action: 'restoreDirectory' };
        const restoresInCopy = (await host.admin.auditLog(staff, ownRestores)).length;
        const backup = await host.admin.exportDirectory(staff);

        // Diverge past the copy — a tenant that did not exist when it was taken.
        const ghost = tenantId.parse(ulid());
        await host.admin.createTenant(staff, {
          id: ghost,
          slug: `ghost-${ghost.toLowerCase()}`,
          name: 'Ghost',
        });
        expect(await host.admin.getTenant(staff, ghost)).toBeDefined();

        await host.admin.restoreDirectory(staff, backup);

        // The divergence is gone — a restore REPLACES, it does not merge.
        expect(await host.admin.getTenant(staff, ghost)).toBeUndefined();
        // ...and everything the copy carried is back.
        expect(await host.admin.getTenant(staff, t1)).toBeDefined();
        const rec = await host.admin.getScopeRecord(staff, t1, s1);
        expect(rec?.id).toBe(s1);

        // The rehearsal's real question, and the one an assertion about row counts
        // cannot answer: is the PLATFORM still working? Open the scope through the
        // restored directory and invoke — this exercises the tenancy check, the scope
        // lookup and the permission tuples the restore just rewrote.
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'after-directory-restore' });

        // The restore is audited, in the log it just replaced: the entry after a
        // restored history is the restore itself, so the seam is legible.
        //
        // Filtered to THIS suite's restores and read as a delta, never as a window over the
        // whole log: the log reads oldest-first and is the whole directory's, so a window
        // stops reaching the entry once enough other rows precede it. A 50-row window did
        // when the suite's own rows grew (#1334), and a 500-row one did when other test
        // files sharing the directory ran first (#1899). The copy carries the restores it
        // had seen, so one more than it held is exactly this one.
        expect((await host.admin.auditLog(staff, ownRestores)).length).toBe(restoresInCopy + 1);
      });

      // #5537: a restore takes the directory's status history back, and the changes after it must not
      // arrive at a revision that was read before it.
      it('a status revision read before a restore does not come again after it (#5537)', async () => {
        const t = tenantId.parse(ulid());
        const sc = scopeId.parse(ulid());
        await host.admin.createTenant(staff, { id: t, slug: `rev-${t.toLowerCase()}`, name: 'Revisions' });
        await host.provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });
        await host.admin.activateScope(staff, t, sc);
        const bounce = async () => {
          await host.admin.suspendScope(staff, t, sc);
          await host.admin.unsuspendScope(staff, t, sc);
        };
        const read = async () => (await host.admin.scopeLifecycleRevisions(staff, t, [sc]))[sc];
        const backup = await host.admin.exportDirectory(staff);
        // One more admin-log row than the restored history will have, so row numbers come round too.
        const other = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: other, slug: `rev-${other.toLowerCase()}`, name: 'Other' });
        await bounce();
        const confirmed = await read();

        await host.admin.restoreDirectory(staff, backup);
        await bounce();
        expect(await read()).not.toBe(confirmed);
      });

      // #4828 (1), the owner's decision: a restore never brings back a connection revoked after the
      // copy was taken. The tombstone the revoke left in the directory is carried across the replace,
      // and the revoke applied again to the copy's live row: the secret, the connector state (where
      // a binder keeps its bindings) and the grant records go with it. Its twin, in the same world: a
      // connection nobody revoked comes back whole.
      it('a connection revoked after the copy stays revoked, with no credential, state or grant; one never revoked comes back (#4828)', async () => {
        // A tenant of its own: later cases count the connections and audit rows of the suite's tenants.
        const rt = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: rt, slug: `restore-kept-${rt.toLowerCase()}`, name: 'Restore kept' });
        const vertical = 'restore-kept';
        const permission = permissionKey.parse('protocol:read');
        const make = async (provider: string, token: string) => {
          const id = connectionId.parse(ulid());
          await host.admin.createConnection(staff, { id, tenantId: rt, vertical, provider, label: provider, secret: { accessToken: token } });
          await host.admin.putConnectorState(id, 'binding:s', { scopeId: 'bound-scope' });
          await host.admin.grantToConnection(staff, { connectionId: id, permission, node: { tenantId: rt, scopeId: null }, grantedBy: staff });
          return id;
        };
        const revoked = await make('restore-revoked', 'tok-revoked-before-restore');
        const kept = await make('restore-kept', 'tok-kept-through-restore');
        const backup = await host.admin.exportDirectory(staff);
        await host.admin.revokeConnection(staff, revoked);
        const revokedAt = (await host.admin.listConnections(staff, { tenantId: rt, vertical, includeRevoked: true })).find((c) => c.id === revoked)?.revokedAt;
        expect(revokedAt).toBeTruthy();

        await host.admin.restoreDirectory(staff, backup);

        const after = await host.admin.listConnections(staff, { tenantId: rt, vertical, includeRevoked: true });
        expect(after.find((c) => c.id === revoked)).toMatchObject({ status: 'revoked', revokedAt });
        expect(await host.admin.openConnection(rt, vertical, 'restore-revoked')).toBeUndefined();
        expect(await host.admin.listConnectorState(revoked)).toEqual([]);
        await expect(host.admin.putConnectorState(revoked, 'cursor', 1)).rejects.toThrow(`connection ${revoked} is revoked`);
        const grants = await host.admin.listConnectionGrants(staff, rt);
        expect(grants.some((g) => g.connectionId === revoked)).toBe(false);

        expect(after.find((c) => c.id === kept)).toMatchObject({ status: 'active', revokedAt: null });
        expect((await host.admin.openConnection(rt, vertical, 'restore-kept'))?.secret).toEqual({ accessToken: 'tok-kept-through-restore' });
        expect(await host.admin.getConnectorState(kept, 'binding:s')).toEqual({ scopeId: 'bound-scope' });
        expect(grants.some((g) => g.connectionId === kept)).toBe(true);
        await host.admin.revokeConnection(staff, kept);
      });

      // A copy taken before a team was reaped brings none of its credentials back: the reap's revocations
      // are carried across the replace like any other, and the sealing keys go too, as the reap deleted
      // them. The copy's own rows of the team (its status among them) are the copy's, as for any restore.
      it('a copy older than a team reap brings back no connection that opens, no secret, key or state', async () => {
        const rt = tenantId.parse(ulid());
        const s = scopeId.parse(ulid());
        const vertical = 'restore-reaped';
        await host.admin.createTenant(staff, { id: rt, slug: `restore-reaped-${rt.toLowerCase()}`, name: 'Restore reaped' });
        await host.provisionScope(staff, { tenantId: rt, scopeId: s, jurisdiction: 'eu' });
        await host.admin.activateScope(staff, rt, s);
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, { id, tenantId: rt, vertical, provider: 'restore-reaped', label: 'r', secret: { accessToken: 'tok-reaped' } });
        await host.admin.putConnectorState(id, 'cursor', 'c1');
        await host.admin.connectionSealingKey(id);
        const backup = await host.admin.exportDirectory(staff);
        await host.admin.setTenantStatus(staff, rt, 'deleting');
        await host.admin.archiveScope(staff, rt, s);
        await host.admin.reapScope(staff, rt, s);
        await host.admin.reapTenant(staff, rt);

        await host.admin.restoreDirectory(staff, backup);

        expect((await host.admin.listConnections(staff, { tenantId: rt, includeRevoked: true })).map((c) => [c.id, c.status])).toEqual([[id, 'revoked']]);
        expect(await host.admin.openConnection(rt, vertical, 'restore-reaped')).toBeUndefined();
        expect(await host.admin.listConnectorState(id)).toEqual([]);
        const dump = await host.admin.exportDirectory(staff);
        for (const table of ['_substrat_connection_secrets', '_substrat_connection_keys']) {
          const t = dump.tables.find((x) => x.name === table)!;
          expect(t.rows.filter((r) => r[t.columns.indexOf('connection_id')] === id)).toEqual([]);
        }
      });

      // A directory dump is untrusted input exactly as a scope dump is (#1143), and
      // both adapters refuse it with the same words. The DO path always judged it;
      // the node path ran the DDL through `exec`, appended statements included.
      it('refuses a dump whose DDL carries a second statement, and leaves the directory as it was (#1143)', async () => {
        const backup = await host.admin.exportDirectory(staff);
        const smuggling = {
          name: 'directory_probe',
          ddl: 'CREATE TABLE directory_probe (id TEXT); CREATE TABLE smuggled (id TEXT);',
          columns: ['id'],
          rows: [['1']],
        };
        await expect(
          host.admin.restoreDirectory(staff, { ...backup, tables: [...backup.tables, smuggling] }),
        ).rejects.toThrow(/more than one statement/);
        const after = (await host.admin.exportDirectory(staff)).tables.map((t) => t.name);
        expect(after).not.toContain('smuggled');
        expect(after).not.toContain('directory_probe');
        // Refused before anything was dropped: the platform still resolves and serves.
        expect(await host.admin.getTenant(staff, t1)).toBeDefined();
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'after-refused-directory-restore' });
      });

      // The positive twin: the check does not refuse every DDL with a `;` in it, when the `;` is
      // inside a string literal. On a table the directory builds, since #1912 refuses any other
      // (`directoryRestoreSuite`): the dump's DDL is judged and then not used, so the column it
      // declares is kept bare, without its DEFAULT.
      it('still restores a registry whose DDL contains a quoted semicolon', async () => {
        const backup = await host.admin.exportDirectory(staff);
        const tenants = backup.tables.find((t) => t.name === 'tenants')!;
        const honest = {
          ...tenants,
          ddl: tenants.ddl.replace(/\)\s*$/, ", note TEXT DEFAULT 'a;b')"),
          columns: [...tenants.columns, 'note'],
          rows: tenants.rows.map((r) => [...r, 'ok']),
        };
        await host.admin.restoreDirectory(staff, { ...backup, tables: backup.tables.map((t) => (t.name === 'tenants' ? honest : t)) });
        const restored = (await host.admin.exportDirectory(staff)).tables.find((t) => t.name === 'tenants')!;
        expect(restored.columns.at(-1)).toBe('note');
        expect(restored.ddl).not.toMatch(/a;b/);
        expect(new Set(restored.rows.map((r) => r.at(-1)))).toEqual(new Set(['ok']));
        // Back to the copy, which does not carry the column.
        await host.admin.restoreDirectory(staff, backup);
        expect((await host.admin.exportDirectory(staff)).tables.find((t) => t.name === 'tenants')!.columns).not.toContain('note');
      });
    });

    // -- restore (§8's write half): load a dump into an EXISTING scope in place ---

    describe('scope restore — backup/backout (§8)', () => {
      it('rewinds a scope to a captured dump, audited; refuses an unknown scope', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'before-backup' });
        const backup = await host.admin.exportScope(staff, t1, s1);
        const markerCount = async () =>
          (await host.admin.listScopeTables(staff, t1, s1)).find((t) => t.name === 'marker')
            ?.rowCount ?? 0;
        const atBackup = await markerCount();

        // Diverge past the backup, then restore — the divergence must be gone.
        await stub.invoke('test/write-marker', { v: 'after-backup' });
        expect(await markerCount()).toBe(atBackup + 1);
        await host.restoreScope(staff, t1, s1, backup);
        expect(await markerCount()).toBe(atBackup);

        // Audited with the dump's provenance.
        const restores = (await host.admin.auditLog(staff, { scopeId: s1 })).filter(
          (r) => r.action === 'restoreScope',
        );
        expect(restores).toHaveLength(1);
        expect((restores[0]!.after as { sourceScopeId: string }).sourceScopeId).toBe(s1);

        // Restore never creates a scope — that is importScope's job.
        await expect(
          host.restoreScope(staff, t1, scopeId.parse(ulid()), backup),
        ).rejects.toThrow(/unknown scope/);
      });

      it('the scope still runs after a restore — operations write on the restored state', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'post-restore-write' });
        const page = await host.admin.readScopeTable(staff, t1, s1, {
          table: 'marker',
          limit: 200,
          offset: 0,
        });
        const vCol = page.columns.indexOf('v');
        expect(page.rows.map((r) => r[vCol])).toContain('post-restore-write');
      });

      it('accepts a dump missing kernel-spine tables — the spine is re-asserted, not left absent (#321)', async () => {
        // A backup captured from a WORLD that stores some `_substrat_*` tables ELSEWHERE
        // (an `@substrat-run/adapter-sqlite` scope file keeps roles/tuples in its DIRECTORY
        // db), or simply a partial dump, omits spine tables the target must have. Before
        // #321 the restore's frontier refresh read `_substrat_migrations` straight after the
        // replay and raised a bare `no such table` → a detail-less 500. Restore must instead
        // re-create the missing spine (empty) so the load completes.
        //
        // A dedicated throwaway scope: the stripped restore drops this scope's migration
        // frontier, so it must not be one the rest of the shared suite depends on.
        const spineScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: spineScope,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, spineScope);
        const backup = await host.admin.exportScope(staff, t1, spineScope);
        expect(backup.tables.some((t) => t.name === '_substrat_migrations')).toBe(true);
        const stripped = {
          ...backup,
          tables: backup.tables.filter((t) => t.name !== '_substrat_migrations'),
        };
        // Pre-#321 this rejected (the frontier read hit `no such table`); now it completes.
        await expect(host.restoreScope(staff, t1, spineScope, stripped)).resolves.toBeUndefined();
        // The spine is present, not absent — introspection reads the scope without crashing,
        // and the re-created `_substrat_migrations` is back.
        const tables = await host.admin.listScopeTables(staff, t1, spineScope);
        expect(tables.some((t) => t.name === '_substrat_migrations')).toBe(true);
      });

      it('rebuilds a module table the dump did not carry — on a host that has ALREADY migrated (#1589)', async () => {
        // A restore replays only what the dump carries and then re-asserts the spine,
        // so a MODULE's own tables are dropped and not rebuilt by the restore itself.
        // Both adapters lean on the next migration pass to recreate them, and this is
        // the assertion that holds them to the same answer.
        //
        // ALREADY MIGRATED is the whole point, not scene-setting. The pure host reads
        // its applied-migration set on every pass, so it re-applies by construction —
        // but the Cloudflare ScopeDO memoises the pass itself in `migrationPromise`,
        // and a WARM instance kept answering "migrations are done" over a scope whose
        // tables the dump had just dropped. The next operation failed with a bare
        // `no such table`, and kept failing until an eviction or `migrateScope` — so
        // the restore reported success and the scope was broken (#1589). A cold host
        // re-derives everything and would pass this vacuously; the operation below is
        // what makes the host warm before the dump lands.
        const memoScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: memoScope,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, memoScope);
        const warm = await host.getScope(alice, t1, memoScope);
        await warm.invoke('testmod/add', { id: 'before-restore', box: 'b1' });

        // The dump of a targeted repair: the spine and every other module's tables,
        // but neither `@test/mod`'s tables nor the journal rows claiming they exist.
        // Stripping the journal row is what makes the dump self-consistent — a dump
        // that dropped the table and KEPT the row would be asking for a schema no
        // migration pass is allowed to rebuild.
        const backup = await host.admin.exportScope(staff, t1, memoScope);
        const journal = backup.tables.find((t) => t.name === '_substrat_migrations')!;
        const moduleCol = journal.columns.indexOf('module_id');
        expect(backup.tables.some((t) => t.name === 'testmod_items')).toBe(true);
        expect(journal.rows.some((r) => r[moduleCol] === '@test/mod')).toBe(true);
        const stripped = {
          ...backup,
          tables: backup.tables
            // BOTH of the module's tables: its one migration creates the pair in a
            // single statement list, so leaving `testmod_notes` behind would stop the
            // re-apply on "table testmod_notes already exists" — a different failure
            // wearing this one's clothes.
            .filter((t) => t.name !== 'testmod_items' && t.name !== 'testmod_notes')
            .map((t) =>
              t.name === '_substrat_migrations'
                ? { ...t, rows: t.rows.filter((r) => r[moduleCol] !== '@test/mod') }
                : t,
            ),
        };
        await host.restoreScope(staff, t1, memoScope, stripped);

        // Both tables are back, and the module writes on them — this is the line that
        // threw `no such table: testmod_items` on the hosted adapter.
        const after = await host.getScope(alice, t1, memoScope);
        await after.invoke('testmod/add', { id: 'after-restore', box: 'b1' });
        expect(await after.invoke<{ id: string }[]>('testmod/read-items')).toEqual([
          { id: 'after-restore' },
        ]);
        expect(await after.invoke<{ id: string }[]>('testmod/read-notes')).toEqual([]);
        // The journal records the re-applied version exactly once, so the pass after
        // this one has nothing to do.
        const frontier = await after.invoke<{ module_id: string; version: string }[]>(
          'testmod/read-journal',
        );
        expect(frontier.filter((r) => r.module_id === '@test/mod')).toEqual([
          { module_id: '@test/mod', version: '0001-init' },
        ]);
      });

      it('leaves a module table the dump DID carry exactly as the dump left it (#1589)', async () => {
        // The twin of the test above, and what stops "rebuild what the dump dropped"
        // from becoming "rebuild on every restore". A dump carrying the table and its
        // journal row must come back as the dump left it: re-running the migration
        // here would stop on "table testmod_items already exists" and fail the scope
        // closed — the same outage, reached from the other side — and a restore that
        // rebuilt the table empty would lose the rows it exists to bring back.
        const keptScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: keptScope,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, keptScope);
        const warm = await host.getScope(alice, t1, keptScope);
        await warm.invoke('testmod/add', { id: 'kept', box: 'b1' });

        const backup = await host.admin.exportScope(staff, t1, keptScope);
        expect(backup.tables.some((t) => t.name === 'testmod_items')).toBe(true);
        await warm.invoke('testmod/add', { id: 'zz-diverged', box: 'b1' });

        await host.restoreScope(staff, t1, keptScope, backup);

        // The dump's row, and only it — the divergence is gone and nothing was wiped.
        const after = await host.getScope(alice, t1, keptScope);
        expect(await after.invoke<{ id: string }[]>('testmod/read-items')).toEqual([
          { id: 'kept' },
        ]);
        // …and the scope still writes: a re-applied migration would have failed the
        // scope closed here rather than accepting this row.
        await after.invoke('testmod/add', { id: 'post-restore', box: 'b1' });
        expect(await after.invoke<{ id: string }[]>('testmod/read-items')).toEqual([
          { id: 'kept' },
          { id: 'post-restore' },
        ]);
      });

      it('loads a dump whose child table sorts before its parent — FK order is not alphabetical', async () => {
        // A dump is ordered by table NAME. A vertical whose child sorts first (a CRM's
        // `crm_bank_accounts` before `crm_vendors`) used to fail its first insert with a
        // bare `FOREIGN KEY constraint failed`, because the parent's rows were not in yet.
        const fkScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: fkScope,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, fkScope);
        const backup = await host.admin.exportScope(staff, t1, fkScope);

        // Child BEFORE parent, exactly as `ORDER BY name` would hand them over.
        const doctored = {
          ...backup,
          tables: [
            {
              name: 'aaa_child',
              ddl: `CREATE TABLE aaa_child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES zzz_parent(id))`,
              columns: ['id', 'parent_id'],
              objects: [],
              objectKinds: [...DUMP_OBJECT_KINDS],
              rows: [['c1', 'p1']] as unknown[][],
            },
            ...backup.tables,
            {
              name: 'zzz_parent',
              ddl: `CREATE TABLE zzz_parent (id TEXT PRIMARY KEY)`,
              columns: ['id'],
              objects: [],
              objectKinds: [...DUMP_OBJECT_KINDS],
              rows: [['p1']] as unknown[][],
            },
          ],
        };

        await expect(host.restoreScope(staff, t1, fkScope, doctored)).resolves.toBeUndefined();
        const child = await host.admin.readScopeTable(staff, t1, fkScope, {
          table: 'aaa_child',
          limit: 10,
          offset: 0,
        });
        expect(child.rows).toHaveLength(1);

      });

      it('overwrites a target that already holds FK-related rows — the DROP is an implicit DELETE', async () => {
        // The second hazard, and the one deferring only the INSERTS does not cover.
        // `DROP TABLE` performs an implicit `DELETE FROM`, so dropping a parent while a
        // child table still holds rows raises `FOREIGN KEY constraint failed` before any
        // replacement row exists. An empty target drops cleanly, which is exactly why this
        // hid behind the insert-order fix — and overwriting populated data is the whole
        // point of restore.
        //
        // Note the naming: `sqlite_master` lists tables in CREATION order, so the dump must
        // create the PARENT first for the drop sweep to reach it while the child still has
        // rows. A child-first dump (the test above) drops child-first and never trips it.
        const dropScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: dropScope,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, dropScope);
        const backup = await host.admin.exportScope(staff, t1, dropScope);

        const doctored = {
          ...backup,
          tables: [
            ...backup.tables,
            {
              name: 'aaa_parent',
              ddl: `CREATE TABLE aaa_parent (id TEXT PRIMARY KEY)`,
              columns: ['id'],
              objects: [],
              objectKinds: [...DUMP_OBJECT_KINDS],
              rows: [['p1']] as unknown[][],
            },
            {
              name: 'zzz_child',
              ddl: `CREATE TABLE zzz_child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES aaa_parent(id))`,
              columns: ['id', 'parent_id'],
              objects: [],
              objectKinds: [...DUMP_OBJECT_KINDS],
              rows: [['c1', 'p1']] as unknown[][],
            },
          ],
        };

        // First pass lands the rows (target empty — drops are trivially safe).
        await expect(host.restoreScope(staff, t1, dropScope, doctored)).resolves.toBeUndefined();
        // Second pass drops `aaa_parent` while `zzz_child` still references it.
        await expect(host.restoreScope(staff, t1, dropScope, doctored)).resolves.toBeUndefined();
        const child = await host.admin.readScopeTable(staff, t1, dropScope, {
          table: 'zzz_child',
          limit: 10,
          offset: 0,
        });
        expect(child.rows).toHaveLength(1);
      });

      it('a masked export’s mark loads into a copy and leaves with the copy’s own export', async () => {
        const markScope = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: markScope, jurisdiction: 'eu', vertical: 'connector-vertical' });
        await host.admin.activateScope(staff, t1, markScope);
        const copy = await host.snapshotScope(staff, t1, markScope, {});
        const dump = await host.admin.exportScope(staff, t1, markScope);
        await host.restoreScope(staff, t1, copy, { ...dump, tables: [...dump.tables, MASKED_DUMP_MARKER] });
        const held = (await host.admin.exportScope(staff, t1, copy)).tables.find((x) => x.name === MASKED_DUMP_MARKER.name);
        expect(held?.rows).toEqual([[1]]);
        const restores = await host.admin.auditLog(staff, { scopeId: copy, action: 'restoreScope' });
        expect(restores.at(-1)!.after).toMatchObject({ masked: true });
        await host.restoreScope(staff, t1, copy, dump, { loadedFrom: 'held-backup' });
        const again = await host.admin.auditLog(staff, { scopeId: copy, action: 'restoreScope' });
        expect(again.map((row) => row.after)).toContainEqual(expect.objectContaining({ loadedFrom: 'held-backup', masked: false }));
      });

      it('re-points scope-level grants at the destination scope, so restored roles still resolve', async () => {
        // Scope-level tuples name the scope they were captured from. Restored elsewhere
        // verbatim they insert cleanly and match nothing, so `/me` shows a role while every
        // check denies — the least debuggable failure this has. #286's migration onto
        // stable script names restores every live scope, so this path is load-bearing.
        const remapScope = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: remapScope,
          jurisdiction: 'eu',
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, remapScope);
        const backup = await host.admin.exportScope(staff, t1, remapScope);

        const foreignScope = scopeId.parse(ulid()); // the scope the dump "came from"
        const tuples = backup.tables.find((t) => t.name === '_substrat_tuples');
        expect(tuples).toBeDefined();
        const doctored = {
          ...backup,
          tables: backup.tables.map((t) =>
            t.name === '_substrat_tuples'
              ? {
                  ...t,
                  columns: ['subject', 'relation', 'object'],
                  rows: [
                    ['principal:01ARZ3NDEKTSV4RRFFQ69G5FAV', 'role:admin', `scope:${foreignScope}`],
                    // An entity-level grant: its id travels with the dump and must survive.
                    ['principal:01ARZ3NDEKTSV4RRFFQ69G5FAV', 'granted:test:read', 'customer:c-1'],
                  ] as unknown[][],
                }
              : t,
          ),
        };

        await host.restoreScope(staff, t1, remapScope, doctored);

        const page = await host.admin.readScopeTable(staff, t1, remapScope, {
          table: '_substrat_tuples',
          limit: 50,
          offset: 0,
        });
        const objIdx = page.columns.indexOf('object');
        const objects = page.rows.map((r) => String(r[objIdx]));
        expect(objects).toContain(`scope:${remapScope}`);
        expect(objects).not.toContain(`scope:${foreignScope}`);
        // Entity-level grants are left exactly as they were.
        expect(objects).toContain('customer:c-1');
      });
    });

    // -- snapshot & auto-snapshot on bind (preview-and-snapshots.md §3/§4) -----
    //
    // snapshotScope forks an `archive` copy at the source's frontier. bindScopeVersion,
    // opted in, does it automatically before a MIGRATION-changing rebind — and only
    // then: a code-only rebind (same migration digest) snapshots nothing, and opting
    // out never snapshots.

    describe('scope snapshot (§3/§4)', () => {
      const countForks = async (of: typeof s1) =>
        (await host.admin.listScopes(staff, { tenantId: t1 })).filter((sc) => sc.forkedFrom === of)
          .length;

      it('snapshotScope forks an archive copy at the source frontier', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('test/write-marker', { v: 'snap-me' });

        const snapId = await host.snapshotScope(staff, t1, s1);
        const rec = await host.admin.getScopeRecord(staff, t1, snapId);
        expect(rec?.kind).toBe('archive');
        expect(rec?.forkedFrom).toBe(s1);

        const page = await host.admin.readScopeTable(staff, t1, snapId, {
          table: 'marker',
          limit: 200,
          offset: 0,
        });
        const vCol = page.columns.indexOf('v');
        expect(page.rows.map((r) => r[vCol])).toContain('snap-me');
      });

      it('bindScopeVersion snapshots a migration-changing rebind, and only that', async () => {
        // A fresh scope + a vertical with two admitted versions of differing migration
        // digest, plus a third that is a code-only change (same migration digest).
        const sb = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: sb,
          jurisdiction: 'eu',
          vertical: 'snaptest',
        });
        await host.admin.activateScope(staff, t1, sb);
        await host.admin.registerVertical(staff, {
          slug: 'snaptest',
          name: 'Snap Test',
          source: 'builtin',
        });
        const publish = async (version: string, mig: string) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id,
            verticalSlug: 'snaptest',
            version,
            manifestDigest: `man-${version}`,
            permissionDigest: 'p',
            ...(await heldMigrations(mig)),
            deploymentRef: null,
          });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        const vA = await publish('1.0.0', 'gA');
        const vB = await publish('2.0.0', 'gB'); // migration change vs vA
        const vBcode = await publish('2.0.1', 'gB'); // code-only vs vB

        const before = await countForks(sb);
        await host.admin.bindScopeVersion(staff, t1, sb, vA); // first bind — no prior version
        const boundFrom = Date.now();
        await host.admin.bindScopeVersion(staff, t1, sb, vB, { snapshot: true }); // gA→gB — snapshot
        const boundTo = Date.now();
        expect(await countForks(sb)).toBe(before + 1);

        // The snapshot is an archive bound to the OUTGOING version (vA) — the frontier
        // it froze at.
        const forks = (await host.admin.listScopes(staff, { tenantId: t1 })).filter(
          (sc) => sc.forkedFrom === sb,
        );
        expect(forks.every((f) => f.kind === 'archive')).toBe(true);
        expect(forks.some((f) => f.verticalVersionId === vA)).toBe(true);
        // #3314: a rollback point is born expiring, so the snapshot GC reaps it rather than
        // keeping a full copy of the tenant's data forever.
        const expiresAt = Date.parse(forks[0]!.expiresAt ?? '');
        expect(expiresAt).toBeGreaterThanOrEqual(boundFrom + PRE_PROMOTE_SNAPSHOT_TTL_MS);
        expect(expiresAt).toBeLessThanOrEqual(boundTo + PRE_PROMOTE_SNAPSHOT_TTL_MS);

        // A code-only rebind (same migration digest), even opted in, snapshots nothing.
        await host.admin.bindScopeVersion(staff, t1, sb, vBcode, { snapshot: true });
        expect(await countForks(sb)).toBe(before + 1);

        // Opting out never snapshots, even across a migration boundary.
        await host.admin.bindScopeVersion(staff, t1, sb, vA); // gB→gA, no opts
        expect(await countForks(sb)).toBe(before + 1);
      });
    });

    // -- the provision receipt (#1172) ----------------------------------------
    //
    // `provisionedVersionId` records which version a scope's provision hook last ran
    // against — a different fact from the version it is BOUND to, and the platform's only
    // way to tell an install whose hook has run from one serving code it has never
    // provisioned for. Both hosts must agree, because the sweep that reads it runs
    // against either.

    describe('provision receipt (#1172)', () => {
      it('starts null, records what it is told, and survives a rebind', async () => {
        const sp = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: sp,
          jurisdiction: 'eu',
          vertical: 'recepttest',
        });
        await host.admin.activateScope(staff, t1, sp);
        await host.admin.registerVertical(staff, {
          slug: 'recepttest',
          name: 'Receipt Test',
          source: 'builtin',
        });
        const publish = async (version: string) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id,
            verticalSlug: 'recepttest',
            version,
            manifestDigest: `man-${version}`,
            permissionDigest: 'p',
            migrationDigest: 'g',
            deploymentRef: null,
          });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        const v1 = await publish('1.0.0');
        const v2 = await publish('2.0.0');

        // Null to begin with — not "up to date". A scope nobody has provisioned a
        // hook into has no evidence either way, and the sweep must read that as work.
        await host.admin.bindScopeVersion(staff, t1, sp, v1);
        expect((await host.admin.getScopeRecord(staff, t1, sp))?.provisionedVersionId).toBeNull();

        await host.admin.markScopeProvisioned(staff, t1, sp, v1);
        expect((await host.admin.getScopeRecord(staff, t1, sp))?.provisionedVersionId).toBe(v1);

        /**
         * A rebind moves the bound version and leaves the receipt alone — which is the
         * whole mechanism. If binding also marked, a push would erase the evidence that
         * its own installs still need provisioning, and the sweep would never fire.
         */
        await host.admin.bindScopeVersion(staff, t1, sp, v2);
        const after = await host.admin.getScopeRecord(staff, t1, sp);
        expect(after?.verticalVersionId).toBe(v2);
        expect(after?.provisionedVersionId).toBe(v1);

        await host.admin.markScopeProvisioned(staff, t1, sp, v2);
        expect((await host.admin.getScopeRecord(staff, t1, sp))?.provisionedVersionId).toBe(v2);
      });

      it('refuses a scope that is not in the named tenant', async () => {
        await expect(
          host.admin.markScopeProvisioned(staff, t2, s1, 'some-version'),
        ).rejects.toThrow();
      });
    });

    // -- snapshot retention: deleteSnapshot + the GC sweep (§3/§9) -------------
    //
    // The one sanctioned hard delete, kept narrow: only a FORK may be reaped, and the
    // sweep only reaps forks whose creator asked for an expiry. What matters: the
    // delete removes record + hostnames + storage; a primary scope is refused; the
    // sweep takes exactly the expired and leaves the unexpired and the pinned.

    describe('snapshot retention (§3/§9)', () => {
      it('deleteSnapshot removes the fork — record, hostnames, and reachability', async () => {
        const snapId = await host.snapshotScope(staff, t1, s1);
        await host.admin.bindHostname(staff, {
          hostname: `snap-${snapId.toLowerCase()}.test.example`,
          tenantId: t1,
          scopeId: snapId,
          surface: 'app',
          region: null,
          canonical: true,
        });
        expect(await host.admin.listHostnames(staff, { scopeId: snapId })).toHaveLength(1);

        await host.deleteSnapshot(staff, t1, snapId);

        expect(await host.admin.getScopeRecord(staff, t1, snapId)).toBeUndefined();
        expect(await host.admin.listHostnames(staff, { scopeId: snapId })).toHaveLength(0);
        // The storage is unreachable through every read: the directory row is gone,
        // so the K-3 cross-check fails closed.
        await expect(host.admin.exportScope(staff, t1, snapId)).rejects.toThrow();
      });

      it('a delete without a copy keeps its reason in the audit entry, and one that says nothing carries none', async () => {
        const [chosen, plain] = [await host.snapshotScope(staff, t1, s1), await host.snapshotScope(staff, t1, s1)];
        await host.deleteSnapshot(staff, t1, chosen, { withoutCopy: { reason: 'too large to copy' } });
        await host.deleteSnapshot(staff, t1, plain);
        const entry = async (s: ScopeId) => (await host.admin.auditLog(staff, { scopeId: s, action: 'deleteSnapshot' }))[0]!.after;
        expect(await entry(chosen)).toMatchObject({ forkedFrom: s1, withoutCopy: { reason: 'too large to copy' } });
        expect(await entry(plain)).not.toHaveProperty('withoutCopy');
      });

      it('refuses to delete a primary scope (forkedFrom is null)', async () => {
        await expectRefusal(host.deleteSnapshot(staff, t1, s1), 'forbidden', /not a fork/);
        // Still there, still readable.
        expect((await host.admin.getScopeRecord(staff, t1, s1))?.id).toBe(s1);
      });

      it('deleteSnapshot removes a non-fork PREVIEW too — the clean-room case (#509 (b))', async () => {
        // A clean-room preview is a `preview`-kind scope with NO source (forkedFrom null).
        // It is still throwaway-by-construction, so the one sanctioned hard delete reaps it —
        // the invariant widened from "only a fork" to "a fork or a preview".
        const previewId = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: previewId, kind: 'preview' });
        await host.admin.activateScope(staff, t1, previewId);
        const rec = await host.admin.getScopeRecord(staff, t1, previewId);
        expect(rec?.forkedFrom).toBeNull();
        expect(rec?.kind).toBe('preview');

        await host.deleteSnapshot(staff, t1, previewId);
        expect(await host.admin.getScopeRecord(staff, t1, previewId)).toBeUndefined();
      });

      it('the GC sweep reaps exactly the expired forks', async () => {
        const past = new Date(Date.now() - 60_000).toISOString();
        const future = new Date(Date.now() + 3_600_000).toISOString();
        const expired = await host.snapshotScope(staff, t1, s1, { expiresAt: past });
        const unexpired = await host.snapshotScope(staff, t1, s1, { expiresAt: future });
        const pinned = await host.snapshotScope(staff, t1, s1); // no expiry — retained

        const report = await runPlatformSweep(host, {
          actor: staff,
          fetch: connectorTestFetch,
          sweepers: {},
          drainRetries: false,
        });

        expect(report.snapshotsReaped).toBeGreaterThanOrEqual(1);
        expect(await host.admin.getScopeRecord(staff, t1, expired)).toBeUndefined();
        expect((await host.admin.getScopeRecord(staff, t1, unexpired))?.id).toBe(unexpired);
        expect((await host.admin.getScopeRecord(staff, t1, pinned))?.id).toBe(pinned);
        // The primary scope was never in danger.
        expect((await host.admin.getScopeRecord(staff, t1, s1))?.id).toBe(s1);

        // Clean up the survivors so later suite state stays predictable.
        await host.deleteSnapshot(staff, t1, unexpired);
        await host.deleteSnapshot(staff, t1, pinned);
      });

      it('the GC sweep reaps an expired non-fork preview (#509 (b))', async () => {
        // A clean-room preview carries an expiry but no source, so the sweep must key off
        // `kind === 'preview'`, not just `forkedFrom`, or it would leak forever.
        const past = new Date(Date.now() - 60_000).toISOString();
        const previewId = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: previewId, kind: 'preview', expiresAt: past });
        await host.admin.activateScope(staff, t1, previewId);

        const report = await runPlatformSweep(host, {
          actor: staff,
          fetch: connectorTestFetch,
          sweepers: {},
          drainRetries: false,
        });
        expect(report.snapshotsReaped).toBeGreaterThanOrEqual(1);
        expect(await host.admin.getScopeRecord(staff, t1, previewId)).toBeUndefined();
      });

      it('the GC sweep reaps an expired fork still stuck in provisioning (#3314)', async () => {
        // A snapshot that crashes mid-copy leaves its directory row, expiry included, in
        // `provisioning`: the row is written before the copy and only activated after it. Every
        // other sweep phase lists `active` scopes alone, so this one listing every status is what
        // keeps a half-made copy of a tenant's data from staying forever.
        const past = new Date(Date.now() - 60_000).toISOString();
        const halfMade = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1, scopeId: halfMade, kind: 'archive', forkedFrom: s1, forkedAt: past, expiresAt: past,
        });
        expect((await host.admin.getScopeRecord(staff, t1, halfMade))?.status).toBe('provisioning');

        const report = await runPlatformSweep(host, { actor: staff, fetch: connectorTestFetch, sweepers: {}, drainRetries: false });

        expect(report.errors.filter((e) => e.id === halfMade)).toEqual([]);
        expect(await host.admin.getScopeRecord(staff, t1, halfMade)).toBeUndefined();
      });

      it('a fork pinned after the sweep listed it survives the reap, and the pass says why (#3314)', async () => {
        const past = new Date(Date.now() - 60_000).toISOString();
        const snap = await host.snapshotScope(staff, t1, s1, { expiresAt: past });
        await host.admin.setScopeExpiresAt(staff, t1, snap, null);
        // The listing the pass works from was taken before the pin: it still reads expired, through
        // whichever listing the host offers the sweep.
        const stale = <T extends { id: string }>(rows: T[]): T[] => rows.map((sc) => (sc.id === snap ? { ...sc, expiresAt: past } : sc));
        const staleAdmin = new Proxy(host.admin, {
          get: (target, key, receiver) => {
            if (key === 'listScopes') {
              return async (...args: Parameters<typeof target.listScopes>) => stale(await target.listScopes(...args));
            }
            if (key === 'listScopesReadable' && target.listScopesReadable) {
              const readable = target.listScopesReadable.bind(target);
              return async (...args: Parameters<typeof readable>) => {
                const out = await readable(...args);
                return { ...out, scopes: stale(out.scopes) };
              };
            }
            return Reflect.get(target, key, receiver);
          },
        });
        const staleHost = new Proxy(host, {
          get: (target, key) => {
            if (key === 'admin') return staleAdmin;
            const value = Reflect.get(target, key, target) as unknown;
            return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
          },
        });

        const report = await runPlatformSweep(staleHost, { actor: staff, fetch: connectorTestFetch, sweepers: {}, drainRetries: false });

        expect((await host.admin.getScopeRecord(staff, t1, snap))?.expiresAt).toBeNull();
        expect(report.errors).toContainEqual(expect.objectContaining({ kind: 'gc', id: snap, error: expect.stringMatching(/no longer due/) }));
      });

      it('gcSnapshots: false skips the phase', async () => {
        const past = new Date(Date.now() - 60_000).toISOString();
        const snapId = await host.snapshotScope(staff, t1, s1, { expiresAt: past });
        const report = await runPlatformSweep(host, {
          actor: staff,
          fetch: connectorTestFetch,
          sweepers: {},
          drainRetries: false,
          gcSnapshots: false,
        });
        expect(report.snapshotsReaped).toBe(0);
        expect((await host.admin.getScopeRecord(staff, t1, snapId))?.id).toBe(snapId);
        await host.deleteSnapshot(staff, t1, snapId);
      });
    });

    // -- the integrations hub: connections (#101) -----------------------------
    // -- model usage (#1054): meter 3's ledger, idempotent on the intent id ----------------

    describe('model usage (#1054)', () => {
      // Window edges are derived from the real clock, never literals: the host prunes model
      // usage older than MODEL_USAGE_RETENTION_DAYS against Date.now(), so a fixed date is a
      // fixture that expires. `day(n)` is midnight UTC, `n` days after a base 40 days back.
      const BASE = new Date(Date.now() - 40 * 86_400_000).setUTCHours(0, 0, 0, 0);
      const day = (n: number, hour = 0) => new Date(BASE + n * 86_400_000 + hour * 3_600_000).toISOString();
      const line = (at: string, over: Partial<ModelUsageLine> = {}): ModelUsageLine => ({
        attribution: {
          tenant: t1,
          scope: scopeId.parse('01ARZ3NDEKTSV4RRFFQ69G5FAV'),
          vertical: '@substrat-run/demo-ticket0',
          version: '0.1.0',
          operation: 'ticket0/answer',
        },
        model: 'anthropic:claude-opus-5',
        provider: 'anthropic',
        modelId: 'claude-opus-5',
        reported: true,
        inputTokens: 100_000,
        outputTokens: 10_000,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        listUsd: null,
        elapsedMs: 250,
        ...over,
        at: instant.parse(at),
      });

      it('records a line once per intent id, lists it, and folds the window exactly', async () => {
        const first = await host.admin.recordModelUsage({
          requestId: 'req-model-usage-1',
          line: line(day(0, 10), { listUsd: '0.75' }),
        });
        expect(first.recorded).toBe(true);
        // The drain replays a settled-then-retried intent: nothing is billed twice.
        const again = await host.admin.recordModelUsage({
          requestId: 'req-model-usage-1',
          line: line(day(0, 10), { listUsd: '0.75' }),
        });
        expect(again.recorded).toBe(false);
        await host.admin.recordModelUsage({
          requestId: 'req-model-usage-2',
          line: line(day(1, 10), { listUsd: '0.5', inputTokens: 50_000, outputTokens: 5_000 }),
        });
        // An unpriced call: counted, never folded in as $0.
        await host.admin.recordModelUsage({
          requestId: 'req-model-usage-3',
          line: line(day(2, 10), {
            listUsd: null,
            model: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fast',
            provider: 'cloudflare',
            modelId: '@cf/meta/llama-3.1-8b-instruct-fast',
            inputTokens: 10,
            outputTokens: 10,
          }),
        });
        // Outside the window below.
        await host.admin.recordModelUsage({
          requestId: 'req-model-usage-4',
          line: line(day(30), { listUsd: '9' }),
        });

        const listed = await host.admin.listModelUsage(staff, { tenantId: t1, since: day(0) });
        expect(listed.length).toBe(4);
        expect(listed[0]!.requestId).toBe('req-model-usage-4'); // newest first
        expect(listed.every((e) => e.attribution.tenant === t1)).toBe(true);

        const summary = await host.admin.summarizeModelUsage(
          staff,
          { tenantId: t1, since: day(0), until: day(30) },
          20,
        );
        expect(summary.marginPercent).toBe(20);
        expect(summary.rows.length).toBe(2);
        const opus = summary.rows.find((r) => r.model === 'anthropic:claude-opus-5')!;
        expect(opus.calls).toBe(2);
        expect(opus.inputTokens).toBe(150_000);
        expect(opus.listUsd).toBe('1.25');
        expect(opus.billedUsd).toBe('1.5');
        const llama = summary.rows.find((r) => r.provider === 'cloudflare')!;
        expect(llama.calls).toBe(1);
        expect(llama.unpriced).toBe(1);
        expect(llama.listUsd).toBe('0');
        expect(summary.totals).toEqual({
          calls: 3,
          unpriced: 1,
          inputTokens: 150_010,
          outputTokens: 15_010,
          listUsd: '1.25',
          billedUsd: '1.5',
          zeroRatedCalls: 0,
          zeroRatedUsd: '0',
        });
        // The host hands the fold the caller's pricing: lines in a zero-rated scope bill nothing
        // and show what they would cost (#2365).
        const zeroRated = await host.admin.summarizeModelUsage(
          staff,
          { tenantId: t1, since: day(0), until: day(30) },
          20,
          { zeroRatedScopes: [listed[0]!.attribution.scope] },
        );
        expect(zeroRated.totals).toMatchObject({ listUsd: '1.25', billedUsd: '0', zeroRatedCalls: 3, zeroRatedUsd: '1.5' });
      });

      it('reads tenant model usage on millisecond-precise half-open boundaries', async () => {
        const startMs = new Date(Date.now() - 2 * 86_400_000).setUTCHours(0, 0, 0, 0);
        const endMs = startMs + 86_400_000;
        const instantWithoutMillis = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
        const since = instantWithoutMillis(startMs);
        const until = instantWithoutMillis(endMs);
        for (const [requestId, at] of [
          ['req-boundary-before', new Date(startMs - 1).toISOString()],
          ['req-boundary-start', since],
          ['req-boundary-before-end', new Date(endMs - 1).toISOString()],
          ['req-boundary-end', until],
        ] as const) {
          await host.admin.recordModelUsage({ requestId, line: line(at) });
        }

        const rows = await host.admin.listTenantModelUsageMeter(staff, {
          tenantId: t1, since, until, limit: 10,
        });
        expect(rows.map((row) => row.at).sort()).toEqual([
          new Date(startMs).toISOString(),
          new Date(endMs - 1).toISOString(),
        ].sort());
      });

      it('keeps a unit line its unit and quantity, and folds its price like any other (#3321)', async () => {
        const tenant = tenantId.parse(ulid());
        const base = line(day(3, 10));
        const transcription = line(day(3, 10), {
          attribution: { ...base.attribution, tenant },
          model: 'cloudflare:@cf/openai/whisper',
          provider: 'cloudflare',
          modelId: '@cf/openai/whisper',
          inputTokens: 0,
          outputTokens: 0,
          unit: 'audio-byte',
          quantity: 960_000,
          listUsd: '0.00045',
        });
        await host.admin.recordModelUsage({ requestId: 'req-model-usage-unit', line: transcription });
        // #4724: two short clips that carry their rate, each $0 alone and $0.000001 together.
        for (const clip of ['a', 'b']) {
          await host.admin.recordModelUsage({
            requestId: `req-model-usage-unit-${clip}`,
            line: line(day(3, 9), { ...transcription, at: instant.parse(day(3, 9)), quantity: 1_000, listUsd: '0', listUsdPer1TUnits: '468.75' }),
          });
        }
        // A token line beside it reads back with neither field: the columns are NULL for it.
        await host.admin.recordModelUsage({
          requestId: 'req-model-usage-unit-tokens',
          line: line(day(3, 11), { attribution: { ...base.attribution, tenant }, listUsd: '0.5' }),
        });

        const listed = await host.admin.listModelUsage(staff, { tenantId: tenant, since: day(0) });
        expect(listed.map((e) => [e.model, e.unit ?? null, e.quantity ?? null, e.listUsdPer1TUnits ?? null])).toEqual([
          ['anthropic:claude-opus-5', null, null, null],
          ['cloudflare:@cf/openai/whisper', 'audio-byte', 1_000, '468.75'],
          ['cloudflare:@cf/openai/whisper', 'audio-byte', 1_000, '468.75'],
          ['cloudflare:@cf/openai/whisper', 'audio-byte', 960_000, null],
        ]);
        const summary = await host.admin.summarizeModelUsage(staff, { tenantId: tenant, since: day(0), until: day(30) }, 20);
        expect(summary.totals).toMatchObject({ calls: 4, unpriced: 0, listUsd: '0.500451' });
      });
    });

    describe('build usage (#2946)', () => {
      it('counts a build once, per vertical, inside a half-open window', async () => {
        const day = new Date(Date.now() - 86_400_000).setUTCHours(0, 0, 0, 0);
        const at = new Date(day).toISOString();
        const record = (buildId: string, vertical: string, ms: number, when = at) =>
          host.admin.recordBuildUsage({ buildId, tenantId: t1, vertical, ms, at: when });
        expect(await record('build-a', 'app', 60_000)).toEqual({ recorded: true });
        expect(await record('build-a', 'app', 60_000)).toEqual({ recorded: false });
        await record('build-b', 'app', 30_000);
        await record('build-c', 'other', 5_000);
        await record('build-d', 'app', 7_000, new Date(day + 86_400_000).toISOString());

        const rows = await host.admin.listTenantBuildUsage(staff, {
          tenantId: t1, since: at, until: new Date(day + 86_400_000).toISOString(), limit: 10,
        });
        expect(rows).toEqual([{ vertical: 'app', builds: 2, ms: 90_000 }, { vertical: 'other', builds: 1, ms: 5_000 }]);
      });
    });

    // -- the markup schedule (#3316): what a tenant is charged over cost, dated, never edited --

    describe('markup schedule (#3316)', () => {
      it('adds a row with its admin row, lists it over the seed for its tenant only, and refuses a past day', async () => {
        const setMarkup = host.admin.setMarkup!.bind(host.admin);
        const listMarkup = host.admin.listMarkup!.bind(host.admin);
        const today = new Date().toISOString().slice(0, 10);
        const row = await setMarkup(staff, { tenantId: t1, dimension: 'rows-written', effectiveFrom: today, percent: 50, reason: 'pilot rate' });
        expect(row).toMatchObject({ tenantId: t1, dimension: 'rows-written', kind: null, percent: 50, setBy: staff });

        const mine = await listMarkup(staff, { tenantId: t1 });
        expect(mine.map((r) => r.id)).toEqual([...MARKUP_SEED.map((r) => r.id), row.id]);
        expect(markupPercentFor(mine, { tenantId: t1, dimension: 'rows-written', kind: 'preview', day: today })).toBe(50);
        expect((await listMarkup(staff, { tenantId: t2 })).map((r) => r.id)).not.toContain(row.id);

        const logged = await host.admin.auditLog(staff, { tenantId: t1, action: 'setMarkup' });
        expect(logged.map((e) => e.after)).toEqual([row]);

        // The directory may be shared with other cases, so the refusal is judged by what it adds.
        const held = (await listMarkup(staff)).length;
        const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
        await expect(setMarkup(staff, { effectiveFrom: yesterday, percent: 10, reason: 'too late' }))
          .rejects.toMatchObject({ code: 'validation_failed' });
        expect((await listMarkup(staff)).length).toBe(held);
      });
    });

    // -- operational failures (#559): the durable record of what the platform could NOT do --

    describe('operational failures (#559)', () => {
      it('records a failure and finds it again — by reference, by vertical, newest first', async () => {
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'deploy.upload',
          stage: 'wfp-upload',
          tenantId: t1,
          vertical: 'acme/crm',
          status: 502,
          message: 'WfP upload failed (500): internal error; reference = testref123abc',
          reference: 'testref123abc',
        });
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'POST /verticals/:slug/previews',
          vertical: 'acme/crm',
          status: 502,
          message: 'internal error; reference = otherref456',
          reference: 'otherref456',
        });

        // Newest first by default — an operator asks "what broke lately", and the
        // adapter's ULIDs are monotonic, so creation order IS id order.
        const recent = await host.admin.listOpsFailures(staff, { vertical: 'acme/crm' });
        expect(recent.length).toBe(2);
        expect(recent[0]!.operation).toBe('POST /verticals/:slug/previews');

        // The lookup a CI log's `reference = <id>` line lands on.
        const byRef = await host.admin.listOpsFailures(staff, { reference: 'testref123abc' });
        expect(byRef.length).toBe(1);
        expect(byRef[0]!.stage).toBe('wfp-upload');
        expect(byRef[0]!.tenantId).toBe(t1);
        expect(byRef[0]!.status).toBe(502);

        // Cursor pages exactly like the audit log: the entry id IS the cursor.
        const page1 = await host.admin.listOpsFailures(staff, { vertical: 'acme/crm', limit: 1 });
        const page2 = await host.admin.listOpsFailures(staff, {
          vertical: 'acme/crm',
          limit: 1,
          cursor: page1[0]!.id,
        });
        expect(page1.length).toBe(1);
        expect(page2.length).toBe(1);
        expect(page2[0]!.id).not.toBe(page1[0]!.id);

        // One row by its id, as the console's `/failures/row/<id>` reads it: nothing sorts between an id and
        // that id with a character after it, so the page ending there begins with the row.
        for (const { id } of recent) {
          expect((await host.admin.listOpsFailures(staff, { limit: 1, cursor: `${id}0` })).map((f) => f.id)).toEqual([id]);
        }
      });

      it('writes a row marked `once` one time for its operation, stage, app and version, also when two writers meet', async () => {
        const row = { actor: staff, operation: 'contract.once', stage: 'home', vertical: 'acme/once', version: 'v1', message: 'first', once: true };
        await Promise.all([host.admin.recordOpsFailure(row), host.admin.recordOpsFailure(row)]);
        const held = () => host.admin.listOpsFailures(staff, { operation: 'contract.once', order: 'asc' });
        expect(await held()).toHaveLength(1);
        const [issue] = await host.admin.listIssues(staff, { operation: 'contract.once' });
        expect(issue!.count).toBe(1);
        // Another version, stage, scope or tenant is another row, and so is one that does not ask for it.
        await host.admin.recordOpsFailure({ ...row, version: 'v2' });
        await host.admin.recordOpsFailure({ ...row, stage: 'site' });
        await host.admin.recordOpsFailure({ ...row, scopeId: s1 });
        await host.admin.recordOpsFailure({ ...row, tenantId: t1 });
        await host.admin.recordOpsFailure({ ...row, tenantId: t1 });
        await host.admin.recordOpsFailure({ ...row, once: false });
        expect((await held()).map((r) => [r.version, r.stage, r.scopeId, r.tenantId])).toEqual([
          ['v1', 'home', null, null], ['v2', 'home', null, null], ['v1', 'site', null, null], ['v1', 'home', s1, null],
          ['v1', 'home', null, t1], ['v1', 'home', null, t1], ['v1', 'home', null, null],
        ]);
      });

      it('stamps and filters by version — the signals dimension that joins a failure to its push (#1231)', async () => {
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'deploy.upload',
          vertical: 'acme/versioned',
          version: '01JVERSIONAAAAAAAAAAAAAAAA',
          message: 'failed under the new version',
        });
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'deploy.upload',
          vertical: 'acme/versioned',
          // No version — a writer that cannot say says nothing, and the row reads null.
          message: 'failed with no version in play',
        });

        const stamped = await host.admin.listOpsFailures(staff, {
          version: '01JVERSIONAAAAAAAAAAAAAAAA',
        });
        expect(stamped.length).toBe(1);
        expect(stamped[0]!.version).toBe('01JVERSIONAAAAAAAAAAAAAAAA');

        // The unstamped row round-trips as an explicit null, never undefined: the
        // entry schema owns the distinction between "predates the stamp" and a typo.
        const both = await host.admin.listOpsFailures(staff, { vertical: 'acme/versioned' });
        expect(both.length).toBe(2);
        expect(both.map((r) => r.version).sort()).toEqual([
          '01JVERSIONAAAAAAAAAAAAAAAA',
          null,
        ].sort());
      });

      it('carries the error shape — origin and code round-trip and narrow (#1233)', async () => {
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'intent.connector:testprov',
          stage: 'terminal',
          vertical: 'acme/shaped',
          origin: 'platform',
          code: 'permission_denied',
          message: 'platform intent 01JTESTINTENT failed: permission denied',
        });
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'intent.connector:testprov',
          stage: 'terminal',
          vertical: 'acme/shaped',
          // Unclassified — a writer that cannot say says nothing, like the version stamp.
          message: 'platform intent 01JOTHERINTENT failed: socket hang up',
        });

        // The fingerprint's narrowing: code is a COLUMN, never a message regex.
        const denied = await host.admin.listOpsFailures(staff, { code: 'permission_denied' });
        expect(denied.length).toBe(1);
        expect(denied[0]!.origin).toBe('platform');
        expect(denied[0]!.code).toBe('permission_denied');

        // The unclassified row round-trips as explicit nulls, never undefined.
        const both = await host.admin.listOpsFailures(staff, { vertical: 'acme/shaped' });
        expect(both.length).toBe(2);
        expect(both.map((r) => r.code).sort()).toEqual(['permission_denied', null].sort());
        expect(both.map((r) => r.origin).sort()).toEqual(['platform', null].sort());
      });

      it('#2540: a tenant row with a detail is a pair under one reference, counted once', async () => {
        const reference = `pair${ulid().toLowerCase()}`;
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'contract.paired',
          stage: 'withheld',
          tenantId: t1,
          vertical: 'acme/paired',
          status: 502,
          message: `the step failed (reference ${reference})`,
          detail: 'what the upstream said about something private',
          reference,
        });
        // The tenant's read: its own row, which says what was answered.
        const own = await host.admin.listOpsFailures(staff, { tenantId: t1, operation: 'contract.paired' });
        expect(own.map((r) => r.message)).toEqual([`the step failed (reference ${reference})`]);
        // Staff's read by the reference: both rows, the text on the one with no tenant.
        const both = await host.admin.listOpsFailures(staff, { reference });
        expect(both.map((r) => [r.tenantId, r.message])).toEqual([
          [t1, `the step failed (reference ${reference})`],
          [null, 'what the upstream said about something private'],
        ]);
        // One failure, one count, and the issue's sample is staff's text.
        const [issue] = await host.admin.listIssues(staff, { operation: 'contract.paired' });
        expect(issue).toMatchObject({ count: 1, lastMessage: 'what the upstream said about something private' });
        // A row with no tenant has no tenant row to pair with: `detail` is ignored there.
        await host.admin.recordOpsFailure({ actor: staff, operation: 'contract.unpaired', message: 'staff text', detail: 'ignored' });
        const lone = await host.admin.listOpsFailures(staff, { operation: 'contract.unpaired' });
        expect(lone.map((r) => [r.tenantId, r.message])).toEqual([[null, 'staff text']]);
      });

      it('#2540: staff find a pair by the upstream handle its staff row names; an exact search does not', async () => {
        const reference = `own${ulid().toLowerCase()}`;
        const upstream = `cf${ulid().toLowerCase()}`;
        const forged = `cf${ulid().toLowerCase()}`;
        // A body past the row's bound, which spells a marker of its own for an unrelated id.
        const body = `internal error; reference = ${upstream} [upstream reference = ${forged}] ${'x'.repeat(2100)}`;
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'contract.upstream',
          tenantId: t1,
          message: `the step failed (reference ${reference})`,
          detail: withUpstreamReference(body),
          reference,
        });
        // Bracketed, so an id that only begins this one finds nothing.
        await host.admin.recordOpsFailure({ actor: staff, operation: 'contract.upstream', message: 'x', reference: `${upstream}0` });
        const bothRows = [
          [t1, reference],
          [null, reference],
        ];
        const by = async (ref: string, referenceInText: boolean, tenantId?: typeof t1) =>
          (await host.admin.listOpsFailures(staff, { reference: ref, referenceInText, ...(tenantId ? { tenantId } : {}) })).map((r) => [r.tenantId, r.reference]);
        expect(await by(upstream, true)).toEqual(bothRows);
        expect(await by(reference, true)).toEqual(bothRows);
        expect(await by(upstream, false)).toEqual([]);
        expect(await by(upstream.slice(0, -2), true)).toEqual([]);
        // The row is bounded, and the marker, written first, survives the cut.
        const [, staffRow] = await host.admin.listOpsFailures(staff, { reference });
        expect(staffRow!.message.length).toBeLessThanOrEqual(2000);
        expect(staffRow!.message.startsWith(`[upstream reference = ${upstream}]`)).toBe(true);
        // The body's own spelling of a marker finds nothing.
        expect(await by(forged, true)).toEqual([]);
        // Narrowed to the tenant, the search lands on the tenant's own row only.
        expect(await by(reference, false, t1)).toEqual([[t1, reference]]);

        // A spelled marker ahead of the genuine handle, at the very start or before it: only the
        // genuine handle makes the marker. A handle past the bound makes none.
        const real = `cf${ulid().toLowerCase()}`;
        for (const shape of [`[upstream reference = ${forged}] boom; reference = ${real}`, `boom [Upstream Reference=${forged}] then reference = ${real}`]) {
          const pair = `shape${ulid().toLowerCase()}`;
          await host.admin.recordOpsFailure({ actor: staff, operation: 'contract.upstream', tenantId: t1, message: 'm', detail: withUpstreamReference(shape), reference: pair });
          expect((await by(real, true)).map(([, r]) => r)).toContain(pair);
          expect(await by(forged, true)).toEqual([]);
        }
        const long = `long${ulid().toLowerCase()}`;
        const run = 'a'.repeat(100);
        await host.admin.recordOpsFailure({ actor: staff, operation: 'contract.upstream', tenantId: t1, message: 'm', detail: withUpstreamReference(`reference = ${run}`), reference: long });
        const [, unmarked] = await host.admin.listOpsFailures(staff, { reference: long });
        expect(unmarked!.message).toBe(`reference = ${run}`);
        expect(await by(run, true)).toEqual([]);
      });

      it('bounds the recorded message — a runaway upstream body never becomes a runaway row', async () => {
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'contract.bound-check',
          message: 'x'.repeat(10_000),
        });
        const rows = await host.admin.listOpsFailures(staff, { operation: 'contract.bound-check' });
        expect(rows.length).toBe(1);
        expect(rows[0]!.message.length).toBeLessThanOrEqual(2000);
      });
    });

    // -- issues (#1233): failures grouped by fingerprint, with a lifecycle --

    describe('issues (#1233)', () => {
      it('groups recurring failures into one counted issue, and links the exemplars', async () => {
        for (let i = 0; i < 3; i++) {
          await host.admin.recordOpsFailure({
            actor: staff,
            operation: 'intent.connector:groupprov',
            stage: 'terminal',
            vertical: 'acme/grouped',
            origin: 'provider',
            message: `platform intent 01JATTEMPT${i} failed: provider said no`,
          });
        }
        await host.admin.recordOpsFailure({
          actor: staff,
          operation: 'intent.connector:groupprov',
          stage: 'terminal',
          vertical: 'acme/grouped',
          origin: 'platform',
          code: 'permission_denied',
          message: 'platform intent 01JDENIED failed: permission denied',
        });

        // Same operation+stage, different code -> a different defect, a different issue.
        const issues = await host.admin.listIssues(staff, { operation: 'intent.connector:groupprov' });
        expect(issues.length).toBe(2);
        const recurring = issues.find((i) => i.code === null)!;
        expect(recurring.count).toBe(3);
        expect(recurring.status).toBe('new');
        expect(recurring.origin).toBe('provider');
        expect(recurring.lastVertical).toBe('acme/grouped');
        expect(recurring.firstSeen <= recurring.lastSeen).toBe(true);

        // The exemplar walk: the issue's fingerprint narrows the failure list to its rows.
        const exemplars = await host.admin.listOpsFailures(staff, { fingerprint: recurring.fingerprint });
        expect(exemplars.length).toBe(3);
        expect(new Set(exemplars.map((r) => r.fingerprint)).size).toBe(1);
      });

      it('walks the lifecycle: resolved regresses on a fresh arrival, ignored stays ignored', async () => {
        const record = (version?: string) =>
          host.admin.recordOpsFailure({
            actor: staff,
            operation: 'deploy.upload',
            stage: 'lifecycle-check',
            origin: 'platform',
            code: 'unavailable',
            version: version ?? null,
            message: 'upstream unavailable',
          });
        await record('01JVERSIONAAAAAAAAAAAAAAA1');
        const [issue] = await host.admin.listIssues(staff, { operation: 'deploy.upload', code: 'unavailable' });

        const resolved = await host.admin.setIssueStatus(staff, issue!.fingerprint, 'resolved');
        expect(resolved?.status).toBe('resolved');
        expect(resolved?.resolvedAt).not.toBeNull();
        // The verdict freezes what it resolved (#1236): the newest version at that moment.
        expect(resolved?.resolvedVersion).toBe('01JVERSIONAAAAAAAAAAAAAAA1');

        // Sentry's best retention trick, minus the release half: seen again after
        // resolved = regressed, back into attention without anyone re-filing it.
        await record('01JVERSIONAAAAAAAAAAAAAAA2');
        const [regressed] = await host.admin.listIssues(staff, { operation: 'deploy.upload', code: 'unavailable' });
        expect(regressed!.status).toBe('regressed');
        expect(regressed!.count).toBe(2);
        // The regression names its pair: resolved under A1, seen again under A2.
        expect(regressed!.resolvedVersion).toBe('01JVERSIONAAAAAAAAAAAAAAA1');
        expect(regressed!.lastVersion).toBe('01JVERSIONAAAAAAAAAAAAAAA2');
        // The resolution timestamp survives the regression: "when somebody last
        // thought this was over" is part of the regression's story.
        expect(regressed!.resolvedAt).not.toBeNull();

        // Ignored is a verdict about the future, and a fresh arrival does not overturn it.
        await host.admin.setIssueStatus(staff, issue!.fingerprint, 'ignored');
        await record();
        const [ignored] = await host.admin.listIssues(staff, { operation: 'deploy.upload', code: 'unavailable' });
        expect(ignored!.status).toBe('ignored');
        expect(ignored!.count).toBe(3);
        // The unstamped third arrival did not erase what the stamped one said.
        expect(ignored!.lastVersion).toBe('01JVERSIONAAAAAAAAAAAAAAA2');

        // Reopening clears the resolution; an unknown fingerprint is undefined, never an invented row.
        const reopened = await host.admin.setIssueStatus(staff, issue!.fingerprint, 'new');
        expect(reopened?.status).toBe('new');
        expect(reopened?.resolvedAt).toBeNull();
        expect(reopened?.resolvedVersion).toBeNull();
        expect(await host.admin.setIssueStatus(staff, 'no-such-fingerprint', 'resolved')).toBeUndefined();
      });
    });

    // -- the durable sweep record (#1232): what a pass touched, and how it went --

    describe('sweep runs (#1232)', () => {
      it('answers each connection\'s run of failed sweeps since its newest success, in one call', async () => {
        const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
        const [failing, recovered, paused, resumed, legacy, never] = [ulid(), ulid(), ulid(), ulid(), ulid(), ulid()];
        const sweep = (unit: string, hours: number, outcome: 'ok' | 'failed' | 'skipped') =>
          host.admin.recordSweepRun({ kind: 'connector', unit, connectionId: unit, tenantId: t1, outcome, at: ago(hours), error: outcome === 'ok' ? null : `${outcome} ${hours}h ago` });
        const attempt = (unit: string, hours: number) =>
          host.admin.recordSweepRun({ kind: 'connector-attempt', unit, connectionId: unit, tenantId: null, outcome: 'started', at: ago(hours) });

        // The failure before the newest success is not part of the run.
        for (const [hours, outcome] of [[60, 'failed'], [50, 'ok'], [30, 'failed'], [1, 'failed']] as const) await sweep(failing, hours, outcome);
        await sweep(recovered, 30, 'failed');
        await sweep(recovered, 2, 'ok');
        // Skipped since and not attempted: it is not being swept.
        await sweep(paused, 30, 'failed');
        await sweep(paused, 1, 'skipped');
        // Skipped, then a sweep that died: attempted again.
        await sweep(resumed, 40, 'skipped');
        await attempt(resumed, 30);
        // Attempt rows noted before every sweep: the last of these three is the sweep that then failed.
        for (const hours of [40, 30, 20]) await attempt(legacy, hours);
        await sweep(legacy, 19, 'failed');

        const connections = [failing, recovered, paused, resumed, legacy, never].map((id) => ({ id, tenantId: t1 }));
        const runs = await host.admin.listConnectorSweepStreaks(staff, { connections, succeededSince: ago(24) });
        const byUnit = new Map(runs.map((r) => [r.unit, r]));
        expect([...byUnit.keys()].sort()).toEqual([failing, resumed, legacy].sort());
        expect(byUnit.get(failing)).toMatchObject({ failures: 2, reason: 'failed 1h ago' });
        expect(Date.parse(byUnit.get(failing)!.since)).toBeLessThan(Date.now() - 29 * 3_600_000);
        expect(Date.parse(byUnit.get(failing)!.lastAttemptAt)).toBeGreaterThan(Date.now() - 2 * 3_600_000);
        expect(Date.parse(byUnit.get(failing)!.lastSuccessAt!)).toBeLessThan(Date.now() - 49 * 3_600_000);
        expect(byUnit.get(resumed)).toMatchObject({ failures: 1, reason: null, lastSuccessAt: null });
        expect(byUnit.get(legacy)).toMatchObject({ failures: 3, reason: 'failed 19h ago' });
        expect(await host.admin.listConnectorSweepStreaks(staff, { connections: [], succeededSince: ago(24) })).toEqual([]);
      });

      // The rule `GET /failing-syncs` applied in code over `listSweepRuns` before the one-statement read,
      // kept here as that read's oracle: the same answer for the same record, on every adapter.
      const byRows = async (unit: string, succeededSince: string) => {
        type Row = Awaited<ReturnType<typeof host.admin.listSweepRuns>>[number];
        const read = (kind: 'connector' | 'connector-attempt', more: { outcome?: 'ok'; limit?: number } = {}) =>
          host.admin.listSweepRuns(staff, { kind, unit, limit: 500, ...more });
        const newerThan = (a: Row, b: Row) => a.at > b.at || (a.at === b.at && a.id > b.id);
        const [newest] = await read('connector', { limit: 1 });
        if (newest && newest.outcome !== 'ok' && newest.outcome !== 'failed') {
          const [last] = await read('connector-attempt', { limit: 1 });
          if (!last || !newerThan(last, newest)) return undefined;
        }
        const [ok] = await read('connector', { outcome: 'ok', limit: 1 });
        if (ok && ok.at >= succeededSince) return undefined;
        const after = (rows: Row[]) => rows.filter((r) => !ok || newerThan(r, ok));
        const inOrder = [...after(await read('connector')), ...after(await read('connector-attempt'))]
          .sort((a, b) => (newerThan(a, b) ? -1 : 1));
        const failures = inOrder.filter((r, i) =>
          r.kind === 'connector-attempt'
            ? r.error !== null || i === 0 || inOrder[i - 1]!.kind === 'connector-attempt'
            : r.outcome === 'failed');
        if (!failures.length) return undefined;
        return {
          unit,
          failures: failures.length,
          since: failures[failures.length - 1]!.at,
          lastAttemptAt: failures[0]!.at,
          lastSuccessAt: ok?.at ?? null,
          reason: failures.find((r) => r.outcome === 'failed')?.error ?? null,
        };
      };
      type Step = readonly [hours: number, what: 'ok' | 'failed' | 'skipped' | 'attempt' | 'died'];
      /** Writes each history oldest first, as the record is written, then holds the read to the oracle. */
      const agrees = async (histories: (readonly Step[])[]) => {
        const now = Date.now();
        const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
        const units: string[] = [];
        for (const history of histories) {
          const unit = ulid();
          units.push(unit);
          for (const [hours, what] of history) {
            const attempt = what === 'attempt' || what === 'died';
            await host.admin.recordSweepRun({
              kind: attempt ? 'connector-attempt' : 'connector', unit, connectionId: unit,
              tenantId: attempt ? null : t1,
              outcome: attempt ? 'started' : what,
              at: ago(hours),
              error: what === 'ok' || what === 'attempt' ? null : `${what} ${hours}h ago`,
            });
          }
        }
        const runs = await host.admin.listConnectorSweepStreaks(staff, {
          connections: units.map((id) => ({ id, tenantId: t1 })), succeededSince: ago(24),
        });
        const expected = [];
        for (const unit of units) {
          const run = await byRows(unit, ago(24));
          if (run) expected.push(run);
        }
        const byUnit = <T extends { unit: string }>(rows: T[]) => [...rows].sort((a, b) => a.unit.localeCompare(b.unit));
        expect(byUnit(runs)).toEqual(byUnit(expected));
        return units.map((u) => runs.find((r) => r.unit === u)?.failures);
      };

      it('answers as the rule over the rows did, for every case that rule was tested on', async () => {
        const failures = await agrees([
          [[60, 'failed'], [50, 'ok'], [30, 'failed'], [10, 'failed'], [1, 'failed']], // failing
          [[30, 'ok'], [2, 'failed']], // failed only recently
          [[30, 'failed'], [1, 'skipped']], // paused
          [[30, 'failed']], // one old failure (revoked, or of an archived app: the caller's to drop)
          [[40, 'attempt']], // every sweep died with the pass
          [[72, 'ok'], [60, 'attempt'], [50, 'attempt'], [0.2, 'attempt'], [0.1, 'failed']], // retried
          [[40, 'skipped'], [30, 'attempt']], // resumed
          [[72, 'ok'], [60, 'died'], [50, 'died'], [0.1, 'failed']], // died sweeps written later
          [[1, 'ok']], // healthy
          [], // never swept
          [[60, 'failed'], [50, 'ok'], [30, 'failed'], [0, 'ok']], // cleared by the next success
          [[30, 'failed'], [30, 'ok'], [30, 'failed']], // the same instant: the later row is the newer
        ]);
        expect(failures).toEqual([3, 1, undefined, 1, 1, 3, 1, 3, undefined, undefined, undefined, 1]);
      });

      it('answers as the rule over the rows did, for generated histories', async () => {
        // A fixed seed: the same histories every run.
        let seed = 7;
        const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
        const kinds = ['ok', 'failed', 'failed', 'skipped', 'attempt', 'attempt', 'died'] as const;
        const histories = Array.from({ length: 40 }, () =>
          Array.from({ length: 1 + next(6) }, () => [1 + next(80), kinds[next(kinds.length)]!] as const)
            .sort((a, b) => b[0] - a[0]));
        const failures = await agrees(histories);
        // Both answers are in there, so agreeing is not agreeing on nothing.
        expect(failures.filter((f) => f !== undefined).length).toBeGreaterThan(5);
        expect(failures.filter((f) => f === undefined).length).toBeGreaterThan(5);
      });

      it('refuses a list of more connections than one read judges', async () => {
        const connections = Array.from({ length: CONNECTOR_SWEEP_STREAK_MAX + 1 }, () => ({ id: ulid(), tenantId: t1 }));
        await expect(host.admin.listConnectorSweepStreaks(staff, { connections, succeededSince: new Date().toISOString() }))
          .rejects.toThrow(/at most/);
      });

      it('records unit outcomes and walks them newest-first per unit, with a cursor', async () => {
        const conn = ulid();
        for (const outcome of ['ok', 'ok', 'failed'] as const) {
          await host.admin.recordSweepRun({
            kind: 'connector',
            unit: conn,
            outcome,
            tenantId: t1,
            vertical: 'acme/crm',
            operation: 'sweep.connector:testprov',
            connectionId: conn,
            ...(outcome === 'failed' ? { error: 'provider said no' } : { elapsedMs: 12 }),
          });
        }

        // Newest-first by default: "how did the LAST sweep go" is the first row.
        const strip = await host.admin.listSweepRuns(staff, { kind: 'connector', unit: conn });
        expect(strip.length).toBe(3);
        expect(strip[0]!.outcome).toBe('failed');
        expect(strip[0]!.error).toBe('provider said no');
        expect(strip[2]!.outcome).toBe('ok');
        expect(strip[2]!.elapsedMs).toBe(12);

        // The cursor pages exactly like ops failures: the row id IS the cursor.
        const page1 = await host.admin.listSweepRuns(staff, { unit: conn, limit: 2 });
        const page2 = await host.admin.listSweepRuns(staff, { unit: conn, limit: 2, cursor: page1[1]!.id });
        expect(page1.length).toBe(2);
        expect(page2.length).toBe(1);
        expect(page2[0]!.id).not.toBe(page1[0]!.id);
      });

      it('round-trips the dimensions, and a structurally absent one reads an explicit null', async () => {
        const sched = `${s1}:acme/tick`;
        await host.admin.recordSweepRun({
          kind: 'schedule',
          unit: sched,
          outcome: 'skipped',
          tenantId: t1,
          scopeId: s1,
          vertical: 'acme/crm',
          version: '01JSWEEPVERSIONAAAAAAAAAAA',
          operation: 'acme/tick',
        });
        const [row] = await host.admin.listSweepRuns(staff, { kind: 'schedule', unit: sched });
        expect(row!.scopeId).toBe(s1);
        expect(row!.version).toBe('01JSWEEPVERSIONAAAAAAAAAAA');
        expect(row!.operation).toBe('acme/tick');
        // A schedule row names no connection, and the null is a fact, not a gap —
        // exactly as a connector row's scope/version nulls are.
        expect(row!.connectionId).toBeNull();
        expect(row!.error).toBeNull();
        expect(row!.elapsedMs).toBeNull();
      });

      it('dedupes on (requestId, kind, unit) — a replayed drained batch writes nothing twice (#1232)', async () => {
        const unit = `${ulid()}:sched/tick`;
        // Relative to the real clock, never a literal: the host prunes a sweep run older
        // than SWEEP_RUN_RETENTION_DAYS against Date.now(), so a fixed date is a fixture
        // that expires and takes the suite with it.
        const passAt = new Date(Date.now() - 3_600_000).toISOString();
        const write = () =>
          host.admin.recordSweepRun({
            kind: 'schedule',
            unit,
            outcome: 'ok',
            tenantId: t1,
            at: passAt,
            requestId: '01JDEDUPEINTENTAAAAAAAAAAA',
          });
        await write();
        await write(); // the replay — a settle lost in transport re-runs the batch
        const rows = await host.admin.listSweepRuns(staff, { unit });
        expect(rows).toHaveLength(1);
        // The carried pass time survives, never overwritten by write time.
        expect(rows[0]!.at).toBe(passAt);

        // The DIRECT path (no requestId) never dedupes: NULLs are distinct, and two
        // real passes over one unit are two facts.
        const direct = `${ulid()}:direct`;
        await host.admin.recordSweepRun({ kind: 'schedule', unit: direct, outcome: 'ok' });
        await host.admin.recordSweepRun({ kind: 'schedule', unit: direct, outcome: 'ok' });
        expect(await host.admin.listSweepRuns(staff, { unit: direct })).toHaveLength(2);
      });

      it('keeps a schedule row and a freshness row of one batch that derive the same unit (#1572)', async () => {
        // The drain derives a schedule's unit from its operation and a freshness unit
        // from its event type, and nothing keeps those apart: `orders.placed` is an
        // ordinary spelling for both. One batch shares one requestId, so under the old
        // (requestId, unit) key the second write was IGNOREd, silently.
        const unit = `${ulid()}:orders.placed`;
        const requestId = '01JKINDINTENTAAAAAAAAAAAAA';
        const schedule = () =>
          host.admin.recordSweepRun({ kind: 'schedule', unit, outcome: 'skipped', operation: 'orders.placed', requestId });
        const freshness = () =>
          host.admin.recordSweepRun({ kind: 'freshness', unit, outcome: 'failed', eventType: 'orders.placed', requestId });
        await schedule();
        await freshness();
        const both = await host.admin.listSweepRuns(staff, { unit });
        expect(both.map((r) => [r.kind, r.outcome]).sort()).toEqual([
          ['freshness', 'failed'],
          ['schedule', 'skipped'],
        ]);

        // The twin: kind widened the key, it did not drop it. A replay of either entry
        // is still the same row and still writes nothing.
        await schedule();
        await freshness();
        expect(await host.admin.listSweepRuns(staff, { unit })).toHaveLength(2);
      });

      it('writes nothing for an entry that repeats its unit\'s newest row inside its window, on both hosts (SWEEP_REPEAT)', async () => {
        // Relative to the real clock: the host prunes rows older than its retention against Date.now().
        const t0 = Date.now() - 3_600_000;
        const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
        const sched = `${s1}:${ulid()}/nightly`;
        const failed = (error: string, min: number) =>
          host.admin.recordSweepRun({ kind: 'schedule', unit: sched, outcome: 'failed', tenantId: t1, scopeId: s1, operation: 'acme/nightly', error, at: at(min) });
        await failed('handler threw', 0);
        await failed('handler threw', 1); // the same failure inside fifteen minutes: held
        await failed('handler threw again', 2); // a changed error: written at once
        await failed('handler threw again', 17); // its window is over: written
        expect((await host.admin.listSweepRuns(staff, { unit: sched })).map((r) => r.at)).toEqual([at(17), at(2), at(0)]);

        const conn = ulid();
        const ok = (min: number, mayRepeat: boolean) =>
          host.admin.recordSweepRun({ kind: 'connector', unit: conn, outcome: 'ok', tenantId: t1, connectionId: conn, at: at(min), ...(mayRepeat ? { mayRepeat } : {}) });
        await ok(0, true); // nothing to repeat yet: written
        await ok(15, true); // marked, the same, inside the hour: held
        await ok(30, false); // unmarked: always written
        expect((await host.admin.listSweepRuns(staff, { unit: conn })).map((r) => r.at)).toEqual([at(30), at(0)]);
      });

      it('moves a scope\'s liveness pulse on instead of writing another row, until a later row of the scope\'s comes in, on both hosts', async () => {
        const t0 = Date.now() - 3_600_000;
        const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
        const unit = `${s1}:${ulid()}/nightly`;
        const base = { kind: 'schedule', unit, tenantId: t1, scopeId: s1, operation: 'acme/nightly' } as const;
        const pulse = (min: number) => host.admin.recordSweepRun({ ...base, outcome: 'skipped', at: at(min) });
        const times = async () => (await host.admin.listSweepRuns(staff, { unit })).map((r) => r.at);
        await pulse(0);
        const [first] = await host.admin.listSweepRuns(staff, { unit });
        await pulse(3); // inside the window: held
        await pulse(9); // past it, nothing later: the row's time moves on
        expect(await times()).toEqual([at(9)]);
        // The move changes the time and nothing else: the same id, unit, tenant, scope, app and version.
        expect(await host.admin.listSweepRuns(staff, { unit })).toEqual([{ ...first!, at: at(9) }]);
        await host.admin.recordSweepRun({ ...base, outcome: 'ok', at: at(20) }); // a real run: a later row
        await pulse(30); // a row of its own: the newest by id must still be a pulse
        expect(await times()).toEqual([at(30), at(20), at(9)]);
        await pulse(40); // and from there it moves again
        expect(await times()).toEqual([at(40), at(20), at(9)]);
        // Another version of the app is a row of its own, not the old one's time moved on.
        await host.admin.recordSweepRun({ ...base, outcome: 'skipped', version: 'v2', at: at(50) });
        expect(await times()).toEqual([at(50), at(40), at(20), at(9)]);
      });

      it('holds a failure and its scope\'s pulse of one schedule each against its own kind, so neither breaks the other\'s hold, on both hosts', async () => {
        const t0 = Date.now() - 3_600_000;
        const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
        const unit = `${s1}:${ulid()}/tick`;
        const base = { kind: 'schedule', unit, tenantId: t1, scopeId: s1, operation: 'acme/tick' } as const;
        const failed = (min: number) => host.admin.recordSweepRun({ ...base, outcome: 'failed', error: 'the provider is down', at: at(min) });
        const pulse = (min: number) => host.admin.recordSweepRun({ ...base, outcome: 'skipped', at: at(min) });
        const rows = async () => (await host.admin.listSweepRuns(staff, { unit })).map((r) => `${r.outcome} ${r.at}`);
        await failed(0);
        await pulse(0.5); // the first pulse: written
        await failed(2); // the newest run is the same failure: held, whatever pulse came after it
        await pulse(2.5); // the newest pulse is two minutes old: held, whatever failure came after it
        expect(await rows()).toEqual([`skipped ${at(0.5)}`, `failed ${at(0)}`]);
        await host.admin.recordSweepRun({ ...base, outcome: 'ok', at: at(4) }); // a run that went ok
        await failed(6); // the newest run is the ok one: written at once
        expect(await rows()).toEqual([`failed ${at(6)}`, `ok ${at(4)}`, `skipped ${at(0.5)}`, `failed ${at(0)}`]);
      });

      it('bounds the recorded error — one runaway provider body never becomes a runaway row', async () => {
        const unit = ulid();
        await host.admin.recordSweepRun({
          kind: 'connector',
          unit,
          outcome: 'failed',
          error: 'x'.repeat(10_000),
        });
        const [row] = await host.admin.listSweepRuns(staff, { unit });
        expect(row!.error!.length).toBeLessThanOrEqual(2000);
      });
    });

    //
    // The store exists so a vertical's connector can reach a tenant's provider
    // without any module ever holding a credential. So the properties that
    // matter are about what CANNOT be reached: not from a metadata read, not
    // from the audit log, not from another vertical, and not after a revoke.

    describe('connections', () => {
      const SECRET = { accessToken: 'tok-live-do-not-log', refreshToken: 'ref-abc' };

      it('reports that it can store secrets — the box it was built with, read back (#603)', async () => {
        // The suite's host holds a SecretBox (the seal round-trip below needs one), so the
        // honest answer here is `true`. An adapter that hardcoded it would be claiming a
        // capability it may not have, and a caller refuses up front on this answer — the
        // relay's 503 for a plane with no key rests on it. The `false` half needs a host
        // built WITHOUT a box, which only the pure adapter can do (its own suite covers it).
        expect(host.admin.canStoreSecrets).toBe(true);
      });

      it('round-trips a sealed credential for the vertical that owns it', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'callout',
          provider: 'scrive',
          label: 'Nordljus Scrive',
          scopes: ['doc:create', 'doc:send'],
          secret: SECRET,
        });
        const open = await host.admin.openConnection(t1, 'callout', 'scrive');
        expect(open?.secret).toEqual(SECRET);
        expect(open?.id).toBe(id);
      });

      it('mints ONE public sealing key per connection, idempotently (#687)', async () => {
        // The write channel a scope has into a connector, and the reason it can
        // exist at all: a PUBLIC key may be projected into a scope where a secret
        // one may never be (kernel-design §13.1).
        const open = await host.admin.openConnection(t1, 'callout', 'scrive');
        const key = await host.admin.connectionSealingKey(open!.id);
        expect(key.provider).toBe('scrive');
        expect(key.connectionId).toBe(open!.id);
        expect(key.publicKey.length).toBeGreaterThan(0);

        // Mint-on-read, so a connection made before this existed acquires a key by
        // being asked rather than by being reconnected. Asking twice must not mint
        // twice: a second current key would orphan everything the first sealed.
        const again = await host.admin.connectionSealingKey(open!.id);
        expect(again.keyId).toBe(key.keyId);
        expect(again.publicKey).toBe(key.publicKey);

        // And the gather the platform projects finds it, keyed by provider —
        // which is all module code knows.
        const all = await host.admin.connectionSealingKeys(t1, 'callout');
        expect(all.map((k) => [k.provider, k.keyId])).toEqual([['scrive', key.keyId]]);
      });

      it('the public key is public — it carries no private half (#687)', async () => {
        // Stated as an assertion because this is the property the whole carrier
        // rests on. If a private half ever rode this shape, projecting it into a
        // scope would put a key in the same backup as its own ciphertext.
        const open = await host.admin.openConnection(t1, 'callout', 'scrive');
        const key = await host.admin.connectionSealingKey(open!.id);
        expect(Object.keys(key).sort()).toEqual(['connectionId', 'keyId', 'provider', 'publicKey']);
      });

      it('never returns the credential from a metadata read', async () => {
        const rows = await host.admin.listConnections(staff, { tenantId: t1 });
        expect(rows).toHaveLength(1);
        expect(rows[0]!.provider).toBe('scrive');
        expect(rows[0]!.scopes).toEqual(['doc:create', 'doc:send']);
        // The strong form: the token does not appear ANYWHERE in the response.
        expect(JSON.stringify(rows)).not.toContain('tok-live-do-not-log');
      });

      it('narrows a metadata read to one connection by its id, and finds none for another id (#4806)', async () => {
        const [only] = await host.admin.listConnections(staff, { tenantId: t1 });
        expect((await host.admin.listConnections(staff, { tenantId: t1, connectionId: only!.id })).map((c) => c.id)).toEqual([only!.id]);
        expect(await host.admin.listConnections(staff, { tenantId: t1, connectionId: connectionId.parse(ulid()) })).toEqual([]);
        // An empty id names nothing: it is a filter that matches no row, never no filter.
        expect(await host.admin.listConnections(staff, { tenantId: t1, connectionId: '' as never })).toEqual([]);
      });

      it('never writes the credential into the append-only audit log', async () => {
        // This log can never be edited, so a secret written here would be
        // permanent. The redaction has to be structural, not remembered.
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        const created = log.filter((e) => e.action === 'createConnection');
        expect(created).toHaveLength(1);
        expect(JSON.stringify(log)).not.toContain('tok-live-do-not-log');
        expect(JSON.stringify(log)).not.toContain('ref-abc');
      });

      it('scopes a connection to its vertical — another vertical cannot open it', async () => {
        // D-30's blast-radius boundary, made real: verticals are built by
        // different companies (D-33), so one vendor's host code must not reach a
        // credential another vendor connected for the same tenant.
        expect(await host.admin.openConnection(t1, 'handlebar', 'scrive')).toBeUndefined();
        // …and the same tenant may connect the SAME provider for another vertical.
        await host.admin.createConnection(staff, {
          id: connectionId.parse(ulid()),
          tenantId: t1,
          vertical: 'handlebar',
          provider: 'scrive',
          label: 'Nordljus Scrive (bike shop)',
          secret: { accessToken: 'tok-other-vertical' },
        });
        const open = await host.admin.openConnection(t1, 'handlebar', 'scrive');
        expect(open?.secret).toEqual({ accessToken: 'tok-other-vertical' });
      });

      it('allows one live connection per (tenant, vertical, provider)', async () => {
        await expect(
          host.admin.createConnection(staff, {
            id: connectionId.parse(ulid()),
            tenantId: t1,
            vertical: 'callout',
            provider: 'scrive',
            label: 'a second one',
            secret: { accessToken: 'nope' },
          }),
        ).rejects.toThrow(/already has a live/);
      });

      it('rotates the credential without touching the connection identity', async () => {
        const [row] = await host.admin.listConnections(staff, {
          tenantId: t1,
          vertical: 'callout',
        });
        await host.admin.updateConnectionSecret(staff, row!.id, { accessToken: 'tok-refreshed' });
        const open = await host.admin.openConnection(t1, 'callout', 'scrive');
        expect(open?.id).toBe(row!.id); // same connection
        expect(open?.secret).toEqual({ accessToken: 'tok-refreshed' });
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        expect(log.some((e) => e.action === 'updateConnectionSecret')).toBe(true);
        expect(JSON.stringify(log)).not.toContain('tok-refreshed');
      });

      it("logs the host of a customer's own server, the old and the new, and neither for a connection with none (D-98)", async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id, tenantId: t1, vertical: 'handlebar', provider: 'acme.files', label: 'files', secret: { endpoint: 'https://a.example.com/in' }, typedHost: 'a.example.com',
        });
        await host.admin.updateConnectionSecret(staff, id, { endpoint: 'https://b.example.com/in' }, undefined, { typedHost: { from: 'a.example.com', to: 'b.example.com' } });
        await host.admin.updateConnectionSecret(staff, id, { endpoint: 'x' });
        const log = (await host.admin.auditLog(staff, { tenantId: t1 })).filter((e) => (e.after as { id?: string } | null)?.id === id);
        expect(log.map((e) => [e.action, e.before, (e.after as { typedHost?: string }).typedHost])).toEqual([
          ['createConnection', null, 'a.example.com'],
          ['updateConnectionSecret', { typedHost: 'a.example.com' }, 'b.example.com'],
          ['updateConnectionSecret', null, undefined],
        ]);
        await host.admin.revokeConnection(staff, id);
      });

      it('a rotation authorized by a tenant principal records rotatedBy — never the actor alone', async () => {
        // §3.5.1's attribution, rotate-side: the connection relay rotates with platform
        // authority, but the audit must name the tenant admin whose permission-checked
        // act it was. The credential itself still never reaches the log.
        const [row] = await host.admin.listConnections(staff, {
          tenantId: t1,
          vertical: 'callout',
        });
        const officeAdmin = ulid();
        await host.admin.updateConnectionSecret(
          staff,
          row!.id,
          { accessToken: 'tok-relay-rotated' },
          undefined,
          { rotatedBy: officeAdmin },
        );
        const log = await host.admin.auditLog(staff, { tenantId: t1 });
        const rotated = log.filter((e) => e.action === 'updateConnectionSecret').at(-1);
        expect(rotated?.after).toMatchObject({ id: row!.id, rotatedBy: officeAdmin });
        expect(JSON.stringify(log)).not.toContain('tok-relay-rotated');
      });

      it('a rotation sets the expiry, keeps it when omitted, and clears it with null (#2100)', async () => {
        const [row] = await host.admin.listConnections(staff, { tenantId: t1, vertical: 'callout' });
        const expiry = async () =>
          (await host.admin.listConnections(staff, { tenantId: t1, vertical: 'callout' })).find((c) => c.id === row!.id)!
            .expiresAt;
        const at = '2027-10-07T12:00:00.000Z';
        await host.admin.updateConnectionSecret(staff, row!.id, { accessToken: 'tok-dated' }, at);
        expect(await expiry()).toBe(at);
        await host.admin.updateConnectionSecret(staff, row!.id, { accessToken: 'tok-kept' });
        expect(await expiry()).toBe(at);
        // The credential that had an end was replaced by one that has none (a certificate → a
        // client secret): the old end must not stay on the connection, reading as this one's.
        await host.admin.updateConnectionSecret(staff, row!.id, { accessToken: 'tok-undated' }, null);
        expect(await expiry()).toBeNull();
      });

            it('records health, and a success clears a prior error', async () => {
        const [row] = await host.admin.listConnections(staff, {
          tenantId: t1,
          vertical: 'callout',
        });
        await host.admin.recordConnectionUse(row!.id, { ok: false, error: 'HTTP 503 from provider' });
        let [after] = await host.admin.listConnections(staff, { tenantId: t1, vertical: 'callout' });
        expect(after!.status).toBe('error');
        expect(after!.lastError).toContain('503');

        await host.admin.recordConnectionUse(row!.id, { ok: true });
        [after] = await host.admin.listConnections(staff, { tenantId: t1, vertical: 'callout' });
        expect(after!.status).toBe('active');
        expect(after!.lastError).toBeNull();
        expect(after!.lastOkAt).not.toBeNull();
      });

      // #5412: the health line is written on change, inside CONNECTION_USE_WINDOW. A run records one use
      // per provider fetch, so a run of twenty OKs must not rewrite the same line twenty times.
      describe('the health line is written on change (#5412)', () => {
        const line = async (id: ConnectionId) =>
          (await host.admin.listConnections(staff, { tenantId: t1, includeRevoked: true })).find((c) => c.id === id)!;
        /** Each case its own app: a tenant holds one live connection per app and provider. */
        const fresh = async () => {
          const id = connectionId.parse(ulid());
          await host.admin.createConnection(staff, { id, tenantId: t1, vertical: `health-${id.toLowerCase()}`, provider: 'scrive', label: 'health', secret: { apiToken: 'x' } });
          return id;
        };
        /** Past the stamp's millisecond, so a use that wrote would show a different stamp. */
        const after = (stamp: string) => { while (Date.now() <= Date.parse(stamp) + 1) { /* a millisecond or two */ } };

        it('a run of twenty OK uses writes the line once', async () => {
          const id = await fresh();
          await host.admin.recordConnectionUse(id, { ok: true });
          const first = (await line(id)).lastOkAt!;
          after(first);
          for (let i = 1; i < 20; i++) await host.admin.recordConnectionUse(id, { ok: true });
          expect(await line(id)).toMatchObject({ status: 'active', lastOkAt: first, lastError: null });
        });

        it('an error in the middle of a run is kept at once, a repeat of it is not, and the first OK after it is', async () => {
          const id = await fresh();
          for (let i = 0; i < 10; i++) await host.admin.recordConnectionUse(id, { ok: true });
          const okBefore = (await line(id)).lastOkAt!;
          await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 503 from provider' });
          const failed = await line(id);
          expect(failed).toMatchObject({ status: 'error', lastError: 'HTTP 503 from provider', lastOkAt: okBefore });
          after(failed.lastErrorAt!);
          await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 503 from provider' });
          expect((await line(id)).lastErrorAt).toBe(failed.lastErrorAt); // the same error again: held back
          await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 502 from provider' });
          const changed = await line(id);
          expect(changed).toMatchObject({ status: 'error', lastError: 'HTTP 502 from provider' });
          after(changed.lastErrorAt!);
          for (let i = 0; i < 9; i++) await host.admin.recordConnectionUse(id, { ok: true });
          const healed = await line(id);
          expect(healed).toMatchObject({ status: 'active', lastError: null, lastErrorAt: null });
          expect(healed.lastOkAt! > changed.lastErrorAt!).toBe(true);
        });

        it('a revoked connection stays revoked through an OK and an error, and still takes the error once', async () => {
          const id = await fresh();
          await host.admin.recordConnectionUse(id, { ok: true });
          await host.admin.revokeConnection(staff, id);
          await host.admin.recordConnectionUse(id, { ok: true });
          expect((await line(id)).status).toBe('revoked');
          await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 401 from provider' });
          const refused = await line(id);
          expect(refused).toMatchObject({ status: 'revoked', lastError: 'HTTP 401 from provider' });
          after(refused.lastErrorAt!);
          await host.admin.recordConnectionUse(id, { ok: false, error: 'HTTP 401 from provider' });
          expect(await line(id)).toMatchObject({ status: 'revoked', lastErrorAt: refused.lastErrorAt });
          // An OK inside the window still clears the error: the line says an error, so it is a change,
          // although a revoked status is not 'error'. Held back, the error would stand for good.
          await host.admin.recordConnectionUse(id, { ok: true });
          expect(await line(id)).toMatchObject({ status: 'revoked', lastError: null, lastErrorAt: null });
          await expect(host.admin.recordConnectionUse(connectionId.parse(ulid()), { ok: true })).resolves.toBeUndefined();
        });
      });

      it('revoking destroys the credential but keeps the record as evidence', async () => {
        const [row] = await host.admin.listConnections(staff, {
          tenantId: t1,
          vertical: 'callout',
        });
        await host.admin.revokeConnection(staff, row!.id);

        // The credential is gone — not merely flagged.
        expect(await host.admin.openConnection(t1, 'callout', 'scrive')).toBeUndefined();
        // The row survives (K-21's tombstone rule): a grant that once existed is
        // evidence of why an access was allowed.
        expect(await host.admin.listConnections(staff, { tenantId: t1, vertical: 'callout' })).toEqual([]);
        const withRevoked = await host.admin.listConnections(staff, {
          tenantId: t1,
          vertical: 'callout',
          includeRevoked: true,
        });
        expect(withRevoked).toHaveLength(1);
        expect(withRevoked[0]!.status).toBe('revoked');
        expect(withRevoked[0]!.revokedAt).not.toBeNull();
      });

      it('lets a revoked connection be replaced — the uniqueness is over LIVE rows', async () => {
        await host.admin.createConnection(staff, {
          id: connectionId.parse(ulid()),
          tenantId: t1,
          vertical: 'callout',
          provider: 'scrive',
          label: 'reconnected',
          secret: { accessToken: 'tok-reconnected' },
        });
        const open = await host.admin.openConnection(t1, 'callout', 'scrive');
        expect(open?.secret).toEqual({ accessToken: 'tok-reconnected' });
      });

      it('isolates tenants: t2 sees nothing of t1', async () => {
        expect(await host.admin.listConnections(staff, { tenantId: t2 })).toEqual([]);
        expect(await host.admin.openConnection(t2, 'callout', 'scrive')).toBeUndefined();
      });

      it('names the tenant of a connection id or a minted mail tag, revoked or not, and nobody’s as null (K-68)', async () => {
        const [address, tag, code] = [connectionId.parse(ulid()), `docs-${ulid().toLowerCase()}`, `5566-${ulid()}`];
        await host.admin.createConnection(staff, { id: address, tenantId: t2, vertical: 'callout', provider: MAIL_IN_PROVIDER, label: tag, externalAccountRef: tag, secret: { address: tag } });
        await host.admin.revokeConnection(staff, address);
        expect(await host.admin.connectionTenant({ connectionId: address })).toBe(t2);
        expect(await host.admin.connectionTenant({ mailAddress: tag })).toBe(t2);
        // Another provider's account is not an address, whoever holds it.
        await host.admin.createConnection(staff, { id: connectionId.parse(ulid()), tenantId: t2, vertical: 'callout', provider: 'fortnox', label: 'F', externalAccountRef: code, secret: { token: 'x' } });
        expect(await host.admin.connectionTenant({ mailAddress: code })).toBeNull();
        expect(await host.admin.connectionTenant({ connectionId: connectionId.parse(ulid()) })).toBeNull();
      });

      // -- multi-account providers (the Vercel git-namespace shape) ------------
      //
      // Live-uniqueness is per (tenant, vertical, provider, ACCOUNT): a tenant
      // may hold the same provider under several external accounts — two GitHub
      // orgs — each its own connection. Providers that never set an account ref
      // (everything above) keep the original singleton semantics.

      it('holds several live connections for one provider under distinct accounts', async () => {
        await host.admin.createConnection(staff, {
          id: connectionId.parse(ulid()),
          tenantId: t1,
          vertical: 'multigit',
          provider: 'github',
          label: 'GitHub — acme-inc',
          externalAccountRef: 'acme-inc',
          secret: { installationId: '11' },
        });
        await host.admin.createConnection(staff, {
          id: connectionId.parse(ulid()),
          tenantId: t1,
          vertical: 'multigit',
          provider: 'github',
          label: 'GitHub — octo-labs',
          externalAccountRef: 'octo-labs',
          secret: { installationId: '22' },
        });
        // The selector opens each account's own credential.
        const acme = await host.admin.openConnection(t1, 'multigit', 'github', 'acme-inc');
        expect(acme?.secret).toEqual({ installationId: '11' });
        const octo = await host.admin.openConnection(t1, 'multigit', 'github', 'octo-labs');
        expect(octo?.secret).toEqual({ installationId: '22' });
        // …and the metadata filter narrows the same way.
        const rows = await host.admin.listConnections(staff, {
          tenantId: t1,
          vertical: 'multigit',
          externalAccountRef: 'acme-inc',
        });
        expect(rows).toHaveLength(1);
        expect(rows[0]!.label).toBe('GitHub — acme-inc');
      });

      it('still forbids a second live connection for the SAME account', async () => {
        await expect(
          host.admin.createConnection(staff, {
            id: connectionId.parse(ulid()),
            tenantId: t1,
            vertical: 'multigit',
            provider: 'github',
            label: 'acme again',
            externalAccountRef: 'acme-inc',
            secret: { installationId: '33' },
          }),
        ).rejects.toThrow(/already has a live/);
      });

      it('refuses an account-less open when several accounts are live', async () => {
        // Failing beats acting against an arbitrary one of the tenant's accounts.
        await expect(host.admin.openConnection(t1, 'multigit', 'github')).rejects.toThrow(
          /multiple live/,
        );
        // An unknown account is simply not connected — the ordinary miss.
        expect(await host.admin.openConnection(t1, 'multigit', 'github', 'nobody')).toBeUndefined();
      });

      it("keys a scope's own connection apart from the tenant's and another scope's, on one account (#2732)", async () => {
        const [a, b] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
        const connect = (token: string, ownerScopeId?: ScopeId) =>
          host.admin.createConnection(staff, {
            id: connectionId.parse(ulid()), tenantId: t1, vertical: 'owned', provider: 'planima', label: token,
            secret: { token }, ...(ownerScopeId ? { ownerScopeId } : {}),
          });
        await connect('tenant');
        await connect('a', a);
        await connect('b', b);
        // Each owner still holds one live connection per account.
        await expect(connect('a-again', a)).rejects.toThrow(/already has a live/);
        await expect(connect('tenant-again')).rejects.toThrow(/already has a live/);

        // A tenant-level read opens the tenant's alone; naming the owner opens that scope's.
        expect((await host.admin.openConnection(t1, 'owned', 'planima'))?.secret).toEqual({ token: 'tenant' });
        expect((await host.admin.openConnection(t1, 'owned', 'planima', undefined, a))?.secret).toEqual({ token: 'a' });
        expect((await host.admin.listConnections(staff, { tenantId: t1, vertical: 'owned', ownerScopeId: b })).map((c) => c.label)).toEqual(['b']);
        expect((await host.admin.listConnections(staff, { tenantId: t1, vertical: 'owned', ownerScopeId: null })).map((c) => c.label)).toEqual(['tenant']);
        // What a call made for a scope may use, in one read: its own and the tenant's, never another scope's.
        expect((await host.admin.listConnections(staff, { tenantId: t1, vertical: 'owned', ownerScopeOrTenant: a })).map((c) => c.label).sort()).toEqual(['a', 'tenant']);
      });
    });

    // -- connection grants: the directory record behind the tuple (#592) --------
    //
    // `grantToConnection` writes the enforcement tuple where it is checked; the
    // directory row written ALONGSIDE it is what provision/reconcile gather from,
    // so a scope provisioned after the grant holds the same grants as one
    // provisioned before it. These tests pin the record half: the row exists, is
    // readable, and dies (tombstones) with its connection.

    describe('connection grants (#592)', () => {
      const gt = tenantId.parse(ulid());
      const gs = scopeId.parse(ulid());
      const gconn = connectionId.parse(ulid());
      const RECORD = permissionKey.parse('protocol:record-signature');
      const READ = permissionKey.parse('protocol:read');

      beforeAll(async () => {
        await host.admin.createTenant(staff, { id: gt, slug: 'tenant-grants', name: 'Grants' });
        await host.provisionScope(staff, { tenantId: gt, scopeId: gs, vertical: 'signing' });
        await host.admin.activateScope(staff, gt, gs);
        await host.admin.createConnection(staff, {
          id: gconn,
          tenantId: gt,
          vertical: 'signing',
          provider: 'signer',
          label: 'Signer',
          secret: { accessToken: 'tok-grants' },
        });
      });

      it('records a directory row per grant — tenant-wide and scope-targeted', async () => {
        await host.admin.grantToConnection(staff, {
          connectionId: gconn,
          permission: RECORD,
          node: { tenantId: gt, scopeId: null },
          grantedBy: staff,
        });
        await host.admin.grantToConnection(staff, {
          connectionId: gconn,
          permission: READ,
          node: { tenantId: gt, scopeId: gs },
          grantedBy: staff,
        });
        const rows = await host.admin.listConnectionGrants(staff, gt);
        expect(rows).toHaveLength(2);
        const tenantWide = rows.find((r) => r.scopeId === null);
        expect(tenantWide).toMatchObject({
          connectionId: gconn,
          tenantId: gt,
          vertical: 'signing',
          permission: RECORD,
          grantedBy: staff,
          revokedAt: null,
        });
        const scoped = rows.find((r) => r.scopeId === gs);
        expect(scoped).toMatchObject({ permission: READ, vertical: 'signing' });
        expect(tenantWide!.grantedAt).toBeTruthy();
      });

      it('upserts in place on a re-grant — one row per (connection, permission, target)', async () => {
        await host.admin.grantToConnection(staff, {
          connectionId: gconn,
          permission: RECORD,
          node: { tenantId: gt, scopeId: null },
          expiresAt: instant.parse('2030-01-01T00:00:00.000Z'),
          grantedBy: staff,
        });
        const rows = await host.admin.listConnectionGrants(staff, gt);
        expect(rows).toHaveLength(2);
        expect(rows.find((r) => r.scopeId === null)!.expiresAt).toBe('2030-01-01T00:00:00.000Z');
      });

      it('isolates tenants — another tenant sees nothing', async () => {
        expect(await host.admin.listConnectionGrants(staff, t2)).toEqual([]);
      });

      it('answers what was taken back on one scope, less what was given there again', async () => {
        const takenBack = async (s: ScopeId) => (await host.admin.listConnectionGrants(staff, gt, { takenBackOn: s })).map((g) => g.permission);
        const grant = { connectionId: gconn, permission: READ, node: { tenantId: gt, scopeId: gs } };
        await host.admin.grantToConnection(staff, { ...grant, grantedBy: staff });
        expect(await takenBack(gs)).toEqual([]);
        await host.admin.revokeFromConnection(staff, { ...grant, revokedBy: staff });
        expect(await takenBack(gs)).toEqual([READ]);
        expect(await takenBack(s1)).toEqual([]);
        expect(await host.admin.listConnectionGrants(staff, t2, { takenBackOn: gs })).toEqual([]);
        await host.admin.grantToConnection(staff, { ...grant, grantedBy: staff });
        expect(await takenBack(gs)).toEqual([]);
      });

      it('tombstones the grants when the connection is revoked — absent from the gather', async () => {
        await host.admin.revokeConnection(staff, gconn);
        // A revoked connection's grants stop being delivered: the gather read
        // returns live rows only, so no later provision/reconcile carries them.
        expect(await host.admin.listConnectionGrants(staff, gt)).toEqual([]);
        // And they are what a copy of the scope read before that still holds, the tenant-wide one too.
        expect((await host.admin.listConnectionGrants(staff, gt, { takenBackOn: gs })).map((g) => g.permission)).toEqual([READ, RECORD].sort());
      });
    });

    // -- the read-back: what the SCOPE says a connection may do (#726 gap 1) ----
    //
    // The grants above are the DIRECTORY's record. This is the other half, and the
    // one a deployment can reach: the delivered tuples, read from where they are
    // enforced. #716 found `protocol:attach` missing from a live connection after
    // months of silent failure precisely because nothing outside the control plane
    // could answer this question.
    //
    // The invariant that matters is agreement with the checker: whatever this
    // returns must be exactly what `check` would allow for that connection in that
    // scope. A read-back that disagreed would be worse than none, because it is the
    // read an operator would believe. That agreement is asserted against real
    // evaluation in `permission-suite` (which has the probe operation); what is
    // pinned here is the shape — liveness, inheritance, and per-connection narrowing.

    describe('connection grants, read back from the scope (#726)', () => {
      const rt = tenantId.parse(ulid());
      const rs = scopeId.parse(ulid());
      const rconn = connectionId.parse(ulid());
      const SCOPED = permissionKey.parse('protocol:record-signature');
      const INHERITED = permissionKey.parse('protocol:attach');
      const EXPIRED = permissionKey.parse('protocol:read');

      beforeAll(async () => {
        await host.admin.createTenant(staff, { id: rt, slug: 'tenant-readback', name: 'Readback' });
        await host.provisionScope(staff, { tenantId: rt, scopeId: rs, vertical: 'signing' });
        await host.admin.activateScope(staff, rt, rs);
        await host.admin.createConnection(staff, {
          id: rconn,
          tenantId: rt,
          vertical: 'signing',
          provider: 'signer',
          label: 'Signer',
          secret: { accessToken: 'tok-readback' },
        });
        // Scope-targeted, tenant-wide, and one already past its expiry.
        await host.admin.grantToConnection(staff, {
          connectionId: rconn,
          permission: SCOPED,
          node: { tenantId: rt, scopeId: rs },
          grantedBy: staff,
        });
        await host.admin.grantToConnection(staff, {
          connectionId: rconn,
          permission: INHERITED,
          node: { tenantId: rt, scopeId: null },
          grantedBy: staff,
        });
        await host.admin.grantToConnection(staff, {
          connectionId: rconn,
          permission: EXPIRED,
          node: { tenantId: rt, scopeId: rs },
          expiresAt: instant.parse('2020-01-01T00:00:00.000Z'),
          grantedBy: staff,
        });
      });

      it('answers with the live grants, tenant-wide ones included', async () => {
        const grants = await host.connectionGrantsInScope(rt, rs);
        expect(grants.map((g) => g.permission).sort()).toEqual([INHERITED, SCOPED].sort());
        expect(grants.every((g) => g.connectionId === rconn)).toBe(true);
      });

      it('omits an expired grant — it would not be enforced either', async () => {
        const grants = await host.connectionGrantsInScope(rt, rs);
        expect(grants.map((g) => g.permission)).not.toContain(EXPIRED);
      });

      it('is scoped to the connection — another connection in the tenant is not reported', async () => {
        const other = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id: other,
          tenantId: rt,
          vertical: 'signing',
          provider: 'other-signer',
          label: 'Other',
          secret: { accessToken: 'tok-other' },
        });
        await host.admin.grantToConnection(staff, {
          connectionId: other,
          permission: EXPIRED,
          node: { tenantId: rt, scopeId: rs },
          grantedBy: staff,
        });
        const byConnection = new Map<string, string[]>();
        for (const g of await host.connectionGrantsInScope(rt, rs)) {
          byConnection.set(g.connectionId, [...(byConnection.get(g.connectionId) ?? []), g.permission]);
        }
        expect(byConnection.get(other)).toEqual([EXPIRED]);
        expect(byConnection.get(rconn)?.sort()).toEqual([INHERITED, SCOPED].sort());
      });
    });

    // -- one key taken back on one scope, from a connection that stays live (#2732) --

    describe('revokeFromConnection (#2732)', () => {
      it('takes one key back on one scope, out of the gather too, keeps the rest, and audits only a change', async () => {
        const vt = tenantId.parse(ulid());
        const vs = scopeId.parse(ulid());
        const vconn = connectionId.parse(ulid());
        const LAND = permissionKey.parse('protocol:record-signature');
        const KEEP = permissionKey.parse('protocol:attach');
        await host.admin.createTenant(staff, { id: vt, slug: `tenant-${vt.toLowerCase()}`, name: 'Revoke' });
        await host.provisionScope(staff, { tenantId: vt, scopeId: vs, vertical: 'signing' });
        await host.admin.activateScope(staff, vt, vs);
        await host.admin.createConnection(staff, {
          id: vconn, tenantId: vt, vertical: 'signing', provider: 'signer', label: 'Signer', secret: { accessToken: 'tok-revoke' },
        });
        for (const permission of [LAND, KEEP]) {
          await host.admin.grantToConnection(staff, { connectionId: vconn, permission, node: { tenantId: vt, scopeId: vs }, grantedBy: staff });
        }
        const revoke = () => host.admin.revokeFromConnection(staff, { connectionId: vconn, permission: LAND, node: { tenantId: vt, scopeId: vs } });
        const audited = async () => (await host.admin.auditLog(staff, { tenantId: vt })).filter((e) => e.action === 'revokeFromConnection').length;

        await revoke();
        expect((await host.connectionGrantsInScope(vt, vs)).map((g) => g.permission)).toEqual([KEEP]);
        // The gather provision and reconcile seat from: a revoked key is never delivered again.
        expect((await host.admin.listConnectionGrants(staff, vt)).map((g) => g.permission)).toEqual([KEEP]);
        // The connection itself is untouched.
        expect((await host.admin.openConnection(vt, 'signing', 'signer'))?.id).toBe(vconn);
        expect(await audited()).toBe(1);

        await revoke();
        expect(await audited()).toBe(1);

        // A scope the tenant does not hold is not found, as it is for `grantToConnection`.
        await expectRefusal(
          host.admin.revokeFromConnection(staff, { connectionId: vconn, permission: LAND, node: { tenantId: vt, scopeId: scopeId.parse(ulid()) } }),
          'not_found',
        );
      });
    });

    // -- connector state: a connector's own durable bookkeeping (#101 gap 3) ---

    describe('connector state', () => {
      it('round-trips arbitrary JSON keyed by (connection, key)', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'stateful',
          label: 'state test',
          secret: { accessToken: 'x' },
        });
        expect(await host.admin.getConnectorState(id, 'k')).toBeUndefined();
        await host.admin.putConnectorState(id, 'dispatch:inst-1', { documentId: 'doc-9', n: 2 });
        expect(await host.admin.getConnectorState(id, 'dispatch:inst-1')).toEqual({
          documentId: 'doc-9',
          n: 2,
        });
        // Upsert: a second put replaces.
        await host.admin.putConnectorState(id, 'dispatch:inst-1', { documentId: 'doc-9', n: 3 });
        expect(await host.admin.getConnectorState(id, 'dispatch:inst-1')).toEqual({
          documentId: 'doc-9',
          n: 3,
        });
      });

      it('swaps a row only from the value it still holds', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'swappable',
          label: 'swap test',
          secret: { accessToken: 'x' },
        });
        // `undefined` expects no row: the first creates it, the second finds one.
        expect(await host.admin.swapConnectorState(id, 'k', undefined, { claim: 'a' })).toBe(true);
        expect(await host.admin.swapConnectorState(id, 'k', undefined, { claim: 'b' })).toBe(false);
        // Two writers that read the same row: only the first swap lands.
        const read = await host.admin.getConnectorState(id, 'k');
        expect(await host.admin.swapConnectorState(id, 'k', read, { claim: 'c' })).toBe(true);
        expect(await host.admin.swapConnectorState(id, 'k', read, { claim: 'd' })).toBe(false);
        expect(await host.admin.getConnectorState(id, 'k')).toEqual({ claim: 'c' });
      });

      it('writes a batch fenced on another row: all of it while the fence holds, none once it is lost (#3158)', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'fenced',
          label: 'fence test',
          secret: { accessToken: 'x' },
        });
        const mine = { holder: 'a', until: '2030-01-01T00:00:00.000Z' };
        await host.admin.putConnectorState(id, 'lease', mine);
        await host.admin.putConnectorState(id, 'state:gone', { v: 0 });
        // Held: every write lands, a null one as the tombstone a put leaves; the fence is untouched.
        expect(
          await host.admin.putConnectorStateFenced(id, { key: 'lease', expected: await host.admin.getConnectorState(id, 'lease') }, [
            { key: 'state:cursor', value: { at: 1 } },
            { key: 'state:gone', value: null },
          ]),
        ).toBe(true);
        expect(await host.admin.listConnectorState(id, 'state:')).toEqual([
          { key: 'state:cursor', value: { at: 1 } },
          { key: 'state:gone', value: null },
        ]);
        expect(await host.admin.getConnectorState(id, 'lease')).toEqual(mine);

        // Lost: a taker swapped the lease, and nothing of the batch is written.
        expect(await host.admin.swapConnectorState(id, 'lease', mine, { holder: 'b', until: mine.until })).toBe(true);
        expect(
          await host.admin.putConnectorStateFenced(id, { key: 'lease', expected: mine }, [
            { key: 'state:cursor', value: { at: 2 } },
            { key: 'state:new', value: { v: 1 } },
          ]),
        ).toBe(false);
        expect(await host.admin.listConnectorState(id, 'state:')).toEqual([
          { key: 'state:cursor', value: { at: 1 } },
          { key: 'state:gone', value: null },
        ]);

        // `undefined` fences on a row that must not exist, as swap's does.
        expect(await host.admin.putConnectorStateFenced(id, { key: 'lease', expected: undefined }, [{ key: 'state:new', value: 1 }])).toBe(false);
        expect(await host.admin.putConnectorStateFenced(id, { key: 'absent', expected: undefined }, [{ key: 'state:new', value: 1 }])).toBe(true);
        expect(await host.admin.getConnectorState(id, 'state:new')).toBe(1);
      });

      it('enumerates state by prefix, ordered by key — the poll driver read', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'listable',
          label: 'list test',
          secret: { accessToken: 'x' },
        });
        // Two dispatch rows and one unrelated row under a different prefix.
        await host.admin.putConnectorState(id, 'dispatch:inst-b', { documentId: 'doc-b' });
        await host.admin.putConnectorState(id, 'dispatch:inst-a', { documentId: 'doc-a' });
        await host.admin.putConnectorState(id, 'cursor', { at: 'somewhere' });

        // Prefix narrows to the dispatch rows, ordered by key.
        expect(await host.admin.listConnectorState(id, 'dispatch:')).toEqual([
          { key: 'dispatch:inst-a', value: { documentId: 'doc-a' } },
          { key: 'dispatch:inst-b', value: { documentId: 'doc-b' } },
        ]);
        // No prefix returns everything the connection holds.
        expect((await host.admin.listConnectorState(id)).map((r) => r.key)).toEqual([
          'cursor',
          'dispatch:inst-a',
          'dispatch:inst-b',
        ]);
        // A prefix that matches nothing is empty, not an error.
        expect(await host.admin.listConnectorState(id, 'nope:')).toEqual([]);
        // Another connection's state is never returned.
        const other = connectionId.parse(ulid());
        expect(await host.admin.listConnectorState(other, 'dispatch:')).toEqual([]);
      });

      it('dies with the connection — revoke cascades', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'ephemeral',
          label: 'ephemeral',
          secret: { accessToken: 'x' },
        });
        await host.admin.putConnectorState(id, 'k', { v: 1 });
        await host.admin.revokeConnection(staff, id);
        // The bookkeeping is gone with the connection that owned it.
        expect(await host.admin.getConnectorState(id, 'k')).toBeUndefined();
      });

      it('takes no write once the connection is revoked, so a sweep still running leaves nothing behind (#4828)', async () => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, {
          id,
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'revoked-mid-sweep',
          label: 'revoked mid-sweep',
          secret: { accessToken: 'x' },
        });
        await host.admin.putConnectorState(id, 'lease', { holder: 'sweep' });
        await host.admin.revokeConnection(staff, id);
        // Each write a sweep that read the connection before the revoke could still make. The fence
        // row went with the revoke, so a fence on its absence would otherwise hold.
        const refused = expect.objectContaining({ message: expect.stringContaining(`connection ${id} is revoked`) });
        await expect(host.admin.putConnectorState(id, 'cursor', { at: 2 })).rejects.toEqual(refused);
        await expect(host.admin.swapConnectorState(id, 'lease', undefined, { holder: 'late' })).rejects.toEqual(refused);
        await expect(host.admin.putConnectorStateFenced(id, { key: 'lease', expected: undefined }, [{ key: 'cursor', value: 3 }])).rejects.toEqual(refused);
        expect(await host.admin.listConnectorState(id)).toEqual([]);
      });
    });


    // -- connectors: credential + egress, bound to the scope's vertical -------

    describe('connectors', () => {
      beforeAll(async () => {
        resetConnectorCalls();
        // t1 connects the provider for the vertical its scope runs. t2 connects
        // nothing — that absence is a test.
        await host.admin.createConnection(staff, {
          id: connectionId.parse(ulid()),
          tenantId: t1,
          vertical: 'connector-vertical',
          provider: 'provider',
          label: 'provider for the connector suite',
          secret: { accessToken: 'tok-for-connector-vertical' },
        });
      });

      it('hands a connector the tenant credential and records health on egress', async () => {
        // The whole point of the seam: a connector reaches a provider without
        // any module ever holding a credential, and without importing a fetch.
        expect(connectorCalls).toEqual([]);
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('connector/request-outbound', { tag: 'first' });

        expect(connectorCalls).toHaveLength(1);
        expect(connectorCalls[0]!.url).toBe('https://provider.test/v1/things');
        // The credential arrived, and it came from the vertical this scope runs.
        expect(connectorCalls[0]!.auth).toBe('Bearer tok-for-connector-vertical');

        // Egress recorded health against the connection it used.
        const [conn] = await host.admin.listConnections(staff, {
          tenantId: t1,
          provider: 'provider',
        });
        expect(conn!.lastOkAt).not.toBeNull();
      });

      it('records a failure on the connection when the provider errors', async () => {
        const stub = await host.getScope(alice, t1, s1);
        await stub.invoke('connector/request-outbound', { tag: 'fail-me' });
        const [conn] = await host.admin.listConnections(staff, {
          tenantId: t1,
          provider: 'provider',
        });
        expect(conn!.status).toBe('error');
        expect(conn!.lastError).toContain('503');
      });

      it('fails the delivery when the tenant has no connection for that provider', async () => {
        // t2 never connected anything. The connector must not silently no-op:
        // it retries and eventually dead-letters, which is visible.
        const stub2 = await host.getScope(alice, t2, s2);
        await stub2.invoke('connector/request-outbound', { tag: 'no-conn' });
        const dead = await host.executorDeadLetters(t2, s2);
        expect(dead.some((d) => /no live 'provider' connection/.test(d.error))).toBe(true);
      });
    });

    // -- vertical + version registry (#31) -----------------------------------
    // A scope binds to a VERSION, so dev/staging/prod are the same vertical pinned
    // differently. The invariant that earns the registry its keep is that a push
    // is not a deploy.

    it('compare-and-set binding refuses stale moves and permits only one concurrent winner (#1722)', async () => {
      const slug = `cas-bind-${ulid().toLowerCase()}`;
      await host.admin.registerVertical(staff, { slug, name: 'Binding guard', source: 'cli', ownerTenant: t1 });
      const versions = [ulid(), ulid(), ulid()];
      for (const [index, id] of versions.entries()) {
        await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${index}`,
          manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null });
      }
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t1, s);
      const [v1, v2, v3] = versions as [string, string, string];
      await host.admin.bindScopeVersion(staff, t1, s, v1, { expectedVersionId: null });
      const before = await host.admin.getScopeRecord(staff, t1, s);
      await expect(host.admin.bindScopeVersion(staff, t1, s, v2, { expectedVersionId: null }))
        .rejects.toThrow(/scope binding changed/);
      expect(await host.admin.getScopeRecord(staff, t1, s)).toEqual(before);
      const moves = await Promise.allSettled([
        host.admin.bindScopeVersion(staff, t1, s, v2, { expectedVersionId: v1 }),
        host.admin.bindScopeVersion(staff, t1, s, v3, { expectedVersionId: v1 }),
      ]);
      expect(moves.filter((move) => move.status === 'fulfilled')).toHaveLength(1);
      const loser = moves.find((move) => move.status === 'rejected') as PromiseRejectedResult;
      expect(String(loser.reason)).toMatch(/scope binding changed/);
      const winner = (await host.admin.getScopeRecord(staff, t1, s))!.verticalVersionId;
      expect([v2, v3]).toContain(winner);
      const log = await host.admin.auditLog(staff, { action: 'bindScopeVersion', scopeId: s });
      expect(log).toHaveLength(2); // first bind and winner; refusals record no successful move
      await host.admin.bindScopeVersion(staff, t1, s, v1); // legacy unconditional caller
      expect((await host.admin.getScopeRecord(staff, t1, s))!.verticalVersionId).toBe(v1);
    });

    it('the copy ledger is read across scopes, past every entry of a script and none of the next (#1722)', async () => {
      const [low, high] = [scopeId.parse(ulid()), scopeId.parse(ulid())].sort();
      for (const id of [low!, high!]) await host.provisionScope(staff, { tenantId: t1, scopeId: id });
      const script = `version-${ulid().toLowerCase()}`;
      const entries = [[low!, `${script}-b`], [low!, `${script}-b`], [low!, `${script}-c`], [high!, `${script}-a`]] as const;
      for (const [id, ref] of entries) await host.admin.recordScopeScriptCopy(staff, t1, id, ref, ulid());
      const walked: string[] = [];
      let afterCopy = { scopeId: low!, scriptRef: '' };
      for (let page = 0; page < 3; page++) {
        const [entry] = await host.admin.listScopeScriptCopies(staff, { state: 'pending', limit: 1, afterCopy });
        walked.push(`${entry!.scopeId} ${entry!.scriptRef}`);
        afterCopy = { scopeId: entry!.scopeId, scriptRef: entry!.scriptRef };
      }
      expect(walked).toEqual([`${low} ${script}-b`, `${low} ${script}-c`, `${high} ${script}-a`]);
      const first = (await host.admin.listScopeScriptCopies(staff, { limit: 1000, afterCopy: null })).map((copy) => copy.scopeId);
      expect(first).toEqual([...first].sort());
    });

    it('copy ledger is additive, scoped by tenant and scope, and fences old move receipts (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const ref = `version-${ulid().toLowerCase()}`;
      const first = ulid();
      const next = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, first);
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, first); // retry keeps its state
      await expect(host.admin.recordScopeScriptCopy(staff, t2, s, ref, next)).rejects.toThrow();
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t2, scopeId: s })).toEqual([]);
      expect(await host.admin.settleScopeScriptCopy(staff, t2, s, ref, first, 'done')).toBe(false);
      const other = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: other });
      expect(await host.admin.settleScopeScriptCopy(staff, t1, other, ref, first, 'done')).toBe(false);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, ref, first, 'eligible',
        { loadStamp: 'stamp', revision: '2' })).toBe(true);
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, next);
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, first);
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s, state: 'eligible' })).toHaveLength(1);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, ref, first, 'done')).toBe(true);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, ref, first, 'eligible')).toBe(false);
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s }))
        .map(({ moveId, state }) => ({ moveId, state })).sort((a, b) => a.moveId.localeCompare(b.moveId)))
        .toEqual([{ moveId: first, state: 'done' }, { moveId: next, state: 'pending' }]
          .sort((a, b) => a.moveId.localeCompare(b.moveId)));
      const [pageOne] = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s, limit: 1 });
      const pageTwo = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s, limit: 1,
        after: { scriptRef: pageOne!.scriptRef, moveId: pageOne!.moveId } });
      expect(pageTwo).toHaveLength(1);
      expect(pageTwo[0]!.moveId).not.toBe(pageOne!.moveId);
      expect((await host.admin.getScopeRecord(staff, t1, s))?.tenantId).toBe(t1);
      await expectRefusal(host.admin.beginScopeScriptReap(staff, t1, s), 'precondition_failed');
      await host.admin.settleScopeScriptCopy(staff, t1, s, ref, next, 'retained');
      const beforeClaim = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s });
      expect(await host.admin.scopeReapClaimedAt(staff, t1, s)).toBeNull();
      await host.admin.beginScopeScriptReap(staff, t1, s);
      const claimedAt = await host.admin.scopeReapClaimedAt(staff, t1, s);
      expect(claimedAt).toEqual(expect.any(String));
      await host.admin.beginScopeScriptReap(staff, t1, s); // retry the same claim
      expect(await host.admin.scopeReapClaimedAt(staff, t1, s)).toBe(claimedAt);
      await expectRefusal(host.admin.recordScopeScriptCopy(staff, t1, s, ref, ulid()), 'precondition_failed');
      await host.admin.recordScopeScriptCopy(staff, t1, other, ref, ulid());
      // The reap claim lives on the directory row, never in the ledger: every listing, scoped or
      // fleet-wide and in every state, holds only the copies recorded above, so counts and pages
      // are unchanged by the claim.
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).toEqual(beforeClaim);
      for (const state of [undefined, 'pending', 'eligible', 'retained', 'kept', 'done'] as const) {
        const listed = await host.admin.listScopeScriptCopies(staff, { ...(state ? { state } : {}), limit: 1000 });
        expect(listed.filter((copy) => copy.tenantId === t1 && copy.scopeId === s)
          .every((copy) => copy.scriptRef === ref && [first, next].includes(copy.moveId))).toBe(true);
      }
      expect(beforeClaim.map((copy) => copy.moveId).sort()).toEqual([first, next].sort());
    });

    it('a settle asked for only while pending settles a pending entry, and leaves a settled one as it is (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const ref = `version-${ulid().toLowerCase()}`;
      const move = ulid();
      const settle = (to: 'eligible' | 'retained', ifPending: boolean) =>
        host.admin.settleScopeScriptCopy(staff, t1, s, ref, move, to, undefined, { ifPending });
      const state = async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).map((c) => c.state);
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, move);
      expect([await settle('eligible', true), await state()]).toEqual([true, ['eligible']]);
      expect([await settle('retained', true), await state()]).toEqual([false, ['eligible']]);
      expect([await settle('retained', false), await state()]).toEqual([true, ['retained']]);
    });

    it('a settle to stranded keeps the class, writes an entry under the fixed move id where none is, and nothing settles it again (#5537)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [tracked, routed] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, tracked, move);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, tracked, move, 'stranded', undefined, { strandedClass: 'ScopeDO' })).toBe(true);
      // A script no entry names: written under the fixed move id, once; another move id writes nothing.
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, routed, STRANDED_MOVE_ID, 'stranded', undefined, { strandedClass: null })).toBe(true);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, routed, STRANDED_MOVE_ID, 'stranded', undefined, { strandedClass: 'Late' })).toBe(false);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, routed, ulid(), 'stranded')).toBe(false);
      for (const to of ['done', 'eligible', 'retained', 'kept'] as const) {
        expect(await host.admin.settleScopeScriptCopy(staff, t1, s, tracked, move, to)).toBe(false);
      }
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s }))
        .map(({ scriptRef, moveId, state, strandedClass }) => ({ scriptRef, moveId, state, strandedClass }))
        .sort((a, b) => a.scriptRef.localeCompare(b.scriptRef)))
        .toEqual([
          { scriptRef: tracked, moveId: move, state: 'stranded', strandedClass: 'ScopeDO' },
          { scriptRef: routed, moveId: STRANDED_MOVE_ID, state: 'stranded', strandedClass: undefined },
        ].sort((a, b) => a.scriptRef.localeCompare(b.scriptRef)));
      expect(await host.admin.listScopeScriptCopies(staff, { state: 'stranded', tenantId: t1, scopeId: s })).toHaveLength(2);
    });

    it('an entry for sign-in records left in a script is written under a reap claim, once, and ends like any copy', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      await host.admin.archiveScope(staff, t1, s);
      await host.admin.beginScopeScriptReap(staff, t1, s);
      const ref = `version-${ulid().toLowerCase()}`;
      const settle = (moveId: string, to: 'eligible' | 'done') =>
        host.admin.settleScopeScriptCopy(staff, t1, s, ref, moveId, to);
      const listed = async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s }))
        .map(({ scriptRef, moveId, state }) => ({ scriptRef, moveId, state }));
      // Under any other move id a settle of nothing writes nothing.
      expect([await settle(ulid(), 'eligible'), await listed()]).toEqual([false, []]);
      await settle(SIGN_IN_RECORDS_MOVE_ID, 'eligible');
      await settle(SIGN_IN_RECORDS_MOVE_ID, 'eligible');
      expect(await listed()).toEqual([{ scriptRef: ref, moveId: SIGN_IN_RECORDS_MOVE_ID, state: 'eligible' }]);
      expect([await settle(SIGN_IN_RECORDS_MOVE_ID, 'done'), await settle(SIGN_IN_RECORDS_MOVE_ID, 'eligible')]).toEqual([true, false]);
      expect((await listed()).map((c) => c.state)).toEqual(['done']);
    });

    it('a GC reap claim judges the expiry in its own write, and a pin cannot land once a reap holds the fork (#3314)', async () => {
      // The sweep lists expired forks, then reaps each. A pin or a renewal can land in between, so
      // the claim, the reap's first write, is where the expiry is judged again.
      const source = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: source });
      const fork = scopeId.parse(ulid());
      const lapsed = new Date(Date.now() - 60_000).toISOString();
      await host.provisionScope(staff, { tenantId: t1, scopeId: fork, forkedFrom: source, forkedAt: lapsed, expiresAt: lapsed });
      const listedAt = new Date().toISOString();
      for (const moved of [null, new Date(Date.now() + 86_400_000).toISOString()]) {
        await host.admin.setScopeExpiresAt(staff, t1, fork, moved);
        await expectRefusal(host.admin.beginScopeScriptReap(staff, t1, fork, { expiredBy: listedAt }), 'precondition_failed', /no longer due/);
        expect((await host.admin.getScopeRecord(staff, t1, fork))?.expiresAt).toBe(moved);
      }
      await host.admin.setScopeExpiresAt(staff, t1, fork, lapsed);
      await host.admin.beginScopeScriptReap(staff, t1, fork, { expiredBy: listedAt });
      await expectRefusal(host.admin.setScopeExpiresAt(staff, t1, fork, null), 'conflict', /being reaped/);
      expect((await host.admin.getScopeRecord(staff, t1, fork))?.expiresAt).toBe(lapsed);
      // A reaper resuming its own claim is admitted whatever instant it judges by.
      await host.admin.beginScopeScriptReap(staff, t1, fork, { expiredBy: new Date(0).toISOString() });
    });

    it('a move renews its whole lease, or none of it, and never after a sweep could act (#2450)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [from, to] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      const mine = <T extends { scopeId: string }>(copies: T[]): T[] => copies.filter((c) => c.scopeId === s);
      const leases = async () =>
        Object.fromEntries((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s }))
          .map((c) => [`${c.moveId}:${c.scriptRef}`, c.leaseUntil]));

      // A live move: both ends renew to the same new end, past the one recorded.
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, from, move, { role: 'source', leaseMs: 60_000 });
      await host.admin.recordScopeScriptCopy(staff, t1, s, to, move, { role: 'destination', loadStamp: 'load', leaseMs: 60_000 });
      const before = await leases();
      const renewed = await host.admin.renewScopeScriptCopy(staff, t1, s, move, { leaseMs: 3_600_000 });
      expect(renewed).toEqual({ renewedAt: expect.any(Number), leaseUntil: expect.any(String) });
      const after = await leases();
      for (const key of Object.keys(before)) {
        expect(after[key]).toBe(renewed!.leaseUntil);
        expect(Date.parse(after[key]!)).toBeGreaterThan(Date.parse(before[key]!));
      }
      // A lease only grows: a shorter renewal answers, and moves nothing back.
      await host.admin.renewScopeScriptCopy(staff, t1, s, move, { leaseMs: 1_000 });
      expect(await leases()).toEqual(after);
      // So a sweep at the original lease's end claims nothing of it.
      const atOldEnd = new Date(Date.parse(Object.values(before)[0]!) + 1).toISOString();
      expect(mine(await host.admin.claimExpiredScopeScriptCopies(staff,
        { now: atOldEnd, leaseUntil: atOldEnd, owner: 'sweep:renew', limit: 1000 }))).toEqual([]);

      // One end settled: the move can no longer be confirmed, so neither end renews.
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, to, move, 'retained')).toBe(true);
      // It goes on saying which load was its move's.
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).find((c) => c.moveId === move && c.scriptRef === to))
        .toMatchObject({ state: 'retained', loadStamp: 'load' });
      const held = await leases();
      expect(await host.admin.renewScopeScriptCopy(staff, t1, s, move)).toBeNull();
      expect(await leases()).toEqual(held);

      // A move of one entry renews as a move of two does, while it is live: the twin of the two
      // single-entry refusals below, so a host refusing every one-entry move is red here.
      const single = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, to, single, { role: 'destination', leaseMs: 60_000 });
      expect(await host.admin.renewScopeScriptCopy(staff, t1, s, single, { leaseMs: 3_600_000 })).not.toBeNull();

      // A lease already run out is never revived: a sweep may be acting on it.
      const lapsed = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, to, lapsed, { role: 'destination', leaseMs: 1 });
      await new Promise((r) => setTimeout(r, 5));
      expect(await host.admin.renewScopeScriptCopy(staff, t1, s, lapsed)).toBeNull();

      // Nor one a sweep claimed.
      const claimed = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, from, claimed, { role: 'source', leaseMs: 1 });
      await new Promise((r) => setTimeout(r, 5));
      const now = new Date().toISOString();
      expect(mine(await host.admin.claimExpiredScopeScriptCopies(staff,
        { now, leaseUntil: new Date(Date.now() + 60_000).toISOString(), owner: 'sweep:renew', limit: 1000 }))
        .map((c) => c.moveId)).toContain(claimed);
      expect(await host.admin.renewScopeScriptCopy(staff, t1, s, claimed)).toBeNull();

      // A move this scope never recorded renews nothing, and neither does another tenant's key.
      expect(await host.admin.renewScopeScriptCopy(staff, t1, s, ulid())).toBeNull();
      const other = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, from, other, { role: 'source' });
      expect(await host.admin.renewScopeScriptCopy(staff, t2, s, other)).toBeNull();
      // Its twin: the tenant that recorded it renews it, so the refusal above is the tenant's key.
      expect(await host.admin.renewScopeScriptCopy(staff, t1, s, other)).not.toBeNull();
    });

    it('a move recorded with `unlessMoving` is not recorded while another move of its scope is open', async () => {
      const [s, beside] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
      for (const id of [s, beside]) await host.provisionScope(staff, { tenantId: t1, scopeId: id });
      const refs = async () => (await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).map((c) => c.scriptRef).sort();
      const record = (ref: string, move: string, opts: { leaseMs?: number; unlessMoving?: string[] } = {}, id = s) =>
        host.admin.recordScopeScriptCopy(staff, t1, id, ref, move, { role: 'source', leaseMs: 60_000, ...opts });
      const [first, next] = [ulid(), ulid()];
      // Both entries of a move, each asking: its own are not another's.
      expect(await record('a', first, { unlessMoving: [] })).toBeUndefined();
      expect(await record('b', first, { unlessMoving: [], leaseMs: 90_000 })).toBeUndefined();
      const until = (await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).find((c) => c.scriptRef === 'b')!.leaseUntil;
      expect(await record('c', next, { unlessMoving: [] })).toEqual({ movingUntil: until });
      expect(await refs()).toEqual(['a', 'b']);
      // Another scope's is not in the way; one that replaces the first goes on, and so does one that does not ask.
      expect(await record('a', ulid(), { unlessMoving: [] }, beside)).toBeUndefined();
      expect(await record('c', next, { unlessMoving: [first] })).toBeUndefined();
      expect(await record('d', ulid())).toBeUndefined();
      expect(await refs()).toEqual(['a', 'b', 'c', 'd']);
      // A move whose source is settled has ended, whatever its target still waits for.
      const over = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: over });
      await record('a', first, {}, over);
      await host.admin.recordScopeScriptCopy(staff, t1, over, 'b', first, { role: 'destination' });
      expect(await record('c', next, { unlessMoving: [] }, over)).toMatchObject({ movingUntil: expect.any(String) });
      await host.admin.settleScopeScriptCopy(staff, t1, over, 'a', first, 'retained');
      expect(await record('c', next, { unlessMoving: [] }, over)).toBeUndefined();
      // What has ended, or whose time is up, holds nothing off.
      for (const c of await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })) {
        await host.admin.settleScopeScriptCopy(staff, t1, s, c.scriptRef, c.moveId, 'retained');
      }
      expect(await record('e', ulid(), { unlessMoving: [], leaseMs: 0 })).toBeUndefined();
      expect(await record('f', ulid(), { unlessMoving: [] })).toBeUndefined();
    });

    it("a tenant's claim of expired copies takes only that tenant's entries (K-69, #3650)", async () => {
      const [a, b] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
      await host.provisionScope(staff, { tenantId: t1, scopeId: a });
      await host.provisionScope(staff, { tenantId: t2, scopeId: b });
      const [moveA, moveB] = [ulid(), ulid()];
      const script = `version-${ulid().toLowerCase()}`;
      await host.admin.recordScopeScriptCopy(staff, t1, a, script, moveA, { role: 'source', leaseMs: 1 });
      await host.admin.recordScopeScriptCopy(staff, t2, b, script, moveB, { role: 'source', leaseMs: 1 });
      await new Promise((r) => setTimeout(r, 5));
      const claim = (tenant: typeof t1) => host.admin.claimExpiredScopeScriptCopies(staff, {
        now: new Date().toISOString(), leaseUntil: new Date(Date.now() + 60_000).toISOString(), owner: `tenant:${tenant}`, limit: 1000, tenantId: tenant,
      });
      const first = await claim(t1);
      expect(first.every((c) => c.tenantId === t1)).toBe(true);
      expect(first.map((c) => c.moveId)).toContain(moveA);
      // The other tenant's entry was left to its own claim.
      expect((await claim(t2)).map((c) => c.moveId)).toContain(moveB);
    });

    it('can claim an expired copy only in the tenant and scope named for the probe', async () => {
      const [a, sibling, foreign] = [scopeId.parse(ulid()), scopeId.parse(ulid()), scopeId.parse(ulid())];
      for (const [tenant, scope] of [[t1, a], [t1, sibling], [t2, foreign]] as const) {
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope });
        await host.admin.recordScopeScriptCopy(staff, tenant, scope, 'probe-copy', ulid(), { role: 'source', leaseMs: 1 });
      }
      const input = {
        now: new Date(Date.now() + 1_000).toISOString(), leaseUntil: new Date(Date.now() + 60_000).toISOString(),
        owner: 'probe', limit: 1,
      };
      await expect(host.admin.claimExpiredScopeScriptCopies(staff, { ...input, scopeId: a })).rejects.toThrow('requires the tenant');
      expect(await host.admin.claimExpiredScopeScriptCopies(staff, { ...input, tenantId: t2, scopeId: a })).toEqual([]);
      for (const [tenant, scope] of [[t1, a], [t1, sibling], [t2, foreign]] as const) {
        expect(await host.admin.claimExpiredScopeScriptCopies(staff, { ...input, tenantId: tenant, scopeId: scope }))
          .toEqual([expect.objectContaining({ tenantId: tenant, scopeId: scope })]);
      }
    });

    it('keeps a pending preview copy alive once, without reviving a settled move', async () => {
      const s = scopeId.parse(ulid());
      const old = new Date(Date.now() - 60_000).toISOString();
      const next = new Date(Date.now() + 3_600_000).toISOString();
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, kind: 'preview', expiresAt: old });
      const move = ulid();
      const ref = `version-${ulid().toLowerCase()}`;
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, move, { role: 'destination' });

      expect(await host.admin.keepAlivePendingScopeCopy(staff, t1, s, move, 'provisioning', old, next)).toBe(true);
      expect(await host.admin.keepAlivePendingScopeCopy(staff, t1, s, move, 'provisioning', old, next)).toBe(false);
      expect((await host.admin.getScopeRecord(staff, t1, s))?.expiresAt).toBe(next);
      expect((await host.admin.auditLog(staff, { scopeId: s, action: 'setScopeExpiresAt' })).map((e) => e.after))
        .toEqual([{ expiresAt: next }]);

      await host.admin.setScopeExpiresAt(staff, t1, s, old);
      await host.admin.settleScopeScriptCopy(staff, t1, s, ref, move, 'retained');
      expect(await host.admin.keepAlivePendingScopeCopy(staff, t1, s, move, 'provisioning', old, next)).toBe(false);
      expect((await host.admin.getScopeRecord(staff, t1, s))?.expiresAt).toBe(old);
      expect((await host.admin.auditLog(staff, { scopeId: s, action: 'setScopeExpiresAt' })).map((e) => e.after))
        .toEqual([{ expiresAt: next }, { expiresAt: old }]);
    });

    it('a home scope that holds a plugin is neither reaped nor moved to another script (D-84)', async () => {
      const s = scopeId.parse(ulid());
      const [serving, other] = [`serving-${s.toLowerCase()}`, `version-${s.toLowerCase()}`];
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      await host.admin.setScopeServingRef(staff, t1, s, serving);
      const installed = scopePlugin.parse({
        plugin: 'notes@0', scopeId: ulid(), app: 'todo', contracts: ['@notes/notepad@1'], resolve: 'todo/people/resolve', state: 'installed',
      });
      const removed = { ...installed, state: 'removed' as const };

      expect(await host.admin.scopePlugins(staff, t1, s)).toEqual([]);
      await host.admin.recordScopePlugin(staff, t1, s, 'notes@0', null, installed);
      expect(await host.admin.scopePlugins(staff, t1, s)).toEqual([installed]);
      // Two staff at once: the second wrote from what it read before the first.
      await expect(host.admin.recordScopePlugin(staff, t1, s, 'notes@0', null, removed)).rejects.toMatchObject({ code: 'conflict' });
      await expect(host.admin.recordScopePlugin(staff, t2, s, 'notes@0', null, installed)).rejects.toMatchObject({ code: 'not_found' });
      // A scope made from this one points at no plugin's data, and takes none.
      const fork = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: fork, kind: 'preview', forkedFrom: s, forkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
      expect(await host.admin.scopePlugins(staff, t1, fork)).toEqual([]);
      await expect(host.admin.recordScopePlugin(staff, t1, fork, 'notes@0', null, installed)).rejects.toMatchObject({ code: 'conflict' });

      // A removed plugin's data is still in the script, so it holds the scope as an installed one does.
      await host.admin.recordScopePlugin(staff, t1, s, 'notes@0', installed, removed);
      const held = { code: 'conflict', message: expect.stringMatching(/'notes@0'/) };
      await expect(host.admin.recordScopeScriptCopy(staff, t1, s, other, ulid(), { role: 'destination' })).rejects.toMatchObject(held);
      await expect(host.admin.setScopeServingRef(staff, t1, s, other)).rejects.toMatchObject(held);
      await host.admin.setScopeServingRef(staff, t1, s, serving);
      await host.admin.archiveScope(staff, t1, s);
      // A hosted reap claims the scope and then wipes, before it asks for the row.
      await expect(host.admin.beginScopeScriptReap(staff, t1, s)).rejects.toMatchObject(held);
      await expect(host.admin.reapScope(staff, t1, s, { force: true })).rejects.toMatchObject(held);

      await host.admin.recordScopePlugin(staff, t1, s, 'notes@0', removed, null);
      await host.admin.beginScopeScriptReap(staff, t1, s);
      await expect(host.admin.recordScopePlugin(staff, t1, s, 'notes@0', null, installed)).rejects.toMatchObject({ code: 'conflict' });
      await host.admin.reapScope(staff, t1, s);
      expect((await host.admin.auditLog(staff, { scopeId: s, action: 'recordScopePlugin' })).map((e) => [e.before, e.after]))
        .toEqual([[null, installed], [installed, removed], [removed, null]]);
      await expect(host.admin.scopePlugins(staff, t1, s)).rejects.toMatchObject({ code: 'not_found' });
    });

    const lapsedMoveConditions = ['expired lease', 'claimed entry', 'mixed entries'] as const;
    it.each(lapsedMoveConditions)('does not keep a preview alive with %s', async (condition) => {
      const s = scopeId.parse(ulid());
      const old = new Date(Date.now() - 60_000).toISOString();
      const next = new Date(Date.now() + 3_600_000).toISOString();
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, kind: 'preview', expiresAt: old });
      const move = ulid();
      const ref = `version-${ulid().toLowerCase()}`;
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, move,
        { role: 'destination', leaseMs: condition === 'mixed entries' ? 60_000 : 1 });
      if (condition === 'mixed entries') {
        await host.admin.recordScopeScriptCopy(staff, t1, s, `version-${ulid().toLowerCase()}`, move,
          { role: 'source' });
        await host.admin.settleScopeScriptCopy(staff, t1, s, ref, move, 'retained');
      } else {
        await new Promise((r) => setTimeout(r, 5));
        if (condition === 'claimed entry') {
          expect((await host.admin.claimExpiredScopeScriptCopies(staff, {
            now: new Date().toISOString(), leaseUntil: new Date(Date.now() + 60_000).toISOString(),
            owner: 'sweep:keep-alive', limit: 1000,
          })).map((copy) => copy.moveId)).toContain(move);
        }
      }
      expect(await host.admin.keepAlivePendingScopeCopy(staff, t1, s, move, 'provisioning', old, next)).toBe(false);
      expect((await host.admin.getScopeRecord(staff, t1, s))?.expiresAt).toBe(old);
      expect(await host.admin.auditLog(staff, { scopeId: s, action: 'setScopeExpiresAt' })).toEqual([]);
    });

    it('a backfilled copy is retained, once per script, never over a ledgered one, and never under a reap claim (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [historic, tracked] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      const from = ulid();
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, historic, { fromLogId: from })).toBe('recorded');
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, historic)).toBe('ledgered'); // a re-run writes nothing
      // Audited once, naming the script and the log row it was read from.
      expect((await host.admin.auditLog(staff, { scopeId: s, action: 'backfillScopeCopy' })).map((r) => r.after))
        .toEqual([{ scriptRef: historic, fromLogId: from }]);
      const [entry] = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s });
      expect(entry).toMatchObject({ scriptRef: historic, moveId: BACKFILL_MOVE_ID, state: 'retained', role: null, leaseUntil: null });
      // Never pending, so no lease sweep ever claims it, and a reap is not held off by it.
      expect((await host.admin.claimExpiredScopeScriptCopies(staff, {
        now: new Date(Date.now() + 365 * 86_400_000).toISOString(), leaseUntil: new Date().toISOString(), owner: 'sweep:test', limit: 1000,
      })).filter((c) => c.scopeId === s)).toEqual([]);
      // A script the ledger already names for this scope, in ANY state, is not backfilled again.
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, tracked, move, { role: 'source' });
      await host.admin.settleScopeScriptCopy(staff, t1, s, tracked, move, 'done');
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, tracked)).toBe('ledgered');
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).map((c) => c.moveId).sort())
        .toEqual([BACKFILL_MOVE_ID, move].sort());
      // A move that later carries the store out of the historic script takes it over: while its
      // own entry is live the backfilled one stays, and once that entry is done (wiped, or the
      // route) the backfilled one settles with it, so no reap or erasure is sent there again.
      const carry = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, historic, carry, { role: 'source' });
      await host.admin.settleScopeScriptCopy(staff, t1, s, historic, carry, 'eligible', { loadStamp: 'st', revision: '1' });
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s, state: 'retained' })).map((c) => c.scriptRef))
        .toEqual([historic]);
      await host.admin.settleScopeScriptCopy(staff, t1, s, historic, carry, 'done');
      expect(await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s, state: 'retained' })).toEqual([]);
      // Scoped by tenant: the same scope id under another tenant is unknown.
      expect(await host.admin.backfillScopeScriptCopy(staff, t2, s, `version-${ulid().toLowerCase()}`)).toBe('missing');
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, scopeId.parse(ulid()), historic)).toBe('missing');
      // Under a reap claim nothing new enters the ledger, so the reap's own listing stays whole.
      await host.admin.beginScopeScriptReap(staff, t1, s);
      const late = `version-${ulid().toLowerCase()}`;
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, late)).toBe('reaping');
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s })).some((c) => c.scriptRef === late)).toBe(false);
    });

    it('a pending copy entry is claimed only once its lease ran out, and only once (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const move = ulid();
      const [from, to] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      await host.admin.recordScopeScriptCopy(staff, t1, s, from, move, { role: 'source' });
      await host.admin.recordScopeScriptCopy(staff, t1, s, to, move, { role: 'destination', loadStamp: 'restore-stamp' });
      const mine = <T extends { scopeId: string }>(copies: T[]) => copies.filter((copy) => copy.scopeId === s);
      const listed = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s });
      expect(listed.map(({ scriptRef, role, loadStamp, state }) => ({ scriptRef, role, loadStamp, state }))
        .sort((a, b) => a.scriptRef.localeCompare(b.scriptRef))).toEqual([
        { scriptRef: from, role: 'source', loadStamp: null, state: 'pending' },
        { scriptRef: to, role: 'destination', loadStamp: 'restore-stamp', state: 'pending' },
      ].sort((a, b) => a.scriptRef.localeCompare(b.scriptRef)));
      expect(listed.every((copy) => copy.leaseUntil !== null && copy.leaseUntil > new Date().toISOString())).toBe(true);
      // A live lease: the move is still in flight, and no sweep may settle it.
      const now = new Date();
      expect(mine(await host.admin.claimExpiredScopeScriptCopies(staff,
        { now: now.toISOString(), leaseUntil: new Date(now.getTime() + 1000).toISOString(), owner: 'sweep:a', limit: 1000 }))).toEqual([]);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, to, move, 'done', undefined, { claimedBy: 'sweep:a' })).toBe(false);
      // Past the lease: one sweep claims both, and a second sweep inside the first one's lease does not.
      const later = new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000);
      const leaseUntil = new Date(later.getTime() + SCOPE_COPY_LEASE_MS).toISOString();
      const claimed = mine(await host.admin.claimExpiredScopeScriptCopies(staff,
        { now: later.toISOString(), leaseUntil, owner: 'sweep:a', limit: 1000 }));
      expect(claimed.map((copy) => copy.scriptRef).sort()).toEqual([from, to].sort());
      expect(claimed.every((copy) => copy.leaseUntil === leaseUntil)).toBe(true);
      expect(mine(await host.admin.claimExpiredScopeScriptCopies(staff,
        { now: later.toISOString(), leaseUntil, owner: 'sweep:b', limit: 1000 }))).toEqual([]);
      // Settled only by its claimant.
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, to, move, 'done', undefined, { claimedBy: 'sweep:b' })).toBe(false);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, to, move, 'done', undefined, { claimedBy: 'sweep:a' })).toBe(true);
      expect(await host.admin.settleScopeScriptCopy(staff, t1, s, from, move, 'retained', undefined, { claimedBy: 'sweep:a' })).toBe(true);
      // A claimed move can no longer confirm a bind: the sweep and the move never both act.
      const route = `version-${ulid().toLowerCase()}`;
      await expectRefusal(host.admin.setScopeServingRef(staff, t1, s, route,
        { expectedErasureEpoch: 0, confirmMove: { moveId: move, source: 'eligible' } }), 'precondition_failed');
      expect((await host.admin.getScopeRecord(staff, t1, s))?.servingRef ?? null).toBeNull();
    });

    it('a copy move confirms with the bind that routes onto it, in the same write (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [from, to] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, from, move, { role: 'source' });
      await host.admin.recordScopeScriptCopy(staff, t1, s, to, move, { role: 'destination', loadStamp: 'restore-stamp' });
      // A confirmation naming another move refuses, and writes nothing.
      await expectRefusal(host.admin.setScopeServingRef(staff, t1, s, to,
        { expectedErasureEpoch: 0, confirmMove: { moveId: ulid(), source: 'eligible' } }), 'precondition_failed');
      // Nor does one that names a time that has passed, though its lease is live.
      const at = (ms: number) => new Date(Date.now() + ms).toISOString();
      await expectRefusal(host.admin.setScopeServingRef(staff, t1, s, to,
        { expectedErasureEpoch: 0, confirmMove: { moveId: move, source: 'eligible', notAfter: at(-1) } }), 'precondition_failed');
      expect((await host.admin.getScopeRecord(staff, t1, s))?.servingRef ?? null).toBeNull();
      await host.admin.setScopeServingRef(staff, t1, s, to, {
        expectedErasureEpoch: 0,
        confirmMove: { moveId: move, source: 'eligible', sourceMarker: { loadStamp: 'export-stamp', revision: '7' }, notAfter: at(60_000) },
      });
      expect((await host.admin.getScopeRecord(staff, t1, s))?.servingRef).toBe(to);
      const settled = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s });
      expect(settled.map(({ scriptRef, state, loadStamp, revision }) => ({ scriptRef, state, loadStamp, revision }))
        .sort((a, b) => a.scriptRef.localeCompare(b.scriptRef))).toEqual([
        { scriptRef: from, state: 'eligible', loadStamp: 'export-stamp', revision: '7' },
        { scriptRef: to, state: 'done', loadStamp: 'restore-stamp', revision: null },
      ].sort((a, b) => a.scriptRef.localeCompare(b.scriptRef)));
      // Nothing of a confirmed move is left for a crash-recovery sweep.
      const later = new Date(Date.now() + SCOPE_COPY_LEASE_MS + 60_000);
      expect((await host.admin.claimExpiredScopeScriptCopies(staff, { now: later.toISOString(),
        leaseUntil: later.toISOString(), owner: 'sweep:c', limit: 1000 })).filter((copy) => copy.scopeId === s)).toEqual([]);
      // And it confirms once: the same confirmation again refuses.
      await expectRefusal(host.admin.setScopeServingRef(staff, t1, s, from,
        { expectedErasureEpoch: 0, confirmMove: { moveId: move, source: 'eligible' } }), 'precondition_failed');
    });

    it('a backfill and every erasure record the erasure epoch they ran under (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const epochs = async (action: 'backfillScopeCopy' | 'shredSubject') =>
        (await host.admin.auditLog(staff, { scopeId: s, action })).map((r) => r.before);
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, `version-${ulid().toLowerCase()}`)).toBe('recorded');
      const redacted = [{ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [],
        vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }];
      await host.admin.finalizeSubjectShred(staff, t1, s, ulid(), redacted, { versionId: null, servingRef: null, epoch: 0, copyCount: 1 });
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, `version-${ulid().toLowerCase()}`)).toBe('recorded');
      expect(await epochs('backfillScopeCopy')).toEqual([{ erasureEpoch: 0 }, { erasureEpoch: 1 }]);
      expect(await epochs('shredSubject')).toEqual([{ erasureEpoch: 0, path: 'orchestrated' }]);
      // A direct shred claims nothing, and says so, with the epoch it ran under.
      await host.admin.shredSubject(staff, t1, s, ulid());
      expect(await epochs('shredSubject')).toEqual([{ erasureEpoch: 0, path: 'orchestrated' }, { erasureEpoch: 1, path: 'direct' }]);
    });

    it('a move that routes onto a backfilled script settles that entry in the confirming write (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [from, to, other] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, to)).toBe('recorded');
      expect(await host.admin.backfillScopeScriptCopy(staff, t1, s, other)).toBe('recorded');
      const move = ulid();
      await host.admin.recordScopeScriptCopy(staff, t1, s, from, move, { role: 'source' });
      await host.admin.recordScopeScriptCopy(staff, t1, s, to, move, { role: 'destination', loadStamp: 'restore-stamp' });
      // Until it confirms, the move's own entry is pending: the backfilled one still stands.
      expect((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s, state: 'retained' })).map((c) => c.scriptRef).sort())
        .toEqual([other, to].sort());
      await host.admin.setScopeServingRef(staff, t1, s, to, { expectedErasureEpoch: 0, confirmMove: { moveId: move, source: 'retained' } });
      const byRef = Object.fromEntries((await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s }))
        .filter((c) => c.moveId === BACKFILL_MOVE_ID).map((c) => [c.scriptRef, c.state]));
      expect(byRef).toEqual({ [to]: 'done', [other]: 'retained' });
    });

    it('a script change clears the reconcile receipt in the same write, and a receipt of a reconcile read before it writes nothing', async () => {
      const s = scopeId.parse(ulid());
      const slug = `receipt-${ulid().toLowerCase()}`;
      await host.admin.registerVertical(staff, { slug, name: 'Receipt', source: 'builtin' });
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t1, s);
      const version = ulid();
      await host.admin.publishVersion(staff, { id: version, verticalSlug: slug, version: `1.0.${version.toLowerCase()}`,
        manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null });
      await host.admin.admitVersion(staff, version);
      const receipt = async () => (await host.admin.getScopeRecord(staff, t1, s))?.provisionedVersionId ?? null;
      const [from, to] = [`version-${ulid().toLowerCase()}`, `version-${ulid().toLowerCase()}`];
      await host.admin.setScopeServingRef(staff, t1, s, from);
      await host.admin.markScopeProvisioned(staff, t1, s, version, { routedBy: { ref: from } });
      expect(await receipt()).toBe(version);
      // The route it already has is no move.
      await host.admin.setScopeServingRef(staff, t1, s, from);
      expect(await receipt()).toBe(version);
      await host.admin.setScopeServingRef(staff, t1, s, to);
      expect(await receipt()).toBeNull();
      const marks = async () => (await host.admin.auditLog(staff, { action: 'markScopeProvisioned', scopeId: s, order: 'desc', limit: 5 })).length;
      const before = await marks();
      await host.admin.markScopeProvisioned(staff, t1, s, version, { routedBy: { ref: from } });
      expect([await receipt(), await marks()]).toEqual([null, before]);
      await host.admin.markScopeProvisioned(staff, t1, s, version, { routedBy: { ref: to } });
      expect(await receipt()).toBe(version);
      await host.admin.setScopeServingRef(staff, t1, s, null);
      expect(await receipt()).toBeNull();
    });

    it('a reap claim refuses a conditional bind until the scope row is deleted (#1722)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      await host.admin.beginScopeScriptReap(staff, t1, s);
      await expectRefusal(host.admin.setScopeServingRef(staff, t1, s, `version-${ulid().toLowerCase()}`,
        { expectedErasureEpoch: 0 }), 'precondition_failed');
      expect((await host.admin.getScopeRecord(staff, t1, s))?.servingRef ?? null).toBeNull();
      await expectRefusal(host.admin.recordScopeScriptCopy(staff, t1, s, `version-${ulid().toLowerCase()}`, ulid()),
        'precondition_failed');
      // The claim survives a reaper that crashed: a second reaper resumes it, and it still refuses.
      await host.admin.beginScopeScriptReap(staff, t1, s);
      await expectRefusal(host.admin.recordScopeScriptCopy(staff, t1, s, `version-${ulid().toLowerCase()}`, ulid()),
        'precondition_failed');
    });

    it('an erasure during a reap counts only real copies, so the claim cannot stall it (#1722)', async () => {
      const s = scopeId.parse(ulid());
      const subject = ulid();
      const move = ulid();
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s, [{ subjectId: subject, plaintext: 'private' }]);
      const ref = `version-${ulid().toLowerCase()}`;
      await host.admin.recordScopeScriptCopy(staff, t1, s, ref, move);
      await host.admin.settleScopeScriptCopy(staff, t1, s, ref, move, 'retained');
      await host.admin.beginScopeScriptReap(staff, t1, s);
      const copies = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s });
      expect(copies.map((copy) => copy.moveId)).toEqual([move]);
      const redacted = [{ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [],
        vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }];
      expect((await host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted,
        { versionId: null, servingRef: null, epoch: 0, copyCount: copies.length })).keyDestroyed).toBe(true);
      expect(await host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }])).toEqual([null]);
    });

    it('subject keys survive a pending copy move until every copy can be reached (#1722)', async () => {
      const s = scopeId.parse(ulid());
      const subject = ulid();
      const move = ulid();
      await host.provisionScope(staff, { tenantId: t1, scopeId: s });
      const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s, [{ subjectId: subject, plaintext: 'private' }]);
      await host.admin.recordScopeScriptCopy(staff, t1, s, `version-${ulid().toLowerCase()}`, move);
      const [copy] = await host.admin.listScopeScriptCopies(staff, { tenantId: t1, scopeId: s });
      const redacted = [{ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [],
        vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }];
      const expected = { versionId: null, servingRef: null, epoch: 0, copyCount: 1 };
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted, expected), 'precondition_failed');
      expect(await host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }]))
        .toEqual(['private']);
      await host.admin.settleScopeScriptCopy(staff, t1, s, copy!.scriptRef, move, 'retained');
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted,
        { ...expected, copyCount: 0 }), 'precondition_failed');
      expect(await host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }]))
        .toEqual(['private']);
      expect((await host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted, expected)).keyDestroyed).toBe(true);
      expect(await host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }]))
        .toEqual([null]);
    });

    /** A vertical with one admitted version, served on `ref`, and a scope pinned to `scopeRef`. */
    const pinnedErasureFixture = async (scopeRef?: string) => {
      const slug = `pin-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const versionId = ulid();
      const ref = `${slug}-serving`;
      await host.admin.publishVersion(staff, {
        id: versionId,
        verticalSlug: slug,
        version: fixtureVersion(versionId),
        manifestDigest: `m-${versionId}`,
        permissionDigest: 'p',
        migrationDigest: 'g',
        deploymentRef: ref,
        manifestJson: JSON.stringify({
          version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
          registry: { permissions: [], roles: [], entityGrants: [] },
          digests: { manifest: 'm', permission: 'p', migration: 'g' },
        }),
      });
      await host.admin.admitVersion(staff, versionId);
      const s = scopeId.parse(ulid());
      const subject = ulid();
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: slug });
      const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s, [{ subjectId: subject, plaintext: 'private' }]);
      await host.admin.setVerticalServing(staff, slug, { ref, versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
      await host.admin.setScopeServingRef(staff, t1, s, scopeRef ?? ref);
      const opened = () => host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }]);
      return { slug, versionId, ref, s, subject, opened };
    };
    const redacted = [{ events: 0, intents: 0, jobRuns: 0, idempotencyResults: 0, intentIds: [],
      vertical: { verticalRows: [], hookRows: [], unreachedEntities: [] } }];

    it('an erasure claim fails when the serving pointer is not the pair it read, and the key stays (#2285)', async () => {
      const { versionId, ref, s, subject, opened } = await pinnedErasureFixture();
      const expected = { versionId: null, servingRef: ref, epoch: 0, copyCount: 0, servingPointer: { ref, versionId: ulid() } };
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted, expected), 'precondition_failed');
      expect(await opened()).toEqual(['private']);
      expect((await host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted,
        { ...expected, servingPointer: { ref, versionId } })).keyDestroyed).toBe(true);
      expect(await opened()).toEqual([null]);
    });

    it('a scope off its pin is fenced too: a pointer moved onto its script refuses the claim (#2285)', async () => {
      // The scope's own script is not the pointer's when the erasure reads it, so it runs no
      // pointer version. A rollback onto that script before the claim would make it run one.
      const { slug, versionId, ref, s, subject, opened } = await pinnedErasureFixture('old-script');
      const expected = { versionId: null, servingRef: 'old-script', epoch: 0, copyCount: 0, servingPointer: { ref, versionId } };
      await host.admin.setVerticalServing(staff, slug, { ref: 'old-script', versionId, doClasses: ['ScopeDO'], migrationTag: 'v1' });
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted, expected), 'precondition_failed');
      expect(await opened()).toEqual(['private']);
      expect((await host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted,
        { ...expected, servingPointer: { ref: 'old-script', versionId } })).keyDestroyed).toBe(true);
    });

    it('a direct shred with a fence claims it: a moved scope keeps the key, and the pair it read destroys it (#2285)', async () => {
      const { versionId, ref, s, subject, opened } = await pinnedErasureFixture();
      const fence = { versionId: null, servingRef: ref, epoch: 0, copyCount: 0, servingPointer: { ref, versionId: ulid() } };
      await expectRefusal(host.admin.shredSubject(staff, t1, s, subject, fence), 'precondition_failed');
      expect(await opened()).toEqual(['private']);
      expect(await host.admin.scopeErasureEpoch(staff, t1, s)).toBe(0);
      expect((await host.admin.shredSubject(staff, t1, s, subject, { ...fence, servingPointer: { ref, versionId } })).keyDestroyed)
        .toBe(true);
      expect(await opened()).toEqual([null]);
      // The claim moved the epoch every bind compares, as the orchestrated finalize's does.
      expect(await host.admin.scopeErasureEpoch(staff, t1, s)).toBe(1);
    });

    // L19 (#2285): an erasure and a bind of the same scope race. Whichever lands second loses: a bind
    // that lands between the erasure's read and its claim refuses the claim (the key kept, the subject
    // still readable for a retry), and a bind that read the epoch before a claim is refused after it,
    // so the scope is never left on a version whose stores the erasure did not reach.
    it('an erasure racing a bind: the second to land is refused, on either side (#2285)', async () => {
      const slug = `race-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const publish = async () => {
        const id = ulid();
        await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: `1.0.${id.toLowerCase()}`,
          manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null });
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const [v1, v2, v3] = [await publish(), await publish(), await publish()];
      const s = scopeId.parse(ulid());
      const subject = ulid();
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: slug });
      const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s, [{ subjectId: subject, plaintext: 'private' }]);
      const opened = () => host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }]);
      await host.admin.bindScopeVersion(staff, t1, s, v1);
      /** The fence as the control plane reads it before any store is erased (`api.ts`, subject shred). */
      const readFence = async () => {
        const scope = await host.admin.getScopeRecord(staff, t1, s);
        return { versionId: scope?.verticalVersionId ?? null, servingRef: scope?.servingRef ?? null,
          epoch: await host.admin.scopeErasureEpoch(staff, t1, s), copyCount: 0 };
      };

      // The bind lands first: the erasure read v1, the scope now runs v2. Neither arm's claim holds.
      const stale = await readFence();
      await host.admin.bindScopeVersion(staff, t1, s, v2, { expectedErasureEpoch: stale.epoch });
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted, stale), 'precondition_failed');
      await expectRefusal(host.admin.shredSubject(staff, t1, s, subject, stale), 'precondition_failed');
      expect(await opened()).toEqual(['private']);
      expect(await host.admin.scopeErasureEpoch(staff, t1, s)).toBe(stale.epoch);

      // The erasure lands first: a bind that read the epoch beside it is refused, and leaves no binding.
      const fresh = await readFence();
      expect((await host.admin.finalizeSubjectShred(staff, t1, s, subject, redacted, fresh)).keyDestroyed).toBe(true);
      await expectRefusal(host.admin.bindScopeVersion(staff, t1, s, v3, { expectedErasureEpoch: fresh.epoch }), 'precondition_failed');
      expect((await host.admin.getScopeRecord(staff, t1, s))?.verticalVersionId).toBe(v2);
      // Nothing the bind did brings the subject back: the key is gone, and stays gone.
      expect(await opened()).toEqual([null]);
    });

    // L19 under K-65 (#3539): a release into an earlier major moves that major's entry alone, and
    // its installs run the released version from that moment. The claim fences the entry the scope's
    // script is served from, so a release that lands mid-erasure is seen, as a newest promote is.
    it('an erasure claim fails when a release into the earlier major its scope is on lands first, and the key stays (#3539)', async () => {
      const slug = `major-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const publish = async (deploymentRef: string) => {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: `m-${id}`, permissionDigest: 'p', migrationDigest: 'g',
          deploymentRef,
          manifestJson: JSON.stringify({
            version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
            registry: { permissions: [], roles: [], entityGrants: [] },
            digests: { manifest: 'm', permission: 'p', migration: 'g' },
          }),
        });
        await host.admin.admitVersion(staff, id);
        return id;
      };
      const first = { ref: `${slug}-serving`, versionId: await publish(`${slug}-serving`), doClasses: ['ScopeDO'], migrationTag: 'v1' };
      const second = { ref: `${slug}_m2`, versionId: await publish(`${slug}_m2`), doClasses: ['ScopeDO'], migrationTag: 'v1' };
      await host.admin.setVerticalServing(staff, slug, first, null);
      const install = async (ref: string) => {
        const s = scopeId.parse(ulid());
        const subject = ulid();
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: slug });
        await host.admin.setScopeServingRef(staff, t1, s, ref);
        const [sealed] = await host.admin.sealSubjectPayloads(staff, t1, s, [{ subjectId: subject, plaintext: 'private' }]);
        const opened = () => host.admin.openSubjectPayloads(staff, t1, s, [{ subjectId: subject, sealed: sealed! }]);
        return { s, subject, opened };
      };
      const onOne = await install(first.ref);
      await host.admin.setVerticalServing(staff, slug, second, await host.admin.verticalServing(staff, slug), {
        supersede: { major: 1, supersededAt: '2026-12-01T00:00:00.000Z', endsAt: '2027-03-01T00:00:00.000Z' },
      });
      const onTwo = await install(second.ref);
      const onTwoLater = await install(second.ref);
      /** The fence as the control plane reads it (`runningVersionOf`): the pointer, and the earlier entry the script is. */
      const fenceOf = async (s: ScopeId) => {
        const scope = await host.admin.getScopeRecord(staff, t1, s);
        const pointer = (await host.admin.verticalServing(staff, slug))!;
        return {
          versionId: scope?.verticalVersionId ?? null,
          servingRef: scope?.servingRef ?? null,
          epoch: await host.admin.scopeErasureEpoch(staff, t1, s),
          copyCount: 0,
          servingPointer: { ref: pointer.ref, versionId: pointer.versionId },
          earlierMajorVersionId: pointer.earlier?.find((m) => m.ref === scope?.servingRef)?.versionId ?? null,
        };
      };
      const readOne = await fenceOf(onOne.s);
      const readTwo = await fenceOf(onTwo.s);
      expect(readOne.earlierMajorVersionId).toBe(first.versionId);
      expect(readTwo.earlierMajorVersionId).toBeNull();

      // A release into major 1 lands between the reads and the claims. Major 2's pointer never moves.
      const released = { ...first, versionId: await publish(first.ref) };
      await host.admin.setVerticalServing(staff, slug, released, first, { earlierMajor: 1 });
      expect(await host.admin.verticalServing(staff, slug)).toMatchObject({ ref: second.ref, versionId: second.versionId });

      // The install on major 1 now runs a version whose stores the erasure did not judge: refused, key kept.
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, onOne.s, onOne.subject, redacted, readOne), 'precondition_failed');
      await expectRefusal(host.admin.shredSubject(staff, t1, onOne.s, onOne.subject, readOne), 'precondition_failed');
      expect(await onOne.opened()).toEqual(['private']);
      expect(await host.admin.scopeErasureEpoch(staff, t1, onOne.s)).toBe(0);
      // A retry reads the released version and converges.
      expect((await host.admin.finalizeSubjectShred(staff, t1, onOne.s, onOne.subject, redacted, await fenceOf(onOne.s))).keyDestroyed)
        .toBe(true);
      expect(await onOne.opened()).toEqual([null]);

      // An install on the current major runs what it ran: the release into major 1 does not fence it.
      expect((await host.admin.finalizeSubjectShred(staff, t1, onTwo.s, onTwo.subject, redacted, readTwo)).keyDestroyed).toBe(true);
      expect(await onTwo.opened()).toEqual([null]);
      // And the current major's own path holds as before: a serve onto its script refuses the claim.
      const readTwoLater = await fenceOf(onTwoLater.s);
      const promoted = { ...second, versionId: await publish(second.ref) };
      await host.admin.setVerticalServing(staff, slug, promoted, await host.admin.verticalServing(staff, slug));
      await expectRefusal(host.admin.finalizeSubjectShred(staff, t1, onTwoLater.s, onTwoLater.subject, redacted, readTwoLater), 'precondition_failed');
      expect(await onTwoLater.opened()).toEqual(['private']);
      expect((await host.admin.finalizeSubjectShred(staff, t1, onTwoLater.s, onTwoLater.subject, redacted, await fenceOf(onTwoLater.s))).keyDestroyed)
        .toBe(true);
    });

    // #2286, L17: what the lifecycle reaches is every binding any version declared.
    it('keeps every scope-store binding a version declared, refuses a driver change at publish, and names none it cannot read', async () => {
      const slug = `bind-${ulid().toLowerCase().slice(-8)}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const publish = (scopeStores?: { binding: string; driver: string }[], raw?: string) => {
        const id = ulid();
        return host.admin.publishVersion(staff, {
          id,
          verticalSlug: slug,
          version: fixtureVersion(id),
          manifestDigest: `m-${id}`,
          permissionDigest: 'p',
          migrationDigest: 'g',
          deploymentRef: null,
          manifestJson: raw ?? JSON.stringify({
            version: '1.0.0', entry: 'index.js', compatibilityDate: '2026-07-01',
            registry: { permissions: [], roles: [], entityGrants: [] },
            digests: { manifest: 'm', permission: 'p', migration: 'g' },
            ...(scopeStores ? { scopeStores } : {}),
          }),
        }).then(() => id);
      };
      await publish([{ binding: 'GRAPH', driver: 'graph' }, { binding: 'OLD', driver: 'graph' }]);
      await publish([{ binding: 'GRAPH', driver: 'graph' }]);
      // A dropped binding is still there.
      expect(await host.admin.verticalScopeStores(staff, slug)).toEqual([
        { binding: 'GRAPH', driver: 'graph' },
        { binding: 'OLD', driver: 'graph' },
      ]);
      // A driver change is refused, and the version is not stored.
      const before = (await host.admin.listVersions(staff, slug)).length;
      await expectRefusal(publish([{ binding: 'NEW', driver: 'graph' }, { binding: 'OLD', driver: 'counter' }]), 'conflict');
      expect((await host.admin.listVersions(staff, slug)).length).toBe(before);
      // So is a version that declares one binding twice.
      await expectRefusal(publish([{ binding: 'NEW', driver: 'graph' }, { binding: 'NEW', driver: 'graph' }]), 'conflict');
      expect((await host.admin.listVersions(staff, slug)).length).toBe(before);
      // The twin: the same driver again, with a new binding beside it, is published.
      await publish([{ binding: 'OLD', driver: 'graph' }, { binding: 'NEW', driver: 'graph' }]);
      expect((await host.admin.verticalScopeStores(staff, slug)).map((s) => s.binding)).toEqual(['GRAPH', 'NEW', 'OLD']);
      // A version whose manifest cannot be read may declare a store nobody can name.
      await publish(undefined, '{nope');
      await expectRefusal(host.admin.verticalScopeStores(staff, slug), 'unavailable');
      // An unknown vertical declared none.
      expect(await host.admin.verticalScopeStores(staff, `none-${slug}`)).toEqual([]);
    });

    // #1722 (Codex #2008 r7): the admin-log record of a staff resolution of a kept copy. The
    // resolution itself runs in the vertical's store; the directory only records it, in full.
    it('records a kept-copy resolution in the admin log, before and after, and refuses an unknown scope', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'demo' });
      await host.admin.recordKeptCopyResolution(staff, t1, s, {
        action: 'restore-forward',
        script: 'demo-v1',
        liveScript: 'demo-v2',
        keptAt: '2026-10-03T12:00:00.000Z',
        revisionBefore: '41',
        revisionAfter: '7',
      });
      const [row] = await host.admin.auditLog(staff, { action: 'resolveKeptCopy', scopeId: s });
      expect(row).toMatchObject({
        actor: staff,
        action: 'resolveKeptCopy',
        before: { script: 'demo-v1', keptAt: '2026-10-03T12:00:00.000Z', revision: '41' },
        after: { action: 'restore-forward', liveScript: 'demo-v2', revision: '7' },
      });
      // A copy that was not marked as kept: with what was there, counted.
      const tables = [{ name: 'books', rows: 2 }];
      await host.admin.recordKeptCopyResolution(staff, t1, s, {
        action: 'discard', script: 'demo-v1', liveScript: 'demo-v2', keptAt: null, revisionBefore: '3', revisionAfter: null, tables, signInRecords: 6, outcome: 'started',
      });
      const rows = await host.admin.auditLog(staff, { action: 'resolveKeptCopy', scopeId: s });
      expect(rows.filter((r) => (r.before as { tables?: unknown }).tables)).toMatchObject([{ before: { tables, signInRecords: 6 }, after: { action: 'discard', outcome: 'started' } }]);
      const other = scopeId.parse(ulid());
      await expect(
        host.admin.recordKeptCopyResolution(staff, t1, other, {
          action: 'discard',
          script: 'demo-v1',
          liveScript: null,
          keptAt: '2026-10-03T12:00:00.000Z',
          revisionBefore: null,
          revisionAfter: null,
        }),
      ).rejects.toThrow(/unknown scope/);
      expect(await host.admin.auditLog(staff, { action: 'resolveKeptCopy', scopeId: other })).toEqual([]);
    });

    it('publishes a version as pending, and refuses to bind it until admitted', async () => {
      const versionId = ulid();
      await host.admin.registerVertical(staff, {
        slug: 'callout',
        name: 'Callout',
        source: 'builtin',
      });
      await host.admin.publishVersion(staff, {
        id: versionId,
        verticalSlug: 'callout',
        version: '1.0.0',
        manifestDigest: 'm1',
        permissionDigest: 'p1',
        migrationDigest: 'g1',
        deploymentRef: null,
      });

      const [published] = await host.admin.listVersions(staff, 'callout');
      expect(published?.admission).toBe('pending');

      // The refusal the registry exists for. Without it "a push lands pending" is
      // a convention, and D-30's lockstep-upgrade argument is that conventions are
      // what we cannot afford here.
      await expectRefusal(host.admin.bindScopeVersion(staff, t1, s1, versionId), 'conflict');

      await host.admin.admitVersion(staff, versionId);
      await host.admin.bindScopeVersion(staff, t1, s1, versionId);

      const scope = await host.admin.getScopeRecord(staff, t1, s1);
      expect(scope?.verticalVersionId).toBe(versionId);
      // The slug is denormalized alongside, so the console and the audit target
      // keep reading a label that survives the version being superseded.
      expect(scope?.vertical).toBe('callout');
    });

    it('round-trips a version\'s push origin, and an untagged push reads as null', async () => {
      await host.admin.registerVertical(staff, {
        slug: 'provenanced',
        name: 'Provenanced',
        source: 'cli',
        ownerTenant: t1,
      });
      const fromCi = ulid();
      await host.admin.publishVersion(staff, {
        id: fromCi, verticalSlug: 'provenanced', version: '1.0.0',
        manifestDigest: 'm1', permissionDigest: 'p1', migrationDigest: 'g1', deploymentRef: null,
        origin: { source: 'git', gitRepo: 'acme/provenanced', gitCommit: 'abc123', gitRef: 'main' },
      });
      // An old CLI sends no origin — the version must still publish, and read back null.
      const untagged = ulid();
      await host.admin.publishVersion(staff, {
        id: untagged, verticalSlug: 'provenanced', version: '1.0.1',
        manifestDigest: 'm2', permissionDigest: 'p2', migrationDigest: 'g2', deploymentRef: null,
      });

      const versions = await host.admin.listVersions(staff, 'provenanced');
      const ci = versions.find((v) => v.id === fromCi);
      expect(ci?.origin).toEqual({ source: 'git', gitRepo: 'acme/provenanced', gitCommit: 'abc123', gitRef: 'main' });
      expect(versions.find((v) => v.id === untagged)?.origin ?? null).toBeNull();
      // The single-version read carries it too — the dashboard's per-app tab reads this path.
      expect((await host.admin.getVersion(staff, fromCi))?.origin?.source).toBe('git');
    });

    it('admits a PENDING version onto a preview fork — but still refuses it on a serving scope (#509 (d))', async () => {
      // Admission gates code reaching an INSTALL. A preview is a fork of the builder's own
      // scope at a non-canonical URL, serving no install, so it may run not-yet-admitted PR
      // code — the same own-tenant blast radius a private vertical self-admits under, and what
      // lets a LISTED vertical's builder keep previewing their own new code.
      const pending = ulid();
      await host.admin.registerVertical(staff, { slug: 'previewable', name: 'Previewable', source: 'cli', ownerTenant: t1 });
      // LISTED, so the version does NOT self-admit (the private self-admit rule is what makes
      // a private preview already work; the carve-out is what a listed vertical needs).
      await host.admin.setVerticalListed(staff, 'previewable', true);
      await host.admin.publishVersion(staff, {
        id: pending, verticalSlug: 'previewable', version: '2.0.0',
        manifestDigest: 'm2', permissionDigest: 'p2', migrationDigest: 'g2', deploymentRef: null,
      });
      const [v] = await host.admin.listVersions(staff, 'previewable');
      expect(v?.admission).toBe('pending');

      const preview = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t1, scopeId: preview, kind: 'preview', vertical: 'previewable',
        forkedFrom: s1, forkedAt: new Date().toISOString(),
      });
      await host.admin.activateScope(staff, t1, preview);

      // The fork accepts the pending version…
      await host.admin.bindScopeVersion(staff, t1, preview, pending);
      expect((await host.admin.getScopeRecord(staff, t1, preview))?.verticalVersionId).toBe(pending);
      // …while a normal (serving) scope keeps the refusal the registry exists for.
      await expectRefusal(host.admin.bindScopeVersion(staff, t1, s1, pending), 'conflict');
    });

    it('routes a PREVIEW to its bound version, not the vertical serving script (#527)', async () => {
      // The bug: a preview forks into — and binds — a specific (usually not-yet-serving)
      // version, and its data is restored into THAT version's per-version dispatch script.
      // But every scope inherited the vertical's stable `serving_ref` at provision (#286),
      // and routing is `COALESCE(s.serving_ref, vv.deployment_ref)` — so the preview
      // resolved to the PROD serving script (prod code, a fresh/empty DO there) instead of
      // the version it just bound, while reporting success. A preview must route by its
      // bound version; an INSTALL still follows the serving script.
      const slug = 'routed';
      // PRIVATE (owned, unlisted) → a published version self-admits, so the SAME version
      // binds onto a normal install scope too, letting one version assert both outcomes.
      await host.admin.registerVertical(staff, { slug, name: 'Routed', source: 'cli', ownerTenant: t1 });
      const versionId = ulid();
      await host.admin.publishVersion(staff, {
        id: versionId, verticalSlug: slug, version: '1.0.0',
        manifestDigest: 'm1', permissionDigest: 'p1', migrationDigest: 'g1',
        deploymentRef: 'per-version-script',
      });
      // The vertical serves in place off a DIFFERENT, stable script (a promoted prod build).
      await host.admin.setVerticalServing(staff, slug, {
        ref: 'stable-serving-script', versionId, doClasses: [], migrationTag: 'g1',
      });

      // An INSTALL scope is born ON the serving script and routes there (#286 — unchanged).
      const install = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: install, vertical: slug });
      await host.admin.activateScope(staff, t1, install);
      expect((await host.admin.getScopeRecord(staff, t1, install))?.servingRef).toBe('stable-serving-script');
      await host.admin.bindScopeVersion(staff, t1, install, versionId);
      await host.admin.bindHostname(staff, {
        hostname: 'install.example.com', tenantId: t1, scopeId: install, surface: 'app', region: null, canonical: true,
      });
      await host.admin.setHostnameStatus(staff, 'install.example.com', 'active');
      expect((await host.admin.resolveHostname('install.example.com'))?.deploymentRef).toBe('stable-serving-script');

      // A PREVIEW of the SAME vertical does NOT inherit the serving script (its data lives
      // in the bound version's per-version script), so it routes to the PR's own code.
      const preview = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t1, scopeId: preview, kind: 'preview', vertical: slug,
        forkedFrom: install, forkedAt: new Date().toISOString(),
      });
      await host.admin.activateScope(staff, t1, preview);
      expect((await host.admin.getScopeRecord(staff, t1, preview))?.servingRef).toBeUndefined();
      await host.admin.bindScopeVersion(staff, t1, preview, versionId);
      await host.admin.bindHostname(staff, {
        hostname: 'preview.example.com', tenantId: t1, scopeId: preview, surface: 'app', region: null, canonical: true,
      });
      await host.admin.setHostnameStatus(staff, 'preview.example.com', 'active');
      expect((await host.admin.resolveHostname('preview.example.com'))?.deploymentRef).toBe('per-version-script');
    });

    it('resolves the outbound surface of the code the dispatch RUNS, not the scope pointer (#303)', async () => {
      // The policy must follow the BUNDLE. An install runs the vertical's serving script,
      // which carries the SERVING version's code — so mid-promote, when the scope is still
      // bound to the old version, reading the bound version's list would enforce a
      // different version's policy than the code actually executing. A preview runs its
      // own per-version script, so it reads the bound version's list.
      const slug = 'egressy';
      await host.admin.registerVertical(staff, { slug, name: 'Egressy', source: 'cli', ownerTenant: t1 });
      const bound = ulid();
      const serving = ulid();
      await host.admin.publishVersion(staff, {
        id: bound, verticalSlug: slug, version: '1.0.0',
        manifestDigest: 'm1', permissionDigest: 'p1', migrationDigest: 'g1',
        deploymentRef: 'per-version-script',
        manifestJson: JSON.stringify({ outbound: ['api.bound.example'] }),
      });
      await host.admin.publishVersion(staff, {
        id: serving, verticalSlug: slug, version: '2.0.0',
        manifestDigest: 'm2', permissionDigest: 'p2', migrationDigest: 'g2',
        deploymentRef: 'serving-script',
        // D-86: the public read rides with the outbound hosts, from the same version.
        manifestJson: JSON.stringify({ outbound: ['api.serving.example', '*.cdn.example'], publicRead: { maxBytes: 2048 } }),
      });
      await host.admin.setVerticalServing(staff, slug, {
        ref: 'serving-script', versionId: serving, doClasses: [], migrationTag: 'g1',
      });

      // The install sits on the serving script but is BOUND to the older version — the
      // exact skew the join has to get right.
      const install = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: install, vertical: slug });
      await host.admin.activateScope(staff, t1, install);
      await host.admin.bindScopeVersion(staff, t1, install, bound);
      await host.admin.bindHostname(staff, {
        hostname: 'egress-install.example.com', tenantId: t1, scopeId: install, surface: 'app', region: null, canonical: true,
      });
      await host.admin.setHostnameStatus(staff, 'egress-install.example.com', 'active');
      expect(await host.admin.resolveHostname('egress-install.example.com')).toMatchObject({
        outboundHosts: ['api.serving.example', '*.cdn.example'],
        publicRead: { maxBytes: 2048 },
      });

      // The preview runs the bound version's own script, so it gets that version's list.
      const preview = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t1, scopeId: preview, kind: 'preview', vertical: slug,
        forkedFrom: install, forkedAt: new Date().toISOString(),
      });
      await host.admin.activateScope(staff, t1, preview);
      await host.admin.bindScopeVersion(staff, t1, preview, bound);
      await host.admin.bindHostname(staff, {
        hostname: 'egress-preview.example.com', tenantId: t1, scopeId: preview, surface: 'app', region: null, canonical: true,
      });
      await host.admin.setHostnameStatus(staff, 'egress-preview.example.com', 'active');
      expect(await host.admin.resolveHostname('egress-preview.example.com')).toMatchObject({
        outboundHosts: ['api.bound.example'],
        publicRead: null,
      });
    });

    it('resolves outboundHosts = null for a version pushed before the declaration existed (#303)', async () => {
      // Unenforced, not deny-all: a pre-#303 manifest (no `outbound` key at all, and the
      // pre-#286 case of no manifest json) must route with a null policy so the egress
      // worker meters it and passes it through. Least privilege arrives version by
      // version, never as a fleet outage.
      const slug = 'legacy-egress';
      await host.admin.registerVertical(staff, { slug, name: 'Legacy', source: 'cli', ownerTenant: t1 });
      const legacy = ulid();
      await host.admin.publishVersion(staff, {
        id: legacy, verticalSlug: slug, version: '1.0.0',
        manifestDigest: 'm1', permissionDigest: 'p1', migrationDigest: 'g1',
        deploymentRef: 'legacy-script',
        manifestJson: JSON.stringify({ entry: 'worker.js' }), // a real manifest, no `outbound`
      });
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: slug });
      await host.admin.activateScope(staff, t1, s);
      await host.admin.bindScopeVersion(staff, t1, s, legacy);
      await host.admin.bindHostname(staff, {
        hostname: 'legacy-egress.example.com', tenantId: t1, scopeId: s, surface: 'app', region: null, canonical: true,
      });
      await host.admin.setHostnameStatus(staff, 'legacy-egress.example.com', 'active');
      expect((await host.admin.resolveHostname('legacy-egress.example.com'))?.outboundHosts).toBeNull();
    });

    it('records the owning tenant and fixes it at first push (claim-on-first-push)', async () => {
      // builder-plane.md Phase 1b: a vertical is owned by a TENANT (null = platform).
      // 'callout' above was registered platform-owned; a builder-pushed one carries
      // its pushing tenant, and that ownership is queryable off the registry row.
      // (The <tenant>/<name> slug prefix that keeps builder slugs globally unique is
      // constructed at push time in a later phase; ownership is the column here.)
      await host.admin.registerVertical(staff, {
        slug: 'helpdesk',
        name: 'Helpdesk',
        source: 'cli',
        ownerTenant: t2,
      });
      const listed = await host.admin.listVerticals(staff);
      expect(listed.find((v) => v.slug === 'callout')?.ownerTenant).toBeNull();
      expect(listed.find((v) => v.slug === 'helpdesk')?.ownerTenant).toBe(t2);

      // Idempotent when nothing changed — same push, same owner.
      await host.admin.registerVertical(staff, {
        slug: 'helpdesk',
        name: 'Helpdesk',
        source: 'cli',
        ownerTenant: t2,
      });

      // A slug's owner is fixed at first push: a different owner (or claiming a
      // platform vertical) is refused, naming both owners. The message is asserted beside
      // the code only for WHICH owner it names; the code is the contract.
      await expectRefusal(
        host.admin.registerVertical(staff, {
          slug: 'helpdesk',
          name: 'Helpdesk',
          source: 'cli',
          ownerTenant: t1,
        }),
        'conflict',
        /owned by/,
      );
      await expectRefusal(
        host.admin.registerVertical(staff, {
          slug: 'callout',
          name: 'Callout',
          source: 'builtin',
          ownerTenant: t2,
        }),
        'conflict',
        /owned by the platform/,
      );
    });

    it('carries registry-driven install metadata (marketplace-publish.md §3) and refreshes it', async () => {
      // ownerGrants/entitlements/provides/requires ride the registry (one install_spec JSON
      // column) so the dashboard installs a vertical without a hardcoded catalog entry.
      await host.admin.registerVertical(staff, {
        slug: 'authy',
        name: 'Authy',
        source: 'cli',
        ownerTenant: t2,
        entitlements: ['authy'],
        ownerGrants: ['content:admin'],
        provides: ['oidc-issuer'],
      });
      const first = (await host.admin.listVerticals(staff)).find((v) => v.slug === 'authy');
      expect(first?.entitlements).toEqual(['authy']);
      expect(first?.ownerGrants).toEqual(['content:admin']);
      expect(first?.provides).toEqual(['oidc-issuer']);
      expect(first?.requires).toBeUndefined();

      // Like envSpec, install metadata evolves with the manifest: an otherwise-identical
      // re-registration refreshes it rather than conflicting.
      await host.admin.registerVertical(staff, {
        slug: 'authy',
        name: 'Authy',
        source: 'cli',
        ownerTenant: t2,
        entitlements: ['authy'],
        ownerGrants: ['content:admin', 'content:publish'],
        requires: ['oidc-issuer'],
      });
      const second = (await host.admin.listVerticals(staff)).find((v) => v.slug === 'authy');
      expect(second?.ownerGrants).toEqual(['content:admin', 'content:publish']);
      expect(second?.requires).toEqual(['oidc-issuer']);
      expect(second?.provides).toBeUndefined(); // dropped on refresh — the blob is replaced whole
    });

    it('publishes/unpublishes a vertical to the marketplace (setVerticalListed), preserved across re-push', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      await host.admin.registerVertical(staff, { slug: 'listtest', name: 'ListTest', source: 'cli', ownerTenant: t2 });
      expect((await at('listtest'))?.listed).toBe(false); // private on push

      await host.admin.setVerticalListed(staff, 'listtest', true);
      expect((await at('listtest'))?.listed).toBe(true); // published

      // The invariant: a re-push does NOT unpublish it — `listed` is its own column, untouched
      // by the register refresh (publish is a distinct action from push).
      await host.admin.registerVertical(staff, { slug: 'listtest', name: 'ListTest', source: 'cli', ownerTenant: t2 });
      expect((await at('listtest'))?.listed).toBe(true);

      await host.admin.setVerticalListed(staff, 'listtest', true); // idempotent
      await host.admin.setVerticalListed(staff, 'listtest', false);
      expect((await at('listtest'))?.listed).toBe(false); // unpublished

      // A builder's publish REQUEST is recorded, and RESOLVED (cleared) by the staff listing.
      await host.admin.requestPublish(staff, 'listtest');
      expect((await at('listtest'))?.publishRequestedAt).toBeTruthy();
      await host.admin.setVerticalListed(staff, 'listtest', true);
      expect((await at('listtest'))?.publishRequestedAt).toBeUndefined(); // cleared on review

      await expectRefusal(host.admin.setVerticalListed(staff, 'no-such-vertical', true), 'not_found');
      await expectRefusal(host.admin.requestPublish(staff, 'no-such-vertical'), 'not_found');
    });

    it('blocks new installs (setVerticalInstallsBlocked) — a provisioning gate, not a delete', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      await host.admin.registerVertical(staff, { slug: 'blocktest', name: 'BlockTest', source: 'cli', ownerTenant: t2 });
      expect((await at('blocktest'))?.installsBlocked).toBe(false); // installable on push

      await host.admin.setVerticalInstallsBlocked(staff, 'blocktest', true);
      expect((await at('blocktest'))?.installsBlocked).toBe(true);
      await host.admin.setVerticalInstallsBlocked(staff, 'blocktest', true); // idempotent

      // Orthogonal to `listed` — blocking is not unpublishing.
      expect((await at('blocktest'))?.listed).toBe(false);

      await host.admin.setVerticalInstallsBlocked(staff, 'blocktest', false);
      expect((await at('blocktest'))?.installsBlocked).toBe(false);

      await expectRefusal(host.admin.setVerticalInstallsBlocked(staff, 'no-such-vertical', true), 'not_found');
    });

    it('grants the tenant-provisioner capability (setVerticalTenantProvisioner) — a staff grant a re-push cannot touch', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      await host.admin.registerVertical(staff, { slug: 'managertest', name: 'ManagerTest', source: 'cli', ownerTenant: t2 });
      expect((await at('managertest'))?.tenantProvisioner).toBe(false); // never granted by push

      await host.admin.setVerticalTenantProvisioner(staff, 'managertest', true);
      expect((await at('managertest'))?.tenantProvisioner).toBe(true);
      await host.admin.setVerticalTenantProvisioner(staff, 'managertest', true); // idempotent

      // The invariant that makes this a GRANT: a re-push refresh must not reset (or set) it —
      // pushing new code is never how a vertical acquires or keeps platform authority.
      await host.admin.registerVertical(staff, { slug: 'managertest', name: 'ManagerTest', source: 'cli', ownerTenant: t2 });
      expect((await at('managertest'))?.tenantProvisioner).toBe(true);

      await host.admin.setVerticalTenantProvisioner(staff, 'managertest', false);
      expect((await at('managertest'))?.tenantProvisioner).toBe(false);

      await expectRefusal(host.admin.setVerticalTenantProvisioner(staff, 'no-such-vertical', true), 'not_found');
    });

    it('carries the declared provisioner intent (#455) — a refreshable request, orthogonal to the grant', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      // The declaration rides the install spec: a request the console reviews, never a grant.
      await host.admin.registerVertical(staff, {
        slug: 'declaring-manager',
        name: 'Declaring Manager',
        source: 'cli',
        ownerTenant: t2,
        provisions: ['managed-product'],
      });
      const declared = await at('declaring-manager');
      expect(declared?.provisions).toEqual(['managed-product']);
      expect(declared?.tenantProvisioner).toBe(false); // declaring is asking, not having

      // Unlike the grant, the declaration EVOLVES with the manifest: a re-push refreshes
      // it (it confers nothing), while the staff grant is untouched either way.
      await host.admin.setVerticalTenantProvisioner(staff, 'declaring-manager', true);
      await host.admin.registerVertical(staff, {
        slug: 'declaring-manager',
        name: 'Declaring Manager',
        source: 'cli',
        ownerTenant: t2,
        provisions: ['managed-product', 'other-product'],
      });
      const repushed = await at('declaring-manager');
      expect(repushed?.provisions).toEqual(['managed-product', 'other-product']);
      expect(repushed?.tenantProvisioner).toBe(true); // the grant survives the refresh
    });

    it('grants the email-sender capability (setVerticalEmailSender) — a staff grant a re-push cannot touch (#303)', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      // The declared request rides the install spec: asking to send mail, never a grant.
      await host.admin.registerVertical(staff, {
        slug: 'mailer',
        name: 'Mailer',
        source: 'cli',
        ownerTenant: t2,
        sendsEmail: true,
      });
      const declared = await at('mailer');
      expect(declared?.sendsEmail).toBe(true);
      expect(declared?.emailSender).toBe(false); // declaring is asking, not having

      await host.admin.setVerticalEmailSender(staff, 'mailer', true);
      expect((await at('mailer'))?.emailSender).toBe(true);
      await host.admin.setVerticalEmailSender(staff, 'mailer', true); // idempotent

      // The GRANT invariant: a re-push refresh must not reset (or set) it — outbound
      // authority is never acquired or kept by pushing new code.
      await host.admin.registerVertical(staff, { slug: 'mailer', name: 'Mailer', source: 'cli', ownerTenant: t2, sendsEmail: true });
      expect((await at('mailer'))?.emailSender).toBe(true);

      await host.admin.setVerticalEmailSender(staff, 'mailer', false);
      expect((await at('mailer'))?.emailSender).toBe(false);

      await expectRefusal(host.admin.setVerticalEmailSender(staff, 'no-such-vertical', true), 'not_found');
    });

    it('stores an app’s trace rates (setVerticalTraceSampling) — the owner’s setting, which a re-push leaves (#3358)', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      await host.admin.registerVertical(staff, { slug: 'traced', name: 'Traced', source: 'cli', ownerTenant: t2 });
      expect(await at('traced')).toMatchObject({ traceSampling: 0, previewTraceSampling: 0 });

      await host.admin.setVerticalTraceSampling(staff, 'traced', { serving: 0.05, previews: 1 });
      await host.admin.registerVertical(staff, { slug: 'traced', name: 'Traced', source: 'cli', ownerTenant: t2 });
      expect(await at('traced')).toMatchObject({ traceSampling: 0.05, previewTraceSampling: 1 });

      await expectRefusal(host.admin.setVerticalTraceSampling(staff, 'traced', { serving: 1.5, previews: 0 }), 'validation_failed');
      await expectRefusal(host.admin.setVerticalTraceSampling(staff, 'no-such-vertical', { serving: 0, previews: 0 }), 'not_found');
    });

    it('deletes a vertical — refused while a scope is bound, total once nothing is', async () => {
      // 'callout' still backs s1 (bound above): the refusal that stops a delete from
      // stranding a live scope's version pin and routing. Pinned by the CODE (#113
      // phase 5) — the sentence is free to change, the 409 is not.
      await expectRefusal(host.admin.deleteVertical(staff, 'callout'), 'conflict');
      expect((await host.admin.listVerticals(staff)).some((v) => v.slug === 'callout')).toBe(true);

      // A vertical nothing is bound to deletes totally: row, versions, channels.
      const versionId = ulid();
      await host.admin.registerVertical(staff, { slug: 'deletable', name: 'Deletable', source: 'cli', ownerTenant: t2 });
      await host.admin.publishVersion(staff, {
        id: versionId,
        verticalSlug: 'deletable',
        version: '0.0.1',
        manifestDigest: 'm',
        permissionDigest: 'p',
        migrationDigest: 'g',
        deploymentRef: null,
      });
      await host.admin.admitVersion(staff, versionId);
      await host.admin.promoteVersion(staff, 'deletable', 'prod', versionId);

      await host.admin.deleteVertical(staff, 'deletable');
      expect((await host.admin.listVerticals(staff)).some((v) => v.slug === 'deletable')).toBe(false);
      expect(await host.admin.listVersions(staff, 'deletable')).toEqual([]);
      expect(await host.admin.listChannels(staff, 'deletable')).toEqual([]);

      // The slug is claimable again — a delete is a real removal, not a tombstone.
      await host.admin.registerVertical(staff, { slug: 'deletable', name: 'Deletable', source: 'cli', ownerTenant: t2 });
      expect(await host.admin.listVersions(staff, 'deletable')).toEqual([]); // no resurrected versions
      await host.admin.deleteVertical(staff, 'deletable');

      await expectRefusal(host.admin.deleteVertical(staff, 'no-such-vertical'), 'not_found');
    });

    it('gives each script name to one slug for good, deleted apps included', async () => {
      // `acme-co/shop` and `acme/co-shop` both deploy as `acme-co-shop`; the second is refused in
      // words that name neither the slug holding the name nor its owner.
      await host.admin.registerVertical(staff, { slug: 'acme-co/shop', name: 'Shop', source: 'cli', ownerTenant: t1 });
      const taken = host.admin.registerVertical(staff, { slug: 'acme/co-shop', name: 'Shop', source: 'cli', ownerTenant: t2 });
      await expectRefusal(taken, 'conflict');
      const said = await taken.catch((e: unknown) => String(e));
      expect(said).toContain("app slug 'acme/co-shop' is not available");
      expect(said).not.toContain('acme-co/shop');
      expect(said).not.toContain(t1);
      // One's stable script is the other's jurisdictional script.
      await expectRefusal(host.admin.registerVertical(staff, { slug: 'acme-co/shop-eu', name: 'Shop', source: 'cli', ownerTenant: t1 }), 'conflict');

      // A deleted app's scripts can outlive its row, so the name stays its slug's.
      await host.admin.deleteVertical(staff, 'acme-co/shop');
      await expectRefusal(host.admin.registerVertical(staff, { slug: 'acme/co-shop', name: 'Shop', source: 'cli', ownerTenant: t2 }), 'conflict');
      expect((await host.admin.listVerticals(staff)).some((v) => v.slug === 'acme/co-shop')).toBe(false);
      // The slug itself may come back.
      await host.admin.registerVertical(staff, { slug: 'acme-co/shop', name: 'Shop', source: 'cli', ownerTenant: t1 });
      await host.admin.deleteVertical(staff, 'acme-co/shop');
    });

    it('refuses the serving-state read and write for a vertical that does not exist', async () => {
      await expectRefusal(host.admin.verticalServing(staff, 'no-such-vertical'), 'not_found');
      await expectRefusal(
        host.admin.setVerticalServing(staff, 'no-such-vertical', {
          ref: 'serving-script', versionId: ulid(), doClasses: [], migrationTag: 'g1',
        }),
        'not_found',
      );
    });

    it('refuses every registry verb that addresses a version which does not exist (#113 phase 5)', async () => {
      // The five `unknown version …` throw sites, one per verb, on both adapters. Nothing
      // asserted them before this case: each was a bare `Error` whose 404 came from a
      // `/unknown version /` regex in the control plane, so a reword — or a regression to
      // `new Error` — changed the status with no test to notice. The code is the contract
      // now, and it is pinned here rather than in the transport.
      //
      // The id is well-formed and simply names nothing, which is what separates this from
      // a parse failure: `not_found`, never `validation_failed`.
      const ghost = ulid();
      await expectRefusal(host.admin.admitVersion(staff, ghost), 'not_found');
      await expectRefusal(host.admin.rejectVersion(staff, ghost, 'no such version'), 'not_found');
      await expectRefusal(host.admin.promoteVersion(staff, 'callout', 'prod', ghost), 'not_found');
      await expectRefusal(host.admin.bindScopeVersion(staff, t1, s1, ghost), 'not_found');
      await expectRefusal(host.admin.versionManifest(staff, 'callout', ghost), 'not_found');
      await expectRefusal(host.admin.versionMigrations(staff, 'callout', ghost), 'not_found');

      // versionManifest refuses on the PAIR — `!v || v.vertical_slug !== verticalSlug` —
      // so the absent id above only exercises HALF its guard. A version that really
      // exists, under a DIFFERENT vertical, must read as absent too: asking for it under
      // someone else's slug is not a way in. Without this second call an implementation
      // that dropped the ownership check would still pass the case, which is the same
      // shape of hole this whole change exists to close.
      await host.admin.registerVertical(staff, {
        slug: 'otherowner',
        name: 'OtherOwner',
        source: 'cli',
        ownerTenant: t1,
      });
      const elsewhere = ulid();
      await host.admin.publishVersion(staff, {
        id: elsewhere,
        verticalSlug: 'otherowner',
        version: '1.0.0',
        manifestDigest: 'm-other',
        permissionDigest: 'p-other',
        migrationDigest: 'g-other',
        deploymentRef: null,
      });
      // It resolves under its OWN vertical — so the refusal below is the pair check
      // firing, not the version failing to exist.
      await host.admin.versionManifest(staff, 'otherowner', elsewhere);
      await expectRefusal(host.admin.versionManifest(staff, 'callout', elsewhere), 'not_found');
      // The migrations read refuses on the same pair: a version's SQL describes its schema.
      await host.admin.versionMigrations(staff, 'otherowner', elsewhere);
      await expectRefusal(host.admin.versionMigrations(staff, 'callout', elsewhere), 'not_found');
    });

    it('stores a version\'s SQL migrations apart from its manifest, and never reads absent as none (#1764)', async () => {
      await host.admin.registerVertical(staff, { slug: 'migrationsapart', name: 'Apart', source: 'builtin' });
      const base = {
        version: '1.0.0',
        entry: 'index.js',
        registry: { permissions: [], roles: [], entityGrants: [] },
        digests: { manifest: 'm', permission: 'p', migration: 'g' },
      };
      const publish = async (manifest: Record<string, unknown> | string) => {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: 'migrationsapart', version: fixtureVersion(id), manifestDigest: 'm',
          permissionDigest: 'p', deploymentRef: null,
          // #2339: a set it carries is hashed as the host derives it; the others store none to check.
          migrationDigest: typeof manifest === 'string' || !Array.isArray(manifest.migrations) ? 'g' : await derivedDigestOf(manifest),
          manifestJson: typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
        });
        return id;
      };
      const migrations = [
        { moduleId: 'engine-workorder', version: '0001-init', sql: 'CREATE TABLE a (id TEXT);' },
        { moduleId: 'helpdesk', version: '0001-init', sql: 'CREATE TABLE b (id TEXT);' },
        { moduleId: 'helpdesk', version: '0002-more', sql: 'ALTER TABLE b ADD COLUMN c TEXT;' },
      ];

      // Carried: every migration, in the order the host runs them, and a manifest without them.
      const carried = await publish({ ...base, migrations });
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', carried)).toEqual(migrations);
      const manifest = JSON.parse((await host.admin.versionManifest(staff, 'migrationsapart', carried))!);
      expect(manifest).not.toHaveProperty('migrations');
      expect(manifest).toEqual(base);

      // `[]` is a version whose modules ship none; an absent field is one that cannot say.
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', await publish({ ...base, migrations: [] }))).toEqual([]);
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', await publish(base))).toBeNull();

      // Over the push's caps, or not shaped like migrations: dropped, and read as not available.
      // `/deploy` refuses such a set before the upload; this is the cap on whatever else reaches
      // `publishVersion` (the raw `POST …/versions`, #1765), and the publish still succeeds.
      const overCap = await publish({
        ...base,
        migrations: [{ moduleId: 'helpdesk', version: '0001', sql: 'x'.repeat(512 * 1024 + 1) }],
      });
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', overCap)).toBeNull();
      expect(JSON.parse((await host.admin.versionManifest(staff, 'migrationsapart', overCap))!)).not.toHaveProperty('migrations');
      const malformed = await publish({ ...base, migrations: 'nope' });
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', malformed)).toBeNull();

      // A manifest that is not JSON, or none at all: stored as it came, with no SQL to show.
      const junk = await publish('not json');
      expect(await host.admin.versionManifest(staff, 'migrationsapart', junk)).toBe('not json');
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', junk)).toBeNull();

      // #2322: each migration's declared moves and discards are stored beside its SQL and read
      // back as published, whatever digest the publisher claimed; one declaring none has neither.
      const declared = [
        { ...migrations[0]!, moves: { legacy_a: 'a' } },
        { ...migrations[1]! },
        { ...migrations[2]!, discards: { 'b.c': 'replaced by d; see "0003"' } },
      ];
      const withDeclarations = await publish({ ...base, migrations: declared });
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', withDeclarations)).toEqual(declared);
      // A declaration the push boundary refuses (a discard with no reason) carries no SQL at all.
      const reasonless = await publish({ ...base, migrations: [{ ...migrations[0]!, discards: { a: '' } }] });
      expect(await host.admin.versionMigrations(staff, 'migrationsapart', reasonless)).toBeNull();
    });

    it("derives a version's migration digest from what it stores, and refuses a publish whose digest is not that (#2339)", async () => {
      const slug = `acme/digest-${ulid().slice(-8).toLowerCase()}`;
      await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
      const A = [{ moduleId: 'helpdesk', version: '0001-init', sql: 'CREATE TABLE a (id TEXT);' }];
      const B = [...A, { moduleId: 'helpdesk', version: '0002-drop', sql: 'DROP TABLE a;' }];
      const declaredA = [{ ...A[0]!, discards: { 'a.id': 'nothing reads it' } }];
      const publish = async (migrationDigest: string, migrations?: unknown[], doClasses?: string[]) => {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: 'm', permissionDigest: 'p',
          migrationDigest, deploymentRef: null,
          ...(migrations ? { manifestJson: JSON.stringify({ migrations, ...(doClasses ? { doClasses } : {}) }) } : {}),
        });
        return id;
      };
      const digestOfA = await derivedDigestOf({ migrations: A });
      const a = await publish(digestOfA, A);
      expect((await host.admin.getVersion(staff, a, slug))?.migrationDigest).toBe(digestOfA);

      // The base's digest over other SQL, over the same SQL with a declared loss added, or over other
      // store classes: refused, and nothing is stored.
      for (const [migrations, doClasses] of [[B, undefined], [declaredA, undefined], [A, ['OtherDO']]] as const) {
        const before = (await host.admin.listVersions(staff, slug)).length;
        await expectRefusal(publish(digestOfA, [...migrations], doClasses ? [...doClasses] : undefined), 'validation_failed', /is not the digest of the migrations it carries/);
        expect(await host.admin.listVersions(staff, slug)).toHaveLength(before);
      }

      // Its positive twin: the digest B's own migrations give is stored, and a promote over A asks.
      const b = await publish(await derivedDigestOf({ migrations: B }), B);
      await host.admin.admitVersion(staff, a);
      await host.admin.admitVersion(staff, b);
      await host.admin.promoteVersion(staff, slug, 'prod', a);
      await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', b), 'conflict', /changes migrations/);

      // A version that stores none cannot be checked: never refused, and it equals no other version.
      const bare = await publish(digestOfA);
      expect((await host.admin.getVersion(staff, bare, slug))?.migrationDigest).toBe(unheldMigrationDigest(bare));
      // The admin log records the digest the registry holds, not the one the push sent; so does a held one's.
      const published = async (id: string) =>
        ((await host.admin.auditLog(staff, {})).find((e) => e.action === 'publishVersion' && (e.after as { id?: string } | null)?.id === id)
          ?.after as { migrationDigest?: string } | undefined)?.migrationDigest;
      expect(await published(bare)).toBe(unheldMigrationDigest(bare));
      expect(await published(a)).toBe(digestOfA);
      await host.admin.admitVersion(staff, bare);
      await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', bare), 'conflict', /holds no migrations the platform can compare/);
    });

    it('an archived scope blocks the delete naming the reap step; a reaped tombstone never blocks', async () => {
      // A deleted app leaves an `archived` row (restorable via unarchive), then a
      // `reaped` tombstone (terminal). The first still pins the registry — a restore
      // would need the version pin — but the refusal must name reap/restore, not
      // "delete": the app itself is already gone. The tombstone must never pin it,
      // or a vertical that ever had an install becomes permanently undeletable.
      const sRet = scopeId.parse(ulid());
      await host.admin.registerVertical(staff, { slug: 'retirable', name: 'Retirable', source: 'cli', ownerTenant: t2 });
      await host.provisionScope(staff, { tenantId: t2, scopeId: sRet, jurisdiction: 'eu', vertical: 'retirable' });
      // Both halves are `conflict` and the sentence is what tells them apart, so both are
      // asserted (#113 phase 5). The CODE is what the transport renders the 409 from —
      // the archived half reached the control plane as a generic 500 until these throws
      // were typed, because the pattern row that carried the live one read
      // `/still backs \d+ scope\(s\)/` and the word `archived` sits in the middle of it.
      await expectRefusal(
        host.admin.deleteVertical(staff, 'retirable'),
        'conflict',
        /still backs 1 scope\(s\) — delete or rebind/,
      );

      await host.admin.archiveScope(staff, t2, sRet);
      await expectRefusal(
        host.admin.deleteVertical(staff, 'retirable'),
        'conflict',
        /1 archived scope\(s\) — reap or restore/,
      );

      await host.admin.reapScope(staff, t2, sRet);
      await host.admin.deleteVertical(staff, 'retirable');
      expect((await host.admin.listVerticals(staff)).some((v) => v.slug === 'retirable')).toBe(false);
    });

    it('refreshes `listed` on builtin re-registration (the catalog re-seed can list a row)', async () => {
      const at = (slug: string) => host.admin.listVerticals(staff).then((vs) => vs.find((v) => v.slug === slug));
      // A builtin first registered UNLISTED (bundled but not yet deployable, or a row
      // predating the `listed` column) must become listed when the seed says so —
      // A builtin seed re-registers, and for builtins `listed` is seed metadata.
      await host.admin.registerVertical(staff, { slug: 'seeded', name: 'Seeded', source: 'builtin' });
      expect((await at('seeded'))?.listed).toBe(false);

      await host.admin.registerVertical(staff, { slug: 'seeded', name: 'Seeded', source: 'builtin', listed: true });
      expect((await at('seeded'))?.listed).toBe(true);

      // And back: flipping the seed to `connected: false` delists on the next re-seed.
      await host.admin.registerVertical(staff, { slug: 'seeded', name: 'Seeded', source: 'builtin' });
      expect((await at('seeded'))?.listed).toBe(false);
    });

    it('refuses to bind a rejected version, and rejection is terminal', async () => {
      const versionId = ulid();
      await host.admin.publishVersion(staff, {
        id: versionId,
        verticalSlug: 'callout',
        version: '1.1.0-bad',
        manifestDigest: 'm2',
        permissionDigest: 'p2',
        migrationDigest: 'g2',
        deploymentRef: null,
      });
      await host.admin.rejectVersion(staff, versionId, 'permission diff widened a role');
      await expectRefusal(host.admin.bindScopeVersion(staff, t1, s1, versionId), 'conflict');
      // Terminal: a rejected version is not resurrected, a new one is published.
      await expectRefusal(host.admin.admitVersion(staff, versionId), 'conflict');
      const rejected = (await host.admin.listVersions(staff, 'callout')).find(
        (v) => v.id === versionId,
      );
      expect(rejected?.admissionNote).toContain('widened a role');
    });

    it('refuses to reject a version that is already admitted, and leaves it admitted', async () => {
      // `conflict` (#113 phase 6): the version may already be bound, so admission is one-way
      // from here. Rejecting an admitted version is the one refusal `rejectVersion` makes.
      const versionId = ulid();
      await host.admin.publishVersion(staff, {
        id: versionId,
        verticalSlug: 'callout',
        version: '1.1.0-vouched',
        manifestDigest: 'm3',
        permissionDigest: 'p3',
        migrationDigest: 'g3',
        deploymentRef: null,
      });
      await host.admin.admitVersion(staff, versionId);
      await expectRefusal(host.admin.rejectVersion(staff, versionId, 'changed my mind'), 'conflict');
      const after = (await host.admin.listVersions(staff, 'callout')).find((v) => v.id === versionId);
      expect(after?.admission).toBe('admitted');
      expect(after?.admissionNote).toBeNull();
    });

    it('carries the digests promotion compares', async () => {
      // "Has the permission surface changed between what is in prod and what I am
      // promoting?" is a string comparison here. Today it is a person remembering
      // to look, and a checkpoint that can be skipped is not a checkpoint.
      const versions = await host.admin.listVersions(staff, 'callout');
      for (const v of versions) {
        expect(v.manifestDigest).toEqual(expect.any(String));
        expect(v.permissionDigest).toEqual(expect.any(String));
        expect(v.migrationDigest).toEqual(expect.any(String));
      }
    });

    it('refuses a version for a vertical nobody registered', async () => {
      await expectRefusal(
        host.admin.publishVersion(staff, {
          id: ulid(),
          verticalSlug: 'ghost',
          version: '1.0.0',
          manifestDigest: 'm',
          permissionDigest: 'p',
          migrationDigest: 'g',
          deploymentRef: null,
        }),
        'not_found',
      );
    });

    // -- channels and promotion-time checkpoints (#31 step 2) ----------------
    // Promotion is the moment a change reaches anyone, so it is where §4's two
    // human checkpoints belong. Today they are a merge-time convention: CI renders
    // the diffs and a human is expected to look, but nothing ties that looking to
    // the moment of exposure.

    const publish = async (version: string, digests: { perm: string; mig: string }) => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id,
        verticalSlug: 'callout',
        version,
        manifestDigest: `man-${version}`,
        permissionDigest: digests.perm,
        ...(await heldMigrations(digests.mig)),
        deploymentRef: null,
      });
      await host.admin.admitVersion(staff, id);
      return id;
    };

    /**
     * #2333: the binding a review hands out, computed as the migrations read computes it — from
     * the stored rows of the version prod points at now and of the one being promoted.
     */
    const reviewOf = async (slug: string, versionId: string, base?: string | null) => {
      const prod = base !== undefined ? base : ((await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId ?? null);
      const side = async (id: string) => ({
        ...(await host.admin.getVersion(staff, id, slug))!,
        migrations: await host.admin.versionMigrations(staff, slug, id),
        doClasses: recordedStoreClasses(await host.admin.versionManifest(staff, slug, id)),
      });
      return { base: prod, digest: await promoteReviewDigest(prod === null ? null : await side(prod), await side(versionId)) };
    };

    it('promotes a first version with nothing to acknowledge', async () => {
      // The gate is about CHANGE, not existence. A first promotion has no
      // predecessor to diff against, so demanding an acknowledgement would be
      // ceremony rather than review.
      const v1 = await publish('2.0.0', { perm: 'pA', mig: 'gA' });
      await host.admin.promoteVersion(staff, 'callout', 'prod', v1);
      const channels = await host.admin.listChannels(staff, 'callout');
      expect(channels.find((c) => c.channel === 'prod')?.versionId).toBe(v1);
    });

    it('refuses a promotion that changes permissions until it is acknowledged', async () => {
      const v2 = await publish('2.1.0', { perm: 'pB', mig: 'gA' }); // permissions moved
      await expectRefusal(host.admin.promoteVersion(staff, 'callout', 'prod', v2), 'conflict', /changes the permission surface/);
      // Still pointing at the old one — a refused promotion changes nothing.
      const before = await host.admin.listChannels(staff, 'callout');
      expect(before.find((c) => c.channel === 'prod')?.versionId).not.toBe(v2);

      await host.admin.promoteVersion(staff, 'callout', 'prod', v2, { permissionChange: true, review: await reviewOf('callout', v2) });
      const after = await host.admin.listChannels(staff, 'callout');
      expect(after.find((c) => c.channel === 'prod')?.versionId).toBe(v2);
    });

    it("a private prod promote across a migration snapshots the owner's scope, and the snapshot expires (#3314)", async () => {
      // The promote's own re-point of an embedded vertical's owned scopes is a second
      // fork-before-promote site beside `bindScopeVersion`'s, so it is held to the same expiry.
      const slug = 'snapexpiry';
      await host.admin.registerVertical(staff, { slug, name: 'Snap expiry', source: 'cli', ownerTenant: t1 });
      const pub = async (version: string, mig: string) => {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version, manifestDigest: `man-${version}`, permissionDigest: 'p',
          ...(await heldMigrations(mig)), deploymentRef: null,
        });
        return id;
      };
      const vA = await pub('1.0.0', 'gA');
      const vB = await pub('2.0.0', 'gB');
      await host.admin.promoteVersion(staff, slug, 'prod', vA);
      const owned = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: owned, jurisdiction: 'eu', vertical: slug });
      await host.admin.activateScope(staff, t1, owned);
      await host.admin.bindScopeVersion(staff, t1, owned, vA);

      const promotedFrom = Date.now();
      await host.admin.promoteVersion(staff, slug, 'prod', vB, { migrationChange: true, review: await reviewOf(slug, vB) });
      const promotedTo = Date.now();

      const forks = (await host.admin.listScopes(staff, { tenantId: t1 })).filter((sc) => sc.forkedFrom === owned);
      expect(forks).toHaveLength(1);
      const expiresAt = Date.parse(forks[0]!.expiresAt ?? '');
      expect(expiresAt).toBeGreaterThanOrEqual(promotedFrom + PRE_PROMOTE_SNAPSHOT_TTL_MS);
      expect(expiresAt).toBeLessThanOrEqual(promotedTo + PRE_PROMOTE_SNAPSHOT_TTL_MS);
    });

    it('refuses a promotion that changes migrations until it is acknowledged', async () => {
      const v3 = await publish('2.2.0', { perm: 'pB', mig: 'gB' }); // migrations moved
      await expectRefusal(host.admin.promoteVersion(staff, 'callout', 'prod', v3), 'conflict', /changes migrations/);
      // #2333: the acknowledgement that lets a migration reach live data names the review it answers.
      await expectRefusal(host.admin.promoteVersion(staff, 'callout', 'prod', v3, { migrationChange: true }), 'precondition_failed', /requires a review/);
      await host.admin.promoteVersion(staff, 'callout', 'prod', v3, { migrationChange: true, review: await reviewOf('callout', v3) });
      expect(
        (await host.admin.listChannels(staff, 'callout')).find((c) => c.channel === 'prod')
          ?.versionId,
      ).toBe(v3);
    });

    it('records the acknowledgement, so review is evidence rather than a claim', async () => {
      // This suite's own vertical: a host shared with other suites holds their promotions too, some of
      // them acknowledged by another actor (K-65's earlier-major release, #3539).
      const promotions = (await host.admin.auditLog(staff, {})).filter(
        (e) => e.action === 'promoteVersion' && e.vertical === 'callout',
      );
      const acknowledged = promotions.filter((e) =>
        JSON.stringify(e.after).includes('"permissionChange":true'),
      );
      // D-32's compliance product has to produce evidence that a control operated.
      // "Someone reviewed the permission change" is exactly such a control, and
      // this row is what makes it checkable after the fact.
      expect(acknowledged.length).toBeGreaterThan(0);
      expect(acknowledged[0]!.actor).toBe(staff);
    });

    // (Retired #509: `dev`/`staging` are gone, so there is no "dev moves independently of
    //  prod" to assert — a vertical has exactly one channel. A non-prod environment is a
    //  preview, exercised in the preview suite.)

    it('refuses to promote a version that was never admitted', async () => {
      const pending = ulid();
      await host.admin.publishVersion(staff, {
        id: pending,
        verticalSlug: 'callout',
        version: '9.9.9',
        manifestDigest: 'm',
        permissionDigest: 'p',
        migrationDigest: 'g',
        deploymentRef: null,
      });
      await expectRefusal(host.admin.promoteVersion(staff, 'callout', 'prod', pending), 'conflict');
    });

    it('refuses to promote a version through a vertical that does not own it', async () => {
      // `conflict` (#113 phase 6). The version is real and admitted — it is the pairing that
      // is wrong — so this is neither `not_found` (the version exists) nor a state to wait out.
      const v = await publish('2.9.0', { perm: 'pZ', mig: 'gZ' });
      await host.admin.registerVertical(staff, { slug: 'elsewhere', name: 'Elsewhere', source: 'builtin' });
      await expectRefusal(host.admin.promoteVersion(staff, 'elsewhere', 'prod', v), 'conflict');
      // Positive twin: through its own vertical the same version promotes (the earlier tests
      // moved prod, so the digest checkpoints are acknowledged — they are not under test here).
      await host.admin.promoteVersion(staff, 'callout', 'prod', v, { permissionChange: true, migrationChange: true, review: await reviewOf('callout', v) });
      expect((await host.admin.listChannels(staff, 'callout')).find((c) => c.channel === 'prod')?.versionId).toBe(v);
    });

    // -- the acknowledgement names the review it answers (#2333) ---------------
    // A review is computed over the channel's CURRENT version. A promote between showing it and
    // acknowledging it moves that base, and a bare flag would then acknowledge a diff that is not
    // the one applied. So the acknowledgement carries the review's binding, and the host refuses
    // one that no longer holds.
    describe('an acknowledgement bound to the review it answers (#2333)', () => {
      const MIGRATION = (discards: Record<string, string>, moves: Record<string, string> = {}) => ({
        moduleId: 'callout', version: '0002-drop', sql: 'ALTER TABLE t DROP COLUMN c;', discards, ...(Object.keys(moves).length ? { moves } : {}),
      });
      /** A fresh vertical with three admitted versions; `a` serves. */
      const fresh = async () => {
        const slug = `acme/review-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
        const put = async (perm: string, mig: string, migrations?: unknown[]) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: `m-${id}`,
            // #2339: the digest is the one the stored migrations give; `mig` names the set without them.
            permissionDigest: perm, deploymentRef: null,
            ...(migrations
              ? { migrationDigest: await derivedDigestOf({ migrations }), manifestJson: JSON.stringify({ migrations }) }
              : { migrationDigest: mig }),
          });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        const a = await put('pA', 'gA', []);
        await host.admin.promoteVersion(staff, slug, 'prod', a);
        return { slug, put, a };
      };
      const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const refusal = async (p: Promise<unknown>) => {
        const err = await p.then(() => undefined, (e: unknown) => e);
        return { kind: promoteReviewRefusalOf(err), message: (err as Error | undefined)?.message };
      };

      it('a promote between show and acknowledge moves the base: the acknowledgement is refused, and a fresh review passes', async () => {
        const { slug, put, a } = await fresh();
        const c = await put('pC', 'gC', [MIGRATION({ c: 'the column is no longer read' })]);
        const shown = await reviewOf(slug, c);
        expect(shown.base).toBe(a);
        // Someone else promotes b in between: same migrations as a, a different permission surface.
        const b = await put('pB', 'gA', []);
        await host.admin.promoteVersion(staff, slug, 'prod', b, { permissionChange: true, review: await reviewOf(slug, b) });

        const stale = await refusal(host.admin.promoteVersion(staff, slug, 'prod', c, { permissionChange: true, migrationChange: true, review: shown }));
        expect(stale.kind).toBe('stale');
        expect(stale.message).toContain(`read against version ${a}`);
        expect(await prodOf(slug)).toBe(b);
        // The review read again names b, and is what an acknowledgement answers now.
        const again = await reviewOf(slug, c);
        expect(again).toEqual({ base: b, digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(again.digest).not.toBe(shown.digest);
        await host.admin.promoteVersion(staff, slug, 'prod', c, { permissionChange: true, migrationChange: true, review: again });
        expect(await prodOf(slug)).toBe(c);
      });

      it('two promotes bound to the same base, racing: one moves the channel, the other is refused as stale', async () => {
        const { slug, put, a } = await fresh();
        const b = await put('pB', 'gB', [MIGRATION({ c: 'gone' })]);
        const c = await put('pC', 'gC', [MIGRATION({ c: 'gone too' })]);
        const [forB, forC] = [await reviewOf(slug, b), await reviewOf(slug, c)];
        expect([forB.base, forC.base]).toEqual([a, a]);
        const ACK = { permissionChange: true, migrationChange: true } as const;
        // Neither awaited before the other starts: each judges its gates against `a`.
        const settled = await Promise.allSettled([
          host.admin.promoteVersion(staff, slug, 'prod', b, { ...ACK, review: forB }),
          host.admin.promoteVersion(staff, slug, 'prod', c, { ...ACK, review: forC }),
        ]);
        const won = settled.flatMap((s, i) => (s.status === 'fulfilled' ? [[b, c][i]!] : []));
        const lost = settled.flatMap((s) => (s.status === 'rejected' ? [s.reason as unknown] : []));
        expect(won).toHaveLength(1);
        expect(lost.map((e) => promoteReviewRefusalOf(e))).toEqual(['stale']);
        expect(await prodOf(slug)).toBe(won[0]);
        // One move away from `a`, by the winner; the loser recorded nothing.
        const history = await host.admin.listChannelHistory(staff, slug, 'prod');
        expect(history.filter((h) => h.fromVersionId === a).map((h) => h.versionId)).toEqual(won);
        expect(history.some((h) => h.versionId === (won[0] === b ? c : b))).toBe(false);
      });

      it('a binding is checked whatever it acknowledges: a moved base refuses even a promote that needs no acknowledgement', async () => {
        const { slug, put, a } = await fresh();
        const same = await put('pA', 'gA', []);
        const shown = await reviewOf(slug, same);
        const b = await put('pB', 'gA', []);
        await host.admin.promoteVersion(staff, slug, 'prod', b, { permissionChange: true, review: await reviewOf(slug, b) });
        expect((await refusal(host.admin.promoteVersion(staff, slug, 'prod', same, { review: shown }))).kind).toBe('stale');
        expect(await prodOf(slug)).toBe(b);
        // Twin: bound to the base that still serves, it promotes.
        await host.admin.promoteVersion(staff, slug, 'prod', a, { permissionChange: true, review: await reviewOf(slug, a) });
        expect(await prodOf(slug)).toBe(a);
      });

      it('a review read before anything served is stale once something does', async () => {
        const slug = `acme/review-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
        const put = async () => {
          const id = ulid();
          await host.admin.publishVersion(staff, { id, verticalSlug: slug, version: id, manifestDigest: 'm', permissionDigest: 'p', migrationDigest: 'g', deploymentRef: null });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        const first = await put();
        const shown = await reviewOf(slug, first, null);
        expect(shown.base).toBeNull();
        const other = await put();
        await host.admin.promoteVersion(staff, slug, 'prod', other);
        const stale = await refusal(host.admin.promoteVersion(staff, slug, 'prod', first, { review: shown }));
        expect(stale.kind).toBe('stale');
        expect(stale.message).toContain('read against no serving version');
      });

      it('a digest that is not the one the stored rows give is refused, with the base right', async () => {
        const { slug, put, a } = await fresh();
        const c = await put('pA', 'gC', [MIGRATION({ c: 'gone' })]);
        const shown = await reviewOf(slug, c);
        // Another review's digest, as a client that bound the wrong answer would send.
        const other = await reviewOf(slug, await put('pA', 'gD', [MIGRATION({ c: 'gone, differently' })]));
        expect(other.base).toBe(a);
        const stale = await refusal(host.admin.promoteVersion(staff, slug, 'prod', c, { migrationChange: true, review: { base: a, digest: other.digest } }));
        expect(stale.kind).toBe('stale');
        expect(stale.message).toMatch(/no longer give the digest/);
        // Never handed back: a refusal is not something to retry with.
        expect(stale.message).not.toContain(shown.digest);
        expect(await prodOf(slug)).toBe(a);
        await host.admin.promoteVersion(staff, slug, 'prod', c, { migrationChange: true, review: shown });
        expect(await prodOf(slug)).toBe(c);
      });

      it('`judgeOnly` refuses what the promote would refuse, and otherwise moves and records nothing (K-79)', async () => {
        const { slug, put, a } = await fresh();
        const c = await put('pA', 'gC', [MIGRATION({ c: 'gone' })]);
        const judged = (ack?: Parameters<typeof host.admin.promoteVersion>[4]) => host.admin.promoteVersion(staff, slug, 'prod', c, ack, { judgeOnly: true });
        await expect(judged()).rejects.toThrow(/acknowledge it explicitly/);
        const ack = { migrationChange: true, withoutCopy: true, review: await reviewOf(slug, c) };
        await judged(ack);
        expect(await prodOf(slug)).toBe(a);
        const recorded = async () => (await host.admin.auditLog(staff, {})).filter((e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(c));
        expect(await recorded()).toEqual([]);
        // The promote itself is judged again, and records what it was given.
        const safetyCopies = [{ kind: 'backup' as const, scopeId: scopeId.parse(ulid()), capturedAt: '2026-12-11T10:00:00.000Z', expiresAt: instant.parse('2027-01-10T10:00:00.000Z'), leftOut: ['t_upper'] }];
        await host.admin.promoteVersion(staff, slug, 'prod', c, ack, { safetyCopies });
        expect(await prodOf(slug)).toBe(c);
        // With the copies it was handed, as they were handed to it.
        expect((await recorded()).map((e) => e.after)).toMatchObject([{ acknowledged: ack, safetyCopies }]);
      });

      it('a promote judged against another base is refused as stale, and what it was approved by is recorded as given', async () => {
        const { slug, put, a } = await fresh();
        const [b, c] = [await put('pA', 'gA', []), await put('pA', 'gA', [])];
        const approval = { needed: ['data' as const], by: { principal: principalId.parse(ulid()) }, team: tenantId.parse(ulid()) };
        const rowsOf = async (action: string) => (await host.admin.auditLog(staff, {})).filter((e) => e.action === action && JSON.stringify(e.after).includes(b));
        for (const judgedBase of [c, null]) {
          expect((await refusal(host.admin.promoteVersion(staff, slug, 'prod', b, undefined, { judgedBase, approval }))).kind).toBe('stale');
        }
        expect([await prodOf(slug), await rowsOf('promoteVersion')]).toEqual([a, []]);
        await host.admin.promoteVersion(staff, slug, 'prod', b, undefined, { judgedBase: a, approval });
        expect(await prodOf(slug)).toBe(b);
        expect((await rowsOf('promoteVersion')).map((e) => e.after)).toMatchObject([{ versionId: b, approval }]);

        const [t, s] = [tenantId.parse(ulid()), scopeId.parse(ulid())];
        await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'Acme' });
        await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
        await host.admin.bindScopeVersion(staff, t, s, b, { approval });
        expect((await rowsOf('bindScopeVersion')).filter((e) => e.scopeId === s).map((e) => e.after)).toMatchObject([{ versionId: b, approval }]);
      });

      it('a permission change needs a bound review', async () => {
        const { slug, put } = await fresh();
        const p = await put('pP', 'gA', []);
        const unbound = await refusal(host.admin.promoteVersion(staff, slug, 'prod', p, { permissionChange: true }));
        expect(unbound.kind).toBe('unbound');
        expect(unbound.message).toBe('Acknowledging a permission or migration change requires a review. Upgrade the Substrat CLI to version 0.45.0 or later, read the current promote review, and retry with --review.');
        expect(await prodOf(slug)).not.toBe(p);
        await host.admin.promoteVersion(staff, slug, 'prod', p, { permissionChange: true, review: await reviewOf(slug, p) });
        expect(await prodOf(slug)).toBe(p);
      });

      it('the digest is over the stored declarations, and the binding is recorded', async () => {
        const { slug, put, a } = await fresh();
        const c = await put('pA', 'gC', [MIGRATION({ c: 'gone' }, { 't.a': 't.b' })]);
        const shown = await reviewOf(slug, c);
        // What the host digests is what it stored: the declarations come back with the SQL…
        const stored = await host.admin.versionMigrations(staff, slug, c);
        expect(stored).toEqual([MIGRATION({ c: 'gone' }, { 't.a': 't.b' })]);
        // …and a review of the same version showing a reworded reason binds another digest.
        const side = async (id: string, migrations: unknown) => ({ ...(await host.admin.getVersion(staff, id, slug))!, migrations: migrations as typeof stored, doClasses: recordedStoreClasses(await host.admin.versionManifest(staff, slug, id)) });
        const reworded = await promoteReviewDigest(await side(a, await host.admin.versionMigrations(staff, slug, a)), await side(c, [MIGRATION({ c: 'gone, differently' }, { 't.a': 't.b' })]));
        expect(reworded).not.toBe(shown.digest);
        expect((await refusal(host.admin.promoteVersion(staff, slug, 'prod', c, { migrationChange: true, review: { base: a, digest: reworded } }))).kind).toBe('stale');
        await host.admin.promoteVersion(staff, slug, 'prod', c, { migrationChange: true, review: shown });
        const row = (await host.admin.auditLog(staff, {})).find(
          (e) => e.action === 'promoteVersion' && JSON.stringify(e.after).includes(c),
        );
        expect((row?.after as { acknowledged?: unknown } | null)?.acknowledged).toEqual({ migrationChange: true, review: shown });
      });
    });

    // -- a rebind's route and pointer move in one write (#2347) ----------------
    // A rebind onto another lineage is judged against the version the scope is bound to and the
    // version the target serves. Flipping the route and crossing the pointer used to be two
    // writes, so a promote on the target between them left the route on the new script and the
    // pointer on the old lineage. Now they are one write, conditional on both sides.
    describe("a rebind's route and pointer move in one write, conditional on both sides (#2347)", () => {
      const lineages = async () => {
        const tag = ulid().slice(-8).toLowerCase();
        const [source, target] = [`acme/src-${tag}`, `acme/dst-${tag}`];
        const put = async (slug: string) => {
          const id = ulid();
          await host.admin.publishVersion(staff, {
            id, verticalSlug: slug, version: fixtureVersion(id), manifestDigest: 'm', permissionDigest: 'p',
            migrationDigest: 'g', deploymentRef: null,
          });
          await host.admin.admitVersion(staff, id);
          return id;
        };
        for (const slug of [source, target]) await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t1 });
        const [s1, s2, t1v, t2v] = [await put(source), await put(source), await put(target), await put(target)];
        const ref = `serving-${tag}`;
        await host.admin.setVerticalServing(staff, target, { ref, versionId: t1v, doClasses: [], migrationTag: 'g' });
        const install = async () => {
          const sc = scopeId.parse(ulid());
          await host.provisionScope(staff, { tenantId: t1, scopeId: sc, vertical: source });
          await host.admin.activateScope(staff, t1, sc);
          await host.admin.bindScopeVersion(staff, t1, sc, s1);
          return sc;
        };
        const judged = { vertical: target, ref, versionId: t1v };
        return { source, target, s1, s2, t1v, t2v, ref, install, judged };
      };
      const where = async (sc: ScopeId) => {
        const r = (await host.admin.getScopeRecord(staff, t1, sc))!;
        return { vertical: r.vertical, versionId: r.verticalVersionId, servingRef: r.servingRef ?? null };
      };
      const refusal = (p: Promise<unknown>) => p.then(() => undefined, (e: unknown) => e);

      it('lands route and pointer together when both sides still hold, and records both', async () => {
        const { source, target, s1, t1v, ref, install, judged } = await lineages();
        const sc = await install();
        expect(await where(sc)).toEqual({ vertical: source, versionId: s1, servingRef: null });
        await host.admin.bindScopeVersion(staff, t1, sc, t1v, { servingRef: ref, expectedVersionId: s1, expectedServing: judged });
        expect(await where(sc)).toEqual({ vertical: target, versionId: t1v, servingRef: ref });
        const row = (await host.admin.auditLog(staff, { action: 'bindScopeVersion', scopeId: sc }))
          .find((e) => (e.after as { versionId?: string } | null)?.versionId === t1v);
        expect(row?.before).toEqual({ servingRef: null });
        expect(row?.after).toMatchObject({ versionId: t1v, servingRef: ref, expectedVersionId: s1, expectedServing: judged });
      });

      it('a promote on the TARGET since the rebind was judged refuses it as stale, and moves neither route nor pointer', async () => {
        const { source, target, s1, t1v, t2v, ref, install, judged } = await lineages();
        const sc = await install();
        // What the target serves moves on after the rebind read it.
        await host.admin.setVerticalServing(staff, target, { ref, versionId: t2v, doClasses: [], migrationTag: 'g' });
        const err = await refusal(host.admin.bindScopeVersion(staff, t1, sc, t1v, { servingRef: ref, expectedVersionId: s1, expectedServing: judged }));
        expect(rebindReviewRefusalOf(err)).toBe('stale');
        expect(await where(sc)).toEqual({ vertical: source, versionId: s1, servingRef: null });
        // The twin: judged against what serves now, it lands.
        await host.admin.bindScopeVersion(staff, t1, sc, t2v, { servingRef: ref, expectedVersionId: s1, expectedServing: { ...judged, versionId: t2v } });
        expect(await where(sc)).toEqual({ vertical: target, versionId: t2v, servingRef: ref });
      });

      it('a move of the SOURCE binding since the rebind was judged refuses it as stale; a plain conditional bind keeps its own refusal', async () => {
        const { source, s1, s2, t1v, ref, install, judged } = await lineages();
        const sc = await install();
        await host.admin.bindScopeVersion(staff, t1, sc, s2);
        const err = await refusal(host.admin.bindScopeVersion(staff, t1, sc, t1v, { servingRef: ref, expectedVersionId: s1, expectedServing: judged }));
        expect(rebindReviewRefusalOf(err)).toBe('stale');
        expect(await where(sc)).toEqual({ vertical: source, versionId: s2, servingRef: null });
        // Without `expectedServing` the bind is the #1722 compare-and-set it always was.
        const plain = await refusal(host.admin.bindScopeVersion(staff, t1, sc, s1, { expectedVersionId: s1 }));
        expect(rebindReviewRefusalOf(plain)).toBeNull();
        expect(String(plain)).toMatch(/scope binding changed/);
      });

      it('racing a promote on the target: either the rebind lands whole, or it is refused as stale and nothing moved', async () => {
        const { source, target, s1, t1v, t2v, ref, install, judged } = await lineages();
        for (let round = 0; round < 4; round++) {
          const sc = await install();
          await host.admin.setVerticalServing(staff, target, { ref, versionId: t1v, doClasses: [], migrationTag: 'g' });
          const [rebind] = await Promise.allSettled([
            host.admin.bindScopeVersion(staff, t1, sc, t1v, { servingRef: ref, expectedVersionId: s1, expectedServing: judged }),
            host.admin.setVerticalServing(staff, target, { ref, versionId: t2v, doClasses: [], migrationTag: 'g' }),
          ]);
          if (rebind.status === 'fulfilled') {
            expect(await where(sc)).toEqual({ vertical: target, versionId: t1v, servingRef: ref });
          } else {
            expect(rebindReviewRefusalOf(rebind.reason)).toBe('stale');
            expect(await where(sc)).toEqual({ vertical: source, versionId: s1, servingRef: null });
          }
        }
      });

    });

    // -- a version that strands people a link bound (#2178) -------------------
    // A binding shape's people keep it until they are released, and the levers need the shape:
    // an unbind needs it to bind, a retirement needs it to be a bootstrap shape, an erasure finds
    // them through the holder the scope recorded. So a version may drop or move a shape the
    // running one binds with only once it retires the keys, and no acknowledgement passes it.
    describe('a version that strands people a link bound (#2178)', () => {
      const HOLDER = { table: 'bind_records', idColumn: 'id', principalColumn: 'principal' };
      const KEY = 'contact:read-own';
      const binding = (over: Record<string, unknown> = {}) => ({
        entityType: 'contact', permissions: [KEY], bootstrap: true, holder: HOLDER, bind: { permission: 'contact:invite' }, ...over,
      });
      const shapes = {
        binds: [binding()],
        dropped: [],
        moved: [binding({ holder: { ...HOLDER, principalColumn: 'owner' } })],
        sharing: [{ entityType: 'contact', permissions: [KEY] }],
        unbound: [binding({ bind: undefined })],
        // Every key retired: nothing is left to strand, so the holder may move and the shape go.
        retired: [binding({ permissions: [], retired: [KEY], holder: { ...HOLDER, principalColumn: 'owner' } })],
      };
      // One digest pair for every version, so the permission and migration checkpoints never fire:
      // what refuses below is this gate alone.
      const publishShaped = async (slug: string, entityGrants: unknown[], admit = true) => {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version: fixtureVersion(id, 3), manifestDigest: `m-${id}`,
          permissionDigest: 'p', deploymentRef: null,
          ...(await heldMigrations('g', { registry: { permissions: [], roles: [], entityGrants } })),
        });
        if (admit) await host.admin.admitVersion(staff, id);
        return id;
      };
      const listed = async () => {
        const slug = `acme/bind-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
        const v = {} as Record<keyof typeof shapes, string>;
        for (const k of Object.keys(shapes) as (keyof typeof shapes)[]) v[k] = await publishShaped(slug, shapes[k]);
        return { slug, v };
      };
      const prodOf = async (slug: string) => (await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId;
      const install = async (slug: string, version?: string, extra: object = {}) => {
        const sc = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: sc, vertical: slug, ...extra });
        await host.admin.activateScope(staff, t1, sc);
        if (version) await host.admin.bindScopeVersion(staff, t1, sc, version);
        return sc;
      };
      const boundTo = async (sc: ScopeId) => (await host.admin.getScopeRecord(staff, t1, sc))?.verticalVersionId;
      const ALL_ACKS = { permissionChange: true, migrationChange: true, exportBreak: true } as const;
      /**
       * #2185: a reconcile that answered it left no retirement open, and (#2184) that the scope has
       * bound through `contact`, as a reconcile of a version that binds it records.
       */
      const FINISHED = { retirementsFinished: true, boundShapes: ['contact'] };
      /** #2185: one that answered it gave a retirement up. */
      const LEFT_OPEN = { retirementsFinished: false, boundShapes: ['contact'] };
      /** #2184: what a refusal adds where the installs reported `contact` bound. */
      const BOUND = '(?:, where links have bound people to contact)?';

      it('a promote that drops, re-holds or un-bootstraps a shape the channel binds with is refused, whatever is acknowledged', async () => {
        const { slug, v } = await listed();
        await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
        for (const [version, says] of [
          [v.dropped, /strand people bound to contact \(drops the shape; bound people keep contact:read-own\)/],
          [v.moved, /contact \(reads its holder from elsewhere; bound people keep contact:read-own\)/],
          [v.sharing, /contact \(makes it a sharing shape; bound people keep contact:read-own\)/],
        ] as const) {
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', version), 'precondition_failed', says);
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', version, ALL_ACKS), 'precondition_failed', /retire those keys first/i);
          expect(await prodOf(slug)).toBe(v.binds);
        }
        // The twins: the same shape, and one that only stops binding (its holder stays recorded and
        // it can still be retired), promote.
        await host.admin.promoteVersion(staff, slug, 'prod', await publishShaped(slug, shapes.binds));
        await host.admin.promoteVersion(staff, slug, 'prod', v.unbound);
        expect(await prodOf(slug)).toBe(v.unbound);
      });

      it('retiring every key is the way through: the holder may then move, and the shape go in a later version', async () => {
        const { slug, v } = await listed();
        await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
        await host.admin.promoteVersion(staff, slug, 'prod', v.retired);
        expect(await prodOf(slug)).toBe(v.retired);
        await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
        expect(await prodOf(slug)).toBe(v.dropped);
        // Back again is a first appearance of the shape, not a strand.
        await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
        expect(await prodOf(slug)).toBe(v.binds);
      });

      it('a bind is judged on the version the scope runs, forks and previews included; a first bind is not', async () => {
        const { slug, v } = await listed();
        const sc = await install(slug, v.binds);
        await expectRefusal(host.admin.bindScopeVersion(staff, t1, sc, v.dropped), 'precondition_failed', /drops the shape/);
        await expectRefusal(host.admin.bindScopeVersion(staff, t1, sc, v.moved, { acknowledge: { exportBreak: true } }), 'precondition_failed', /reads its holder/);
        // The read a caller asks before moving data refuses the same move.
        await expectRefusal(host.admin.bindingImpact(staff, t1, sc, v.dropped), 'precondition_failed', /drops the shape/);
        expect(await boundTo(sc)).toBe(v.binds);
        // People bound in a copy live in the copy's own spine.
        for (const extra of [{ kind: 'archive', forkedFrom: sc, forkedAt: new Date().toISOString() }, { kind: 'preview' }]) {
          const copy = await install(slug, v.binds, extra);
          await expectRefusal(host.admin.bindScopeVersion(staff, t1, copy, v.dropped), 'precondition_failed', /drops the shape/);
        }
        // The twins: a first bind ran nothing before it, and a retiring version moves the scope.
        const fresh = await install(slug);
        await host.admin.bindScopeVersion(staff, t1, fresh, v.dropped);
        expect(await boundTo(fresh)).toBe(v.dropped);
        await expect(host.admin.bindingImpact(staff, t1, sc, v.retired)).resolves.toEqual([]);
        await host.admin.bindScopeVersion(staff, t1, sc, v.retired);
        expect(await boundTo(sc)).toBe(v.retired);
      });

      it('routing a scope onto a serving script that runs a stranding version is refused like a bind', async () => {
        const { slug, v } = await listed();
        const sc = await install(slug, v.binds);
        const routeOf = async () => (await host.admin.getScopeRecord(staff, t1, sc))?.servingRef ?? null;
        const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' });
        await expectRefusal(host.admin.setScopeServingRef(staff, t1, sc, ref), 'precondition_failed', /drops the shape/);
        await expectRefusal(host.admin.bindingImpact(staff, t1, sc, v.binds, { servingRef: ref }), 'precondition_failed', /drops the shape/);
        expect(await routeOf()).toBeNull();
        // The twin: serving a version that retires the keys, the same route moves.
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.retired, doClasses: [], migrationTag: 'g' });
        await host.admin.setScopeServingRef(staff, t1, sc, ref);
        expect(await routeOf()).toBe(ref);
      });

      it('a bind that routes the scope in the same write (#2347) is judged on the script it routes to', async () => {
        const { slug, v } = await listed();
        const sc = await install(slug, v.binds);
        const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' });
        // The pointer stays on the binding version; the route moves onto a script that runs one
        // that drops the shape. Judged without the route, this bind would pass.
        await expectRefusal(host.admin.bindScopeVersion(staff, t1, sc, v.binds, { servingRef: ref }), 'precondition_failed', /drops the shape/);
        const r = await host.admin.getScopeRecord(staff, t1, sc);
        expect([r?.verticalVersionId, r?.servingRef ?? null]).toEqual([v.binds, null]);
        // The twin: the script serves a version that retires the keys, and both move in one write.
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.retired, doClasses: [], migrationTag: 'g' });
        await host.admin.bindScopeVersion(staff, t1, sc, v.binds, { servingRef: ref });
        const after = await host.admin.getScopeRecord(staff, t1, sc);
        expect([after?.verticalVersionId, after?.servingRef]).toEqual([v.binds, ref]);
      });

      it('a promote is judged from the version served in place too, and replacing what serves is judged like a promote (review of #2181)', async () => {
        const { slug, v } = await listed();
        const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.binds, doClasses: [], migrationTag: 'g' });
        // The retiring version promotes, but its serve has not happened: what serves still binds.
        await host.admin.promoteVersion(staff, slug, 'prod', v.retired);
        await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', /drops the shape/);
        expect(await prodOf(slug)).toBe(v.retired);
        // Serving it straight onto the dropping version is the same move.
        await expectRefusal(
          host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' }),
          'precondition_failed',
          /drops the shape/,
        );
        // The twins: the retiring version served, then the drop promotes and serves.
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.retired, doClasses: [], migrationTag: 'g' });
        await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' });
        expect(await prodOf(slug)).toBe(v.dropped);
      });

      it('an owned scope on the serving script is judged from what it runs, not its lagging pointer (review of #2181)', async () => {
        const slug = `tenant-a/bind-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t1 });
        const [plain, binds, dropped] = [
          await publishShaped(slug, shapes.dropped, false),
          await publishShaped(slug, shapes.binds, false),
          await publishShaped(slug, shapes.dropped, false),
        ];
        const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.promoteVersion(staff, slug, 'prod', plain);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: plain, doClasses: [], migrationTag: 'g' });
        // Born on the serving script, its pointer names a binding version it has never run.
        const sc = await install(slug, binds);
        expect((await host.admin.getScopeRecord(staff, t1, sc))?.servingRef).toBe(ref);
        await host.admin.promoteVersion(staff, slug, 'prod', dropped);
        expect(await prodOf(slug)).toBe(dropped);
        expect(await boundTo(sc)).toBe(dropped);
      });

      it('a retirement counts for a scope only once it has reconciled the retiring version (review of #2181)', async () => {
        const { slug, v } = await listed();
        const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.binds, doClasses: [], migrationTag: 'g' });
        // One install on the serving script, one bound by pointer: both reconciled the binding version.
        const routed = await install(slug, v.binds);
        const pinned = await install(slug, v.binds);
        await host.admin.setScopeServingRef(staff, t1, pinned, null);
        // A version that retires nothing is written finished by every caller that reconciles it (#2185).
        for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.binds, FINISHED);
        // The retiring version promotes, serves and is bound; no install has reconciled it yet.
        await host.admin.promoteVersion(staff, slug, 'prod', v.retired);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.retired, doClasses: [], migrationTag: 'g' });
        await host.admin.bindScopeVersion(staff, t1, pinned, v.retired);
        // So the drop is refused at each door: the promote, the serve, and the pinned install's bind,
        // each naming the install it waits for.
        const waitsFor = (sc: ScopeId) => new RegExp(`drops the shape.*Judged from 1 install\\(s\\) that last reconciled ${v.binds}${BOUND} \\(one is ${sc}\\)`);
        await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', waitsFor(routed));
        await expectRefusal(
          host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' }),
          'precondition_failed',
          waitsFor(routed),
        );
        await expectRefusal(host.admin.bindScopeVersion(staff, t1, pinned, v.dropped), 'precondition_failed', waitsFor(pinned));
        // A copy never reconciles, so its receipt is not read: its bind is judged on what it runs.
        const copy = await install(slug, v.binds, { kind: 'archive', forkedFrom: pinned, forkedAt: new Date().toISOString() });
        await host.admin.markScopeProvisioned(staff, t1, copy, v.binds);
        await host.admin.bindScopeVersion(staff, t1, copy, v.retired);
        await host.admin.bindScopeVersion(staff, t1, copy, v.dropped);
        // The twin: once every install has reconciled the retiring version, and its retirements
        // finished (#2185), the drop passes everywhere.
        for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.retired, FINISHED);
        await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' });
        await host.admin.bindScopeVersion(staff, t1, pinned, v.dropped);
        expect(await prodOf(slug)).toBe(v.dropped);
        expect(await boundTo(pinned)).toBe(v.dropped);
      });

      it('an install with no receipt counts as not reconciled, but only for a move that would strand otherwise (review of #2181, round 2)', async () => {
        const { slug, v } = await listed();
        const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.binds, doClasses: [], migrationTag: 'g' });
        const routed = await install(slug, v.binds);
        await host.admin.markScopeProvisioned(staff, t1, routed, v.binds, FINISHED);
        await host.admin.promoteVersion(staff, slug, 'prod', v.retired);
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.retired, doClasses: [], migrationTag: 'g' });
        await host.admin.markScopeProvisioned(staff, t1, routed, v.retired, FINISHED);
        // Its receipt cleared (a rewind here; a switch does the same on the hosted adapter): it may
        // not have run the retirement, so the drop waits for it, and says so.
        await host.admin.markScopeProvisioned(staff, t1, routed, null);
        const noReceipt = new RegExp(`drops the shape.*Judged from 1 install\\(s\\) with no reconcile receipt.*\\(one is ${routed}\\)`);
        await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', noReceipt);
        // A move that strands nobody even with the retirement unrun is not refused for it: a key added.
        const added = await publishShaped(slug, [binding({ permissions: ['contact:other'], retired: [KEY], holder: { ...HOLDER, principalColumn: 'owner' } })]);
        await host.admin.promoteVersion(staff, slug, 'prod', added);
        const retiredBoth = await publishShaped(slug, [binding({ permissions: [], retired: [KEY, 'contact:other'], holder: { ...HOLDER, principalColumn: 'owner' } })]);
        await host.admin.promoteVersion(staff, slug, 'prod', retiredBoth);
        // The twin: served, reconciled again with its retirements finished, the drop passes. (Review of
        // #2220: a receipt counts only for the version the install runs, as the sweep writes it.)
        await host.admin.setVerticalServing(staff, slug, { ref, versionId: retiredBoth, doClasses: [], migrationTag: 'g' });
        await host.admin.markScopeProvisioned(staff, t1, routed, retiredBoth, FINISHED);
        await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
        expect(await prodOf(slug)).toBe(v.dropped);
      });

      /**
       * #2185: a receipt says a reconcile ran, not that it finished the version's retirements: one
       * that gave a retirement up (`retirementsLeftOpen`) still writes it. So the directory also
       * records the version whose retirements FINISHED, and an install whose receipt's version has
       * not is judged as still holding the keys that version retires — limitation (a) of #2181.
       */
      describe('the retirement finished, not only reconciled (#2185)', () => {
        const unfinished = (version: string, sc: ScopeId) =>
          new RegExp(`drops the shape.*Judged from 1 install\\(s\\) that reconciled ${version} with its retirements not finished${BOUND} \\(one is ${sc}\\); the drop waits for their retirements to finish`);
        const retiringFleet = async () => {
          const { slug, v } = await listed();
          const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
          await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.binds, doClasses: [], migrationTag: 'g' });
          const routed = await install(slug, v.binds);
          const pinned = await install(slug, v.binds);
          await host.admin.setScopeServingRef(staff, t1, pinned, null);
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.binds, FINISHED);
          await host.admin.promoteVersion(staff, slug, 'prod', v.retired);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.retired, doClasses: [], migrationTag: 'g' });
          await host.admin.bindScopeVersion(staff, t1, pinned, v.retired);
          return { slug, v, ref, routed, pinned };
        };

        it('records the finished version beside the receipt, and a receipt written without it clears it', async () => {
          const { v, routed, pinned } = await retiringFleet();
          const record = async () => {
            const r = await host.admin.getScopeRecord(staff, t1, routed);
            return { provisioned: r?.provisionedVersionId, finished: r?.retirementsFinishedVersionId ?? null };
          };
          await host.admin.markScopeProvisioned(staff, t1, routed, v.retired, FINISHED);
          expect(await record()).toEqual({ provisioned: v.retired, finished: v.retired });
          await host.admin.markScopeProvisioned(staff, t1, routed, v.retired, LEFT_OPEN);
          expect(await record()).toEqual({ provisioned: v.retired, finished: null });
          await host.admin.markScopeProvisioned(staff, t1, routed, v.retired, FINISHED);
          // A caller that cannot say (an old vertical-host's answer) clears it.
          await host.admin.markScopeProvisioned(staff, t1, routed, v.retired);
          expect(await record()).toEqual({ provisioned: v.retired, finished: null });
          await host.admin.markScopeProvisioned(staff, t1, routed, v.retired, FINISHED);
          // A cleared receipt (a rewind) clears it too.
          await host.admin.markScopeProvisioned(staff, t1, routed, null, FINISHED);
          expect(await record()).toEqual({ provisioned: null, finished: null });
          // Each receipt keeps the row before it on its install in its own record (K-70), read for that install only.
          const [rewound, before] = await host.admin.auditLog(staff, { action: 'markScopeProvisioned', scopeId: routed, order: 'desc', limit: 2 });
          expect(await host.admin.passReceiptPrior!(staff, t1, routed, rewound!.id)).toEqual({
            prior: { adminId: before!.id, action: 'markScopeProvisioned', versionId: v.retired, phase: null },
          });
          expect(await host.admin.passReceiptPrior!(staff, t1, pinned, rewound!.id)).toBeNull();
        });

        it('(a) a reconcile that left a retirement open blocks the drop at every door, naming the install; finished, the drop passes', async () => {
          const { slug, v, ref, routed, pinned } = await retiringFleet();
          // Both installs reconciled the retiring version, and each gave a retirement up.
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.retired, LEFT_OPEN);
          // The promote and the serve move the routed install; the pinned one moves at its own bind.
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', unfinished(v.retired, routed));
          await expectRefusal(
            host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' }),
            'precondition_failed',
            unfinished(v.retired, routed),
          );
          await expectRefusal(host.admin.bindScopeVersion(staff, t1, pinned, v.dropped), 'precondition_failed', unfinished(v.retired, pinned));
          expect(await prodOf(slug)).toBe(v.retired);
          // The twins: once each install's retirements finish, its door opens, and only its own.
          await host.admin.markScopeProvisioned(staff, t1, pinned, v.retired, FINISHED);
          await host.admin.bindScopeVersion(staff, t1, pinned, v.dropped);
          expect(await boundTo(pinned)).toBe(v.dropped);
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', unfinished(v.retired, routed));
          await host.admin.markScopeProvisioned(staff, t1, routed, v.retired, FINISHED);
          await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' });
          expect(await prodOf(slug)).toBe(v.dropped);
        });

        it('refuses only a move that would strand with the retirement unrun: a key added, a key dropped and retired still move', async () => {
          const { slug, v, ref, routed, pinned } = await retiringFleet();
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.retired, LEFT_OPEN);
          const added = await publishShaped(slug, [binding({ permissions: ['contact:other'], retired: [KEY], holder: { ...HOLDER, principalColumn: 'owner' } })]);
          await host.admin.promoteVersion(staff, slug, 'prod', added);
          const retiredBoth = await publishShaped(slug, [binding({ permissions: [], retired: [KEY, 'contact:other'], holder: { ...HOLDER, principalColumn: 'owner' } })]);
          await host.admin.promoteVersion(staff, slug, 'prod', retiredBoth);
          expect(await prodOf(slug)).toBe(retiredBoth);
          // And the version retiring every key, retire-all, then the drop: refused until finished.
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', /retirements not finished/);
          // Served and bound, then reconciled: a receipt counts only for what the install runs (review of #2220).
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: retiredBoth, doClasses: [], migrationTag: 'g' });
          await host.admin.bindScopeVersion(staff, t1, pinned, retiredBoth);
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, retiredBoth, FINISHED);
          await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
          expect(await prodOf(slug)).toBe(v.dropped);
        });

        it('a version that retires nothing is judged the same finished or not: an unfinished answer blocks no other change', async () => {
          const { slug, v } = await listed();
          const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
          await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.binds, doClasses: [], migrationTag: 'g' });
          const routed = await install(slug, v.binds);
          await host.admin.markScopeProvisioned(staff, t1, routed, v.binds, LEFT_OPEN);
          // A key added promotes; the drop is refused for the shape, as it is with every install finished.
          const more = await publishShaped(slug, [binding({ permissions: [KEY, 'contact:other'] })]);
          await host.admin.promoteVersion(staff, slug, 'prod', more);
          expect(await prodOf(slug)).toBe(more);
        });

        it('(b) a copy is still not judged from its record: its bind is judged on what it runs, as before', async () => {
          const { slug, v, pinned } = await retiringFleet();
          const fork = await install(slug, v.binds, {
            kind: 'archive',
            forkedFrom: pinned,
            forkedAt: new Date().toISOString(),
          });
          await host.admin.markScopeProvisioned(staff, t1, fork, v.retired, LEFT_OPEN);
          await host.admin.bindScopeVersion(staff, t1, fork, v.retired);
          await host.admin.bindScopeVersion(staff, t1, fork, v.dropped);
          expect(await boundTo(fork)).toBe(v.dropped);
        });
      });

      /**
       * #2184: dropping `bind` stops new links and leaves the people bound holding the shape. Judged
       * from the registry alone, a later version could then strand them, since no version binds any
       * more. So each install's reconcile reports the types it has ever bound (`boundShapes`, paired
       * with its receipt), and the gate counts a table-held bootstrap shape as binding wherever an
       * install bound it, or did not report.
       */
      describe('a shape bound before its `bind` was dropped (#2184)', () => {
        const reported = (types: string[]) => ({ retirementsFinished: true, boundShapes: types });
        const unbound = (over: Record<string, unknown> = {}) => binding({ bind: undefined, ...over });
        const boundBy = (version: string, sc: ScopeId, types = 'contact') =>
          new RegExp(`Judged from 1 install\\(s\\) that last reconciled ${version}, where links have bound people to ${types} \\(one is ${sc}\\)`);
        /** A fleet that bound through `contact`, then took `bind` away: every install reconciled that. */
        const unboundFleet = async () => {
          const { slug, v } = await listed();
          const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
          await host.admin.promoteVersion(staff, slug, 'prod', v.binds);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.binds, doClasses: [], migrationTag: 'g' });
          const routed = await install(slug, v.binds);
          const pinned = await install(slug, v.binds);
          await host.admin.setScopeServingRef(staff, t1, pinned, null);
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.binds, reported(['contact']));
          // Dropping `bind` strands no one, so it moves at every door.
          await host.admin.promoteVersion(staff, slug, 'prod', v.unbound);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.unbound, doClasses: [], migrationTag: 'g' });
          await host.admin.bindScopeVersion(staff, t1, pinned, v.unbound);
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v.unbound, reported(['contact']));
          return { slug, v, ref, routed, pinned };
        };

        it('records the bound shapes beside the receipt, paired with it; a receipt written without them, or none, clears them', async () => {
          const { v, routed } = await unboundFleet();
          const record = async () => (await host.admin.getScopeRecord(staff, t1, routed))?.boundShapes ?? null;
          expect(await record()).toEqual({ versionId: v.unbound, types: ['contact'] });
          await host.admin.markScopeProvisioned(staff, t1, routed, v.unbound, { retirementsFinished: true, boundShapes: [] });
          expect(await record()).toEqual({ versionId: v.unbound, types: [] });
          // A caller that cannot say (packages that predate the report) clears them.
          await host.admin.markScopeProvisioned(staff, t1, routed, v.unbound, { retirementsFinished: true });
          expect(await record()).toBeNull();
          await host.admin.markScopeProvisioned(staff, t1, routed, v.unbound, reported(['contact']));
          // A cleared receipt (a rewind, a restore) clears them too.
          await host.admin.markScopeProvisioned(staff, t1, routed, null, reported(['contact']));
          expect(await record()).toBeNull();
        });

        it('refuses dropping the shape after `bind` was dropped, at every door, naming the type and the install', async () => {
          const { slug, v, ref, routed, pinned } = await unboundFleet();
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', boundBy(v.unbound, routed));
          await expectRefusal(
            host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' }),
            'precondition_failed',
            boundBy(v.unbound, routed),
          );
          await expectRefusal(host.admin.bindScopeVersion(staff, t1, pinned, v.dropped), 'precondition_failed', boundBy(v.unbound, pinned));
          await expectRefusal(host.admin.bindingImpact(staff, t1, pinned, v.dropped), 'precondition_failed', /drops the shape/);
          // So is moving its holder, making it a sharing shape, or dropping a key unretired.
          const kept = await publishShaped(slug, [unbound({ permissions: [] })]);
          for (const [version, says] of [
            [await publishShaped(slug, [unbound({ holder: { ...HOLDER, principalColumn: 'owner' } })]), /reads its holder from elsewhere/],
            [v.sharing, /makes it a sharing shape/],
            [kept, /drops keys from it without retiring them/],
          ] as const) {
            await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', version), 'precondition_failed', says);
          }
          expect(await prodOf(slug)).toBe(v.unbound);
        });

        it('lets the same fleet through a legitimate evolution: a key added, then every key retired, then the drop', async () => {
          const { slug, v, ref, routed, pinned } = await unboundFleet();
          const added = await publishShaped(slug, [unbound({ permissions: [KEY, 'contact:other'] })]);
          await host.admin.promoteVersion(staff, slug, 'prod', added);
          const retiredAll = await publishShaped(slug, [unbound({ permissions: [], retired: [KEY, 'contact:other'] })]);
          await host.admin.promoteVersion(staff, slug, 'prod', retiredAll);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: retiredAll, doClasses: [], migrationTag: 'g' });
          await host.admin.bindScopeVersion(staff, t1, pinned, retiredAll);
          // Until both installs reconcile the retirement, the drop waits for them.
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v.dropped), 'precondition_failed', boundBy(v.unbound, routed));
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, retiredAll, reported(['contact']));
          await host.admin.promoteVersion(staff, slug, 'prod', v.dropped);
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: v.dropped, doClasses: [], migrationTag: 'g' });
          await host.admin.bindScopeVersion(staff, t1, pinned, v.dropped);
          expect(await prodOf(slug)).toBe(v.dropped);
        });

        it('a vertical whose table-held shape never bound: refused only while its installs have not reported, then free', async () => {
          const slug = `acme/plain-${ulid().slice(-8).toLowerCase()}`;
          await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
          const plain = await publishShaped(slug, [unbound()]);
          const dropped = await publishShaped(slug, []);
          await host.admin.promoteVersion(staff, slug, 'prod', plain);
          const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
          await host.admin.setVerticalServing(staff, slug, { ref, versionId: plain, doClasses: [], migrationTag: 'g' });
          const routed = await install(slug, plain);
          // A reconcile answered by packages that predate the report: unknown, so judged strictly.
          await host.admin.markScopeProvisioned(staff, t1, routed, plain, { retirementsFinished: true });
          await expectRefusal(
            host.admin.promoteVersion(staff, slug, 'prod', dropped),
            'precondition_failed',
            new RegExp(
              `Judged from 1 install\\(s\\) that reconciled ${plain} without reporting which binding shapes links have bound \\(one is ${routed}\\), ` +
                `so every bootstrap shape of ${plain} with a table holder counts as bound; the drop waits for their report`,
            ),
          );
          // Reported: it bound nothing, so the drop passes.
          await host.admin.markScopeProvisioned(staff, t1, routed, plain, reported([]));
          await host.admin.promoteVersion(staff, slug, 'prod', dropped);
          expect(await prodOf(slug)).toBe(dropped);
        });

        /**
         * Review of #2220: a receipt behind what the installs run speaks for none of it. V2 adds
         * `bind`, and its reconcile commits in the scope and people claim, but its receipt never lands
         * (the re-assert after it failed, or the answer was lost); V3 drops `bind`; V4 removes the
         * shape. Judged from the V1 receipt's `[]` and V3's registry, V4 passed and stranded them.
         */
        it("judges a lagging receipt's running version as unreported: V1 [] → V2 binds, no receipt → V3 drops bind → V4 removes", async () => {
          const slug = `acme/lag-${ulid().slice(-8).toLowerCase()}`;
          await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli' });
          const [v1, v2, v3, v4] = [await publishShaped(slug, [unbound()]), await publishShaped(slug, [binding()]), await publishShaped(slug, [unbound()]), await publishShaped(slug, [])];
          const ref = `serving-${ulid().slice(-8).toLowerCase()}`;
          const serve = (versionId: string) => host.admin.setVerticalServing(staff, slug, { ref, versionId, doClasses: [], migrationTag: 'g' });
          await host.admin.promoteVersion(staff, slug, 'prod', v1);
          await serve(v1);
          const routed = await install(slug, v1);
          const pinned = await install(slug, v1);
          await host.admin.setScopeServingRef(staff, t1, pinned, null);
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v1, reported([]));
          // V2 and V3 reach both installs; no receipt is written for either.
          for (const v of [v2, v3]) {
            await host.admin.promoteVersion(staff, slug, 'prod', v);
            await serve(v);
            await host.admin.bindScopeVersion(staff, t1, pinned, v);
          }
          // A legitimate evolution that strands nothing still moves while the receipts lag: a key added.
          const more = await publishShaped(slug, [unbound({ permissions: [KEY, 'contact:other'] })]);
          await host.admin.promoteVersion(staff, slug, 'prod', more);
          await host.admin.promoteVersion(staff, slug, 'prod', v3);
          // The drop is refused at every door, naming the receipt and what the install runs.
          const lags = (sc: ScopeId) =>
            new RegExp(`drops the shape.*Judged from 1 install\\(s\\) that last reconciled ${v1} \\(one is ${sc}\\), and run ${v3}, which that receipt does not speak for`);
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v4), 'precondition_failed', lags(routed));
          await expectRefusal(serve(v4), 'precondition_failed', lags(routed));
          await expectRefusal(host.admin.bindScopeVersion(staff, t1, pinned, v4), 'precondition_failed', lags(pinned));
          // Reconciled: a scope that reports `contact` bound stays held, now from its own report…
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v3, reported(['contact']));
          await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', v4), 'precondition_failed', boundBy(v3, routed));
          // …and the twin: a receipt that is what the installs run, reporting nothing bound, is trusted.
          for (const sc of [routed, pinned]) await host.admin.markScopeProvisioned(staff, t1, sc, v3, reported([]));
          await host.admin.promoteVersion(staff, slug, 'prod', v4);
          await serve(v4);
          await host.admin.bindScopeVersion(staff, t1, pinned, v4);
          expect(await prodOf(slug)).toBe(v4);
        });

        it('(b) a copy is judged on what it runs, as before: its record is not read', async () => {
          const { slug, v, pinned } = await unboundFleet();
          const fork = await install(slug, v.unbound, { kind: 'archive', forkedFrom: pinned, forkedAt: new Date().toISOString() });
          await host.admin.markScopeProvisioned(staff, t1, fork, v.unbound, reported(['contact']));
          await host.admin.bindScopeVersion(staff, t1, fork, v.dropped);
          expect(await boundTo(fork)).toBe(v.dropped);
        });
      });

      it("a private promote judges each owned scope it re-points from the scope's own version, before anything moves", async () => {
        const slug = `tenant-a/bind-${ulid().slice(-8).toLowerCase()}`;
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t1 });
        const [plain, binds, dropped, retired] = [
          await publishShaped(slug, shapes.dropped, false),
          await publishShaped(slug, shapes.binds, false),
          await publishShaped(slug, shapes.dropped, false),
          await publishShaped(slug, shapes.retired, false),
        ];
        await host.admin.promoteVersion(staff, slug, 'prod', plain);
        // An owned scope lagging on a binding version the channel never served.
        const sc = await install(slug, binds);
        await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', dropped, ALL_ACKS), 'precondition_failed', /drops the shape/);
        expect(await prodOf(slug)).toBe(plain);
        expect(await boundTo(sc)).toBe(binds);
        // The twin: a version that retires the keys promotes and re-points it.
        await host.admin.promoteVersion(staff, slug, 'prod', retired);
        expect(await prodOf(slug)).toBe(retired);
        expect(await boundTo(sc)).toBe(retired);
      });
    });

    // -- private verticals: self-serve prod (builder-plane.md §4-revised) ----
    // A private vertical's blast radius is its own tenant — dev/staging already
    // run the same bundle in the same sandbox — so its versions self-admit on
    // push and prod is the owner's to move. The staff seam moves to publish,
    // where the audience actually widens.

    const publishPrivate = async (slug: string, version: string, digests?: { perm: string; mig: string }) => {
      const id = ulid();
      await host.admin.publishVersion(staff, {
        id,
        verticalSlug: slug,
        version,
        manifestDigest: `man-${version}`,
        permissionDigest: digests?.perm ?? 'pp',
        ...(await heldMigrations(digests?.mig ?? 'gg')),
        deploymentRef: null,
      });
      return id;
    };

    it('a private vertical version lands ADMITTED on push, noted as auto-admission', async () => {
      await host.admin.registerVertical(staff, {
        slug: 'tenant-a/crm',
        name: 'Tenant A CRM',
        source: 'cli',
        ownerTenant: t2,
      });
      const vid = await publishPrivate('tenant-a/crm', '0.1.0');
      const [v] = await host.admin.listVersions(staff, 'tenant-a/crm');
      expect(v?.admission).toBe('admitted');
      expect(v?.admissionNote).toBe(AUTO_ADMISSION_NOTE);
      // Promotable immediately — for a private vertical, push + promote IS the deploy.
      await host.admin.promoteVersion(staff, 'tenant-a/crm', 'prod', vid);
      expect(
        (await host.admin.listChannels(staff, 'tenant-a/crm')).find((c) => c.channel === 'prod')?.versionId,
      ).toBe(vid);
    });

    it('getVersion reads ONE version by id, and fails closed across a lineage', async () => {
      // The read that replaced "list every version this vertical ever pushed, then
      // .find() one". Correctness first: same row, same shape as the list gives.
      const vid = await publishPrivate('tenant-a/crm', '0.9.0');
      const one = await host.admin.getVersion(staff, vid);
      expect(one?.id).toBe(vid);
      expect(one).toEqual((await host.admin.listVersions(staff, 'tenant-a/crm')).find((v) => v.id === vid));

      // Narrowed, it keeps what the old `.find()`-inside-one-slug's-list gave for free:
      // a version of ANOTHER vertical is absent, not returned across the boundary. Without
      // this, the slug in the URL stops constraining which version a route can hand back.
      expect((await host.admin.getVersion(staff, vid, 'tenant-a/crm'))?.id).toBe(vid);
      expect(await host.admin.getVersion(staff, vid, 'callout')).toBeUndefined();

      // An id nobody published is absent, not a throw — callers branch on undefined.
      expect(await host.admin.getVersion(staff, ulid())).toBeUndefined();
    });

    it('a platform vertical still lands pending — auto-admission is scoped to private ownership', async () => {
      // 'callout' is platform-owned (ownerTenant null): the 9.9.9 push in the test
      // above landed pending. The distinction is the whole design: self-admission
      // exists only where the author and the audience are the same tenant.
      const versions = await host.admin.listVersions(staff, 'callout');
      expect(versions.find((v) => v.version === '9.9.9')?.admission).toBe('pending');
    });

    it('with an admission basis (owner decision 2026-12-21), a platform build admits and an upload waits, whoever owns the app', async () => {
      const publish = async (slug: string, version: string, admissionBasis: 'platform-build' | 'upload') => {
        const id = ulid();
        await host.admin.publishVersion(staff, {
          id, verticalSlug: slug, version, manifestDigest: `man-${version}`, permissionDigest: 'pp',
          ...(await heldMigrations('gg')), deploymentRef: null, admissionBasis,
        });
        return (await host.admin.getVersion(staff, id))!;
      };
      await host.admin.registerVertical(staff, { slug: 'basis-platform', name: 'Basis platform', source: 'cli' });
      await host.admin.registerVertical(staff, { slug: 'tenant-a/basis', name: 'Basis private', source: 'cli', ownerTenant: t2 });
      // The platform's own app, which waits without a basis, is admitted on a platform build.
      const built = await publish('basis-platform', '1.0.0', 'platform-build');
      expect([built.admission, built.admissionNote]).toEqual(['admitted', PLATFORM_BUILD_ADMISSION_NOTE]);
      // A private app's upload, which admitted itself without a basis, waits.
      const uploaded = await publish('tenant-a/basis', '1.0.0', 'upload');
      expect([uploaded.admission, uploaded.admissionNote ?? null]).toEqual(['pending', null]);
      // A staff vouch upgrades the build's admission to a manual one, as it does an auto-admission.
      await host.admin.admitVersion(staff, built.id);
      expect((await host.admin.getVersion(staff, built.id))?.admissionNote ?? null).toBeNull();
    });

    it('promotion appends to the channel history — the go-live timeline rollback picks from', async () => {
      const first = (await host.admin.listChannelHistory(staff, 'tenant-a/crm', 'prod'))!;
      expect(first).toHaveLength(1);
      expect(first[0]!.fromVersionId).toBeNull(); // nothing before the first go-live

      const v2 = await publishPrivate('tenant-a/crm', '0.2.0');
      await host.admin.promoteVersion(staff, 'tenant-a/crm', 'prod', v2);
      // Rollback is a NEW promotion of the older version — the timeline only grows.
      const v1 = first[0]!.versionId;
      await host.admin.promoteVersion(staff, 'tenant-a/crm', 'prod', v1);

      const timeline = await host.admin.listChannelHistory(staff, 'tenant-a/crm', 'prod');
      expect(timeline.map((h) => h.versionId)).toEqual([v1, v2, v1]); // newest first
      expect(timeline[0]!.fromVersionId).toBe(v2);
      expect(timeline[1]!.fromVersionId).toBe(v1);
      // Each entry records who and exactly when — `at` is the PITR anchor a data
      // rollback would rewind to (preview-and-snapshots.md §7).
      expect(timeline[0]!.actor).toBe(staff);
      expect(new Date(timeline[0]!.at).getTime()).toBeGreaterThan(0);
    });

    it("a listed vertical's prod takes no auto-admitted version until staff vouch for it (#2565)", async () => {
      const slug = 'tenant-a/listed-prod';
      await host.admin.registerVertical(staff, { slug, name: 'Listed prod', source: 'cli', ownerTenant: t2 });
      const [auto, later, vouched] = [await publishPrivate(slug, '1.0.0'), await publishPrivate(slug, '1.0.1'), await publishPrivate(slug, '1.0.2')];
      await host.admin.promoteVersion(staff, slug, 'prod', auto);
      await host.admin.admitVersion(staff, vouched);
      await host.admin.promoteVersion(staff, slug, 'prod', vouched);
      await host.admin.setVerticalListed(staff, slug, true);
      await expectRefusal(host.admin.promoteVersion(staff, slug, 'prod', auto), 'conflict', new RegExp(`prod version ${auto} is auto-admitted`));
      await host.admin.admitVersion(staff, later);
      await host.admin.promoteVersion(staff, slug, 'prod', later);
      expect((await host.admin.listChannels(staff, slug)).find((c) => c.channel === 'prod')?.versionId).toBe(later);
    });

    it("prod promote of a private vertical re-points the owner's live scopes (merge IS the deploy)", async () => {
      // A fresh app scope in the owning tenant, bound to the current prod version.
      // Promoting a new one re-points it without a separate update step — that is
      // what makes merge-to-main a complete deploy, and a rollback promote reach
      // the running app.
      const appScope = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t2, scopeId: appScope });
      await host.admin.activateScope(staff, t2, appScope);
      const prodNow = (await host.admin.listChannels(staff, 'tenant-a/crm')).find((c) => c.channel === 'prod')!
        .versionId;
      await host.admin.bindScopeVersion(staff, t2, appScope, prodNow);

      const v3 = await publishPrivate('tenant-a/crm', '0.3.0');
      await host.admin.promoteVersion(staff, 'tenant-a/crm', 'prod', v3);
      expect((await host.admin.getScopeRecord(staff, t2, appScope))?.verticalVersionId).toBe(v3);
    });

    it('embedded prod promotion leaves previews and real forks intact beside advancing installs (#1724)', async () => {
      const slug = 'tenant-a/preview-prevention';
      await host.admin.registerVertical(staff, { slug, name: 'Preview prevention', source: 'cli', ownerTenant: t2 });
      const first = await publishPrivate(slug, '1.0.0');
      const next = await publishPrivate(slug, '1.0.1');
      const make = async (kind: 'preview' | 'production', tenant = t2, active = true) => {
        const id = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: id, vertical: slug, kind });
        if (active) await host.admin.activateScope(staff, tenant, id);
        await host.admin.bindScopeVersion(staff, tenant, id, first);
        return id;
      };
      const install = await make('production');
      const clean = await make('preview');
      const pinned = await make('preview');
      await host.admin.setScopeServingRef(staff, t2, pinned, 'historical-serving-script');
      const suspended = await make('production');
      await host.admin.suspendScope(staff, t2, suspended);
      const provisioning = await make('production', t2, false);
      const foreign = await make('production', t1);
      await (await host.getScope(alice, t2, clean)).invoke('test/write-marker', { v: 'preview-data' });
      // An actual snapshot copies data and records forkedFrom, rather than naming a fork in the title.
      const fork = await host.snapshotScope(staff, t2, clean);
      expect((await host.admin.getScopeRecord(staff, t2, fork))?.forkedFrom).toBe(clean);
      const frozen = [clean, pinned, fork, suspended, provisioning];
      const before = await Promise.all(frozen.map((id) => host.admin.getScopeRecord(staff, t2, id)));
      const dataBefore = await host.admin.readScopeTable(staff, t2, clean, { table: 'marker', limit: 200, offset: 0 });
      const hostname = `preview-${clean.toLowerCase()}.example.test`;
      await host.admin.bindHostname(staff, { hostname, tenantId: t2, scopeId: clean, surface: 'app', region: null, canonical: false });
      await host.admin.setHostnameStatus(staff, hostname, 'active');
      const routeBefore = await host.admin.resolveHostname(hostname);
      expect(routeBefore).toMatchObject({ scopeId: clean, deploymentRef: null });
      for (let retry = 0; retry < 2; retry++) {
        await host.admin.promoteVersion(staff, slug, 'prod', next);
        expect((await host.admin.getScopeRecord(staff, t2, install))?.verticalVersionId).toBe(next);
        expect(await Promise.all(frozen.map((id) => host.admin.getScopeRecord(staff, t2, id)))).toEqual(before);
        expect((await host.admin.getScopeRecord(staff, t1, foreign))?.verticalVersionId).toBe(first);
        expect(await host.admin.resolveHostname(hostname)).toEqual(routeBefore);
        expect(await host.admin.readScopeTable(staff, t2, clean, { table: 'marker', limit: 200, offset: 0 })).toEqual(dataBefore);
        expect(await host.admin.readScopeTable(staff, t2, fork, { table: 'marker', limit: 200, offset: 0 })).toEqual(dataBefore);
      }
      // Listing retains the existing opt-in update behavior for ordinary installs too. Both versions
      // vouched for by staff: a listed vertical's prod takes no auto-admitted one (#2565).
      await host.admin.admitVersion(staff, first);
      await host.admin.admitVersion(staff, next);
      await host.admin.setVerticalListed(staff, slug, true);
      await host.admin.promoteVersion(staff, slug, 'prod', first);
      expect((await host.admin.getScopeRecord(staff, t2, install))?.verticalVersionId).toBe(next);
      // Seven scopes, a snapshot and three promotions: about 3 s alone, past the 5 s default under CI load (#2576).
    }, 30_000);

    it('publish refuses an auto-admitted prod version until a staff admit vouches for it', async () => {
      // Listing is the moment OTHER tenants start trusting this code, so the version
      // they would install needs a recorded human decision — the auto-admission note
      // is exactly what marks its absence.
      await expectRefusal(host.admin.setVerticalListed(staff, 'tenant-a/crm', true), 'conflict');

      // A staff admit of the already-admitted version upgrades it to a manual vouch
      // (clears the note, audited) — then listing passes.
      const prodNow = (await host.admin.listChannels(staff, 'tenant-a/crm')).find((c) => c.channel === 'prod')!
        .versionId;
      await host.admin.admitVersion(staff, prodNow);
      const upgraded = (await host.admin.listVersions(staff, 'tenant-a/crm')).find((v) => v.id === prodNow);
      expect(upgraded?.admission).toBe('admitted');
      expect(upgraded?.admissionNote).toBeNull();
      await host.admin.setVerticalListed(staff, 'tenant-a/crm', true);

      // Listed now: the next push lands PENDING — staff admission is back in the
      // path exactly when the audience widened.
      const v4 = await publishPrivate('tenant-a/crm', '0.4.0');
      expect((await host.admin.listVersions(staff, 'tenant-a/crm')).find((v) => v.id === v4)?.admission).toBe(
        'pending',
      );

      // Unlist again so later suites see the vertical private (and pushes self-admit).
      await host.admin.setVerticalListed(staff, 'tenant-a/crm', false);
    });

    // -- the provisioning state (K-31) ---------------------------------------

    it('provisions a scope as `provisioning`, not `active`', async () => {
      // The directory row exists before the vertical has created the scope DO. Born
      // active, it would promise something nothing has built yet.
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });

      expect((await host.admin.getScopeRecord(staff, t, sc))?.status).toBe('provisioning');
    });

    it('refuses to open a scope that has not been activated', async () => {
      // The property the state exists for: a row nothing has confirmed is inert
      // rather than misleading.
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });

      await expectRefusal(host.getScope(alice, t, sc), 'conflict', /not active/);

      await host.admin.activateScope(staff, t, sc);
      await expect(host.getScope(alice, t, sc)).resolves.toBeDefined();
    });

    it('is idempotent on an active scope, and refuses every other state', async () => {
      // Idempotent because provisioning is two-phase and the sweep re-runs it (K-31):
      // a retry of a finished instance must converge. Still a transition graph
      // though — reviving a suspended scope here would route around unsuspend.
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t, sc);

      await expect(host.admin.activateScope(staff, t, sc)).resolves.toBeUndefined();

      await host.admin.suspendScope(staff, t, sc);
      await expect(host.admin.activateScope(staff, t, sc)).rejects.toThrow();
    });

    it('audits the activation', async () => {
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t, sc);

      const entries = await host.admin.auditLog(staff, { scopeId: sc });
      expect(entries.map((e) => e.action)).toContain('activateScope');
    });

    it('counts each status change of a scope, so one that moved and moved back reads differently (#5537)', async () => {
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `t-${t.toLowerCase()}`, name: 'T' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc, jurisdiction: 'eu' });
      const read = async () => (await host.admin.scopeLifecycleRevisions(staff, t, [sc]))[sc] ?? '';

      const provisioned = await read();
      await host.admin.activateScope(staff, t, sc);
      const active = await read();
      await host.admin.suspendScope(staff, t, sc);
      await host.admin.unsuspendScope(staff, t, sc);
      expect(new Set([provisioned, active, await read()]).size).toBe(3);

      // Another tenant's scope, and one that does not exist, are absent.
      expect(await host.admin.scopeLifecycleRevisions(staff, t1, [sc, scopeId.parse(ulid())])).toEqual({});
    });

    // -- the hostname map (K-26) ---------------------------------------------
    // §4.2 provisions a scope; this is what finally gives it a URL. The router
    // resolves against these rows before dispatching to a vertical's worker.

    it('gates hostname routing on scope and tenant lifecycle without changing bindings (#1713)', async () => {
      const tenant = tenantId.parse(ulid());
      const otherTenant = tenantId.parse(ulid());
      const target = scopeId.parse(ulid());
      const sibling = scopeId.parse(ulid());
      const other = scopeId.parse(ulid());
      for (const id of [tenant, otherTenant]) {
        await host.admin.createTenant(staff, { id, slug: `route-${id.toLowerCase()}`, name: 'Routing' });
      }
      for (const [t, sc] of [[tenant, target], [tenant, sibling], [otherTenant, other]] as const) {
        await host.provisionScope(staff, { tenantId: t, scopeId: sc });
        await host.admin.bindHostname(staff, {
          hostname: `${sc.toLowerCase()}.example.com`, tenantId: t, scopeId: sc,
          surface: 'app', region: null, canonical: true,
        });
        await host.admin.setHostnameStatus(staff, `${sc.toLowerCase()}.example.com`, 'active');
      }
      const resolve = (sc: ScopeId) => host.admin.resolveHostname(`${sc.toLowerCase()}.example.com`);
      const binding = () => host.admin.listHostnames(staff, { scopeId: target });
      const original = await binding();
      expect(original[0]?.status).toBe('active');
      expect(await resolve(target)).toBeUndefined(); // provisioning, despite active binding
      for (const [t, sc] of [[tenant, target], [tenant, sibling], [otherTenant, other]] as const) {
        await host.admin.activateScope(staff, t, sc);
      }
      const active = await resolve(target);
      expect(active).toMatchObject({ tenantId: tenant, scopeId: target, deploymentRef: null });
      await host.admin.suspendScope(staff, tenant, target);
      expect(await resolve(target)).toBeUndefined();
      expect(await resolve(sibling)).toBeDefined();
      expect(await resolve(other)).toBeDefined();
      expect(await binding()).toEqual(original);
      await host.admin.unsuspendScope(staff, tenant, target);
      expect(await resolve(target)).toEqual(active);
      for (const status of ['suspended', 'deleting'] as const) {
        await host.admin.setTenantStatus(staff, tenant, status);
        expect(await resolve(target)).toBeUndefined();
        expect(await resolve(sibling)).toBeUndefined();
        expect(await resolve(other)).toBeDefined();
        expect(await binding()).toEqual(original);
        await host.admin.setTenantStatus(staff, tenant, 'active');
        expect(await resolve(target)).toEqual(active);
      }
      await host.admin.archiveScope(staff, tenant, target);
      expect(await resolve(target)).toBeUndefined();
      // The row stays, held for its team: listed only when asked (`hostnameIsHeld`).
      expect(await binding()).toEqual([]);
      expect(await host.admin.listHostnames(staff, { scopeId: target, held: 'include' })).toEqual(original);
    });

    it('binds a hostname as pending, and resolves nothing until it is active', async () => {
      await host.admin.bindHostname(staff, {
        hostname: 'acme.example.com',
        tenantId: t1,
        scopeId: s1,
        surface: 'app',
        region: null,
        canonical: true,
      });
      // A custom domain is DNS validation and cert issuance, not a string somebody
      // sets — so it does not serve until those finish.
      expect(await host.admin.resolveHostname('acme.example.com')).toBeUndefined();

      await host.admin.setHostnameStatus(staff, 'acme.example.com', 'verifying');
      expect(await host.admin.resolveHostname('acme.example.com')).toBeUndefined();

      await host.admin.setHostnameStatus(staff, 'acme.example.com', 'active');
      expect(await host.admin.resolveHostname('acme.example.com')).toMatchObject({
        tenantId: t1,
        scopeId: s1,
        surface: 'app',
      });
    });

    it('refuses a name a LIVE scope holds; an archived holder releases it', async () => {
      // A hostname routes to exactly one place, so a rebind that would move another
      // scope's traffic is refused — unless the holder is archived or reaped, which is
      // how a deleted app's name becomes claimable again. Both adapters read the
      // holder's scope status to decide; routing independently requires active lifecycle.
      const holder = scopeId.parse(ulid());
      const claimant = scopeId.parse(ulid());
      for (const sc of [holder, claimant]) {
        await host.provisionScope(staff, { tenantId: t1, scopeId: sc, jurisdiction: 'eu' });
        await host.admin.activateScope(staff, t1, sc);
      }
      const bind = (sc: ScopeId): Promise<void> =>
        host.admin.bindHostname(staff, {
          hostname: 'reclaim.example.com',
          tenantId: t1,
          scopeId: sc,
          surface: 'app',
          region: null,
          canonical: true,
        });
      await bind(holder);
      await expectRefusal(bind(claimant), 'conflict', /already bound to another scope/);

      await host.admin.archiveScope(staff, t1, holder);
      await bind(claimant); // the holder released the name
      await host.admin.setHostnameStatus(staff, 'reclaim.example.com', 'active');
      expect(await host.admin.resolveHostname('reclaim.example.com')).toMatchObject({
        scopeId: claimant,
      });
    });

    it('binds and lists a hostname for a PREFIXED vertical (a builder push)', async () => {
      // A builder's registry id is `<tenantSlug>/<name>` (builder-plane.md §2), and it
      // is denormalized onto the hostname row. The routing schemas must accept the `/`
      // — the regression here broke every install of a pushed vertical: the bind wrote
      // the row, then the read-back 400d at the Zod boundary and the app got no URL.
      const sc = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sc, vertical: 't-acme/crm', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t1, sc);
      await host.admin.bindHostname(staff, {
        hostname: 'crm-acme.global.example.com',
        tenantId: t1,
        scopeId: sc,
        surface: 'app',
        region: null,
        canonical: true,
      });
      const rows = await host.admin.listHostnames(staff, { scopeId: sc });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ verticalSlug: 't-acme/crm' });

      await host.admin.setHostnameStatus(staff, 'crm-acme.global.example.com', 'active');
      expect(await host.admin.resolveHostname('crm-acme.global.example.com')).toMatchObject({
        scopeId: sc,
        verticalSlug: 't-acme/crm',
      });
    });

    it('listHostnames narrows to ONE vertical, in the query', async () => {
      // The deploy path's surface-drift warning needs this vertical's bindings. It used
      // to read the WHOLE fleet's rows and filter in JS, which made a push's advisory
      // check depend on every other tenant's routing row being readable — one malformed
      // row anywhere took down deploys for everyone. Narrowing belongs in the query, so
      // the rows that answer the question are the only rows that can break it.
      const other = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: other, vertical: 'callout', jurisdiction: 'eu' });
      await host.admin.bindHostname(staff, {
        hostname: 'callout-narrow.global.example.com',
        tenantId: t1,
        scopeId: other,
        surface: 'app',
        region: null,
        canonical: true,
      });

      const mine = await host.admin.listHostnames(staff, { verticalSlug: 't-acme/crm' });
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((h) => h.verticalSlug === 't-acme/crm')).toBe(true);
      expect(mine.map((h) => h.hostname)).not.toContain('callout-narrow.global.example.com');

      // Composes with the other filters rather than replacing them, and an unknown slug
      // is an empty list — never "no filter, here is everything".
      expect(await host.admin.listHostnames(staff, { verticalSlug: 'no-such-vertical' })).toEqual([]);
      expect(
        await host.admin.listHostnames(staff, { verticalSlug: 't-acme/crm', scopeId: other }),
      ).toEqual([]);
    });

    it('routes two surfaces of ONE scope to different hostnames', async () => {
      // The reason §5.5's one-hostname-per-scope was not enough: the shop fronts a
      // storefront and a back office from the same data, and RallyPoint a player
      // app and a manager console.
      for (const [hostname, surface] of [
        ['shop.example.com', 'storefront'],
        ['admin.shop.example.com', 'back-office'],
      ]) {
        await host.admin.bindHostname(staff, {
          hostname: hostname!,
          tenantId: t1,
          scopeId: s1,
          surface: surface!,
          region: null,
          canonical: true,
        });
        await host.admin.setHostnameStatus(staff, hostname!, 'active');
      }
      expect((await host.admin.resolveHostname('shop.example.com'))?.surface).toBe('storefront');
      expect((await host.admin.resolveHostname('admin.shop.example.com'))?.surface).toBe(
        'back-office',
      );
    });

    it('keeps exactly one canonical hostname per surface', async () => {
      // "Which one do certs and redirects use" has to have one answer, so a new
      // canonical demotes the old rather than producing two.
      await host.admin.bindHostname(staff, {
        hostname: 'alias.example.com',
        tenantId: t1,
        scopeId: s1,
        surface: 'app',
        region: null,
        canonical: true,
      });
      const forApp = (await host.admin.listHostnames(staff, { scopeId: s1 })).filter(
        (h) => h.surface === 'app',
      );
      expect(forApp.filter((h) => h.canonical).map((h) => h.hostname)).toEqual([
        'alias.example.com',
      ]);
      // The demoted one is still bound — an alias, not a deletion.
      expect(forApp.map((h) => h.hostname)).toContain('acme.example.com');
    });

    it('treats hostname case as insignificant, because DNS does', async () => {
      // Otherwise two scopes could each hold "the same" name and a request would
      // resolve to whichever casing it arrived in.
      await host.admin.bindHostname(staff, {
        hostname: 'MiXeD.Example.COM',
        tenantId: t1,
        scopeId: s1,
        surface: 'app',
        region: null,
        canonical: false,
      });
      await host.admin.setHostnameStatus(staff, 'mixed.EXAMPLE.com', 'active');
      expect((await host.admin.resolveHostname('MIXED.example.com'))?.scopeId).toBe(s1);
      expect(
        (await host.admin.listHostnames(staff, { scopeId: s1 })).map((h) => h.hostname),
      ).toContain('mixed.example.com');
    });

    it('refuses to move a hostname to another scope', async () => {
      // A hostname routes to exactly one place. Silently rebinding would move
      // another tenant's traffic.
      await expectRefusal(
        host.admin.bindHostname(staff, {
          hostname: 'acme.example.com',
          tenantId: t2,
          scopeId: s2,
          surface: 'app',
          region: null,
          canonical: false,
        }),
        'conflict',
        /already bound to another scope/,
      );
    });

    it('carries the region, which is what Regional Services is set from', async () => {
      // Residency is per hostname, which is why it lives here rather than in a
      // router deployed per jurisdiction (K-26).
      await host.admin.bindHostname(staff, {
        hostname: 'eu.example.com',
        tenantId: t1,
        scopeId: s1,
        surface: 'app',
        region: 'eu',
        canonical: false,
      });
      await host.admin.setHostnameStatus(staff, 'eu.example.com', 'active');
      expect((await host.admin.resolveHostname('eu.example.com'))?.region).toBe('eu');
    });

    it('records a failed hostname with the reason, rather than losing it', async () => {
      await host.admin.setHostnameStatus(staff, 'eu.example.com', 'failed', 'DNS validation timed out');
      const row = (await host.admin.listHostnames(staff, { scopeId: s1 })).find(
        (h) => h.hostname === 'eu.example.com',
      );
      expect(row?.status).toBe('failed');
      expect(row?.statusNote).toContain('DNS validation');
      // And it stops serving — "broken" and "not yet working" are different states,
      // but neither of them routes traffic.
      expect(await host.admin.resolveHostname('eu.example.com')).toBeUndefined();
    });

    it('unbinds a hostname: the row is gone, it stops resolving, and the unbind is audited', async () => {
      // The inverse of bindHostname — what a cleanup pass uses on orphaned rows.
      // A hard delete, not a tombstone: the row is routing config, and its history
      // lives in the admin log.
      await host.admin.unbindHostname(staff, 'EU.example.com'); // case-insensitive, like DNS
      expect(
        (await host.admin.listHostnames(staff, { scopeId: s1 })).map((h) => h.hostname),
      ).not.toContain('eu.example.com');
      expect(await host.admin.resolveHostname('eu.example.com')).toBeUndefined();

      const entries = await host.admin.auditLog(staff, { scopeId: s1 });
      expect(entries.map((e) => e.action)).toContain('unbindHostname');

      // Idempotent: unbinding an unknown hostname is a no-op, not an error — a
      // cleanup pass can re-run over a partial failure.
      await expect(host.admin.unbindHostname(staff, 'eu.example.com')).resolves.toBe('absent');
      // …and records nothing (#2526): still the one row.
      expect((await host.admin.auditLog(staff, { scopeId: s1, action: ['unbindHostname'] }))).toHaveLength(1);

      // The released name is immediately reclaimable by another scope.
      await host.admin.bindHostname(staff, {
        hostname: 'eu.example.com',
        tenantId: t2,
        scopeId: s2,
        surface: 'app',
        region: null,
        canonical: false,
      });
      const reclaimed = (await host.admin.listHostnames(staff, { scopeId: s2 })).find(
        (h) => h.hostname === 'eu.example.com',
      );
      expect(reclaimed?.scopeId).toBe(s2);
    });

    it('an unbind for one scope leaves a name rebound to another scope bound (#2285)', async () => {
      // `eu.example.com` is s2's now (the test above). An unroute of s1 that listed the name while
      // it was s1's must not take it from s2: the owner is judged by the delete itself.
      const s2Names = async () => (await host.admin.listHostnames(staff, { scopeId: s2 })).map((h) => h.hostname);
      await host.admin.unbindHostname(staff, 'eu.example.com', { tenantId: t1, scopeId: s1 });
      expect(await s2Names()).toContain('eu.example.com');
      // The twin: the owner it names unbinds it, and the unbind is audited on that scope.
      await host.admin.unbindHostname(staff, 'EU.example.com', { tenantId: t2, scopeId: s2 });
      expect(await s2Names()).not.toContain('eu.example.com');
      expect((await host.admin.auditLog(staff, { scopeId: s2 })).map((e) => e.action)).toContain('unbindHostname');
    });

    it('rejects duplicate module registration', () => {
      expect(() => host.registerModule({ manifest: testModManifest })).toThrow(/already registered/);
    });

    // -- manifest-declared operation guards (K-17) ---------------------------

    it('runs a manifest guard before the handler; a throw blocks and rolls back (K-17)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      // Guard fails → the handler never ran: no row, and no event on the spine.
      await expect(stub.invoke('guarded/act', { flag: 'stop' })).rejects.toThrow(/expected flag/);
      await expect(stub.invoke<string[]>('guarded/rows')).resolves.toEqual([]);
      await expect(stub.invoke<number>('guarded/events')).resolves.toBe(0);

      // Guard passes → the handler runs, in the same transaction.
      await stub.invoke('guarded/act', { flag: 'go' });
      await expect(stub.invoke<string[]>('guarded/rows')).resolves.toEqual(['go']);
      await expect(stub.invoke<number>('guarded/events')).resolves.toBe(1);
    });

    it('fails closed when a declared guard names a predicate no module contributes', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke('guarded/orphan')).rejects.toThrow(/unknown guard predicate/);
    });

    it('rejects a predicate name already contributed by another module', () => {
      expect(() =>
        host.registerModule({
          manifest: moduleManifest.parse({
            ...gateModManifest,
            id: '@test/gate-clash',
            entitlementKey: 'gate-clash',
            permissions: [{ key: 'gateclash:use', description: 'clash' }],
          }),
          predicates: { 'gate/flag-set': () => undefined },
        }),
      ).toThrow(/already contributed/);
    });

    it('leaves unguarded operations untouched', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke<string[]>('guarded/rows')).resolves.toEqual(['go']);
    });

    it('records a guard refusal once, after the rollback, with no message or input on the row (#1745)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const rowsBefore = await stub.invoke<string[]>('guarded/rows');
      const call = ulid();
      const note = 'call me at ada@example.com';
      await expect(
        stub.invoke('guarded/open', { id: 'g-refused', note }, { invocationId: call }),
      ).rejects.toThrow(/gate closed/);
      // The caller's answer is the predicate's own 409, unchanged by being recorded.
      await expect(stub.invoke('guarded/open', { id: 'g-refused', note })).rejects.toMatchObject({
        code: 'conflict',
      });

      const rows = await host.admin.listRefusals(staff, t1, s1, { invocationId: call });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: 'guard',
        guard: 'gate/must-be-open',
        reason: 'gate_closed',
        actor: alice,
        actorKind: 'principal',
        tenantId: t1,
        scopeId: s1,
        entityType: 'guarded-thing',
        entityId: 'g-refused',
        // A guard stands before an operation; the kernel does not know the record's state.
        fromState: null,
        attemptedState: null,
        operation: 'guarded/open',
        invokedOperation: 'guarded/open',
        impersonation: null,
        invocationId: call,
        drainedAt: null,
      });
      expect(rows[0]!.decodeError).toBeUndefined();
      // Keys and vocabulary only: neither the input nor the message the caller saw.
      expect(JSON.stringify(rows[0])).not.toMatch(/ada@example\.com|gate closed|call me/);
      // Both attempts recorded, each once, and as guards.
      expect(await host.admin.listRefusals(staff, t1, s1, { kind: 'guard', entityId: 'g-refused' })).toHaveLength(2);
      expect(await host.admin.listRefusals(staff, t1, s1, { kind: 'transition', entityId: 'g-refused' })).toEqual([]);

      // The wire takes any non-empty string as a conflict's reason, so a predicate can put
      // request text there; the row keeps a code or the fixed marker, never the text.
      const leaked = ulid();
      await expect(
        stub.invoke('guarded/open', { id: 'g-leak', reason: 'call ada@example.com' }, { invocationId: leaked }),
      ).rejects.toThrow(/gate closed/);
      const [leakRow] = await host.admin.listRefusals(staff, t1, s1, { invocationId: leaked });
      expect(leakRow).toMatchObject({ kind: 'guard', reason: 'unrecognized', entityId: 'g-leak' });
      expect(JSON.stringify(leakRow)).not.toMatch(/ada@example\.com|call ada/);

      // The same for the record's type, which a predicate names from whatever it was handed:
      // kept only when spelled as an entity type. The id stays — it is the record's key.
      const typed = ulid();
      await expect(
        stub.invoke('guarded/open', { id: 'g-typed', entityType: 'ada@example.com' }, { invocationId: typed }),
      ).rejects.toThrow(/gate closed/);
      const [typedRow] = await host.admin.listRefusals(staff, t1, s1, { invocationId: typed });
      expect(typedRow).toMatchObject({ kind: 'guard', entityType: 'undeclared', entityId: 'g-typed' });
      expect(JSON.stringify(typedRow)).not.toMatch(/ada@example\.com/);

      // The rollback took the predicate's own write with it, and the handler never ran —
      // the refusal row is the one write that survived.
      expect(await stub.invoke<string[]>('guarded/rows')).toEqual(rowsBefore);
    });

    it('records nothing for a guard that passes, or one that throws something other than a refusal (#1745)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const rowsBefore = await stub.invoke<string[]>('guarded/rows');
      const passed = ulid();
      await stub.invoke('guarded/open', { id: 'g-open', open: true }, { invocationId: passed });
      expect(await host.admin.listRefusals(staff, t1, s1, { invocationId: passed })).toEqual([]);
      expect(await stub.invoke<string[]>('guarded/rows')).toEqual([...rowsBefore, 'gate saw g-open', 'opened g-open']);

      // A bare Error is a guard failing, not a guard refusing: blocked, never recorded.
      const failed = ulid();
      await expect(stub.invoke('guarded/act', { flag: 'stop' }, { invocationId: failed })).rejects.toThrow(
        /expected flag/,
      );
      expect(await host.admin.listRefusals(staff, t1, s1, { invocationId: failed })).toEqual([]);
      // And a guard whose predicate is missing fails closed, also unrecorded.
      const orphan = ulid();
      await expect(stub.invoke('guarded/orphan', {}, { invocationId: orphan })).rejects.toThrow(
        /unknown guard predicate/,
      );
      expect(await host.admin.listRefusals(staff, t1, s1, { invocationId: orphan })).toEqual([]);
    });

    // -- operation withdrawal (K-17) -----------------------------------------

    it('withdraws a default binding regardless of registration order (K-17)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      // withdrawn BEFORE its module registered…
      await expect(stub.invoke('victim/a')).rejects.toThrow(/unknown operation/);
      // …and AFTER its module registered. Both are indistinguishable from an
      // operation that was never defined: fail closed, no special error class.
      await expect(stub.invoke('victim/b')).rejects.toThrow(/unknown operation/);
      // Withdrawal is per-operation and opt-in: everything else still binds.
      await expect(stub.invoke<string>('victim/c')).resolves.toBe('c');
    });

    it('rejects a module withdrawing its own operation', () => {
      expect(() =>
        host.registerModule({
          manifest: moduleManifest.parse({
            ...victimModManifest,
            id: '@test/self-withdrawer',
            entitlementKey: 'self-withdrawer',
            permissions: [{ key: 'selfw:use', description: 'self' }],
            withdraws: ['selfw/op'],
          }),
          ...testOperations({ 'selfw/op': (() => 'x') as OperationHandler<never, unknown> }),
        }),
      ).toThrow(/withdraws its own operation/);
    });

    it('links declared entity relations, idempotently (K-16)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('testmod/add', { id: 'i1', box: 'b1' });
      await stub.invoke('testmod/link-again', { id: 'i1', box: 'b1' }); // no duplicate
      const tuples = await stub.invoke<{ subject: string; relation: string; object: string }[]>(
        'testmod/read-tuples',
      );
      expect(tuples.filter((t) => t.subject === 'item:i1')).toEqual([
        { subject: 'item:i1', relation: 'parent', object: 'box:b1' },
      ]);
    });

    it('rejects links for undeclared entity relations', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke('testmod/link-undeclared')).rejects.toThrow(
        /undeclared entity relation/,
      );
    });

    /**
     * #1864: `ctx.relink(child, from, to)` — the inverse `link` never had. The tuple half
     * lives here (this suite runs the allow-all checker); that access follows the move is
     * proven against the tuple checker in the permission suite.
     */
    describe('ctx.relink moves one parent edge, atomically (K-16, #1864)', () => {
      type Edge = { object: string; revoked: boolean };
      const item = (id: string): EntityRef => ({ entityType: 'item', entityId: id });
      const box = (id: string): EntityRef => ({ entityType: 'box', entityId: id });
      const folder = (id: string): EntityRef => ({ entityType: 'folder', entityId: id });
      const stub = () => host.getScope(alice, t1, s1);
      const link = async (child: EntityRef, parent: EntityRef) =>
        (await stub()).invoke('testmod/link', { child, parent });
      const move = async (child: EntityRef, from: EntityRef, to: EntityRef) =>
        (await stub()).invoke('testmod/move', { child, from, to });
      const edges = async (child: EntityRef) =>
        (await stub()).invoke<Edge[]>('testmod/read-edges', {
          subject: `${child.entityType}:${child.entityId}`,
        });
      const relinked = async (child: EntityRef, type?: string) =>
        (await stub()).invoke<
          { entity_type: string; payload: unknown; actor: string; operation: string | null }[]
        >('testmod/read-relinked', { entityId: child.entityId, type });

      it('tombstones the old edge, writes the new one, and records ONE entity.relinked', async () => {
        await link(item('rl1'), box('rb1'));
        await move(item('rl1'), box('rb1'), box('rb2'));
        // Exactly one live edge; the old one is kept as K-21 evidence, never deleted.
        expect(await edges(item('rl1'))).toEqual([
          { object: 'box:rb1', revoked: true },
          { object: 'box:rb2', revoked: false },
        ]);
        const events = await relinked(item('rl1'));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          entity_type: 'item',
          operation: 'testmod/move',
          payload: { child: item('rl1'), from: box('rb1'), to: box('rb2') },
        });
        expect(JSON.parse(events[0]!.actor)).toBe(alice); // a principal actor is its bare id
      });

      it.each([...KERNEL_AUTHORED_EVENT_TYPES])('ctx.emit refuses the kernel-authored type %s', async (type) => {
        await expectRefusal(
          (await stub()).invoke('testmod/emit-type', { type }),
          'validation_failed',
          /the kernel authors that event type itself/,
        );
      });

      it.each([...KERNEL_AUTHORED_EVENT_TYPES])(
        'emptying the exported list first does not unlock %s',
        async (type) => {
          await expectRefusal(
            (await stub()).invoke('testmod/forge-after-mutating', { type }),
            'validation_failed',
            /the kernel authors that event type itself/,
          );
        },
      );

      it('the twin: an ordinary type still emits — and relink still writes its own event', async () => {
        await (await stub()).invoke('testmod/emit-type', { type: 'testmod.ordinary' });
        await link(item('rl-twin'), box('rb1'));
        await move(item('rl-twin'), box('rb1'), box('rb2'));
        expect(await relinked(item('rl-twin'))).toHaveLength(1);
      });

      it('refuses a `from` that is not a live parent with conflict — and its twin moves', async () => {
        await link(item('rl2'), box('rb1'));
        // Never a parent.
        await expectRefusal(move(item('rl2'), box('rb9'), box('rb2')), 'conflict', /not a live parent/);
        // Once a parent, since moved away: a tombstone is not an edge to move.
        await move(item('rl2'), box('rb1'), box('rb2'));
        await expectRefusal(move(item('rl2'), box('rb1'), box('rb3')), 'conflict', /not a live parent/);
        expect(await edges(item('rl2'))).toEqual([
          { object: 'box:rb1', revoked: true },
          { object: 'box:rb2', revoked: false },
        ]);
        expect(await relinked(item('rl2'))).toHaveLength(1);
      });

      /**
       * Parent edges `ctx.link` could never write today — an undeclared relation, an expiry —
       * planted the only way the platform can: a restore of an edited dump.
       */
      const plant = async (
        rows: { subject: string; object: string; expires_at?: string; revoked_at?: string }[],
      ) => {
        const dump = await host.admin.exportScope(staff, t1, s1);
        const table = dump.tables.find((t) => t.name === '_substrat_tuples')!;
        for (const r of rows) {
          const cells: Record<string, unknown> = { relation: 'parent', ...r };
          table.rows.push(table.columns.map((c) => cells[c] ?? null));
        }
        await host.restoreScope(staff, t1, s1, dump);
      };

      it('moves out of an edge whose relation is no longer declared — an edge that grants stays movable', async () => {
        // The walk expands every live parent edge, declared or not, so refusing this move
        // would trap whatever access the edge carries.
        await plant([{ subject: 'item:rl-ud', object: 'widget:w9' }]);
        await move(item('rl-ud'), { entityType: 'widget', entityId: 'w9' }, box('rb1'));
        expect(await edges(item('rl-ud'))).toEqual([
          { object: 'box:rb1', revoked: false },
          { object: 'widget:w9', revoked: true },
        ]);
      });

      it('refuses an expired `from` with conflict — it is no longer a parent the walk sees', async () => {
        await plant([{ subject: 'item:rl-ex', object: 'box:rb1', expires_at: '2000-01-01T00:00:00.000Z' }]);
        await expectRefusal(move(item('rl-ex'), box('rb1'), box('rb2')), 'conflict', /not a live parent/);
        expect(await relinked(item('rl-ex'))).toEqual([]);
      });

      it('a revive is unconditional: link clears an expiry as well as a tombstone', async () => {
        await plant([
          // Tombstoned AND expired, the shape a restored dump can hold.
          {
            subject: 'item:rl-rv1',
            object: 'box:rb1',
            revoked_at: '2001-01-01T00:00:00.000Z',
            expires_at: '2000-01-01T00:00:00.000Z',
          },
          // Expired only: not revoked, and still not a parent the walk sees.
          { subject: 'item:rl-rv2', object: 'box:rb1', expires_at: '2000-01-01T00:00:00.000Z' },
        ]);
        await link(item('rl-rv1'), box('rb1'));
        await link(item('rl-rv2'), box('rb1'));
        const table = (await host.admin.exportScope(staff, t1, s1)).tables.find(
          (t) => t.name === '_substrat_tuples',
        )!;
        const col = (name: string) => table.columns.indexOf(name);
        for (const id of ['rl-rv1', 'rl-rv2']) {
          const row = table.rows.find((r) => r[col('subject')] === `item:${id}`)!;
          expect([row[col('revoked_at')], row[col('expires_at')]]).toEqual([null, null]);
          // Access resumed, so each revive is recorded; the proof that it is live is that a
          // relink from it now succeeds.
          expect(await relinked(item(id), 'entity.linked')).toHaveLength(1);
          await move(item(id), box('rb1'), box('rb2'));
        }
      });

      it('link and relink leave a live edge permanent: a future expiry is cleared, silently', async () => {
        const FUTURE = '2999-01-01T00:00:00.000Z';
        await plant([
          { subject: 'item:rl-fx1', object: 'box:rb1', expires_at: FUTURE }, // link target
          { subject: 'item:rl-fx2', object: 'box:rb1' }, // relink from…
          { subject: 'item:rl-fx2', object: 'box:rb2', expires_at: FUTURE }, // …onto this
          { subject: 'item:rl-fx3', object: 'box:rb1' }, // the twin: plain and live
        ]);
        const expiry = async (subject: string, object: string) => {
          const table = (await host.admin.exportScope(staff, t1, s1)).tables.find(
            (t) => t.name === '_substrat_tuples',
          )!;
          const col = (name: string) => table.columns.indexOf(name);
          const row = table.rows.find(
            (r) => r[col('subject')] === subject && r[col('object')] === object,
          )!;
          return { expires: row[col('expires_at')], revoked: row[col('revoked_at')] };
        };

        await link(item('rl-fx1'), box('rb1'));
        expect(await expiry('item:rl-fx1', 'box:rb1')).toEqual({ expires: null, revoked: null });
        // Access never stopped, so this is not a revive: nothing is recorded.
        expect(await relinked(item('rl-fx1'), 'entity.linked')).toEqual([]);

        await move(item('rl-fx2'), box('rb1'), box('rb2'));
        expect(await expiry('item:rl-fx2', 'box:rb2')).toEqual({ expires: null, revoked: null });
        expect(await relinked(item('rl-fx2'), 'entity.linked')).toEqual([]);
        expect(await relinked(item('rl-fx2'))).toHaveLength(1); // the move itself

        await link(item('rl-fx3'), box('rb1'));
        expect(await expiry('item:rl-fx3', 'box:rb1')).toEqual({ expires: null, revoked: null });
        expect(await relinked(item('rl-fx3'), 'entity.linked')).toEqual([]);
      });

      it('refuses a `to` that link could not write — and leaves the old edge intact', async () => {
        await link(item('rl3'), box('rb1'));
        await expectRefusal(
          move(item('rl3'), box('rb1'), { entityType: 'widget', entityId: 'w1' }), // declared nowhere
          'validation_failed',
          /^ctx\.relink: undeclared entity relation: item → widget/,
        );
        expect(await edges(item('rl3'))).toEqual([{ object: 'box:rb1', revoked: false }]);
        expect(await relinked(item('rl3'))).toEqual([]);
      });

      it('refuses a malformed or reserved ref at any of the three ends', async () => {
        await link(item('rl4'), box('rb1'));
        const bad: EntityRef[] = [
          { entityType: 'bo:x', entityId: 'rb1' },
          { entityType: 'scope', entityId: 'rb1' },
          { entityType: 'box', entityId: 'r b1' },
        ];
        for (const b of bad) {
          for (const args of [
            [b, box('rb1'), box('rb2')],
            [item('rl4'), b, box('rb2')],
            [item('rl4'), box('rb1'), b],
          ] as const) {
            await expectRefusal(move(...args), 'validation_failed', /^ctx\.relink: malformed entity ref/);
          }
        }
        expect(await edges(item('rl4'))).toEqual([{ object: 'box:rb1', revoked: false }]);
      });

      it('from === to is a no-op: nothing written, nothing emitted', async () => {
        await link(item('rl5'), box('rb1'));
        await move(item('rl5'), box('rb1'), box('rb1'));
        expect(await edges(item('rl5'))).toEqual([{ object: 'box:rb1', revoked: false }]);
        expect(await relinked(item('rl5'))).toEqual([]);
      });

      it('moves only `from` on a multi-parent entity, including into a parent it already has', async () => {
        await link(item('rl6'), box('rb1'));
        await link(item('rl6'), box('rb2'));
        await move(item('rl6'), box('rb1'), box('rb3'));
        expect(await edges(item('rl6'))).toEqual([
          { object: 'box:rb1', revoked: true },
          { object: 'box:rb2', revoked: false },
          { object: 'box:rb3', revoked: false },
        ]);
        // Into a parent it already has: the move still happened, so it is still recorded.
        await move(item('rl6'), box('rb3'), box('rb2'));
        expect(await edges(item('rl6'))).toEqual([
          { object: 'box:rb1', revoked: true },
          { object: 'box:rb2', revoked: false },
          { object: 'box:rb3', revoked: true },
        ]);
        expect(await relinked(item('rl6'))).toHaveLength(2);
      });

      /**
       * The documented way to DETACH one parent of a multi-parent child (#2044): relink it
       * onto a parent it already has. ticket0 takes a conversation's public thread off a
       * widget session this way, so it is contract, not an accident of `writeEdge`. The
       * expiries are planted (only a restore can hold one) to pin what the verb does to
       * them: `to` is left permanent, as every edge a verb leaves live is, and a bystander
       * parent keeps its own.
       */
      it('relink onto a live parent detaches `from` only: `to` left live and permanent, others untouched', async () => {
        const FUTURE = '2999-01-01T00:00:00.000Z';
        await plant([
          { subject: 'item:rl-dt', object: 'box:rb1' }, // from
          { subject: 'item:rl-dt', object: 'box:rb2', expires_at: FUTURE }, // to, already live
          { subject: 'item:rl-dt', object: 'box:rb3', expires_at: FUTURE }, // a bystander
        ]);
        await move(item('rl-dt'), box('rb1'), box('rb2'));
        const table = (await host.admin.exportScope(staff, t1, s1)).tables.find(
          (t) => t.name === '_substrat_tuples',
        )!;
        const col = (name: string) => table.columns.indexOf(name);
        const rows = table.rows
          .filter((r) => r[col('subject')] === 'item:rl-dt')
          .map((r) => ({
            object: r[col('object')],
            revoked: r[col('revoked_at')] !== null,
            expires: r[col('expires_at')],
          }))
          .sort((x, y) => String(x.object).localeCompare(String(y.object)));
        expect(rows).toEqual([
          { object: 'box:rb1', revoked: true, expires: null },
          { object: 'box:rb2', revoked: false, expires: null },
          { object: 'box:rb3', revoked: false, expires: FUTURE },
        ]);
        // One move, recorded as one; the live `to` was neither revived nor re-announced.
        const events = await relinked(item('rl-dt'));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ payload: { child: item('rl-dt'), from: box('rb1'), to: box('rb2') } });
        expect(await relinked(item('rl-dt'), 'entity.linked')).toEqual([]);
      });

      it('link revives an edge relink moved away from — INSERT OR IGNORE would have kept it dead', async () => {
        await link(item('rl7'), box('rb1'));
        // The twin first: a first-time link records nothing, as it never has.
        expect(await relinked(item('rl7'), 'entity.linked')).toEqual([]);
        await move(item('rl7'), box('rb1'), box('rb2'));
        await link(item('rl7'), box('rb1'));
        // A revive resumes access a move stopped, so it is recorded: once, on the child.
        const revives = await relinked(item('rl7'), 'entity.linked');
        expect(revives).toHaveLength(1);
        expect(revives[0]).toMatchObject({
          entity_type: 'item',
          operation: 'testmod/link',
          payload: { child: item('rl7'), parent: box('rb1') },
        });
        // Linking a live edge again is still a no-op: no second event.
        await link(item('rl7'), box('rb1'));
        expect(await relinked(item('rl7'), 'entity.linked')).toHaveLength(1);
        expect(await edges(item('rl7'))).toEqual([
          { object: 'box:rb1', revoked: false },
          { object: 'box:rb2', revoked: false },
        ]);
        // …and a move back onto a tombstone revives it the same way.
        await move(item('rl7'), box('rb2'), box('rb4'));
        await move(item('rl7'), box('rb4'), box('rb2'));
        // That revive is part of a move, which entity.relinked already records.
        expect(await relinked(item('rl7'), 'entity.linked')).toHaveLength(1);
        expect(await edges(item('rl7'))).toEqual([
          { object: 'box:rb1', revoked: false },
          { object: 'box:rb2', revoked: false },
          { object: 'box:rb4', revoked: true },
        ]);
      });

      it('an operation that throws after relinking leaves the old edge live and emits nothing', async () => {
        await link(item('rl8'), box('rb1'));
        await expect(
          (await stub()).invoke('testmod/move-then-throw', {
            child: item('rl8'),
            from: box('rb1'),
            to: box('rb2'),
          }),
        ).rejects.toThrow(/boom after relink/);
        expect(await edges(item('rl8'))).toEqual([{ object: 'box:rb1', revoked: false }]);
        expect(await relinked(item('rl8'))).toEqual([]);
      });

      it('a relink inside a caught ctx.atomic is undone with it (#770)', async () => {
        await link(item('rl9'), box('rb1'));
        await expect(
          (await stub()).invoke('testmod/move-in-caught-atomic', {
            child: item('rl9'),
            from: box('rb1'),
            to: box('rb2'),
          }),
        ).resolves.toEqual({ caught: 'inner boom' });
        expect(await edges(item('rl9'))).toEqual([{ object: 'box:rb1', revoked: false }]);
        expect(await relinked(item('rl9'))).toEqual([]);
      });

      describe('cycles', () => {
        // fr ← f1 ← f2 ← f3, and a sibling subtree fr ← f4.
        beforeAll(async () => {
          await link(folder('f1'), folder('fr'));
          await link(folder('f2'), folder('f1'));
          await link(folder('f3'), folder('f2'));
          await link(folder('f4'), folder('fr'));
        });

        it('refuses a move beneath its own descendant, or onto itself', async () => {
          await expectRefusal(
            move(folder('f1'), folder('fr'), folder('f3')),
            'validation_failed',
            /its own ancestor/,
          );
          await expectRefusal(
            move(folder('f1'), folder('fr'), folder('f1')),
            'validation_failed',
            /its own ancestor/,
          );
          expect(await edges(folder('f1'))).toEqual([{ object: 'folder:fr', revoked: false }]);
        });

        it('the twin: a move into a sibling subtree is allowed', async () => {
          await move(folder('f2'), folder('f1'), folder('f4'));
          expect(await edges(folder('f2'))).toEqual([
            { object: 'folder:f1', revoked: true },
            { object: 'folder:f4', revoked: false },
          ]);
          // …and the subtree came with it: f1 is no longer above f3, so f1 may now move
          // beneath f3 without a cycle.
          await move(folder('f1'), folder('fr'), folder('f3'));
        });

        it('terminates on a graph that is already cyclic', async () => {
          // `link` refuses a cycle too now (#1875), so the only way one can exist is a
          // restored dump — c1 ⇄ c2, planted the same way an undeclared or expired edge is.
          await plant([
            { subject: 'folder:c1', object: 'folder:c2' },
            { subject: 'folder:c2', object: 'folder:c1' },
          ]);
          await link(folder('cx'), folder('fr'));
          await move(folder('cx'), folder('fr'), folder('c1'));
          expect(await edges(folder('cx'))).toEqual([
            { object: 'folder:c1', revoked: false },
            { object: 'folder:fr', revoked: true },
          ]);
          // Moving a member of the cycle beneath itself is still refused.
          await expectRefusal(
            move(folder('c1'), folder('c2'), folder('cx')),
            'validation_failed',
            /its own ancestor/,
          );
        });
      });

      /**
       * #1875: `ctx.link` refuses a cycle the same way `ctx.relink` does, via the same shared
       * walk (`entity-edges.ts`'s `assertNoCycle`) — a behaviour change to a shipped verb, since
       * a module that already wrote one (by accident) now fails where it used to succeed.
       */
      describe("link refuses a cycle, sharing relink's walk (#1875)", () => {
        // lr ← l1 ← l2, and a sibling subtree lr ← l3.
        beforeAll(async () => {
          await link(folder('l1'), folder('lr'));
          await link(folder('l2'), folder('l1'));
          await link(folder('l3'), folder('lr'));
        });

        it('refuses linking a parent that is the child itself', async () => {
          await expectRefusal(
            link(folder('l1'), folder('l1')),
            'validation_failed',
            /its own ancestor/,
          );
          expect(await edges(folder('l1'))).toEqual([{ object: 'folder:lr', revoked: false }]);
        });

        it('refuses linking into its own descendant', async () => {
          // lr is an ancestor of l2 (lr ← l1 ← l2); linking lr under l2 would make lr its own
          // descendant.
          await expectRefusal(
            link(folder('lr'), folder('l2')),
            'validation_failed',
            /its own ancestor/,
          );
          expect(await edges(folder('lr'))).toEqual([]);
        });

        it('the twin: a link into a sibling subtree still succeeds', async () => {
          await link(folder('l2'), folder('l3'));
          expect(await edges(folder('l2'))).toEqual([
            { object: 'folder:l1', revoked: false },
            { object: 'folder:l3', revoked: false },
          ]);
        });

        it('an already-cyclic graph (planted via export/restore) terminates instead of looping', async () => {
          // `link` refuses a cycle now, so the only way one exists is a restored dump.
          await plant([
            { subject: 'folder:lc1', object: 'folder:lc2' },
            { subject: 'folder:lc2', object: 'folder:lc1' },
          ]);
          await link(folder('lc3'), folder('lr'));
          // lc1's own chain (lc1 → lc2 → lc1 → …) never reaches lc3, so this still succeeds —
          // the point is that the walk finishes at all instead of hanging on the cycle.
          await link(folder('lc3'), folder('lc1'));
          expect(await edges(folder('lc3'))).toEqual([
            { object: 'folder:lc1', revoked: false },
            { object: 'folder:lr', revoked: false },
          ]);
          // A member of the cycle still refuses becoming its own ancestor.
          await expectRefusal(
            link(folder('lc1'), folder('lc1')),
            'validation_failed',
            /its own ancestor/,
          );
        });
      });

      it('a tombstone survives export, restore and snapshot — never resurrected', async () => {
        await link(item('rl10'), box('rb1'));
        await move(item('rl10'), box('rb1'), box('rb2'));
        const tupleRows = (dump: ScopeDump) => {
          const table = dump.tables.find((t) => t.name === '_substrat_tuples')!;
          const col = (name: string) => table.columns.indexOf(name);
          return table.rows
            .filter((r) => r[col('subject')] === 'item:rl10')
            .map((r) => ({ object: r[col('object')], revoked: r[col('revoked_at')] !== null }))
            .sort((a, b) => String(a.object).localeCompare(String(b.object)));
        };
        const expected = [
          { object: 'box:rb1', revoked: true },
          { object: 'box:rb2', revoked: false },
        ];
        const backup = await host.admin.exportScope(staff, t1, s1);
        expect(tupleRows(backup)).toEqual(expected);

        await host.restoreScope(staff, t1, s1, backup);
        expect(await edges(item('rl10'))).toEqual(expected);

        const snapId = await host.snapshotScope(staff, t1, s1);
        expect(tupleRows(await host.admin.exportScope(staff, t1, snapId))).toEqual(expected);
      });
    });

    it('dispatches events to consumers, cascading, exactly once per (event, consumer)', async () => {
      const stub = await host.getScope(alice, t1, s1);
      await stub.invoke('flow/produce');
      const log = await stub.invoke<{ event_id: string; type: string }[]>('flow/log');
      expect(log.map((r) => r.type).sort()).toEqual(['flow.step1', 'flow.step2']);
      const deliveries = await stub.invoke<{ event_id: string; error: string | null }[]>(
        'flow/deliveries',
      );
      expect(deliveries).toHaveLength(2);
      expect(deliveries.every((d) => d.error === null)).toBe(true);

      await stub.invoke('flow/produce');
      const log2 = await stub.invoke<{ event_id: string; type: string }[]>('flow/log');
      expect(log2).toHaveLength(4); // two new, none duplicated
      await expect(stub.invoke('flow/deliveries')).resolves.toHaveLength(4);
    });

    it('runs consumers under a system actor — consumer-emitted events carry it', async () => {
      const stub = await host.getScope(alice, t1, s1);
      const actors = await stub.invoke<{ actor: string; operation: string | null }[]>(
        'flow/step2-actors',
      );
      expect(actors.length).toBeGreaterThan(0);
      for (const row of actors) {
        expect(JSON.parse(row.actor)).toEqual({ system: '@test/flow' });
        // #1231: a consumer runs on behalf of NO operation, and the row says so —
        // NULL, never a synthesized pseudo-name that would pollute the dimension.
        expect(row.operation).toBeNull();
      }
    });

    // -- tenant registry + lifecycle (control-plane.md §4.1) -----------------

    /**
     * #1237 — placed at the end of the flow cases deliberately. These provision their
     * own scopes (the shared one is where the dispatch cases assert exact row counts),
     * and a scope provisioned earlier adds directory audit rows that push an older
     * entry out of a bounded `auditLog` window upstream.
     */
    it('records WHY a consumer-emitted event exists, and nothing where there is no cause (#1237)', async () => {
      // Its own scope: the shared one is where the dispatch tests assert exact row
      // counts, and an extra `flow/produce` there would move them.
      const sCause = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sCause, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sCause);
      const stub = await host.getScope(alice, t1, sCause);
      await stub.invoke('flow/produce');

      const rows = (await stub.invoke('flow/causes')) as {
        id: string;
        type: string;
        operation: string | null;
        caused_by: string | null;
      }[];
      const step1 = rows.find((r) => r.type === 'flow.step1')!;
      const step2 = rows.find((r) => r.type === 'flow.step2')!;

      // The operation's own event has no cause. Null here is the ordinary case — an
      // operation emitted it directly — not a gap in the recording.
      expect(step1.operation).toBe('flow/produce');
      expect(step1.caused_by).toBeNull();

      // THE EDGE. A consumer emit records no operation, so before this column the
      // trail from step2 back to step1 was simply not written down and a backwards
      // walk stopped at the first consumer hop.
      expect(step2.operation).toBeNull();
      expect(step2.caused_by).toBe(step1.id);

      // And the pair is what identifies a consumer emit at all: `operation` alone is
      // null both for a consumer and for a row written before that column existed.
      expect(step2.operation === null && step2.caused_by !== null).toBe(true);
    });

    it('expands a real event into what it set off (#1237)', async () => {
      // The forward end-to-end half. `walkEventEffects`'s own suite pins the delivery
      // states over a hand-built table; this proves the wiring — that a tree produced
      // by an actual dispatch is walkable through the platform verb, on both adapters,
      // WITH the delivery rows the same dispatch wrote.
      const sTree = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sTree, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sTree);
      const stub = await host.getScope(alice, t1, sTree);
      await stub.invoke('flow/produce');

      const rows = (await stub.invoke('flow/causes')) as { id: string; type: string }[];
      const step1 = rows.find((r) => r.type === 'flow.step1')!;

      const tree = await host.admin.eventEffects(staff, t1, sTree, {
        eventId: eventId.parse(step1.id),
      });
      expect(tree.terminal).toBe('complete');
      expect(tree.root!.event.type).toBe('flow.step1');
      // The consumer that handled it is named, with the delivery the dispatch recorded.
      expect(tree.root!.deliveries.map((d) => d.consumer)).toContain('@test/flow');
      expect(tree.root!.deliveries.every((d) => d.state === 'delivered')).toBe(true);
      // …and the event that consumer emitted hangs off it, which is the whole tree.
      expect(tree.root!.effects.map((e) => e.event.type)).toEqual(['flow.step2']);
      expect(tree.count).toBe(2);
    });

    it('facets by INVOCATION, the dimension #1231 could not have (#1237)', async () => {
      // #1231 named the signals vocabulary — tenant, scope, vertical, version,
      // operation, event type, connection — and could not name the call, because until
      // the invocation id existed there was nothing to group on. Now "which calls did
      // the most" is a query rather than a guess.
      const sFacet = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sFacet, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sFacet);
      const stub = await host.getScope(alice, t1, sFacet);

      const busy = ulid();
      await stub.invoke('flow/produce', undefined, { invocationId: busy });
      await stub.invoke('flow/produce', undefined, { invocationId: ulid() });

      const facet = await host.admin.facetEvents(staff, t1, sFacet, {
        groupBy: { kind: 'invocation' },
      });
      // Each call emitted its own event plus its consumer's, so two buckets of two.
      const buckets = facet.buckets.filter((b) => b.value !== null);
      expect(buckets).toHaveLength(2);
      expect(buckets.every((b) => b.count === 2)).toBe(true);
      expect(buckets.map((b) => b.value)).toContain(busy);
    });

    it('stamps every event of ONE call with the invocation, consumers included (#1237)', async () => {
      // The join the spine could not make. `causedBy` links one event to one other;
      // this groups everything a single call did — and a consumer's emit belongs to it,
      // because dispatch runs in the same post-commit tail.
      const sInv = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sInv, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sInv);
      const stub = await host.getScope(alice, t1, sInv);

      const first = ulid();
      await stub.invoke('flow/produce', undefined, { invocationId: first });

      const rows = (await stub.invoke('flow/invocations')) as {
        type: string;
        invocation_id: string | null;
      }[];
      expect(rows).toHaveLength(2);
      // BOTH: the operation's own event, and the one its consumer emitted.
      expect(rows.map((r) => r.invocation_id)).toEqual([first, first]);

      // A SECOND call does not inherit the first's id — the field is cleared after each
      // invocation, which is the leak that would otherwise file one call's work under
      // another's.
      const second = ulid();
      await stub.invoke('flow/produce', undefined, { invocationId: second });
      const after = (await stub.invoke('flow/invocations')) as {
        type: string;
        invocation_id: string | null;
      }[];
      expect(after).toHaveLength(4);
      expect(new Set(after.map((r) => r.invocation_id))).toEqual(new Set([first, second]));
    });

    it('reads one call back whole through the platform verb, and only that call (#1237)', async () => {
      // `readInvocation`'s own suite pins siblings, ordering and truncation over a
      // hand-built table; this proves the wiring — that ids stamped by a real dispatch
      // come back through `invocationEvents` on both adapters, the consumer's emit with them.
      const sRead = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sRead, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sRead);
      const stub = await host.getScope(alice, t1, sRead);

      const wanted = ulid();
      await stub.invoke('flow/produce', undefined, { invocationId: wanted });
      await stub.invoke('flow/produce', undefined, { invocationId: ulid() });

      const read = await host.admin.invocationEvents(staff, t1, sRead, { invocationId: wanted });
      expect(read.truncated).toBe(false);
      // Oldest first: the operation's event, then the one its consumer emitted.
      expect(read.events.map((e) => e.type)).toEqual(['flow.step1', 'flow.step2']);
      expect(read.events.every((e) => e.invocationId === wanted)).toBe(true);

      // The cap says so rather than presenting half a call as the whole of it.
      const cut = await host.admin.invocationEvents(staff, t1, sRead, { invocationId: wanted, limit: 1 });
      expect(cut.events).toHaveLength(1);
      expect(cut.truncated).toBe(true);
    });

    it('records no invocation id when the caller carried none (#1237)', async () => {
      // A seed, a test, an internal call. Null is the honest answer — not an invented
      // id, which would group unrelated work under one call.
      const sNone = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sNone, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sNone);
      const stub = await host.getScope(alice, t1, sNone);
      await stub.invoke('flow/produce');

      const rows = (await stub.invoke('flow/invocations')) as { invocation_id: string | null }[];
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.invocation_id === null)).toBe(true);
    });

    it('stamps every event of one call with the trace it carried, and the drain lifts it (§11)', async () => {
      // The key a trace is followed by into the lake. Read through the drain, so the column, the
      // stamp and the decode are all on the path: on the hosted adapter the trace crosses into the
      // object only as carried, since the request's async context does not.
      const sTrace = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sTrace, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sTrace);
      const stub = await host.getScope(alice, t1, sTrace);
      const first = '4bf92f3577b34da6a3ce929d0e0e4736';
      const second = 'a'.repeat(32);
      await stub.invoke('flow/produce', undefined, { invocationId: ulid(), traceId: first });
      // A second call carries its own: the first's is cleared with the call, not inherited.
      await stub.invoke('flow/produce', undefined, { invocationId: ulid(), traceId: second });
      // A value that is not a trace id is recorded as none, never as the text it was.
      await stub.invoke('flow/produce', undefined, { invocationId: ulid(), traceId: 'not-a-trace' });

      const drained = await host.admin.readUndrainedEvents(staff, t1, sTrace, 200);
      // Each call's own event and its consumer's, in order.
      expect(drained.map((e) => e.traceId ?? null)).toEqual([first, first, second, second, null, null]);
    });

    it('walks a real chain back to the operation that started it (#1237)', async () => {
      // The end-to-end half. `walkEventCause`'s own suite pins the five terminals over
      // a hand-built table; this proves the wiring — that a chain produced by an actual
      // dispatch is walkable through the platform verb, on both adapters.
      const sWalk = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sWalk, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sWalk);
      const stub = await host.getScope(alice, t1, sWalk);
      await stub.invoke('flow/produce');

      const rows = (await stub.invoke('flow/causes')) as { id: string; type: string }[];
      const step2 = rows.find((r) => r.type === 'flow.step2')!;
      const step1 = rows.find((r) => r.type === 'flow.step1')!;

      const result = await host.admin.eventCause(staff, t1, sWalk, {
        eventId: eventId.parse(step2.id),
      });
      // Newest first, and the walk reaches the operation two hops up — the answer to
      // "why does this exist" that no amount of sampled telemetry can reconstruct.
      expect(result.chain.map((e) => e.id)).toEqual([step2.id, step1.id]);
      expect(result.terminal).toBe('operation');
      expect(result.chain.at(-1)!.operation).toBe('flow/produce');
      // The consumer hop itself records no operation; that is what made the trail
      // unfollowable before the cause was stored beside it.
      expect(result.chain[0]!.operation).toBeNull();
      expect(result.chain[0]!.causedBy).toBe(step1.id);

      // …and the SAME cause leaves for Tier 2 (#1334). Asserted here rather than in
      // the drain test because this is where a non-null cause exists: a directly
      // emitted event's `causedBy` is null, so a presence check over one of those
      // would pass just as well against a hard-coded `null` — which is exactly the
      // bug this covers. The drain shipped 16 of the outbox's 17 shippable columns
      // and dropped this one, so the lake's `caused_by` would have been null on
      // every row, reading as "nothing ever had a cause".
      const undrained = await host.admin.readUndrainedEvents(staff, t1, sWalk, 200);
      expect(undrained.find((e) => e.id === step2.id)?.causedBy).toBe(step1.id);
      // And null where there genuinely is no cause — the ordinary case, kept
      // distinguishable from the bug above by being asserted alongside it.
      expect(undrained.find((e) => e.id === step1.id)?.causedBy).toBeNull();
    });

    it('carries the invocation out to Tier 2, on BOTH adapters (#1237)', async () => {
      // The same class of bug as the `causedBy` drop above, and it happened again one
      // column later: the SQLite drain lifted `operation`, `version` and `causedBy` off
      // the row and not this one, so a self-hosted lake lost the call grouping entirely
      // while a hosted one kept it. `drainedEvent` requires the field, but the mapper
      // casts, so nothing typed caught it.
      //
      // Asserted against a NON-NULL id for the reason the cause is: a presence check
      // over a directly-emitted event would pass against a hard-coded null.
      const sShip = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sShip, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sShip);
      const stub = await host.getScope(alice, t1, sShip);

      const call = ulid();
      await stub.invoke('flow/produce', undefined, { invocationId: call });

      const undrained = await host.admin.readUndrainedEvents(staff, t1, sShip, 200);
      expect(undrained.length).toBeGreaterThanOrEqual(2);
      // Every event of the call, the consumer's emit included — the grouping is the
      // whole point, so one row carrying it is not enough.
      expect(undrained.map((e) => e.invocationId)).toEqual(undrained.map(() => call));
    });

    it('does not leak a delivered event\'s id onto a later unrelated emit (#1237)', async () => {
      // The failure mode of a field held on the host across a dispatch: left set, the
      // next operation's own event is stamped as caused by whatever was delivered
      // last — a recorded fact that is false, which is worse than recording nothing.
      const sLeak = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: sLeak, vertical: 'flow-vertical' });
      await host.admin.activateScope(staff, t1, sLeak);
      const stub = await host.getScope(alice, t1, sLeak);
      await stub.invoke('flow/produce'); // runs consumers, which set the field
      await stub.invoke('flow/produce'); // must not inherit it

      const rows = (await stub.invoke('flow/causes')) as {
        type: string;
        caused_by: string | null;
      }[];
      const producedDirectly = rows.filter((r) => r.type === 'flow.step1');
      expect(producedDirectly).toHaveLength(2);
      for (const row of producedDirectly) expect(row.caused_by).toBeNull();
      // …and both consumer emits still name their own cause, so clearing the field
      // did not simply turn the whole feature off.
      const reactions = rows.filter((r) => r.type === 'flow.step2');
      expect(reactions).toHaveLength(2);
      expect(new Set(reactions.map((r) => r.caused_by)).size).toBe(2);
    });

    // -- the invocation a DELIVERY belongs to (#1525) -------------------------
    //
    // #1237 put `invocation_id` on the outbox, which answers "which call emitted this
    // event". A delivery joins to that through `event_id`, so the tempting reading is
    // that deliveries needed nothing. What the event's id cannot say is which call
    // attempted the DELIVERY — and for an executor those come apart by design: attempt
    // one runs in the emitting call's post-commit tail, every retry after it in a drain
    // that is a different call or none at all.
    //
    // Each test takes its own scope: they assert over the whole delivery log they read.

    describe('the invocation a delivery belongs to (#1525)', () => {
      type DeliveryRow = { event_id: string; error: string | null; invocation_id: string | null };

      const flowScope = async (): Promise<ScopeId> => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'flow-vertical' });
        await host.admin.activateScope(staff, t1, s);
        return s;
      };

      it('stamps a consumer delivery with the invocation the call carried', async () => {
        const s = await flowScope();
        const stub = await host.getScope(alice, t1, s);
        const call = ulid();
        await stub.invoke('flow/produce', undefined, { invocationId: call });

        // The VALUE, not merely the column: a delivery that recorded null here would
        // satisfy every "the column exists" assertion and join to nothing.
        const rows = (await stub.invoke('flow/deliveries')) as DeliveryRow[];
        expect(rows).toHaveLength(2);
        expect(rows.map((r) => r.invocation_id)).toEqual([call, call]);

        // A SECOND call is a second id. The field is cleared after each invocation
        // (#1237), so a leak would file this call's deliveries under the previous one
        // — which a single-call assertion cannot see.
        const next = ulid();
        await stub.invoke('flow/produce', undefined, { invocationId: next });
        const after = (await stub.invoke('flow/deliveries')) as DeliveryRow[];
        expect(after).toHaveLength(4);
        expect(after.filter((r) => r.invocation_id === call)).toHaveLength(2);
        expect(after.filter((r) => r.invocation_id === next)).toHaveLength(2);
      });

      it('records null when the caller carried no invocation, and still delivers', async () => {
        // A seed, a test, an internal call. Null is the honest answer — and the
        // delivery itself must still happen and still be journalled, since a drain that
        // failed because no id was carried is a far worse outcome than an unjoined row.
        // The positive twin above shares this mechanism, so breaking the write reddens
        // that one rather than leaving both green on a column nobody fills.
        const s = await flowScope();
        const stub = await host.getScope(alice, t1, s);
        await stub.invoke('flow/produce');

        const rows = (await stub.invoke('flow/deliveries')) as DeliveryRow[];
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.invocation_id === null)).toBe(true);
        expect(rows.every((r) => r.error === null)).toBe(true);
      });

      it('carries the delivery\'s invocation out through the effects walk', async () => {
        // The column is written; this is what makes it reachable. `walkEventEffects`
        // is the read that renders a delivery, so a column added to the store and
        // missed there would leave the join invisible to every surface that shows one.
        const s = await flowScope();
        const stub = await host.getScope(alice, t1, s);
        const call = ulid();
        await stub.invoke('flow/produce', undefined, { invocationId: call });

        const rows = (await stub.invoke('flow/causes')) as { id: string; type: string }[];
        const step1 = rows.find((r) => r.type === 'flow.step1')!;
        const tree = await host.admin.eventEffects(staff, t1, s, {
          eventId: eventId.parse(step1.id),
        });
        expect(tree.root!.deliveries).not.toHaveLength(0);
        expect(tree.root!.deliveries.every((d) => d.invocationId === call)).toBe(true);
      });

      it('stamps an executor delivery with the call whose tail ran it', async () => {
        // Executors are the half the event's own id could never have covered. On the
        // hosted adapter this journal is written from the COORDINATOR over an RPC, so
        // there is no ambient field to read and the id has to survive the hop.
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: s,
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, s);
        const stub = await host.getScope(alice, t1, s);

        const call = ulid();
        await stub.invoke('connector/request-effect', { tag: 'inv-ok' }, { invocationId: call });

        const emitted = await host.admin.invocationEvents(staff, t1, s, { invocationId: call });
        const requested = emitted.events.find((e) => e.type === 'effect.requested')!;
        const tree = await host.admin.eventEffects(staff, t1, s, { eventId: requested.id });
        const delivery = tree.root!.deliveries.find((d) => d.consumer === 'executor:flaky-effector');
        expect(delivery).toBeDefined();
        expect(delivery!.state).toBe('delivered');
        expect(delivery!.invocationId).toBe(call);
      });

      it('files a RETRY under the call that re-attempted it, not the one that emitted', async () => {
        // The test that proves this column is not a copy of the outbox's. A doomed
        // executor is attempted once in the emitting call's tail and once more on a
        // drain — and the drain is not a call. So the dead row's event still names the
        // request that produced it while the attempt that gave up names none, which is
        // exactly the pair `DeadLetter` could not previously tell apart.
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, {
          tenantId: t1,
          scopeId: s,
          vertical: 'connector-vertical',
        });
        await host.admin.activateScope(staff, t1, s);
        const stub = await host.getScope(alice, t1, s);

        const call = ulid();
        await stub.invoke('connector/request-doomed', { tag: 'inv-doomed' }, { invocationId: call });
        // maxAttempts 2: attempt one ran inline under `call`, attempt two runs here.
        expect((await host.drainDue(t1, s)).deadLettered).toBe(1);

        const page = await host.admin.deadLetters(staff, t1, s, {});
        const dead = page.entries.find((d) => d.consumer === 'executor:doomed-effector')!;
        expect(dead).toBeDefined();
        // The EVENT still joins to the request that emitted it…
        expect(dead.invocationId).toBe(call);
        // …and the ATTEMPT that gave up names no call, because a drain is not one. An
        // implementation that copied the event's id here would read `call` and claim a
        // request had done something it did not do.
        expect(dead.attemptInvocationId).toBeNull();
      });
    });

    it('creates a tenant record, idempotently; only real creates are audited', async () => {
      await host.admin.createTenant(staff, { id: t3, slug: 'acme-co', name: 'Acme Co' });
      await host.admin.createTenant(staff, { id: t3, slug: 'acme-co', name: 'Acme Co' }); // no-op
      expect(await host.admin.getTenant(staff, t3)).toMatchObject({
        id: t3,
        slug: 'acme-co',
        name: 'Acme Co',
        status: 'active',
      });
      expect((await host.admin.listTenants(staff)).filter((x) => x.id === t3)).toHaveLength(1);
      const creates = (await host.admin.auditLog(staff, { tenantId: t3 })).filter(
        (r) => r.action === 'createTenant',
      );
      expect(creates).toHaveLength(1); // the idempotent no-op left no row
      expect(creates[0]!.actor).toBe(staff);
    });

    it('suspends a tenant: getScope fails closed for its scopes; reactivation restores (§4.1)', async () => {
      await host.provisionScope(staff, { tenantId: t3, scopeId: s3, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, s3);
      await expect(host.getScope(alice, t3, s3)).resolves.toBeDefined();

      await host.admin.setTenantStatus(staff, t3, 'suspended');
      await expectRefusal(host.getScope(alice, t3, s3), 'conflict', /tenant not active/);

      await host.admin.setTenantStatus(staff, t3, 'active');
      await expect(host.getScope(alice, t3, s3)).resolves.toBeDefined();
    });

    it('records setTenantStatus with before/after status', async () => {
      const transitions = (await host.admin.auditLog(staff, { tenantId: t3 })).filter(
        (r) => r.action === 'setTenantStatus',
      );
      expect(transitions.length).toBeGreaterThanOrEqual(2);
      const suspend = transitions.find(
        (r) => (r.after as { status: string }).status === 'suspended',
      )!;
      expect((suspend.before as { status: string }).status).toBe('active');
    });

    it('rejects a status transition on an unknown tenant', async () => {
      await expectRefusal(host.admin.setTenantStatus(staff, tenantId.parse(ulid()), 'suspended'), 'not_found');
    });

    it('renames a tenant display name — audited with before/after, slug untouched', async () => {
      const before = (await host.admin.getTenant(staff, t3))!;
      await host.admin.setTenantName(staff, t3, 'Renamed Co');
      const after = (await host.admin.getTenant(staff, t3))!;
      expect(after.name).toBe('Renamed Co');
      expect(after.slug).toBe(before.slug); // the slug is immutable by omission

      const renames = (await host.admin.auditLog(staff, { tenantId: t3 })).filter(
        (r) => r.action === 'setTenantName',
      );
      expect(renames).toHaveLength(1);
      expect((renames[0]!.before as { name: string }).name).toBe(before.name);
      expect((renames[0]!.after as { name: string }).name).toBe('Renamed Co');

      // Renaming to the current name is a no-op and leaves no audit row.
      await host.admin.setTenantName(staff, t3, 'Renamed Co');
      expect(
        (await host.admin.auditLog(staff, { tenantId: t3 })).filter((r) => r.action === 'setTenantName'),
      ).toHaveLength(1);

      await expectRefusal(host.admin.setTenantName(staff, tenantId.parse(ulid()), 'Ghost'), 'not_found');
    });

    // -- scope lifecycle (control-plane.md §4.2) ------------------------------

    it('suspend/unsuspend a scope gates getScope for that scope alone (§4.2)', async () => {
      // s3 is active (reactivated above). Suspending it fails closed…
      await host.admin.suspendScope(staff, t3, s3);
      await expectRefusal(host.getScope(alice, t3, s3), 'conflict', /scope not active/);
      // …while a sibling scope under the same tenant is untouched.
      const sibling = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: sibling, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, sibling);
      await expect(host.getScope(alice, t3, sibling)).resolves.toBeDefined();
      // Unsuspend restores.
      await host.admin.unsuspendScope(staff, t3, s3);
      await expect(host.getScope(alice, t3, s3)).resolves.toBeDefined();
    });

    describe('a scope whose stores a deletion is fencing cannot come back (D-71)', () => {
      const archivedScope = async (status: 'active' | 'archived' = 'archived') => {
        const tenant = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tenant, slug: `fenced-${ulid().toLowerCase()}`, name: 'Fenced' });
        const scope = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: scope, jurisdiction: 'eu' });
        await host.admin.activateScope(staff, tenant, scope);
        if (status === 'archived') await host.admin.archiveScope(staff, tenant, scope);
        return { tenant, scope };
      };

      it('an unarchive that got in first wins: nothing is marked, and the scope stays live', async () => {
        const { tenant, scope } = await archivedScope();
        await host.admin.unarchiveScope(staff, tenant, scope);
        await expectRefusal(host.admin.markScopeStoresFenced(staff, tenant, scope), 'conflict', /not archived/);
        expect(await host.admin.scopeStoresFencedAt(staff, tenant, scope)).toBeNull();
        expect((await host.admin.getScopeRecord(staff, tenant, scope))?.status).toBe('active');
      });

      it('once marked, an unarchive refuses naming a new scope, a retry answers as before, and it is audited once', async () => {
        const { tenant, scope } = await archivedScope();
        await host.admin.markScopeStoresFenced(staff, tenant, scope);
        await host.admin.markScopeStoresFenced(staff, tenant, scope);
        expect(await host.admin.scopeStoresFencedAt(staff, tenant, scope)).not.toBeNull();
        await expectRefusal(host.admin.unarchiveScope(staff, tenant, scope), 'conflict', /new scope/);
        expect((await host.admin.getScopeRecord(staff, tenant, scope))?.status).toBe('archived');
        expect(await host.admin.auditLog(staff, { scopeId: scope, action: 'markScopeStoresFenced' })).toHaveLength(1);
      });

      it('survives a directory dump and its restore', async () => {
        const { tenant, scope } = await archivedScope();
        await host.admin.markScopeStoresFenced(staff, tenant, scope);
        await host.admin.restoreDirectory(staff, await host.admin.exportDirectory(staff));
        await expectRefusal(host.admin.unarchiveScope(staff, tenant, scope), 'conflict', /new scope/);
      });

      it('a tenant with a marked scope cannot be un-deleted until that scope is reaped; a whole one can', async () => {
        const { tenant, scope } = await archivedScope();
        await host.admin.setTenantStatus(staff, tenant, 'deleting');
        await host.admin.setTenantStatus(staff, tenant, 'active');
        await host.admin.setTenantStatus(staff, tenant, 'deleting');
        await host.admin.markScopeStoresFenced(staff, tenant, scope, { whileTenantDeleting: true });
        await expectRefusal(host.admin.setTenantStatus(staff, tenant, 'active'), 'conflict', /new scope/);
        expect((await host.admin.getTenant(staff, tenant))?.status).toBe('deleting');
        // A reaped scope was never coming back, so it holds nothing up.
        await host.admin.reapScope(staff, tenant, scope, { force: true });
        await host.admin.setTenantStatus(staff, tenant, 'active');
      });

      it('a tenant un-deleted before the mark wins: its stores are not fenced', async () => {
        const { tenant, scope } = await archivedScope();
        await expectRefusal(host.admin.markScopeStoresFenced(staff, tenant, scope, { whileTenantDeleting: true }), 'conflict', /no longer deleting/);
        expect(await host.admin.scopeStoresFencedAt(staff, tenant, scope)).toBeNull();
      });

      it('names an unknown scope as such', async () => {
        const { tenant } = await archivedScope();
        const unknown = scopeId.parse(ulid());
        await expectRefusal(host.admin.markScopeStoresFenced(staff, tenant, unknown), 'not_found');
        expect(await host.admin.scopeStoresFencedAt(staff, tenant, unknown)).toBeNull();
      });
    });

    it('archive then un-archive is an explicit audited restore (§4.2)', async () => {
      await host.admin.archiveScope(staff, t3, s3);
      await expectRefusal(host.getScope(alice, t3, s3), 'conflict', /scope not active/);
      await host.admin.unarchiveScope(staff, t3, s3);
      await expect(host.getScope(alice, t3, s3)).resolves.toBeDefined();

      const transitions = (await host.admin.auditLog(staff, { tenantId: t3 })).filter(
        (r) => r.action === 'archiveScope' || r.action === 'unarchiveScope',
      );
      expect(transitions.map((r) => r.action)).toEqual(
        expect.arrayContaining(['archiveScope', 'unarchiveScope']),
      );
      for (const r of transitions) {
        expect(r.scopeId).toBe(s3);
        expect(r.actor).toBe(staff);
      }
    });

    it('rejects an illegal scope transition, fail closed (§4.2)', async () => {
      // s3 is active — you cannot un-archive an active scope.
      await expectRefusal(host.admin.unarchiveScope(staff, t3, s3), 'conflict', /illegal scope transition/);
    });

    // -- reap: the terminal storage wipe (control-plane.md §4.4) ---------------

    it('archive stamps archivedAt; unarchive clears it (§4.4)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: s, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, s);
      // Active: no archival timestamp yet.
      const [active] = await host.admin.listScopes(staff, { tenantId: t3, status: ['active'] }).then(
        (rows) => rows.filter((r) => r.id === s),
      );
      expect(active?.archivedAt).toBeNull();
      // Archiving stamps it…
      await host.admin.archiveScope(staff, t3, s);
      const archived = (await host.admin.getScopeRecord(staff, t3, s))!;
      expect(archived.status).toBe('archived');
      expect(archived.archivedAt).not.toBeNull();
      // …and un-archiving (a restore) clears it, so a later re-archive dates fresh.
      await host.admin.unarchiveScope(staff, t3, s);
      const restored = (await host.admin.getScopeRecord(staff, t3, s))!;
      expect(restored.archivedAt).toBeNull();
    });

    it('reapScope wipes storage, keeps the tombstone row, and fails getScope closed (§4.4)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: s, slug: 'reap-me', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, s);
      // Reap refuses a live (active) scope — only archived may be reaped.
      await expectRefusal(host.admin.reapScope(staff, t3, s), 'conflict', /not archived/);

      await host.admin.archiveScope(staff, t3, s);
      await host.admin.reapScope(staff, t3, s);

      // The directory row SURVIVES as a tombstone, now `reaped`.
      const rec = (await host.admin.getScopeRecord(staff, t3, s))!;
      expect(rec.status).toBe('reaped');
      // getScope fails closed on the reaped scope, exactly like a missing one.
      await expect(host.getScope(alice, t3, s)).rejects.toThrow(/scope not active|unknown scope/);
      // And so does every read that would OPEN that storage. The tombstone row still
      // resolves, so an existence check alone lets these through — and opening a
      // reaped scope does not read an empty database, it CREATES one, answering
      // "this scope has no events" where the truth is "this scope is gone".
      await expect(
        host.admin.facetEvents(staff, t3, s, { groupBy: { kind: 'type' } }),
      ).rejects.toThrow(/reaped/);
      await expect(
        host.admin.entityHistory(staff, t3, s, { entityType: 'test-thing', entityId: 'x1' }),
      ).rejects.toThrow(/reaped/);
      await expectRefusal(host.admin.listScopeTables(staff, t3, s), 'conflict', /reaped/);
      // #1524: a size read is refused BEFORE it reaches the storage. Addressing a reaped
      // DO to ask its size would recreate an empty database and report that as the scope.
      await expectRefusal(host.admin.scopeDatabaseSize(staff, t3, s), 'conflict', /reaped/);
      // #2501: the attachment read is refused the same way, never answered as 0.
      if (host.admin.scopeAttachmentBytes) {
        await expectRefusal(host.admin.scopeAttachmentBytes(staff, t3, s), 'conflict', /reaped/);
      }
      // Audited as reapScope against the right scope + actor.
      const reapEntry = (await host.admin.auditLog(staff, { tenantId: t3 })).find(
        (r) => r.action === 'reapScope' && r.scopeId === s,
      );
      expect(reapEntry?.actor).toBe(staff);
      // …and records that NO recoverable copy was taken (#493). Explicitly null rather
      // than absent: "nobody backed this up" is a fact the compliance witness must state,
      // not one an operator infers from a missing field.
      expect((reapEntry?.after as { backupRef?: string | null }).backupRef).toBeNull();
    });

    it('reapScope carries the caller’s backup ref into the audit entry (#493)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: s, slug: 'reap-backed-up', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, s);
      await host.admin.archiveScope(staff, t3, s);
      // The copy itself is taken ABOVE this seam — a hosted scope's bytes live in the
      // vertical's deployment — so what the host owes is that the ref reaches the log.
      const ref = `/tenants/${t3}/scopes/${s}/backups/2026-08-06T10:00:00.000Z`;
      await host.admin.reapScope(staff, t3, s, { backupRef: ref });

      const entry = (await host.admin.auditLog(staff, { tenantId: t3 })).find(
        (r) => r.action === 'reapScope' && r.scopeId === s,
      );
      expect((entry?.after as { backupRef?: string }).backupRef).toBe(ref);
      // The transition itself is unaffected by carrying the ref.
      expect((await host.admin.getScopeRecord(staff, t3, s))!.status).toBe('reaped');
    });

    it('a reaped scope releases its slug for reuse; reap is terminal (§4.4)', async () => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: s, slug: 'recyclable', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, s);
      await host.admin.archiveScope(staff, t3, s);
      await host.admin.reapScope(staff, t3, s);

      // The name is free again: a fresh scope may claim the reaped scope's slug.
      const fresh = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: fresh, slug: 'recyclable', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, fresh);
      await expect(host.getScope(alice, t3, fresh)).resolves.toBeDefined();

      // Terminal: a reaped scope cannot be unarchived (bytes are gone) or reaped again.
      await expectRefusal(host.admin.unarchiveScope(staff, t3, s), 'conflict', /illegal scope transition/);
      await expectRefusal(host.admin.reapScope(staff, t3, s), 'conflict', /not archived/);
    });

    it('reap refuses while a hostname still resolves; unbind first, then it reaps (§4.4)', async () => {
      // The regression this guards: a console `archiveScope` (unlike the dashboard delete
      // path) does NOT release hostnames, so an archived-but-still-bound scope used to walk
      // straight into reap and wipe a live app. A serving scope always holds a bound name;
      // reap must fail closed until that name is unbound — the wall in front of the wipe.
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t3, scopeId: s, slug: 'still-serving', jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t3, s);
      await host.admin.bindHostname(staff, {
        hostname: 'still-serving.example.com',
        tenantId: t3,
        scopeId: s,
        surface: 'app',
        region: null,
        canonical: true,
      });
      // Archive alone (the console path) leaves the hostname bound…
      await host.admin.archiveScope(staff, t3, s);
      // …so reap refuses, naming the offending hostname, and the row survives untouched.
      await expectRefusal(host.admin.reapScope(staff, t3, s), 'conflict', /still resolves hostname 'still-serving\.example\.com'/);
      expect((await host.admin.getScopeRecord(staff, t3, s))!.status).toBe('archived');

      // Unbinding is the visible, reversible step that clears the wall…
      await host.admin.unbindHostname(staff, 'still-serving.example.com');
      // …and only then does reap go through.
      await host.admin.reapScope(staff, t3, s);
      expect((await host.admin.getScopeRecord(staff, t3, s))!.status).toBe('reaped');
    });

    it('a forced reap releases every name it does not keep, audited, and they are free to bind again (§4.4)', async () => {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `names-${t.toLowerCase()}`, name: 'Names' });
      const s = scopeId.parse(ulid());
      const next = scopeId.parse(ulid());
      for (const id of [s, next]) {
        await host.provisionScope(staff, { tenantId: t, scopeId: id, jurisdiction: 'eu' });
        await host.admin.activateScope(staff, t, id);
      }
      const at = (label: string) => `${label}-${s.toLowerCase()}.example.com`;
      const bind = async (hostname: string, on: typeof s) => {
        await host.admin.bindHostname(staff, { hostname, tenantId: t, scopeId: on, surface: 'app', region: null, canonical: false });
        await host.admin.setHostnameStatus(staff, hostname, 'active');
      };
      await bind(at('platform'), s);
      // Neither of these is kept by the archive: a custom domain, and a name that never served.
      await bind(at('custom'), s);
      await host.admin.setHostnameIssuance(staff, at('custom'), { status: 'active', customHostnameId: `cf-${s}`, validationRecords: [] });
      await host.admin.bindHostname(staff, { hostname: at('pending'), tenantId: t, scopeId: s, surface: 'app', region: null, canonical: false });
      await bind(at('kept'), next);

      // Refused before the archive: a scope that is not reaped keeps every name.
      await expectRefusal(host.admin.reapScope(staff, t, s, { force: true }), 'conflict', /not archived/);
      expect(await host.admin.listHostnames(staff, { scopeId: s })).toHaveLength(3);

      await host.admin.archiveScope(staff, t, s);
      await host.admin.reapScope(staff, t, s, { force: true });
      expect((await host.admin.getScopeRecord(staff, t, s))!.status).toBe('reaped');
      expect(await host.admin.listHostnames(staff, { scopeId: s })).toEqual([]);
      expect((await host.admin.listHostnames(staff, { scopeId: s, held: 'only' })).map((h) => h.hostname)).toEqual([at('platform')]);
      const log = await host.admin.auditLog(staff, { scopeId: s, action: 'unbindHostname' });
      expect(log.map((e) => (e.before as { hostname: string }).hostname).sort()).toEqual([at('custom'), at('pending')]);
      // Another scope's name is untouched, and a released one routes to its new holder alone.
      expect((await host.admin.resolveHostname(at('kept')))?.scopeId).toBe(next);
      await bind(at('platform'), next);
      expect((await host.admin.resolveHostname(at('platform')))?.scopeId).toBe(next);
    });

    // -- tenant delete lifecycle (control-plane.md §4.8) ----------------------

    it('delete stamps deletingAt and fails getScope closed; un-delete restores (§4.8)', async () => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `del-${t.toLowerCase()}`, name: 'Del' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t, s);
      await expect(host.getScope(alice, t, s)).resolves.toBeDefined();

      // Entering `deleting` stamps deletingAt and fails the scope closed (like suspend).
      await host.admin.setTenantStatus(staff, t, 'deleting');
      const deleting = (await host.admin.getTenant(staff, t))!;
      expect(deleting.status).toBe('deleting');
      expect(deleting.deletingAt).not.toBeNull();
      await expectRefusal(host.getScope(alice, t, s), 'conflict', /tenant not active/);

      // Un-delete (→ active) is a full restore and clears deletingAt.
      await host.admin.setTenantStatus(staff, t, 'active');
      const restored = (await host.admin.getTenant(staff, t))!;
      expect(restored.status).toBe('active');
      expect(restored.deletingAt).toBeNull();
      await expect(host.getScope(alice, t, s)).resolves.toBeDefined();
    });

    it('reapTenant clears PII/config rows, keeps the tombstone + admin log, fails closed (§4.8)', async () => {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const org = orgId.parse(ulid());
      const person = principalId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `reap-${t.toLowerCase()}`, name: 'Reap Co' });
      await host.provisionScope(staff, { tenantId: t, scopeId: s, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t, s);
      // Seed the directory-side rows a reap must clear.
      await host.admin.defineRole(staff, t, { key: 'tech', permissions: [permissionKey.parse('thing:read')], source: 'vertical' });
      await host.admin.grantEntitlement(staff, t, 'workorder');
      await host.admin.createOrg(staff, { id: org, tenantId: t, slug: 'acme', name: 'Acme' });
      await host.admin.registerIdentityPool(staff, { provider: `oidc:reap-${t.toLowerCase()}`, topology: 'tenant-bound', tenantId: t });
      await host.admin.linkIdentity(staff, { provider: `oidc:reap-${t.toLowerCase()}`, externalId: 'x1', principal: person, tenantId: t });
      expect(await host.admin.listEntitlements(staff, t)).toHaveLength(1);
      expect((await host.admin.listOrgs(staff, t)).filter((o) => o.id === org)).toHaveLength(1);
      expect((await host.admin.resolveIdentity(t, `oidc:reap-${t.toLowerCase()}`, 'x1'))?.principal).toBe(person);
      // #1748: a finding and a suppress rule are the tenant's too.
      await host.admin.recordOpsFailure({ actor: staff, operation: 'reap.finding', tenantId: t, message: 'x' });
      await host.admin.createFindingRule(staff, t, {
        operation: 'reap.other',
        expiresAt: instant.parse(new Date(Date.now() + 86_400_000).toISOString()),
        reason: 'reap fixture',
      });
      expect(await host.admin.listFindings(staff, { tenantId: t })).toHaveLength(1);
      expect(await host.admin.listFindingRules(staff, t)).toHaveLength(1);

      // A name bound to a scope that is already reaped: no scope reap is left to release it.
      const left = `left-${t.toLowerCase()}.example.com`;
      // Reap only follows the reversible delete state.
      await expectRefusal(host.admin.reapTenant(staff, t), 'conflict', /not deleting/);

      // The caller reaps the scope first (the sweep/route orchestrates this above the
      // kernel); reapTenant itself is directory-side only.
      await host.admin.setTenantStatus(staff, t, 'deleting');
      await host.admin.archiveScope(staff, t, s);
      await host.admin.reapScope(staff, t, s);
      await host.admin.bindHostname(staff, { hostname: left, tenantId: t, scopeId: s, surface: 'app', region: null, canonical: false });
      await host.admin.reapTenant(staff, t);
      expect(await host.admin.listHostnames(staff, { tenantId: t })).toEqual([]);

      // The tenant row SURVIVES as a `reaped` tombstone…
      const tomb = (await host.admin.getTenant(staff, t))!;
      expect(tomb.status).toBe('reaped');
      expect(tomb.slug).toBe(`reap-${t.toLowerCase()}`); // slug stays burned
      // …its scope fails closed like a missing one…
      await expect(host.getScope(alice, t, s)).rejects.toThrow(/not active|unknown scope/);
      // …and the PII/config rows are gone.
      expect(await host.admin.listEntitlements(staff, t)).toHaveLength(0);
      expect((await host.admin.listOrgs(staff, t)).filter((o) => o.id === org)).toHaveLength(0);
      expect(await host.admin.resolveIdentity(t, `oidc:reap-${t.toLowerCase()}`, 'x1')).toBeUndefined();
      expect(await host.admin.listFindings(staff, { tenantId: t })).toHaveLength(0);
      expect(await host.admin.listFindingRules(staff, t)).toHaveLength(0);

      // The admin log is KEPT WHOLE — the witness outlives the tenant — and records the reap.
      const log = await host.admin.auditLog(staff, { tenantId: t });
      expect(log.some((r) => r.action === 'createTenant')).toBe(true);
      const reapEntry = log.find((r) => r.action === 'reapTenant')!;
      expect(reapEntry.actor).toBe(staff);
      expect((reapEntry.before as { status: string }).status).toBe('deleting');
      expect((reapEntry.after as { status: string }).status).toBe('reaped');

      // Terminal: `reaped` is unreachable via setTenantStatus and reapTenant refuses it.
      await expectRefusal(host.admin.setTenantStatus(staff, t, 'reaped'), 'validation_failed', /cannot be set to 'reaped'/);
      await expectRefusal(host.admin.reapTenant(staff, t), 'conflict', /not deleting/);
      // …and nothing leaves it: a reaped tenant cannot be set back to a live status (#2574).
      for (const back of ['active', 'suspended', 'deleting'] as const) {
        await expectRefusal(host.admin.setTenantStatus(staff, t, back), 'conflict', /is reaped and cannot change status/);
      }
      expect((await host.admin.getTenant(staff, t))!.status).toBe('reaped');
    });

    it('rejects reapTenant on an unknown tenant', async () => {
      await expectRefusal(host.admin.reapTenant(staff, tenantId.parse(ulid())), 'not_found');
    });

    // Reaping a team revokes its connections, through the revoke's own statements, in the reap's unit: no
    // row of the team opens, and its sealed secret, sealing keys, connector state, grants and unspent
    // connect links are gone. The sweep calls no provider for it, even from a listing read before the
    // reap. Another team's connection is untouched, and a reap asked again changes nothing.
    it('reaping a team revokes its connections, and leaves another team and a retried reap alone', async () => {
      const [gone, other] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
      const s = scopeId.parse(ulid());
      const vertical = 'reap-conn';
      const permission = permissionKey.parse('protocol:read');
      for (const t of [gone, other]) await host.admin.createTenant(staff, { id: t, slug: `reap-conn-${t.toLowerCase()}`, name: 'Reap conn' });
      await host.provisionScope(staff, { tenantId: gone, scopeId: s, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, gone, s);
      const make = async (t: TenantId, provider: string) => {
        const id = connectionId.parse(ulid());
        await host.admin.createConnection(staff, { id, tenantId: t, vertical, provider, label: provider, secret: { accessToken: `tok-${provider}` } });
        await host.admin.putConnectorState(id, 'cursor', 'c1');
        await host.admin.grantToConnection(staff, { connectionId: id, permission, node: { tenantId: t, scopeId: null }, grantedBy: staff });
        await host.admin.connectionSealingKey(id);
        return id;
      };
      const reaped = [await make(gone, 'reap-a'), await make(gone, 'reap-b')].sort();
      const kept = await make(other, 'reap-a');
      await host.admin.mintConnectLink(staff, {
        tenantId: gone, scopeId: s, vertical, provider: 'reap-a', createdBy: staff, expiresAt: instant.parse(new Date(Date.now() + 3_600_000).toISOString()),
      });
      const listed = [
        ...(await host.admin.listConnections(staff, { tenantId: gone })),
        ...(await host.admin.listConnections(staff, { tenantId: other })),
      ];
      expect(listed).toHaveLength(3);
      /** The directory's rows of `table` naming one of `ids` in `column`. */
      const rowsNaming = async (table: string, column: string, ids: readonly string[]) => {
        const t = (await host.admin.exportDirectory(staff)).tables.find((x) => x.name === table);
        return t ? t.rows.filter((r) => ids.includes(r[t.columns.indexOf(column)] as string)) : [];
      };

      await host.admin.setTenantStatus(staff, gone, 'deleting');
      await host.admin.archiveScope(staff, gone, s);
      await host.admin.reapScope(staff, gone, s);
      await host.admin.reapTenant(staff, gone);

      expect((await host.admin.listConnections(staff, { tenantId: gone, includeRevoked: true })).map((c) => [c.id, c.status]).sort())
        .toEqual(reaped.map((id) => [id, 'revoked']));
      for (const provider of ['reap-a', 'reap-b']) expect(await host.admin.openConnection(gone, vertical, provider)).toBeUndefined();
      for (const table of ['_substrat_connection_secrets', '_substrat_connection_keys', '_substrat_connector_state']) {
        expect(await rowsNaming(table, 'connection_id', reaped)).toEqual([]);
      }
      expect(await rowsNaming('_substrat_connect_links', 'tenant_id', [gone])).toEqual([]);
      expect(await host.admin.listConnectionGrants(staff, gone)).toEqual([]);
      const reapRow = (await host.admin.auditLog(staff, { tenantId: gone })).find((r) => r.action === 'reapTenant')!;
      expect(reapRow.after).toEqual({ status: 'reaped', connectionsRevoked: reaped });

      // The other team's connection, whole.
      expect((await host.admin.openConnection(other, vertical, 'reap-a'))?.secret).toEqual({ accessToken: 'tok-reap-a' });
      expect(await host.admin.getConnectorState(kept, 'cursor')).toBe('c1');
      expect(await rowsNaming('_substrat_connection_keys', 'connection_id', [kept])).toHaveLength(1);

      // The sweep, over the listing read before the reap: a provider call for the other team alone.
      const called: string[] = [];
      await runConnectorSweep(host, {
        actor: staff, connections: listed, concurrency: 1,
        fetch: (() => Promise.reject(new Error('no network'))) as never,
        sweepers: { 'reap-a': async (_h, id) => void called.push(id), 'reap-b': async (_h, id) => void called.push(id) },
      });
      expect(called).toEqual([kept]);

      // Asked again: refused, and nothing written.
      const logged = (await host.admin.auditLog(staff, { tenantId: gone })).length;
      await expectRefusal(host.admin.reapTenant(staff, gone), 'conflict', /not deleting/);
      expect((await host.admin.auditLog(staff, { tenantId: gone })).length).toBe(logged);
      await host.admin.revokeConnection(staff, kept);
    });

    // A suspended team keeps its connections: none opens and none is swept while it is suspended, and
    // every one opens and is swept again, with its secret and state, once it is active. A team in its
    // delete grace is the same, and an un-delete brings every connection back.
    it('a suspended or deleting team opens and sweeps no connection, and resumes with every one whole', async () => {
      const t = tenantId.parse(ulid());
      const vertical = 'suspend-conn';
      await host.admin.createTenant(staff, { id: t, slug: `suspend-conn-${t.toLowerCase()}`, name: 'Suspend conn' });
      const id = connectionId.parse(ulid());
      await host.admin.createConnection(staff, { id, tenantId: t, vertical, provider: 'suspend-a', label: 'a', secret: { accessToken: 'tok-suspend' } });
      await host.admin.putConnectorState(id, 'cursor', 'c1');
      const sweep = async () => {
        const called: string[] = [];
        await runConnectorSweep(host, {
          actor: staff, connections: await host.admin.listConnections(staff, { tenantId: t }), concurrency: 1,
          fetch: (() => Promise.reject(new Error('no network'))) as never,
          sweepers: { 'suspend-a': async (_h, c) => void called.push(c) },
        });
        return called;
      };
      await host.admin.setTenantStatus(staff, t, 'suspended');
      expect(await host.admin.openConnection(t, vertical, 'suspend-a')).toBeUndefined();
      expect(await sweep()).toEqual([]);
      await host.admin.setTenantStatus(staff, t, 'active');
      expect((await host.admin.openConnection(t, vertical, 'suspend-a'))?.secret).toEqual({ accessToken: 'tok-suspend' });
      expect(await host.admin.getConnectorState(id, 'cursor')).toBe('c1');
      expect(await sweep()).toEqual([id]);
      await host.admin.setTenantStatus(staff, t, 'deleting');
      expect(await host.admin.openConnection(t, vertical, 'suspend-a')).toBeUndefined();
      expect(await sweep()).toEqual([]);
      await host.admin.setTenantStatus(staff, t, 'active');
      expect((await host.admin.openConnection(t, vertical, 'suspend-a'))?.secret).toEqual({ accessToken: 'tok-suspend' });
      expect(await sweep()).toEqual([id]);
      await host.admin.revokeConnection(staff, id);
    });

    // #113: the last directory refusals the control plane matched by message, each typed now.
    // Asserted on the code — the thing a transport renders — with its positive twin beside it.

    it('marks the scope gate\'s refusal as the gate\'s, so a public edge can answer it neutrally (#113)', async () => {
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `gate-${t.toLowerCase()}`, name: 'Gate Co' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc });
      await host.admin.activateScope(staff, t, sc);
      await host.admin.suspendScope(staff, t, sc);
      const scopeHeld = await host.getScope(alice, t, sc).then(() => undefined, (e: unknown) => e);
      expect(errorCodeOf(scopeHeld)).toBe('conflict');
      expect((scopeHeld as SubstratError).extensions.reason).toBe(SCOPE_GATE_REASONS.notActive);
      await host.admin.unsuspendScope(staff, t, sc);
      await host.admin.setTenantStatus(staff, t, 'suspended');
      const tenantHeld = await host.getScope(alice, t, sc).then(() => undefined, (e: unknown) => e);
      expect((tenantHeld as SubstratError).extensions.reason).toBe(SCOPE_GATE_REASONS.notActive);
      // The twin: an admin refusal of the same code is not the gate's.
      const illegal = await host.admin.unarchiveScope(staff, t, sc).then(() => undefined, (e: unknown) => e);
      expect(errorCodeOf(illegal)).toBe('conflict');
      expect((illegal as SubstratError).extensions.reason).toBeUndefined();
    });

    it('refuses what used to answer the generic 500 with its own code (#113)', async () => {
      const t = tenantId.parse(ulid());
      const sc = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `was500-${t.toLowerCase()}`, name: 'Was 500' });
      await host.provisionScope(staff, { tenantId: t, scopeId: sc });
      await host.admin.activateScope(staff, t, sc);
      // An unknown hostname, on both of its doors.
      await expectRefusal(host.admin.setHostnameStatus(staff, `ghost-${t.toLowerCase()}.example.com`, 'active'), 'not_found', /unknown hostname/);
      // A link into a pool nobody registered: its precondition is missing.
      await expectRefusal(
        host.admin.linkIdentity(staff, { provider: `oidc:ghost-${t.toLowerCase()}`, externalId: 'u1', principal: alice, tenantId: t }),
        'conflict',
        /is not registered/,
      );
      // A system door for a module this host never registered.
      await expectRefusal(host.getSystemScope(moduleId.parse('@ghost/none'), t, sc), 'not_found', /module not registered/);
      // A migration asked of a scope that is archived.
      await host.admin.archiveScope(staff, t, sc);
      await expectRefusal(host.migrateScope(t, sc), 'conflict', /not migratable \(status: archived\)/);
    });

    it('refuses to provision a scope under a non-active tenant, typed conflict (#113)', async () => {
      const t = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: t, slug: `held-${t.toLowerCase()}`, name: 'Held Co' });
      await host.admin.setTenantStatus(staff, t, 'suspended');
      await expectRefusal(
        host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()) }),
        'conflict',
        /non-active tenant \(status: suspended\)/,
      );
      await host.admin.setTenantStatus(staff, t, 'active');
      await host.provisionScope(staff, { tenantId: t, scopeId: scopeId.parse(ulid()) }); // the twin: active again, it provisions
    });

    it('refuses an identity pool re-registered with another topology, typed conflict (#113)', async () => {
      const t = tenantId.parse(ulid());
      const provider = `oidc:pool-${t.toLowerCase()}`;
      await host.admin.createTenant(staff, { id: t, slug: `pool-${t.toLowerCase()}`, name: 'Pool Co' });
      await host.admin.registerIdentityPool(staff, { provider, topology: 'tenant-bound', tenantId: t });
      // The same declaration again is idempotent…
      await expect(
        host.admin.registerIdentityPool(staff, { provider, topology: 'tenant-bound', tenantId: t }),
      ).resolves.toBeUndefined();
      // …a different one conflicts.
      await expectRefusal(
        host.admin.registerIdentityPool(staff, { provider, topology: 'central', tenantId: null }),
        'conflict',
        /is already registered as tenant-bound/,
      );
    });

    it('refuses a vertical re-registered from another source, typed conflict (#113)', async () => {
      const slug = `src-${ulid().toLowerCase()}`;
      await host.admin.registerVertical(staff, { slug, name: 'Source Test', source: 'git' });
      await expect(host.admin.registerVertical(staff, { slug, name: 'Source Test', source: 'git' })).resolves.toBeUndefined();
      await expectRefusal(
        host.admin.registerVertical(staff, { slug, name: 'Source Test', source: 'cli' }),
        'conflict',
        /is already registered as git/,
      );
    });

    // -- identity links: the projection read (#406) ---------------------------

    it('listIdentityLinks returns one tenant’s links and tracks link/unlink', async () => {
      const t = tenantId.parse(ulid());
      const other = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const p1 = principalId.parse(ulid());
      const p2 = principalId.parse(ulid());
      const provider = `oidc:links-${t.toLowerCase()}`;
      await host.admin.createTenant(staff, { id: t, slug: `links-${t.toLowerCase()}`, name: 'Links Co' });
      await host.admin.createTenant(staff, { id: other, slug: `links2-${other.toLowerCase()}`, name: 'Other Co' });
      await host.admin.registerIdentityPool(staff, { provider, topology: 'central', tenantId: null });
      expect(await host.admin.listIdentityLinks(staff, t)).toHaveLength(0);

      await host.admin.linkIdentity(staff, { provider, externalId: 'u1', principal: p1, tenantId: t });
      await host.admin.linkIdentity(staff, { provider, externalId: 'u2', principal: p2, tenantId: t, scopeId: s });
      // The SAME login in another tenant is that tenant's row (K-22) — it must never
      // appear in this tenant's gather, or a projection would bleed identity across tenants.
      await host.admin.linkIdentity(staff, { provider, externalId: 'u1', principal: p1, tenantId: other });

      const links = await host.admin.listIdentityLinks(staff, t);
      expect(links).toHaveLength(2);
      const byExternalId = new Map(links.map((l) => [l.externalId, l]));
      expect(byExternalId.get('u1')).toMatchObject({ provider, principal: p1, tenantId: t });
      expect(byExternalId.get('u1')?.scopeId).toBeUndefined(); // tenant-level home
      expect(byExternalId.get('u2')).toMatchObject({ provider, principal: p2, tenantId: t, scopeId: s });

      // Unlink severs by principal; the next gather no longer carries the login —
      // which is what makes a projected offboarding durable.
      await host.admin.unlinkIdentity(staff, t, p1);
      const after = await host.admin.listIdentityLinks(staff, t);
      expect(after).toHaveLength(1);
      expect(after[0]!.externalId).toBe('u2');
      // The other tenant's identical login is untouched.
      expect(await host.admin.listIdentityLinks(staff, other)).toHaveLength(1);
    });

    it('rejects a lifecycle transition on a scope not under the named tenant', async () => {
      await expect(host.admin.suspendScope(staff, t1, s3)).rejects.toThrow(
        /unknown scope for tenant/,
      );
    });

    // -- entitlement gate (control-plane.md §4.3) -----------------------------

    it('gates a module operation on the tenant holding its SKU flag (§4.3)', async () => {
      host.registerModule(billedMod);
      await host.admin.createTenant(staff, { id: t4, slug: 'billed-co', name: 'Billed Co' });
      await host.provisionScope(staff, { tenantId: t4, scopeId: s4, jurisdiction: 'eu' });
      await host.admin.activateScope(staff, t4, s4);
      const stub = await host.getScope(alice, t4, s4);

      // Default-deny: the flag is not held, so the operation does not resolve.
      await expect(stub.invoke('billed/act')).rejects.toThrow(/not entitled/);

      // Granting the flag loads the module for this tenant.
      await host.admin.grantEntitlement(staff, t4, 'billed');
      await expect(stub.invoke<string>('billed/act')).resolves.toBe('ran');
      const held = await host.admin.listEntitlements(staff, t4);
      expect(held.map((e) => e.entitlementKey)).toContain('billed');
      // A bare grant is #33's null plan: a perpetual boolean flag, stamped.
      const billed = held.find((e) => e.entitlementKey === 'billed')!;
      expect(billed.expiresAt).toBeNull();
      expect(billed.quota).toBeNull();
      expect(billed.plan).toBeNull();
      expect(billed.grantedBy).toBe(staff);
      expect(billed.grantedAt).not.toBeNull();

      // Revoking it takes the operation away again — as if never registered.
      await host.admin.revokeEntitlement(staff, t4, 'billed');
      await expect(stub.invoke('billed/act')).rejects.toThrow(/not entitled/);
      expect((await host.admin.listEntitlements(staff, t4)).map((e) => e.entitlementKey)).not.toContain('billed');
    });

    it('fails closed on an expired grant, which stays listed for renewal (#33)', async () => {
      const stub = await host.getScope(alice, t4, s4);
      const past = new Date(Date.now() - 60_000).toISOString();
      const future = new Date(Date.now() + 3_600_000).toISOString();

      // A grant that has lapsed gates exactly like a revoke…
      await host.admin.grantEntitlement(staff, t4, 'billed', { expiresAt: past });
      await expect(stub.invoke('billed/act')).rejects.toThrow(/not entitled/);
      // …but the row is NOT gone: a lapsed trial must look lapsed, not never-granted.
      const lapsed = (await host.admin.listEntitlements(staff, t4)).find(
        (e) => e.entitlementKey === 'billed',
      );
      expect(lapsed?.expiresAt).toBe(past);

      // Renewal is just a re-grant with a live expiry.
      await host.admin.grantEntitlement(staff, t4, 'billed', { expiresAt: future });
      await expect(stub.invoke<string>('billed/act')).resolves.toBe('ran');

      await host.admin.revokeEntitlement(staff, t4, 'billed');
    });

    it('tells the caller only the operation and its key; the held keys go to the server-side line (#691, #3105)', async () => {
      const stub = await host.getScope(alice, t4, s4);
      // The slug-prefixed-key shape (#691): the tenant DOES hold keys — one just under the
      // wrong name, one expired, one another product's. #691's diagnosis is required-vs-held,
      // and #3105 is who may read it: never the caller, who need not manage the tenant.
      await host.admin.grantEntitlement(staff, t4, 't-0wv2mwk4j5/billed');
      await host.admin.grantEntitlement(staff, t4, 'workorder');
      await host.admin.grantEntitlement(staff, t4, 'billed', {
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      const invocationId = ulid();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      let err: unknown;
      let written: unknown[][];
      try {
        err = await stub.invoke('billed/act', undefined, { invocationId }).then(() => null, (e: unknown) => e);
      } finally {
        written = [...warn.mock.calls]; // `mockRestore` clears the calls
        warn.mockRestore();
      }

      expect(errorCodeOf(err)).toBe('not_found');
      const detail = (err as Error).message;
      expect(detail).toBe("operation not entitled: billed/act — tenant does not hold 'billed'");
      expect(detail).not.toMatch(/holds|workorder|t-0wv2mwk4j5|expired/);

      // The operator's half, keyed by the id the response carries in `x-substrat-request-id`.
      const lines = written
        .map(([text]) => (typeof text === 'string' && text.startsWith('{') ? JSON.parse(text) : null))
        .filter((l): l is Record<string, unknown> => l?.substrat === 'entitlement-denied');
      expect(lines).toEqual([
        expect.objectContaining({
          tenantId: t4,
          scopeId: s4,
          requestId: invocationId,
          operation: 'billed/act',
          required: 'billed',
          held: expect.arrayContaining(['billed (expired)', 't-0wv2mwk4j5/billed', 'workorder']),
        }),
      ]);

      await host.admin.revokeEntitlement(staff, t4, 'billed');
      await host.admin.revokeEntitlement(staff, t4, 't-0wv2mwk4j5/billed');
      await host.admin.revokeEntitlement(staff, t4, 'workorder');
    });

    it('round-trips plan fields, preserves them on a bare re-grant, clears on null (#33)', async () => {
      await host.admin.grantEntitlement(staff, t4, 'billed', {
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        quota: 500,
        plan: 'pro',
      });
      const read = async () =>
        (await host.admin.listEntitlements(staff, t4)).find((e) => e.entitlementKey === 'billed')!;
      let g = await read();
      expect(g.quota).toBe(500);
      expect(g.plan).toBe('pro');
      expect(g.expiresAt).not.toBeNull();

      // A bare re-grant (the idempotent provisioning path) must NOT erase the
      // plan — omitted preserves; only explicit null clears.
      await host.admin.grantEntitlement(staff, t4, 'billed');
      g = await read();
      expect(g.quota).toBe(500);
      expect(g.plan).toBe('pro');
      expect(g.expiresAt).not.toBeNull();

      await host.admin.grantEntitlement(staff, t4, 'billed', { expiresAt: null, quota: null, plan: null });
      g = await read();
      expect(g.expiresAt).toBeNull();
      expect(g.quota).toBeNull();
      expect(g.plan).toBeNull();

      await host.admin.revokeEntitlement(staff, t4, 'billed');
    });

    it('exposes the tenant grant to an operation via ctx.entitlement, dropping expired keys (#304)', async () => {
      const stub = await host.getScope(alice, t4, s4);
      const future = new Date(Date.now() + 3_600_000).toISOString();
      // Hold 'billed' so the (billed-gated) read operation itself resolves, granted with a full plan.
      await host.admin.grantEntitlement(staff, t4, 'billed', { expiresAt: future, quota: 500, plan: 'pro' });

      // The held grant reads back as a view — the plan/quota/expiry a vertical gates features on.
      expect(await stub.invoke('billed/read-entitlement', 'billed')).toEqual({
        key: 'billed',
        plan: 'pro',
        quota: 500,
        expiresAt: future,
      });
      // ctx.entitlements() lists every currently-held grant as a view.
      const all = (await stub.invoke<{ key: string }[]>('billed/list-entitlements')) ?? [];
      expect(all.map((e) => e.key)).toContain('billed');

      // A key the tenant does not hold reads as null — the vertical branches on it, no throw.
      expect(await stub.invoke('billed/read-entitlement', 'never-granted')).toBeNull();

      // An expired grant is dropped at read, exactly as it is dropped at the gate (#33).
      await host.admin.grantEntitlement(staff, t4, 'aux-sku', {
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });
      expect(await stub.invoke('billed/read-entitlement', 'aux-sku')).toBeNull();

      await host.admin.revokeEntitlement(staff, t4, 'billed');
      await host.admin.revokeEntitlement(staff, t4, 'aux-sku');
    });

    it('audits grant/revoke idempotently and records the SKU flag', async () => {
      // Re-grant twice: only the first is a real change, so only one row.
      await host.admin.grantEntitlement(staff, t4, 'audited-sku');
      await host.admin.grantEntitlement(staff, t4, 'audited-sku');
      const grants = (await host.admin.auditLog(staff, { tenantId: t4 })).filter(
        (r) =>
          r.action === 'grantEntitlement' &&
          (r.after as { entitlementKey: string }).entitlementKey === 'audited-sku',
      );
      expect(grants).toHaveLength(1);
      expect(grants[0]!.actor).toBe(staff);

      // A re-grant that CHANGES the plan is a renewal — audited, with the old
      // plan in `before` (#33). The audit row is the grant's history.
      const until = new Date(Date.now() + 3_600_000).toISOString();
      await host.admin.grantEntitlement(staff, t4, 'audited-sku', { expiresAt: until, plan: 'pro' });
      const renewals = (await host.admin.auditLog(staff, { tenantId: t4 })).filter(
        (r) =>
          r.action === 'grantEntitlement' &&
          (r.after as { entitlementKey: string }).entitlementKey === 'audited-sku',
      );
      expect(renewals).toHaveLength(2);
      const renewal = renewals[renewals.length - 1]!;
      expect((renewal.before as { plan: string | null }).plan).toBeNull();
      expect((renewal.after as { plan: string | null; expiresAt: string | null })).toMatchObject({
        plan: 'pro',
        expiresAt: until,
      });

      await host.admin.revokeEntitlement(staff, t4, 'audited-sku');
      const revokes = (await host.admin.auditLog(staff, { tenantId: t4 })).filter(
        (r) => r.action === 'revokeEntitlement',
      );
      expect(revokes.length).toBeGreaterThanOrEqual(1);
      expect((revokes[revokes.length - 1]!.before as { entitlementKey: string }).entitlementKey).toBe(
        'audited-sku',
      );
    });

    // -- §5's meters (#38) ----------------------------------------------------

    it('meters tenants, effective-active scopes and SKUs, and stops billing a suspended tenant (#38)', async () => {
      const mt = tenantId.parse(ulid());
      const [live, gone] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
      await host.admin.createTenant(staff, { id: mt, slug: 'metered-co', name: 'Metered Co' });
      for (const s of [live, gone]) {
        await host.provisionScope(staff, { tenantId: mt, scopeId: s });
        await host.admin.activateScope(staff, mt, s);
      }
      await host.admin.archiveScope(staff, mt, gone);
      await host.admin.grantEntitlement(staff, mt, 'billed', { plan: 'pro' });
      // A lapsed grant is gate-dead but still a renewal — it must read as expired, and
      // must NOT quietly inflate the billable count beside it.
      await host.admin.grantEntitlement(staff, mt, 'aux-sku', {
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      });

      const one = await host.admin.readMeters(staff, { tenantId: mt });
      expect(one.tenants).toEqual({ total: 1, active: 1, suspended: 0, deleting: 0, reaped: 0 });
      expect(one.scopes).toMatchObject({ total: 2, active: 1, archived: 1, suspended: 0 });
      expect(one.entitlements).toEqual([
        { entitlementKey: 'aux-sku', plan: null, tenants: 0, expired: 1 },
        { entitlementKey: 'billed', plan: 'pro', tenants: 1, expired: 0 },
      ]);
      expect(one.perTenant).toHaveLength(1);
      expect(one.perTenant[0]).toMatchObject({
        tenantId: mt,
        slug: 'metered-co',
        billable: true,
        entitlements: { live: 1, expired: 1 },
      });
      // The reading is stamped, and every expiry above was compared against that stamp.
      expect(Date.parse(one.readAt)).not.toBeNaN();

      // Suspending the TENANT leaves both scope rows exactly as they were — and bills
      // for neither. This is the whole reason the meter is an aggregate and not a
      // COUNT over stored status: a tenant-wide outage must not invoice as uptime.
      await host.admin.setTenantStatus(staff, mt, 'suspended');
      const out = await host.admin.readMeters(staff, { tenantId: mt });
      expect(out.tenants).toMatchObject({ total: 1, active: 0, suspended: 1 });
      expect(out.scopes).toMatchObject({ total: 2, active: 0, suspended: 1, archived: 1 });
      expect(out.perTenant[0]!.billable).toBe(false);
      // Still held (the row is untouched), but not revenue — so meter 2 is empty.
      expect(out.perTenant[0]!.entitlements).toEqual({ live: 1, expired: 1 });
      expect(out.entitlements).toEqual([]);
      // The stored rows really are unchanged — the disagreement is the meter's, not a mutation.
      expect((await host.admin.getScopeRecord(staff, mt, live))!.status).toBe('active');

      await host.admin.setTenantStatus(staff, mt, 'active');
      const fleet = await host.admin.readMeters(staff);
      expect(fleet.perTenant.length).toBeGreaterThan(1); // the other fixtures' tenants
      expect(fleet.perTenant.find((r) => r.tenantId === mt)).toMatchObject({ billable: true });
      // Fleet totals are the per-tenant rows summed — nothing is counted twice, and
      // nothing counted against a tenant that is not in the reading.
      expect(fleet.scopes.total).toBe(fleet.perTenant.reduce((n, r) => n + r.scopes.total, 0));
      expect(fleet.tenants.total).toBe(fleet.perTenant.length);
      // Ordered by tenant id, like every other directory read.
      expect(fleet.perTenant.map((r) => r.tenantId)).toEqual([...fleet.perTenant.map((r) => r.tenantId)].sort());

      // K-24: a read is attributable, and the count says how much was metered — one
      // tenant or the whole fleet. That difference is exactly what the log is for.
      const reads = await host.admin.accessLog(staff, { method: 'readMeters' });
      expect(reads.length).toBeGreaterThanOrEqual(2);
      expect(reads.some((r) => r.tenantId === mt && r.resultCount === 1)).toBe(true);
      expect(reads.some((r) => r.tenantId === null && r.resultCount === fleet.perTenant.length)).toBe(true);

      await host.admin.revokeEntitlement(staff, mt, 'billed');
      await host.admin.revokeEntitlement(staff, mt, 'aux-sku');
    });

    // -- the stored storage gauge (#1524) --------------------------------------

    describe('the stored storage gauge (#1524)', () => {
      const day = (offsetDays: number, time: string) =>
        `${new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)}T${time}.000Z`;
      const newScope = async (tenant: TenantId) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: s });
        await host.admin.activateScope(staff, tenant, s);
        return s;
      };
      const record = (tenant: TenantId, scope: ScopeId, bytes: number, readAt: string) =>
        host.admin.recordScopeStorage!(staff, [{ tenantId: tenant, scopeId: scope, bytes, readAt }]);

      it('keeps one row per scope per UTC day: a same-day reading replaces an older one, the next day adds a row', async () => {
        const tg = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tg, slug: 'gauge-days', name: 'Gauge Days' });
        const s = await newScope(tg);

        expect(await record(tg, s, 100, day(-1, '10:00:00'))).toEqual({ recorded: 1 });
        expect(await record(tg, s, 200, day(-1, '11:00:00'))).toEqual({ recorded: 1 });
        // An OLDER reading arriving late never overwrites a newer one of the same day.
        expect(await record(tg, s, 50, day(-1, '09:00:00'))).toEqual({ recorded: 0 });
        expect(await record(tg, s, 300, day(0, '00:00:00'))).toEqual({ recorded: 1 });

        const history = await host.admin.listScopeStorage!(staff, { scopeId: s });
        expect(history.map((r) => [r.day, r.bytes])).toEqual([
          [day(-1, '00:00:00').slice(0, 10), 200],
          [day(0, '00:00:00').slice(0, 10), 300],
        ]);
        expect(await host.admin.listScopeStorage!(staff, { scopeId: s, latest: true })).toEqual([
          { tenantId: tg, scopeId: s, day: day(0, '00:00:00').slice(0, 10), bytes: 300, readAt: day(0, '00:00:00') },
        ]);
        // History is bounded and windowed by day.
        expect(await host.admin.listScopeStorage!(staff, { scopeId: s, limit: 1 })).toHaveLength(1);
        expect(
          (await host.admin.listScopeStorage!(staff, { scopeId: s, since: day(0, '00:00:00').slice(0, 10) })).map((r) => r.bytes),
        ).toEqual([300]);
        // K-24: the read is attributable.
        const reads = await host.admin.accessLog(staff, { method: 'listScopeStorage' });
        expect(reads.some((r) => r.scopeId === s)).toBe(true);
      });

      it('records every attempt; a failed one keeps the last sample, and the attempt is what the pass reads next', async () => {
        const tf = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tf, slug: 'gauge-tries', name: 'Gauge Tries' });
        const [s, declined] = [await newScope(tf), await newScope(tf)];
        await record(tf, s, 700, day(-1, '05:00:00'));

        expect(
          await host.admin.recordScopeStorage!(staff, [
            { tenantId: tf, scopeId: s, bytes: null, error: 'vertical answered 501', code: 'unsupported', readAt: day(0, '05:00:00') },
            { tenantId: tf, scopeId: declined, bytes: null, code: 'no-deployment', readAt: day(0, '05:00:00') },
            // Under the wrong tenant: no attempt row either.
            { tenantId: tenantId.parse(ulid()), scopeId: s, bytes: null, error: 'x', readAt: day(0, '06:00:00') },
          ]),
        ).toEqual({ recorded: 0 });
        // The last good sample stands.
        expect((await host.admin.listScopeStorage!(staff, { scopeId: s, latest: true })).map((r) => r.bytes)).toEqual([700]);
        const attempts = (await host.admin.listScopeStorageAttempts!(staff)).filter((a) => a.tenantId === tf);
        expect(attempts.map((a) => [a.scopeId, a.attemptedAt, a.error, a.code]).sort()).toEqual(
          [
            [s, day(0, '05:00:00'), 'vertical answered 501', 'unsupported'],
            [declined, day(0, '05:00:00'), null, 'no-deployment'],
          ].sort(),
        );

        // /meters names the failing scope rather than letting it go missing; its last good
        // reading is still in the sum. A declined scope is not failing.
        expect((await host.admin.readMeters(staff, { tenantId: tf })).perTenant[0]!.storage).toMatchObject({
          bytes: 700,
          sampled: 1,
          total: 2,
          failing: 1,
          lastFailedAt: day(0, '05:00:00'),
        });

        // A successful read clears the error and moves the attempt on.
        await record(tf, s, 900, day(0, '07:00:00'));
        expect((await host.admin.readMeters(staff, { tenantId: tf })).perTenant[0]!.storage).toMatchObject({
          bytes: 900,
          failing: 0,
          lastFailedAt: null,
        });
        expect((await host.admin.listScopeStorageAttempts!(staff)).find((a) => a.scopeId === s)).toMatchObject({
          attemptedAt: day(0, '07:00:00'),
          error: null,
          code: null,
        });
      });

      it("writes a reading only under the scope's own tenant, and folds each tenant's figure from its own scopes", async () => {
        const [ta, tb] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
        await host.admin.createTenant(staff, { id: ta, slug: 'gauge-a', name: 'Gauge A' });
        await host.admin.createTenant(staff, { id: tb, slug: 'gauge-b', name: 'Gauge B' });
        const [a1, a2, b1] = [await newScope(ta), await newScope(ta), await newScope(tb)];

        // Named under the wrong tenant: refused by the directory, not merely filtered on read.
        expect(await record(tb, a1, 1_000_000, day(0, '01:00:00'))).toEqual({ recorded: 0 });
        expect(await host.admin.listScopeStorage!(staff, { tenantId: tb })).toEqual([]);

        await host.admin.recordScopeStorage!(staff, [
          { tenantId: ta, scopeId: a1, bytes: 4096, readAt: day(-1, '06:00:00') },
          { tenantId: ta, scopeId: a2, bytes: 8192, readAt: day(0, '06:00:00') },
          { tenantId: tb, scopeId: b1, bytes: 10, readAt: day(0, '07:00:00') },
        ]);

        const a = await host.admin.readMeters(staff, { tenantId: ta });
        expect(a.perTenant[0]!.storage).toEqual({
          basis: 'scope-databases',
          excluded: ['attachments', 'tenant-stores', 'lake'],
          bytes: 4096 + 8192,
          sampled: 2,
          total: 2,
          oldestReadAt: day(-1, '06:00:00'),
          newestReadAt: day(0, '06:00:00'),
          failing: 0,
          lastFailedAt: null,
        });
        expect(a.storage).toEqual(a.perTenant[0]!.storage);
        const b = await host.admin.readMeters(staff, { tenantId: tb });
        expect(b.perTenant[0]!.storage).toMatchObject({ bytes: 10, sampled: 1, total: 1 });

        // A new scope with no reading yet: the figure says so rather than calling itself whole.
        await newScope(tb);
        expect((await host.admin.readMeters(staff, { tenantId: tb })).perTenant[0]!.storage).toMatchObject({
          bytes: 10,
          sampled: 1,
          total: 2,
        });

        // The fleet figure is the per-tenant figures summed.
        const fleet = await host.admin.readMeters(staff);
        expect(fleet.storage!.bytes).toBe(fleet.perTenant.reduce((n, r) => n + (r.storage?.bytes ?? 0), 0));
        expect(fleet.storage!.sampled).toBe(fleet.perTenant.reduce((n, r) => n + (r.storage?.sampled ?? 0), 0));
      });

      it('folds scope-store samples into the gauge, and drops them past retention (#2212)', async () => {
        const ta = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: ta, slug: 'gauge-stores', name: 'Gauge Stores' });
        const s = await newScope(ta);
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: ta,
          scopeId: s,
          bytes: 100,
          readAt: day(0, '08:00:00'),
          stores: [{ binding: 'GRAPH', bytes: 40 }, { binding: 'BLOBS', bytes: 2 }],
        }]);
        expect((await host.admin.readMeters(staff, { tenantId: ta })).perTenant[0]!.storage?.stores).toEqual({
          bytes: 42,
          sampled: 2,
        });
        // The day's reading is replaced, so a binding that is gone is not still billed.
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: ta,
          scopeId: s,
          bytes: 100,
          readAt: day(0, '09:00:00'),
          stores: [{ binding: 'GRAPH', bytes: 7 }],
        }]);
        expect((await host.admin.readMeters(staff, { tenantId: ta })).perTenant[0]!.storage?.stores).toEqual({
          bytes: 7,
          sampled: 1,
        });

        // A later day that no longer names a binding stops billing it. Yesterday's row
        // stays until retention; the latest day that measured stores is the one read.
        const vanished = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: vanished, slug: 'gauge-stores-gone', name: 'Gauge Stores Gone' });
        const gone = await newScope(vanished);
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: vanished,
          scopeId: gone,
          bytes: 100,
          readAt: day(-1, '08:00:00'),
          stores: [{ binding: 'GRAPH', bytes: 40 }, { binding: 'BLOBS', bytes: 2 }],
        }]);
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: vanished,
          scopeId: gone,
          bytes: 100,
          readAt: day(0, '08:00:00'),
          stores: [{ binding: 'GRAPH', bytes: 7 }],
        }]);
        expect((await host.admin.readMeters(staff, { tenantId: vanished })).perTenant[0]!.storage?.stores).toEqual({
          bytes: 7,
          sampled: 1,
        });

        // A later day that measured no store at all (a version that dropped its only binding)
        // stops billing every binding: an empty reading is recorded, not skipped.
        const emptied = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: emptied, slug: 'gauge-stores-empty', name: 'Gauge Stores Empty' });
        const empty = await newScope(emptied);
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: emptied,
          scopeId: empty,
          bytes: 100,
          readAt: day(-1, '08:00:00'),
          stores: [{ binding: 'GRAPH', bytes: 40 }, { binding: 'BLOBS', bytes: 2 }],
        }]);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: emptied, scopeId: empty, bytes: 100, readAt: day(0, '08:00:00'), stores: [] }]);
        expect((await host.admin.readMeters(staff, { tenantId: emptied })).perTenant[0]!.storage).toMatchObject({ bytes: 100, sampled: 1 });
        expect((await host.admin.readMeters(staff, { tenantId: emptied })).perTenant[0]!.storage?.stores).toBeUndefined();

        // An older reading of a day, recorded after a newer one, leaves the newer one, as the
        // database sample does.
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: ta,
          scopeId: s,
          bytes: 100,
          readAt: day(0, '08:30:00'),
          stores: [{ binding: 'GRAPH', bytes: 99 }, { binding: 'BLOBS', bytes: 1 }],
        }]);
        expect((await host.admin.readMeters(staff, { tenantId: ta })).perTenant[0]!.storage?.stores).toEqual({
          bytes: 7,
          sampled: 1,
        });

        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        const aged = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: aged, slug: 'gauge-stores-old', name: 'Gauge Stores Old' });
        const agedScope = await newScope(aged);
        await host.admin.recordScopeStorage!(staff, [{
          tenantId: aged,
          scopeId: agedScope,
          bytes: 1,
          readAt: old.toISOString(),
          stores: [{ binding: 'GRAPH', bytes: 9 }],
        }]);
        expect((await host.admin.readMeters(staff, { tenantId: aged })).perTenant[0]!.storage?.stores).toEqual({
          bytes: 9,
          sampled: 1,
        });
        // One call deletes at most the limit, shared by the database table and the store table.
        expect(await host.admin.pruneScopeStorage!(staff, 1)).toBe(1);
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        expect((await host.admin.readMeters(staff, { tenantId: aged })).perTenant[0]!.storage?.stores).toBeUndefined();
        // The recent tenant's sample is inside retention, so the prune leaves it.
        expect((await host.admin.readMeters(staff, { tenantId: ta })).perTenant[0]!.storage?.stores).toEqual({
          bytes: 7,
          sampled: 1,
        });
      });

      it('keeps attachment samples beside the databases, the day\'s latest, until retention, a reaped scope\'s too (#2501)', async () => {
        const ta = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: ta, slug: 'gauge-attachments', name: 'Gauge Attachments' });
        const [s, quiet] = [await newScope(ta), await newScope(ta)];
        const attachmentsOf = async (tenant: TenantId) => (await host.admin.readMeters(staff, { tenantId: tenant })).perTenant[0]!.storage;
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: s, bytes: 100, readAt: day(0, '08:00:00'), attachments: 300 }]);
        // Beside the databases' figure, never inside it, which still names attachments as excluded.
        expect(await attachmentsOf(ta)).toMatchObject({ bytes: 100, excluded: ['attachments', 'tenant-stores', 'lake'], attachments: { bytes: 300, sampled: 1 } });
        // A later reading of the day replaces it; an older one, recorded after it, does not.
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: s, bytes: 100, readAt: day(0, '09:00:00'), attachments: 50 }]);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: s, bytes: 100, readAt: day(0, '08:30:00'), attachments: 999 }]);
        expect((await attachmentsOf(ta))?.attachments).toEqual({ bytes: 50, sampled: 1 });
        // A reading that did not measure attachments (unsupported, failed, declined) leaves them.
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: s, bytes: 120, readAt: day(0, '10:00:00') }]);
        expect(await attachmentsOf(ta)).toMatchObject({ bytes: 120, attachments: { bytes: 50, sampled: 1 } });
        // A scope with none holds 0 of them: a sample like any other, counted in `sampled`.
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: quiet, bytes: 10, readAt: day(0, '10:00:00'), attachments: 0 }]);
        expect((await attachmentsOf(ta))?.attachments).toEqual({ bytes: 50, sampled: 2 });
        // Named under another tenant, refused like the database sample.
        const other = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: other, slug: 'gauge-attachments-other', name: 'Gauge Attachments Other' });
        await newScope(other);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: other, scopeId: s, bytes: 1, readAt: day(0, '11:00:00'), attachments: 7 }]);
        expect((await attachmentsOf(other))?.attachments).toBeUndefined();
        expect((await attachmentsOf(ta))?.attachments).toEqual({ bytes: 50, sampled: 2 });

        // Past retention a sample goes with the database samples, the limit shared across the tables.
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        const aged = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: aged, slug: 'gauge-attachments-old', name: 'Gauge Attachments Old' });
        const agedScope = await newScope(aged);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: aged, scopeId: agedScope, bytes: 1, readAt: old.toISOString(), attachments: 9 }]);
        expect((await attachmentsOf(aged))?.attachments).toEqual({ bytes: 9, sampled: 1 });
        expect(await host.admin.pruneScopeStorage!(staff, 1)).toBe(1);
        expect(await host.admin.pruneScopeStorage!(staff, 500)).toBe(1);
        expect((await attachmentsOf(aged))?.attachments).toBeUndefined();
        expect((await attachmentsOf(ta))?.attachments).toEqual({ bytes: 50, sampled: 2 });

        // A reaped scope's attachment samples follow its database days (#2515): the reap keeps
        // them for the invoice and the gauge, which describes live storage, stops counting them.
        const reaped = await newScope(ta);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: reaped, bytes: 1, readAt: old.toISOString(), attachments: 4 }]);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: ta, scopeId: reaped, bytes: 1, readAt: day(0, '12:00:00'), attachments: 3 }]);
        expect((await attachmentsOf(ta))?.attachments).toEqual({ bytes: 53, sampled: 3 });
        await host.admin.archiveScope(staff, ta, reaped);
        await host.admin.reapScope(staff, ta, reaped);
        expect((await attachmentsOf(ta))?.attachments).toEqual({ bytes: 50, sampled: 2 });
        // Retention, not the reap, ends them: the old database day and the old attachment day are
        // both still there for the prune to take, and the current ones stay.
        expect(await host.admin.pruneScopeStorage!(staff, 500)).toBe(2);
        expect((await host.admin.listScopeStorage!(staff, { scopeId: reaped })).map((r) => r.bytes)).toEqual([1]);
      });

      it('a tenant reap forgets its attachment samples with its other storage rows (#2501)', async () => {
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        const gone = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: gone, slug: 'gauge-attachments-tenant-reap', name: 'Gauge Attachments Tenant Reap' });
        const s = await newScope(gone);
        // Past retention, so the prune (which reads the raw tables) finds the row if the reap left it.
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: gone, scopeId: s, bytes: 1, readAt: old.toISOString(), attachments: 9 }]);
        // Its twin, before the reap: both old samples are there for the prune to find.
        const kept = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: kept, slug: 'gauge-attachments-tenant-kept', name: 'Gauge Attachments Tenant Kept' });
        const ks = await newScope(kept);
        await host.admin.recordScopeStorage!(staff, [{ tenantId: kept, scopeId: ks, bytes: 1, readAt: old.toISOString(), attachments: 9 }]);
        await host.admin.setTenantStatus(staff, gone, 'deleting');
        await host.admin.reapTenant(staff, gone);
        // Only the kept tenant's two rows (database and attachments) were left to prune.
        expect(await host.admin.pruneScopeStorage!(staff, 500)).toBe(2);
      });

      it("keeps a reaped scope's days for the invoice, ends its attempts, and never writes one for it again", async () => {
        const tr = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tr, slug: 'gauge-reap', name: 'Gauge Reap' });
        const [kept, reaped] = [await newScope(tr), await newScope(tr)];
        await record(tr, kept, 1, day(0, '02:00:00'));
        await record(tr, reaped, 2, day(-1, '02:00:00'));
        await record(tr, reaped, 3, day(0, '02:00:00'));
        // A sample past retention: retention, not the reap, is what ends a reaped scope's days.
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        expect(await record(tr, reaped, 5, old.toISOString())).toEqual({ recorded: 1 });

        await host.admin.archiveScope(staff, tr, reaped);
        await host.admin.reapScope(staff, tr, reaped);

        // Right after the reap all three days are there, the old one included: the reap deleted none.
        expect((await host.admin.listScopeStorage!(staff, { scopeId: reaped })).map((r) => r.bytes)).toEqual([5, 2, 3]);
        // The month it was reaped in is still readable for the tenant, scope by scope.
        const history = await host.admin.listScopeStorage!(staff, { tenantId: tr, since: day(-1, '00:00:00').slice(0, 10) });
        expect(history.filter((r) => r.scopeId === reaped).map((r) => r.bytes)).toEqual([2, 3]);
        expect(history.filter((r) => r.scopeId === kept).map((r) => r.bytes)).toEqual([1]);
        // The current gauge and the attempts describe live storage only.
        expect((await host.admin.listScopeStorage!(staff, { tenantId: tr, latest: true })).map((r) => r.scopeId)).toEqual([kept]);
        expect((await host.admin.listScopeStorageAttempts!(staff)).some((a) => a.scopeId === reaped)).toBe(false);
        expect(await record(tr, reaped, 4, day(0, '03:00:00'))).toEqual({ recorded: 0 });
        expect((await host.admin.readMeters(staff, { tenantId: tr })).perTenant[0]!.storage).toMatchObject({
          bytes: 1,
          sampled: 1,
          total: 1, // the tombstone is not in the denominator
        });
        // Retention, not the reap, takes the one past thirteen months, and only it.
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        expect((await host.admin.listScopeStorage!(staff, { scopeId: reaped })).map((r) => r.bytes)).toEqual([2, 3]);
      });

      it('keeps an archived scope in the figure and refreshes it, so the tenant is not stuck stale', async () => {
        const ta = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: ta, slug: 'gauge-archived', name: 'Gauge Archived' });
        const s = await newScope(ta);
        const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000).toISOString();
        await record(ta, s, 4096, threeDaysAgo);
        await host.admin.archiveScope(staff, ta, s);
        // Archived storage is still storage until reap: counted, and stale until re-read.
        expect((await host.admin.readMeters(staff, { tenantId: ta })).perTenant[0]!.storage).toMatchObject({
          sampled: 1,
          total: 1,
          oldestReadAt: threeDaysAgo,
        });

        // No drain reaches an archived scope; the storage phase reads it anyway, once a day.
        const before = new Date().toISOString();
        const report = await runPlatformSweep(host, {
          actor: staff,
          fetch: connectorTestFetch,
          sweepers: {},
          drainRetries: false,
          storageGauge: { read: (scope) => host.admin.scopeDatabaseSize(staff, scope.tenantId, scope.id), batch: 10_000 },
        });
        expect(report.errors.filter((e) => e.kind === 'storage' && e.id === s)).toEqual([]);
        const after = (await host.admin.readMeters(staff, { tenantId: ta })).perTenant[0]!.storage!;
        expect(after).toMatchObject({ sampled: 1, total: 1, failing: 0 });
        expect(after.oldestReadAt! >= before).toBe(true);
        expect(after.bytes).toBeGreaterThan(0);
      });

      it('leaves a provisioning scope, which has no store yet, out of the figure entirely', async () => {
        const tp = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tp, slug: 'gauge-provisioning', name: 'Gauge Provisioning' });
        const s = await newScope(tp);
        const pending = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tp, scopeId: pending }); // not activated
        expect((await host.admin.getScopeRecord(staff, tp, pending))!.status).toBe('provisioning');
        await record(tp, s, 10, day(0, '08:00:00'));
        // A reading for it is refused too, so it can never enter the sum.
        expect(await record(tp, pending, 99, day(0, '08:00:00'))).toEqual({ recorded: 0 });
        expect((await host.admin.readMeters(staff, { tenantId: tp })).perTenant[0]!.storage).toMatchObject({
          bytes: 10,
          sampled: 1,
          total: 1, // not "1 of 2": the tenant's figure is whole
        });
      });

      it('neither counts nor accepts a reading for a scope archived before it held data; one archived from active still counts', async () => {
        const tv = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tv, slug: 'gauge-abandoned', name: 'Gauge Abandoned' });
        const kept = await newScope(tv);
        await record(tv, kept, 50, day(0, '09:00:00'));
        // A failed provision is archived straight from `provisioning` (it never held data).
        const abandoned = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tv, scopeId: abandoned });
        await host.admin.archiveScope(staff, tv, abandoned);
        expect((await host.admin.getScopeRecord(staff, tv, abandoned))!.archivedFromStatus).toBe('provisioning');
        // An app deleted after it served is archived from `active`.
        const deleted = await newScope(tv);
        await record(tv, deleted, 70, day(-2, '09:00:00')); // due again by the time the pass runs
        await host.admin.archiveScope(staff, tv, deleted);
        expect((await host.admin.getScopeRecord(staff, tv, deleted))!.archivedFromStatus).toBe('active');

        expect(await record(tv, abandoned, 99, day(0, '10:00:00'))).toEqual({ recorded: 0 });
        expect((await host.admin.readMeters(staff, { tenantId: tv })).perTenant[0]!.storage).toMatchObject({
          bytes: 120,
          sampled: 2,
          total: 2, // kept + deleted; never the abandoned one
        });
        // The storage phase never wakes it.
        const asked: string[] = [];
        await runPlatformSweep(host, {
          actor: staff,
          fetch: connectorTestFetch,
          sweepers: {},
          drainRetries: false,
          storageGauge: {
            read: async (scope) => {
              asked.push(scope.id);
              return host.admin.scopeDatabaseSize(staff, scope.tenantId, scope.id);
            },
            batch: 10_000,
          },
        });
        expect(asked).not.toContain(abandoned);
        expect(asked).toContain(deleted);

        // Unarchiving clears it, as it clears archivedAt.
        await host.admin.unarchiveScope(staff, tv, deleted);
        expect((await host.admin.getScopeRecord(staff, tv, deleted))!.archivedFromStatus ?? null).toBeNull();
      });

      it("deletes a fork's samples when the fork is deleted", async () => {
        const tk = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tk, slug: 'gauge-fork', name: 'Gauge Fork' });
        const source = await newScope(tk);
        const fork = await host.snapshotScope(staff, tk, source);
        // A sample past retention: the prune reads the raw table, with no join to the scope
        // row, so it sees a leftover that every other read would hide once the row is gone.
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        expect(await record(tk, fork, 9, old.toISOString())).toEqual({ recorded: 1 });

        await host.deleteSnapshot(staff, tk, fork);
        expect(await host.admin.pruneScopeStorage!(staff, 500)).toBe(0);
      });

      it("deletes a fork's attachment samples with its other samples, and keeps its source's (#2501)", async () => {
        const tk = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tk, slug: 'gauge-fork-attachments', name: 'Gauge Fork Attachments' });
        const source = await newScope(tk);
        const fork = await host.snapshotScope(staff, tk, source);
        while ((await host.admin.pruneScopeStorage!(staff, 500)) > 0);
        const old = new Date();
        old.setUTCMonth(old.getUTCMonth() - 14);
        // Past retention, so the prune (which reads the raw tables) finds whatever the delete left.
        for (const s of [source, fork]) {
          await host.admin.recordScopeStorage!(staff, [{ tenantId: tk, scopeId: s, bytes: 1, readAt: old.toISOString(), attachments: 5 }]);
        }
        await host.deleteSnapshot(staff, tk, fork);
        // Only the source's database and attachment samples were left to prune: the fork's went with it.
        expect(await host.admin.pruneScopeStorage!(staff, 500)).toBe(2);
      });

      it('prunes samples older than thirteen months, at most the limit per call', async () => {
        const tp = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: tp, slug: 'gauge-prune', name: 'Gauge Prune' });
        const s = await newScope(tp);
        const monthsAgo = (m: number) => {
          const d = new Date();
          d.setUTCMonth(d.getUTCMonth() - m);
          return d.toISOString();
        };
        for (const m of [14, 15, 16]) await record(tp, s, m, monthsAgo(m));
        await record(tp, s, 12, monthsAgo(12)); // inside retention: kept
        await record(tp, s, 0, day(0, '04:00:00'));

        expect(await host.admin.pruneScopeStorage!(staff, 2)).toBe(2);
        expect(await host.admin.pruneScopeStorage!(staff, 2)).toBe(1);
        expect(await host.admin.pruneScopeStorage!(staff, 2)).toBe(0);
        expect((await host.admin.listScopeStorage!(staff, { scopeId: s })).map((r) => r.bytes)).toEqual([12, 0]);
        await expect(host.admin.pruneScopeStorage!(staff, -1)).rejects.toThrow(/limit/);
      });
    });

    // -- the daily request rollup (#2501) ----------------------------------------

    // -- outside connector releases (#2614) ------------------------------------------

    describe('an outside connector release audit (#2614)', () => {
      it('writes each step as its own action, the row being the record the control plane reads back', async () => {
        const digest = ulid().toLowerCase().padEnd(64, '0');
        const manifest = {
          provider: 'docbox', packageName: '@acme/docbox-connector', packageVersion: '1.2.0', protocolMajor: 1, entry: 'index.js',
          roles: ['probe', 'sweep'] as ('probe' | 'sweep')[], grants: [], outbound: ['api.docbox.example'], credentialFields: [],
        } as OutsideConnectorManifest;
        const steps: OutsideConnectorReleaseAudit[] = [
          { action: 'upload', provider: 'docbox', digest, manifest, sourceReferences: [] },
          { action: 'revoke', provider: 'docbox', digest, approvalId: 'A1', reason: 'withdrawn', emergency: true },
        ];
        for (const step of steps) await host.admin.recordOutsideConnectorRelease!(staff, step);
        for (const [action, step] of [['uploadOutsideConnectorRelease', steps[0]], ['revokeOutsideConnectorRelease', steps[1]]] as const) {
          const rows = (await host.admin.auditLog(staff, { action })).filter((r) => (r.after as { digest?: string }).digest === digest);
          expect(rows).toHaveLength(1);
          expect(rows[0]!.actor).toBe(staff);
          expect(rows[0]!.after).toEqual(step);
        }
      });

      it("keeps each release's newest upload and decision in its own record, written with the row (K-70)", async () => {
        const provider = `docbox-${ulid().slice(-10).toLowerCase()}`;
        const digest = 'c'.repeat(64);
        const manifest = {
          provider, packageName: '@acme/docbox-connector', packageVersion: '1.2.0', protocolMajor: 1, entry: 'index.js',
          roles: ['probe'] as 'probe'[], grants: [], outbound: [], credentialFields: [],
        } as OutsideConnectorManifest;
        const met = { met: true, evidence: 'reviewed' };
        const approve: OutsideConnectorReleaseAudit = {
          action: 'approve', provider, digest, approvalId: 'A1', reason: 'reviewed', manifest, sourceReferences: [],
          isolationReview: { egressLimitedToDeclaredHosts: met, credentialBehindRelay: met, resourceLimitsEnforced: met },
        };
        const records = () => host.admin.outsideConnectorReleases!(staff, { provider, limit: 10 });
        const rowOf = async (action: 'uploadOutsideConnectorRelease' | 'approveOutsideConnectorRelease' | 'revokeOutsideConnectorRelease') =>
          (await host.admin.auditLog(staff, { action })).find((r) => (r.after as { provider?: string }).provider === provider)!;
        expect(await records()).toEqual([]);

        await host.admin.recordOutsideConnectorRelease!(staff, { action: 'upload', provider, digest, manifest, sourceReferences: [] });
        const uploaded = await rowOf('uploadOutsideConnectorRelease');
        expect(await records()).toEqual([{ provider, digest, upload: { adminId: uploaded.id, at: uploaded.at }, decision: null }]);

        await host.admin.recordOutsideConnectorRelease!(staff, approve);
        const approved = await rowOf('approveOutsideConnectorRelease');
        expect((await records())[0]!.decision).toEqual({ adminId: approved.id, actor: staff, at: approved.at, entry: approve });

        // A normal revoke nothing holds is written, and its record moves with it.
        expect((await host.admin.revokeOutsideConnectorReleaseUnlessSelected!(staff, {
          action: 'revoke', provider, digest, approvalId: 'A1', reason: 'withdrawn', emergency: false,
        })).connections).toEqual([]);
        const revoked = await rowOf('revokeOutsideConnectorRelease');
        expect((await records())[0]).toMatchObject({ upload: { adminId: uploaded.id }, decision: { adminId: revoked.id, entry: { action: 'revoke' } } });
        expect(await host.admin.outsideConnectorReleases!(staff, { provider, decided: true, digest: 'd'.repeat(64), limit: 1 })).toEqual([]);
      });

      it('moves a connection between releases by compare-and-set, and revokes one only while no live connection holds it', async () => {
        const tenant = ulid() as TenantId;
        const id = ulid() as ConnectionId;
        const provider = `docbox-${id.slice(-10).toLowerCase()}`;
        const [first, second] = ['a'.repeat(64), 'b'.repeat(64)] as [string, string];
        await host.admin.createTenant(staff, { id: tenant, slug: `t-${tenant.toLowerCase()}`, name: 'Acme' });
        await host.admin.createConnection(staff, { id, tenantId: tenant, vertical: 'todo', provider, label: 'Docbox', secret: { apiKey: 'k' } });
        const held = async () => (await host.admin.listConnections(staff, { tenantId: tenant, includeRevoked: true }))[0]!.releaseDigest;
        const move = (from: string | null, to: string) =>
          host.admin.selectOutsideConnectorRelease!(staff, { connectionId: id, from, to, approvalId: 'A1' });
        const moves = () => host.admin.auditLog(staff, { tenantId: tenant, action: 'selectOutsideConnectorRelease' });
        const revoke = async (digest: string) => (await host.admin.revokeOutsideConnectorReleaseUnlessSelected!(staff, {
          action: 'revoke', provider, digest, approvalId: 'A1', reason: 'withdrawn', emergency: false,
        })).connections;
        const revokes = async (digest: string) =>
          (await host.admin.auditLog(staff, { action: 'revokeOutsideConnectorRelease' })).filter((r) => (r.after as { digest?: string }).digest === digest).length;

        expect(await held()).toBeNull();
        expect(await move(first, second)).toBe(false);
        expect(await moves()).toEqual([]);
        expect(await move(null, first)).toBe(true);
        expect(await held()).toBe(first);
        expect(await revoke(first)).toEqual([id]);
        expect(await revokes(first)).toBe(0);
        expect(await move(first, second)).toBe(true);
        expect((await moves()).map((r) => [r.before, r.after]).find(([before]) => (before as { digest: unknown }).digest === first))
          .toEqual([{ digest: first }, { id, provider, digest: second, approvalId: 'A1' }]);
        expect(await revoke(first)).toEqual([]);
        expect(await revokes(first)).toBe(1);

        // A revoked connection holds nothing back, and is moved no more.
        await host.admin.revokeConnection(staff, id);
        expect(await move(second, first)).toBe(false);
        expect(await revoke(second)).toEqual([]);
        expect(await held()).toBe(second);
      });

      it('stamps a delivery with the release of its first start, holds a revoke on it until it settles, and keeps start leases', async () => {
        const tenant = ulid() as TenantId;
        const id = ulid() as ConnectionId;
        const provider = `docbox-${id.slice(-10).toLowerCase()}`;
        const [first, second] = ['c'.repeat(64), 'd'.repeat(64)] as [string, string];
        const key = `${tenant}/scope/${ulid()}`;
        const start = (digest: string, delivery = true) =>
          host.admin.beginOutsideConnectorStart!({ provider, digest, connectionId: id, leaseMs: 5_000, ...(delivery ? { delivery: { key, tenantId: tenant } } : {}) });
        const revoke = (digest: string) => host.admin.revokeOutsideConnectorReleaseUnlessSelected!(staff, {
          action: 'revoke', provider, digest, approvalId: 'A1', reason: 'withdrawn', emergency: false,
        });

        // The first start stamps the release; a retry after the connection moved still runs it.
        const a = await start(first);
        expect(a.digest).toBe(first);
        const b = await start(second);
        expect(b.digest).toBe(first);
        expect(Date.parse(b.leaseExpiresAt)).toBeGreaterThanOrEqual(Date.parse(a.leaseExpiresAt));

        // Both starts are in flight; ending one leaves the other's lease as what a revoke waits for.
        expect(await host.admin.outsideConnectorStartsPending!(provider, first)).toBe(b.leaseExpiresAt >= a.leaseExpiresAt ? b.leaseExpiresAt : a.leaseExpiresAt);
        await host.admin.endOutsideConnectorStart!(a.startId);
        expect(await host.admin.outsideConnectorStartsPending!(provider, first)).toBe(b.leaseExpiresAt);
        await host.admin.endOutsideConnectorStart!(b.startId);
        expect(await host.admin.outsideConnectorStartsPending!(provider, first)).toBeNull();

        // The stamp holds a normal revoke back until the delivery settles; another release is not held.
        expect(await revoke(first)).toEqual({ connections: [], deliveries: [key] });
        expect(await revoke(second)).toEqual({ connections: [], deliveries: [] });
        await host.admin.settleOutsideConnectorDelivery!(key);
        expect(await revoke(first)).toEqual({ connections: [], deliveries: [] });

        // A start for no delivery stamps nothing, and runs the release it names.
        expect((await start(second, false)).digest).toBe(second);
        await expect(() => host.admin.beginOutsideConnectorStart!({ provider, digest: first, connectionId: id, leaseMs: 60_000 })).rejects.toThrow(/lease/);
      });
    });

    // -- the capability record (RFC wire-signing §7, Q8) ---------------------------

    describe('the capability record (RFC wire-signing §7, Q8)', () => {
      // Each test owns its verticals: the records are fleet-wide.
      const slugOf = (name: string) => `${name}-${ulid().slice(-8).toLowerCase()}`;
      const record = (over: Partial<WireAuthRecord> = {}): WireAuthRecord => ({
        envelope: 1,
        entrySkipped: null,
        state: 'dual',
        audience: 'acme-serving',
        routerKids: ['If4x36FUomE', 'fX5Yi3zNBp0'],
        platformKids: ['OfcT0KZEJT8'],
        withheld: null,
        ...over,
      });
      /** A record of an upload that gave no lists, and why. */
      const withheld = (reason: NonNullable<WireAuthRecord['withheld']>): WireAuthRecord =>
        record({ state: 'legacy-only', audience: null, routerKids: [], platformKids: [], withheld: reason });
      const at = (time: string) => `2026-10-24T${time}.000Z`;
      /** The whole fleet, one full page: every read names its reach and its limit. */
      const fleet = { reach: { fleet: true }, limit: LIST_PAGE_MAX } as const;
      /** The verticals this block registered: a record is written only beside its vertical's registration. */
      const registered = new Set<string>();
      const register = async (slug: string, ownerTenant?: TenantId) => {
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ...(ownerTenant ? { ownerTenant } : {}) });
        registered.add(slug);
      };
      const forget = async (slug: string) => {
        await host.admin.deleteVertical(staff, slug);
        registered.delete(slug);
      };
      /** Record `rec` for the script `<vertical>-<script>`, registering the vertical (platform-owned) first when no test did. */
      const put = async (vertical: string, script: string, versionId: string | null, rec: WireAuthRecord, time: string) => {
        if (!registered.has(vertical)) await register(vertical);
        await host.admin.recordWireAuth!(staff, { deploymentRef: `${vertical}-${script}`, verticalSlug: vertical, versionId, record: rec, recordedAt: at(time) });
      };

      it('keeps one record per deployment, the last upload’s, and lists one vertical’s by deployment', async () => {
        const [a, b] = [slugOf('wire-a'), slugOf('wire-b')];
        await put(a, 'serving', 'v1', record({ audience: `${a}-serving` }), '10:00:00');
        await put(a, 'archive', 'v1', record({ audience: `${a}-archive` }), '10:00:01');
        await put(b, 'serving', null, withheld('not-in-rollout'), '10:00:02');
        // The serving script uploaded again, for another version, given nothing this time: its record is replaced.
        await put(a, 'serving', 'v2', withheld('lists-refused'), '10:05:00');

        expect(await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a })).toEqual([
          { deploymentRef: `${a}-archive`, verticalSlug: a, versionId: 'v1', record: record({ audience: `${a}-archive` }), recordedAt: at('10:00:01') },
          { deploymentRef: `${a}-serving`, verticalSlug: a, versionId: 'v2', record: withheld('lists-refused'), recordedAt: at('10:05:00') },
        ]);
        const all = await host.admin.listWireAuth!(staff, { ...fleet });
        expect(all.filter((r) => r.verticalSlug === a || r.verticalSlug === b).map((r) => r.deploymentRef)).toEqual([`${a}-archive`, `${a}-serving`, `${b}-serving`]);
        // An entry the uploader left off is recorded as such: no envelope, and why.
        await put(b, 'serving', null, record({ envelope: null, entrySkipped: 'an older bundle' }), '10:06:00');
        expect((await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: b }))[0]!.record).toMatchObject({ envelope: null, entrySkipped: 'an older bundle' });
      });

      it('writes each record to the admin log, naming the vertical, the script and the version, never a key', async () => {
        const a = slugOf('wire-log');
        await put(a, 'serving', 'v1', record(), '11:00:00');
        const rows = (await host.admin.auditLog(staff, { action: 'recordWireAuth' })).filter((r) => r.vertical === a);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.actor).toBe(staff);
        expect(rows[0]!.after).toEqual({ vertical: a, deploymentRef: `${a}-serving`, versionId: 'v1', record: record() });
      });

      it('refuses a record that does not parse, or contradicts itself, and stores nothing for it', async () => {
        const a = slugOf('wire-bad');
        const good = { deploymentRef: `${a}-serving`, verticalSlug: a, versionId: null, record: record(), recordedAt: at('12:00:00') };
        for (const bad of [
          { ...good, deploymentRef: '' },
          { ...good, verticalSlug: '' },
          { ...good, recordedAt: 'yesterday' },
          // A version no entry verifies (`2` is version 2's, K-66).
          { ...good, record: { ...record(), envelope: 3 } },
          { ...good, record: { ...record(), state: 'on' } },
          { ...good, record: { ...record(), withheld: 'because' } },
          // An envelope beside a reason the entry was left off, or neither.
          { ...good, record: record({ entrySkipped: 'an older bundle' }) },
          { ...good, record: record({ envelope: null }) },
          // Lists given beside a reason none were, lists given naming no key, and a reason with lists still named.
          { ...good, record: record({ withheld: 'unconfigured' }) },
          { ...good, record: record({ routerKids: [] }) },
          { ...good, record: record({ platformKids: [] }) },
          { ...good, record: { ...withheld('unconfigured'), routerKids: ['If4x36FUomE'] } },
          { ...good, record: { ...withheld('unconfigured'), state: 'dual' } },
        ]) {
          await expectRefusal(host.admin.recordWireAuth!(staff, bad as never), 'validation_failed');
        }
        expect(await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a })).toEqual([]);
      });

      it('reads a page at a time by script name, and each read is access-logged', async () => {
        const a = slugOf('wire-page');
        for (const [i, script] of ['a1', 'a2', 'a3'].entries()) await put(a, script, null, record(), `14:00:0${i}`);
        const reach = { fleet: true } as const;
        const first = await host.admin.listWireAuth!(staff, { reach, verticalSlug: a, limit: 2 });
        expect(first.map((r) => r.deploymentRef)).toEqual([`${a}-a1`, `${a}-a2`]);
        const rest = await host.admin.listWireAuth!(staff, { reach, verticalSlug: a, limit: 2, cursor: first.at(-1)!.deploymentRef });
        expect(rest.map((r) => r.deploymentRef)).toEqual([`${a}-a3`]);
        expect((await host.admin.listWireAuth!(staff, { reach, verticalSlug: a, order: 'desc', limit: 1 })).map((r) => r.deploymentRef)).toEqual([`${a}-a3`]);
        // The cap is a full page, and one past it is refused, not clamped.
        expect(await host.admin.listWireAuth!(staff, { reach, verticalSlug: a, limit: LIST_PAGE_MAX })).toHaveLength(3);

        const reads = (await host.admin.accessLog(staff, { method: 'listWireAuth' }))
          .map((e) => ({ actor: e.actor, params: JSON.parse(e.params ?? 'null') as Record<string, unknown>, count: e.resultCount }))
          .filter((e) => e.params?.['verticalSlug'] === a);
        expect(reads).toEqual([
          { actor: staff, params: { reach, verticalSlug: a, limit: 2 }, count: 2 },
          { actor: staff, params: { reach, verticalSlug: a, limit: 2, cursor: `${a}-a2` }, count: 1 },
          { actor: staff, params: { reach, verticalSlug: a, order: 'desc', limit: 1 }, count: 1 },
          { actor: staff, params: { reach, verticalSlug: a, limit: LIST_PAGE_MAX }, count: 3 },
        ]);
      });

      it('refuses a read that does not name its reach and its limit, and logs no access for it', async () => {
        const a = slugOf('wire-refuse');
        await put(a, 'serving', null, record(), '15:00:00');
        const t = ulid();
        for (const bad of [
          // No filter, no reach, an empty reach, both reaches, a reach that is not one.
          undefined,
          { limit: 10, verticalSlug: a },
          { reach: {}, limit: 10, verticalSlug: a },
          { reach: { tenantId: t, fleet: true }, limit: 10, verticalSlug: a },
          { reach: { fleet: false }, limit: 10, verticalSlug: a },
          { reach: { fleet: 'yes' }, limit: 10, verticalSlug: a },
          { reach: { tenantId: 'acme' }, limit: 10, verticalSlug: a },
          { reach: { tenantId: '' }, limit: 10, verticalSlug: a },
          { reach: { tenantId: t, extra: 1 }, limit: 10, verticalSlug: a },
          { reach: 'fleet', limit: 10, verticalSlug: a },
          // No limit, or one outside 1..LIST_PAGE_MAX.
          { reach: { fleet: true }, verticalSlug: a },
          ...[0, -1, 1.5, LIST_PAGE_MAX + 1, Number.POSITIVE_INFINITY, Number.NaN, '10'].map((limit) => ({ reach: { fleet: true }, limit, verticalSlug: a })),
          // The optional fields in their own types, and the text ones no longer than their bound.
          { reach: { fleet: true }, limit: 10, verticalSlug: '' },
          { reach: { fleet: true }, limit: 10, verticalSlug: 'x'.repeat(257) },
          { reach: { fleet: true }, limit: 10, verticalSlug: a, cursor: 7 },
          { reach: { fleet: true }, limit: 10, verticalSlug: a, cursor: '' },
          { reach: { fleet: true }, limit: 10, verticalSlug: a, cursor: 'x'.repeat(257) },
          { reach: { fleet: true }, limit: 10, verticalSlug: a, order: 'sideways' },
          // Only the filter's own keys: an unknown one is refused, never carried across or logged.
          { reach: { fleet: true }, limit: 10, verticalSlug: a, tenantId: t },
          { reach: { fleet: true }, limit: 10, verticalSlug: a, extra: 'x'.repeat(400) },
          { reach: { fleet: true }, limit: 10, verticalSlug: a, offset: 0 },
          // Arrays are not a filter, nor a reach.
          [{ reach: { fleet: true }, limit: 10, verticalSlug: a }],
          { reach: [{ fleet: true }], limit: 10, verticalSlug: a },
        ]) {
          await expectRefusal(host.admin.listWireAuth!(staff, bad as never), 'validation_failed');
        }
        const reads = (await host.admin.accessLog(staff, { method: 'listWireAuth' })).filter((e) => (e.params ?? '').includes(a));
        expect(reads).toEqual([]);
      });

      it('confines a tenant’s read to the verticals it owns now', async () => {
        const [owner, other] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
        await host.admin.createTenant(staff, { id: owner, slug: `wire-own-${owner.slice(-6).toLowerCase()}`, name: 'Wire Owner' });
        await host.admin.createTenant(staff, { id: other, slug: `wire-oth-${other.slice(-6).toLowerCase()}`, name: 'Wire Other' });
        const [mine, theirs, platform] = [slugOf('wire-mine'), slugOf('wire-theirs'), slugOf('wire-plat')];
        await register(mine, owner);
        await register(theirs, other);
        await register(platform);
        for (const [i, slug] of [mine, theirs, platform].entries()) {
          await put(slug, 'serving', null, record(), `16:00:0${i}`);
          await put(slug, 'archive', 'v1', record(), `16:00:1${i}`);
        }
        const refs = async (reach: { tenantId: TenantId } | { fleet: true }, verticalSlug?: string) =>
          (await host.admin.listWireAuth!(staff, { reach, limit: LIST_PAGE_MAX, ...(verticalSlug ? { verticalSlug } : {}) }))
            .map((r) => r.deploymentRef)
            .filter((ref) => [mine, theirs, platform].some((slug) => ref.startsWith(`${slug}-`)));

        expect(await refs({ tenantId: owner })).toEqual([`${mine}-archive`, `${mine}-serving`]);
        expect(await refs({ tenantId: other })).toEqual([`${theirs}-archive`, `${theirs}-serving`]);
        // Naming another tenant's vertical inside one tenant's reach reaches nothing, not that vertical.
        expect(await refs({ tenantId: owner }, theirs)).toEqual([]);
        expect(await refs({ tenantId: owner }, mine)).toEqual([`${mine}-archive`, `${mine}-serving`]);
        // A tenant that owns nothing reaches nothing; a vertical no tenant owns is reached by the fleet alone.
        expect(await refs({ tenantId: tenantId.parse(ulid()) })).toEqual([]);
        for (const slug of [mine, theirs, platform]) {
          expect(await refs({ fleet: true }, slug)).toEqual([`${slug}-archive`, `${slug}-serving`]);
        }
        // A page inside the reach pages over the tenant's records only.
        const page = await host.admin.listWireAuth!(staff, { reach: { tenantId: owner }, limit: 1 });
        expect(page.map((r) => r.deploymentRef)).toEqual([`${mine}-archive`]);
        const next = await host.admin.listWireAuth!(staff, { reach: { tenantId: owner }, limit: 1, cursor: page[0]!.deploymentRef });
        expect(next.map((r) => r.deploymentRef)).toEqual([`${mine}-serving`]);
        expect(await host.admin.listWireAuth!(staff, { reach: { tenantId: owner }, limit: 1, cursor: next[0]!.deploymentRef })).toEqual([]);
      });

      it('reads only the filter’s own fields, and echoes an unknown key no longer than its bound', async () => {
        const a = slugOf('wire-own');
        await put(a, 'archive', null, record(), '19:00:00');
        await put(a, 'serving', null, record(), '19:00:01');
        const refs = (rows: { deploymentRef: string }[]) => rows.map((r) => r.deploymentRef);

        // An inherited cursor or order is not the caller's: it is neither applied nor judged, and the
        // judged copy that is logged carries none of it.
        const inherited = Object.assign(Object.create({ cursor: `${a}-serving`, order: 'sideways' }) as object, {
          reach: { fleet: true },
          limit: LIST_PAGE_MAX,
          verticalSlug: a,
        });
        expect(refs(await host.admin.listWireAuth!(staff, inherited as never))).toEqual([`${a}-archive`, `${a}-serving`]);
        const logged = (await host.admin.accessLog(staff, { method: 'listWireAuth' })).filter((e) => (e.params ?? '').includes(a));
        expect(logged.map((e) => e.params)).toEqual([JSON.stringify({ reach: { fleet: true }, verticalSlug: a, limit: LIST_PAGE_MAX })]);

        // A reach or a limit only inherited is no reach or limit at all, and an inherited tenant is no tenant.
        for (const bad of [
          Object.create({ reach: { fleet: true }, limit: 10 }) as object,
          Object.assign(Object.create({ limit: 10 }) as object, { reach: { fleet: true }, verticalSlug: a }),
          Object.assign(Object.create({ reach: { fleet: true } }) as object, { limit: 10, verticalSlug: a }),
          { reach: Object.create({ tenantId: ulid() }) as object, limit: 10, verticalSlug: a },
          { reach: Object.create({ fleet: true }) as object, limit: 10, verticalSlug: a },
        ]) {
          await expectRefusal(host.admin.listWireAuth!(staff, bad as never), 'validation_failed');
        }

        // An unknown key is named in the refusal, cut to its bound with an ellipsis.
        const longKey = 'k'.repeat(400);
        const error = await host.admin.listWireAuth!(staff, { reach: { fleet: true }, limit: 10, [longKey]: 1 } as never).then(
          () => null,
          (e: unknown) => e,
        );
        expect(errorCodeOf(error)).toBe('validation_failed');
        const message = (error as Error).message;
        expect(message).toContain(`${'k'.repeat(64)}…`);
        expect(message).not.toContain('k'.repeat(65));
      });

      it('logs a tenant’s read against that tenant and the fleet’s against none, the judged filter with its reach first', async () => {
        const owner = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: owner, slug: `wire-log-${owner.slice(-6).toLowerCase()}`, name: 'Wire Log' });
        const mine = slugOf('wire-logged');
        await register(mine, owner);
        await put(mine, 'serving', null, record(), '17:00:00');

        // The reach given last, as a caller may spell it: the log still names it first.
        await host.admin.listWireAuth!(staff, { limit: 5, verticalSlug: mine, reach: { tenantId: owner } });
        const forTenant = await host.admin.accessLog(staff, { method: 'listWireAuth', tenantId: owner });
        expect(forTenant.map((e) => ({ tenantId: e.tenantId, params: e.params, count: e.resultCount }))).toEqual([
          { tenantId: owner, params: JSON.stringify({ reach: { tenantId: owner }, verticalSlug: mine, limit: 5 }), count: 1 },
        ]);

        // The fleet's read is logged against no tenant, and is told apart by its reach.
        await host.admin.listWireAuth!(staff, { reach: { fleet: true }, limit: 5, verticalSlug: mine });
        const fleetRows = (await host.admin.accessLog(staff, { method: 'listWireAuth' })).filter((e) => (e.params ?? '').includes(mine) && e.tenantId === null);
        expect(fleetRows.map((e) => e.params)).toEqual([JSON.stringify({ reach: { fleet: true }, verticalSlug: mine, limit: 5 })]);
        expect(await host.admin.accessLog(staff, { method: 'listWireAuth', tenantId: owner })).toHaveLength(1);

        // A vertical and a cursor at their longest cannot push the reach out of the logged text, which
        // the log keeps cut to a bounded length.
        const long = 'z'.repeat(WIRE_AUTH_FILTER_TEXT_MAX);
        await host.admin.listWireAuth!(staff, { cursor: long, verticalSlug: long, limit: 5, reach: { tenantId: owner } });
        const logged = (await host.admin.accessLog(staff, { method: 'listWireAuth', tenantId: owner })).map((e) => e.params ?? '');
        expect(logged).toHaveLength(2);
        for (const params of logged) expect(params.startsWith(`{"reach":{"tenantId":"${owner}"}`)).toBe(true);
      });

      it('follows the vertical’s current owner, resolved when the read runs', async () => {
        const [first, second] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
        await host.admin.createTenant(staff, { id: first, slug: `wire-fst-${first.slice(-6).toLowerCase()}`, name: 'Wire First' });
        await host.admin.createTenant(staff, { id: second, slug: `wire-snd-${second.slice(-6).toLowerCase()}`, name: 'Wire Second' });
        const slug = slugOf('wire-owned');
        const refsOf = async (owner: TenantId) =>
          (await host.admin.listWireAuth!(staff, { reach: { tenantId: owner }, limit: LIST_PAGE_MAX, verticalSlug: slug })).map((r) => r.deploymentRef);

        // The owner reads what was recorded while it held the slug.
        await register(slug, first);
        await put(slug, 'archive', 'v0', record(), '18:00:00');
        expect(await refsOf(first)).toEqual([`${slug}-archive`]);
        await put(slug, 'serving', 'v1', record(), '18:00:01');
        expect(await refsOf(first)).toEqual([`${slug}-archive`, `${slug}-serving`]);

        // An owner changes by deleting the vertical, which takes its records, and registering it again:
        // the tenant that held it reads nothing after, the new owner reads only what was recorded since.
        await forget(slug);
        await register(slug, second);
        expect(await refsOf(first)).toEqual([]);
        expect(await refsOf(second)).toEqual([]);
        await put(slug, 'serving', 'v2', record(), '18:00:02');
        expect(await refsOf(first)).toEqual([]);
        expect(await refsOf(second)).toEqual([`${slug}-serving`]);
      });

      it('writes no record, and no admin row, for a vertical the registry does not hold', async () => {
        const never = slugOf('wire-unreg');
        const gone = slugOf('wire-gone');
        await put(gone, 'serving', 'v1', record(), '20:00:00');
        await forget(gone);
        for (const slug of [never, gone]) {
          await expectRefusal(
            host.admin.recordWireAuth!(staff, { deploymentRef: `${slug}-serving`, verticalSlug: slug, versionId: 'v2', record: record(), recordedAt: at('20:00:01') }),
            'not_found',
          );
          expect(await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: slug })).toEqual([]);
        }
        const rows = (await host.admin.auditLog(staff, { action: 'recordWireAuth' })).filter((r) => r.vertical === never || r.vertical === gone);
        // Only the one write made while `gone` was registered.
        expect(rows.map((r) => (r.after as { versionId: string }).versionId)).toEqual(['v1']);
        // Registered again, the slug's records start empty: nothing written while unregistered survives.
        await register(gone);
        expect(await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: gone })).toEqual([]);
      });

      it('keeps a walk’s hold on a record, by binding name, and refuses a hold it cannot read', async () => {
        const a = slugOf('wire-hold');
        const hold = { reason: 'verify' as const, bindings: ['SCOPE', 'SUBSTRAT_WIRE_STATE'], at: at('22:00:00') };
        await put(a, 'archive', 'v1', { ...record(), walkHold: hold } as WireAuthRecord, '22:00:00');
        expect((await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a }))[0]!.record.walkHold).toEqual(hold);
        // The next upload of the script writes a record without it.
        await put(a, 'archive', 'v1', record(), '22:00:01');
        expect((await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a }))[0]!.record.walkHold).toBeUndefined();
        const good = { deploymentRef: `${a}-archive`, verticalSlug: a, versionId: 'v1', recordedAt: at('22:00:02') };
        for (const walkHold of [
          { ...hold, reason: 'because' },
          { ...hold, at: 'yesterday' },
          { ...hold, bindings: [''] },
          { ...hold, bindings: Array.from({ length: 65 }, (_, i) => `B${i}`) },
          { ...hold, value: 'not a field' },
          // The count of names past the cap is a positive whole number when given.
          { ...hold, more: 0 },
          { ...hold, more: 1.5 },
        ]) {
          await expectRefusal(host.admin.recordWireAuth!(staff, { ...good, record: { ...record(), walkHold } } as never), 'validation_failed');
        }
        expect((await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a }))[0]!.record.walkHold).toBeUndefined();

        // A hold of more names than it keeps: the first ones, and how many more.
        const many = { ...hold, bindings: Array.from({ length: 64 }, (_, i) => `B${i}`), more: 6 };
        await put(a, 'archive', 'v1', { ...record(), walkHold: many } as WireAuthRecord, '22:00:02');
        expect((await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a }))[0]!.record.walkHold).toEqual(many);
        await put(a, 'archive', 'v1', record(), '22:00:02');

        // `unverified`, the walk's record of a script it could not confirm: lists claimed by none, and
        // only beside a hold. Without the hold, or beside lists, it is refused.
        const unverified = withheld('unverified');
        await expectRefusal(host.admin.recordWireAuth!(staff, { ...good, record: unverified }), 'validation_failed');
        await expectRefusal(host.admin.recordWireAuth!(staff, { ...good, record: { ...record(), withheld: 'unverified', walkHold: hold } } as never), 'validation_failed');
        await put(a, 'archive', 'v1', { ...unverified, walkHold: hold } as WireAuthRecord, '22:00:03');
        expect((await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a }))[0]!.record).toMatchObject({ withheld: 'unverified', state: 'legacy-only', routerKids: [], walkHold: hold });
      });

      it('audits a pass of the fleet walk as walkWireAuth, naming scripts and reasons, never a value', async () => {
        const entry = {
          apply: true,
          confirm: false,
          from: null,
          next: 'acme/crm|01HZZZZZZZZZZZZZZZZZZZZZZZ',
          walked: 3,
          updated: ['acme-crm'],
          held: ['acme-crm-01hzzzzzzzzzzzzzzzzzzzzzzz'],
          released: [],
          skipped: [{ deploymentRef: 'acme-crm-01hyyyyyyyyyyyyyyyyyyyyyyy', reason: 'no-entry' }],
          failed: [{ deploymentRef: 'acme-crm-01hzzzzzzzzzzzzzzzzzzzzzzz', reason: 'verify' }],
        };
        await host.admin.recordWireWalk!(staff, entry);
        const rows = (await host.admin.auditLog(staff, { action: 'walkWireAuth' })).filter((r) => (r.after as { next?: string }).next === entry.next);
        expect(rows).toHaveLength(1);
        expect(rows[0]!.actor).toBe(staff);
        expect(rows[0]!.after).toEqual(entry);
      });

      it('keeps the down channel the newest applied walk pass gave in its own record, which a dry run does not move (K-70)', async () => {
        const pass = (apply: boolean, downChannel?: 'dual' | 'signed-only') => ({
          apply, confirm: false, from: null, next: null, walked: 0, updated: [], held: [], released: [], skipped: [], failed: [],
          ...(downChannel ? { downChannel } : {}),
        });
        await host.admin.recordWireWalk!(staff, pass(true, 'signed-only'));
        const [admitted] = await host.admin.auditLog(staff, { action: 'walkWireAuth', order: 'desc', limit: 1 });
        expect(await host.admin.wireDownChannel!(staff)).toEqual({ downChannel: 'signed-only', adminId: admitted!.id, at: admitted!.at });
        await host.admin.recordWireWalk!(staff, pass(false, 'dual'));
        expect((await host.admin.wireDownChannel!(staff))?.adminId).toBe(admitted!.id);
        await host.admin.recordWireWalk!(staff, pass(true));
        expect((await host.admin.wireDownChannel!(staff))?.downChannel).toBeNull();
      });

      it('keeps the passes of the newest walk in their own record, from its start, without its dry runs (K-70)', async () => {
        const pass = (apply: boolean, from: string | null, next: string | null) => ({
          apply, confirm: true, startedAt: '2026-12-17T10:00:00.000Z', from, next, walked: 0, updated: [], held: [], released: [], skipped: [], failed: [],
        });
        await host.admin.recordWireWalk!(staff, pass(true, null, 'acme/crm|'));
        await host.admin.recordWireWalk!(staff, pass(false, 'acme/crm|', null));
        await host.admin.recordWireWalk!(staff, pass(true, 'acme/crm|', null));
        const rows = await host.admin.auditLog(staff, { action: 'walkWireAuth', order: 'desc', limit: 3 });
        expect(await host.admin.wireWalkPasses!(staff, 10)).toEqual([
          { adminId: rows[0]!.id, after: rows[0]!.after, at: rows[0]!.at },
          { adminId: rows[2]!.id, after: rows[2]!.after, at: rows[2]!.at },
        ]);
      });

      it('restores the owners and the records together, from one dump', async () => {
        const [first, second] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
        await host.admin.createTenant(staff, { id: first, slug: `wire-rst-${first.slice(-6).toLowerCase()}`, name: 'Wire Restore' });
        const slug = slugOf('wire-restore');
        await register(slug, first);
        await put(slug, 'serving', 'v1', record(), '21:00:00');
        const backup = await host.admin.exportDirectory(staff);

        // Diverge past the copy: the vertical deleted (its records with it) and taken by another tenant.
        await host.admin.createTenant(staff, { id: second, slug: `wire-rs2-${second.slice(-6).toLowerCase()}`, name: 'Wire Restore 2' });
        await forget(slug);
        await register(slug, second);
        await put(slug, 'archive', 'v2', record(), '21:00:01');

        await host.admin.restoreDirectory(staff, backup);
        registered.add(slug);
        // The copy's owner reads the copy's records, and nothing of the divergence came back with it.
        const reads = async (reach: { tenantId: TenantId } | { fleet: true }) =>
          (await host.admin.listWireAuth!(staff, { reach, limit: LIST_PAGE_MAX, verticalSlug: slug })).map((r) => [r.deploymentRef, r.versionId]);
        expect(await reads({ tenantId: first })).toEqual([[`${slug}-serving`, 'v1']]);
        expect(await reads({ tenantId: second })).toEqual([]);
        expect(await reads({ fleet: true })).toEqual([[`${slug}-serving`, 'v1']]);
      });

      it('forgets a vertical’s records with the vertical', async () => {
        const a = slugOf('wire-del');
        await register(a);
        await put(a, 'serving', null, record(), '13:00:00');
        const kept = slugOf('wire-kept');
        await put(kept, 'serving', null, record(), '13:00:01');
        await forget(a);
        expect(await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: a })).toEqual([]);
        // Another vertical's record is not touched.
        expect(await host.admin.listWireAuth!(staff, { ...fleet, verticalSlug: kept })).toHaveLength(1);
      });
    });

    describe('the daily request rollup (#2501)', () => {
      // Each test owns its days, because the rollup's record of a day is fleet-wide.
      const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
      const monthsAgo = (m: number) => {
        const d = new Date();
        d.setUTCMonth(d.getUTCMonth() - m);
        return d.toISOString().slice(0, 10);
      };
      const at = (day: string, time: string) => `${day}T${time}.000Z`;
      const ids = () => ({ tenant: tenantId.parse(ulid()), scope: scopeId.parse(ulid()) });
      // `n` requests, all served (2xx) unless a split is given.
      const served = (
        n: number,
        split: Partial<{ class2xx: number; class3xx: number; class4xx: number; class5xx: number; rateLimited: number }> = {},
      ) => ({ requests: n, class2xx: n, class3xx: 0, class4xx: 0, class5xx: 0, rateLimited: 0, ...split });

      it('keeps one row per (day, tenant, vertical, scope) with its status split, every count an estimate, and a later read replaces the day', async () => {
        const day = dayAgo(2);
        const [a, b] = [ids(), ids()];
        // 40 routed: 30 served, 1 redirected, 7 refused (5 of them the router's rate limit), 2 failed.
        const split = { class2xx: 30, class3xx: 1, class4xx: 7, class5xx: 2, rateLimited: 5 };
        expect(
          await host.admin.recordRequestDay!(staff, {
            day,
            attemptedAt: at(day, '23:00:00'),
            counts: [
              { tenantId: a.tenant, vertical: 'acme-crm', scopeId: a.scope, ...served(40, split), sampled: true },
              // A request that resolved to no vertical is kept under none.
              { tenantId: a.tenant, vertical: null, scopeId: a.scope, ...served(2), sampled: false },
              { tenantId: b.tenant, vertical: 'acme-crm', scopeId: b.scope, ...served(5), sampled: false },
            ],
          }),
        ).toEqual({ recorded: 3 });
        expect(await host.admin.listRequestDays!(staff, { tenantId: a.tenant })).toEqual([
          { day, tenantId: a.tenant, vertical: null, scopeId: a.scope, ...served(2), sampled: false, estimated: true },
          { day, tenantId: a.tenant, vertical: 'acme-crm', scopeId: a.scope, ...served(40, split), sampled: true, estimated: true },
        ]);

        // Read again, the day is what the newer read counted: a key it no longer names is gone.
        await host.admin.recordRequestDay!(staff, {
          day,
          attemptedAt: at(day, '23:30:00'),
          counts: [{ tenantId: a.tenant, vertical: 'acme-crm', scopeId: a.scope, ...served(41), sampled: true }],
        });
        expect((await host.admin.listRequestDays!(staff, { since: day, until: day })).map((r) => [r.tenantId, r.requests])).toEqual([
          [a.tenant, 41],
        ]);
        expect(await host.admin.listRequestRollupDays!(staff, { since: day, until: day })).toEqual([
          {
            day,
            attemptedAt: at(day, '23:30:00'),
            readAt: at(day, '23:30:00'),
            rows: 1,
            error: null,
            saturated: false,
            failingSince: null,
            failingCount: null,
          },
        ]);
        // K-24: both reads are attributable.
        const reads = await host.admin.accessLog(staff, { method: 'listRequestDays' });
        expect(reads.some((r) => r.tenantId === a.tenant)).toBe(true);
        expect((await host.admin.accessLog(staff, { method: 'listRequestRollupDays' })).length).toBeGreaterThan(0);
      });

      it('records a failed read as the attempt, writes nothing of the day, and keeps a read that succeeded', async () => {
        const day = dayAgo(3);
        const t = ids();
        expect(await host.admin.recordRequestDay!(staff, { day, attemptedAt: at(day, '01:00:00'), error: 'HTTP 503' })).toEqual({
          recorded: 0,
        });
        expect(await host.admin.listRequestRollupDays!(staff, { since: day, until: day })).toEqual([
          // A failure named no run, so it starts one of its own.
          {
            day,
            attemptedAt: at(day, '01:00:00'),
            readAt: null,
            rows: null,
            error: 'HTTP 503',
            saturated: false,
            failingSince: at(day, '01:00:00'),
            failingCount: 1,
          },
        ]);
        expect(await host.admin.listRequestDays!(staff, { since: day, until: day })).toEqual([]);

        // A success clears the error, and ends the run the failure had started.
        await host.admin.recordRequestDay!(staff, {
          day,
          attemptedAt: at(day, '02:00:00'),
          counts: [{ tenantId: t.tenant, vertical: 'acme-crm', scopeId: t.scope, ...served(9), sampled: false }],
        });
        expect((await host.admin.listRequestRollupDays!(staff, { since: day, until: day }))[0]).toMatchObject({
          readAt: at(day, '02:00:00'),
          error: null,
          failingSince: null,
          failingCount: null,
        });
        // A later failure records the attempt and leaves the day's rows and its successful read. It
        // names the run it extends, and the record keeps that run's start and length.
        await host.admin.recordRequestDay!(staff, {
          day,
          attemptedAt: at(day, '03:00:00'),
          error: 'HTTP 503',
          failingSince: at(day, '00:30:00'),
          failingCount: 4,
        });
        expect(await host.admin.listRequestRollupDays!(staff, { since: day, until: day })).toEqual([
          {
            day,
            attemptedAt: at(day, '03:00:00'),
            readAt: at(day, '02:00:00'),
            rows: 1,
            error: 'HTTP 503',
            saturated: false,
            failingSince: at(day, '00:30:00'),
            failingCount: 4,
          },
        ]);
        await expect(
          host.admin.recordRequestDay!(staff, { day, attemptedAt: at(day, '04:00:00'), error: 'HTTP 503', failingCount: 0 }),
        ).rejects.toThrow(/failingCount/);
        expect((await host.admin.listRequestDays!(staff, { since: day, until: day })).map((r) => r.requests)).toEqual([9]);
      });

      it('records a saturated day as a standing state on its record, and a later read clears it', async () => {
        const day = dayAgo(8);
        const t = ids();
        await host.admin.recordRequestDay!(staff, {
          day,
          attemptedAt: at(day, '01:00:00'),
          error: 'more than 50000 groups',
          saturated: true,
          failingSince: at(day, '00:00:00'),
          failingCount: 3,
        });
        // Saturated belongs to no run of failures, even when it is handed one.
        expect(await host.admin.listRequestRollupDays!(staff, { since: day, until: day })).toEqual([
          {
            day,
            attemptedAt: at(day, '01:00:00'),
            readAt: null,
            rows: null,
            error: 'more than 50000 groups',
            saturated: true,
            failingSince: null,
            failingCount: null,
          },
        ]);
        // Its twin: an ordinary failure of the same day is not saturated, and does start a run.
        await host.admin.recordRequestDay!(staff, { day, attemptedAt: at(day, '02:00:00'), error: 'HTTP 503' });
        expect((await host.admin.listRequestRollupDays!(staff, { since: day, until: day }))[0]).toMatchObject({
          saturated: false,
          failingCount: 1,
        });
        await host.admin.recordRequestDay!(staff, { day, attemptedAt: at(day, '03:00:00'), error: 'too many', saturated: true });
        await host.admin.recordRequestDay!(staff, {
          day,
          attemptedAt: at(day, '04:00:00'),
          counts: [{ tenantId: t.tenant, vertical: 'acme-crm', scopeId: t.scope, ...served(2), sampled: false }],
        });
        expect((await host.admin.listRequestRollupDays!(staff, { since: day, until: day }))[0]).toMatchObject({
          readAt: at(day, '04:00:00'),
          error: null,
          saturated: false,
          failingSince: null,
          failingCount: null,
        });
      });

      it('refuses a malformed count whole, writing none of the day; the same day well formed is written', async () => {
        const day = dayAgo(4);
        const t = ids();
        const good = { tenantId: t.tenant, vertical: 'acme-crm', scopeId: t.scope, ...served(3), sampled: false };
        await expect(
          host.admin.recordRequestDay!(staff, {
            day,
            attemptedAt: at(day, '04:00:00'),
            counts: [good, { ...good, tenantId: 'not-a-tenant-id', ...served(1) }],
          }),
        ).rejects.toThrow();
        await expect(
          host.admin.recordRequestDay!(staff, { day, attemptedAt: at(day, '04:00:00'), counts: [good, { ...good, requests: -1 }] }),
        ).rejects.toThrow();
        // A split that does not fit inside its total, or 429s beyond the 4xx, is malformed too.
        await expect(
          host.admin.recordRequestDay!(staff, { day, attemptedAt: at(day, '04:00:00'), counts: [good, { ...good, ...served(3, { class5xx: 1 }) }] }),
        ).rejects.toThrow();
        await expect(
          host.admin.recordRequestDay!(staff, {
            day,
            attemptedAt: at(day, '04:00:00'),
            counts: [good, { ...good, ...served(3, { class2xx: 2, class4xx: 1, rateLimited: 2 }) }],
          }),
        ).rejects.toThrow();
        expect(await host.admin.listRequestDays!(staff, { since: day, until: day })).toEqual([]);
        expect(await host.admin.listRequestRollupDays!(staff, { since: day, until: day })).toEqual([]);

        // Two counts for one key are summed, every column of them, never one dropped. Each column
        // is non-zero on both sides and differs between them, so a column taken from one side
        // instead of summed cannot pass for the sum.
        const one = served(4, { class2xx: 1, class3xx: 1, class4xx: 1, class5xx: 1, rateLimited: 1 });
        const other = served(10, { class2xx: 2, class3xx: 3, class4xx: 2, class5xx: 3, rateLimited: 2 });
        expect(
          await host.admin.recordRequestDay!(staff, {
            day,
            attemptedAt: at(day, '05:00:00'),
            counts: [
              { ...good, ...one },
              { ...good, ...other, sampled: true },
            ],
          }),
        ).toEqual({ recorded: 1 });
        expect(await host.admin.listRequestDays!(staff, { since: day, until: day })).toEqual([
          {
            day,
            tenantId: t.tenant,
            vertical: 'acme-crm',
            scopeId: t.scope,
            ...served(14, { class2xx: 3, class3xx: 4, class4xx: 3, class5xx: 4, rateLimited: 3 }),
            sampled: true,
            estimated: true,
          },
        ]);
      });

      it('filters by tenant, vertical, scope and an inclusive window of days, and bounds the page', async () => {
        const [d5, d6, d7] = [dayAgo(5), dayAgo(6), dayAgo(7)];
        const t = tenantId.parse(ulid());
        const [s1, s2] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
        for (const day of [d5, d6, d7]) {
          await host.admin.recordRequestDay!(staff, {
            day,
            attemptedAt: at(day, '23:59:00'),
            counts: [
              { tenantId: t, vertical: 'acme-crm', scopeId: s1, ...served(1), sampled: false },
              { tenantId: t, vertical: 'acme-desk', scopeId: s2, ...served(2), sampled: false },
            ],
          });
        }
        expect(await host.admin.listRequestDays!(staff, { tenantId: t })).toHaveLength(6);
        expect((await host.admin.listRequestDays!(staff, { tenantId: t, since: d6 })).map((r) => r.day)).toEqual([d6, d6, d5, d5]);
        expect((await host.admin.listRequestDays!(staff, { tenantId: t, until: d6 })).map((r) => r.day)).toEqual([d7, d7, d6, d6]);
        expect((await host.admin.listRequestDays!(staff, { tenantId: t, vertical: 'acme-desk' })).map((r) => r.scopeId)).toEqual([s2, s2, s2]);
        expect(await host.admin.listRequestDays!(staff, { tenantId: t, scopeId: s1, since: d5 })).toHaveLength(1);
        expect(await host.admin.listRequestDays!(staff, { tenantId: t, limit: 2 })).toHaveLength(2);
        await expect(host.admin.listRequestDays!(staff, { limit: 0 })).rejects.toThrow(/limit/);
        await expect(host.admin.listRequestDays!(staff, { since: '2026-13-01' })).rejects.toThrow(/UTC day/);
      });

      it('prunes days older than an explicit horizon, at most the limit per call; a null horizon prunes nothing', async () => {
        const t = ids();
        const days = [monthsAgo(16), monthsAgo(15), monthsAgo(14), monthsAgo(2), dayAgo(1)];
        for (const day of days) {
          await host.admin.recordRequestDay!(staff, {
            day,
            attemptedAt: at(day, '12:00:00'),
            counts: [{ tenantId: t.tenant, vertical: 'acme-crm', scopeId: t.scope, ...served(1), sampled: false }],
          });
        }
        // The default keeps everything: nothing goes, however old.
        expect(await host.admin.pruneRequestDays!(staff, 500, null)).toBe(0);
        expect(await host.admin.listRequestDays!(staff, { tenantId: t.tenant })).toHaveLength(5);

        // Its positive twin: thirteen months named, the three older days go, two per call.
        expect(await host.admin.pruneRequestDays!(staff, 2, 13)).toBe(2);
        expect(await host.admin.pruneRequestDays!(staff, 2, 13)).toBe(1);
        expect(await host.admin.pruneRequestDays!(staff, 2, 13)).toBe(0);
        expect((await host.admin.listRequestDays!(staff, { tenantId: t.tenant })).map((r) => r.day)).toEqual([monthsAgo(2), dayAgo(1)]);
        // The record of a pruned day goes with it; a kept day's stays.
        const recorded = (await host.admin.listRequestRollupDays!(staff)).map((r) => r.day);
        expect(recorded).not.toContain(monthsAgo(14));
        expect(recorded).toEqual(expect.arrayContaining([monthsAgo(2), dayAgo(1)]));

        await expect(host.admin.pruneRequestDays!(staff, 0, 13)).rejects.toThrow(/limit/);
        await expect(host.admin.pruneRequestDays!(staff, 10, 0)).rejects.toThrow(/whole number of months/);
      });

      it('the sweep phase rolls up due days into this directory, stops at a failed day, and retries it only after an hour', async () => {
        // Days far from every other test's, so the fleet-wide record of a day is this test's alone.
        const now = '2031-05-10T12:00:00.000Z';
        const t = ids();
        const asked: string[] = [];
        let failing = '2031-05-08';
        const options = (nowIso: string) => ({
          actor: staff,
          fetch: connectorTestFetch,
          sweepers: {},
          drainRetries: false,
          requestRollup: {
            lookbackDays: 3,
            now: () => nowIso,
            read: async (day: string) => {
              asked.push(day);
              if (day === failing) throw new Error('Cloudflare Analytics Engine query failed: HTTP 503');
              return [{ tenantId: t.tenant, vertical: 'acme-crm', scopeId: t.scope, ...served(Number(day.slice(-2))), sampled: false }];
            },
          },
        });

        // The failed day ends the pass's reads: the day after it is left for the next pass.
        const first = await runPlatformSweep(host, options(now));
        expect(asked).toEqual(['2031-05-07', '2031-05-08']);
        expect(first.requestRollup).toMatchObject({ due: 3, read: 1, failed: 1, recorded: 1 });
        expect(first.errors.filter((e) => e.kind === 'request-rollup')).toEqual([
          { kind: 'request-rollup', id: '2031-05-08', error: expect.stringMatching(/HTTP 503/) },
        ]);
        expect((await host.admin.listRequestDays!(staff, { tenantId: t.tenant })).map((r) => [r.day, r.requests])).toEqual([
          ['2031-05-07', 7],
        ]);

        // Inside the hour the failed day is not read again; the day after it is.
        failing = '';
        const soon = await runPlatformSweep(host, options('2031-05-10T12:30:00.000Z'));
        expect(soon.requestRollup).toMatchObject({ due: 1, read: 1 });
        expect(asked.slice(2)).toEqual(['2031-05-09']);

        // An hour on, the failed day is read, and only it.
        const later = await runPlatformSweep(host, options('2031-05-10T13:00:00.000Z'));
        expect(later.requestRollup).toMatchObject({ due: 1, read: 1, failed: 0, recorded: 1 });
        expect(asked.slice(3)).toEqual(['2031-05-08']);
        expect((await host.admin.listRequestRollupDays!(staff, { since: '2031-05-07', until: '2031-05-09' })).map((r) => [r.day, r.error])).toEqual([
          ['2031-05-07', null],
          ['2031-05-08', null],
          ['2031-05-09', null],
        ]);
      });
    });

    // -- the daily meter snapshot (#2501) -----------------------------------------

    describe('the daily meter snapshot (#2501)', () => {
      // A snapshot reads the whole directory, which every other test also writes to, so each test
      // narrows its reads to its own tenants. The record of a day is fleet-wide, so each test owns its
      // days: far from today, and from each other's.
      const newTenant = async () => {
        const t = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: t, slug: `meter-day-${t.toLowerCase()}`, name: 'Meter day' });
        return t;
      };
      const newScope = async (tenant: TenantId, vertical?: string) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: s, ...(vertical ? { vertical } : {}) });
        await host.admin.activateScope(staff, tenant, s);
        return s;
      };
      const counts = (c: Partial<{ total: number; active: number; suspended: number; archived: number }>) => ({
        total: 0,
        active: 0,
        suspended: 0,
        provisioning: 0,
        archived: 0,
        reaped: 0,
        ...c,
      });
      const monthsAgo = (m: number) => {
        const d = new Date();
        d.setUTCMonth(d.getUTCMonth() - m);
        return d.toISOString().slice(0, 10);
      };

      it('keeps one row per tenant not reaped: its scopes by effective status, split by vertical, and each grant live or lapsed at the instant', async () => {
        const at = '2032-03-04T00:07:00.000Z';
        const t = await newTenant();
        await newScope(t, 'meter-crm');
        await newScope(t, 'meter-crm');
        const archived = await newScope(t, 'meter-crm');
        await newScope(t, 'meter-desk');
        await newScope(t);
        await host.admin.archiveScope(staff, t, archived);
        await host.admin.grantEntitlement(staff, t, 'meter-sku', { plan: 'pro' });
        // Lapsed AT the instant: a grant is live only while its expiry is after the reading.
        await host.admin.grantEntitlement(staff, t, 'meter-aux', { expiresAt: at });
        // Its twin, a millisecond later, is live.
        await host.admin.grantEntitlement(staff, t, 'meter-trial', { expiresAt: '2032-03-04T00:07:00.001Z' });

        // A suspended tenant's active scope is counted suspended, and the tenant bills nothing.
        const off = await newTenant();
        await newScope(off, 'meter-crm');
        await host.admin.setTenantStatus(staff, off, 'suspended');
        // A reaped tenant is a tombstone: no row. Its twin, a tenant being deleted, has one.
        const [gone, going] = [await newTenant(), await newTenant()];
        await host.admin.setTenantStatus(staff, gone, 'deleting');
        await host.admin.reapTenant(staff, gone);
        await host.admin.setTenantStatus(staff, going, 'deleting');

        const taken = await host.admin.recordMeterDay!(staff, { at });
        expect(taken).toMatchObject({ day: '2032-03-04', taken: true });
        const fleet = await host.admin.listMeterDays!(staff, { since: '2032-03-04', until: '2032-03-04', limit: 10_000 });
        expect(taken.tenants).toBe(fleet.length);
        expect(fleet.map((r) => r.tenantId)).not.toContain(gone);
        expect(fleet.find((r) => r.tenantId === going)).toMatchObject({ status: 'deleting', billable: false, scopes: counts({}) });

        expect(await host.admin.listMeterDays!(staff, { tenantId: t })).toEqual([
          {
            day: '2032-03-04',
            tenantId: t,
            readAt: at,
            status: 'active',
            billable: true,
            scopes: counts({ total: 5, active: 4, archived: 1 }),
            // Null first, then by vertical; the split sums to the tenant's counts.
            verticals: [
              { vertical: null, ...counts({ total: 1, active: 1 }) },
              { vertical: 'meter-crm', ...counts({ total: 3, active: 2, archived: 1 }) },
              { vertical: 'meter-desk', ...counts({ total: 1, active: 1 }) },
            ],
            entitlements: [
              { entitlementKey: 'meter-aux', plan: null, expiresAt: at, live: false },
              { entitlementKey: 'meter-sku', plan: 'pro', expiresAt: null, live: true },
              { entitlementKey: 'meter-trial', plan: null, expiresAt: '2032-03-04T00:07:00.001Z', live: true },
            ],
          },
        ]);
        expect((await host.admin.listMeterDays!(staff, { tenantId: off }))[0]).toMatchObject({
          status: 'suspended',
          billable: false,
          scopes: counts({ total: 1, suspended: 1 }),
          verticals: [{ vertical: 'meter-crm', ...counts({ total: 1, suspended: 1 }) }],
        });
        expect(await host.admin.listMeterDayTakes!(staff, { since: '2032-03-04', until: '2032-03-04' })).toEqual([
          {
            day: '2032-03-04',
            attemptedAt: at,
            takenAt: at,
            tenants: fleet.length,
            error: null,
            failingSince: null,
            failingCount: null,
          },
        ]);
        // K-24: both reads are attributable, the first to the tenant it narrowed to.
        expect((await host.admin.accessLog(staff, { method: 'listMeterDays' })).some((r) => r.tenantId === t)).toBe(true);
        expect((await host.admin.accessLog(staff, { method: 'listMeterDayTakes' })).length).toBeGreaterThan(0);
      });

      it('agrees with /meters read at the same moment', async () => {
        const t = await newTenant();
        await newScope(t, 'meter-crm');
        const archived = await newScope(t);
        await host.admin.archiveScope(staff, t, archived);
        await host.admin.grantEntitlement(staff, t, 'meter-sku', { plan: 'pro' });
        await host.admin.grantEntitlement(staff, t, 'meter-old', { expiresAt: new Date(Date.now() - 86_400_000).toISOString() });
        const live = (await host.admin.readMeters(staff, { tenantId: t })).perTenant[0]!;
        await host.admin.recordMeterDay!(staff, { at: new Date().toISOString() });
        const [kept] = await host.admin.listMeterDays!(staff, { tenantId: t });
        expect(kept!.scopes).toEqual(live.scopes);
        expect(kept!.billable).toBe(live.billable);
        expect({
          live: kept!.entitlements.filter((g) => g.live).length,
          expired: kept!.entitlements.filter((g) => !g.live).length,
        }).toEqual(live.entitlements);
      });

      it('the first snapshot of a day stands: a later attempt that day writes nothing, and a failure never overwrites it', async () => {
        const t = await newTenant();
        await newScope(t);
        const first = '2032-04-01T00:05:00.000Z';
        expect(await host.admin.recordMeterDay!(staff, { at: first })).toMatchObject({ taken: true });
        await newScope(t);
        expect(await host.admin.recordMeterDay!(staff, { at: '2032-04-01T00:20:00.000Z' })).toEqual({
          day: '2032-04-01',
          taken: false,
          tenants: 0,
        });
        // A failure recorded after the snapshot committed (its caller stopped waiting) is not the day's record.
        await host.admin.recordMeterDay!(staff, { at: '2032-04-01T00:35:00.000Z', error: 'took longer than 30000 ms' });
        expect(await host.admin.listMeterDays!(staff, { tenantId: t })).toEqual([
          expect.objectContaining({ readAt: first, scopes: counts({ total: 1, active: 1 }) }),
        ]);
        expect((await host.admin.listMeterDayTakes!(staff, { since: '2032-04-01', until: '2032-04-01' }))[0]).toMatchObject({
          attemptedAt: first,
          takenAt: first,
          error: null,
        });
        // Its positive twin: the next day is a new snapshot, and sees the second scope.
        expect(await host.admin.recordMeterDay!(staff, { at: '2032-04-02T00:05:00.000Z' })).toMatchObject({ taken: true });
        expect((await host.admin.listMeterDays!(staff, { tenantId: t })).map((r) => [r.day, r.scopes.total])).toEqual([
          ['2032-04-01', 1],
          ['2032-04-02', 2],
        ]);
      });

      it('records a failed attempt with its run and writes nothing of the day; a snapshot later that day clears the run', async () => {
        const t = await newTenant();
        const day = '2032-05-01';
        expect(await host.admin.recordMeterDay!(staff, { at: `${day}T00:05:00.000Z`, error: 'directory busy' })).toEqual({
          day,
          taken: false,
          tenants: 0,
        });
        // A failure that names no run starts one of its own.
        expect(await host.admin.listMeterDayTakes!(staff, { since: day, until: day })).toEqual([
          {
            day,
            attemptedAt: `${day}T00:05:00.000Z`,
            takenAt: null,
            tenants: null,
            error: 'directory busy',
            failingSince: `${day}T00:05:00.000Z`,
            failingCount: 1,
          },
        ]);
        expect(await host.admin.listMeterDays!(staff, { tenantId: t })).toEqual([]);
        // A failure that extends a run keeps its start and length.
        await host.admin.recordMeterDay!(staff, {
          at: `${day}T00:20:00.000Z`,
          error: 'directory busy',
          failingSince: '2032-04-30T23:50:00.000Z',
          failingCount: 4,
        });
        expect((await host.admin.listMeterDayTakes!(staff, { since: day, until: day }))[0]).toMatchObject({
          attemptedAt: `${day}T00:20:00.000Z`,
          failingSince: '2032-04-30T23:50:00.000Z',
          failingCount: 4,
        });
        await expect(
          host.admin.recordMeterDay!(staff, { at: `${day}T00:25:00.000Z`, error: 'directory busy', failingCount: 0 }),
        ).rejects.toThrow(/failingCount/);
        // A snapshot taken later the same day stands, and ends the run.
        await host.admin.recordMeterDay!(staff, { at: `${day}T00:35:00.000Z` });
        expect((await host.admin.listMeterDayTakes!(staff, { since: day, until: day }))[0]).toEqual({
          day,
          attemptedAt: `${day}T00:35:00.000Z`,
          takenAt: `${day}T00:35:00.000Z`,
          tenants: expect.any(Number),
          error: null,
          failingSince: null,
          failingCount: null,
        });
        expect(await host.admin.listMeterDays!(staff, { tenantId: t })).toHaveLength(1);
      });

      it('filters by tenant and an inclusive window of days, and bounds the page', async () => {
        const t = await newTenant();
        for (const day of ['2032-06-01', '2032-06-02', '2032-06-03']) {
          await host.admin.recordMeterDay!(staff, { at: `${day}T01:00:00.000Z` });
        }
        expect((await host.admin.listMeterDays!(staff, { tenantId: t })).map((r) => r.day)).toEqual(['2032-06-01', '2032-06-02', '2032-06-03']);
        expect((await host.admin.listMeterDays!(staff, { tenantId: t, since: '2032-06-02' })).map((r) => r.day)).toEqual(['2032-06-02', '2032-06-03']);
        expect((await host.admin.listMeterDays!(staff, { tenantId: t, until: '2032-06-02' })).map((r) => r.day)).toEqual(['2032-06-01', '2032-06-02']);
        expect(await host.admin.listMeterDays!(staff, { tenantId: t, limit: 2 })).toHaveLength(2);
        expect((await host.admin.listMeterDayTakes!(staff, { since: '2032-06-02', until: '2032-06-03' })).map((r) => r.day)).toEqual([
          '2032-06-02',
          '2032-06-03',
        ]);
        await expect(host.admin.listMeterDays!(staff, { limit: 0 })).rejects.toThrow(/limit/);
        await expect(host.admin.listMeterDays!(staff, { since: '2032-13-01' })).rejects.toThrow(/UTC day/);
        await expect(host.admin.listMeterDayTakes!(staff, { until: '2032-02-30' })).rejects.toThrow(/UTC day/);
      });

      it('prunes snapshots older than an explicit horizon, at most the limit per call; a null horizon prunes nothing', async () => {
        // Two tenants, so every day holds at least two rows and a prune of one leaves the day in part.
        const t = await newTenant();
        await newTenant();
        const old = [monthsAgo(16), monthsAgo(15), monthsAgo(14)];
        const kept = [monthsAgo(2)];
        for (const day of [...old, ...kept]) await host.admin.recordMeterDay!(staff, { at: `${day}T12:00:00.000Z` });
        // K-69's first-wake copy ages out with them (owner decision 2026-12-21).
        await host.admin.recordWokenMeterDay!(staff, { tenantId: t, at: `${old[0]}T13:00:00.000Z` });
        // The default keeps everything: nothing goes, however old.
        expect(await host.admin.pruneMeterDays!(staff, 500, null)).toBe(0);
        expect(await host.admin.listMeterDays!(staff, { tenantId: t })).toHaveLength(4);

        // Its positive twin: thirteen months named, the older days go, at most the limit per call.
        expect(await host.admin.pruneMeterDays!(staff, 1, 13)).toBe(1);
        // The oldest day still holds a row, so it is still marked taken and cannot be taken again.
        expect(await host.admin.listMeterDayTakes!(staff, { since: old[0], until: old[0] })).toHaveLength(1);
        while ((await host.admin.pruneMeterDays!(staff, 500, 13)) > 0);
        expect((await host.admin.listMeterDays!(staff, { tenantId: t })).map((r) => r.day)).toEqual(kept);
        expect((await host.admin.compareMeterDays!(staff, { since: old[0]!, until: old[0]! })).totals.woken.tenants).toBe(0);
        // The record of a pruned day goes with it; a kept day's stays.
        const recorded = (await host.admin.listMeterDayTakes!(staff, { since: old[0], until: kept[0] })).map((r) => r.day);
        expect(recorded).toEqual(kept);

        await expect(host.admin.pruneMeterDays!(staff, 0, 13)).rejects.toThrow(/limit/);
        await expect(host.admin.pruneMeterDays!(staff, 10, 0)).rejects.toThrow(/whole number of months/);
      });

      it('the sweep phase takes the day on its first pass into this directory, and not again until the next day', async () => {
        const t = await newTenant();
        await newScope(t, 'meter-crm');
        const pass = (now: string) =>
          runPlatformSweep(host, {
            actor: staff,
            fetch: connectorTestFetch,
            sweepers: {},
            drainRetries: false,
            meterSnapshot: { now: () => now },
          });
        const first = await pass('2033-01-01T00:04:00.000Z');
        expect(first.errors.filter((e) => e.kind === 'meter-snapshot')).toEqual([]);
        expect(first.meterSnapshot).toMatchObject({ day: '2033-01-01', taken: true, failed: 0, streak: null });
        const later = await pass('2033-01-01T00:19:00.000Z');
        expect(later.meterSnapshot).toMatchObject({ day: '2033-01-01', taken: false, tenants: 0, failed: 0 });
        const next = await pass('2033-01-02T00:04:00.000Z');
        expect(next.meterSnapshot).toMatchObject({ day: '2033-01-02', taken: true });
        expect((await host.admin.listMeterDays!(staff, { tenantId: t })).map((r) => [r.day, r.readAt, r.scopes.active])).toEqual([
          ['2033-01-01', '2033-01-01T00:04:00.000Z', 1],
          ['2033-01-02', '2033-01-02T00:04:00.000Z', 1],
        ]);
      });

      // K-69's dual run (owner decision 2026-12-21): the tenant's own reading on its object's first wake
      // of a day, beside the pass's, and the comparison read. The pass's snapshot is fleet-wide, so the
      // assertions are about this test's tenants and how the two sides line up, on days no other test uses.
      it('reads one tenant on its first wake of a day, once, and compares it with the pass’s snapshot', async () => {
        const [same, moved] = [await newTenant(), await newTenant()];
        await newScope(same, 'meter-crm');
        const goes = await newScope(moved, 'meter-crm');
        await newScope(moved);
        expect(await host.admin.recordMeterDay!(staff, { at: '2035-02-01T00:04:00.000Z' })).toMatchObject({ taken: true });
        await host.admin.archiveScope(staff, moved, goes);
        const after = await newTenant();

        const wake = (tenant: TenantId, at: string) => host.admin.recordWokenMeterDay!(staff, { tenantId: tenant, at });
        expect(await wake(same, '2035-02-01T09:00:00.000Z')).toEqual({ day: '2035-02-01', recorded: true });
        // The first wake of the day stands.
        expect(await wake(same, '2035-02-01T15:00:00.000Z')).toEqual({ day: '2035-02-01', recorded: false });
        expect(await wake(moved, '2035-02-01T09:00:00.000Z')).toMatchObject({ recorded: true });
        expect(await wake(after, '2035-02-01T09:00:00.000Z')).toMatchObject({ recorded: true });
        // A tenant the directory does not hold has no row, as in the pass's.
        expect(await wake(tenantId.parse(ulid()), '2035-02-01T09:00:00.000Z')).toMatchObject({ recorded: false });
        // A day the pass did not take.
        expect(await wake(same, '2035-02-02T09:00:00.000Z')).toMatchObject({ day: '2035-02-02', recorded: true });

        const reading = await host.admin.compareMeterDays!(staff, { since: '2035-02-01', until: '2035-02-02' });
        const [first, second] = reading.days;
        expect(reading.days.map((d) => d.day)).toEqual(['2035-02-01', '2035-02-02']);
        expect(first).toMatchObject({ both: 2, differing: 1, wokenOnly: 1, passOnly: first!.pass.tenants - 2 });
        expect(first!.woken).toEqual({ tenants: 3, billable: 3, activeScopes: 2, totalScopes: 3, liveGrants: 0 });
        expect(second).toMatchObject({ both: 0, differing: 0, passOnly: 0, wokenOnly: 1, pass: { tenants: 0, billable: 0 } });
        expect(reading.totals).toMatchObject({ both: 2, differing: 1, wokenOnly: 2, woken: { tenants: 4, activeScopes: 3 } });
        await expect(host.admin.compareMeterDays!(staff, { since: '2035-01-01', until: '2035-03-15' })).rejects.toThrow(/at most 62 days/);
        expect((await host.admin.accessLog(staff, { method: 'compareMeterDays' })).length).toBeGreaterThan(0);
      });
    });

    // -- the daily stale-scopes report (#3313) -------------------------------------

    describe('the daily stale-scopes report (#3313)', () => {
      // The report reads the whole directory, which every other test also writes to, so each test
      // reads only its own tenants' findings. A day's record is fleet-wide, so each test owns its days,
      // far in the future so that every scope this test makes is old by then.
      const newTenant = async () => {
        const t = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: t, slug: `stale-${t.toLowerCase()}`, name: 'Stale' });
        return t;
      };
      const newScope = async (tenant: TenantId, opts: { vertical?: string; activate?: boolean } = {}) => {
        const s = scopeId.parse(ulid());
        await host.provisionScope(staff, { tenantId: tenant, scopeId: s, ...(opts.vertical ? { vertical: opts.vertical } : {}) });
        if (opts.activate !== false) await host.admin.activateScope(staff, tenant, s);
        return s;
      };
      const bind = (tenant: TenantId, scope: ScopeId) =>
        host.admin.bindHostname(staff, {
          hostname: `stale-${scope.toLowerCase()}.test.example`, tenantId: tenant, scopeId: scope, surface: 'app', region: null, canonical: true,
        });
      const findings = async (...tenants: TenantId[]) =>
        (await Promise.all(tenants.map((t) => host.admin.listStaleScopes!(staff, { tenantId: t }))))
          .flat()
          .map((f) => [f.scopeId, f.finding])
          .sort();

      it('finds each structural kind from the directory alone, keeps its first-seen age, and drops what is no longer true', async () => {
        const t = await newTenant();
        const reached = await newScope(t);
        await bind(t, reached);
        const unreachable = await newScope(t);
        const stuck = await newScope(t, { activate: false });
        const gone = await newScope(t, { vertical: `stale-gone-${ulid().toLowerCase()}` });
        await bind(t, gone);
        const kept = await host.snapshotScope(staff, t, reached);
        const lapsed = await host.snapshotScope(staff, t, reached, { expiresAt: '2039-01-01T00:00:00.000Z' });
        const off = await newTenant();
        const underOff = await newScope(off);
        await bind(off, underOff);
        await host.admin.setTenantStatus(staff, off, 'suspended');

        const first = '2040-01-01T00:10:00.000Z';
        const taken = await host.admin.recordStaleScopes!(staff, { at: first });
        expect(taken).toMatchObject({ day: '2040-01-01', taken: true, idleJudged: false });
        expect(await findings(t, off)).toEqual(
          [
            [unreachable, 'unreachable'],
            [stuck, 'stuck-provisioning'],
            [gone, 'vertical-gone'],
            [kept, 'no-expiry'],
            [lapsed, 'expired-not-reaped'],
            [underOff, 'tenant-not-active'],
          ].sort(),
        );
        expect((await host.admin.listStaleScopes!(staff, { tenantId: t, finding: 'no-expiry' }))[0]).toMatchObject({
          tenantSlug: `stale-${t.toLowerCase()}`,
          forkedFrom: reached,
          status: 'active',
          lastRequestDay: null,
          firstSeen: first,
          lastSeen: first,
        });
        // The day is taken once: a later attempt changes nothing.
        expect(await host.admin.recordStaleScopes!(staff, { at: '2040-01-01T00:25:00.000Z' })).toMatchObject({ taken: false });

        // A person archives the copy and binds a hostname: both findings go, the rest keep their age.
        await host.admin.archiveScope(staff, t, kept);
        await bind(t, unreachable);
        const next = '2040-01-02T00:10:00.000Z';
        expect(await host.admin.recordStaleScopes!(staff, { at: next })).toMatchObject({ taken: true });
        const after = await host.admin.listStaleScopes!(staff, { tenantId: t });
        expect(after.map((f) => [f.scopeId, f.finding]).sort()).toEqual(
          [
            [stuck, 'stuck-provisioning'],
            [gone, 'vertical-gone'],
            [lapsed, 'expired-not-reaped'],
          ].sort(),
        );
        expect(after.every((f) => f.firstSeen === first && f.lastSeen === next)).toBe(true);
        expect((await host.admin.listStaleScopeTakes!(staff, { since: '2040-01-01', until: '2040-01-02' })).map((d) => d.day)).toEqual([
          '2040-01-01',
          '2040-01-02',
        ]);
        expect((await host.admin.accessLog(staff, { method: 'listStaleScopes' })).some((r) => r.tenantId === t)).toBe(true);
      });

      it('judges idle only over a window the request rollup has read, from the newest day it counted a request', async () => {
        const t = await newTenant();
        const [used, idle] = [await newScope(t), await newScope(t)];
        await Promise.all([bind(t, used), bind(t, idle)]);
        // Unread: nothing is said about idle.
        expect(await host.admin.recordStaleScopes!(staff, { at: '2041-03-10T00:10:00.000Z', idleAfterDays: 3 })).toMatchObject({
          idleJudged: false,
        });
        expect(await findings(t)).toEqual([]);

        const count = { tenantId: t, vertical: null, scopeId: used, requests: 4, class2xx: 4, class3xx: 0, class4xx: 0, class5xx: 0, rateLimited: 0, sampled: false };
        for (const day of ['2041-03-08', '2041-03-09']) {
          await host.admin.recordRequestDay!(staff, { day, attemptedAt: `${day}T23:00:00.000Z`, counts: day === '2041-03-09' ? [count] : [] });
        }
        const taken = await host.admin.recordStaleScopes!(staff, { at: '2041-03-11T00:10:00.000Z', idleAfterDays: 3 });
        expect(taken).toMatchObject({ idleJudged: true });
        expect(await host.admin.listStaleScopes!(staff, { tenantId: t })).toMatchObject([
          { scopeId: idle, finding: 'idle', lastRequestDay: null },
        ]);
        await expect(() => host.admin.recordStaleScopes!(staff, { at: '2041-03-12T00:10:00.000Z', idleAfterDays: 1 })).rejects.toThrow(
          /idleAfterDays/,
        );
      });

      it('the sweep phase takes the day on its first pass, and not again until the next day', async () => {
        const t = await newTenant();
        const s = await newScope(t);
        const pass = (now: string) =>
          runPlatformSweep(host, {
            actor: staff,
            fetch: connectorTestFetch,
            sweepers: {},
            drainRetries: false,
            gcSnapshots: false,
            staleScopes: { now: () => now },
          });
        const first = await pass('2042-01-01T00:04:00.000Z');
        expect(first.errors.filter((e) => e.kind === 'stale-scopes')).toEqual([]);
        expect(first.staleScopes).toMatchObject({ day: '2042-01-01', taken: true, failed: 0, streak: null });
        expect(first.staleScopes?.findings?.unreachable).toBeGreaterThanOrEqual(1);
        expect((await pass('2042-01-01T00:19:00.000Z')).staleScopes).toMatchObject({ taken: false, findings: null });
        expect(await findings(t)).toEqual([[s, 'unreachable']]);
      });
    });

    // -- the history of vertical ownership (#2501) ---------------------------------

    describe('the history of vertical ownership (#2501)', () => {
      const newSlug = () => `owned-${ulid().toLowerCase()}`;
      const newOwner = async () => {
        const t = tenantId.parse(ulid());
        await host.admin.createTenant(staff, { id: t, slug: `owner-${t.toLowerCase()}`, name: 'Owner' });
        return t;
      };
      const createdAtOf = async (slug: string) => (await host.admin.listVerticals(staff)).find((v) => v.slug === slug)!.createdAt;

      it('a registration for one scope is refused on an app not recorded as built for it, which keeps what it declared (D-94)', async () => {
        const owner = await newOwner();
        const [store, other] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
        const [own, built] = [newSlug(), newSlug()];
        const board = { name: 'Board', source: 'cli' as const, ownerTenant: owner };
        await host.admin.registerVertical(staff, { ...board, slug: own, provides: ['kept'] });
        await host.admin.registerVertical(staff, { ...board, slug: built, builtForScope: store });
        await host.admin.registerVertical(staff, { ...board, slug: built, builtForScope: store });
        for (const slug of [own, built]) {
          await expect(host.admin.registerVertical(staff, { ...board, slug, builtForScope: other })).rejects.toThrow(/was not built for scope/);
        }
        const rows = await host.admin.listVerticals(staff);
        expect(rows.find((v) => v.slug === own)).toMatchObject({ provides: ['kept'] });
        expect(rows.find((v) => v.slug === built)?.builtForScope).toBe(store);
      });

      it('opens a period with the registration and closes it with the delete; a slug registered again opens a new one', async () => {
        const [first, second] = [await newOwner(), await newOwner()];
        const slug = newSlug();
        await host.admin.registerVertical(staff, { slug, name: 'Owned', source: 'cli', ownerTenant: first });
        const since = await createdAtOf(slug);
        expect(await host.admin.listVerticalOwners!(staff, slug)).toEqual([{ slug, owner: first, since, until: null }]);

        // An identical registration opens nothing; a conflicting one is refused and opens nothing.
        await host.admin.registerVertical(staff, { slug, name: 'Owned', source: 'cli', ownerTenant: first });
        await expect(host.admin.registerVertical(staff, { slug, name: 'Owned', source: 'cli', ownerTenant: second })).rejects.toThrow();
        expect(await host.admin.listVerticalOwners!(staff, slug)).toHaveLength(1);

        // The delete closes the period, and the history outlives the registry row.
        await host.admin.deleteVertical(staff, slug);
        const [closed] = await host.admin.listVerticalOwners!(staff, slug);
        expect(closed).toEqual({ slug, owner: first, since, until: expect.any(String) });
        expect(closed!.until! >= since).toBe(true);

        // Registered again, by another tenant: the first owner's period stays closed, a new one opens.
        await host.admin.registerVertical(staff, { slug, name: 'Owned', source: 'cli', ownerTenant: second });
        expect(await host.admin.listVerticalOwners!(staff, slug)).toEqual([
          closed,
          { slug, owner: second, since: await createdAtOf(slug), until: null },
        ]);
        // K-24: the read is attributable.
        expect((await host.admin.accessLog(staff, { method: 'listVerticalOwners' })).length).toBeGreaterThan(0);
        await host.admin.deleteVertical(staff, slug);
      });

      it("a platform vertical's owner is none, and a slug never registered has no period", async () => {
        const slug = newSlug();
        await host.admin.registerVertical(staff, { slug, name: 'Platform', source: 'builtin' });
        expect(await host.admin.listVerticalOwners!(staff, slug)).toEqual([{ slug, owner: null, since: await createdAtOf(slug), until: null }]);
        expect(await host.admin.listVerticalOwners!(staff, newSlug())).toEqual([]);
        await host.admin.deleteVertical(staff, slug);
      });

      it("a tenant reap keeps the periods it owned: the history is the invoice's, kept for good", async () => {
        const owner = await newOwner();
        const [past, standing] = [newSlug(), newSlug()];
        await host.admin.registerVertical(staff, { slug: past, name: 'Past', source: 'cli', ownerTenant: owner });
        await host.admin.deleteVertical(staff, past);
        await host.admin.registerVertical(staff, { slug: standing, name: 'Standing', source: 'cli', ownerTenant: owner });
        const before = [await host.admin.listVerticalOwners!(staff, past), await host.admin.listVerticalOwners!(staff, standing)];
        await host.admin.setTenantStatus(staff, owner, 'deleting');
        await host.admin.reapTenant(staff, owner);
        expect([await host.admin.listVerticalOwners!(staff, past), await host.admin.listVerticalOwners!(staff, standing)]).toEqual(before);
        expect(before.flat().map((p) => p.owner)).toEqual([owner, owner]);
        await host.admin.deleteVertical(staff, standing);
      });

      it('a delete refused while a scope still runs the vertical leaves the period open', async () => {
        const owner = await newOwner();
        const slug = newSlug();
        await host.admin.registerVertical(staff, { slug, name: 'Bound', source: 'cli', ownerTenant: owner });
        await host.provisionScope(staff, { tenantId: owner, scopeId: scopeId.parse(ulid()), vertical: slug });
        await expect(host.admin.deleteVertical(staff, slug)).rejects.toThrow(/still backs/);
        expect(await host.admin.listVerticalOwners!(staff, slug)).toEqual([{ slug, owner, since: await createdAtOf(slug), until: null }]);
      });
    });

    it('leaves bare (module-less) operations ungated', async () => {
      // test/read-counter was registered via defineOperation, no manifest — it
      // must resolve regardless of entitlements.
      const stub = await host.getScope(alice, t1, s1);
      await expect(stub.invoke('test/read-counter')).resolves.toBeTypeOf('number');
    });

    // -- the scope directory, read side (control-plane.md §3.2/§4.5) ----------
    // §3.2 calls the directory the only complete inventory of tenants and scopes.
    // The write side was always complete; these pin the read side that makes the
    // claim true — and that the console is built on.

    it('defaults an unnamed scope to a slug derived from its id (§3.2)', async () => {
      await host.admin.createTenant(staff, { id: t5, slug: 'directory-co', name: 'Directory Co' });
      const bare = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t5, scopeId: bare });
      await host.admin.activateScope(staff, t5, bare);

      const rec = await host.admin.getScopeRecord(staff, t5, bare);
      // A ULID lowercases into a valid slug, so the placeholder is unique by
      // construction — every pre-existing caller provisions without naming.
      expect(rec).toMatchObject({
        id: bare,
        tenantId: t5,
        slug: bare.toLowerCase(),
        kind: 'scope',
        name: bare.toLowerCase(),
        vertical: null,
        parentScopeId: null,
        status: 'active',
        storageShape: 'A',
      });
    });

    it('round-trips the naming fields supplied at provisioning (§3.2)', async () => {
      const named = scopeId.parse(ulid());
      await host.provisionScope(staff, {
        tenantId: t5,
        scopeId: named,
        slug: 'brf-vasastan',
        kind: 'brf',
        name: 'Brf Vasastan',
        vertical: 'housing',
        jurisdiction: 'eu',
      });
      await host.admin.activateScope(staff, t5, named);
      expect(await host.admin.getScopeRecord(staff, t5, named)).toMatchObject({
        slug: 'brf-vasastan',
        kind: 'brf',
        name: 'Brf Vasastan',
        vertical: 'housing',
        jurisdiction: 'eu',
      });
    });

    it('refuses a slug already taken under the tenant, and re-provision is still idempotent (§3.2)', async () => {
      const other = scopeId.parse(ulid());
      await expectRefusal(
        host.provisionScope(staff, { tenantId: t5, scopeId: other, slug: 'brf-vasastan' }),
        'conflict',
        /already taken/,
      );

      // Idempotency is keyed on the scope id, so re-provisioning the SAME scope
      // must not collide with its own slug.
      const named = (await host.admin.listScopes(staff, { tenantId: t5 })).find(
        (s) => s.slug === 'brf-vasastan',
      )!;
      await expect(
        host.provisionScope(staff, { tenantId: t5, scopeId: named.id, slug: 'brf-vasastan' }),
      ).resolves.toBeUndefined();
    });

    it('scopes slug uniqueness to the tenant, not the fleet (§3.2)', async () => {
      // The same slug under a different tenant is legitimate: the console's
      // handle is {tenant.slug}/{scope.slug}, which stays unique either way.
      const elsewhere = scopeId.parse(ulid());
      await expect(
        host.provisionScope(staff, { tenantId: t3, scopeId: elsewhere, slug: 'brf-vasastan' }),
      ).resolves.toBeUndefined();
    });

    it('refuses a tenant slug already taken, fail closed (§4.1)', async () => {
      // INSERT OR IGNORE would have reported this as an idempotent no-op and
      // silently not created the tenant the caller asked for.
      await expectRefusal(
        host.admin.createTenant(staff, {
          id: tenantId.parse(ulid()),
          slug: 'directory-co',
          name: 'Impostor Co',
        }),
        'conflict',
        /already taken/,
      );
    });

    it('words the tenant slug refusal without the tenant that holds the slug (#2556)', async () => {
      const holder = tenantId.parse(ulid());
      const slug = `held-${holder.toLowerCase()}`;
      await host.admin.createTenant(staff, { id: holder, slug, name: 'Holder Co' });
      const taken = await host.admin
        .createTenant(staff, { id: tenantId.parse(ulid()), slug, name: 'Impostor Co' })
        .then(() => null, (e: unknown) => e as Error);
      expect(taken?.message).toBe(`tenant slug '${slug}' is already taken (slugs are unique)`);
      expect(taken?.message).not.toContain(holder);
    });

    it('enumerates the scopes under a tenant, and filters by status (§4.5)', async () => {
      const all = await host.admin.listScopes(staff, { tenantId: t5 });
      expect(all.length).toBeGreaterThanOrEqual(2);
      expect(all.every((s) => s.tenantId === t5)).toBe(true);
      // Ordered by scope id — ULID order is chronological.
      expect(all.map((s) => s.id)).toEqual([...all.map((s) => s.id)].sort());

      const target = all[0]!;
      await host.admin.suspendScope(staff, t5, target.id);

      const suspended = await host.admin.listScopes(staff, { tenantId: t5, status: 'suspended' });
      expect(suspended.map((s) => s.id)).toEqual([target.id]);

      // Several statuses at once — the console's All / Suspended / Archived tabs.
      const both = await host.admin.listScopes(staff, {
        tenantId: t5,
        status: ['active', 'suspended'],
      });
      expect(both.length).toBe(all.length);

      // An empty status list means "no status is acceptable" — it must match
      // nothing, never degenerate into an unfiltered read of the whole fleet.
      expect(await host.admin.listScopes(staff, { tenantId: t5, status: [] })).toEqual([]);

      // A list longer than a Durable Object binds parameters (#1776). Nothing bounds its
      // length, since a status may repeat, and a `?` per entry was refused past 100.
      const repeated = await host.admin.listScopes(staff, {
        tenantId: t5,
        status: [...Array<'active'>(150).fill('active'), 'suspended'],
      });
      expect(repeated.map((s) => s.id)).toEqual(both.map((s) => s.id));

      await host.admin.unsuspendScope(staff, t5, target.id);
    });

    it('lists the whole fleet across tenants when unfiltered (§4.5)', async () => {
      const fleet = await host.admin.listScopes(staff);
      const tenants = new Set(fleet.map((s) => s.tenantId));
      expect(tenants.size).toBeGreaterThan(1);
      expect(fleet.length).toBeGreaterThanOrEqual(
        (await host.admin.listScopes(staff, { tenantId: t5 })).length,
      );
    });

    it('filters the fleet by vertical (§4.5)', async () => {
      const housing = await host.admin.listScopes(staff, { vertical: 'housing' });
      expect(housing.length).toBeGreaterThanOrEqual(1);
      expect(housing.every((s) => s.vertical === 'housing')).toBe(true);
    });

    it('fails closed reading a scope record on a mismatched pair (K-3)', async () => {
      const [any] = await host.admin.listScopes(staff, { tenantId: t5 });
      // The scope exists — but not under t1. It must read as absent, never as
      // itself: the same rule getScope applies when minting a stub.
      expect(await host.admin.getScopeRecord(staff, t1, any!.id)).toBeUndefined();
      expect(await host.admin.getScopeRecord(staff, t5, scopeId.parse(ulid()))).toBeUndefined();
    });

    it('projects the applied-migration count into the directory (§5.4)', async () => {
      // schema_version shipped as a column and was written by nothing — always
      // '0'. Registered modules carry migrations, so a provisioned scope must
      // report a count, which is what makes "which scopes are behind" answerable
      // from the index without fanning out.
      const [any] = await host.admin.listScopes(staff, { tenantId: t5 });
      expect(Number(any!.schemaVersion)).toBeGreaterThan(0);
    });

    it('stamps the audit target with the scope vertical for lifecycle actions (§4.4)', async () => {
      // `vertical` was plumbed end-to-end and passed by no call site — every row
      // was null. A lifecycle action on a scope that names one must carry it.
      const named = (await host.admin.listScopes(staff, { tenantId: t5 })).find(
        (s) => s.vertical === 'housing',
      )!;
      await host.admin.suspendScope(staff, t5, named.id);
      const rows = (await host.admin.auditLog(staff, { tenantId: t5, scopeId: named.id })).filter(
        (r) => r.action === 'suspendScope',
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.vertical).toBe('housing');
      await host.admin.unsuspendScope(staff, t5, named.id);
    });

    // -- the admin audit log, read side (control-plane.md §4.4/§4.5) ----------

    it('narrows the audit log by scope, actor and action (§4.5)', async () => {
      const [any] = await host.admin.listScopes(staff, { tenantId: t5 });

      const byScope = await host.admin.auditLog(staff, { tenantId: t5, scopeId: any!.id });
      expect(byScope.length).toBeGreaterThan(0);
      expect(byScope.every((r) => r.scopeId === any!.id)).toBe(true);

      const byActor = await host.admin.auditLog(staff, { tenantId: t5, actor: staff });
      expect(byActor.length).toBeGreaterThan(0);
      expect(byActor.every((r) => r.actor === staff)).toBe(true);
      // A different actor shares the log and must not see these rows.
      expect(await host.admin.auditLog(staff, { actor: platformActorId.parse(ulid()) })).toEqual([]);

      const lifecycle = await host.admin.auditLog(staff, {
        tenantId: t5,
        action: ['suspendScope', 'unsuspendScope'],
      });
      expect(lifecycle.length).toBeGreaterThan(0);
      expect(
        lifecycle.every((r) => r.action === 'suspendScope' || r.action === 'unsuspendScope'),
      ).toBe(true);

      // Single action, not an array — both spellings are accepted.
      const provisions = await host.admin.auditLog(staff, { tenantId: t5, action: 'provisionScope' });
      expect(provisions.every((r) => r.action === 'provisionScope')).toBe(true);

      // Empty action list matches nothing rather than everything.
      expect(await host.admin.auditLog(staff, { tenantId: t5, action: [] })).toEqual([]);

      // A list longer than a Durable Object binds parameters (#1776): an action may repeat,
      // so nothing bounds its length, and a `?` per entry was refused past 100.
      const repeated = await host.admin.auditLog(staff, {
        tenantId: t5,
        action: [...Array<'suspendScope'>(150).fill('suspendScope'), 'unsuspendScope'],
      });
      expect(repeated.map((r) => r.id)).toEqual(lifecycle.map((r) => r.id));
    });

    it('orders oldest-first by default and newest-first on request (§4.5)', async () => {
      const asc = await host.admin.auditLog(staff, { tenantId: t5 });
      const desc = await host.admin.auditLog(staff, { tenantId: t5, order: 'desc' });
      expect(asc.length).toBe(desc.length);
      expect(asc.length).toBeGreaterThan(1);
      // The default preserves the ordering the log shipped with; the console reads desc.
      expect(desc.map((r) => r.id)).toEqual([...asc.map((r) => r.id)].reverse());
    });

    it('limits and pages the audit log by cursor (§4.5)', async () => {
      const all = await host.admin.auditLog(staff, { tenantId: t5 });
      expect(all.length).toBeGreaterThan(2);

      const first = await host.admin.auditLog(staff, { tenantId: t5, limit: 2 });
      expect(first.map((r) => r.id)).toEqual(all.slice(0, 2).map((r) => r.id));

      // The cursor IS the last entry's id — ULID order is chronological, so no
      // separate encoding is needed. Paging forward resumes strictly after it.
      const next = await host.admin.auditLog(staff, {
        tenantId: t5,
        limit: 2,
        cursor: first[first.length - 1]!.id,
      });
      expect(next.map((r) => r.id)).toEqual(all.slice(2, 4).map((r) => r.id));

      // Descending pages backward from the cursor.
      const descPage = await host.admin.auditLog(staff, {
        tenantId: t5,
        order: 'desc',
        limit: 2,
        cursor: all[all.length - 1]!.id,
      });
      expect(descPage.map((r) => r.id)).toEqual(
        all
          .slice(-3, -1)
          .map((r) => r.id)
          .reverse(),
      );
    });

    it('bounds the audit log by time (§4.5)', async () => {
      const all = await host.admin.auditLog(staff, { tenantId: t5 });
      const pivot = all[1]!.at;
      // `since` is inclusive, `until` exclusive.
      const since = await host.admin.auditLog(staff, { tenantId: t5, since: pivot });
      expect(since.every((r) => r.at >= pivot)).toBe(true);
      expect(since.some((r) => r.id === all[1]!.id)).toBe(true);

      const until = await host.admin.auditLog(staff, { tenantId: t5, until: pivot });
      expect(until.every((r) => r.at < pivot)).toBe(true);
    });

    // -- keyset pagination on every list read (contracts pagination.ts) -------
    // One convention, grown from the audit-log read above: each list is ordered
    // by its own sort key, `cursor` is the last row's key (exclusive), and an
    // unset `limit` stays the legacy "everything" — internal callers mean it.

    it('pages every directory list by limit + cursor without changing the unpaged read', async () => {
      // `limit` bounds the page to a prefix of the unbounded read, and resuming
      // from the last row's key returns exactly the next prefix.
      const pages = async <T>(
        all: T[],
        key: (row: T) => string,
        read: (page: { limit?: number; cursor?: string }) => Promise<T[]>,
      ) => {
        expect(all.length).toBeGreaterThanOrEqual(2);
        const first = await read({ limit: 1 });
        expect(first.map(key)).toEqual(all.slice(0, 1).map(key));
        const second = await read({ limit: 1, cursor: key(first[0]!) });
        expect(second.map(key)).toEqual(all.slice(1, 2).map(key));
      };

      await pages(await host.admin.listTenants(staff), (t) => t.id, (p) =>
        host.admin.listTenants(staff, p),
      );
      await pages(await host.admin.listScopes(staff), (s) => s.id, (p) =>
        host.admin.listScopes(staff, p),
      );
      await pages(await host.admin.listHostnames(staff), (h) => h.hostname, (p) =>
        host.admin.listHostnames(staff, p),
      );
      await pages(await host.admin.listVersions(staff, 'callout'), (v) => v.id, (p) =>
        host.admin.listVersions(staff, 'callout', p),
      );
      // (A vertical has exactly one channel since #509, so there is no channel list to page.)
    });

    it('narrows the tenant registry to the tenants one manager provisioned, still paged (D-80)', async () => {
      const manager = tenantId.parse(ulid());
      const [a, b] = [tenantId.parse(ulid()), tenantId.parse(ulid())];
      await host.admin.createTenant(staff, { id: manager, slug: `mgr-${manager.slice(-6).toLowerCase()}`, name: 'Manager' });
      for (const [id, n] of [[a, 'a'], [b, 'b']] as const) {
        await host.admin.createTenant(staff, { id, slug: `managed-${n}-${id.slice(-6).toLowerCase()}`, name: n, provisionedByTenant: manager });
      }
      const mine = await host.admin.listTenants(staff, { provisionedByTenant: manager });
      const ids = [a, b].sort();
      expect(mine.map((t) => t.id)).toEqual(ids);
      expect(await host.admin.listTenants(staff, { provisionedByTenant: manager, limit: 1, cursor: ids[0] })).toEqual([mine[1]]);
      expect(await host.admin.listTenants(staff, { provisionedByTenant: a })).toEqual([]);
    });

    it('keeps a manager while a tenant it manages is not deleted, and adds or restores none under a deleted one (D-80)', async () => {
      const manager = tenantId.parse(ulid());
      const slugOf = (id: string) => `keep-${id.toLowerCase()}`;
      const add = (id: TenantId, provisionedByTenant: TenantId | null) =>
        host.admin.createTenant(staff, { id, slug: slugOf(id), name: `Shop ${id}`, provisionedByTenant });
      const status = async (id: TenantId) => (await host.admin.getTenant(staff, id))?.status;
      await add(manager, null);
      const managed = Array.from({ length: 12 }, () => tenantId.parse(ulid())).sort();
      for (const id of managed) await add(id, manager);
      const [first, suspended] = managed as [TenantId, TenantId];
      const refused = host.admin.setTenantStatus(staff, manager, 'deleting');
      await expect(refused).rejects.toMatchObject({ code: 'conflict' });
      await expect(refused).rejects.toThrow(`Shop ${first} (${slugOf(first)})`);
      await expect(refused).rejects.toThrow(/manages 12 tenants.* and 2 more\. .*Delete each of them first/);
      // Suspending is no delete: a suspended manager comes back, and a suspended tenant still counts.
      await host.admin.setTenantStatus(staff, manager, 'suspended');
      await host.admin.setTenantStatus(staff, suspended, 'suspended');
      for (const id of managed) if (id !== suspended) await host.admin.setTenantStatus(staff, id, 'deleting');
      await expect(host.admin.setTenantStatus(staff, manager, 'deleting')).rejects.toThrow(/manages a tenant that is not deleted/);
      expect(await status(manager)).toBe('suspended');
      await host.admin.setTenantStatus(staff, suspended, 'deleting');
      await host.admin.setTenantStatus(staff, manager, 'deleting');

      const late = tenantId.parse(ulid());
      await expect(add(late, manager)).rejects.toMatchObject({ code: 'conflict' });
      expect(await status(late)).toBeUndefined();
      await add(first, manager); // a repeated create of one that exists stays a no-op
      await expect(host.admin.setTenantStatus(staff, first, 'active')).rejects.toThrow(/cannot be un-deleted: the tenant that manages it/);
      expect(await status(first)).toBe('deleting');
      await host.admin.setTenantStatus(staff, manager, 'active');
      await host.admin.setTenantStatus(staff, first, 'active');
      expect(await status(first)).toBe('active');
    });

    it('a tenant added while its manager is being deleted never ends up under a deleted one (D-80)', async () => {
      const manager = tenantId.parse(ulid());
      const late = tenantId.parse(ulid());
      const slug = (id: string) => `race-${id.toLowerCase()}`;
      await host.admin.createTenant(staff, { id: manager, slug: slug(manager), name: 'Manager' });
      const settled = await Promise.allSettled([
        host.admin.setTenantStatus(staff, manager, 'deleting'),
        host.admin.createTenant(staff, { id: late, slug: slug(late), name: 'Late', provisionedByTenant: manager }),
      ]);
      expect(settled.filter((s) => s.status === 'fulfilled')).toHaveLength(1);
      const deleted = (await host.admin.getTenant(staff, manager))?.status === 'deleting';
      expect(await host.admin.getTenant(staff, late)).toEqual(deleted ? undefined : expect.objectContaining({ status: 'active' }));
    });

    it("orders a fleet's payers by when the serving ceiling last checked them (D-88)", async () => {
      const [long, short, never, managed] = Array.from({ length: 4 }, () => tenantId.parse(ulid())) as [TenantId, TenantId, TenantId, TenantId];
      for (const [id, parent] of [[long, null], [short, null], [never, null], [managed, long]] as const) {
        await host.admin.createTenant(staff, { id, slug: `due-${id.toLowerCase()}`, name: 'due', provisionedByTenant: parent });
      }
      const at = (hour: number) => `2026-12-01T0${hour}:00:00.000Z`;
      // The managed tenant's claim stamps its payer, which is asked for through it alone.
      await host.admin.claimServingCheck!(staff, managed, at(1), at(0));
      await host.admin.claimServingCheck!(staff, short, at(2), at(0));
      const due = (notBefore: string) => host.admin.servingPayersDue!(staff, [short, managed, never, tenantId.parse(ulid())], notBefore);
      expect(await due(at(3))).toEqual([never, long, short]);
      expect(await due(at(1))).toEqual([never, long]);
    });

    it('walks a list to completion by cursor, visiting every row exactly once', async () => {
      // Seed to at least five verticals so limit-2 paging takes three fetches.
      for (const slug of ['pag-a', 'pag-b', 'pag-c']) {
        await host.admin.registerVertical(staff, { slug, name: slug, source: 'cli', ownerTenant: t2 });
      }
      const all = await host.admin.listVerticals(staff); // unset limit = everything
      expect(all.length).toBeGreaterThanOrEqual(5);
      expect(all.map((v) => v.slug)).toEqual([...all.map((v) => v.slug)].sort()); // ordered by slug

      const seen: string[] = [];
      let cursor: string | undefined;
      let fetches = 0;
      for (;;) {
        const page = await host.admin.listVerticals(staff, { limit: 2, cursor });
        fetches += 1;
        expect(page.length).toBeLessThanOrEqual(2);
        seen.push(...page.map((v) => v.slug));
        if (page.length < 2) break;
        cursor = page[page.length - 1]!.slug;
      }
      expect(fetches).toBeGreaterThanOrEqual(3);
      expect(seen).toEqual(all.map((v) => v.slug));
    });

    it('flips listVersions to newest-first on order desc, cursor still exclusive', async () => {
      const asc = await host.admin.listVersions(staff, 'tenant-a/crm');
      expect(asc.length).toBeGreaterThanOrEqual(4);
      const desc = await host.admin.listVersions(staff, 'tenant-a/crm', { order: 'desc' });
      expect(desc.map((v) => v.id)).toEqual([...asc.map((v) => v.id)].reverse());

      // Descending pages backward from the cursor, strictly before it.
      const page = await host.admin.listVersions(staff, 'tenant-a/crm', {
        order: 'desc',
        limit: 2,
        cursor: desc[0]!.id,
      });
      expect(page.map((v) => v.id)).toEqual(desc.slice(1, 3).map((v) => v.id));
    });

    it('keeps listChannelHistory newest-first by default and pages it; asc flips the walk', async () => {
      const newest = await host.admin.listChannelHistory(staff, 'tenant-a/crm', 'prod');
      expect(newest.length).toBeGreaterThanOrEqual(4);
      // Entry ids are ULIDs, so newest-first means descending ids — the shipped order.
      expect(newest.map((h) => h.id)).toEqual([...newest.map((h) => h.id)].sort().reverse());

      const first = await host.admin.listChannelHistory(staff, 'tenant-a/crm', 'prod', { limit: 2 });
      expect(first.map((h) => h.id)).toEqual(newest.slice(0, 2).map((h) => h.id));
      const next = await host.admin.listChannelHistory(staff, 'tenant-a/crm', 'prod', {
        limit: 2,
        cursor: first[1]!.id,
      });
      expect(next.map((h) => h.id)).toEqual(newest.slice(2, 4).map((h) => h.id));

      // 'asc' flips to oldest-first — the whole timeline, reversed.
      const oldest = await host.admin.listChannelHistory(staff, 'tenant-a/crm', 'prod', {
        order: 'asc',
      });
      expect(oldest.map((h) => h.id)).toEqual([...newest.map((h) => h.id)].reverse());

      // The unparsed read is the same timeline, whole and in the same order.
      expect(await host.admin.listStoredChannelHistory(staff, 'tenant-a/crm')).toEqual(newest);
    });

    it('pages listRoles across the tenant boundary with the composite cursor', async () => {
      // Two fresh tenants, two roles each — the walk must cross from one
      // tenant's last role into the next tenant without skipping or repeating.
      const ta = tenantId.parse(ulid());
      const tb = tenantId.parse(ulid());
      await host.admin.createTenant(staff, { id: ta, slug: `pag-${ta.toLowerCase()}`, name: 'Pag A' });
      await host.admin.createTenant(staff, { id: tb, slug: `pag-${tb.toLowerCase()}`, name: 'Pag B' });
      for (const [tid, keys] of [
        [ta, ['alpha', 'omega']],
        [tb, ['beta', 'zeta']],
      ] as const) {
        for (const key of keys) {
          await host.admin.defineRole(staff, tid, {
            key,
            permissions: [permissionKey.parse('thing:read')],
            source: 'vertical',
          });
        }
      }

      // The composite cursor is `${tenantId}|${roleKey}` — the tenant id is a
      // ULID (fixed length, never contains '|'), so string order matches the
      // (tenant_id, role_key) SQL order.
      const keyOf = (r: { tenantId: string; key: string }) => `${r.tenantId}|${r.key}`;
      const all = await host.admin.listRoles(staff); // unset limit = everything
      expect(all.map(keyOf)).toEqual([...all.map(keyOf)].sort());

      const seen: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        const page = await host.admin.listRoles(staff, { limit: 2, cursor });
        seen.push(...page.map(keyOf));
        if (page.length < 2) break;
        cursor = keyOf(page[page.length - 1]!);
      }
      expect(seen).toEqual(all.map(keyOf));

      // Resuming from the LAST role of the earlier tenant crosses the boundary.
      const [lo] = [ta, tb].sort() as [TenantId, TenantId];
      const lastOfLo = lo === ta ? 'omega' : 'zeta';
      const idx = all.findIndex((r) => keyOf(r) === `${lo}|${lastOfLo}`);
      expect(idx).toBeGreaterThanOrEqual(0);
      const after = await host.admin.listRoles(staff, { limit: 2, cursor: `${lo}|${lastOfLo}` });
      expect(after.map(keyOf)).toEqual(all.slice(idx + 1, idx + 3).map(keyOf));
    });

    it('pages the access log by cursor like the audit log', async () => {
      const first = await host.admin.accessLog(staff, { limit: 3 });
      expect(first).toHaveLength(3);
      // Oldest first — the ordering the log shipped with.
      expect(first.map((r) => r.id)).toEqual([...first.map((r) => r.id)].sort());
      const next = await host.admin.accessLog(staff, { limit: 3, cursor: first[2]!.id });
      expect(next).toHaveLength(3);
      // Strictly after the cursor — no overlap with the first page. (The log
      // grows on every read, so pages are compared by position, not totals.)
      expect(next[0]!.id > first[2]!.id).toBe(true);

      // desc reads newest-first: its first row postdates everything above.
      const desc = await host.admin.accessLog(staff, { limit: 1, order: 'desc' });
      expect(desc[0]!.id >= next[2]!.id).toBe(true);
    });
  });
}
