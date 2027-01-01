// Type the bindings the contract tests reach through `cloudflare:test`'s `env`.
declare namespace Cloudflare {
  interface Env {
    SCOPE: DurableObjectNamespace;
    /** #1686: vertical-auth's identity directory — owner-claim.test.ts. */
    AUTH: DurableObjectNamespace<import('@substrat-run/vertical-auth').IdentityDO>;
    CONTROL_PLANE: DurableObjectNamespace;
    /** #3466: the directory behind its written RPC surface — listed-control-plane.test.ts. */
    LISTED_CONTROL_PLANE: DurableObjectNamespace;
    /** K-68 (directory split), step 3a: the registry and the per-tenant directory object. */
    DIRECTORY_REGISTRY: DurableObjectNamespace<import('../src/directory-objects.js').DirectoryRegistryDO>;
    TENANT_DIRECTORY: DurableObjectNamespace<import('../src/directory-objects.js').TenantDirectoryDO>;
    APP_INSTALL_INDEX: DurableObjectNamespace<import('../src/app-install-index.js').AppInstallIndexDO>;
    /** #3395: the directory with the routing read model on, and the KV namespace it publishes to. */
    ROUTES_CONTROL_PLANE: DurableObjectNamespace;
    TEST_ROUTES: KVNamespace;
    /** K-68 step 3b: the directory with the dual-write to the registry and tenant objects on. */
    MIRROR_CONTROL_PLANE: DurableObjectNamespace<import('../src/control-plane-do.js').ControlPlaneDO>;
    /** K-68 step 3c: the directory with the dual-write and the backfill on, with small pages. */
    BACKFILL_CONTROL_PLANE: DurableObjectNamespace<import('../src/control-plane-do.js').ControlPlaneDO>;
    /** K-68 step 3e: the same, with the registry deciding each flip (`DIRECTORY_CUTOVER_AUTHORITY=registry`). */
    REGISTRY_CUTOVER_CONTROL_PLANE: DurableObjectNamespace<import('../src/control-plane-do.js').ControlPlaneDO>;
    /** #1899: the schedule suite's own directory — its sweep counts every active scope in it. */
    SCHED_CONTROL_PLANE: DurableObjectNamespace;
    /** …and its scopes, which read SCHED_CONTROL_PLANE as their directory. */
    SCHED_SCOPE: DurableObjectNamespace;
    /** Scopes whose migration fails closed — migration-failure.test.ts. */
    BROKEN_SCOPE: DurableObjectNamespace;
    /** The alarm-driven platform-sweep trigger — platform-sweeper.test.ts. */
    SWEEPER: DurableObjectNamespace;
    /** …and one whose every pass throws whole. */
    BROKEN_SWEEPER: DurableObjectNamespace;
    /** The sweeper tests' own directory + scope namespaces (the directory its own class, #1899). */
    SWEEP_SCOPE: DurableObjectNamespace;
    SWEEP_CONTROL_PLANE: DurableObjectNamespace;
    /** #1242: the version identity the deploy would inject — version-stamp.test.ts. */
    SUBSTRAT_VERSION_ID: string;
    /** #2209: the scope-store door's counter, bound the way a push would name it. */
    SUBSTRAT_STORE_GRAPH: DurableObjectNamespace;
    /** The CP-less scope-local sweep trigger (#461) — scope-sweeper.test.ts… */
    SCOPE_SWEEPER: DurableObjectNamespace;
    TICK_SWEEPER: DurableObjectNamespace;
    /** K-69: the sweeper's net over a fake host (sweep-net.test.ts), and over the first-due scopes (cadence-due.test.ts). */
    NET_SWEEPER: DurableObjectNamespace;
    SLEEP_NET_SWEEPER: DurableObjectNamespace;
    FIRST_DUE_NET_SWEEPER: DurableObjectNamespace;
    /** …and its own scope namespace (same ScopeDO class, no directory). */
    LOCAL_SWEEP_SCOPE: DurableObjectNamespace;
    /** #938: the live-read scope class, carrying only `liveMod` — live-reads.test.ts. */
    LIVE_SCOPE: DurableObjectNamespace;
    /** #3466: the same class behind its listed RPC surface — listed-scope-object.test.ts. */
    LISTED_LIVE_SCOPE: DurableObjectNamespace;
    /** #4361 row 6: the contract-test scope with signals for reads on — read-signals.test.ts. */
    SIGNALS_SCOPE: DurableObjectNamespace;
    OWN_ROLES_SCOPE: DurableObjectNamespace;
    /** #1343 2b: the own-roles scope reading its role definitions from code — the declared-roles suite. */
    DECLARED_ROLES_SCOPE: DurableObjectNamespace;
    /** #2055: the scope class carrying only `causedByMod` — the caused-by contract suite. */
    CAUSED_BY_SCOPE: DurableObjectNamespace;
    /** #1705: the cross-vertical suite's two deployments and their own directory. */
    CRM_SCOPE: DurableObjectNamespace;
    BOARD_SCOPE: DurableObjectNamespace;
    VE_CONTROL_PLANE: DurableObjectNamespace;
    /** #1710: three pushed versions' scripts, one namespace each, and their directory. */
    PC_V1_SCOPE: DurableObjectNamespace;
    PC_V2_SCOPE: DurableObjectNamespace;
    PC_V3_SCOPE: DurableObjectNamespace;
    /** #2450: a module whose erasure hook leaves a read open (capture-catchup.test.ts). */
    EC_SCOPE: DurableObjectNamespace;
    PC_CONTROL_PLANE: DurableObjectNamespace;
    /** The preview directory's own scopes (#1899). */
    PC_SCOPE: DurableObjectNamespace;
    /** #1705 PR 2: the kick coalescer (recording, throwing, real) and the log its passes write. */
    KICK_TEST: DurableObjectNamespace;
    KICK_THROW: DurableObjectNamespace;
    KICK_REAL: DurableObjectNamespace;
    KICK_LOG: DurableObjectNamespace;
    KICK_SLOW: DurableObjectNamespace;
    /** #3365: the coalescer that runs passes from its alarm only. */
    KICK_ALARM: DurableObjectNamespace;
    /** K-69, step 4.2: a connection's own sweep object, owned and handed back — connection-sweep-do.test.ts. */
    CONNECTION_SWEEP_TEST: DurableObjectNamespace;
    CONNECTION_SWEEP_UNOWNED: DurableObjectNamespace;
    CONNECTION_SWEEP_LIMITED: DurableObjectNamespace;
    CONNECTION_SWEEP_SHARED: DurableObjectNamespace;
    /** K-69's safety net (#3540): the tenant due index, and due-work objects noting into it (tenant-due-index.test.ts). */
    TENANT_DUE_INDEX_TEST: DurableObjectNamespace;
    TENANT_DUE_INDEXED_WORK: DurableObjectNamespace;
    TENANT_DUE_METER_WORK: DurableObjectNamespace;
    TENANT_DUE_BROKEN_INDEX_WORK: DurableObjectNamespace;
    /** …and the nudge's two fleets, each noting into an index of its own (tenant-due-nudge.test.ts). */
    TENANT_DUE_NUDGE_FLEET: DurableObjectNamespace;
    TENANT_DUE_NUDGE_BOUNDS: DurableObjectNamespace;
    /** …and K-69's order, the note before the arm, over an index the test makes fail (tenant-due-note-first.test.ts). */
    TENANT_DUE_FAULTY_INDEX: DurableObjectNamespace;
    TENANT_DUE_NOTE_FIRST_WORK: DurableObjectNamespace;
    TENANT_DUE_HELD_RUN_WORK: DurableObjectNamespace;
    /** #2450 step 2: the background copy's job object (copy-job-do.test.ts). */
    COPY_JOB_TEST: DurableObjectNamespace;
    COPY_JOB_SHORT: DurableObjectNamespace;
    COPY_JOB_RETRY: DurableObjectNamespace;
    /** #1898: a migration with a foreign key to the spine, and its twin — spine-references.test.ts. */
    SPINE_PARENT_SCOPE: DurableObjectNamespace;
    OWN_PARENT_SCOPE: DurableObjectNamespace;
    /** #2066: migrations that reach for the journal — migration-digest-upgrade.test.ts. */
    JOURNAL_FENCE_DROP_SCOPE: DurableObjectNamespace;
    JOURNAL_WRITE_SCOPE: DurableObjectNamespace;
    SPINE_SHADOW_SCOPE: DurableObjectNamespace;
    SPINE_DROP_SCOPE: DurableObjectNamespace;
    /** #113: a wiped carried copy whose module set has no migrations — attachments.test.ts. */
    WIPED_COPY_SCOPE: DurableObjectNamespace;
    /** #2263: peerMod narrowed / without the caller — peer-local.test.ts. */
    NARROWED_PEER_SCOPE: DurableObjectNamespace;
    REMOVED_PEER_SCOPE: DurableObjectNamespace;
    /** D-83: ScopeDO under its own namespace, the next version an environment is carried to — environment-peer-cap.test.ts. */
    CARRIED_SCOPE: DurableObjectNamespace;
    /** #2349: scopes held to the stored migration set digest a test sets — migration-set-check.test.ts. */
    SET_CHECK_SCOPE: DurableObjectNamespace;
    /** K-69: scopes whose version identity the test moves — reconcile-on-wake.test.ts. */
    WAKE_VERSION_SCOPE: DurableObjectNamespace;
    METERED_SCOPE: DurableObjectNamespace;
    UNMETERED_SCOPE: DurableObjectNamespace;
    METER_PROBE: DurableObjectNamespace;
    METERED_BROKER: DurableObjectNamespace;
    UNBOUND_PROBE: DurableObjectNamespace;
    METERED_REGISTRY: DurableObjectNamespace;
    METERED_CP: DurableObjectNamespace;
    /** K-69: scopes that wake themselves for their pending work — scope-wake.test.ts. */
    WAKE_SCOPE: DurableObjectNamespace;
    /** #3540: scopes whose purges are due by event, and the sweeper their alarm asks — purge-due.test.ts. */
    PURGE_DUE_SCOPE: DurableObjectNamespace;
    PURGE_DUE_SWEEPER: DurableObjectNamespace;
    SEARCH_PROOF_SCOPE: DurableObjectNamespace;
    /** K-69: `CadenceDueScopeDO` and `CadenceDueSweeperDO` — cadence-due.test.ts. */
    CADENCE_DUE_SCOPE: DurableObjectNamespace;
    CADENCE_DUE_SWEEPER: DurableObjectNamespace;
    /** K-69, K-74: `FirstDueScopeDO`, executor first attempts on the alarm — cadence-due.test.ts. */
    FIRST_DUE_SCOPE: DurableObjectNamespace;
    /** K-69: `SelfDueScopeDO` and `SelfDuePlainScopeDO`, no sweeper bound — self-visit.test.ts. */
    SELF_DUE_SCOPE: DurableObjectNamespace;
    SELF_DUE_PLAIN_SCOPE: DurableObjectNamespace;
    /** Two scripts of one app a scope is moved between — moved-scope-reconcile.test.ts. */
    MOVED_FROM_SCOPE: DurableObjectNamespace;
    MOVED_TO_SCOPE: DurableObjectNamespace;
    MOVE_WINDOW_A_SCOPE: DurableObjectNamespace;
    MOVE_WINDOW_B_SCOPE: DurableObjectNamespace;
    /** #2993 part 3: scopes of a class that declares two scope types — scope-types.test.ts. */
    SCOPE_TYPES_SCOPE: DurableObjectNamespace;
    /** K-74: scopes over the recording broker, over the holding broker, and with none bound; the two brokers. */
    BROKER_SCOPE: DurableObjectNamespace;
    HOLDING_BROKER_SCOPE: DurableObjectNamespace;
    UNBROKERED_SCOPE: DurableObjectNamespace;
    TEST_DELIVERY_BROKER: DurableObjectNamespace;
    HOLDING_DELIVERY_BROKER: DurableObjectNamespace;
    /** K-74 (A4): the broker the policy suite drives. */
    POLICY_DELIVERY_BROKER: DurableObjectNamespace;
    /** #3474: a scope and broker with broker telemetry bound to a recorder. */
    TELEMETRY_BROKER_SCOPE: DurableObjectNamespace;
    TELEMETRY_DELIVERY_BROKER: DurableObjectNamespace;
    /** #3472: a broker whose env is the script the uploader built for its app. */
    LAKE_PIPELINE_DELIVERY_BROKER: DurableObjectNamespace;
    RELAY_SENDER_BROKER: DurableObjectNamespace;
    RELAY_RECEIVER_BROKER: DurableObjectNamespace;
    /** #3492: the relay verticals' scopes, their directory, and the brokers relaying through them. */
    RELAY_SENDER_SCOPE: DurableObjectNamespace;
    RELAY_RECEIVER_SCOPE: DurableObjectNamespace;
    RELAY_CONTROL_PLANE: DurableObjectNamespace;
    REAL_RELAY_SENDER_BROKER: DurableObjectNamespace;
    REAL_RELAY_RECEIVER_BROKER: DurableObjectNamespace;
    /** #3471 (A5): the platform's broker wiring and its scopes; the supplied forwarding class and its scopes. */
    SHADOW_BROKER_SCOPE: DurableObjectNamespace;
    SHADOW_WAKE_SCOPE: DurableObjectNamespace;
    SHADOW_DELIVERY_BROKER: DurableObjectNamespace;
    /** #3491: the platform broker with the relay's hosted transport bound to a stand-in. */
    RELAY_BOUND_BROKER: DurableObjectNamespace;
    SUPPLIED_BROKER_SCOPE: DurableObjectNamespace;
    SUPPLIED_DELIVERY_BROKER: DurableObjectNamespace;
    /** #2498: a real R2 bucket for the streamed upload — attachment-stream.test.ts. */
    STREAM_BUCKET: R2Bucket;
  }
}

/** Vite's `?raw` import: a file's text, for the source assertions in directory-split-inventory.test.ts. */
declare module '*?raw' {
  const text: string;
  export default text;
}
