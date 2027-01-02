import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ATTACHMENT_TEXT_JOB, ATTACHMENT_TEXT_MODULE, OWED_ERASURE_RETRY_GAP_MS, UNSAFE_allowAllChecker, manualClock, ulid, webCryptoSecretBox, type ModuleLogLine, type InvocationLogLine, type TenantBlobStore } from '@substrat-run/kernel';
import { defaultAttachmentExtractors } from '@substrat-run/attachment-extractors';
import {
  atomicContractSuite,
  grantExpiryContractSuite,
  facetRecencyContractSuite,
  impersonationContractSuite,
  dependentErasureContractSuite,
  owedErasureContractSuite,
  inertScopeContractSuite,
  unreadableScopeRowContractSuite,
  storedVerticalCopyContractSuite,
  connectLinkContractSuite,
  connectionsEndingContractSuite,
  scopeReturnedContractSuite,
  causedByContractSuite,
  scopeCausedByContractSuite,
  membershipExecutorContractSuite,
  scopeMembershipContractSuite,
  declaredRolesContractSuite,
  declaredEntitlementsContractSuite,
  DECLARED_ENTITLEMENTS_FIXTURE,
  DECLARED_ROLES_FIXTURE,
  findingsContractSuite,
  supportGrantContractSuite,
  supportGrantExpirySuite,
  directoryCrossingContractSuite,
  scopeStoreContractSuite,
  storeProofContractSuite,
  sourceReadContractSuite,
  sourceUploadContractSuite,
  STORE_PROOF_HOST,
  findingsAtomicContractSuite,
  capabilityAttachmentContractSuite,
  uploadLinkContractSuite,
  downloadLinkContractSuite,
  orphanSweepContractSuite,
  uploadLinkReplayContractSuite,
  type OrphanSweepFixture,
  attachmentBytesContractSuite,
  fileEventSubjectContractSuite,
  subjectFileAccessContractSuite,
  subjectRunAccessContractSuite,
  subjectRequestAccessContractSuite,
  attachmentRefusalContractSuite,
  entityRequirementContractSuite,
  systemAttachmentRemoveContractSuite,
  stubAttachmentsContractSuite,
  attachmentTextContractSuite,
  capabilityContractSuite,
  becomeMintContractSuite,
  bindingInviteContractSuite,
  bindLinkContractSuite,
  capabilityExpiryContractSuite,
  connectorTestFetch,
  permissionContractSuite,
  reservedRoleContractSuite,
  roleStateContractSuite,
  restoreRoleContractSuite,
  sizeReadsContractSuite,
  wireNonceContractSuite,
  introspectionReadsContractSuite,
  introspectionReadsOf,
  scheduleContractSuite,
  scheduleOverlapContractSuite,
  scheduleEntitlementContractSuite,
  schedulePlatformRequestsContractSuite,
  jobRunContractSuite,
  jobStartContractSuite,
  platformContractSuite,
  adminLogAppSuite,
  processContractSuite,
  containerPassContractSuite,
  systemSwitchContractSuite,
  adminRowFaultSql,
  adminActionFaultSql,
  scopeAdminAuditTransactionSuite,
  scopePermissionAuditSuite,
  directoryAdminAuditTransactionSuite,
  listedReleaseContractSuite,
  verticalScopeTypesContractSuite,
  switchRecordFaultSql,
  peerContractSuite,
  verticalResolutionContractSuite,
  scopeHostContractSuite,
  searchContractSuite,
  entityVersionContractSuite,
  timelineContractSuite,
  concurrencyContractSuite,
  emittedReportContractSuite,
  moduleLogContractSuite,
  verifiedEmailContractSuite,
  personProfileContractSuite,
  contractPersonProfiles,
  checkTallyContractSuite,
  delegationCeilingContractSuite,
  asyncLogContractSuite,
  idempotencyContractSuite,
  listContractSuite,
  migrationDigestContractSuite,
  inputParseContractSuite,
  readTogetherContractSuite,
  entityStateContractSuite,
  entityStateMigrationContractSuite,
  unreadableIndexContractSuite,
  entityTrashContractSuite,
  derivedHandlersContractSuite,
  updatedStampsContractSuite,
  TRASH_MODULE_ID,
  subjectErasureContractSuite,
  restoreErasureContractSuite,
  restoredIntentsContractSuite,
  contractTestBareOps,
  mailWaitMod,
  subjectAccessContractSuite,
  migrationCommentsContractSuite,
  moduleObjectsContractSuite,
  schemaCarryContractSuite,
  generatedColumnsContractSuite,
  dumpValuesContractSuite,
  manyMigrationsContractSuite,
  scopeTypesContractSuite,
  childScopesContractSuite,
  scopeFamilyContractSuite,
  untypedScopeTypeContractSuite,
  SCOPE_TYPE_MODULES,
  SCOPE_TYPE_PERMISSIONS,
  overCapMigrationsContractSuite,
  migrationFenceContractSuite,
  spineGuardContractSuite,
  sqlLimitsContractSuite,
} from '@substrat-run/contract-tests';
import { errorCodeOf, instant, moduleId, platformActorId } from '@substrat-run/contracts';
import { SqliteScopeHost } from '../src/index.js';

scopeHostContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-contract-'));
  const host = new SqliteScopeHost({
    dir,
    checker: UNSAFE_allowAllChecker,
    // A fixed key: the contract suite asserts the credential round-trips and
    // never leaks, not that the ciphertext is unpredictable.
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    fetch: connectorTestFetch,
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

scopeAdminAuditTransactionSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-admin-transaction-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    refuseAdminAction: async (scope: string, action: string) => {
      const { create, drop } = adminActionFaultSql(scope, action);
      (host as unknown as { directory: { exec(sql: string): void } }).directory.exec(create);
      return async () => (host as unknown as { directory: { exec(sql: string): void } }).directory.exec(drop);
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

scopePermissionAuditSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-permission-audit-'));
  const newHost = () => new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  let host = newHost();
  const directory = () => (host as unknown as { directory: { exec(sql: string): void } }).directory;
  const scopeDb = (tenant: string, scope: string) =>
    (host as unknown as { runtime(tenant: string, scope: string): { db: Database.Database } }).runtime(tenant, scope).db;
  const fixture = {
    host,
    directoryExec: async (sql: string) => { directory().exec(sql); },
    scopeExec: async (tenant: string, scope: string, sql: string) => { scopeDb(tenant, scope).exec(sql); },
    scopeCount: async (tenant: string, scope: string, sql: string) => (scopeDb(tenant, scope).prepare(sql).get() as { n: number }).n,
    prepareOldScopeForIntentFault: async (tenant: string, scope: string) => {
      await host.close();
      const raw = new Database(join(dir, `${tenant}__${scope}.sqlite`));
      try { raw.exec('ALTER TABLE _substrat_capabilities DROP COLUMN attachments'); } finally { raw.close(); }
      host = newHost();
      fixture.host = host;
    },
    oldScopeStayedUnmigrated: async (tenant: string, scope: string) => {
      const raw = new Database(join(dir, `${tenant}__${scope}.sqlite`), { readonly: true });
      try { return !(raw.prepare("SELECT name FROM pragma_table_info('_substrat_capabilities') WHERE name = 'attachments'").get()); }
      finally { raw.close(); }
    },
    cleanup: async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); },
  };
  return fixture;
});

/** #2528's race fixture, shared by the directory audit suite and #3539's listed-release suite. */
const directoryAuditFixture = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-directory-audit-'));
  // A box, so a case can create the connection a grant names (#2526).
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  type Tx = (...args: unknown[]) => unknown;
  const directory = (host as unknown as {
    directory: { exec(sql: string): void; prepare(sql: string): { all(): unknown[] }; transaction(fn: Tx): Tx };
  }).directory;
  // #2528: the armed statement commits on its own just before the next directory transaction
  // begins, which is where every audited write's unit starts on this adapter.
  let armed: string | null = null;
  const transaction = directory.transaction.bind(directory);
  directory.transaction = (fn: Tx): Tx => {
    const tx = transaction(fn);
    return (...args: unknown[]) => {
      if (armed !== null) {
        const sql = armed;
        armed = null;
        directory.exec(sql);
      }
      return tx(...args);
    };
  };
  return {
    host,
    interleave: (sql: string) => { armed = sql; },
    directorySql: async (sql: string) => directory.exec(sql),
    directoryRows: async (sql: string) => directory.prepare(sql).all(),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

directoryAdminAuditTransactionSuite('adapter-sqlite', directoryAuditFixture);
listedReleaseContractSuite('adapter-sqlite', directoryAuditFixture);
verticalScopeTypesContractSuite('adapter-sqlite', directoryAuditFixture);

// #2005: a fork or a preview causes no outbound effects. Allow-all, like the scope-host
// suite: what this pins is whether an effect RUNS, not who may ask for one.
inertScopeContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-inert-'));
  const host = new SqliteScopeHost({
    dir,
    checker: UNSAFE_allowAllChecker,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    fetch: connectorTestFetch,
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// One directory row that does not read as a scope never stops a fleet-wide pass.
unreadableScopeRowContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-unreadable-row-'));
    const host = new SqliteScopeHost({ dir });
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  async (host, sql) => {
    (host as unknown as { directory: { exec(q: string): void } }).directory.exec(sql);
  },
);

// A copy takes the vertical its source stores; a caller's is held to the registry grammar.
storedVerticalCopyContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-stored-vertical-'));
    const host = new SqliteScopeHost({ dir });
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  async (host, sql) => {
    (host as unknown as { directory: { exec(q: string): void } }).directory.exec(sql);
  },
);

// connections.md §3.5.4: a vertical's mailed connect link, in the directory.
connectLinkContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-connect-links-'));
    const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  async (host, sql) => {
    (host as unknown as { directory: { exec(q: string): void } }).directory.exec(sql);
  },
);

// #4315 (§5.8): a revoke, a team's delete and an app's archive first run the work done as the connection.
scopeReturnedContractSuite('adapter-sqlite', async (options) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-returned-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, ...options });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

connectionsEndingContractSuite('adapter-sqlite', async (options) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-connections-ending-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, permissions: SCOPE_TYPE_PERMISSIONS, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)), ...options });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1748: findings — the tenant inbox, its lifecycle, rules and retention, on the directory.
scopeStoreContractSuite('adapter-sqlite', async (scopeStores) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-store-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, scopeStores, ...STORE_PROOF_HOST });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2996 (K-64): the proof a store call needs. A real checker, and a clock the expiry case moves.
storeProofContractSuite('adapter-sqlite', async (scopeStores) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-store-proof-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, scopeStores, clock: clock.read, ...STORE_PROOF_HOST });
  return {
    host,
    advance: (ms: number) => void clock.advance(ms),
    confirm: (scope, input) => host.storeProofConfirmLocal(scope, input),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #4315: presigned source reads — the read proof a person's operation mints and the platform redeems.
sourceReadContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-source-read-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, clock: clock.read });
  return {
    host,
    advance: (ms: number) => void clock.advance(ms),
    redeem: (scope, input) => host.sourceReadRedeemLocal(scope, input),
    settle: (scope, input) => host.sourceReadSettleLocal(scope, input),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #4315: presigned uploads — the session a person's operation opens and the proofs the platform redeems.
sourceUploadContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-source-upload-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, clock: clock.read });
  return {
    host,
    advance: (ms: number) => void clock.advance(ms),
    redeem: (scope, input) => host.sourceUploadRedeemLocal(scope, input),
    settle: (scope, input) => host.sourceUploadSettleLocal(scope, input),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-68 (directory split): one database behind the registry's ports and every tenant's.
directoryCrossingContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-crossing-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    objects: host.directoryObjects(),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

findingsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-findings-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1748: the evidence, the finding and the audit row commit together. The faults are triggers
// on the directory database, reached past the seam because nothing on it injects a failure.
findingsAtomicContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-findings-atomic-'));
    const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  async (host, sql) => {
    (host as unknown as { directory: { exec(q: string): void } }).directory.exec(sql);
  },
);

// #2055: an executor's event is stamped on its own admin rows only — never on a call the host
// serves while the handler awaits.
causedByContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-caused-by-'));
  const host = new SqliteScopeHost({
    dir,
    checker: UNSAFE_allowAllChecker,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

scopeCausedByContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-caused-by-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1184: the membership executor, on the DEFAULT checker — its bound is a permission-set
// comparison, which an allow-all checker would answer "covered" for everything.
membershipExecutorContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-membership-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-82: every scope-role door's write recorded at a scope whose roles are its own, and nowhere else.
scopeMembershipContractSuite('adapter-sqlite', async ({ ownRoles }) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-membership-'));
  const host = new SqliteScopeHost({ dir, ownRoles });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1343 2b: a scope whose roles are its own reading its role definitions from the host's code, behind a switch.
declaredRolesContractSuite('adapter-sqlite', async ({ declared }) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-declared-roles-'));
  let on = declared;
  const host = new SqliteScopeHost({ dir, ownRoles: true, declaredRoles: { roles: DECLARED_ROLES_FIXTURE, when: () => on } });
  return {
    host,
    setDeclared: (value) => {
      on = value;
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2446: the role state a promote judges a release against, read as the Cloudflare host reads it.
roleStateContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-role-state-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    roleState: (t, s) => host.roleStateLocal(t, s),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2555: a restore judges the roles stored here now against the dump's seats. A pure-SQLite scope
// file keeps no role rows (they are this host's), so its dump says nothing of a seat's definition.
restoreRoleContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-restore-roles-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    roleState: (t, s) => host.roleStateLocal(t, s),
    dumpCarriesRoles: false,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2541: the vertical-side size reads hold the scope before they open its store.
sizeReadsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-size-reads-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    databaseSizeLocal: (s) => host.databaseSizeLocal(s),
    attachmentSizeLocal: (s) => host.attachmentSizeLocal(s),
    storeHoldsNothing: async (t, s) => !existsSync(join(dir, `${t}__${s}.sqlite`)),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// RFC wire-signing §4: the nonce store, the same on both adapters.
wireNonceContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-wire-nonce-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    claimWireNonceLocal: (t, s, n, u) => host.claimWireNonceLocal(t, s, n, u),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2544: the introspection reads hold the scope before they open its store, and a refusal creates no file.
introspectionReadsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-introspection-reads-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    ...introspectionReadsOf(host),
    storeHoldsNothing: async (t, s) => !existsSync(join(dir, `${t}__${s}.sqlite`)),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2430: the role doors and the declared module list, on the DEFAULT checker — the refusal must
// hold for a caller the bound would let through.
reservedRoleContractSuite('adapter-sqlite', async (options) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-reserved-role-'));
  // The box seals the secret of the connection the suite grants to.
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)), ...options });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// The permission suite runs against the DEFAULT checker (the tuple engine).
permissionContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-perm-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// The schedule suite needs the DEFAULT checker too — the whole point is that the
// system grant resolves through the real tuple engine, not an allow-all.
scheduleContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-sched-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}, (host, suspend, resumeBeforeCatch) => {
  // The pass opens the host's own system door, not the public one (K-64 judges a child there).
  const target = host as unknown as { openSystemScope: (...args: unknown[]) => Promise<unknown> };
  const original = target.openSystemScope.bind(host);
  let once = false;
  target.openSystemScope = async (...args) => {
    if (!once) {
      once = true;
      await suspend();
    }
    try {
      return await original(...args);
    } catch (error) {
      await resumeBeforeCatch?.();
      throw error;
    }
  };
  return () => { target.openSystemScope = original; };
}, (host, suspend) => {
  // Each fire opens its own system door, so the second open is after the first fire.
  const target = host as unknown as { openSystemScope: (...args: unknown[]) => Promise<unknown> };
  const original = target.openSystemScope.bind(host);
  let opened = 0;
  target.openSystemScope = async (...args) => {
    if (++opened === 2) await suspend();
    return original(...args);
  };
  return () => { target.openSystemScope = original; };
});

// Callers that overlap on one scope run a due schedule once: the host holds a claim per scope and
// schedule while it runs, and the claim lapses after `scheduleClaimMs`.
scheduleOverlapContractSuite('adapter-sqlite', async ({ scheduleClaimMs }) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-sched-overlap-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    ...(scheduleClaimMs !== undefined ? { scheduleClaimMs } : {}),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}, (host, hold) => {
  const target = host as unknown as { openSystemScope: (...args: unknown[]) => Promise<unknown> };
  const original = target.openSystemScope.bind(host);
  target.openSystemScope = async (...args) => {
    target.openSystemScope = original;
    await hold();
    return original(...args);
  };
  return () => { target.openSystemScope = original; };
});

// #1654: a composed engine's own schedule runs without the engine's SKU, and nothing else
// the exception could reach does. The DEFAULT checker, so the user-door case's role is real.
scheduleEntitlementContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-sched-sku-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2431: a scheduled pass reports the platform requests it enqueued. The DEFAULT checker, so
// the schedules act on the system grant they were seated.
let schedRequestHost: SqliteScopeHost | undefined;
schedulePlatformRequestsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-sched-request-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  schedRequestHost = host;
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}, async (tenant, scope, sql, params = []) => {
  const internals = schedRequestHost as unknown as {
    runtime(t: typeof tenant, s: typeof scope): { db: { prepare(q: string): { run(...a: unknown[]): unknown } } };
  };
  internals.runtime(tenant, scope).db.prepare(sql).run(...params);
});

// #1577: the resumable-run driver. The DEFAULT checker, for the same reason the
// schedule suite above wants one — a job's steps act through the system door, and
// what they may do has to resolve through the real tuple engine (an explicit
// `grantToSystem`, since this module declares no schedules to project one).
jobRunContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-jobs-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1666: the schedule kill switch. The DEFAULT checker — what the switch stops is a
// system principal's own `ctx.check`, which an allow-all would pass regardless.
systemSwitchContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-switch-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    refuseAdminRows: refuseAdminRowsOf(host),
    refuseSwitchRecord: refuseSwitchRecordOf(host),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1706: the peer door and the instance resolution. The DEFAULT checker, for the capability
// suite's reason: half of what the door pins is that a peer holds exactly its declared keys,
// and an allow-all checker would make every refusal in it pass for the wrong reason.
/** #2089: the kill-switch suites' outcome-row fault — a trigger on this host's directory. */
const execDirectorySql = (host: SqliteScopeHost, sql: string) =>
  (host as unknown as { directory: { exec(q: string): void } }).directory.exec(sql);

const refuseAdminRowsOf = (host: SqliteScopeHost) => async (scope: string, phase: string) => {
  const { create, drop } = adminRowFaultSql(scope, phase);
  execDirectorySql(host, create);
  return async () => execDirectorySql(host, drop);
};

const refuseSwitchRecordOf = (host: SqliteScopeHost) => async (scope: string, kind: 'system' | 'peer') => {
  const { create, drop } = switchRecordFaultSql(scope, kind);
  for (const sql of create) execDirectorySql(host, sql);
  return async () => { for (const sql of drop) execDirectorySql(host, sql); };
};

const peerFixture = (prefix: string) => async () => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    // #2030: the directory's tenant tuple, as a tenant-level grant writes it. No platform verb
    // grants a peer tenant-wide yet, so the fixture writes the row itself.
    seatTenantGrant: async (tenant: string, subject: string, permission: string) => {
      (host as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): void } } }).directory
        .prepare(
          `INSERT OR REPLACE INTO _substrat_tenant_tuples (tenant_id, subject, relation, object, expires_at)
           VALUES (?, ?, ?, ?, NULL)`,
        )
        .run(tenant, subject, `granted:${permission}`, `tenant:${tenant}`);
    },
    refuseAdminRows: refuseAdminRowsOf(host),
    refuseSwitchRecord: refuseSwitchRecordOf(host),
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
peerContractSuite('adapter-sqlite', peerFixture('substrat-peer-'));
verticalResolutionContractSuite('adapter-sqlite', peerFixture('substrat-resolve-'));

// #770: sub-transactions. The DEFAULT checker — the K-34 assertion turns on a real
// `ctx.check` recording an authorization, which an allow-all never does.
atomicContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-atomic-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-42 (#868): acting as a principal with the real actor preserved. The DEFAULT
// tuple checker, not allow-all — half of what this suite pins is that the door
// grants no authority of its own, and an allow-all checker would make the one
// test that proves it (a session against a principal who holds nothing) pass for
// the wrong reason.
// #1672: capabilities — authority carried by a secret. The DEFAULT tuple checker, for the
// reason the impersonation suite gives: half of what it pins is that the door grants no
// authority of its own, and an allow-all checker would make that pass for the wrong reason.
capabilityContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-cap-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1686: a principal's `become` capability — the bounded mint and revoke a member invite runs.
becomeMintContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-become-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    verbs: host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// The per-tenant blob store is the directory store each suite provisions.
const attachmentHostFixture = async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-cap-att-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    // K-43: the host's parsers, passed in at the composition root.
    attachmentExtractors: defaultAttachmentExtractors(),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};

// #1686: attachments through a capability — the same checker branch, reached through the
// attachment surface.
capabilityAttachmentContractSuite('adapter-sqlite', attachmentHostFixture);

// Upload links: a single-use URL minted in an operation, redeemed through the attachment write.
uploadLinkContractSuite('adapter-sqlite', attachmentHostFixture);
downloadLinkContractSuite('adapter-sqlite', attachmentHostFixture);

// #2314: the orphan-byte sweep over the per-tenant directory, with each put observable so a test
// can hold an upload between its bytes and its row.
const orphanSweepFixture = async (): Promise<OrphanSweepFixture> => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-orphan-sweep-'));
  let hook: ((key: string) => Promise<void>) | null = null;
  let ahead = 0;
  const raw = new Map<string, TenantBlobStore>();
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    clock: () => instant.parse(new Date(Date.now() + ahead).toISOString()),
    wrapBlobStore: (store, ref) => {
      raw.set(ref, store);
      return {
        ...store,
        put: async (key, body, opts) => {
          await store.put(key, body, opts);
          if (hook) await hook(key);
        },
      };
    },
  });
  return {
    host,
    // A store's ref names its tenant (`blob__<tenant>__…`). It is opened by the first call that
    // reaches it, so a store is looked up lazily, at each call.
    blobs: async (tenant) => {
      const of = (): TenantBlobStore => {
        const found = [...raw.entries()].find(([ref]) => ref.startsWith(`blob__${tenant}__`));
        if (!found) throw new Error(`no attachment store opened yet for ${tenant}`);
        return found[1];
      };
      return {
        put: (key, body, opts) => of().put(key, body, opts),
        get: (key) => of().get(key),
        delete: (key) => of().delete(key),
        list: (prefix) => of().list(prefix),
      };
    },
    afterPut: (next) => {
      hook = next;
    },
    clockAhead: (ms) => {
      ahead = ms;
    },
    // The ledger is the directory's; no public door writes an entry without a move behind it.
    recordCopy: async (tenant, scope, state) => {
      (host as unknown as { directory: Database.Database }).directory
        .prepare(`INSERT INTO scope_script_copies (tenant_id, scope_id, script_ref, move_id, state) VALUES (?, ?, 'old-script', ?, ?)`)
        .run(tenant, scope, ulid(), state);
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
orphanSweepContractSuite('adapter-sqlite', orphanSweepFixture);
// #2315: a retry of a redemption with its Idempotency-Key, against the same held, raw store.
uploadLinkReplayContractSuite('adapter-sqlite', orphanSweepFixture);

// #113: an attachment refusal reaches the caller typed — the pure adapter's half of the parity.
attachmentRefusalContractSuite('adapter-sqlite', attachmentHostFixture);
// K-85 (#4855): a second key on part of a scope, on every read path, the attachment surface included.
entityRequirementContractSuite('adapter-sqlite', attachmentHostFixture);
// #3434: a module's system principal removes a file, gated by the write or remove key.
systemAttachmentRemoveContractSuite('adapter-sqlite', attachmentHostFixture);
// #3140: a person's files ride the stub they act through.
stubAttachmentsContractSuite('adapter-sqlite', attachmentHostFixture);

// D-85 (#3752): a container-placed job's pass, run in-process against the same door.
containerPassContractSuite('adapter-sqlite', async (containerPasses) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-container-pass-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    containerPasses,
    passRecords: true,
  });
  return {
    host,
    // #3823: straight to the scope's own file, as a scope from before its module's job holds it.
    forgetJobSeats: async (tenant, scope, moduleId) => {
      const db = new Database(join(dir, `${tenant}__${scope}.sqlite`));
      db.prepare('DELETE FROM _substrat_tuples WHERE subject = ?').run(`system:${moduleId}`);
      db.close();
    },
    abandonRun: async (tenant, scope, runId) => {
      const db = new Database(join(dir, `${tenant}__${scope}.sqlite`));
      db.prepare("UPDATE _substrat_job_runs SET status = 'failed', lease_owner = NULL, lease_began_at = NULL, ended_at = updated_at WHERE id = ?").run(runId);
      db.close();
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2501: a scope's attachment bytes, from the upload to the storage gauge.
attachmentBytesContractSuite('adapter-sqlite', attachmentHostFixture);

// A kernel-written file event's subject: the record's person, else the person who acted.
fileEventSubjectContractSuite('adapter-sqlite', attachmentHostFixture);
subjectFileAccessContractSuite('adapter-sqlite', attachmentHostFixture);
subjectRequestAccessContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-subject-requests-'));
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
subjectRunAccessContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-subject-runs-'));
  const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1575: attachment text — extraction, the FTS5 index and the search gate on node SQLite.
attachmentTextContractSuite('adapter-sqlite', async (options = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-att-text-'));
  let host: SqliteScopeHost;
  try {
    host = new SqliteScopeHost({
      dir,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
      // K-43: the host's parsers, passed in at the composition root.
      attachmentExtractors: options.attachmentExtractors ?? defaultAttachmentExtractors(),
      attachmentTextBounds: options.attachmentTextBounds,
    });
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return {
    host,
    forgetAttachmentText: async (tenant, scope) => {
      // A second connection to the scope's file, as a scope from before extraction would read.
      const db = new Database(join(dir, `${tenant}__${scope}.sqlite`));
      try {
        db.prepare('DELETE FROM _substrat_search__attachment_text').run();
        db.prepare('DELETE FROM _substrat_job_runs WHERE module_id = ? AND job = ?').run(ATTACHMENT_TEXT_MODULE, ATTACHMENT_TEXT_JOB);
      } finally {
        db.close();
      }
    },
    recordUnsupported: async (tenant, scope, ids) => {
      // A second connection, as a host with no extractor for the type left the scope.
      const db = new Database(join(dir, `${tenant}__${scope}.sqlite`));
      try {
        const text = db.prepare(
          `UPDATE _substrat_search__attachment_text
              SET status = 'unsupported', extractor = NULL, body = NULL, body_bytes = NULL, truncated = 0,
                  detail = 'no extractor for this content type'
            WHERE attachment_id = ?`,
        );
        const run = db.prepare('DELETE FROM _substrat_job_runs WHERE module_id = ? AND job = ? AND instance = ?');
        db.transaction(() => {
          for (const id of ids) {
            text.run(id);
            run.run(ATTACHMENT_TEXT_MODULE, ATTACHMENT_TEXT_JOB, id);
          }
        })();
      } finally {
        db.close();
      }
    },
    plantIndexedAttachments: async (tenant, scope, rows) => {
      const db = new Database(join(dir, `${tenant}__${scope}.sqlite`));
      const at = '2026-10-01T00:00:00.000Z';
      try {
        const attachment = db.prepare(
          `INSERT INTO _substrat_attachments (id, entity_type, entity_id, filename, content_type, size, sha256, visibility, created_by, created_at)
         VALUES (?, 'item', ?, ?, 'text/plain', ?, ?, 'internal', 'planted', ?)`,
        );
        const text = db.prepare(
          `INSERT INTO _substrat_search__attachment_text (attachment_id, status, extractor, body, body_bytes, truncated, updated_at)
         VALUES (?, 'indexed', 'text', ?, ?, 0, ?)`,
        );
        db.transaction(() => {
          for (const r of rows) {
            const bytes = new TextEncoder().encode(r.text).length;
            attachment.run(r.id, r.entityId, r.filename, bytes, '0'.repeat(64), at);
            text.run(r.id, r.text, bytes, at);
          }
        })();
      } finally {
        db.close();
      }
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1672: the expiry TRANSITIONS, which need a clock the test can move — pure host only,
// like `grantExpiryContractSuite` (the DO host takes no clock, #956). The DO's own
// transitions are adapter-cloudflare's, by moving each stored instant behind its wall clock.
capabilityExpiryContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-cap-expiry-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, clock: clock.read });
  return {
    host,
    clock,
    verbs: host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

impersonationContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-imp-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #827: the derived FTS index. Allow-all checker — the suite is about what the
// index answers, and the permission gate over a search operation is the
// vertical's own `assertAllowed`, exercised by the demo scenario.
searchContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-search-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #901: an entity's version is the last event's ULID. Allow-all checker for the
// same reason as search — the subject is what the spine answers, not the gate
// over the operation asking.
entityVersionContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-version-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #800: the supported read of an entity's history. The DEFAULT checker, because
// the history half asserts K-34 `authorization` — the checks the emitting
// operation passed — and an allow-all cannot answer a real `ctx.check` at all
// (it interpolates the subject, which is a structured actor).
timelineContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-timeline-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #811: the same shape for `ctx.page`. Permission is likewise not this suite's
// subject — a page is a read, and the operation's own `assertAllowed` gates it.
listContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-list-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2066: the SQL digest each applied migration records, and the scope that ran other SQL.
migrationDigestContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-digest-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

/** A scope's own connection and migration memory, past `ctx.sql` — the harness's way in. */
const scopeRuntimeOf = (host: SqliteScopeHost | undefined, tenant: unknown, scope: unknown) =>
  (
    host as unknown as {
      runtime(t: unknown, s: unknown): {
        db: { prepare(q: string): { reader: boolean; all(...a: unknown[]): unknown[]; run(...a: unknown[]): unknown } };
        appliedMigrations: Set<string>;
      };
    }
  ).runtime(tenant, scope);

// #119: archive and trash. The DEFAULT checker: what is pinned is that the kernel checks the
// DECLARED key, which an allow-all checker would pass whether it was checked or not.
let stateHost: SqliteScopeHost | undefined;
entityStateContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-state-'));
    const host = new SqliteScopeHost({ dir });
    stateHost = host;
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  // The scope's own connection, past `ctx.sql`.
  async (tenant, scope, sql, params = []) => {
    scopeRuntimeOf(stateHost, tenant, scope).db.prepare(sql).run(...params);
  },
);

// #2090: an authored rebuild of a table the kernel derived onto, on the pure host's migration pass.
let rebuildHost: SqliteScopeHost | undefined;
const rebuildRuntime = (tenant: unknown, scope: unknown) => scopeRuntimeOf(rebuildHost, tenant, scope);
entityStateMigrationContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-rebuild-'));
    const host = new SqliteScopeHost({ dir });
    rebuildHost = host;
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  {
    sql: async (tenant, scope, sql) => {
      const stmt = rebuildRuntime(tenant, scope).db.prepare(sql);
      if (stmt.reader) return stmt.all() as Record<string, unknown>[];
      stmt.run();
      return [];
    },
    forget: async (tenant, scope, moduleId, version) => {
      const rt = rebuildRuntime(tenant, scope);
      rt.db.prepare('DELETE FROM _substrat_migrations WHERE module_id = ? AND version = ?').run(moduleId, version);
      rt.appliedMigrations.delete(`${moduleId}@${version}`);
    },
  },
);

// A text index whose content table is gone: the listing, the export, a copy and a restore go on without it.
let unreadableHost: SqliteScopeHost | undefined;
unreadableIndexContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-unreadable-'));
    const host = new SqliteScopeHost({ dir });
    unreadableHost = host;
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  {
    sql: async (tenant, scope, sql) => {
      const stmt = scopeRuntimeOf(unreadableHost, tenant, scope).db.prepare(sql);
      if (stmt.reader) return stmt.all() as Record<string, unknown>[];
      stmt.run();
      return [];
    },
  },
);

// #1773: the handlers the platform derives from a declaration, on node's SQLite. The DEFAULT
// checker: the derived check coming first is a permission property.
derivedHandlersContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-derived-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2166: the updated stamps the host holds on every write, on this adapter's SQL.
updatedStampsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-stamps-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #119 PR 2: the host's trash refusal, the link refusal and the purge horizon. The DEFAULT
// checker, for the suite above's reason: the refusal's ORDER is a permission property.
let trashHost: SqliteScopeHost | undefined;
entityTrashContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-trash-'));
    const host = new SqliteScopeHost({ dir });
    trashHost = host;
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  async (tenant, scope, sql, params = []) => {
    const internals = trashHost as unknown as {
      runtime(t: typeof tenant, s: typeof scope): { db: { prepare(q: string): { run(...a: unknown[]): unknown } } };
    };
    internals.runtime(tenant, scope).db.prepare(sql).run(...params);
  },
  {
    // This adapter has no RPC: its own door is the system stub and the host's private sweep.
    direct: {
      claimPurge: async (tenant, scope, operation, input) => {
        const system = await trashHost!.getSystemScope(moduleId.parse(TRASH_MODULE_ID), tenant, scope);
        // Every claim the stub could carry: an option, and an argument past its surface.
        const invoke = system.invoke as (...a: unknown[]) => Promise<unknown>;
        return invoke(operation, input, { purge: true }, true).then(
          () => 'ok',
          (e: unknown) => errorCodeOf(e) ?? 'unknown',
        );
      },
      runPurgeSweep: async (tenant, scope, operation) => {
        const internals = trashHost as unknown as {
          runPurgeSweep(m: string, t: typeof tenant, s: typeof scope, op: string): Promise<{ purged: number; skipped: number; held?: string }>;
        };
        return internals.runPurgeSweep(TRASH_MODULE_ID, tenant, scope, operation);
      },
      // The directory is this adapter's authority for both.
      holdLifecycle: async (tenant, scope, held) => {
        const staff = platformActorId.parse(ulid());
        await (held ? trashHost!.admin.suspendScope(staff, tenant, scope) : trashHost!.admin.unsuspendScope(staff, tenant, scope));
      },
      // Already the directory's: every scope row names its tenant.
      recordTenant: async () => undefined,
      unrecordedTenant: 'refused',
      markCopy: async (_tenant, scope) => {
        const internals = trashHost as unknown as { directory: { prepare(q: string): { run(...a: unknown[]): unknown } } };
        internals.directory.prepare(`UPDATE scopes SET kind = 'preview' WHERE scope_id = ?`).run(scope);
      },
    },
  },
);

restoredIntentsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-restored-intents-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  host.registerModule(mailWaitMod);
  for (const [name, op] of Object.entries(contractTestBareOps)) host.defineOperation(name, op);
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// A load runs the recorded erasures again before the scope serves, on the pure host.
let restoreErasureHost: SqliteScopeHost | undefined;
restoreErasureContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-restore-erasure-'));
    const host = new SqliteScopeHost({
      dir,
      checker: UNSAFE_allowAllChecker,
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    restoreErasureHost = host;
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  {
    // The marks live in the directory, read through the host's own connection.
    owed: async (_tenantId, scopeId) => {
      const directory = (restoreErasureHost as unknown as { directory: { prepare(sql: string): { get(...a: unknown[]): unknown } } }).directory;
      return (directory.prepare('SELECT COUNT(*) AS n FROM private_owed_scope_erasures WHERE scope_id = ?').get(scopeId) as { n: number }).n;
    },
    plantTombstones: async (tenantId, scopeId, subjects) => {
      const directory = (restoreErasureHost as unknown as { directory: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).directory;
      const at = new Date().toISOString();
      const insert = directory.prepare(
        'INSERT INTO _substrat_subject_keys (scope_id, subject_id, tenant_id, key_id, wrapped_dek, created_at, shredded_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)',
      );
      for (const subject of subjects) insert.run(scopeId, subject, tenantId, at, at);
    },
    // The gap between tries is kept per scope on the host, by its clock.
    failedAt: async (_tenantId, scopeId) => (restoreErasureHost as unknown as { owedFailedAt: Map<string, number> }).owedFailedAt.get(scopeId),
    ageFailure: async (_tenantId, scopeId) => {
      const failed = (restoreErasureHost as unknown as { owedFailedAt: Map<string, number> }).owedFailedAt;
      failed.set(scopeId, failed.get(scopeId)! - OWED_ERASURE_RETRY_GAP_MS);
    },
  },
);

// #2068: subject erasure inside a module's own tables. Allow-all: the erasure is a staff verb
// and the fixture's operations check nothing; what is pinned is what the erasure reaches.
let erasureHost: SqliteScopeHost | undefined;
subjectErasureContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-erasure-'));
    const host = new SqliteScopeHost({
      dir,
      checker: UNSAFE_allowAllChecker,
      // The key's survival is part of what a failed erasure must leave, so a sealed copy exists.
      secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
    });
    erasureHost = host;
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  // The scope's own connection, past `ctx.sql` — the FTS shadow tables and the outbox.
  async (tenant, scope, sql, params = []) => {
    const internals = erasureHost as unknown as {
      runtime(t: typeof tenant, s: typeof scope): { db: { prepare(q: string): { all(...a: unknown[]): unknown[] } } };
    };
    return internals.runtime(tenant, scope).db.prepare(sql).all(...params);
  },
);

// D-74: subject access reads what erasure reaches, proven against this host's own erasure.
subjectAccessContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-access-'));
  const host = new SqliteScopeHost({
    dir,
    checker: UNSAFE_allowAllChecker,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2817: bind links — an existing member bound to a record by a link their own session presents.
let bindLinkHost: SqliteScopeHost | undefined;
bindLinkContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-bind-link-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    bindLinkHost = host;
    return {
      host,
      verbs: host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  async (tenant, scope, sql, params = []) => {
    const statement = scopeRuntimeOf(bindLinkHost, tenant, scope).db.prepare(sql);
    if (statement.reader) return statement.all(...params);
    statement.run(...params);
    return [];
  },
);

// #1686: binding invites — the DEFAULT tuple checker, since the bound under test is the checker's.
let bindingHost: SqliteScopeHost | undefined;
bindingInviteContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-binding-'));
    const host = new SqliteScopeHost({ dir, secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)) });
    bindingHost = host;
    return {
      host,
      verbs: host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  // The scope's own connection, past `ctx.sql` — a trigger to fault the grant, a tuple only the
  // kernel could write. A statement that returns no rows is run, not read.
  async (tenant, scope, sql, params = []) => {
    const statement = scopeRuntimeOf(bindingHost, tenant, scope).db.prepare(sql);
    if (statement.reader) return statement.all(...params);
    statement.run(...params);
    return [];
  },
);

// A copied scope keeps its tables, indexes, triggers and views.
schemaCarryContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-schema-carry-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}, [], { lateModules: true });

// #2820: a module's own index and triggers across a restore.
moduleObjectsContractSuite(
  'adapter-sqlite',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'substrat-objects-'));
    const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
    return {
      host,
      cleanup: async () => {
        await host.close();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  },
  { audited: true },
);

// A table with generated columns across export, restore and copy.
generatedColumnsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-generated-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// Each kind of value SQLite stores, across export, restore, copy and snapshot.
dumpValuesContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-dump-values-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2068 r5: commented migration DDL, then a DROP COLUMN of the last column.
migrationCommentsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-comments-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2553: the applied-migrations read answers with every row, past the 100 it once stopped at.
manyMigrationsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-many-migrations-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// The same read on a clock that never moves: every migration of a pass is stamped with one instant,
// so only the order they were written in says which ran last (the DO host takes no clock, #956).
overCapMigrationsContractSuite('adapter-sqlite, one instant', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-many-migrations-tied-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, clock: manualClock().read });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #115: the data-loss fence — a refused migration fails the scope closed, rows intact.
migrationFenceContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-fence-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #893: the declared `input` is parsed by the HOST, before guards and handler.
// The DEFAULT checker: the fixture's handlers run a real `ctx.check`, and
// allow-all cannot answer one — it builds its synthetic proof by interpolating
// the subject, which is a structured actor.
inputParseContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-parse-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #4361: many reads over one moment. The DEFAULT checker, for the refusal among them.
readTogetherContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-together-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #954: the spine guard on ctx.sql. Allow-all checker — the module's forge
// operations check nothing, because what is being pinned is the connection, not
// the permission in front of it.
spineGuardContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-spine-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1741: the SQL limits a Durable Object enforces on ctx.sql — here the pure host enforces
// them itself (`guardSqlLimits`), so a vertical's suite fails where production would.
sqlLimitsContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-sqllimits-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #956: a timed grant expires against the HOST's clock. The DEFAULT checker, on a
// manual clock the suite moves — the subject is that the checker's `expires_at`
// judgement reads `options.clock` and not `new Date()`. Mounted here and not on the
// Cloudflare adapter: the DO reads the wall clock and no option reaches it (the
// suite header says why), so a mount there would be a fact the adapter cannot show.
grantExpiryContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-expiry-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, clock: clock.read });
  return {
    host,
    clock,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

supportGrantContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-support-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// D-92 Q3: a support grant ends against the HOST's clock. SQLite only, for the reason above.
supportGrantExpirySuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-support-expiry-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, clock: clock.read, checker: UNSAFE_allowAllChecker });
  return {
    host,
    clock,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1234: a facet bucket's `lastSeen` is the LATEST event in it. Mounted here and not
// on the Cloudflare adapter for the same reason as the suite above: the DO stamps
// `occurred_at` from a clock no host option reaches, and without control of time MIN
// and MAX return the same string. The suite header carries the full argument.
facetRecencyContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-recency-'));
  const clock = manualClock();
  const host = new SqliteScopeHost({ dir, clock: clock.read });
  return {
    host,
    clock,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #129: optimistic concurrency, on the DEFAULT checker. The suite grants a real
// role, because a precondition that only ever runs behind an allow-all has not
// been shown to run in the order the contract claims — before the guards, and
// after the permission check that would otherwise have refused the caller first.
concurrencyContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-conc-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #116: request idempotency, on the DEFAULT checker for the same reason the
// suite above uses one — a recording written behind an allow-all has not been
// shown to be written after the permission check that guards it.
idempotencyContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-idem-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1746: the per-request record's scope half — what an invocation itself emitted, and which
// kind of subject its stub acts as.
emittedReportContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-emitted-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1901: async work's invocation lines, read off both sinks a deployment leaves at the console.
asyncLogContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-asynclog-'));
  const lines: InvocationLogLine[] = [];
  const logs: ModuleLogLine[] = [];
  const host = new SqliteScopeHost({
    dir,
    logSink: (line) => logs.push(line),
    invocationLineSink: (line) => lines.push(line),
  });
  return {
    host,
    lines: () => lines,
    logs: () => logs,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-61: the address an operation reads, and every door that must answer null.
verifiedEmailContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-address-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-63: the profile copy module code reads, through the reader a dev server hands this host.
personProfileContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-profile-'));
  const host = new SqliteScopeHost({ dir, personProfiles: contractPersonProfiles });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1746/#1747: ctx.log — what the host stamps on a module's line. The sink is the host
// option a deployment leaves at its console default.
moduleLogContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-log-'));
  const lines: ModuleLogLine[] = [];
  const host = new SqliteScopeHost({ dir, logSink: (line) => lines.push(line) });
  return {
    host,
    logs: () => lines,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #3161: a person acting through another app, capped by the delegated scope.
delegationCeilingContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-ceiling-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2387: a declared-permission operation that asks nothing, recorded through the log sink.
checkTallyContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-tally-'));
  const lines: ModuleLogLine[] = [];
  const host = new SqliteScopeHost({ dir, logSink: (line) => lines.push(line) });
  return {
    host,
    logs: () => lines,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #2993: a scope runs only its type's modules, and its type is fixed when it is provisioned.
scopeTypesContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-types-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker, permissions: SCOPE_TYPE_PERMISSIONS });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
// #2995: the parent link, the door into a child, and a lifecycle that follows the link. The real
// checker, not the allow-all one above: the suite holds that a role at the parent grants nothing in a child.
childScopesContractSuite('adapter-sqlite', async (scopeStores) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-child-scopes-'));
  const host = new SqliteScopeHost({ dir, scopeStores, permissions: SCOPE_TYPE_PERMISSIONS });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
// K-64: a parent and its children run on one script, judged in the write that moves one of them.
scopeFamilyContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-family-'));
  const host = new SqliteScopeHost({ dir, permissions: SCOPE_TYPE_PERMISSIONS });
  for (const mod of SCOPE_TYPE_MODULES) host.registerModule(mod);
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
untypedScopeTypeContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-scope-types-none-'));
  const host = new SqliteScopeHost({ dir, checker: UNSAFE_allowAllChecker });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-63 (#3624): an erasure owed to a master's dependent is kept until its door answers.
dependentErasureContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-dependents-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// D-85 (#3752): `ctx.jobs.start` in the operation's transaction, and a declared job with no handler
// failed on its record. The default checker: the start key is the caller's own check.
jobStartContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-job-start-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// K-68 3f: the admin log narrowed to one app, what was installed of it and when.
adminLogAppSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-admin-log-app-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// D-94: a contract the platform calls, answered as the offering module with the keys its offer seated.
platformContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-platform-contract-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// Track C process v0: a process job's run records its starter, holds the entity its operation
// addresses, and runs each step as the starter, re-checked before the step.
processContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-process-'));
  const host = new SqliteScopeHost({
    dir,
    secretBox: webCryptoSecretBox('test-key', new Uint8Array(32).fill(7)),
  });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #1343 2b: a host holding its entitlements as a constant of its code, behind a switch.
declaredEntitlementsContractSuite('adapter-sqlite', async ({ declared }) => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-declared-entitlements-'));
  let on = declared;
  const host = new SqliteScopeHost({ dir, declaredEntitlements: { keys: DECLARED_ENTITLEMENTS_FIXTURE, when: () => on } });
  return {
    host,
    setDeclared: (value) => {
      on = value;
    },
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});

// #37: a subject erasure the platform owes is kept until it lands.
owedErasureContractSuite('adapter-sqlite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'substrat-owed-erasures-'));
  const host = new SqliteScopeHost({ dir });
  return {
    host,
    cleanup: async () => {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
});
