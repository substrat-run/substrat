/**
 * The test Worker entry. It bundles the contract-test module set into a ScopeDO
 * (a Durable Object cannot receive handler closures over RPC, so the modules are
 * code-time), exports the two DO classes wrangler binds, and a no-op fetch
 * handler so the Worker is valid. The contract tests drive everything through
 * the exported bindings via `CloudflareScopeHost` — see the contract-*.test.ts files.
 */
import { platformActorId, type SweepRunsPayload } from '@substrat-run/contracts';
import {
  runCrossVerticalFrom,
  runPlatformSweep,
  ulid,
  webCryptoSecretBox,
  type FetchLike,
  type PlatformSweepReport,
  type ScheduleRegistration,
  type ScheduleRunReport,
  type ExecutorDrainReport,
  type FreshnessReport,
  type FreshnessRegistration,
} from '@substrat-run/kernel';
import {
  boardImportMod,
  searchMod,
  brokenMod,
  causedByMod,
  contractTestModules,
  SCOPE_TYPE_MODULES,
  SCOPE_TYPE_PERMISSIONS,
  contractTestBareOps,
  contractPersonProfiles,
  trashMod,
  dueMod,
  orderedSenderMod,
  crmExportMod,
  freshnessMod,
  liveMod,
  ownParentMod,
  peerModNarrowed,
  peerModWithoutCaller,
  scheduleMod,
  spineParentMod,
  journalFenceDropMod,
  journalWriteMod,
  listMod,
  spineDropMod,
  spineShadowMod,
  POLICY_SUITE_SUBSCRIPTIONS,
  POLICY_SUITE_TIMING,
  type PolicySuiteDeliver,
  createRelayTestNetwork,
  RELAY_RECEIVER,
  RELAY_SENDER,
  RELAY_UNBROKERED,
  relayReceiverMod,
  relaySenderMod,
  type RelayTestNetwork,
  STORE_PROOF_TEST_KEYS,
  READ_SIGNALS_SUITE_LIMITS,
  DECLARED_ROLES_FIXTURE,
  DECLARED_ENTITLEMENTS_FIXTURE,
} from '@substrat-run/contract-tests';
import { SCOPE_PROMPTS_BINDING } from '@substrat-run/contracts/wire-headers';
import { defineScopeDO, type ScopeDoEnv } from '../src/scope-do.js';
import { CloudflareScopeHost } from './test-host.js';
import { definePlatformSweeperDO } from '../src/platform-sweeper-do.js';
import { SWEEP_NET_INTERVAL_MS, defineScopeSweeperDO, type ScopeSweeperDoConfig } from '../src/scope-sweeper-do.js';
import { BrokerMoving } from '../src/broker-mover.js';
import { defineDeliveryBrokerDO, type DeliveryBrokerDeadLetterRpc, type DeliveryBrokerRelayRpc, type DeliveryBrokerRpc } from '../src/delivery-broker-do.js';
import { definePlatformDeliveryBrokerDO, type PlatformBrokerEnv } from '../src/delivery-broker-platform.js';
import type { SupervisorRelayBinding } from '../src/supervisor-relay-router.js';
import { SubstratDeliveryBrokerDO } from '../src/supplied-delivery-broker.js';
import type { DriveHandler, LakeShipAsk, PeerDeliverHandler } from '@substrat-run/contract-tests';
import type { ReadSignalLimits } from '@substrat-run/kernel';
import { brokerIdsOf, brokerName, DeliveryFailure, relayScopeEnds, type LakeShipAnswer, type BrokerErasure, type BrokerErasureTarget, type BrokerMessage, type DeliveryPass, type HandOffAnswer } from '@substrat-run/kernel';
import { defineKickCoalescerDO } from '../src/kick-coalescer-do.js';
import { CONNECTION_SWEEP_COMMON_NAME, defineConnectionSweepDO, type ConnectionSweepDo } from '../src/connection-sweep-do.js';
import { defineTenantDueIndexDO, TENANT_DUE_INDEX_NAME, type TenantDueIndexDo } from '../src/tenant-due-index-do.js';
import { defineTenantDueWorkDO } from '../src/tenant-due-work-do.js';
import { defineCopyJobDO, type CopyJobDoRecord, type CopyJobStep } from '../src/copy-job-do.js';
import { ControlPlaneDO } from '../src/control-plane-do.js';
import { meterPlatformEntries, platformObjectWork, type PlatformObjectWork } from '../src/platform-object-work.js';
import { DirectoryRegistryDO } from '../src/directory-objects.js';
import { createPeerCallResolver, createReadModelRouteResolver, RouteMemoryCache } from '../src/route-resolver.js';
import { DurableObject } from 'cloudflare:workers';
import { wipedCopyMod } from './wiped-copy-module.js';
import { moveWindowMod } from './move-window-module.js';
import { erasureCursorMod } from './erasure-cursor-module.js';

// #2996: the surface carries the store keys, so `ctx.storeProof` in this object knows them.
// K-63: `ctx.personProfile` reads the contract suite's fixture copy, from inside the object.
export const ScopeDO = defineScopeDO(contractTestModules, contractTestBareOps, {
  permissions: { modules: contractTestModules, stores: STORE_PROOF_TEST_KEYS },
  personProfiles: (_env, at) => contractPersonProfiles(at),
});

/**
 * #2993 part 3: a scope class whose surface declares two scope types over two modules — a class's
 * declared types are fixed at code time, as its module set is, so the typed scopes get their own.
 */
export const ScopeTypesScopeDO = defineScopeDO([...SCOPE_TYPE_MODULES], {}, { permissions: SCOPE_TYPE_PERMISSIONS });

/**
 * #1899: a scope class that reads its harness's directory, not the worker's. A ScopeDO reads
 * tenant tuples and roles through its own `env.CONTROL_PLANE` (the host does not project a
 * scope unless `scopeLocalPermissions` is on), and env is script-wide here — so a harness
 * with a directory of its own needs its scopes to see THAT one as `CONTROL_PLANE`, the way a
 * hosted scope's binding names the directory its host writes. Otherwise its permission reads
 * go to the shared directory, where its tenant does not exist.
 */
type ScopeDOClass = ReturnType<typeof defineScopeDO>;
function onDirectory(Base: ScopeDOClass, directory: string): ScopeDOClass {
  return class extends Base {
    constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
      const own = (env as unknown as Record<string, DurableObjectNamespace | undefined>)[directory];
      if (!own) throw new Error(`test worker: no directory binding ${directory}`);
      super(ctx, { ...env, CONTROL_PLANE: own });
    }
  };
}

/**
 * #1722: a write on a scope that is serving, the way a module operation leaves one: a row in
 * the vertical's table and the event announcing it in the outbox. The preview classes carry no
 * modules, so the carry suite writes through this instead of an `invoke`.
 */
function withTestWrite(Base: ScopeDOClass): ScopeDOClass {
  return class extends Base {
    /** Answers the event's id. With `tenantId`, the event decodes as a `DomainEvent` (an
     *  executor's), which the carry suite's executor check needs (r12). */
    testWrite(scopeId: string, id: string, body: string, tenantId = 'tenant'): string {
      // Through the object's own handle, as a module operation writes: the one that counts writes.
      const sql = (this as unknown as { sql: SqlStorage }).sql;
      const eventId = ulid();
      sql.exec('INSERT INTO pv_notes (id, body) VALUES (?, ?)', id, body);
      sql.exec(
        `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class)
         VALUES (?, 'pv.noted', 1, ?, ?, ?, ?, 'note', ?, 'none')`,
        eventId, new Date().toISOString(), tenantId, scopeId, JSON.stringify(ulid()), id,
      );
      return eventId;
    }

    /** Classified payload for carry × erasure ordering tests. */
    testSubjectEvent(scopeId: string, tenantId: string, subjectId: string): string {
      const sql = (this as unknown as { sql: SqlStorage }).sql;
      const eventId = ulid();
      sql.exec(
        `INSERT INTO _substrat_outbox
         (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id,
          pii_class, subject_id, payload)
         VALUES (?, 'pv.subject', 1, ?, ?, ?, ?, 'note', ?, 'direct', ?, ?)`,
        eventId, new Date().toISOString(), tenantId, scopeId, JSON.stringify(ulid()), eventId,
        subjectId, JSON.stringify({ name: 'private' }),
      );
      return eventId;
    }

    /**
     * #2005 × #1722 (Codex #2008 r10): a copy made before the marker — its origin row removed through
     * the raw handle, past the write revision, as a store that never had one never moved it.
     */
    testForgetCopyOrigin(): void {
      (this as unknown as { ctx: DurableObjectState }).ctx.storage.sql.exec('DELETE FROM _substrat_copy_origin');
    }

    /** The bookkeeping path asked to take any write but the marker insert, which it must refuse
     *  (Codex #2008 r10–r11): a data write, or a clear of the marker. */
    testBookkeepingWrite(query: string, ...bindings: unknown[]): void {
      const self = this as unknown as { revision: { bookkeeping<T>(run: () => T): T }; sql: SqlStorage };
      self.revision.bookkeeping(() => self.sql.exec(query, ...bindings));
    }

    /**
     * #1722's cost probe (write-revision-cost.test.ts): `ops` operations, each its own run and its
     * own transaction of `rows` row inserts, `rows` event inserts and `rows` updates in place,
     * through the object's own handle, with the write revision counted or not.
     */
    async testWriteBatch(scopeId: string, ops: number, rows: number, counted: boolean): Promise<void> {
      const self = this as unknown as { sql: SqlStorage; revisionSuspended: boolean };
      const exists = self.sql.exec(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bench_rows'`).toArray().length > 0;
      if (!exists) self.sql.exec('CREATE TABLE bench_rows (id TEXT PRIMARY KEY, body TEXT, n INTEGER)');
      self.revisionSuspended = !counted;
      try {
        for (let o = 0; o < ops; o++) {
          (this as unknown as { revision: { transactionSync<T>(run: () => T): T } }).revision.transactionSync(() => {
            for (let r = 0; r < rows; r++) {
              const id = ulid();
              self.sql.exec('INSERT INTO bench_rows (id, body, n) VALUES (?, ?, ?)', id, 'x'.repeat(64), r);
              self.sql.exec(
                `INSERT INTO _substrat_outbox (id, type, schema_version, occurred_at, tenant_id, scope_id, actor, entity_type, entity_id, pii_class)
                 VALUES (?, 'bench.wrote', 1, ?, 'tenant', ?, 'actor', 'row', ?, 'none')`,
                ulid(), new Date().toISOString(), scopeId, id,
              );
              self.sql.exec('UPDATE bench_rows SET n = n + 1 WHERE id = ?', id);
            }
          });
          // Each operation its own run, as an invoke is: the bump it queued lands here.
          await Promise.resolve();
        }
      } finally {
        self.revisionSuspended = false;
      }
    }

    /**
     * #1722: in one synchronous run, a transaction that writes and rolls back, then a write that
     * lands. The bump the first write queued must still cover the second.
     */
    testRollbackThenWrite(id: string, body: string): void {
      const sql = (this as unknown as { sql: SqlStorage }).sql;
      try {
        (this as unknown as { revision: { transactionSync<T>(run: () => T): T } }).revision.transactionSync(() => {
          sql.exec('INSERT INTO pv_notes (id, body) VALUES (?, ?)', `${id}-rolled-back`, body);
          throw new Error('roll back');
        });
      } catch {
        // rolled back, as intended
      }
      sql.exec('INSERT INTO pv_notes (id, body) VALUES (?, ?)', id, body);
    }

    /**
     * #1722 (Codex #2008 r4): a write inside `transactionSync`, and the revision read straight
     * after it with no await in between: the bump has to be in the transaction that committed,
     * not in a later microtask. Answers [before, after].
     */
    testSyncTxRevision(id: string): [string | null, string | null] {
      const self = this as unknown as {
        sql: SqlStorage;
        revision: { transactionSync<T>(run: () => T): T };
        loadMarker(): { revision: string | null };
      };
      const before = self.loadMarker().revision;
      self.revision.transactionSync(() => {
        self.sql.exec('INSERT INTO pv_notes (id, body) VALUES (?, ?)', id, 'in a sync transaction');
      });
      return [before, self.loadMarker().revision];
    }

    /** #1722: a write then a marker read in one run, outside any transaction. Answers [before, after]. */
    testSameRunMarker(id: string): [string | null, string | null] {
      const self = this as unknown as { sql: SqlStorage; loadMarker(): { revision: string | null } };
      const before = self.loadMarker().revision;
      self.sql.exec('INSERT INTO pv_notes (id, body) VALUES (?, ?)', id, 'same run');
      return [before, self.loadMarker().revision];
    }

    /**
     * #1722 (Codex #2008 r4): a bump that cannot be written fails the write it was for. The
     * revision's table is moved aside through the raw handle, a write is attempted through the
     * object's own, and the table is put back. Answers whether it threw and whether the row landed.
     */
    testBumpFailure(id: string): { threw: boolean; landed: boolean } {
      const raw = this.ctx.storage.sql;
      const sql = (this as unknown as { sql: SqlStorage }).sql;
      raw.exec('ALTER TABLE _substrat_meta RENAME TO _substrat_meta_aside');
      let threw = false;
      try {
        sql.exec('INSERT INTO pv_notes (id, body) VALUES (?, ?)', id, 'must not land');
      } catch {
        threw = true;
      } finally {
        raw.exec('ALTER TABLE _substrat_meta_aside RENAME TO _substrat_meta');
      }
      const landed = (raw.exec('SELECT COUNT(*) AS n FROM pv_notes WHERE id = ?', id).toArray()[0] as { n: number }).n > 0;
      return { threw, landed };
    }

    /** #1722's cost probe: count the write revision or not, for calls that follow. */
    testCountWrites(counted: boolean): void {
      (this as unknown as { revisionSuspended: boolean }).revisionSuspended = !counted;
    }

    /** #2450: any statement through the object's own handle, as a module's write runs; answers its rows. */
    testSql(query: string, ...bindings: unknown[]): Record<string, unknown>[] {
      return (this as unknown as { sql: SqlStorage }).sql.exec(query, ...bindings).toArray();
    }

    /**
     * #2450: the open captures as last asked for `ms` earlier, without waiting that long, and the
     * object's clock of them read again, as a wake would.
     */
    testAgeCaptures(ms: number): void {
      const self = this as unknown as { revision: { untracked<T>(run: () => T): T }; sql: SqlStorage; readCaptureClock(): void };
      self.revision.untracked(() => self.sql.exec('UPDATE _substrat_capture SET touched_at = touched_at - ?', ms));
      self.readCaptureClock();
    }

    /** #2450: the object's capture clock, as it holds it, moved `ms` earlier; its tables untouched. */
    testElapseCaptureClock(ms: number): void {
      const self = this as unknown as { captureIdleAt: number | null | undefined };
      if (typeof self.captureIdleAt === 'number') self.captureIdleAt -= ms;
    }

    /** #2450: a module's iterate-and-write: `column` set to 'x' on each row, a row at a time, under the open read cursor. */
    testCursorWrite(table: string, column: string): void {
      const sql = (this as unknown as { sql: SqlStorage }).sql;
      for (const row of sql.exec(`SELECT rowid AS r FROM ${table}`)) sql.exec(`UPDATE ${table} SET ${column} = 'x' WHERE rowid = ?`, row.r);
    }
  };
}

/** The schedule suite's scopes (contract-switch.test.ts), over `SCHED_CONTROL_PLANE`. */
export const SchedScopeDO = onDirectory(ScopeDO, 'SCHED_CONTROL_PLANE');
/** The platform-sweep trigger's scopes (platform-sweeper.test.ts), over `SWEEP_CONTROL_PLANE`. */
export const SweepScopeDO = onDirectory(ScopeDO, 'SWEEP_CONTROL_PLANE');
/** The preview directory's own scopes (preview-carry, scope-repoint), over `PC_CONTROL_PLANE`. */
export const PcScopeDO = onDirectory(ScopeDO, 'PC_CONTROL_PLANE');

/**
 * A second scope-DO class carrying ONLY the module whose migration cannot apply.
 * It needs its own class because a DO closes over a code-time module set — putting
 * `brokenMod` in `ScopeDO` would fail every scope in every suite. Bound as
 * BROKEN_SCOPE so migration-failure.test.ts can point a host at it.
 */
export const BrokenScopeDO = defineScopeDO([brokenMod], {});

/**
 * The live-read scope class (#938), carrying ONLY `liveMod`.
 *
 * Its own class and its own namespace for the reason `BrokenScopeDO` has one: a DO
 * closes over a code-time module set, and putting `liveMod` in `ScopeDO` would give
 * every contract suite's scope a post-commit fan-out to run on every invoke — changing
 * what those suites exercise in order to test this one.
 */
export const LiveScopeDO = defineScopeDO([liveMod], {});

/**
 * #4361 row 6: the contract-test scope with signals for reads switched on, a pass that waits 20 ms
 * rather than 250 and two sockets a person rather than eight (`READ_SIGNALS_SUITE_LIMITS`), so a suite
 * sees each without paying for the platform constant.
 */
function withSignals(Base: ScopeDOClass): ScopeDOClass {
  return class extends Base {
    constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
      super(ctx, { ...env, SUBSTRAT_READ_SIGNALS: 'on' });
      (this as unknown as { readSignalLimits: ReadSignalLimits }).readSignalLimits = READ_SIGNALS_SUITE_LIMITS;
    }
  };
}
export const SignalsScopeDO = withSignals(ScopeDO);

/**
 * K-82: the contract-test scope with its roles declared its own, read from env as a deployed host's
 * switch is (`ownRoles` as a function of env), so `scopeMembershipContractSuite` drives that path.
 */
const OwnRolesBase = defineScopeDO<ScopeDoEnv & { OWN_ROLES?: string }>(contractTestModules, contractTestBareOps, {
  permissions: { modules: contractTestModules, stores: STORE_PROOF_TEST_KEYS },
  ownRoles: (env) => env.OWN_ROLES === 'on',
});
export class OwnRolesScopeDO extends OwnRolesBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(ctx, { ...env, OWN_ROLES: 'on' } as ScopeDoEnv);
  }
}

/**
 * #1343 2b: the own-roles scope class reading `DECLARED_ROLES_FIXTURE` while its switch is on. The
 * switch is read from env on every check, as a deployed one is; here env answers from a flag the
 * declared-roles suite sets in this isolate (`globalThis.__declaredRolesSwitch`: an entry exports only
 * functions and classes), so one scope can be switched off and on again.
 */
const declaredRolesSwitch = ((globalThis as { __declaredRolesSwitch?: { on: boolean } }).__declaredRolesSwitch ??= { on: true });
// #1343 2b: the same class also declares `DECLARED_ENTITLEMENTS_FIXTURE`, behind a switch of its own that
// starts OFF, so the declared-roles suite reads its projected entitlements as before. The
// declared-entitlements suite turns it on (`globalThis.__declaredEntitlementsSwitch`).
const declaredEntitlementsSwitch = ((globalThis as { __declaredEntitlementsSwitch?: { on: boolean } }).__declaredEntitlementsSwitch ??= { on: false });
const DeclaredRolesBase = defineScopeDO<ScopeDoEnv & { OWN_ROLES?: string; DECLARED_ROLES?: string; DECLARED_ENTITLEMENTS?: string }>(contractTestModules, contractTestBareOps, {
  permissions: { modules: contractTestModules, stores: STORE_PROOF_TEST_KEYS },
  ownRoles: (env) => env.OWN_ROLES === 'on',
  declaredRoles: { roles: DECLARED_ROLES_FIXTURE, when: (env) => env.DECLARED_ROLES === 'on' },
  declaredEntitlements: { keys: DECLARED_ENTITLEMENTS_FIXTURE, when: (env) => env.DECLARED_ENTITLEMENTS === 'on' },
});
export class DeclaredRolesScopeDO extends DeclaredRolesBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(ctx, {
      ...env,
      OWN_ROLES: 'on',
      get DECLARED_ROLES() {
        return declaredRolesSwitch.on ? 'on' : 'off';
      },
      get DECLARED_ENTITLEMENTS() {
        return declaredEntitlementsSwitch.on ? 'on' : 'off';
      },
    } as ScopeDoEnv);
  }
}

/**
 * #3466: the live-read scope class behind its listed RPC surface (`rpc: 'listed'`), so the
 * listed-object suite holds requests, the alarm and the hibernatable sockets to the same answers.
 */
export const ListedLiveScopeDO = defineScopeDO([liveMod], {}, { rpc: 'listed' });

/**
 * #2055: a scope class carrying ONLY `causedByMod`, whose consumer can be held mid-handler —
 * its own class for the reason `LiveScopeDO` has one. See `scopeCausedByContractSuite`.
 */
export const CausedByScopeDO = defineScopeDO([causedByMod], {});

/**
 * #1705: two verticals, two deployments. A DO closes over a code-time module set, so each
 * vertical of the cross-vertical suite gets its own class, the way each is its own script
 * when hosted. The coordinator that reaches each registers the same one module.
 */
export const CrmScopeDO = onDirectory(defineScopeDO([crmExportMod], {}), 'VE_CONTROL_PLANE');
export const BoardScopeDO = onDirectory(defineScopeDO([boardImportMod], {}), 'VE_CONTROL_PLANE');

/**
 * #1710: three pushed versions of ONE vertical. Hosted, every push is its own script, and a
 * Durable Object namespace belongs to its script. The classes are identical, and that is
 * the point: the only thing that separates them is the namespace, which is the fact a
 * preview's second push used to lose its data to. See preview-carry.test.ts.
 */
export const PreviewV1ScopeDO = withTestWrite(onDirectory(defineScopeDO([], {}), 'PC_CONTROL_PLANE'));
export const PreviewV2ScopeDO = withTestWrite(onDirectory(defineScopeDO([], {}), 'PC_CONTROL_PLANE'));
export const PreviewV3ScopeDO = withTestWrite(onDirectory(defineScopeDO([], {}), 'PC_CONTROL_PLANE'));

/** #2450: a scope whose module's erasure hook leaves a read open (capture-catchup.test.ts). */
export const ErasureCursorScopeDO = withTestWrite(onDirectory(defineScopeDO([erasureCursorMod], {}), 'PC_CONTROL_PLANE'));

/**
 * #1898: a module whose migration declares a foreign key to the spine, and its twin whose
 * foreign key names its own table. One class each, for the reason `BrokenScopeDO` has one.
 * See spine-references.test.ts.
 */
export const SpineParentScopeDO = defineScopeDO([spineParentMod], {});
export const OwnParentScopeDO = defineScopeDO([ownParentMod], {});

/** #2066: migrations that reach for the journal and its digest fence — migration-digest-upgrade.test.ts. */
export const JournalFenceDropScopeDO = defineScopeDO([journalFenceDropMod], {});
export const JournalWriteScopeDO = defineScopeDO([journalWriteMod], {});
export const SpineShadowScopeDO = defineScopeDO([spineShadowMod], {});
export const SpineDropScopeDO = defineScopeDO([spineDropMod], {});

/** #113: a migration-free module set, so a wiped copy's writes reach `WriteRevision` (test/wiped-copy-module.ts). */
export const WipedCopyScopeDO = defineScopeDO([wipedCopyMod], {});

/** Two deployed scripts a scope is moved between (test/move-window-fixture.ts). Identical classes, as `PreviewV1ScopeDO`'s are. */
export const MoveWindowAScopeDO = defineScopeDO([moveWindowMod], {});
export const MoveWindowBScopeDO = defineScopeDO([moveWindowMod], {});

/**
 * #2263: `peerMod` as a later version ships it — the caller narrowed, or dropped. A DO closes over
 * its code-time module set, so each version is its own class; peer-local.test.ts provisions it
 * through a host that registers the WIDER `peerMod`, which is the storage an earlier version left.
 */
/**
 * #2349: the stored migration set digest a test sets for `SET_CHECK_SCOPE`. Hosted, it is a
 * plain_text binding the uploader injects per version; env is script-wide here, so the test
 * hands the value through this key and the class reads it whenever a pass checks.
 */
export const SET_CHECK_DIGEST = Symbol.for('substrat.test.migrations-digest');
const SetCheckBase = defineScopeDO([listMod], {});
export class SetCheckScopeDO extends SetCheckBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(
      ctx,
      Object.defineProperty({ ...env }, 'SUBSTRAT_MIGRATIONS_DIGEST', {
        enumerable: true,
        get: () => (globalThis as Record<symbol, string | undefined>)[SET_CHECK_DIGEST],
      }),
    );
  }
}

/**
 * K-69: the on-wake provision reconcile — reconcile-on-wake.test.ts. Hosted, `SUBSTRAT_VERSION_ID`
 * is the plain_text binding an in-place promote rewrites; here env is script-wide (as
 * `SET_CHECK_DIGEST` says), so the class reads the version a test sets under this key, and a
 * promote is the test moving it. It carries the control plane's origin and the platform secret an
 * upload injects, so its wake kicks a drain (#3435); the suite answers those kicks itself.
 */
export const WAKE_VERSION = Symbol.for('substrat.test.wake-version');
export const WAKE_VERSION_CONTROL_PLANE_URL = 'https://control-plane.wake-version.test';
const WakeVersionBase = defineScopeDO([listMod], {});
export class WakeVersionScopeDO extends WakeVersionBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(
      ctx,
      Object.defineProperty(
        { ...env, CONTROL_PLANE_URL: WAKE_VERSION_CONTROL_PLANE_URL, PLATFORM_SECRET: 'wake-version-test-secret' },
        'SUBSTRAT_VERSION_ID',
        {
          enumerable: true,
          get: () => (globalThis as Record<symbol, string | undefined>)[WAKE_VERSION],
        },
      ),
    );
  }
}

/**
 * #3316: the scope-work meter on a real object — scope-work.test.ts. Hosted, the dataset is an
 * Analytics Engine binding the uploader injects with the vertical and the script kind; here the
 * class is handed a recorder whose points the test reads through `SCOPE_WORK_POINTS` (env is
 * script-wide, as `SET_CHECK_DIGEST` says), and that refuses every write while `SCOPE_WORK_REFUSES`
 * is set. `SCOPE_WORK_UNMETERED` is the same class with no dataset, the probe's baseline.
 */
export const SCOPE_WORK_POINTS = Symbol.for('substrat.test.scope-work-points');
export const SCOPE_WORK_REFUSES = Symbol.for('substrat.test.scope-work-refuses');
type ScopeWorkPoint = { indexes: string[]; blobs: string[]; doubles: number[] };
const scopeWorkRecorder = {
  writeDataPoint(point: ScopeWorkPoint): void {
    const g = globalThis as unknown as Record<symbol, unknown>;
    if (g[SCOPE_WORK_REFUSES]) throw new Error('Analytics Engine refused the point');
    ((g[SCOPE_WORK_POINTS] ??= []) as ScopeWorkPoint[]).push(point);
  },
};
const MeteredBase = defineScopeDO(contractTestModules, contractTestBareOps);
export class MeteredScopeDO extends MeteredBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(ctx, { ...env, SUBSTRAT_SCOPE_WORK: scopeWorkRecorder, SUBSTRAT_VERTICAL: 'acme', SUBSTRAT_SCRIPT_KIND: 'preview' });
  }
}
export const UnmeteredScopeDO = defineScopeDO(contractTestModules, contractTestBareOps);

/**
 * K-69: a scope given the control plane's origin and the platform secret, as an upload gives every
 * pushed vertical, so it wakes itself for its pending work (scope-wake.test.ts). The origin is never
 * reached: the suite answers `fetch` itself.
 */
export const WAKE_CONTROL_PLANE_URL = 'https://control-plane.wake.test';
const WakeBase = defineScopeDO(contractTestModules, contractTestBareOps);
export class WakeScopeDO extends WakeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(ctx, { ...env, CONTROL_PLANE_URL: WAKE_CONTROL_PLANE_URL, PLATFORM_SECRET: 'wake-test-secret' });
  }
}

/**
 * #3540: scopes whose purges are due by event (`SUBSTRAT_PURGE_DUE=event`), and the scope sweeper
 * their alarm asks — bound to them as `SWEEPER`, as the platform binds its supplied one. A CP-less
 * host, the hosted-vertical shape; purge-due.test.ts.
 */
interface PurgeDueEnv {
  PURGE_DUE_SCOPE: DurableObjectNamespace;
  PURGE_DUE_SWEEPER: DurableObjectNamespace;
}
// #3540: `dueMod` too, for schedule-due.test.ts — a `due: 'event'` schedule beside the purges.
const PurgeDueBase = defineScopeDO([...contractTestModules, dueMod], contractTestBareOps);
/**
 * outbox-prune-handoff.test.ts: while a suite sets this global, the scopes constructed over `PurgeDueScopeDO` have the broker bound and
 * hand off (`SUBSTRAT_DELIVERY_HANDOFF=always`), so their prune keeps what the broker has not acknowledged. Read at construction only.
 */
export const PRUNE_BROKER_FLAG = Symbol.for('substrat.test.prune-broker');
/**
 * outbox-prune-ask.test.ts: while a suite sets this global to a function, the scopes constructed over `PurgeDueScopeDO` have the
 * control plane's drain door bound, and every ask over it is answered by that function with the ask's JSON body. Read at construction only.
 */
export const PRUNE_ASK_DOOR = Symbol.for('substrat.test.prune-ask-door');
export class PurgeDueScopeDO extends PurgeDueBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & PurgeDueEnv & { TEST_DELIVERY_BROKER: DurableObjectNamespace }) {
    const door = (globalThis as Record<symbol, unknown>)[PRUNE_ASK_DOOR] as ((body: unknown) => unknown) | undefined;
    // Metered too (#3316, K-69): purge-due.test.ts reads which trigger its scheduled points carry.
    super(ctx, {
      ...env,
      ...(typeof door === 'function'
        ? { SUBSTRAT_SCOPE_PROMPTS: { fetch: async (_url: string, init: RequestInit) => Response.json(door(JSON.parse(String(init.body)))) } }
        : {}),
      ...((globalThis as Record<symbol, unknown>)[PRUNE_BROKER_FLAG] === true
        ? { SUBSTRAT_DELIVERY_BROKER: env.TEST_DELIVERY_BROKER, SUBSTRAT_DELIVERY_HANDOFF: 'always' as const }
        : {}),
      SUBSTRAT_PURGE_DUE: 'event',
      SWEEPER: env.PURGE_DUE_SWEEPER,
      SUBSTRAT_SCOPE_WORK: scopeWorkRecorder,
      SUBSTRAT_VERTICAL: 'acme',
      SUBSTRAT_SCRIPT_KIND: 'live',
    });
  }
}
/** A scope whose module declares a searchable, so it owns a derived search index (migration-proof.test.ts). */
export const SearchProofScopeDO = defineScopeDO([searchMod], {});
/** The host purge-due.test.ts and the sweeper below share: CP-less, `trashMod` alone. */
export function purgeDueHost(scope: DurableObjectNamespace): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  host.registerModule(trashMod);
  host.registerModule(dueMod);
  return host;
}
export const PurgeDueSweeperDO = defineScopeSweeperDO<PurgeDueEnv>({
  // The pass is driven by the suite; its own alarm never fires within a run.
  intervalMs: 3_600_000,
  host: (env) => purgeDueHost(env.PURGE_DUE_SCOPE),
});

/**
 * K-69 (#3540): the same shape with `SUBSTRAT_CADENCE_DUE=alarm`, so the scope's alarm runs its ordinary
 * schedules too. `scheduleMod`'s two are hourly, `dueMod`'s is due by event; cadence-due.test.ts.
 */
interface CadenceDueEnv {
  CADENCE_DUE_SCOPE: DurableObjectNamespace;
  CADENCE_DUE_SWEEPER: DurableObjectNamespace;
}
const CadenceDueBase = defineScopeDO([scheduleMod, dueMod], {});
export class CadenceDueScopeDO extends CadenceDueBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & CadenceDueEnv) {
    super(ctx, {
      ...env,
      SUBSTRAT_PURGE_DUE: 'event',
      SUBSTRAT_CADENCE_DUE: 'alarm',
      SWEEPER: env.CADENCE_DUE_SWEEPER,
      SUBSTRAT_SCOPE_WORK: scopeWorkRecorder,
      SUBSTRAT_VERTICAL: 'acme',
      SUBSTRAT_SCRIPT_KIND: 'live',
    });
  }
}
/**
 * K-69: the executor `cadenceDueHost` registers on `sched.ticked`, which fails while `failures` is
 * above zero and counts down, and records each event it delivered. Its state is the isolate's, so
 * cadence-due.test.ts sets and reads it. A retry waits a minute, so nothing drains it until the test makes it due.
 */
export const CADENCE_EXECUTOR_TEST = Symbol.for('substrat.test.cadence-executor');
export interface CadenceExecutorTestState {
  failures: number;
  delivered: string[];
}
const cadenceExecutorState = (): CadenceExecutorTestState => {
  const slot = globalThis as unknown as Record<symbol, CadenceExecutorTestState | undefined>;
  return (slot[CADENCE_EXECUTOR_TEST] ??= { failures: 0, delivered: [] });
};
export function cadenceDueHost(scope: DurableObjectNamespace): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  host.registerModule(scheduleMod);
  host.registerModule(dueMod);
  host.registerExecutor('ticked-out', 'sched.ticked', (_admin, event) => {
    const state = cadenceExecutorState();
    if (state.failures > 0) {
      state.failures -= 1;
      throw new Error('the provider is down');
    }
    state.delivered.push(event.id);
  }, { baseDelayMs: 60_000 });
  return host;
}
const CadenceDueSweeperBase = defineScopeSweeperDO<CadenceDueEnv>({
  intervalMs: 3_600_000,
  host: (env) => cadenceDueHost(env.CADENCE_DUE_SCOPE),
});
/** The sweeper reads the switch from the script's env, as the platform binds it. */
export class CadenceDueSweeperDO extends CadenceDueSweeperBase {
  constructor(ctx: DurableObjectState, env: CadenceDueEnv) {
    super(ctx, { ...env, SUBSTRAT_CADENCE_DUE: 'alarm' } as CadenceDueEnv);
  }
}

/**
 * K-69, K-74: `CadenceDueScopeDO` with `SUBSTRAT_EXECUTOR_FIRST_DUE=alarm` beside it, so the alarm takes
 * the executor first attempts an operation's own tail missed, a minute after their event
 * (cadence-due.test.ts). Its own namespace is handed on as `CADENCE_DUE_SCOPE`, so the vertical's own
 * host the suite registers (`cadenceDueHost(e.CADENCE_DUE_SCOPE)`) reaches this class.
 */
export const FIRST_DUE_GRACE_MS = 60_000;
/**
 * K-69: the first-due script's own settings that a test changes without a push, read on every call by
 * the scope and by its net sweeper alike: `firstDue` (`SUBSTRAT_EXECUTOR_FIRST_DUE`, `alarm` unless a test
 * sets `null` to unbind it) and `version` (`SUBSTRAT_VERSION_ID`, as a promote moves it).
 */
export const FIRST_DUE_SCRIPT = Symbol.for('substrat.test.first-due-script');
export const firstDueScript = (): { firstDue?: string | null; version?: string | null } =>
  ((globalThis as Record<symbol, { firstDue?: string | null; version?: string | null }>)[FIRST_DUE_SCRIPT] ??= {});
const firstDueSwitch = (): string | undefined => {
  const value = firstDueScript().firstDue;
  return value === null ? undefined : (value ?? 'alarm');
};
const FirstDueBase = defineScopeDO([scheduleMod, dueMod], {}, { executorFirstAttemptGraceMs: FIRST_DUE_GRACE_MS });
export class FirstDueScopeDO extends FirstDueBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & CadenceDueEnv & { FIRST_DUE_SCOPE: DurableObjectNamespace }) {
    super(ctx, {
      ...env,
      CADENCE_DUE_SCOPE: env.FIRST_DUE_SCOPE,
      SUBSTRAT_PURGE_DUE: 'event',
      SUBSTRAT_CADENCE_DUE: 'alarm',
      get SUBSTRAT_EXECUTOR_FIRST_DUE() {
        return firstDueSwitch();
      },
      get SUBSTRAT_VERSION_ID() {
        return firstDueScript().version ?? undefined;
      },
      SWEEPER: env.CADENCE_DUE_SWEEPER,
      SUBSTRAT_SCOPE_WORK: scopeWorkRecorder,
      SUBSTRAT_VERTICAL: 'acme',
      SUBSTRAT_SCRIPT_KIND: 'live',
    } as ScopeDoEnv);
  }
}

/**
 * K-69: a script that binds no sweeper and none of the due switches, as an app is uploaded once its
 * sweeper is gone: each scope visits itself (self-visit.test.ts). The plain one has an executor and no
 * schedule, so nothing its scope can see of its own says it has recurring work.
 */
const SelfDueBase = defineScopeDO([scheduleMod, dueMod], {}, { executorFirstAttemptGraceMs: FIRST_DUE_GRACE_MS });
const noSweeper = (env: ScopeDoEnv): ScopeDoEnv => ({ ...env, SWEEPER: undefined });
/** Set, the same script binds a sweeper that is retired (`SUBSTRAT_SWEEP_NET=retired`), as a serve of it would. */
export const SELF_DUE_RETIRED = Symbol.for('substrat.test.self-due-retired');
const noSweeperOrRetired = (env: ScopeDoEnv): ScopeDoEnv =>
  (globalThis as Record<symbol, unknown>)[SELF_DUE_RETIRED] === true
    ? ({ ...env, SWEEPER: (env as unknown as CadenceDueEnv).CADENCE_DUE_SWEEPER, SUBSTRAT_SWEEP_NET: 'retired' } as ScopeDoEnv)
    : noSweeper(env);
export class SelfDueScopeDO extends SelfDueBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(ctx, noSweeperOrRetired(env));
  }
}
const SelfDuePlainBase = defineScopeDO([orderedSenderMod], {}, { executorFirstAttemptGraceMs: FIRST_DUE_GRACE_MS });
export class SelfDuePlainScopeDO extends SelfDuePlainBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv) {
    super(ctx, noSweeper(env));
  }
}
export function selfDuePlainHost(scope: DurableObjectNamespace): CloudflareScopeHost {
  const host = new CloudflareScopeHost({ scope });
  host.registerModule(orderedSenderMod);
  host.registerExecutor('placed-out', 'test.order-placed', (_admin, event) => void cadenceExecutorState().delivered.push(event.id), { baseDelayMs: 60_000 });
  return host;
}

/**
 * K-74: a delivery broker whose receiver records what it is given, and which refuses or fails on
 * request (delivery-broker.test.ts). Its state is the isolate's, so the suite reads what the object
 * was given. Every retry is due at once (a backoff of 0): the suite runs passes back to back.
 */
export const DELIVERY_BROKER_TEST = Symbol.for('substrat.test.delivery-broker');
export interface DeliveryBrokerTestState {
  received: BrokerMessage[];
  refusals: number;
  failures: number;
  /** #3484: each batch a refused handoff carried. */
  refused: BrokerMessage[][];
  /** #3484: subject erasures still to refuse. */
  erasureRefusals: number;
  /** While set, the broker answers a read and an erasure as one being moved between its forms does (#3466). */
  moving?: boolean;
  /** #3484: deliveries still to refuse permanently, so each is dead-lettered at once. */
  rejections: number;
  /** Passes still to throw from inside (the broker's clock throws on its next read), so `runPass` fails as a whole. */
  passThrows?: number;
  /** While set, the ids of each batch the broker took, in order: a batch handed off twice is here twice. */
  accepted?: string[][];
}
export const deliveryBrokerTest = (): DeliveryBrokerTestState =>
  ((globalThis as Record<symbol, DeliveryBrokerTestState>)[DELIVERY_BROKER_TEST] ??= {
    received: [],
    refusals: 0,
    failures: 0,
    refused: [],
    erasureRefusals: 0,
    rejections: 0,
  });
const TestDeliveryBrokerBase = defineDeliveryBrokerDO({
  // In order per the sender's key (#3488): the suite's `orderedSenderMod` declares one.
  policy: { backoff: { initialMs: 0 }, jitter: 0, ordered: true },
  // The wall clock, unless the suite asks a pass to throw: then the next read throws, once per ask.
  now: () => {
    const state = deliveryBrokerTest();
    if ((state.passThrows ?? 0) > 0) {
      state.passThrows! -= 1;
      throw new Error('the pass threw');
    }
    return Date.now();
  },
  receiver: () => ({
    async deliver(m) {
      const state = deliveryBrokerTest();
      if (state.failures > 0) {
        state.failures--;
        throw new Error('receiver down');
      }
      if (state.rejections > 0) {
        state.rejections--;
        // Its text echoes the payload, as a receiver's error can.
        throw new DeliveryFailure(`receiver refused ${m.body}`, { permanent: true });
      }
      state.received.push(m);
    },
  }),
});
export class TestDeliveryBrokerDO extends TestDeliveryBrokerBase {
  override async handOff(messages: BrokerMessage[]): Promise<HandOffAnswer> {
    const state = deliveryBrokerTest();
    if (state.refusals > 0) {
      state.refusals--;
      state.refused.push([...messages]);
      throw new Error('broker unreachable');
    }
    const answer = await super.handOff(messages);
    state.accepted?.push(messages.map((m) => m.id));
    return answer;
  }
  override async eraseSubject(target: BrokerErasureTarget): Promise<BrokerErasure> {
    const state = deliveryBrokerTest();
    if (state.moving) throw new BrokerMoving();
    if (state.erasureRefusals > 0) {
      state.erasureRefusals--;
      throw new Error('broker unreachable');
    }
    return super.eraseSubject(target);
  }
  override async deadLetters(...args: Parameters<DeliveryBrokerDeadLetterRpc['deadLetters']>): ReturnType<DeliveryBrokerDeadLetterRpc['deadLetters']> {
    if (deliveryBrokerTest().moving) throw new BrokerMoving();
    return super.deadLetters(...args);
  }
  /** A handoff straight to this broker, past the refusals: one the scope read earlier, arriving late. */
  async lateHandOff(messages: BrokerMessage[]): Promise<HandOffAnswer> {
    return super.handOff(messages);
  }
  /**
   * The suite drives each delivery pass itself (`drive`). With every attempt due at once, the
   * runtime's own alarm would fire in the background and race the suite's reads, so it does nothing.
   */
  override async alarm(): Promise<void> {}
  async drive(info?: AlarmInvocationInfo): Promise<void> {
    await super.alarm(info);
  }
}
/** A broker with no receiver, as A1 ships it: it holds what it accepts. */
export const HoldingDeliveryBrokerDO = defineDeliveryBrokerDO();

/**
 * K-74 (A4): a broker with the policy suite's receivers and timing (delivery-policy.test.ts), on a
 * clock the suite moves. The receivers call the suite's `deliver`, held in the isolate's state.
 */
export const DELIVERY_POLICY_TEST = Symbol.for('substrat.test.delivery-policy');
export interface DeliveryPolicyTestState {
  now: number;
  deliver: PolicySuiteDeliver;
}
export const deliveryPolicyTest = (): DeliveryPolicyTestState =>
  ((globalThis as Record<symbol, DeliveryPolicyTestState>)[DELIVERY_POLICY_TEST] ??= {
    now: Date.parse('2026-11-28T10:00:00Z'),
    deliver: async () => {},
  });
const PolicyDeliveryBrokerBase = defineDeliveryBrokerDO({
  now: () => deliveryPolicyTest().now,
  timing: POLICY_SUITE_TIMING,
  subscriptions: POLICY_SUITE_SUBSCRIPTIONS.map((s) => ({
    ...s,
    receiver: () => ({ deliver: (m: BrokerMessage) => deliveryPolicyTest().deliver(s.name, m) }),
  })),
});
export class PolicyDeliveryBrokerDO extends PolicyDeliveryBrokerBase {
  /** The suite drives each pass (`drive`); an alarm armed on the suite's clock would race it. */
  override async alarm(): Promise<void> {}
  async drive(): Promise<DeliveryPass> {
    // `runPass` is protected, which the class type `defineDeliveryBrokerDO` returns cannot carry.
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
/**
 * K-74 (#3469): two brokers with a relay, the sending app's and the receiving app's, over the shared
 * suite's router (`createRelayTestNetwork`), held in the isolate's state with its clock. The router
 * reaches each broker by its binding, a fresh stub per call: a stub belongs to the request that made it.
 */
export const BROKER_RELAY_TEST = Symbol.for('substrat.test.broker-relay');
export const brokerRelayTest = (): RelayTestNetwork =>
  ((globalThis as Record<symbol, RelayTestNetwork>)[BROKER_RELAY_TEST] ??= createRelayTestNetwork());
interface RelayBrokerEnv {
  RELAY_SENDER_BROKER: DurableObjectNamespace;
  RELAY_RECEIVER_BROKER: DurableObjectNamespace;
}
/** The relay broker of `app` in the suite's tenant, as the router addresses it. */
export const relayBrokerStub = (ns: DurableObjectNamespace, app: string): DeliveryBrokerRelayRpc & DeliveryBrokerRpc =>
  ns.get(ns.idFromName(brokerName(brokerRelayTest().tenantId, app))) as unknown as DeliveryBrokerRelayRpc & DeliveryBrokerRpc;
const relayBrokerOf = (app: string) =>
  defineDeliveryBrokerDO<RelayBrokerEnv>({
    now: () => brokerRelayTest().now,
    relay: (env) => {
      const net = brokerRelayTest();
      net.attach(RELAY_SENDER, (e) => relayBrokerStub(env.RELAY_SENDER_BROKER, RELAY_SENDER).acceptRelayed(e));
      net.attach(RELAY_RECEIVER, (e) => relayBrokerStub(env.RELAY_RECEIVER_BROKER, RELAY_RECEIVER).acceptRelayed(e));
      net.attach(RELAY_UNBROKERED, null);
      // Every retry due at once: the suite runs passes back to back, on its own clock.
      return { ...net.seamsFor(app), retryMs: [0], policy: { backoff: { initialMs: 0 }, jitter: 0 }, importPolicy: { backoff: { initialMs: 0 }, jitter: 0 } };
    },
  });
const RelaySenderBrokerBase = relayBrokerOf(RELAY_SENDER);
const RelayReceiverBrokerBase = relayBrokerOf(RELAY_RECEIVER);
export class RelaySenderBrokerDO extends RelaySenderBrokerBase {
  /** The suite drives each pass (`drive`); an alarm armed on the suite's clock would race it. */
  override async alarm(): Promise<void> {}
  async drive(): Promise<DeliveryPass> {
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
export class RelayReceiverBrokerDO extends RelayReceiverBrokerBase {
  override async alarm(): Promise<void> {}
  async drive(): Promise<DeliveryPass> {
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
/**
 * #3492: the same two brokers over REAL scopes. The relay verticals' scope classes, on a directory
 * of their own, and two brokers whose relay ends are `relayScopeEnds` over a host of their own app,
 * built from this script's env as an app's broker builds its host: the sender's exports and resume
 * target, the receiver's pushed import. The router between them is a second network on the isolate.
 */
export class RelayControlPlaneDO extends ControlPlaneDO {}
export const RelaySenderScopeDO = onDirectory(defineScopeDO([relaySenderMod], {}), 'RELAY_CONTROL_PLANE');
export const RelayReceiverScopeDO = onDirectory(defineScopeDO([relayReceiverMod], {}), 'RELAY_CONTROL_PLANE');
export const BROKER_RELAY_SCOPES_TEST = Symbol.for('substrat.test.broker-relay-scopes');
export const brokerRelayScopesTest = (): RelayTestNetwork =>
  ((globalThis as Record<symbol, RelayTestNetwork>)[BROKER_RELAY_SCOPES_TEST] ??= createRelayTestNetwork());
interface RelayScopesEnv {
  REAL_RELAY_SENDER_BROKER: DurableObjectNamespace;
  REAL_RELAY_RECEIVER_BROKER: DurableObjectNamespace;
  RELAY_SENDER_SCOPE: DurableObjectNamespace;
  RELAY_RECEIVER_SCOPE: DurableObjectNamespace;
  RELAY_CONTROL_PLANE: DurableObjectNamespace;
}
/** The host an app's broker reaches its own scopes through: one module, that app's. */
export const relayAppHost = (env: RelayScopesEnv, app: string): CloudflareScopeHost => {
  const host = new CloudflareScopeHost({
    scope: app === RELAY_SENDER ? env.RELAY_SENDER_SCOPE : env.RELAY_RECEIVER_SCOPE,
    controlPlane: env.RELAY_CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  host.registerModule(app === RELAY_SENDER ? relaySenderMod : relayReceiverMod);
  return host;
};
const realRelayBrokerOf = (app: string) =>
  defineDeliveryBrokerDO<RelayScopesEnv>({
    now: () => brokerRelayScopesTest().now,
    relay: (env) => {
      const net = brokerRelayScopesTest();
      net.attach(RELAY_SENDER, (e) => relayBrokerStubIn(net, env.REAL_RELAY_SENDER_BROKER, RELAY_SENDER).acceptRelayed(e));
      net.attach(RELAY_RECEIVER, (e) => relayBrokerStubIn(net, env.REAL_RELAY_RECEIVER_BROKER, RELAY_RECEIVER).acceptRelayed(e));
      net.attach(RELAY_UNBROKERED, null);
      // The receiving app's host code takes a request and answers it later, as the suite does.
      net.useEnds(app, relayScopeEnds(relayAppHost(env, app).relayScopeDoors(app === RELAY_RECEIVER ? async () => {} : undefined)));
      return { ...net.seamsFor(app), retryMs: [0], policy: { backoff: { initialMs: 0 }, jitter: 0 }, importPolicy: { backoff: { initialMs: 0 }, jitter: 0 } };
    },
  });
/** The broker of `app` in `net`'s tenant. */
export const relayBrokerStubIn = (net: RelayTestNetwork, ns: DurableObjectNamespace, app: string): DeliveryBrokerRelayRpc & DeliveryBrokerRpc =>
  ns.get(ns.idFromName(brokerName(net.tenantId, app))) as unknown as DeliveryBrokerRelayRpc & DeliveryBrokerRpc;
const RealRelaySenderBrokerBase = realRelayBrokerOf(RELAY_SENDER);
const RealRelayReceiverBrokerBase = realRelayBrokerOf(RELAY_RECEIVER);
export class RealRelaySenderBrokerDO extends RealRelaySenderBrokerBase {
  override async alarm(): Promise<void> {}
  async drive(): Promise<DeliveryPass> {
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
export class RealRelayReceiverBrokerDO extends RealRelayReceiverBrokerBase {
  override async alarm(): Promise<void> {}
  async drive(): Promise<DeliveryPass> {
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
/** The app slug the broker scopes hand off under. */
export const DELIVERY_BROKER_APP = 'broker-vertical';
/** A plain write as an app makes one: a row in an indexed table of its own, and one event. */
const noteOps: typeof contractTestBareOps = {
  'note/init': ((ctx) => {
    ctx.sql.exec('CREATE TABLE note (id TEXT PRIMARY KEY, list TEXT NOT NULL)');
    ctx.sql.exec('CREATE INDEX note_list ON note (list)');
  }) as (typeof contractTestBareOps)[string],
  'note/add': ((ctx, input: { id: string }) => {
    ctx.sql.exec('INSERT INTO note (id, list) VALUES (?, ?)', [input.id, 'l1']);
    ctx.emit({ type: 'note.added', schemaVersion: 1, entity: { entityType: 'note', entityId: input.id }, piiClass: 'none', payload: { id: input.id } });
  }) as (typeof contractTestBareOps)[string],
  'note/list': ((ctx) => ctx.sql.query('SELECT id FROM note ORDER BY id LIMIT 20')) as (typeof contractTestBareOps)[string],
};
const BrokerScopeBase = defineScopeDO([orderedSenderMod], { ...contractTestBareOps, ...noteOps });
/** Scopes with the broker bound, as an app's script binds `SUBSTRAT_DELIVERY_BROKER`. */
export class BrokerScopeDO extends BrokerScopeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & { TEST_DELIVERY_BROKER: DurableObjectNamespace; HOLDING_DELIVERY_BROKER: DurableObjectNamespace }) {
    super(ctx, { ...env, SUBSTRAT_DELIVERY_BROKER: env.TEST_DELIVERY_BROKER, SUBSTRAT_DELIVERY_HANDOFF: 'always', SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP });
  }
}
/** …and scopes over the holding broker. */
export class HoldingBrokerScopeDO extends BrokerScopeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & { TEST_DELIVERY_BROKER: DurableObjectNamespace; HOLDING_DELIVERY_BROKER: DurableObjectNamespace }) {
    super(ctx, { ...env, SUBSTRAT_DELIVERY_BROKER: env.HOLDING_DELIVERY_BROKER, SUBSTRAT_DELIVERY_HANDOFF: 'always', SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP });
  }
}
/**
 * #3474: a broker and its scopes with `SUBSTRAT_BROKER_TELEMETRY` bound to a recorder, and the broker
 * with `SUBSTRAT_BROKER_LAKE` bound to one too (`lake`, what its counts shipped), and #3472's
 * `SUBSTRAT_BROKER_DELIVERY_LAKE` to a third (`deliveryLake`, its delivery events; `deliveryLakeFailures`
 * sends to refuse first) (delivery-broker-telemetry.test.ts). Its own state, so the handoff suite's counts are untouched.
 */
export const BROKER_TELEMETRY_TEST = Symbol.for('substrat.test.broker-telemetry');
export interface BrokerTelemetryTestState extends DeliveryBrokerTestState {
  written: { indexes: string[]; blobs: string[]; doubles: number[] }[];
  lake: object[];
  deliveryLake: object[];
  deliveryLakeFailures: number;
}
export const brokerTelemetryTest = (): BrokerTelemetryTestState =>
  ((globalThis as Record<symbol, BrokerTelemetryTestState>)[BROKER_TELEMETRY_TEST] ??= {
    received: [],
    refusals: 0,
    failures: 0,
    refused: [],
    erasureRefusals: 0,
    rejections: 0,
    written: [],
    lake: [],
    deliveryLake: [],
    deliveryLakeFailures: 0,
  });
const brokerTelemetryRecorder = {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void {
    brokerTelemetryTest().written.push({ indexes: point.indexes ?? [], blobs: point.blobs ?? [], doubles: point.doubles ?? [] });
  },
};
const TelemetryDeliveryBrokerBase = defineDeliveryBrokerDO({
  policy: { backoff: { initialMs: 0 }, jitter: 0 },
  receiver: () => ({
    async deliver(m) {
      const state = brokerTelemetryTest();
      if (state.failures > 0) {
        state.failures--;
        throw new Error('receiver down');
      }
      state.received.push(m);
    },
  }),
});
const brokerLakeRecorder = {
  async send(records: object[]): Promise<void> {
    brokerTelemetryTest().lake.push(...records);
  },
};
const brokerDeliveryLakeRecorder = {
  async send(records: object[]): Promise<void> {
    const state = brokerTelemetryTest();
    if (state.deliveryLakeFailures > 0) {
      state.deliveryLakeFailures--;
      throw new Error('stream down');
    }
    state.deliveryLake.push(...records);
  },
};
export class TelemetryDeliveryBrokerDO extends TelemetryDeliveryBrokerBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, {
      ...env,
      SUBSTRAT_BROKER_TELEMETRY: brokerTelemetryRecorder,
      SUBSTRAT_BROKER_LAKE: brokerLakeRecorder,
      SUBSTRAT_BROKER_DELIVERY_LAKE: brokerDeliveryLakeRecorder,
    });
  }
  override async handOff(messages: BrokerMessage[]): Promise<HandOffAnswer> {
    const state = brokerTelemetryTest();
    if (state.refusals > 0) {
      state.refusals--;
      throw new Error('broker unreachable');
    }
    return super.handOff(messages);
  }
  /** Driven by the suite (`drive`), as `TestDeliveryBrokerDO` is. */
  override async alarm(): Promise<void> {}
  async drive(info?: AlarmInvocationInfo): Promise<void> {
    await super.alarm(info);
  }
}
export class TelemetryBrokerScopeDO extends BrokerScopeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & { TELEMETRY_DELIVERY_BROKER: DurableObjectNamespace }) {
    super(ctx, {
      ...env,
      SUBSTRAT_DELIVERY_BROKER: env.TELEMETRY_DELIVERY_BROKER,
      SUBSTRAT_DELIVERY_HANDOFF: 'always',
      SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP,
      SUBSTRAT_BROKER_TELEMETRY: brokerTelemetryRecorder,
    });
  }
}
/**
 * #3472 after #3830: the delivery-events pipeline as an uploaded app's broker runs it
 * (delivery-lake-pipeline.test.ts). Its env is the script the uploader built for the broker's app
 * (`scripts`, keyed by registry app id), each `pipelines` binding standing in for the stream it names,
 * so the broker finds its lake the production way (`brokerDeliveryLakeStream`, then
 * `pipelineBrokerDeliveryEventSink`), or finds none. One receiver over a short policy and pause, on the
 * suite's clock (`now`).
 */
export const DELIVERY_LAKE_PIPELINE_TEST = Symbol.for('substrat.test.delivery-lake-pipeline');
export interface DeliveryLakePipelineTestState {
  now: number;
  /** The bindings the uploader gave each app's script, by registry app id. */
  scripts: Map<string, { type: string; name: string }[]>;
  /** The receiver's next answers: a status to fail with, first in first out. Empty: it takes the message. */
  failures: number[];
  received: string[];
  /** What the stream took, the sends made, and how many to refuse first. */
  stream: Record<string, unknown>[];
  sends: number;
  refusals: number;
}
export const deliveryLakePipelineTest = (): DeliveryLakePipelineTestState =>
  ((globalThis as Record<symbol, DeliveryLakePipelineTestState>)[DELIVERY_LAKE_PIPELINE_TEST] ??= {
    now: 0, scripts: new Map(), failures: [], received: [], stream: [], sends: 0, refusals: 0,
  });
const deliveryLakePipelineStream = {
  async send(records: object[]): Promise<void> {
    const state = deliveryLakePipelineTest();
    state.sends++;
    if (state.refusals > 0) {
      state.refusals--;
      throw new Error('stream down');
    }
    state.stream.push(...(records as Record<string, unknown>[]));
  },
};
const DeliveryLakePipelineBrokerBase = defineDeliveryBrokerDO({
  now: () => deliveryLakePipelineTest().now,
  random: () => 0,
  policy: { attempts: 3, backoff: { initialMs: 1_000 }, jitter: 0 },
  timing: { pauseAfterFailures: 2, pauseMs: 10_000, deadLetterRetentionMs: 60_000 },
  receiver: () => ({
    async deliver(m) {
      const state = deliveryLakePipelineTest();
      const status = state.failures.shift();
      if (status !== undefined) throw new DeliveryFailure('receiver down', { status });
      state.received.push(m.id);
    },
  }),
});
export class DeliveryLakePipelineBrokerDO extends DeliveryLakePipelineBrokerBase {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    const script = deliveryLakePipelineTest().scripts.get(brokerIdsOf(ctx.id.name).app) ?? [];
    const streams = script.filter((b) => b.type === 'pipelines').map((b) => [b.name, deliveryLakePipelineStream]);
    super(ctx, { ...env, ...Object.fromEntries(streams) });
  }
  /** Driven by the suite (`drive`) on its own clock; an alarm on the wall clock would race it. */
  override async alarm(): Promise<void> {}
  /** The alarm firing: cleared, as workerd clears it before the handler, so the pass arms what it leaves. */
  async drive(): Promise<DeliveryPass> {
    await this.ctx.storage.deleteAlarm();
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
/** …and scopes with no broker bound: the switch off. */
export const UnbrokeredScopeDO = defineScopeDO([], contractTestBareOps);
/**
 * #3471 (A5): the platform's broker wiring (`definePlatformDeliveryBrokerDO`) — the live receiver
 * reading the scope's state, and the lake receiver — and its scopes, which hand off by mode.
 * The live receiver's ask of the control plane is recorded (`brokerShadowTest().asks`) and answered
 * by the suite after the pass: workerd refuses I/O made inside one object on another's behalf, and
 * the suite's drain reaches the scopes. The real ask and its answer are the supplied class's test.
 */
export const BROKER_SHADOW_TEST = Symbol.for('substrat.test.broker-shadow');
export interface BrokerShadowTestState {
  asks: Parameters<DriveHandler>[0][];
  /**
   * A6 (#3472): the lake receiver's asks and how each was answered. The answer is the suite's own
   * decision, made with no I/O (`LakeShipHandler.answer`); the ship it implies runs after the pass.
   */
  lakeAsks: { ask: LakeShipAsk; answer: LakeShipAnswer }[];
  lakeAnswer: (ask: LakeShipAsk) => LakeShipAnswer;
  /**
   * D-90 (§5): the platform's delivery of one queued peer call, the suite's own, made with no I/O
   * (`PeerDeliverHandler`). Unset: the platform will not deliver it here, and the live receiver takes it.
   */
  peer?: PeerDeliverHandler;
}
export const brokerShadowTest = (): BrokerShadowTestState =>
  ((globalThis as Record<symbol, BrokerShadowTestState>)[BROKER_SHADOW_TEST] ??= { asks: [], lakeAsks: [], lakeAnswer: () => 'not-owned' });
type ShadowBrokerEnv = PlatformBrokerEnv & { SHADOW_BROKER_SCOPE: DurableObjectNamespace };
const ShadowDeliveryBrokerBase = definePlatformDeliveryBrokerDO<ShadowBrokerEnv>({
  settleWaitsMs: [0],
  drive: async (_env, m) => {
    brokerShadowTest().asks.push({ tenantId: m.tenantId, scopeId: m.scopeId, intentId: m.id });
    return 'driven';
  },
  lakeSettleWaitsMs: [0],
  ship: async (_env, m) => {
    const state = brokerShadowTest();
    const ask = { tenantId: m.tenantId, scopeId: m.scopeId, eventId: m.id };
    const answer = state.lakeAnswer(ask);
    state.lakeAsks.push({ ask, answer });
    return answer;
  },
  peerDeliver: async (_env, m, request) => {
    const handler = brokerShadowTest().peer;
    return handler ? handler({ tenantId: m.tenantId, scopeId: m.scopeId, request }) : { owned: false };
  },
});
export class ShadowDeliveryBrokerDO extends ShadowDeliveryBrokerBase {
  constructor(ctx: DurableObjectState, env: ShadowBrokerEnv) {
    super(ctx, { ...env, SCOPE: env.SHADOW_BROKER_SCOPE });
  }
  /** The suite drives each pass (`drive`); an alarm armed by a handoff would race it. */
  override async alarm(): Promise<void> {}
  /** One delivery pass, driven by the suite. */
  async drive(): Promise<DeliveryPass> {
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
/**
 * #3491: the platform's broker with the relay's hosted transport bound, as the uploader binds it
 * (`SUBSTRAT_BROKER_RELAY`), over a stand-in for the router's `SupervisorRelayCalls` that records each
 * call and answers what the suite says (`supervisorRelaySendTest().answer`). The relay's scope ends
 * are the host over the shadow suite's scopes, with the module its scopes run.
 */
export const SUPERVISOR_RELAY_SEND_TEST = Symbol.for('substrat.test.supervisor-relay-send');
export interface SupervisorRelaySendState {
  calls: { method: 'relay' | 'subscribers'; sender: unknown; argument: unknown }[];
  answer: (method: 'relay' | 'subscribers') => unknown;
}
export const supervisorRelaySendTest = (): SupervisorRelaySendState =>
  ((globalThis as Record<symbol, SupervisorRelaySendState>)[SUPERVISOR_RELAY_SEND_TEST] ??= { calls: [], answer: () => undefined });
const recordingRelayBinding: SupervisorRelayBinding = {
  relay: async (sender, handoff) => {
    supervisorRelaySendTest().calls.push({ method: 'relay', sender, argument: handoff });
    return supervisorRelaySendTest().answer('relay');
  },
  subscribers: async (sender, query) => {
    supervisorRelaySendTest().calls.push({ method: 'subscribers', sender, argument: query });
    return supervisorRelaySendTest().answer('subscribers');
  },
};
const RelayBoundBrokerBase = definePlatformDeliveryBrokerDO<ShadowBrokerEnv>({ relayHost: { modules: [orderedSenderMod] } });
export class RelayBoundBrokerDO extends RelayBoundBrokerBase {
  constructor(ctx: DurableObjectState, env: ShadowBrokerEnv) {
    super(ctx, { ...env, SCOPE: env.SHADOW_BROKER_SCOPE, SUBSTRAT_BROKER_RELAY: recordingRelayBinding });
  }
  /** The suite drives each pass (`drive`). */
  override async alarm(): Promise<void> {}
  async drive(): Promise<DeliveryPass> {
    return (this as unknown as { runPass(): Promise<DeliveryPass> }).runPass();
  }
}
export class ShadowBrokerScopeDO extends BrokerScopeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & { SHADOW_DELIVERY_BROKER: DurableObjectNamespace }) {
    // B18: the intent-caps switch, for the suite's lifted and kept caps; on this class alone.
    super(ctx, { ...env, SUBSTRAT_DELIVERY_BROKER: env.SHADOW_DELIVERY_BROKER, SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP, SUBSTRAT_INTENT_CAPS: 'broker' });
  }
}

/**
 * #3704: scopes handing off to the same broker whose version a test moves, as `WAKE_VERSION` does
 * for reconcile-on-wake.test.ts, so a promote's on-wake reconcile ask meets a tenant in shadow. Over
 * a module with migrations: a scope that has applied none reads every wake as its provision, and
 * asks for nothing.
 */
export const SHADOW_WAKE_VERSION = Symbol.for('substrat.test.shadow-wake-version');
const ShadowWakeBase = defineScopeDO([listMod], {});
export class ShadowWakeScopeDO extends ShadowWakeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & { SHADOW_DELIVERY_BROKER: DurableObjectNamespace }) {
    super(
      ctx,
      Object.defineProperty({ ...env, SUBSTRAT_DELIVERY_BROKER: env.SHADOW_DELIVERY_BROKER, SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP }, 'SUBSTRAT_VERSION_ID', {
        enumerable: true,
        get: () => (globalThis as Record<symbol, string | undefined>)[SHADOW_WAKE_VERSION],
      }),
    );
  }
}

/**
 * Two deployed scripts of one app, for moving a scope between them (moved-scope-reconcile.test.ts): the
 * schedules on the scope's own alarm, the wake's ask of the control plane (recorded, answered `live`) and a
 * delivery broker, as a hosted script has them. The classes are identical, as `PreviewV1ScopeDO`'s are.
 */
export const MOVED_ASKS = Symbol.for('substrat.test.moved-asks');
export const movedAsks = (): { scopeId: string }[] => ((globalThis as Record<symbol, { scopeId: string }[]>)[MOVED_ASKS] ??= []);
type MovedEnv = ScopeDoEnv & CadenceDueEnv & { MOVED_FROM_SCOPE: DurableObjectNamespace; MOVED_TO_SCOPE: DurableObjectNamespace; SHADOW_DELIVERY_BROKER: DurableObjectNamespace };
const movedScriptEnv = (env: MovedEnv, own: DurableObjectNamespace) => ({
  ...env,
  CADENCE_DUE_SCOPE: own,
  SUBSTRAT_PURGE_DUE: 'event',
  SUBSTRAT_CADENCE_DUE: 'alarm',
  SUBSTRAT_EXECUTOR_FIRST_DUE: 'alarm',
  SWEEPER: env.CADENCE_DUE_SWEEPER,
  SUBSTRAT_DELIVERY_BROKER: env.SHADOW_DELIVERY_BROKER,
  SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP,
  [SCOPE_PROMPTS_BINDING]: {
    fetch: async (_url: string, init: { body: string }) => {
      movedAsks().push(JSON.parse(init.body) as { scopeId: string });
      return Response.json({ wake: { platformRequests: 'scope', events: 'scope', broker: 'live' } });
    },
  },
}) as unknown as ScopeDoEnv;
const MovedBase = defineScopeDO([scheduleMod, dueMod], {});
export class MovedFromScopeDO extends MovedBase {
  constructor(ctx: DurableObjectState, env: MovedEnv) {
    super(ctx, movedScriptEnv(env, env.MOVED_FROM_SCOPE));
  }
}
export class MovedToScopeDO extends MovedBase {
  constructor(ctx: DurableObjectState, env: MovedEnv) {
    super(ctx, movedScriptEnv(env, env.MOVED_TO_SCOPE));
  }
}

/**
 * #3471 (A5): the class the uploader supplies, forwarding to the broker this bundle's `defineScopeDO`
 * registered. Its control plane is an origin the suite answers itself (`fetch` is spied on), so
 * the live receiver's real ask is what a test sees.
 */
export const SUPPLIED_CONTROL_PLANE_URL = 'https://control-plane.supplied-broker.test';
export class SuppliedDeliveryBrokerDO extends SubstratDeliveryBrokerDO {
  constructor(ctx: DurableObjectState, env: { SUPPLIED_BROKER_SCOPE: DurableObjectNamespace }) {
    super(ctx, { ...env, SCOPE: env.SUPPLIED_BROKER_SCOPE, CONTROL_PLANE_URL: SUPPLIED_CONTROL_PLANE_URL, PLATFORM_SECRET: 'supplied-broker-secret' });
  }
  /** The suite runs the forwarded alarm itself (`drive`); one armed by a handoff would race it. */
  override async alarm(): Promise<void> {}
  async drive(info?: AlarmInvocationInfo): Promise<void> {
    await super.alarm(info);
  }
}
export class SuppliedBrokerScopeDO extends BrokerScopeBase {
  constructor(ctx: DurableObjectState, env: ScopeDoEnv & { SUPPLIED_DELIVERY_BROKER: DurableObjectNamespace }) {
    super(ctx, {
      ...env,
      SUBSTRAT_DELIVERY_BROKER: env.SUPPLIED_DELIVERY_BROKER,
      SUBSTRAT_VERTICAL: DELIVERY_BROKER_APP,
      CONTROL_PLANE_URL: SUPPLIED_CONTROL_PLANE_URL,
      PLATFORM_SECRET: 'supplied-broker-secret',
    });
  }
}


/**
 * D-83: `ScopeDO` again, under a namespace of its own: the next version's script a named environment's
 * data is carried to (environment-peer-cap.test.ts). Two bindings to one class share one namespace.
 */
export const CarriedScopeDO = defineScopeDO(contractTestModules, contractTestBareOps, {
  permissions: { modules: contractTestModules, stores: STORE_PROOF_TEST_KEYS },
  personProfiles: (_env, at) => contractPersonProfiles(at),
});
export const NarrowedPeerScopeDO = defineScopeDO([peerModNarrowed], {});
export const RemovedPeerScopeDO = defineScopeDO([peerModWithoutCaller], {});

export { ControlPlaneDO };
/** #3466: the directory behind its written RPC surface — listed-control-plane.test.ts. */
export { ListedControlPlaneDO } from '../src/control-plane-object.js';
// K-68 (directory split), step 3a.
export { DirectoryRegistryDO, TenantDirectoryDO } from '../src/directory-objects.js';
export { AppInstallIndexDO } from '../src/app-install-index.js';

/**
 * The rows each method of the control plane's own objects reads and writes — platform-object-work.test.ts.
 * Hosted, the dataset is the `PLATFORM_OBJECT_WORK` binding; here each class is handed a recorder whose points
 * the test reads through `PLATFORM_OBJECT_POINTS`, and that refuses every write while `PLATFORM_OBJECT_REFUSES` is set.
 * `UnboundProbeDO` is the probe with no dataset.
 */
export const PLATFORM_OBJECT_POINTS = Symbol.for('substrat.test.platform-object-points');
export const PLATFORM_OBJECT_REFUSES = Symbol.for('substrat.test.platform-object-refuses');
const platformObjectRecorder = {
  writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void {
    const g = globalThis as unknown as Record<symbol, unknown>;
    if (g[PLATFORM_OBJECT_REFUSES]) throw new Error('Analytics Engine refused the point');
    ((g[PLATFORM_OBJECT_POINTS] ??= []) as unknown[]).push(point);
  },
};
const withPlatformRecorder = (env: unknown) => ({ ...(env as object), PLATFORM_OBJECT_WORK: platformObjectRecorder });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A delivery broker whose script binds the scope-work dataset, as an app's does — broker-object-work.test.ts. */
export class MeteredBrokerDO extends defineDeliveryBrokerDO({ receiver: () => ({ async deliver() {} }) }) {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, { ...(env as object), SUBSTRAT_SCOPE_WORK: platformObjectRecorder } as never);
  }
  /** The delivery pass the alarm would run, driven by the suite. */
  async drive(): Promise<void> {
    await this.alarm();
  }
}
class ProbeBase extends DurableObject {
  protected objectWork: PlatformObjectWork | undefined;
  protected table(): SqlStorage {
    const sql = this.objectWork?.sql ?? this.ctx.storage.sql;
    sql.exec('CREATE TABLE IF NOT EXISTS probe (n INTEGER)');
    return sql;
  }
  write(rows: number): string {
    const sql = this.table();
    for (let i = 0; i < rows; i++) sql.exec('INSERT INTO probe (n) VALUES (?)', i);
    return 'written';
  }
  idle(): number {
    return this.table().exec('SELECT n FROM probe LIMIT 0').toArray().length;
  }
  async keyValue(): Promise<number> {
    await this.ctx.storage.put('a', 1);
    await this.ctx.storage.put({ b: 2, c: 3 });
    await this.ctx.storage.get('a');
    const listed = await this.ctx.storage.list();
    await this.ctx.storage.delete(['a', 'b']);
    return listed.size;
  }
  async slowWrite(): Promise<void> {
    const sql = this.table();
    for (let i = 0; i < 3; i++) sql.exec('INSERT INTO probe (n) VALUES (?)', i);
    await sleep(20);
    for (let i = 0; i < 2; i++) sql.exec('INSERT INTO probe (n) VALUES (?)', i);
  }
  async quickWrite(): Promise<void> {
    await sleep(5);
    this.table().exec('INSERT INTO probe (n) VALUES (1)');
  }
}
export class MeterProbeDO extends ProbeBase {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.objectWork = platformObjectWork(ctx, withPlatformRecorder(env), 'MeterProbeDO');
    // A synchronous start, then an asynchronous one after it, as the directory objects' and the control plane's have.
    this.table();
    void ctx.blockConcurrencyWhile(async () => {
      await sleep(5);
      this.table().exec('INSERT INTO probe (n) VALUES (99)');
    });
  }
}
meterPlatformEntries(MeterProbeDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);
export class UnboundProbeDO extends ProbeBase {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env as never);
    this.objectWork = platformObjectWork(ctx, env, 'UnboundProbeDO');
  }
}
meterPlatformEntries(UnboundProbeDO, (self) => (self as { objectWork?: PlatformObjectWork }).objectWork);
export class MeteredRegistryDO extends DirectoryRegistryDO {
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, withPlatformRecorder(env));
  }
}
export class MeteredControlPlaneDO extends ControlPlaneDO {
  constructor(ctx: DurableObjectState, env: unknown) {
    // A short access-pair window (platform-access-pairs.test.ts); production's is a minute.
    super(ctx, { ...withPlatformRecorder(env), PLATFORM_ACCESS_PAIRS_WINDOW_MS: '40' });
  }
}

/**
 * #1899: a directory per harness that counts. Two bindings to ONE class share one namespace,
 * and every host addresses the directory as `idFromName('control-plane')`, so every binding to
 * `ControlPlaneDO` reached the same object: one file's tenants, scopes, schedules and access
 * rows were in every other file's counts. A class of its own is a namespace of its own — the
 * reason `PreviewV1ScopeDO`…`V3` exist. The classes are identical, and that is the point.
 *
 * A directory of its own is half of it: the harness's scopes read it too, through a scope
 * class built with `onDirectory` above.
 */
export class SweepControlPlaneDO extends ControlPlaneDO {}
export class VeControlPlaneDO extends ControlPlaneDO {}
export class PcControlPlaneDO extends ControlPlaneDO {}
export class SchedControlPlaneDO extends ControlPlaneDO {}
/**
 * #3395: the one directory with the routing read model on. Its KV namespace is bound as
 * `TEST_ROUTES` and handed over as `ROUTES` here, so no other suite's directory publishes.
 */
export class RoutesControlPlaneDO extends ControlPlaneDO {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, { ...env, ROUTES: env['TEST_ROUTES'] });
  }
}
/** K-68 step 3b: the one directory with the dual-write to the split's objects switched on. */
export class MirrorControlPlaneDO extends ControlPlaneDO {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, { ...env, DIRECTORY_MIRROR: 'all' });
  }
}
/**
 * K-68 steps 3c to 3e: the one directory with the dual-write, its backfill (removing what the directory
 * no longer holds, `DIRECTORY_REFILL_REMOVE`), the comparison AND the
 * cut-over on (inert until a suite flips a tenant, directory-cutover.test.ts),
 * with pages of two rows, a few pages a pass and no pause, so a suite sees a fill or a comparison
 * span pages, tables and passes. The backfill's retry and the comparison's interval are an hour, so a
 * refused owner waits it out, and a finished comparison is not run again, inside a test.
 */
export class BackfillControlPlaneDO extends ControlPlaneDO {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, { ...env, DIRECTORY_MIRROR: 'all', DIRECTORY_BACKFILL: 'all', DIRECTORY_REFILL_REMOVE: 'on', DIRECTORY_VERIFY: 'on', DIRECTORY_CUTOVER: 'on' });
  }
  protected override directoryBackfillLimits() {
    return { pageRows: 2, pagesPerPass: 3, pauseMs: 0, retryMs: 60_000 };
  }
  protected override directoryVerifyLimits() {
    return { pageRows: 2, pagesPerPass: 5, pauseMs: 0, intervalMs: 3_600_000 };
  }
  /** The route read's wait for a tenant object, short so a fallback is seen at once; two comparisons at once. */
  protected override routeReadLimits() {
    return { timeoutMs: 200, comparesInFlight: 2 };
  }
}
/** K-68 step 3e: the backfill directory above, with the registry deciding each flip (directory-cutover-authority.test.ts). */
export class RegistryCutoverControlPlaneDO extends BackfillControlPlaneDO {
  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, { ...env, DIRECTORY_CUTOVER_AUTHORITY: 'registry' });
  }
}

// -- the platform-sweep trigger (platform-sweeper.test.ts) --------------------

interface SweeperEnv {
  // The sweeper tests' OWN namespaces, each its own class (#1899) — see the
  // wrangler.jsonc comment for why they are split.
  SWEEP_SCOPE: DurableObjectNamespace;
  SWEEP_CONTROL_PLANE: DurableObjectNamespace;
}

/** The actor the scheduled pass runs as (a machine pass, not staff). */
const SWEEP_ACTOR = platformActorId.parse('01JZ0000000000000000SWEEP1');

/** Egress stub — no sweeper below ever performs real I/O. */
const noFetch: FetchLike = async () => new Response('unused', { status: 200 });

/**
 * One REAL pass: a per-invocation `CloudflareScopeHost` over the same SCOPE /
 * CONTROL_PLANE bindings the contract tests use, driving the kernel's
 * `runPlatformSweep` (treated as a black box) with two fake connector sweepers:
 * `sweep-test` counts its passes in durable connector state (slowly, so the
 * non-overlap test can force a concurrent kick), `sweep-boom` always throws.
 * Drain/GC phases are off — this worker's storage is shared with the contract
 * suites (never rolled back between tests), and the trigger tests must not consume their
 * scopes' outbox or reap their forks.
 */
async function sweepPass(env: SweeperEnv): Promise<PlatformSweepReport> {
  const host = new CloudflareScopeHost({
    scope: env.SWEEP_SCOPE,
    controlPlane: env.SWEEP_CONTROL_PLANE,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return runPlatformSweep(host, {
    actor: SWEEP_ACTOR,
    fetch: noFetch,
    drainRetries: false,
    gcSnapshots: false,
    sweepers: {
      'sweep-test': async (h, connectionId) => {
        const prior = ((await h.admin.getConnectorState(connectionId, 'sweeps')) as number | undefined) ?? 0;
        await new Promise((resolve) => setTimeout(resolve, 25));
        await h.admin.putConnectorState(connectionId, 'sweeps', prior + 1);
      },
      'sweep-boom': async () => {
        throw new Error('provider exploded');
      },
    },
  });
}

/** The trigger under test: alarm-driven, self-re-arming, non-overlapping. */
export const SweeperDO = definePlatformSweeperDO<SweeperEnv>({
  intervalMs: 60_000,
  sweep: sweepPass,
});

/** A sweeper whose every pass sinks whole — the loop must survive it re-armed. */
export const BrokenSweeperDO = definePlatformSweeperDO<SweeperEnv>({
  intervalMs: 60_000,
  sweep: async () => {
    throw new Error('the directory is unreachable');
  },
});

// -- the CP-less scope-local sweep trigger (scope-sweeper.test.ts, #461) ------

interface ScopeSweeperEnv {
  /** The scope-sweeper tests' OWN scope namespace (same ScopeDO class) — no directory. */
  LOCAL_SWEEP_SCOPE: DurableObjectNamespace;
}

/**
 * The trigger under test: a roster-keeping singleton over a CP-LESS host (no
 * `controlPlane` option — the null-object stand-in, exactly the hosted-vertical
 * shape). Only `scheduleMod` is registered: the pass's schedule half is what
 * #461 is about, and the drain half is a no-op on a module with no consumers.
 */
export const ScopeSweeperDO = defineScopeSweeperDO<ScopeSweeperEnv>({
  intervalMs: 60_000,
  // Wall-clock dependent otherwise: the idle-pass test asserts a pass with nothing due queues nothing.
  schedulePulse: () => false,
  runJobs: true,
  startJobs: async () => {},
  jobStartIntervalMs: 24 * 60 * 60 * 1000,
  // #1232: what production reads off the injected binding, the harness reads off
  // its wrangler var — the pass reports the version whose code actually ran.
  versionId: (env) => (env as unknown as { SUBSTRAT_VERSION_ID?: string }).SUBSTRAT_VERSION_ID ?? null,
  host: (env) => {
    const host = new CloudflareScopeHost({
      scope: env.LOCAL_SWEEP_SCOPE,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    host.registerModule(scheduleMod);
    host.registerJob(scheduleMod.manifest.id, 'noop', () => ({ done: true }));
    // #1232: a second module expecting scheduleMod's event with a wider window —
    // the batch test asserting ONE freshness entry is the cross-module regression.
    host.registerModule(freshnessMod);
    return host;
  },
});

/**
 * #2517: the same trigger over a FAKE host of four modules, so a test can see what each
 * `runDueSchedules` call on a scope was told the pass's earlier calls did. Each call echoes the
 * `earlierPurgeRequests` it received as an error row (`tick:<module>`), the one channel the pass
 * report carries back without any state shared across contexts.
 */
export const TickSweeperDO = defineScopeSweeperDO<Record<string, never>>({
  intervalMs: 60_000,
  host: () => {
    const answers: Record<string, ScheduleRunReport> = {
      // Ordinary requests only: they defer nothing, so they are not carried.
      '@test/first': { fired: 1, skipped: 0, failed: 0, errors: [], platformRequests: 5 },
      '@test/second': { fired: 1, skipped: 0, failed: 0, errors: [], platformRequests: 7, purgeRequests: 3 },
      '@test/third': { fired: 0, skipped: 1, failed: 0, errors: [], purgeRequests: 2, deferred: 1 },
      '@test/fourth': { fired: 0, skipped: 1, failed: 0, errors: [], deferred: 1 },
    };
    return {
      drainDue: async () => ({ attempted: 0, delivered: 0, retrying: 0, deadLettered: 0 }),
      // `runJobs` is off, so the pass never drives a job.
      runDueJobs: async () => {
        throw new Error('the tick sweeper drives no jobs');
      },
      registeredSchedules: () =>
        Object.keys(answers).map((m) => ({ moduleId: m, schedules: [{ operation: `${m}/x` }] })) as unknown as ScheduleRegistration[],
      runDueSchedules: async (m, _t, _s, tick) => ({
        ...answers[m]!,
        errors: [{ operation: `tick:${m}`, error: String(tick?.earlierPurgeRequests) }],
      }),
    };
  },
});

/**
 * K-69: the sweeper's net (`SUBSTRAT_SWEEP_NET`, sweep-net.test.ts), over a FAKE host whose answers
 * for each scope the suite sets, and which counts each visit (its lifecycle read, which every visit starts with). The switch is read from
 * the same shared state on every pass, so one class serves off, `compare` and `on`. A net of a minute,
 * so it is never aligned to the pulse window, and no pulse.
 */
export const SWEEP_NET_TEST = Symbol.for('substrat.test.sweep-net');
export interface SweepNetAnswer {
  drain?: ExecutorDrainReport;
  schedules?: ScheduleRunReport;
  freshness?: FreshnessReport;
  held?: boolean;
  /** The visit's schedule or freshness call throws. */
  throws?: 'schedules' | 'freshness';
}
export interface SweepNetTestState {
  mode: string | undefined;
  /** The switches the net's proof rests on, as the script's env holds them. */
  switches: { firstDue?: string; cadence?: string; purge?: string };
  version: string | null;
  answers: Record<string, SweepNetAnswer>;
  visits: Record<string, number>;
  /** Set to make the next pass's `onPass` throw once. */
  onPassThrows?: boolean;
  /** Whether a pass falls in the pulse window (`schedulePulseDue`); in it unless a test says not. */
  pulse?: boolean;
  /** The sweep-run entries each scope's visits reported, in order. */
  reported?: Record<string, SweepRunsPayload['entries']>;
  /** The reports that named the script's idle scopes (`pulses`), each with the scope whose queue carried it. */
  /** Whether the script reports its idle scopes as one (the platform reads that); on unless a test says not. */
  scriptPulse?: boolean;
  /** Whether the host's report carries the list of idle scopes; it does unless a test says an older adapter's does not. */
  carries?: boolean;
  /** The next this many report attempts find the carrier's room full (`null`). */
  refuse?: number;
  /** The most scopes one pulse report names; the payload's cap unless a test lowers it. */
  perReport?: number;
  /** Every attempt to put a pulse report in a queue, the carrier first. */
  attempts?: string[];
  pulseReports?: { carrier: string; pulses: NonNullable<SweepRunsPayload['pulses']> }[];
  /** Whether each report a scope's own entries went in said its sweeper pulses idle-only passes (`idlePulse`). */
  idlePulseWords?: boolean[];
}
export const sweepNetTest = (): SweepNetTestState =>
  ((globalThis as Record<symbol, SweepNetTestState>)[SWEEP_NET_TEST] ??= { mode: undefined, switches: {}, version: null, answers: {}, visits: {} });
export const SWEEP_NET_TEST_INTERVAL_MS = 60_000;
const netSweeperConfig = (timing: { intervalMs: number; netIntervalMs: number; sleepToNet?: boolean }): ScopeSweeperDoConfig<{ SUBSTRAT_SWEEP_NET?: string }> => ({
  ...timing,
  schedulePulse: () => sweepNetTest().pulse !== false,
  scriptPulse: () => sweepNetTest().scriptPulse !== false,
  // A pass's report hook that throws once when asked (`onPassThrows`): the pass then ends in an error outcome.
  onPass: (outcome) => {
    if (sweepNetTest().onPassThrows && !('error' in outcome)) {
      sweepNetTest().onPassThrows = false;
      throw new Error('the report hook threw');
    }
  },
  pulsesPerReport: () => sweepNetTest().perReport ?? 1000,
  versionId: () => sweepNetTest().version,
  host: () => {
    const state = sweepNetTest();
    const answer = (s: string): SweepNetAnswer => state.answers[s] ?? {};
    return {
      // Whether this host's report keeps the list of idle scopes (an adapter from before it does not say so).
      carriesSweepPulses: state.carries !== false,
      // Every visit starts here, a held scope's too.
      lifecycleHeld: async (s) => {
        state.visits[s] = (state.visits[s] ?? 0) + 1;
        return answer(s).held === true;
      },
      drainDue: async (_t, s) => answer(s).drain ?? { attempted: 0, delivered: 0, retrying: 0, deadLettered: 0, alarmOwned: true },
      runDueJobs: async () => {
        throw new Error('the net sweeper drives no jobs');
      },
      registeredSchedules: () => [{ moduleId: '@test/net', schedules: [{ operation: 'net/x' }] }] as unknown as ScheduleRegistration[],
      runDueSchedules: async (_m, _t, s) => {
        if (answer(s).throws === 'schedules') throw new Error('the scope did not answer');
        return answer(s).schedules ?? { fired: 0, skipped: 1, failed: 0, errors: [], byAlarm: 1 };
      },
      registeredFreshness: () => [{ moduleId: '@test/net', freshness: [{ eventType: 'net.x', within: { hours: 1 } }] }] as unknown as FreshnessRegistration[],
      checkFreshness: async (_m, _t, s) => {
        if (answer(s).throws === 'freshness') throw new Error('the scope did not answer');
        return answer(s).freshness ?? { checks: [], byAlarm: true };
      },
      enqueueSweepRuns: async (s, payload) => {
        if (payload.pulses) (state.attempts ??= []).push(s);
        if (payload.pulses && (state.refuse ?? 0) > 0) {
          state.refuse = (state.refuse ?? 0) - 1;
          return null;
        }
        if (!payload.pulses) (state.idlePulseWords ??= []).push(payload.idlePulse === true);
        ((state.reported ??= {})[s] ??= []).push(...payload.entries);
        if (payload.pulses) (state.pulseReports ??= []).push({ carrier: s, pulses: payload.pulses });
      },
    };
  },
});
/** The env the net sweepers read their switches from: the shared state, on every read. */
const netSweeperEnv = (env: Record<string, never>) => ({
  ...env,
  get SUBSTRAT_SWEEP_NET() {
    return sweepNetTest().mode;
  },
  get SUBSTRAT_EXECUTOR_FIRST_DUE() {
    return sweepNetTest().switches.firstDue;
  },
  get SUBSTRAT_CADENCE_DUE() {
    return sweepNetTest().switches.cadence;
  },
  get SUBSTRAT_PURGE_DUE() {
    return sweepNetTest().switches.purge;
  },
});
const NetSweeperBase = defineScopeSweeperDO(netSweeperConfig({ intervalMs: 3_600_000, netIntervalMs: SWEEP_NET_TEST_INTERVAL_MS }));
export class NetSweeperDO extends NetSweeperBase {
  constructor(ctx: DurableObjectState, env: Record<string, never>) {
    super(ctx, netSweeperEnv(env));
  }
}
/**
 * K-69 (`sleepToNet`): the same fake host with the platform sweeper's timing, a two-minute gap and the
 * twenty-minute net, and the loop sleeping to its earliest mark.
 */
export const SLEEP_NET_TEST_GAP_MS = 120_000;
const SleepNetSweeperBase = defineScopeSweeperDO(netSweeperConfig({ intervalMs: SLEEP_NET_TEST_GAP_MS, netIntervalMs: SWEEP_NET_INTERVAL_MS, sleepToNet: true }));
export class SleepNetSweeperDO extends SleepNetSweeperBase {
  constructor(ctx: DurableObjectState, env: Record<string, never>) {
    super(ctx, netSweeperEnv(env));
  }
}

/**
 * K-69: the net over real scopes (`FirstDueScopeDO`, every kind of work on the scope's alarm), so the
 * suite can lose, delay and repeat that alarm and see that the net still gets the work done. Its mode
 * is the shared `FIRST_DUE_NET_MODE` slot (`on` unless a test sets it), read on every pass.
 */
export const FIRST_DUE_NET_MODE = Symbol.for('substrat.test.first-due-net-mode');
/** Set `false` to put the net sweeper's passes outside the pulse window (the budget test); in it otherwise. */
export const FIRST_DUE_NET_PULSE = Symbol.for('substrat.test.first-due-net-pulse');
const FirstDueNetSweeperBase = defineScopeSweeperDO<CadenceDueEnv & { FIRST_DUE_SCOPE: DurableObjectNamespace }>({
  intervalMs: 3_600_000,
  // Every pass in the pulse window unless a test says not, so whether a visit may start a net does not
  // depend on the wall clock.
  schedulePulse: () => (globalThis as Record<symbol, unknown>)[FIRST_DUE_NET_PULSE] !== false,
  versionId: () => firstDueScript().version ?? null,
  host: (env) => cadenceDueHost(env.FIRST_DUE_SCOPE),
});
export class FirstDueNetSweeperDO extends FirstDueNetSweeperBase {
  constructor(ctx: DurableObjectState, env: CadenceDueEnv & { FIRST_DUE_SCOPE: DurableObjectNamespace }) {
    super(ctx, {
      ...env,
      SUBSTRAT_PURGE_DUE: 'event',
      SUBSTRAT_CADENCE_DUE: 'alarm',
      get SUBSTRAT_EXECUTOR_FIRST_DUE() {
        return firstDueSwitch();
      },
      get SUBSTRAT_SWEEP_NET() {
        return ((globalThis as Record<symbol, unknown>)[FIRST_DUE_NET_MODE] as string | undefined) ?? 'on';
      },
    } as CadenceDueEnv & { FIRST_DUE_SCOPE: DurableObjectNamespace });
  }
}

// -- the cross-vertical kick's global bound (vertical-events.test.ts, #1705 PR 2) ----------

interface KickEnv {
  KICK_LOG: DurableObjectNamespace;
  CRM_SCOPE: DurableObjectNamespace;
  VE_CONTROL_PLANE: DurableObjectNamespace;
}

/** Where the kick tests' passes write what they did, so a test can read it back. */
export class KickLogDO extends DurableObject {
  async record(line: string): Promise<void> {
    const lines = (await this.ctx.storage.get<string[]>('lines')) ?? [];
    await this.ctx.storage.put('lines', [...lines, line]);
  }
  async lines(): Promise<string[]> {
    return (await this.ctx.storage.get<string[]>('lines')) ?? [];
  }
}

const kickLog = (env: KickEnv) =>
  env.KICK_LOG.get(env.KICK_LOG.idFromName('log')) as unknown as { record(line: string): Promise<void> };

/**
 * A coalescer whose pass only records that it ran, and for whom. A long window, so nothing in a
 * test depends on how fast the machine is: a test that wants the window over moves the recorded
 * start back instead of waiting.
 */
export const KickTestDO = defineKickCoalescerDO<KickEnv>({
  windowMs: 60_000,
  run: async (env, producer) => kickLog(env).record(`pass:${producer.tenantId}:${producer.scopeId}`),
});

/**
 * A coalescer whose pass outlasts its window. A zero window, so ANY kick while the pass runs is
 * past it, and only the single-flight can join it to the pass. The pass holds until the test
 * releases it (a `release:<scope>` line in the log), so nothing depends on timing.
 */
export const KickSlowDO = defineKickCoalescerDO<KickEnv>({
  windowMs: 0,
  run: async (env, producer) => {
    const log = kickLog(env) as unknown as { record(l: string): Promise<void>; lines(): Promise<string[]> };
    await log.record(`start:${producer.scopeId}`);
    for (let i = 0; i < 3000; i += 1) {
      if ((await log.lines()).includes(`release:${producer.scopeId}`)) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await log.record(`end:${producer.scopeId}`);
  },
});

/**
 * #3365: a coalescer that runs every pass from its alarm, never inside the kick, and whose first pass
 * for a scope stops with `more` — as a drain at its deadline does — so the next one is armed. K-69:
 * each pass records what it was asked for (`asked:<scope>=<parts>`, `*` for everything), and the
 * first one's `more` names `events` alone, as a full lake batch does.
 */
export const KickAlarmDO = defineKickCoalescerDO<KickEnv>({
  windowMs: 60_000,
  passesFromAlarm: true,
  // K-74: a kick asking for `waiting` leaves work behind until the log says `settled:<scope>`. D-90 (§5):
  // its return keeps what the kick named (`named:*`), and a pass adds `named:kept` once the log says `keep:<scope>`.
  later: {
    waitsMs: [300_000, 900_000],
    of: (wants) => (wants?.has('waiting') ? ['waiting', ...[...wants].filter((w) => w.startsWith('named:'))] : null),
  },
  run: async (env, producer, wants) => {
    const log = kickLog(env) as unknown as { record(l: string): Promise<void>; lines(): Promise<string[]> };
    await log.record(`asked:${producer.scopeId}=${wants === null ? '*' : [...wants].sort().join(',')}`);
    await log.record(`pass:${producer.tenantId}:${producer.scopeId}`);
    const passes = (await log.lines()).filter((l) => l.startsWith('pass:') && l.endsWith(`:${producer.scopeId}`)).length;
    if (wants?.has('waiting')) {
      const lines = await log.lines();
      if (lines.includes(`throws:${producer.scopeId}`) && passes === 1) throw new Error('the pass failed');
      if (lines.includes(`settled:${producer.scopeId}`)) return { later: false };
      return lines.includes(`keep:${producer.scopeId}`) ? { keep: ['named:kept'] } : {};
    }
    return { more: passes < 2 ? ['events'] : false };
  },
});

/**
 * A coalescer whose pass records what it was asked for and then throws, until the log says
 * `heal:<scope>`. The kick must still answer, never throw, and the ask must not be lost. Once the log says
 * `gone:<scope>` it stores a key of its own and answers that the producer is gone; once it says `held:<scope>`,
 * and until `back:<scope>`, it rests for a day.
 */
/** Set to make `KickThrowDO`'s `onError` hook throw too. */
export const KICK_HOOK_THROWS = Symbol.for('substrat.test.kick-hook-throws');
export const KickThrowDO = defineKickCoalescerDO<KickEnv>({
  windowMs: 60_000,
  run: async (env, producer, wants, _returns, storage) => {
    const log = kickLog(env) as unknown as { record(l: string): Promise<void>; lines(): Promise<string[]> };
    await log.record(`asked:${producer.scopeId}=${wants === null ? '*' : [...wants].sort().join(',')}`);
    if ((await log.lines()).includes(`gone:${producer.scopeId}`)) {
      await storage.put('own', 1);
      return { gone: true };
    }
    if ((await log.lines()).includes(`held:${producer.scopeId}`) && !(await log.lines()).includes(`back:${producer.scopeId}`)) return { rest: { ms: 86_400_000, wants: ['waiting'] } };
    if (!(await log.lines()).includes(`heal:${producer.scopeId}`)) throw new Error('the pass failed');
    await log.record(`pass:${producer.tenantId}:${producer.scopeId}`);
  },
  onError: () => {
    if ((globalThis as Record<symbol, unknown>)[KICK_HOOK_THROWS]) throw new Error('the hook threw');
  },
});

/**
 * A coalescer whose pass is the REAL `runCrossVerticalFrom`, over the cross-vertical suite's
 * directory, with a reach that only records. It shows the object holds no authority: a kick
 * naming a fork (or any scope that is not its vertical's resolved instance) calls nothing.
 */
export const KickRealDO = defineKickCoalescerDO<KickEnv>({
  windowMs: 60_000,
  run: async (env, producer) => {
    const log = kickLog(env);
    await log.record(`pass:${producer.scopeId}`);
    const host = new CloudflareScopeHost({ scope: env.CRM_SCOPE, controlPlane: env.VE_CONTROL_PLANE });
    const refuse = async (): Promise<never> => {
      throw new Error('the recording reach answers nothing');
    };
    await runCrossVerticalFrom(
      host,
      {
        actor: platformActorId.parse('01JZ00000000000000000000KK'),
        crossVertical: {
          reach: {
            candidates: async (scopes, hint) => {
              await log.record(`candidates:${producer.scopeId}:${hint?.from ?? '-'}`);
              return scopes.filter((s) => s.tenantId === producer.tenantId);
            },
            importState: refuse,
            readExports: refuse,
            deliver: refuse,
          },
        },
      },
      producer,
    );
  },
});

/** #1686: vertical-auth's identity directory, as a vertical binds it — owner-claim.test.ts. */
export { IdentityDO } from '@substrat-run/vertical-auth';

/**
 * A same-script scope store for the door tests (#2209). A counter, the envelope, and
 * the reserved operations the platform caller would send. The vertical's stub refuses
 * those before the fetch; this class still answers them, which is how the test tells
 * the refusal from a store that does not implement them.
 */
export class ScopeStoreCounterDO extends DurableObject {
  async fetch(request: Request): Promise<Response> {
    const body: unknown = await request.json();
    const operation = typeof body === 'object' && body !== null ? Reflect.get(body, 'operation') : undefined;
    const input = typeof body === 'object' && body !== null ? Reflect.get(body, 'input') : undefined;
    const by =
      typeof input === 'object' && input !== null && typeof Reflect.get(input, 'by') === 'number'
        ? Number(Reflect.get(input, 'by'))
        : 1;
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS counter (n INTEGER NOT NULL)');
    const rows = this.ctx.storage.sql.exec('SELECT n FROM counter').toArray();
    const first = rows[0];
    const current =
      typeof first === 'object' && first !== null && 'n' in first ? Number(Reflect.get(first, 'n')) : 0;
    if (operation === 'increment') {
      const next = current + by;
      this.ctx.storage.sql.exec('DELETE FROM counter');
      this.ctx.storage.sql.exec('INSERT INTO counter (n) VALUES (?)', next);
      return Response.json({ result: next });
    }
    if (operation === 'read') return Response.json({ result: current });
    // K-67: the actor the host's direct binding handed it, as a store entry hands a verified one.
    if (operation === 'actor') return Response.json({ result: request.headers.get('x-substrat-store-actor') });
    // Test lever: after it, this object's reserved answers are not JSON.
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS broken (x INTEGER)');
    if (operation === 'break-envelope') {
      this.ctx.storage.sql.exec('INSERT INTO broken (x) VALUES (1)');
      return Response.json({ result: true });
    }
    if (typeof operation === 'string' && operation.startsWith('substrat.') && this.ctx.storage.sql.exec('SELECT x FROM broken').toArray().length > 0) {
      return new Response('not-json', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    // The counter, not the database size: any object answers a size, so only a value that
    // names this object's state shows which object a size read reached.
    if (operation === 'substrat.size') return Response.json({ result: { bytes: current } });
    if (operation === 'substrat.wipe') {
      this.ctx.storage.sql.exec('DROP TABLE IF EXISTS stage_pages');
      this.ctx.storage.sql.exec('DELETE FROM counter');
      return Response.json({ result: {} });
    }
    if (operation === 'substrat.erase') {
      // A stage may hold the subject: an erase drops every stage.
      this.ctx.storage.sql.exec('DROP TABLE IF EXISTS stage_pages');
      return Response.json({ result: { erased: 0 } });
    }
    if (operation === 'substrat.export-page') {
      // One page: the counter is one row. Its revision is its value, so a write moves it.
      return Response.json({
        result: {
          tables: [
            {
              name: 'counter',
              ddl: 'CREATE TABLE counter (n INTEGER NOT NULL)',
              columns: ['n'],
              rows: [[current]],
            },
          ],
          next: null,
          revision: String(current),
        },
      });
    }
    // A stage is held aside, one row a page, until its commit replaces the counter with it.
    this.ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS stage_pages (stage_id TEXT NOT NULL, seq INTEGER NOT NULL, n INTEGER NOT NULL, names TEXT NOT NULL)');
    const staged = (stageId: string) =>
      this.ctx.storage.sql.exec('SELECT seq, n, names FROM stage_pages WHERE stage_id = ? ORDER BY seq', stageId).toArray();
    const stageIdOf = typeof input === 'object' && input !== null ? Reflect.get(input, 'stageId') : undefined;
    if (operation === 'substrat.stage-page') {
      const seq = Reflect.get(input as object, 'seq');
      const tables = Reflect.get(input as object, 'tables');
      if (typeof stageIdOf !== 'string' || typeof seq !== 'number' || !Array.isArray(tables)) {
        return Response.json({ error: { code: 'validation_failed', status: 400 } });
      }
      // Page 0 starts the stage and drops any other.
      if (seq === 0 && staged(stageIdOf).length === 0) this.ctx.storage.sql.exec('DELETE FROM stage_pages');
      const held = staged(stageIdOf).length;
      if (seq < held) return Response.json({ result: { staged: false } });
      if (seq > held) return Response.json({ error: { code: 'validation_failed', status: 400 } });
      const first = tables[0];
      const rows = typeof first === 'object' && first !== null ? Reflect.get(first, 'rows') : undefined;
      const row = Array.isArray(rows) ? rows[0] : undefined;
      const cell = Array.isArray(row) ? row[0] : undefined;
      this.ctx.storage.sql.exec(
        'INSERT INTO stage_pages (stage_id, seq, n, names) VALUES (?, ?, ?, ?)',
        stageIdOf,
        seq,
        typeof cell === 'number' ? cell : 0,
        JSON.stringify(tables.map((table) => (typeof table === 'object' && table !== null ? Reflect.get(table, 'name') : null))),
      );
      return Response.json({ result: { staged: true } });
    }
    if (operation === 'substrat.commit-stage') {
      const pages = typeof stageIdOf === 'string' ? staged(stageIdOf) : [];
      if (pages.length === 0) return Response.json({ error: { code: 'validation_failed', status: 400 } });
      const withRow = pages.find((page) => Reflect.get(page, 'names') !== '[]');
      const next = Number(Reflect.get(withRow ?? pages[0]!, 'n'));
      this.ctx.storage.sql.exec('DELETE FROM counter');
      this.ctx.storage.sql.exec('INSERT INTO counter (n) VALUES (?)', next);
      this.ctx.storage.sql.exec('DELETE FROM stage_pages');
      const names = new Set(pages.flatMap((page) => JSON.parse(String(Reflect.get(page, 'names'))) as string[]));
      return Response.json({ result: { tables: names.size } });
    }
    if (operation === 'substrat.discard-stage') {
      const held = typeof stageIdOf === 'string' && staged(stageIdOf).length > 0;
      if (held) this.ctx.storage.sql.exec('DELETE FROM stage_pages');
      return Response.json({ result: { discarded: held } });
    }
    if (operation === 'plain') {
      return new Response('not-json', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (operation === 'result-on-500') return Response.json({ result: 1 }, { status: 500 });
    if (operation === 'fail') {
      return Response.json({ error: { code: 'x'.repeat(80), status: 500, body: { stack: 'secret-trace' } } });
    }
    return Response.json({ error: { code: 'unknown_operation', status: 400, body: { operation } } });
  }
}

/** #3395: one isolate's route memory, kept across requests the way the router keeps it. */
const routeMemory = new RouteMemoryCache();

export default {
  async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
    // #3395: the router's read-model resolver, driven by real requests (route-read-model.test.ts).
    const url = new URL(request.url);
    if (url.pathname === '/route-read-model') {
      const resolve = createReadModelRouteResolver({
        controlPlane: env['ROUTES_CONTROL_PLANE'] as DurableObjectNamespace,
        kv: env['TEST_ROUTES'] as KVNamespace,
        cache: routeMemory,
        mode: 'on',
      });
      return Response.json((await resolve(url.searchParams.get('host') ?? '')) ?? null);
    }
    // #3395 follow-up: the router's peer resolver on the read model, driven by real requests
    // (peer-read-model.test.ts). The caller is the query's JSON, as egress would hand it.
    if (url.pathname === '/peer-read-model') {
      const caller = JSON.parse(url.searchParams.get('caller') ?? '{}') as Parameters<ReturnType<typeof createPeerCallResolver>>[0];
      const resolve = createPeerCallResolver(env['ROUTES_CONTROL_PLANE'] as DurableObjectNamespace, {
        kv: env['TEST_ROUTES'] as KVNamespace,
        cache: routeMemory,
        mode: 'on',
      });
      return Response.json(await resolve(caller, url.searchParams.get('target') ?? ''));
    }
    // A response whose headers arrive and whose body then never does: what a stalled provider looks
    // like to `deadlineFetch` (#2518), over workerd's own `fetch` and its own abort.
    if (new URL(request.url).pathname === '/stall') {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(4));
          },
        }),
      );
    }
    return new Response('substrat adapter-cloudflare test worker', { status: 200 });
  },
};

// -- the background copy's job object (copy-job-do.test.ts, #2450 step 2) -----------------------

/** A job whose every step counts once and finishes at `target`. */
export interface TestCopyJob extends CopyJobDoRecord {
  steps: number;
  target: number;
  /** Epoch ms: a step before it throws (after its hold), as a step whose I/O failed outright would. */
  throwUntil?: number;
  /** A step waits this long first, ms: long enough for a test to land a cancel inside it. */
  holdMs?: number;
  /** Which job a record belongs to, when a test starts a second one under the same id. */
  name?: string;
  /** Set by a step that a cancel or forget stopped part way through its hold. */
  stoppedEarly?: boolean;
}

const testCopyStep = async (_env: unknown, job: TestCopyJob, step: CopyJobStep): Promise<TestCopyJob> => {
  // Held in short waits, each one a boundary at which a stopped step stops, as a page is a copy's.
  for (const until = Date.now() + (job.holdMs ?? 0); Date.now() < until && !step.stopped();) {
    await new Promise((r) => setTimeout(r, 5));
  }
  if (job.throwUntil !== undefined && Date.now() < job.throwUntil) throw new Error('a step that threw');
  const steps = job.steps + 1;
  return {
    ...job, steps, ...(step.stopped() ? { stoppedEarly: true } : {}),
    status: steps >= job.target ? 'done' : 'copying', nextDelayMs: 0, updatedAt: Date.now(),
  };
};

export const CopyJobTestDO = defineCopyJobDO<unknown, TestCopyJob>({ retainMs: 60_000, advance: testCopyStep });
/** The same job object with a retention, and a wait after a step that threw, short enough for a test to outlive. */
export const CopyJobShortDO = defineCopyJobDO<unknown, TestCopyJob>({ retainMs: 30, advance: testCopyStep, threwRetryMs: () => 40 });
/** The short wait after a step that threw, with the long retention: a retried job stays done for the test to read. */
export const CopyJobRetryDO = defineCopyJobDO<unknown, TestCopyJob>({ retainMs: 60_000, advance: testCopyStep, threwRetryMs: () => 40 });

// -- K-69, step 4.2: one object per connection, whose alarm runs its sweep (connection-sweep-do.test.ts) --

/**
 * A connection's object whose run records `run:<id>` and answers what the test wrote for it
 * (`answer:<id>=gone|throw|notBefore:<ms>`, the last one written wins; none, a plain run). Long
 * delays, so the runtime never fires an alarm on its own and a test drives each with
 * `runDurableObjectAlarm`.
 */
const connectionSweepRun = async (env: KickEnv, connection: { id: string }) => {
  const log = kickLog(env) as unknown as { record(l: string): Promise<void>; lines(): Promise<string[]> };
  await log.record(`run:${connection.id}`);
  const answer = (await log.lines()).filter((l) => l.startsWith(`answer:${connection.id}=`)).at(-1)?.split('=')[1];
  if (answer === 'hold') {
    // Held until the test releases it, so nothing depends on timing.
    while (!(await log.lines()).includes(`release:${connection.id}`)) await new Promise((r) => setTimeout(r, 5));
  }
  if (answer === 'throw') throw new Error('the sweep failed');
  if (answer === 'gone') return { gone: true };
  if (answer?.startsWith('notBefore:')) return { notBefore: Number(answer.slice('notBefore:'.length)) };
  return {};
};

export const ConnectionSweepTestDO = defineConnectionSweepDO<KickEnv>({
  owned: () => true,
  run: connectionSweepRun,
  intervalMs: 10 * 60_000,
  firstDelayMs: () => 60_000,
  onError: () => undefined,
  // #3376: notes when it is next due into the shared test index.
  index: (env) => dueIndexOf(env as unknown as DueIndexEnv),
});

/** The same, where only one connection is selected. */
export const ConnectionSweepUnownedDO = defineConnectionSweepDO<KickEnv>({
  owned: (_env, connection) => connection.id === '01K00000000000000000000001',
  run: connectionSweepRun,
  firstDelayMs: () => 60_000,
});

/**
 * The same, with small daily limits: two runs, or ten minutes active with each run charged four. What
 * it was told at a limit goes into the log; `answer:<id>=hold` above holds a run open.
 */
export const ConnectionSweepLimitedDO = defineConnectionSweepDO<KickEnv>({
  owned: () => true,
  run: connectionSweepRun,
  intervalMs: 10 * 60_000,
  firstDelayMs: () => 60_000,
  // An alarm due within five minutes counts as overdue: the runtime keeps no alarm in the past to plant.
  overdueAfterMs: -5 * 60_000,
  dailyRuns: 2,
  dailyActiveMs: () => 10 * 60_000,
  runChargeMs: 4 * 60_000,
  onError: () => undefined,
  onLimit: async (env, connection, limit) => {
    const log = kickLog(env) as unknown as { record(l: string): Promise<void>; lines(): Promise<string[]> };
    // Once, when the test asks: a record that cannot be written.
    if ((await log.lines()).includes(`limitfails:${connection.id}`) && !(await log.lines()).includes(`limitfailed:${connection.id}`)) {
      await log.record(`limitfailed:${connection.id}`);
      throw new Error('the record could not be written');
    }
    await log.record(`limit:${connection.id}=${limit.resumesAt}`);
    await heldOpen(env, 'limit', connection.id);
  },
  index: (env) => {
    const index = dueIndexOf(env as unknown as DueIndexEnv);
    return {
      noteConnection: async (...args: Parameters<TenantDueIndexDo['noteConnection']>) => {
        await heldOpen(env, 'note', args[0].id);
        return index!.noteConnection(...args);
      },
    };
  },
});

/**
 * A common part: three minutes guaranteed, five shared, each run charged four. `commondown` in the
 * log, until `commonup`, makes the count unreadable.
 */
export const ConnectionSweepSharedDO = defineConnectionSweepDO<KickEnv>({
  owned: () => true,
  run: connectionSweepRun,
  intervalMs: 10 * 60_000,
  firstDelayMs: () => 60_000,
  dailyRuns: 100,
  dailyActiveMs: () => 60 * 60_000,
  runChargeMs: 4 * 60_000,
  onError: () => undefined,
  onLimit: async (env, connection, limit) => {
    await (kickLog(env) as unknown as { record(l: string): Promise<void> }).record(`limit:${connection.id}=${limit.commonSpent ? 'common' : 'own'}`);
  },
  common: {
    count: (env) => {
      const shared = env as unknown as { CONNECTION_SWEEP_SHARED: DurableObjectNamespace };
      const stub = shared.CONNECTION_SWEEP_SHARED.get(shared.CONNECTION_SWEEP_SHARED.idFromName(CONNECTION_SWEEP_COMMON_NAME)) as unknown as ConnectionSweepDo;
      return {
        takeCommon: async (...args) => {
          const lines = await (kickLog(env) as unknown as { lines(): Promise<string[]> }).lines();
          if (lines.lastIndexOf('commondown') > lines.lastIndexOf('commonup')) throw new Error('the count cannot be read');
          return stub.takeCommon(...args);
        },
        settleCommon: (...args) => stub.settleCommon(...args),
      };
    },
    guaranteedMs: 3 * 60_000,
    commonMs: 5 * 60_000,
    onDraw: async (env, connection) => {
      await (kickLog(env) as unknown as { record(l: string): Promise<void> }).record(`drew:${connection.id}`);
      await heldOpen(env, 'draw', connection.id);
    },
  },
});

/** Wait while the log says `<what>hold:<id>` and not yet `<what>release:<id>`. */
async function heldOpen(env: KickEnv, what: 'limit' | 'note' | 'draw', id: string): Promise<void> {
  const log = kickLog(env) as unknown as { lines(): Promise<string[]> };
  for (;;) {
    const lines = await log.lines();
    if (!lines.includes(`${what}hold:${id}`) || lines.includes(`${what}release:${id}`)) return;
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** K-69's safety net (#3540): the tenant due index, and due-work objects that note into it. */
export const TenantDueIndexTestDO = defineTenantDueIndexDO();

interface DueIndexEnv {
  TENANT_DUE_INDEX_TEST: DurableObjectNamespace;
}
const dueIndexOf = (env: DueIndexEnv) =>
  env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo;

/** Owns every kind. A row whose unit starts `done` finishes; any other says "look again in an hour". */
export const TenantDueIndexedWorkDO = defineTenantDueWorkDO<DueIndexEnv>({
  owned: () => true,
  run: async (_env, _tenant, row) => (row.unit.startsWith('done') ? 'done' : { at: Date.now() + 60 * 60_000 }),
  index: dueIndexOf,
});

/**
 * K-69's meter reading (owner decision 2026-12-21): an object that reads its tenant's meter on its first
 * alarm of a day. Its run counts the readings per tenant in its own storage, and fails while the tenant's
 * unit is named `fail-meter`, so the back-off is seen.
 */
export const TenantDueMeterWorkDO = defineTenantDueWorkDO<DueIndexEnv>({
  owned: () => true,
  meterOnWake: () => true,
  run: async (_env, tenant, row) => {
    if (row.kind !== 'meter') return row.unit.startsWith('done') ? 'done' : { at: Date.now() + 60 * 60_000 };
    if (tenant.startsWith('FAIL')) throw new Error('the directory is busy');
    return 'done';
  },
});

/** The same, over an index that refuses every note: the fallback. */
export const TenantDueBrokenIndexWorkDO = defineTenantDueWorkDO<DueIndexEnv>({
  owned: () => true,
  run: async () => ({ at: Date.now() + 60 * 60_000 }),
  index: () => ({ note: () => Promise.reject(new Error('the index is down')) }),
  onIndexError: () => undefined,
});

/**
 * K-69's nudge (#3540): due-work objects that own every kind but `retention` (a kind handed back to the
 * pass), each fleet noting into an index of its own so the nudge suite reads only what it planted.
 */
const TENANT_DUE_NUDGE_FLEET_INDEX = 'nudge-fleet';
const TENANT_DUE_NUDGE_BOUNDS_INDEX = 'nudge-bounds';
const nudgeWorkDO = (indexName: string) =>
  defineTenantDueWorkDO<DueIndexEnv>({
    owned: (_env, kind) => kind !== 'retention',
    run: async (_env, _tenant, row) => (row.unit.startsWith('done') ? 'done' : { at: Date.now() + 60 * 60_000 }),
    index: (env) => env.TENANT_DUE_INDEX_TEST.get(env.TENANT_DUE_INDEX_TEST.idFromName(indexName)) as unknown as TenantDueIndexDo,
  });
export const TenantDueNudgeFleetDO = nudgeWorkDO(TENANT_DUE_NUDGE_FLEET_INDEX);
export const TenantDueNudgeBoundsDO = nudgeWorkDO(TENANT_DUE_NUDGE_BOUNDS_INDEX);

/**
 * K-69's order (#3540, `indexOrder: 'note-first'`): an index whose notes the test can make fail, per
 * tenant. `down` refuses every note, `once` refuses the next one only, and `lost-reply` writes the
 * note and then throws, as a reply lost after the commit reads to the caller. `hold` writes the next
 * note and keeps its reply until `release`, as a slow reply does. `forget` drops a tenant's row, as an
 * index reset does.
 */
export type TenantDueIndexFault = 'down' | 'once' | 'lost-reply' | 'hold' | 'hold-before';
export class TenantDueFaultyIndexDO extends defineTenantDueIndexDO<unknown>() {
  #held = new Map<string, () => void>();
  /** Every note this index took, as `<tenant>:<written|unchanged|stale>`, so a test can count the writes. */
  #seen: string[] = [];
  override async note(tenantId: string, stamp: number, earliestAt: number | null, unchangedSince?: number) {
    const fault = await this.ctx.storage.get<TenantDueIndexFault>(`fault:${tenantId}`);
    if (fault === 'down') throw new Error('the index is down');
    if (fault === 'once' || fault === 'hold' || fault === 'hold-before') await this.ctx.storage.delete(`fault:${tenantId}`);
    if (fault === 'once') throw new Error('the index refused one note');
    // `hold-before`: the note arrives late, after notes sent behind it.
    if (fault === 'hold-before') await new Promise<void>((resolve) => this.#held.set(tenantId, resolve));
    const noted = await super.note(tenantId, stamp, earliestAt, unchangedSince);
    this.#seen.push(`${tenantId}:${noted === 'kept' ? 'written' : noted}`);
    if (fault === 'lost-reply') throw new Error('the reply was lost after the write');
    if (fault === 'hold') await new Promise<void>((resolve) => this.#held.set(tenantId, resolve));
    return noted;
  }
  async isHeld(tenantId: string): Promise<boolean> {
    return this.#held.has(tenantId);
  }
  async seen(tenantId: string): Promise<string[]> {
    return this.#seen.filter((l) => l.startsWith(`${tenantId}:`)).map((l) => l.slice(tenantId.length + 1));
  }
  async release(tenantId: string): Promise<void> {
    this.#held.get(tenantId)?.();
    this.#held.delete(tenantId);
  }
  async fault(tenantId: string, fault: TenantDueIndexFault | null): Promise<void> {
    if (fault === null) await this.ctx.storage.delete(`fault:${tenantId}`);
    else await this.ctx.storage.put(`fault:${tenantId}`, fault);
  }
  async forget(tenantId: string): Promise<void> {
    this.ctx.storage.sql.exec(`DELETE FROM tenant_due WHERE tenant_id = ?`, tenantId);
  }
  async row(tenantId: string): Promise<{ earliestAt: number | null; stamp: number } | null> {
    const [r] = this.ctx.storage.sql
      .exec<{ earliest_at: number | null; stamp: number }>(`SELECT earliest_at, stamp FROM tenant_due WHERE tenant_id = ?`, tenantId)
      .toArray();
    return r ? { earliestAt: r.earliest_at, stamp: r.stamp } : null;
  }
}

interface FaultyIndexEnv {
  TENANT_DUE_FAULTY_INDEX: DurableObjectNamespace;
}
/** Notes first into the faulty index. A row whose unit starts `done` finishes; any other says "look again in an hour". */
export const TenantDueNoteFirstWorkDO = defineTenantDueWorkDO<FaultyIndexEnv>({
  owned: () => true,
  run: async (_env, _tenant, row) => (row.unit.startsWith('done') ? 'done' : { at: Date.now() + 60 * 60_000 }),
  index: (env) =>
    env.TENANT_DUE_FAULTY_INDEX.get(env.TENANT_DUE_FAULTY_INDEX.idFromName(TENANT_DUE_INDEX_NAME)) as unknown as TenantDueIndexDo,
  indexOrder: 'note-first',
  onIndexError: () => undefined,
});

/**
 * Due-work rows whose runs the test holds (#unchanged-writes): a row whose unit starts `hold` waits in its
 * run until the test releases it with an answer; any other row finishes. Each run is counted, so a row run
 * twice shows. No index: only the rows and their settle are under test.
 */
const heldRuns = new Map<string, (answer: 'done' | 'retry' | { at: number; held?: string }) => void>();
const runCounts = new Map<string, number>();
export class TenantDueHeldRunWorkDO extends defineTenantDueWorkDO<unknown>({
  owned: () => true,
  run: async (_env, tenant, row) => {
    const key = `${tenant}:${row.unit}`;
    runCounts.set(key, (runCounts.get(key) ?? 0) + 1);
    if (!row.unit.startsWith('hold')) return 'done';
    return new Promise((resolve) => heldRuns.set(key, resolve));
  },
  onError: () => undefined,
}) {
  async isRunning(tenant: string, unit: string): Promise<boolean> {
    return heldRuns.has(`${tenant}:${unit}`);
  }
  async release(tenant: string, unit: string, answer: 'done' | 'retry' | { at: number; held?: string }): Promise<void> {
    const key = `${tenant}:${unit}`;
    heldRuns.get(key)?.(answer);
    heldRuns.delete(key);
  }
  async runs(tenant: string, unit: string): Promise<number> {
    return runCounts.get(`${tenant}:${unit}`) ?? 0;
  }
}
