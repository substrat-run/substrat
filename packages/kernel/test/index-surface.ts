/**
 * Every value `@substrat-run/kernel`'s index exports, sorted (#1978). Maintained by hand, and
 * held to the index by `index-surface.test.ts`.
 *
 * Each export is published surface that the additive-only rule then freezes, so the list is
 * meant to change only on purpose: a name added here is a name a reviewer agreed the kernel
 * should promise. Types are not listed; they are erased at run time and stay nameable.
 */
export const INDEX_VALUE_EXPORTS = [
  // #3481: the directory lake's projection of the admin and access logs.
  'ACCESS_LOG_LAKE_KEEP',
  // K-73: the platform's bookkeeping reads as one access row a pass; both adapters write it.
  'ACCESS_SUMMARY_METHOD',
  'ACTIVE_CONTENT_TYPES',
  // K-70: the admin log's whole archive in the lake, sealed per owner.
  'ADMIN_ARCHIVE_KEYS_DDL',
  'ADMIN_LOG_INDEXES_SQL',
  'ADMIN_LOG_INDEX_DDL',
  'ADMIN_LOG_LAKE_KEEP',
  // The bound of a host's `afterScopeReturns`, and with it the function that runs one; both adapters call it.
  'AFTER_SCOPE_RETURNS_MS',
  // K-70: the records an admin row is the source of, caught up in the unit that writes it; both adapters run them.
  // D-88: a paused scope is read-only and runs no background work; both read the delivered pause.
  'ALLOWANCE_PAUSE_REASON',
  'ALL_ADMIN_RECORD_CATCH_UPS',
  'APP_DECLARATIONS_FORMAT',
  // D-83 (#3530 step 3): an app's environments, one rule both adapters' directories run.
  'APP_ENVIRONMENTS_DDL',
  // D-93 Q3: the connector recordings an environment holds, a column both adapters' directories carry.
  'APP_ENVIRONMENT_CONNECTOR_RECORDINGS_COLUMNS',
  // D-83 with K-65: the scripts a listed app's environment left for a newer major, a column both adapters carry.
  'APP_ENVIRONMENT_EARLIER_MAJORS_COLUMNS',
  // #3530 step 6: an environment's choice of outside effects, a column both adapters' directories carry.
  'APP_ENVIRONMENT_EFFECTS_COLUMNS',
  'APP_ENVIRONMENT_PEER_PAIRS_COLUMNS',
  'APP_ENVIRONMENT_PEER_RECORDINGS_COLUMNS',
  // #3530 step 4: an environment's own serving script, its columns and the route join both adapters read.
  'APP_ENVIRONMENT_SERVING_COLUMNS',
  'APP_ENVIRONMENT_SETTINGS_COLUMNS',
  'ASYNC_LINES_PER_PASS',
  // #2501: a scope's attachment bytes, the one statement both adapters read them with.
  'ATTACHMENT_BYTES_SQL',
  'ATTACHMENT_CONDEMNED',
  'ATTACHMENT_CONDEMNED_DDL',
  'ATTACHMENT_SEARCH_OWNERS_SQL',
  'ATTACHMENT_SEARCH_OWNER_MAX',
  'ATTACHMENT_SEARCH_SQL',
  'ATTACHMENT_SEARCH_TOO_MANY_OWNERS',
  'ATTACHMENT_SWEEP_LICENCE_DDL',
  'ATTACHMENT_SWEEP_LICENCE_TABLE',
  'ATTACHMENT_TEXT_BACKFILL_BATCH',
  'ATTACHMENT_TEXT_BACKFILL_JOB',
  // Track B: the backfill walk a scope runs now, which also queues a `pending` row nothing is coming for.
  'ATTACHMENT_TEXT_BACKFILL_WALK',
  'ATTACHMENT_TEXT_DDL',
  'ATTACHMENT_TEXT_JOB',
  'ATTACHMENT_TEXT_MODULE',
  // #1575 follow-up: the recheck re-queues `unsupported` once an extractor reads it; both adapters run it.
  'ATTACHMENT_TEXT_RECHECK_JOB',
  'ATTACHMENT_TEXT_TAKE_MAX_ROWS',
  'AUDITED_CHANGE_ACTIONS',
  // K-73: the summary both adapters keep while it is open.
  'AccessSummary',
  // K-73: the slot every host of one pass shares, so the pass writes one row.
  'AccessSummarySlot',
  'BACKFILL_MOVE_ID',
  // #4315 (§5.8): how long a revoke waits for the work done as the connection before it; both adapters read it.
  'BEFORE_CONNECTIONS_END_MS',
  'BILLING_ROLLUP_RETENTION_MONTHS',
  'BIND_EXPORT_BREAK_REFUSAL',
  // K-65 (#3539): a listed app's promote ranked major is refused within its major.
  'BREAKING_WITHIN_MAJOR_REASON',
  // #3474: what a broker counts exactly, and the least time between two ships of its counts to the lake.
  'BROKER_COUNT_OUTCOMES',
  'BROKER_COUNT_SHIP_MS',
  // #3474: the broker telemetry's published Analytics Engine layout, and the binding both sides write through.
  'BROKER_DATA_POINT_LAYOUT',
  // #3472: the broker's delivery events for the lake's own stream: its binding, steps and bounds.
  'BROKER_DELIVERY_EVENT_MAX_MS',
  'BROKER_DELIVERY_EVENT_RETRY_MS',
  'BROKER_DELIVERY_EVENT_SHIP_BATCH',
  'BROKER_DELIVERY_EVENT_STEPS',
  'BROKER_DELIVERY_LAKE_BINDING',
  // K-74: how long a broker with no receiver holds a message; the Durable Object broker arms its prune on it.
  'BROKER_HELD_RETENTION_MS',
  // #3474: the Pipelines binding a broker ships its exact counts through.
  'BROKER_LAKE_BINDING',
  // B18: the room a broker-live scope keeps for its own operations' intents, apart from routed deliveries.
  // #3877: how many waiting deliveries a queue read returns when it names no limit.
  'BROKER_QUEUE_DEFAULT_LIMIT',
  'BROKER_TELEMETRY_BINDING',
  // K-74 (A4): the platform's pause, slow-down and retention for every receiver, production's values.
  'BROKER_TIMING',
  // K-74 (#3469): the longest a request waits for its reply at the requesting broker.
  'BROKER_WAIT_MAX_MS',
  'BUILD_USAGE_RETENTION_DAYS',
  // K-74 (#3469): broker to broker and request-reply, one implementation both adapters' brokers run.
  'BrokerRelay',
  // K-74: the broker's own tables and statements, shared so both adapters' brokers cannot drift.
  'BrokerStore',
  // #3474: a broker's reporter — a point per step, its state on change; both adapters' brokers.
  'BrokerTelemetry',
  // K-69 (#3540): the cadence switch's binding and value; the uploader binds it and the scope host reads it.
  'CADENCE_DUE_BINDING',
  'CADENCE_DUE_BY_ALARM',
  'CANCELLED_JOB_NOTE',
  'CAPABILITY_BECOME_MINT_OPERATION',
  // #2817: a principal's bind link mint — the pseudo-operation, the bound, and the write.
  'CAPABILITY_BIND_MINT_OPERATION',
  'CAPABILITY_DDL',
  'CAPABILITY_EXCHANGE_OPERATION',
  'CAPABILITY_SESSION_PRUNE_BATCH',
  'CARRIED_AWAY_KEY',
  // K-64: what to do about a child that keeps its parent where it is, said alike by the store and the control plane.
  'CHILD_WAYS',
  // #3108: the guard a seeded preview's persona link is behind.
  'CLEAN_ROOM_COPY_SQL',
  // #3471 (A5): how many messages per scope one comparison read pairs.
  // #3568: a settled email intent's message, cleared when its sender asked.
  'CLEARED_EMAIL_MARKER',
  // #3471 (A5): how many differing ids a comparison names.
  // #3471 (A5): how many scopes one comparison read covers.
  // #2732: the live-connection key, owner included, as both adapters build it.
  'CONNECTIONS_LIVE_INDEX',
  // The connection grants taken back on one scope, read over either adapter's directory.
  'CONNECTION_GRANTS_TAKEN_BACK_SQL',
  // #5412: the health line's write-on-change rule, one for both hosts (the SQL and the window).
  'CONNECTION_USE_WINDOW',
  'CONNECTOR_DISPATCH_REQUESTED_BY',
  // #4141: the text of the row a connection gets when no scope it lands in is active.
  'CONNECTOR_SWEEP_SCOPES_INACTIVE',
  // One read of each connection's run of failed sweeps, for both adapters: the statement, its row, its bound.
  'CONNECTOR_SWEEP_STREAK_MAX',
  'CONNECT_LINKS_DDL',
  'CONTAINER_OBJECT_CLASS',
  // D-85 (#3752): the container pass's door, its local runner and the box's registry, which both adapters reach.
  'CONTAINER_PASSES_KEY',
  'CONTAINER_PASS_DOOR_HOST',
  'CONTAINER_SCRIPT_PREFIX',
  'CONTINUATION_POSITION_CAP',
  'COPY_BACKFILL_SCOPE_SQL',
  'COPY_BACKFILL_SQL',
  'COPY_BACKFILL_SUPERSEDE_SQL',
  'COPY_CLAIM_SQL',
  'COPY_EXPIRED_FOR_TENANT_SQL',
  'COPY_EXPIRED_SQL',
  'COPY_MARK_CLEARED_KEY',
  'COPY_MOVE_CONFIRM_SQL',
  'COPY_MOVE_LIVE_PREDICATE',
  // #2450: a copy longer than one lease renews it, in the SQL both adapters' directories run.
  'COPY_MOVE_RENEW_SQL',
  // The ledger refuses a second move of an install while one is open: both adapters judge it in the write that records one.
  'COPY_OPEN_MOVES_SQL',
  'COPY_ORIGIN_DDL',
  'COPY_RESTORE_FENCE_LAPSED',
  // #5537: the settle guard both adapters share, and the stranded entry a reap writes for a script no move named.
  'COPY_SETTLE_GUARD_SQL',
  'COPY_SIGN_IN_RECORDS_INSERT_SQL',
  'COPY_STRAND_INSERT_SQL',
  'COST_ROLLUP_DDL',
  'COST_ROLLUP_LIMIT_DEFAULT',
  'COST_ROLLUP_LIMIT_MAX',
  // D-81 (#3626): the credential-bound fetch a connector's fetch is held to, and its refusal.
  'CREDENTIAL_WATCH_MIN_LENGTH',
  // K-65 (#3539 part 3): a move between majors judged first, a cross-major bind refused, an install's notice.
  'CROSS_MAJOR_BIND_REASON',
  'CROSS_VERTICAL_CONSUMERS_PER_PASS',
  'ConnectionSealingKeyUnavailableError',
  // Vertical-defined connectors: the terminal failure a connector in a vertical's worker throws.
  'ConnectorRefusal',
  // #2732: a per-scope connection-grant revoke the serving deployment cannot take yet.
  'ConnectorRevokeUnsupported',
  'ConnectorWaitsForPerson',
  // D-81 (#3626): the credential-bound fetch a connector's fetch is held to, and its refusal.
  'CredentialBindingRefusal',
  'CrossVerticalRegistry',
  'CursorMismatch',
  'DEFAULT_ATTACHMENT_TEXT_BOUNDS',
  'DEFAULT_SEARCH_LIMIT',
  'DELIVERY_ERROR_REDACTION_SQL',
  // #3471 (A5): the env var a script without a control plane hands off with.
  'DELIVERY_HANDOFF_ENV',
  // #3471 (A5): off, shadow, live.
  'DELIVERY_MODES',
  'DENIAL_WINDOW_QUERY',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'DEPENDENT_ERASURES_DDL',
  // K-63 with K-69: a due row claimed by one of two starters (the pass and the tenant's alarm).
  'DEPENDENT_ERASURE_CLAIM_SQL',
  // K-63 with K-69: one tenant's owed dependent erasures, for its alarm's `erasures` item.
  'DEPENDENT_ERASURE_DUE_OF_SQL',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'DEPENDENT_ERASURE_DUE_SQL',
  // K-63 (#3624): an erasure owed to a dependent is held before the master's erasure runs.
  'DEPENDENT_ERASURE_HOLD_SQL',
  // #37: the dependents a tenant is owed, read for staff beside its own owed erasures.
  'DEPENDENT_ERASURE_LIST_SQL',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'DEPENDENT_ERASURE_OWE_SQL',
  // #37: the scheduled pass's batch, shared by both owed-erasure retries.
  'DEPENDENT_ERASURE_PASS_MAX',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'DEPENDENT_ERASURE_RETRY_MS',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'DEPENDENT_ERASURE_SETTLE_SQL',
  // RFC wire-signing §7: the capability record's directory table and its statements, shared by both adapters.
  'DEPLOYMENT_WIRE_AUTH_DDL',
  // K-68 (directory split), step 3a: the registry's claims table, built by both adapters' directories.
  'DIRECTORY_CLAIMS_DDL',
  // K-68 (directory split), step 3a: the crossing ledger, built by both adapters' directories.
  'DIRECTORY_CROSSINGS_DDL',
  'DIRECTORY_LAKE_ARCHIVED',
  'DIRECTORY_LAKE_ARCHIVE_VERSION',
  // D-78: the tables each lake data set reads; a directory object's export leaves them out.
  'DIRECTORY_LAKE_DATASETS',
  // K-70: the backfill route's data set enum and the control plane's switch.
  'DIRECTORY_LAKE_DATASET_NAMES',
  // K-70: both adapters' directory DDL.
  'DIRECTORY_LAKE_DDL',
  'DIRECTORY_LAKE_PROJECTED',
  'DIRECTORY_LAKE_PROJECTION_VERSION',
  // #3481: the failure logs' text the lake never gets, named in the prune's refusal (control-plane-api).
  'DIRECTORY_LAKE_UNSHIPPED_TEXT',
  // K-70: the window a history read splits at (control-plane-api) and the prune cuts at.
  'DIRECTORY_LAKE_WINDOW_DAYS',
  // #3139: download links, the table both adapters build and the lookup they redeem through.
  'DOWNLOAD_LINK_DDL',
  'DOWNLOAD_LINK_GONE',
  'DO_SQL_LIMITS',
  // K-74 (A4): what a broker receiver throws to say how a delivery failed (retry, fail at once, slow down).
  'DeliveryFailure',
  // K-65 (#3539 part 2): a listed app's release into an earlier major, refused.
  'EARLIER_MAJOR_RELEASE_REASON',
  'EMITTED_REPORT_CAP',
  // Track C process v0: the hold and the step re-check both adapters run (`process.ts`).
  'ENTITY_HELD',
  'ENTITY_SEQ_SQL',
  'ENTITY_STATE_MOVES_DDL',
  'ENTITY_UNBIND_OPERATION',
  // D-83 with D-89: what a hosted answer says when environments' contract bindings wait for RECONCILE_OWNER.
  'ENVIRONMENT_CONTRACT_BINDINGS_WAIT',
  'ENVIRONMENT_PEER_CAP_META_KEY',
  'ENVIRONMENT_SCRIPT_JOIN_SQL',
  'ENVIRONMENT_SECRETS_DDL',
  'ERASE_MARK_OWED_REASON',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'EVERY_TABLE',
  // K-69: the two alarm-side switches the uploader binds per app and the scope and its sweeper read.
  'EXECUTOR_FIRST_DUE_BINDING',
  'EXECUTOR_FIRST_DUE_BY_ALARM',
  'EXECUTOR_OWED_LIMIT',
  // The index on the tuples that expire; both scope hosts build it.
  'EXPIRING_TUPLES_INDEX_DDL',
  'EXPORT_HOPS_SQL',
  'EXPORT_PREVIOUS_SQL',
  'EXTRACTION_STRIDE',
  // K-64: a family moves whole. The answer of a store that judged it, and the judgements both adapters run in the writing step.
  'FAMILY_JUDGED',
  // The event types the kernel writes about a file; the access package masks the people they name.
  'FILE_EVENT_TYPES',
  'FINDINGS_DDL',
  'FINDING_RETENTION_DAYS',
  // #37: an erasure reaches the copies forked from its scope; what is not searched, and where a deleted copy's lineage is read.
  'FORKED_FROM_ACTIONS',
  'FORK_NOT_SEARCHED_NOTE',
  'FilterNotDeclared',
  'GENERATED_COLUMNS_SQL',
  'GRANT_CHILDREN_INDEX_DDL',
  // K-74: the scope's back-off for a refused handoff, run by the Durable Object's alarm.
  'HANDOFF_RETRY_MS',
  // A directory restore carries the key tombstones across the replace; both adapters read them.
  'HELD_ADMIN_ARCHIVE_KEY_TOMBSTONES_SQL',
  // #4828 (1): the connection revocations a directory restore carries across the replace.
  'HELD_CONNECTION_REVOCATIONS_SQL',
  // #37: the owed subject erasures a directory restore carries across the replace, beside the key tombstones.
  'HELD_DEPENDENT_ERASURES_SQL',
  'HELD_OWED_ERASURES_SQL',
  // A directory restore raises every scope's erasure epoch past the copy's and its own, never lowers it.
  'HELD_SCOPE_EPOCHS_SQL',
  'HELD_SUBJECT_KEY_TOMBSTONES_SQL',
  // #2993: scope types on a host — the type a provision fixes and the modules it runs; both adapters read them.
  'HOME_SCOPE_TYPE',
  'IDEMPOTENCY_DDL',
  'IMPERSONATION_COLUMNS',
  'IMPERSONATION_DDL',
  'IMPORT_CURSORS_SQL',
  'IMPORT_CURSOR_ADVANCE_SQL',
  'IMPORT_CURSOR_OF_SQL',
  'IMPORT_RECORD_SQL',
  // K-74's receiver's half: the undeclared-import subscription of a receiving broker's store.
  'IMPORT_SUBSCRIPTION',
  'INERT_SCOPE_REASON',
  // B18 (K-74): the switch that lets a broker-live scope's pending-intent caps give way.
  'INTENT_CAPS_BINDING',
  'INTENT_CAPS_BROKER',
  'ISSUE_EXEMPLAR_OWNER_BACKFILL_SQL',
  'ISSUE_RETENTION_DAYS',
  'IS_COPY_SQL',
  'ImpersonationRefused',
  'JOB_ADMISSION_MISS_MAX',
  'JOB_DEFER_MS',
  'JOB_LEASE_EXPIRED_NOTE',
  'JOB_LEASE_MIN_MS',
  'JOB_LEASE_MS',
  'JOB_LEASE_TOO_SHORT_NOTE',
  // §6 row 30: a process end's ledger records — the read, the bound and the commit's drop, which both
  // adapters' job stores run in the transaction that ends the run.
  'JOB_LEDGER_READ_SQL',
  // D-85 (#3752): declared jobs and ctx.jobs.start; both adapters build the verb, arm the alarm and fail an unplaced run.
  'JOB_NOT_PLACED_NOTE',
  // D-85: the pass record — the statements both adapters' job stores run, and the read's row mapping.
  'JOB_PASS_CLOSE_SQL',
  'JOB_PASS_LIST_SQL',
  'JOB_PASS_OPEN_SQL',
  'JOB_PASS_STAMP_SQL',
  'JOB_RUN_AHEAD_SQL',
  'JOB_RUN_BEGIN_SQL',
  'JOB_RUN_CLAIM_SQL',
  'JOB_RUN_DDL',
  'JOB_RUN_DUE_AT',
  'JOB_RUN_DUE_BEFORE_SQL',
  'JOB_RUN_LIVE_PASSES_SQL',
  'JOB_RUN_MISS_SETTLE_SQL',
  'JOB_RUN_MISS_SQL',
  'JOB_RUN_NEXT_PARKED_SQL',
  'JOB_RUN_PARK_MS',
  'JOB_RUN_PATCH_SQL',
  'JOB_RUN_RENEW_SQL',
  'JOB_STEPS_DROP_SQL',
  'JOB_STEP_RECORDS_MAX',
  'JOB_STEP_RECORD_SQL',
  'JOB_THEN_JOINED',
  'JOB_THEN_PAYLOAD_INVALID',
  // #5796: how many platform addresses a team's archived apps keep.
  'KEPT_ADDRESS_LIMIT',
  'KEPT_COPY_REFUSAL',
  'KEPT_DIVERGENT_KEY',
  // A6 (#3472): the lake's subscription on the delivery broker, which both adapters' brokers register.
  'LAKE_RECEIVER',
  // The event drain's words when the lake seals and the host holds no wrapping key.
  'LAKE_SEAL_KEY_MISSING',
  'LEGACY_SCOPE_ROWS_BACKFILL',
  // #3471 (A5): the real receiver's subscription name.
  'LIVE_RECEIVER',
  // #3471 (A5): how long the live receiver looks after asking the drain.
  'LIVE_SETTLE_WAITS_MS',
  'LOAD_STAMP_KEY',
  // Settled mail: what a failure record about a mail says instead of the sender's answer; the control plane's drain files it.
  'MAIL_FAILURE_WITHHELD',
  // Settled mail: how long a settled mail's row still says who it was to; the issuer keeps its own rows as long.
  'MAIL_PERSON_DAYS',
  'MAJOR_MIGRATIONS_DIVERGE_REASON',
  // #3316: the markup schedule's one write, its two reads, and the row both adapters store and list.
  'MARKUP_INSERT_SQL',
  'MARKUP_SELECT_FOR_TENANT_SQL',
  'MARKUP_SELECT_SQL',
  // B18: the byte budget and row ceiling a scope whose caps are lifted still refuses at.
  // #3365: a routed connector delivery's room of its own, and the mark that tells its rows apart.
  'MAX_PENDING_CONNECTOR_DISPATCHES',
  'MAX_RETENTION_DAYS',
  'MAX_SEARCH_LIMIT',
  'MAX_SEARCH_WHERE_LENGTH',
  'MEMBERSHIP_COPIES_DDL',
  'MEMBERSHIP_COPIES_TABLE',
  'MEMBERSHIP_COPY_POSITION_SQL',
  'MEMBERSHIP_EXECUTOR_ID',
  'MEMBERSHIP_FENCES_DDL',
  'MEMBERSHIP_FENCES_TABLE',
  'MEMBERSHIP_FENCE_SINCE_SQL',
  'MEMBERSHIP_REMOVAL_SKEW_MS',
  'MEMBER_ADD_REQUESTED',
  'MEMBER_REMOVE_REQUESTED',
  // #2501: the daily meter snapshot, shared by both directories.
  'METER_DAYS_DDL',
  'METER_DAYS_LIMIT_DEFAULT',
  'METER_DAYS_LIMIT_MAX',
  // K-69 (owner 2026-12-21): the meter reading's dual run, compared over a bounded window.
  'METER_DAY_COMPARE_MAX_DAYS',
  // #2349: the uploader's binding name, and the set digest both sides compute.
  'MIGRATIONS_DIGEST_BINDING',
  'MIGRATION_DIGEST_FENCE_DDL',
  'MIGRATION_DIGEST_MARK_LEGACY',
  'MIGRATION_DIGEST_MISMATCH_REASON',
  // #2321: the migration replay `substrat push` calls through a vertical's own kernel, and its version.
  'MIGRATION_REPLAY_API',
  'MODEL_USAGE_RETENTION_DAYS',
  // 25d A (scope-facets.md §9): a module as data, and the registration a host takes from it without the code.
  'MODULE_DECLARATION_FORMAT',
  // The module intents' count toward the cap, the same on both hosts: reports and routed deliveries have their own rooms.
  'MODULE_INTENT_ROOM_PARAMS',
  'MODULE_INTENT_ROOM_SQL',
  // A move's two stores held still while its route changes: how long, and until when the route may.
  'MOVE_FLIP_MS',
  'MOVE_SEAL_MAX_MS',
  'MOVE_SEAL_MS',
  'NEWEST_EVENT_SQL',
  // K-65 (#3539): a listed app's promote to a new major, refused until each major has a serving script.
  'NEW_MAJOR_UNSERVED_REASON',
  // #2316: the text a connector sweep row carries when a connection has no binding.
  'NO_BINDING',
  'NotListable',
  'NotSearchable',
  'OLDEST_WRAPPED_SECRET_SQL',
  // K-65 (#3539 part 2): whether a scope runs an earlier major.
  'ON_EARLIER_MAJOR_SQL',
  'OPS_FAILURE_HELD_SQL',
  'OPS_FAILURE_RETENTION_DAYS',
  'ORPHAN_ATTACHMENT_PASS_EVERY_MS',
  'ORPHAN_ATTACHMENT_SWEEP_BATCH',
  'ORPHAN_ATTACHMENT_SWEEP_EVERY_MS',
  'ORPHAN_SWEEP_DRY_RUN_WINDOW_MS',
  'ORPHAN_SWEEP_FENCE_MS',
  'ORPHAN_SWEEP_GRACE_MS',
  'ORPHAN_SWEEP_LICENCE_CAP',
  'ORPHAN_SWEEP_UNLICENSED',
  'OUTBOX_ENTITY_INDEX',
  // K-74: what `pipelineMisfit` judges an event by; a test holds it to the stream's schema.
  'OUTBOX_LAKE_COLUMNS',
  'OUTBOX_MARK_SQL',
  'OUTBOX_PRUNED_DDL',
  // #3540: the pass's prune batch and retention, which the scope's alarm judges by too.
  'OUTBOX_PRUNE_BATCH',
  'OUTBOX_RETENTION_DAYS',
  // #2614 (RFC §3): an outside connector release's hold, its two tables both adapters' directories carry.
  'OUTSIDE_CONNECTOR_DELIVERY_HOLD_MS',
  'OUTSIDE_CONNECTOR_HOLD_DDL',
  'OUTSIDE_CONNECTOR_HOLD_SWEEP',
  // K-70: an outside connector release's own record, which the control plane reads its state from.
  'OUTSIDE_CONNECTOR_RELEASES_DDL',
  'OUTSIDE_CONNECTOR_RELEASE_READ_MAX',
  // #37: a subject erasure the platform owes; both adapters keep the ledger.
  'OWED_ERASURES_DDL',
  // #37: how long an erasure may be owed before staff are told.
  'OWED_ERASURE_ALERT_MS',
  // A restore's owed erasures: one fixed refusal, a gap between tries and a capped back-off, the cause as a class only (both adapters).
  'OWED_ERASURE_BACKOFF_FIRST_MS',
  'OWED_ERASURE_BACKOFF_MAX_MS',
  // #37: what a tenant is owed, read by both adapters.
  'OWED_ERASURE_LIST_SQL',
  // A restore's owed erasures again: the one sentence a refused caller is told, and the gap between tries.
  'OWED_ERASURE_REFUSAL',
  'OWED_ERASURE_RETRY_GAP_MS',
  // #37: the ledger's statements, the dependents' with the ledger as a parameter.
  'OWED_ERASURE_SQL',
  // A restore owes the subjects erased before it in pages of this size; both adapters and the control plane page by it.
  'OWED_ERASURE_STAGE_MAX',
  // A load owes erasures for an owed subject as for a tombstone: the page `listShreddedSubjects` adds with `owed` (both adapters).
  'OWED_ERASURE_SUBJECTS_SQL',
  // #2995: a child's link, held in its own object beside its type.
  'OWNED_REAP_HORIZON_MS',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'OutsideStopped',
  'PARENT_SCOPE_META_KEY',
  // K-70: the row before each provision receipt, a record both adapters' directories carry.
  'PASS_RECEIPT_RECORDS_DDL',
  // D-85: the pass-record switch — the uploader binds it, the scope object reads it.
  'PASS_RECORDS_BINDING',
  'PASS_RECORDS_ON',
  // D-80: one definition of who pays for a tenant, the root of its provisioning chain, in TS and in SQL.
  'PAYER_ANCESTORS_MAX',
  'PEER_BINDINGS_DDL',
  // D-90 (§5): the broker's own delivery of a queued peer call, its subscription and its policy.
  'PEER_DELIVERY_POLICY',
  'PEER_FOLLOW_WAIT_MS',
  'PEER_HELD_WAIT_MS',
  'PEER_RECEIVER',
  'PEER_SWITCHES_DDL',
  // #2464: one conditional preview expiry write in both directory adapters.
  'PENDING_COPY_KEEP_ALIVE_SQL',
  // B18: a scope's pending rows and bytes, the one statement both adapters judge the budget by.
  // #4183: the drain's pending read in bounded pages, one reader both adapters run.
  'PENDING_PAGE_BYTES',
  'PENDING_PAGE_ROWS',
  // D-96 (#3436): the offer a question about a person is held to, when an app serving a call asks its caller.
  'PERSON_CONTRACT_OFFER',
  // K-74: the outbox lake writer, shared by the control plane's sink and the app script's broker-owned lake.
  'PIPELINES_MAX_REQUEST_BYTES',
  'PLATFORM_REQUEST_COLUMNS',
  'PLATFORM_REQUEST_REDACTION_SQL',
  'PLATFORM_REQUEST_ROW_BYTES_SQL',
  // #3314: how long a pre-promote snapshot lives; the contract suite asserts its expiry against it.
  'PRE_PROMOTE_SNAPSHOT_TTL_MS',
  'PROCESS_APPROVAL_DENIED_NOTE',
  'PROCESS_APPROVER_REFUSED_NOTE',
  'PROCESS_COMPENSATION_FAILED_NOTE',
  'PROCESS_DEADLINE_NOTE',
  'PROCESS_DEADLINE_PASSED',
  'PROCESS_ENTITY_CHANGED',
  'PROCESS_ENTITY_CHANGED_NOTE',
  'PROCESS_HOLD_EXPIRED_NOTE',
  'PROCESS_HOLD_MAX_MS',
  'PROCESS_NEEDS_ACTION_NOTE',
  'PROCESS_NOT_COMPENSATED_NOTE',
  'PROCESS_NO_STARTER_NOTE',
  'PROCESS_STARTER_REFUSED_NOTE',
  'PROCESS_STEP_ABANDONED_NOTE',
  'PROCESS_UNDO_NOT_APPLIED_NOTE',
  'PROCESS_UNFINISHED_NOTE',
  'PROCESS_WAIT_RECHECK_MS',
  'PROVISIONED_VERSIONS_SQL',
  'PROVISION_RECONCILE_BATCH',
  // #3540: a scope's purge alarm never re-arms sooner than this after a run without progress; the Durable Object reads it.
  'PURGE_ALARM_MIN_GAP_MS',
  'PURGE_BATCH',
  // #3540: the switch that makes purges due by event — the uploader binds it, the scope host reads it, neither imports the other.
  'PURGE_DUE_BINDING',
  'PURGE_DUE_BY_EVENT',
  'PermissionDenied',
  'RAISE_MEMBERSHIP_FENCE_SQL',
  // #4361 row 6: the signal socket's words, limits and read table (read-signals.ts).
  'READ_SIGNALS_BINDING',
  'READ_SIGNALS_ON',
  'READ_SIGNALS_VERSION',
  'READ_SIGNAL_CLOSE',
  'READ_SIGNAL_LIMITS',
  // #4361: many reads over one moment; both adapters run the one runner, and the HTTP mount bounds a request by the same limits.
  'READ_TOGETHER_LIMITS',
  // A tenant reap revokes at most this many of the team's connections in one unit; both adapters read it.
  'REAP_CONNECTIONS_PER_UNIT',
  'RECORD_MEMBERSHIP_COPY_SQL',
  'REDACTED_DELIVERY_NOTE',
  'REDACTED_FAILURE_NOTE',
  'REDACTED_INTENT_MARKER',
  'REDACTED_JOB_NOTE',
  'REFUSALS_INDEX',
  'REFUSALS_REBUILD',
  'REFUSALS_TABLE_DDL',
  'REFUSE_UNCHECKED_OPERATIONS_KEY',
  // #2351: the static a `defineScopeDO` class exposes, read by the control plane from a bundle.
  'REGISTERED_MIGRATIONS',
  // K-68 (directory split), step 3a: the registry's ledger owner, which the Cloudflare adapter's objects check.
  'REGISTRY_OWNER',
  // K-68: the staff team list, read from the registry (owner decision 2026-12-10).
  'REGISTRY_TENANTS_COLUMNS',
  'REGISTRY_TENANTS_DDL',
  'REGISTRY_TENANTS_PAGE_MAX',
  'REGISTRY_TENANT_DELETED',
  // K-74 (#3469): the subscription a broker's relay delivers under, beside A4's receivers.
  'RELAY_SUBSCRIPTION',
  'REQUEST_ROLLUP_DDL',
  'REQUEST_ROLLUP_LIMIT_DEFAULT',
  'REQUEST_ROLLUP_LIMIT_MAX',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'REQUIREMENTS_OF_QUERY',
  // #37: a rewind across a subject erasure is refused; how far before a bookmark an erasure still counts.
  'REWIND_ERASURE_MARGIN_MS',
  // #4137: a seat refused because the scope's type lacks the role, said as itself so a reconcile ends.
  'ROLE_NOT_ON_SCOPE_TYPE',
  'ReadSignalSession',
  'RequestRollupSaturated',
  // The default length of a schedule run's claim, which overlapping callers meet (`ScheduleClaims`); both adapters read it.
  'SCHEDULE_CLAIM_MS',
  // #3540: `due_at` once a due-by-event schedule has run and nothing it acts on is due; both adapters read it.
  'SCHEDULE_DUE_NONE',
  'SCHEDULE_STATE_DDL',
  'SCHEDULE_STATE_REBUILD',
  // the staff schema check: what a scope holds against what its applied migrations make.
  'SCHEMA_OBJECTS_QUERY',
  // K-82: a scope that effects membership itself keeps its removal fence and admin log in its own storage.
  'SCOPE_ADMIN_LOG_TABLE',
  'SCOPE_COPY_LEASE_MS',
  'SCOPE_MEMBERSHIP_DDL',
  'SCOPE_MEMBERSHIP_FENCES_TABLE',
  'SCOPE_SCRIPT_COPY_COLUMNS',
  // #2447: the role keys a scope seats anyone but a system principal in — a role set is judged against it.
  'SCOPE_SEATED_ROLES_SQL',
  'SCOPE_STORAGE_DDL',
  // K-70: a scope's studio admission, a record both adapters' directories carry.
  'SCOPE_STUDIO_ADMISSIONS_DDL',
  'SCOPE_TYPE_META_KEY',
  // #3316: the binding names the uploader (control-plane-api) injects and the scope host
  // (adapter-cloudflare) reads to count its rows by origin; neither may import the other.
  'SCOPE_WORK_BINDING',
  'SCOPE_WORK_KIND_BINDING',
  // K-69 (#3540): the origins a declared schedule runs under, which a fixed cadence is counted by.
  'SCOPE_WORK_SCHEDULED_ORIGINS',
  'SCOPE_WORK_VERTICAL_BINDING',
  // #5265: the directory indexes the read by script name is answered by; both adapters create them.
  'SCRIPT_HOLDS_INDEX_DDL',
  // K-65 (#3539 part 2): the version a scope's serving script runs, an earlier major's included.
  'SCRIPT_SERVING_VERSION_SQL',
  // #2447: the scope statuses whose seats a role definition is judged against, on both adapters.
  'SEAT_HOLDING_SCOPE_STATUSES',
  // #3464: the SecretBox canary; both adapters' directories keep it and run its queries.
  'SECRET_BOX_CANARY_DDL',
  'SECRET_BOX_CANARY_ID',
  // #3464: the canary's modes, read by the control plane's switch.
  'SECRET_BOX_CANARY_MODES',
  'SECURE_DELETE_MIN_SQLITE',
  'SERVES_NOW_CONDITION',
  'SERVES_NOW_PREDICATE',
  // #5489: D-88's day walk asks who pays for each tenant; both directories run the one statement.
  'SERVING_PAYERS_DUE_OF_SQL',
  'SETTLED_COPY_STATES',
  // Settled mail: a scope's settled mail that still has something to clear; both adapters build it.
  'SETTLED_MAIL_INDEX_DDL',
  'SETTLE_INTENT_SQL',
  // A subject erasure: the settle fragments the hosted scope writes a connector delivery's outcome with, so an emptied delivery's note stays.
  'SETTLE_LAST_ERROR_SQL',
  'SETTLE_OUTCOME_SQL',
  'SETTLE_RESULT_SQL',
  // #3471 (A5): how young a message is still in flight for the comparison.
  // #3471 (A5): the recorder's subscription name.
  // #3471 (A5): how long a shadow record is kept.
  'SHAPE_MARKER_INDEX_DDL',
  'SHAPE_MARKER_READS_PER_ROW',
  // K-24: the most ids one deleteShippedAccessLog takes, read by both adapters and by the sweep that slices.
  'SHIPPED_ACCESS_IDS_MAX',
  // #2993 (K-64): the reason on a sibling refused beside a typed app's home scope, which the drain settles at once.
  'SIBLING_OF_HOME_REASON',
  'SIGN_IN_RECORDS_MOVE_ID',
  // #4315 §4.14: one person's caps on reads at a customer's storage, a minute's burst and an hour's share.
  'SOURCE_PROCESS_PER_PERSON_PER_HOUR',
  'SOURCE_PROCESS_PER_PERSON_PER_MINUTE',
  'SOURCE_READS_PER_PERSON_PER_HOUR',
  'SOURCE_READS_PER_PERSON_PER_MINUTE',
  // #4315: presigned source reads — both adapters mint, redeem and settle here.
  'SOURCE_READ_DDL',
  // #4315: presigned uploads — both adapters mint, redeem and settle here.
  'SOURCE_UPLOAD_DDL',
  // #3313: the daily stale-scopes report, shared by both directories.
  'STALE_SCOPES_DDL',
  'STALE_SCOPES_LIMIT_DEFAULT',
  'STALE_SCOPES_LIMIT_MAX',
  // K-69 step 6: the batch a tenant's alarm prunes with, the pass's own.
  'STORAGE_GAUGE_PRUNE_BATCH',
  'STORAGE_GAUGE_RETENTION_MONTHS',
  // #2915: the most history rows one read returns — a caller at the cap knows its read was clipped.
  'STORAGE_HISTORY_LIMIT_MAX',
  // K-69 (owner 2026-12-21, step 6): the storage samples a tenant's alarm prunes once the lake holds them.
  'STORAGE_SAMPLE_DATASETS',
  'STORED_COLUMNS_SQL',
  // K-70: a store driver's attestations and good rollouts, records both adapters' directories carry.
  'STORE_APP_HOLD_TRIES',
  'STORE_APP_HOLD_TTL_MS',
  'STORE_APP_HOLD_WAIT_MS',
  'STORE_DRIVER_DEPLOY_RECORDS_DDL',
  'STORE_DRIVER_RELEASES_DDL',
  'STORE_LOCAL_META_KEYS',
  // #2996 (K-64): store proofs — both adapters mint, redeem and build their store stub's invoke here.
  'STORE_PROOF_DDL',
  // #2518: the idle window of a streamed connector response body.
  'STORE_SCRIPT_QUIET_DAYS',
  // #5537: a copy-ledger entry whose storage could not be deleted, and the live test every reader shares.
  'STRANDED_COPY_STATE',
  'STRANDED_MOVE_ID',
  'STREAM_IDLE_TIMEOUT_MS',
  'STREAM_MAX_DURATION_MS',
  'SUBJECT_ERASURE_CLAIM_SQL',
  // D-92 Q3: support grants, one store both adapters' directories run.
  'SUPPORT_GRANTS_DDL',
  'SUPPORT_GRANT_LIVE_MAX',
  'SWEEP_NET_BINDING',
  'SWEEP_NET_MODES',
  // The connector sweep marker: the sweep-run repeat rule, one for both hosts (a held entry writes no row).
  'SWEEP_REPEAT',
  'SWEEP_REPORT_PRUNE_BATCH',
  'SWEEP_RUNS_INTENT_INDEX',
  'SWEEP_RUN_RETENTION_DAYS',
  // #3540: the actions a switch call's rows carry, which the reconcile parity read judges a receipt by.
  'SWITCH_ACTIONS',
  'SWITCH_FENCES_DDL',
  'SWITCH_KINDS',
  'SWITCH_OWED_DDL',
  'SYSTEM_DOOR_WAIT',
  'SYSTEM_SWITCHES_DDL',
  'SYSTEM_SWITCH_OFF_QUERY',
  // The in-memory claim that keeps overlapping callers from running one due schedule twice; both adapters hold one.
  'ScheduleClaims',
  'ScopeNotHeld',
  // #3540: what a host's reader throws when it knows why a visit failed.
  'ScopeVisitFailed',
  'SealedKeyUnavailableError',
  'SearchTermTooShort',
  'SecretBoxUnconfiguredError',
  'ShadowLeftovers',
  // A team's reap that waits only on sign-in records, told apart so its alarm holds back instead of retrying.
  'SignInRecordsLeft',
  // #3471 (A5): the recorder and its comparison windows; both adapters' brokers.
  'SortNotDeclared',
  'StateColumnLost',
  'StatementTables',
  'StorageReadUnsupported',
  'TABLE_OWNERS_DDL',
  // #2447: the same for a tenant's tenant-level tuples.
  'TENANT_SEATED_ROLES_SQL',
  // #2762: the transition-note helpers, which both adapters build `ctx.noteTransition` and the
  // `onEmitted` report's `transitions` from.
  'TRANSITION_REPORT_CAP',
  // #3488: the error a delivery is dead-lettered with once its sender's time to live ends.
  'TTL_PASSED',
  'UNCHECKED_OPERATION_FINDING',
  'UNCHECKED_OPERATION_TEMPLATE',
  // #4479: how far in a drain may ask a read to start, so it can step past a batch the lake refused.
  'UNDRAINED_MAX_OFFSET',
  // The sweep's cap on unreadable directory rows named per pass, which the control plane's
  // hostname reconcile applies too.
  'UNREADABLE_SCOPE_ROWS_NAMED',
  'UNRECORDED_OUTCOME_LOG',
  'UNSAFE_allowAllChecker',
  // The reason an uploaded file that names none of its schema loads under; the dashboard and the restore route set it.
  'UPLOADED_FILE_REASON',
  'UPLOAD_LINK_DDL',
  'UPLOAD_LINK_GONE',
  'UPLOAD_LINK_REPLAY_MISMATCH',
  'UPLOAD_LINK_TOO_LARGE',
  'UPLOAD_LINK_TYPE_REFUSED',
  'UPLOAD_LINK_WRONG_TARGET',
  'UncheckedOperation',
  'VERIFIED_STREAM_CHUNK_MAX_BYTES',
  'VERSION_MIGRATIONS_DDL',
  'VERTICAL_EVENTS_DDL',
  // #2501: the history of who owned each vertical slug, shared by both directories.
  'VERTICAL_OWNERS_BACKFILL',
  'VERTICAL_OWNERS_DDL',
  'VERTICAL_SCOPE_STORES_DDL',
  'VIRTUAL_TABLE_SHADOW_SUFFIXES',
  // RFC wire-signing §7: the longest vertical or cursor a capability-record read takes.
  'WIRE_AUTH_FILTER_TEXT_MAX',
  // K-70: the wire down channel's own record, caught up from the admin log by both adapters.
  'WIRE_DOWN_CHANNEL_CATCH_UP_SQL',
  // RFC wire-signing §4: the nonce store, its tables, its cap and the one claim both adapters make.
  'WIRE_NONCE_CAP',
  'WIRE_NONCE_DDL',
  'WIRE_NONCE_FULL',
  'WIRE_NONCE_LEDGER',
  'WIRE_NONCE_LEGACY_TABLE_NAMES',
  'WIRE_NONCE_PURGE_BATCH',
  'WIRE_NONCE_TABLE_NAMES',
  // K-70: the fleet walk's passes, a record both adapters' directories carry.
  'WIRE_WALK_PASSES_DDL',
  'WIRE_WALK_PASSES_READ_MAX',
  'WITHHELD_SECRET',
  'WRITE_REVISION_KEY',
  'WatermarkPruned',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'WriteNotes',
  // K-24: the checked shipment a drain's admin entry carries, run by both adapters.
  'accessLogShipmentFields',
  // K-70: the directory outbox's statements, run by both adapters; so are advanceDirectoryLakeBackfill,
  // ensureDirectoryLakeTriggers, readDirectoryLakeBackfill, readDirectoryLakeCapture, readDirectoryOutbox
  // and setDirectoryLakeCapture.
  'ackDirectoryOutbox',
  // A kernel-written file event's subject (file-event-subject.ts); both adapters classify through it.
  'actingPersonOf',
  // A new install's version and its activation are one write (promote-review.ts): both adapters refuse in these words.
  'activationAppRefusal',
  // K-64: a child becomes active only beside its parent; both adapters judge it.
  'activationAsNamedIn',
  'activationRaceRefusal',
  'actorOf',
  'addStatePlans',
  // #2166: the host's hold on the updated stamps — both adapters call it, nothing else does.
  'addUpdatedStampPlans',
  // The admin log's condition on the action; both adapters read the log with it.
  'adminActionCondition',
  'adminArchiveKeyRecords',
  'adminArchiveOwnerOf',
  // K-70: the catch-ups an admin row is followed by, in its unit.
  'adminRecordCatchUpsAfter',
  'adminRecordCatchUpsOf',
  'admissionBackoffMs',
  'admissionMissOutcome',
  // D-89 (row 14 step 2): what a delivered batch runs as; both adapters' import doors.
  'admitImport',
  'admitPeer',
  'admittedIn',
  // K-70: the admin archive's own backfill mark; both adapters.
  'advanceDirectoryLakeArchiveBackfill',
  'advanceDirectoryLakeBackfill',
  // K-74: how far a broker's answer moves a scope's handoff marks; both adapters' scopes.
  'advanceMarks',
  'advanceStoreDriverRebuildIn',
  'afterMigration',
  'afterRuntimeDdl',
  'afterScopeReturns',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'allRequirementsQuery',
  'allowancePauseWriteRefusal',
  'allowedFor',
  'ancestorsWithin',
  // #4361 row 6: a read's token, for the live filter's refusal answers.
  'answerToken',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'anyRequirementQuery',
  'appDeclarations',
  'appDeclarationsOf',
  // K-68: the team that owns an app, read where the app's row is; a tenant's object is handed it.
  'appOwnerIn',
  // K-64 (#2995): the name an app's store proof is minted and spent under, which both adapters' child store doors read.
  'appStoreProofMinter',
  'appliedSchemaObjects',
  // App contracts step 5: the scope's bound markers made the directory's list; both adapters' provisions.
  'applyContractBindings',
  'applyRegistryTenantSummaryIn',
  'applyScopeMembershipIn',
  'applyScopeRoleChange',
  // D-65: both directory adapters share the approval and revoke writes in the kernel.
  'approveStoreDriverReleaseIn',
  'asPrincipal',
  'assertAllowed',
  'assertAttachmentExtractors',
  'assertBecomeLinkStateIds',
  'assertBoundOperations',
  'assertDelegatedRead',
  'assertEnvironmentSetting',
  // B18: the broker-live ceiling and budget as the cap's marked refusal.
  'assertFindingPage',
  'assertFindingRuleExpiry',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'assertHeldForMark',
  'assertIdempotencyKey',
  'assertIfMatch',
  // #2821: both scope hosts refuse an operation declaring `impersonation: 'refused'` through it.
  'assertImpersonationAdmitted',
  'assertImpersonationWrites',
  'assertJobRegistrable',
  'assertJournalDumpCoherent',
  'assertLeaseMs',
  'assertMigrationLeavesLedgerAlone',
  'assertMigrationSql',
  // #2430: both adapters' `registerModule` and `defineScopeDO` hold a module to the declared surface.
  'assertModuleDeclared',
  'assertModuleEnqueueableKind',
  // A module may not take the routing's system name as its id: its requests would pass for routed ones.
  'assertModuleIdNotReserved',
  'assertNoCallerPurge',
  // a load refuses, before it drops anything, to end without the indexes, triggers and views it began with.
  'assertNoSchemaLoss',
  'assertNoSecret',
  // A tenant is not reaped while a script still holds a removed app's sign-in records.
  'assertNoSignInRecordsLeft',
  'assertPermissionKey',
  'assertPlatformRequestRoom',
  // Track C: both adapters re-check a process's approval in the scope's invoke.
  'assertProcessApproval',
  'assertProcessReplay',
  'assertProcessUnchanged',
  'assertPromoteReviewCurrent',
  'assertReadOnlyQuery',
  // #4361: what a batch may not be, judged by a host before it opens anything.
  'assertReadsTogether',
  // D-80: a tenant with managed tenants that are not deleted is not reaped; asked before the first wipe.
  'assertReapLeavesNoneManaged',
  'assertRebindReviewCurrent',
  'assertRedrainWindow',
  'assertRowLimit',
  'assertRowOffset',
  // #3434: a target's attachment gate, one rule both adapters register and remove by.
  'assertSameAttachmentGate',
  'assertScriptNamesFree',
  'assertSessionUsable',
  'assertSpineTablesBuilt',
  'assertSupportGrantWindow',
  'assertSweepStreakBound',
  // RFC wire-signing §7: a capability-record read's filter, judged before the read (and before the RPC).
  // D-90: an operation declared to wait names a process of its own module.
  'assertWaitsNameProcesses',
  'assertWireAuthFilter',
  'asyncInvocationId',
  'asyncLinePass',
  'attachmentBlobKey',
  'attachmentExtractorSetKey',
  // #3434: see assertSameAttachmentGate.
  'attachmentGateOf',
  'attachmentRecordOfRow',
  'attachmentSha256',
  'attachmentSweepFenceKey',
  'attachmentTextBackfillJob',
  // Track B: what a scope class move's check compares of the text on each side.
  'attachmentTextCensus',
  'attachmentTextJob',
  'attachmentTextRecheckJob',
  'attributeCostDay',
  'attributeScopeObjectCost',
  'attributedView',
  'auditWarningOf',
  'auditedCapabilityRevoke',
  'auditedOperationsSql',
  // #2527: both adapters share one directory intent/outcome grammar for scope permission writes.
  'auditedScopePermissionWrite',
  'autoAdmittedProdRefusal',
  // D-88: the hard cap at the allowance, as the background work that skips a paused tenant reads it.
  'backgroundPauseReader',
  'backgroundPauseRefusal',
  'backoffAt',
  'becomeMintCheck',
  // #4315 (§5.8): the bounded run of that work; both adapters call it.
  'beforeConnectionsEnd',
  // #2614 (RFC §3): the hold's statements, one rule both adapters' directories run.
  'beginOutsideConnectorStartIn',
  'beginStoreDriverRolloutIn',
  // K-68 step 3e: a billing rollup's retention horizon, which a tenant's directory object prunes its meter days to.
  'billingRollupHorizon',
  'bindExportBreakRefusal',
  'bindExportBreaksOf',
  'bindLinkMintCheck',
  // #2732: a scope binding its own connection, held to the landing pass's reading of a version.
  'binderOf',
  // D-89 (row 14 step 2): an export read's release by a binding; both adapters.
  'bindingReleases',
  'blankSqlComments',
  'boundContractsOfApp',
  'boundEverOf',
  // App contracts step 5: the marker the control plane seats on a target scope when it binds an install there.
  'boundMarker',
  // App contracts step 5: the keys an install holds on a scope by its bindings; both adapters' checkers read it.
  'boundOfferedKeys',
  'boundOperationFactsOf',
  'boundShapesColumn',
  'boundShapesOfColumn',
  // #2263: a peer holds only what the running declaration names; both adapters wrap their checker.
  'boundToPeerDeclarations',
  'breakingWithinMajorRefusal',
  // #3474: a broker point or state report as the data point it becomes.
  'brokerDataPoint',
  // #3639 (D-83): a broker's (tenant, app, environment) from its name, `brokerName`'s inverse.
  'brokerIdsOf',
  // #3474: a broker's counts as the lake rows both adapters' brokers ship.
  'brokerLakeRows',
  // B18: why a broker-live scope has no room for one more row, or null.
  // B18: the same for a routed connector delivery, which leaves the module reserve free.
  // K-74: a broker's name, one per (tenant, app, environment) (D-83, #3639); production's keeps `<tenant>/<app>`.
  'brokerName',
  // D-83 retention: a channel, serving or bind move onto a version whose archive script was deleted; both adapters' directories refuse it.
  'bundlePrunedMoveRefusal',
  'byCheckedNode',
  'bytesStream',
  // K-69 (#3540): when a fixed cadence is next due, and how early the alarm may run it; the Durable Object host times by them.
  'cadenceDueAt',
  'cadenceSlackMs',
  'callReservedStoreOperation',
  // D-96 (#3436): the roles a person holds for one call another app made for them (both adapters).
  'callRolesOf',
  'callScopeStore',
  // §11: the trace id a call's events are stamped with, which both adapters and the hosted coordinator read.
  'callTraceIdOf',
  'canonicalInstant',
  // #3161: a delegated call's ceiling, which both adapters thread into every decision a call makes.
  'capCoverage',
  'capPeerDeclarations',
  'capabilitiesForLoad',
  'capabilityAttachmentWriteRefused',
  'capabilityByIdQuery',
  'capabilityTokenHash',
  'carriedAwayDump',
  'carryWireNoncesIn',
  'changeScopeRole',
  // #4361 row 6: the live filter's write notes forget the schema on a schema change.
  'changesSchema',
  'checkBecomeInput',
  'checkHeldOperationsOf',
  'checkedWithin',
  // #3638: an environment's checkpoints, judged against what it serves, on both adapters.
  'checkpointSideIn',
  // K-64: a child becomes active only beside its parent; both adapters refuse alike.
  'childApartRefusal',
  // #2995: the child scope rules both adapters read: the door into a child, a link a provision writes, a direct request to a child, and the fixed parent.
  'childCallerActor',
  'childDoorRefusal',
  'childScopeRefusal',
  'childStoreCallerActor',
  'chooseAttachmentExtractor',
  // K-68 (directory split), step 3a: the registry claim, run by the Cloudflare registry object.
  // #3530 step 4: an environment's serve lease, so its serves run one at a time.
  'claimCarryingWireNonceIn',
  'claimEnvironmentServeIn',
  'claimIn',
  // #37 with K-69: the claim that lets the pass and the tenant alarm try an owed erasure once; both adapters run it.
  'claimOwedErasureIn',
  'claimStoreDriverRebuildIn',
  'claimWireNonceIn',
  // #3625 (K-64): whether a provision is an install, which the Durable Object host sends its directory.
  'claimsHome',
  'clearCopyMarker',
  // Settled mail: the sender's text in old failure records about a mail; both adapters' telemetry prune.
  'clearMailFailureText',
  'clearOrphanSweepLicence',
  // #3568: a settled email intent's message, cleared when its sender asked.
  'clearSettledEmailIn',
  // #3374: every kind a settle clears — a mail-in address request's allowlist beside the email's message.
  'clearSettledIntentIn',
  // Settled mail: a scope's settled mail, one bounded turn; both adapters run it on the prune visit.
  'clearSettledMail',
  'clearStoreScriptQuietIn',
  'clearSwitchOwed',
  'clearedEmailPayload',
  'clearedIntentPayload',
  'clearedMailInPayload',
  // D-85, K-70: a pass record's close, its loss at a takeover and its egress, announced as job.pass-ended; both adapters' job stores call them.
  'closeJobPass',
  'closeVerticalOwnerRow',
  // App contracts step 5: the union of the registered modules' `offers`; both adapters' doors read it.
  'collectOffers',
  'collectPeers',
  'compareAppliedSchema',
  // K-69: the pass's snapshot beside the first wakes' readings; both adapters run it.
  'compareMeterDayRows',
  'compareSchemaObjects',
  // #3471 (A5): the shadow comparison per (tenant, app); both adapters' brokers.
  // #3471 (A5): one kind of the comparison, recorder against drain.
  // #3684: a comparison's commit-time bound, as both sides store commit times.
  'condemnLicensedOrphanAttachments',
  'condemnOrphanAttachments',
  // K-68 (directory split), step 3a: the registry confirm, run by the Cloudflare registry object.
  'confirmClaimIn',
  // B5: the router's ask whether a store proof was spent by its scope's door; both adapters run it.
  'confirmStoreProof',
  // #3530 step 6: which connections a scope's effects may go through, the rule every connection door asks.
  'connectionReachIn',
  'connectionUsableBy',
  'connectionsLiveIndexHasOwner',
  'connectorCallRecord',
  'connectorPersonWaitOf',
  'connectorSweepAttemptsStatement',
  'connectorSweepStreakOf',
  'connectorSweepStreaksStatement',
  'connectorUploadBody',
  // #3105: the entitlement refusal and its server-side line.
  'consoleEntitlementDenialSink',
  'consoleInvocationLineSink',
  'consoleLogSink',
  'consumeConnectLinkRow',
  'consumeOrphanSweepLicence',
  // #3540: a run of a due-by-event schedule clears its date in its own transaction; both adapters call it.
  'consumeScheduleDue',
  // The bound on what a call's tail reads for its module consumers; both adapters dispatch through it.
  'consumerWalks',
  'consumersFor',
  'containerPassRegistration',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'contextFence',
  'continueSourceUpload',
  // App contracts step 5: the directory's live contract bindings pointing at a scope, and a row's contract list; both directories.
  'contractBindingTargetsIn',
  'contractBindingsToIn',
  'contractListOf',
  // App contracts step 5: a binding's contracts as the directory stores them, and a row as `peerBinding` answers it; both directories.
  'contractsColumnAfter',
  'contractsColumnOf',
  // App contracts step 5b: the fleet's bindings, as the provision reconcile's readers compare them.
  'contractsToInstalls',
  'copyBackfillParams',
  'copyBackfillRefusal',
  'copyIsLater',
  'copyMoveConfirmParams',
  'copyMoveLiveParams',
  'copyMoveRenewParams',
  'copyRestoreFence',
  'copyRestoreFenceLapsed',
  // #4322: a preview's service account its source has none for; vertical-host's door derives it, as personaPrincipal.
  'copyServicePrincipal',
  // K-70: the stored day rows as the host's list reads them, for the days read back from the lake.
  'costDayKeyAfter',
  'costDayKeyOf',
  'costDayOfRow',
  'costDayTotaller',
  // #3316: the R2 re-read of a read day without R2, run by both adapters.
  'costR2DueRows',
  'countChecks',
  // #3232: a preview fork's sample, planned and read by the hosting adapter's own SQL.
  'countDumpRows',
  'createAtomic',
  'createAttachmentVerbs',
  'createCapabilityVerbs',
  'createEntityEdgeVerbs',
  'createEntityStateVerbs',
  'createFindingRule',
  'createJobVerbs',
  // K-74: the outbox lake writer, shared by the control plane's sink and the app script's broker-owned lake.
  'createPipelinesEventSink',
  'createSubjectKeys',
  'createTrashedReads',
  'createTupleEvaluator',
  'createUlid',
  // D-81 (#3626): the credential-bound fetch a connector's fetch is held to, and its refusal.
  'credentialBoundFetch',
  'crossMajorBindRefusal',
  'crossVerticalHealth',
  // K-68 (directory split), step 3a: a crossing's read, run by both directory objects.
  'crossingIn',
  'cursorOf',
  // #2518: a connector call's bounds: the call's total, and a streamed body's idle window.
  'deadlineFetch',
  // #3221: the landing a running version declares, read as the pass reads it, for the door choosing an install's connection.
  // #3434: see assertSameAttachmentGate.
  'decideAttachmentRemove',
  'declaredApp',
  // #1343 2b: a host's entitlements declared in code; both adapters' gates read them with these.
  'declaredEntitlementHeld',
  'declaredEntitlementSource',
  'declaredEntitlementsRefusal',
  'declaredJobsOf',
  'declaredLandingFor',
  'declaredModuleRegistration',
  'declaredOperations',
  // #3691: the payloads a vertical's modules state, for the event contract its /api/docs serves (vertical-host).
  'declaredPayloadsOf',
  // #1343 2b: a host's role definitions declared in code; both adapters build and judge them with these.
  'declaredRoleSource',
  'declaredRolesRefusal',
  // D-83 (#3530 step 3): naming a pinned preview an environment, in the directory's transaction.
  'defineEnvironmentIn',
  'delegatedRevokeSql',
  'delegationCeilingOf',
  // #3176: the record a delegated call leaves on the outbox and the denial log.
  'delegationStampOf',
  // D-89 (row 14): a person's call through a peer, with the keys delegated through a binding resolved; both adapters apply it.
  'delegationThroughBindings',
  // #3691: a vertical's AsyncAPI 3 event contract, built at run time for the reference its /api/docs serves (vertical-host).
  'deliveryContractOf',
  // #3639 (D-83): the environment whose broker a scope hands off to, or none: connectionReachIn's rule.
  'deliveryEnvironmentIn',
  // #3639: the same rule over a scope record and its connection reach, for the control plane's wake answer.
  'deliveryEnvironmentOf',
  'deliveryModeOf',
  'denialListQuery',
  'denialSummaryQuery',
  'denialTotalsQuery',
  'denyAllChecker',
  // K-63 with K-69: where a claim leaves a dependent's row, the rung its next try would.
  'dependentErasureClaimUntil',
  // RFC wire-signing §7: the capability record's read, which the adapters' listWireAuth runs.
  // Both directory adapters share the bounded deployment projection and its audit reads.
  'deploymentPage',
  'deploymentPlatformHostOf',
  'deploymentWireAuthOf',
  'deriveMigrationDigestsBatch',
  'deriveVersionMigrationDigest',
  'derivedMigrationDigest',
  'derivesAnything',
  'directAccessRefusal',
  // K-70: where the directory's window starts; the history readers split there.
  'directoryLakeWindowStart',
  'domainEventOf',
  // K-69: one scope's lake shipment, for a scope's own wake as well as the pass.
  'drainScopeEvents',
  'driverDeclarationsOf',
  // #3540: which of a manifest's schedules are due by event; both adapters register them.
  'dueByEventSchedulesOf',
  // #37: a ledger row as the retry takes it, one mapping for both adapters.
  'dueOwedErasureOf',
  'dumpMetaValue',
  // #2555: why a staff restore or import on a host the control plane runs may not load a dump.
  'dumpRoleRefusal',
  // #2447: a dump's stored roles and seats, which a restore's role set is judged against.
  'dumpRoleState',
  'dumpRowsInsert',
  // K-65 (#3539): an additive release into an earlier major, on its own script.
  'earlierMajorReleaseTarget',
  'earlierMajorsOf',
  'effectiveOutcomes',
  'effectiveRoleGrantQuery',
  // D-91: a tenant's own egress policy per app, one column on the tenant's row; both adapters write and read it.
  'egressPolicyHeld',
  'egressPolicyIn',
  'egressPolicyWrite',
  'emittedHere',
  'emittedReportOf',
  'emittedSinceQuery',
  'emptyImportResult',
  // K-69 (#3540): one scope's orphan-attachment visit, for a tenant's alarm as well as the pass.
  'emptyOrphanAttachmentReport',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'emptyRecord',
  'endOutsideConnectorStartIn',
  'enqueueAttachmentText',
  'ensureDirectoryLakeTriggers',
  'entitlementDenial',
  'entitlementDenialLine',
  'entitlementsOfTenants',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'entityOfRef',
  'entitySeqParams',
  // The archive/trash guard triggers' version: adapter-cloudflare's migration stamp names it in its digest.
  'entityStateGuardVersion',
  'entityStateMigrations',
  'entityVersionOf',
  'entityVersionQuery',
  // #3638: a bind of an environment's preview, judged in the bind's own write before its first own-script serve.
  'environmentBindRefusalIn',
  // #3638: the refusal of an unacknowledged serve into an environment, and the version it is judged against.
  'environmentCheckpointRefusal',
  // #3639: the environment a preview's scope slug names, previewScopeSlug's inverse.
  'environmentOfPreviewSlug',
  // #3639: the environment a scope belongs to whatever its effects, what erasure finds its broker by.
  'environmentOfScopeIn',
  // D-83 (#3530 step 5): an edge per environment. Which instance answers a peer call from a scope that
  // is no install; both adapters' resolvePeerInstance and the hosted peerCallTarget apply it.
  'environmentPeerPairIn',
  'environmentPeerRecordingIn',
  'environmentPeerResolutionIn',
  // D-83: an expiry on an environment's preview, refused in the expiry's own write on both adapters.
  'environmentPinRefusal',
  'environmentPinRefusalIn',
  'environmentPinnedNameIn',
  // #3638: the named environment a scope is the preview of, or null.
  'environmentPreviewOfScopeIn',
  // D-83: a push's reap claim on an environment's preview, refused in the claim's own write on both adapters.
  'environmentReapRefusal',
  'environmentReapRefusalIn',
  // D-93 Q3 and Q4: whether a scope's environment answers a provider from its recording, read by every open.
  'environmentRecordedConnectorIn',
  // D-83 with D-89: the environments' scopes a change to production's contract bindings re-seats with the install.
  'environmentScopesBoundFromIn',
  'environmentScopesOfAppsIn',
  'environmentSecretsIn',
  'environmentServeChangeAudit',
  'environmentServedVersionIn',
  'environmentSettingAudit',
  // D-83 (#3530 step 3): an app's environments, production first, never stored.
  'environmentsOf',
  'eraseSubjectFromModules',
  // A restore's owed erasures: why a re-run failed, as a code or class and never a message (both adapters).
  'erasureFailureClass',
  // A6 (#3472): one event's lake stamp, the read both adapters' scopes answer the lake receiver with.
  'eventLakeStateOf',
  'eventLakeStateQuery',
  'eventsOwed',
  // K-61 phase 3: a member invite's link exchanged by id, for the door admitting a verified address — both adapters run it.
  'exchangeBecomeLinkById',
  'exchangeCapability',
  // #3221: which connection each install of an exclusive (payment) provider lands through, shared by the pass and that door.
  'exclusiveLandingsOf',
  'executableSqlStatements',
  'executorOutcomeOf',
  // #5413: the executor drain's daily walk stamps and first-attempt reads, which both scope hosts read through.
  'executorWalks',
  'expiredScopeCopiesQuery',
  'exportBreakRefusal',
  'exportBreaksOf',
  // K-74 (#3469): a broker relays an event only through the producer's own export read.
  'exportDue',
  'exportOneVia',
  'exportReadPlan',
  'exportReadQuery',
  'exportedSinceQuery',
  'externalContentOf',
  'facetEvents',
  'fenceAttachmentSweep',
  'fencedOut',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'fencedRootsOf',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'fencedRowsPredicate',
  'fencedTables',
  // #2498: a runtime fetch as a FetchLike, converting a sized stream body; both hosts wrap their injected fetch.
  'fetchLikeOf',
  'fileEventClassified',
  'findingOfOpsFailure',
  'findingOfSweepRun',
  'finishStoreDriverRolloutIn',
  'foldMeterReading',
  'foldModelUsage',
  'forgetScopeStorage',
  'forgetSwitchesOf',
  'forgetVerticalScopeStores',
  // RFC wire-signing §7: the capability record's forget, run with deleteVertical.
  'forgetVerticalWireAuth',
  // #37: the walk from an erased scope to its forks, through a deleted copy between.
  'forkNotesOf',
  'forkedFromOfRows',
  // #5537: every parent a scope's rows name, for the walk from a stranded copy.
  'forkedFromsOfRows',
  'forksReaching',
  'frozenClock',
  'generateSealingKeyPair',
  'giveSupportGrant',
  'globalFetch',
  'grantEntityShapeIn',
  'grantEntityShapeOnceIn',
  // #3378: an open sign-up's shape, only on a record nobody holds it on.
  'grantEntityShapeUnheldIn',
  'grantedEntitiesForContext',
  // #3464: the guard both adapters' hosts put in front of their SecretBox.
  'guardSecretBox',
  'guardSecrets',
  'guardSpine',
  'guardSqlLimits',
  // #3474: a handoff round's outcome by what the broker acknowledged; both adapters' scopes.
  'handoffOutcome',
  // K-74: the reads a scope's handoff makes past its marks; both adapters.
  'handoffQueries',
  // An archived app's kept platform address: one rule both adapters' directories judge by.
  'heldHostnameSql',
  // #5796: a team's limit on those addresses, judged by both adapters inside the archive.
  'heldHostnamesToRelease',
  // #3360: the keys a person could pass a check for, one helper so both adapters answer `heldPermissions` alike.
  'heldKeysOf',
  'heldPurgePass',
  // K-63 (#3624): an erasure owed to a dependent is held before the master's erasure runs.
  'holdDependents',
  // #37: an erasure held before anything is erased, one rule for both adapters.
  'holdOwedErasureIn',
  'holdStoreDriverIn',
  'holdTermsOf',
  'holdingRunOf',
  // #3625 (K-64): the parent a typed scope naming none defaults to, on the pure host.
  'homeParentOf',
  // #3625 (K-64): the home scope of (tenant, app, environment), one rule both adapters' directories run.
  // #4599: the same rule over scope rows already read, which the dashboard joins an install by.
  'homeScopeAmong',
  'homeScopeIn',
  'hostnameHoldLapsed',
  'hostnameIsHeld',
  'idempotencyLookupQuery',
  'idempotencyOptedOutMessage',
  'idempotencyPruneStatement',
  'idempotencyRecordStatement',
  'impersonationByIdQuery',
  'impersonationListQuery',
  'impersonationRowValues',
  'impersonationStampOf',
  'importCursorSourceOf',
  // K-74's receiver's half: a declared import's subscription, and the set an adapter registers.
  'importSubscription',
  'importSubscriptionsOf',
  'inUnitMovesToAudit',
  'inUnitRoleRefusal',
  'indexVersionScopeStores',
  'insertConnectLink',
  'inspectUploadLink',
  'installReconciled',
  'installReleaseNoticeOf',
  'installsReconciledNote',
  'installsReconciledOf',
  // B18: the one rule both adapters decide the lift by.
  'intentCapsLifted',
  'intentPayloadCarriesSubject',
  // #3471 (A5): an intent's state for the live receiver; both adapters' scopes.
  'intentStateOf',
  // #3471 (A5): the one read behind it.
  'intentStateQuery',
  'invocationLine',
  'isAcceptedReadSignals',
  // The control plane tells a lost race, which it tries again, from a refusal.
  'isActivationRace',
  'isActiveContentType',
  'isAdminArchiveOwner',
  // K-81: a process another app started by a queued call, its starter read back each step.
  'isAppStarter',
  'isAppStoreProofMinter',
  'isBindExportBreakRefusal',
  'isBoundPeerTarget',
  'isCheckedWithin',
  'isConnectorRefusal',
  'isCopyLoad',
  'isCopyMarkInsert',
  // #3471 (A5): a mode as the control plane answers it.
  'isDeliveryMode',
  'isDeliveryRefusal',
  // #2349: which migration versions the set digest leaves out.
  'isDerivedMigrationVersion',
  'isExportBreakRefusal',
  // #2540: `exportBreaksOf`'s refusal to judge, which a door phrases for its caller.
  'isExportBreakUnjudged',
  // K-69 (#3540): whether a scope-work point is a fixed cadence's cost, for the host and a reader.
  'isFixedCadenceWork',
  'isHomeScopeCandidate',
  'isLifecycleWrite',
  'isLiveCopyState',
  'isMediaTypeEssence',
  'isModuleErasureCounts',
  'isPeerInstanceOf',
  'isPrimaryScope',
  'isPrimaryScopeRow',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'isRefusalCode',
  'isRetentionReapDue',
  'isSearchIndexTable',
  'isSecretBoxConfigured',
  // #2498: the streamed-body helpers the adapters, the platform's vertical client and test fakes use.
  'isSizedByteStream',
  'isSnapshotReapDue',
  'isSpineTable',
  'isSupersededOutcome',
  'isTenantReapDue',
  'isTenantRoleTuple',
  'isUnreachableParent',
  'isUpgradeRequest',
  'isVouchedWithin',
  'isWireNonceTable',
  'isWireNonceWrite',
  'isWriteStatement',
  'issueExemplarOwner',
  'jobKeySeats',
  'jobPassOf',
  'jobPassPageArgs',
  'jobRunDueAt',
  // D-85: the run-end event a declared run writes with its outcome; both adapters' job stores call it.
  'jobRunEndedOutbox',
  // §6 row 30: a process run's ledger records, built beside `jobRunEndedOutbox` by both adapters.
  'jobRunLedgerOutbox',
  'jobRunListLimit',
  'jobRunOf',
  'jobSystemKeysOf',
  // A move's two stores held still while its route changes: the scope's store judges, the control plane asks.
  'judgeMoveSeal',
  'judgeReadAnswers',
  'judgedBindingsOf',
  // What became of the requests a restore in place brings back: written after the load (keep), read before it (kept). Both adapters.
  'keepIntentOutcomes',
  // #5796: what a team keeps, and the admin row of an address its limit released; both adapters.
  'keptAddressesIn',
  'keptIntentOutcomes',
  'keptLimitRelease',
  'kernelJobFor',
  'keysStillNeeded',
  // #2498: a sized stream as the runtime's fetch and R2 take it; the R2 store and the vertical client use it.
  'knownLengthInit',
  'knownLengthStream',
  // A6 (#3472): the lake receiver both adapters' brokers deliver to.
  'lakeEventReceiver',
  // #3235: what a connector's tenant may read about their app refusing a landing call; connectors call it.
  'landingRefusalSaid',
  'legacyStoreDriverConflict',
  'legacyStoreDriverRenames',
  'licensedOrphanIds',
  'lifecycleReceipt',
  'lifecycleRefusal',
  'listConnectLinks',
  'listCostDayRows',
  'listCostRollupDayRows',
  'listFindingRules',
  'listFindings',
  'listIndexMigrations',
  'listIndexPlans',
  'listMeterDayRows',
  'listMeterDayTakeRows',
  'listQuery',
  'listRegistryTenantsIn',
  'listRequestDayRows',
  'listRequestRollupDayRows',
  'listScopeAttachmentStorageRows',
  'listScopeStorageAttemptRows',
  'listScopeStorageRows',
  'listScopeStoreStorageRows',
  'listSourceReads',
  'listStaleScopeRows',
  'listStaleScopeTakeRows',
  'listSupportGrants',
  'listSystemSwitchRecords',
  'listVerticalOwnerRows',
  'listedPromoteRefusal',
  // #3471 (A5): the real receiver for intents, both adapters' brokers.
  'liveIntentReceiver',
  'liveStoreDriverApprovalIn',
  'loadDirectoryDump',
  // #2450: a staged load drops a copy's capability rows by table name, never holding them as an array.
  'loadDropsRowsOf',
  'loadSchemaLoss',
  'loadSchemaRecord',
  // #3721: the sentence a restore's role refusal ends with when its data came from another scope,
  // shared by vertical-host's restore route and adapter-cloudflare's load so both name it alike.
  'loadedFromScopeNote',
  // #2555: the directory's role set a load projects, judged against the state it has just loaded.
  'loadedRoleSetRefusedRole',
  'localContainerPasses',
  // D-85: the open records an erasure (announced) or a copy's load (silently) settled, closed as lost.
  'loseSettledJobPasses',
  'loseVanishedJobPasses',
  // K-65 (#3539 part 2): an earlier major's end date, and the refusal of a stated one too soon.
  'majorEndRefusal',
  'majorEndsAt',
  'majorMigrationsRefusal',
  'majorOf',
  'manualClock',
  'mapDenialRow',
  'mapDenialSummaryBuckets',
  'mapImpersonationRow',
  'mapRefusalRow',
  'markCopyOrigin',
  // K-68 (directory split), step 3a: a crossing's claimed step, run by both directory objects.
  'markCrossingClaimedIn',
  'markGuardRefusal',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'markOf',
  'markOutsideMembers',
  'markSwitchOwed',
  'markupRecordValues',
  'markupScheduleOf',
  'memberAddedAudit',
  // #3367: the executor's parse of a removal, which a vertical states as the event's payload (`emittedPayloads`).
  'memberRemoveRequestedPayload',
  'membershipCopiesOwed',
  'membershipCopyExecutorId',
  'membershipCopyPlan',
  'membershipEntity',
  'membershipFencesBackfillSql',
  'membershipFencesTableExists',
  'membershipRemoveExecutorId',
  // K-74: a handoff read's rows as the messages they become; both adapters.
  'messagesOf',
  'metaValueIn',
  'meterDayOfRow',
  'migratesFrom',
  'migrationChangeRefusal',
  'migrationDigest',
  'migrationDivergence',
  'migrationFailedError',
  'migrationProgress',
  'migrationSetDigest',
  'migrationSetDivergence',
  'migrationSteps',
  'mintBecomeCapability',
  'mintBecomeCapabilityAsPrincipal',
  'mintBindLinkAsPrincipal',
  'mintCapabilitySecret',
  'mintSourceRead',
  'mintSourceUpload',
  // #2996 (K-64): store proofs — both adapters mint, redeem and build their store stub's invoke here.
  'mintStoreProof',
  'missingAttachmentStore',
  'moduleDeclaration',
  'moduleDeclarationOf',
  'moduleErasurePlan',
  'moduleLog',
  'moduleMigrations',
  'moduleRowsErased',
  'moveImportCursor',
  // The mark a move has on its scope in the directory: the control plane releases it by name where the answer that gave it was lost.
  'moveMarkOf',
  'moveSealInForce',
  'moveSwitch',
  // Which ends of a move were not held still, written on the bind's admin row by both adapters.
  'moveUnheldOf',
  // D-83 (#3530 step 5): the named environment a scope is and may act as now (active, pinned), or null.
  'namedEnvironmentScopeIn',
  'newImpersonationSession',
  'newMarkupRow',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'nextDependentErasureAt',
  // #37: the owed-erasure ladder, the dependents'.
  'nextOwedErasureAt',
  'noSealingKeyMessage',
  'noopConnectorCallRecorder',
  'normalizeUploadMediaType',
  // #2447: each adapter's set of keys its registered modules declare, marked or not.
  'noteDeclaredKeys',
  // #2430: each adapter's set of keys its registered modules reserve to a system principal.
  'noteReservedKeys',
  // #3540: `ctx.scheduleDue`, one write both adapters wire.
  'noteScheduleDue',
  'noteStoreScriptQuietIn',
  'noteTransitionInto',
  'noteUncheckedCompletion',
  'observeFinding',
  'observeStoreCall',
  'onRequestLandingFor',
  // K-68 (directory split), step 3a: adapter-sqlite's one-database seam.
  'oneDatabaseDirectoryObjects',
  // K-73: opening or nesting it, refusing a second actor.
  'openAccessSummary',
  // #2514: both adapters open an attachment's bytes as a stream through it.
  'openAttachmentByteStream',
  // K-68 (directory split), step 3a: what the safety net resumes, read by both directory objects.
  'openCrossingsIn',
  'openEnvironmentSecretRows',
  'openSealed',
  'openSupportRead',
  'openVerticalOwnerRow',
  // D-93 Q4: a recorded connection opens only for a caller that can answer from the recording.
  'openedRecorded',
  'operationKeyOf',
  'operationNotInScopeType',
  'operationSeriesQuery',
  'operationsFor',
  // #2540: the reference narrowing both adapters' ops-failure lists run.
  'opsFailureReferenceWhere',
  'orgChangeBound',
  'orphanSweepLicensedAt',
  'orphanSweepVersionRefusal',
  // Until when the other open move stands, for the refusal (`COPY_OPEN_MOVES_SQL`).
  'otherMoveUntil',
  // #3540: the scope alarm's prune beside the pass's: what it deleted (answered once), its answer, hour, lap and summaries.
  'outboxAlarmPruned',
  'outboxPruneAlarmAnswer',
  'outboxPruneHandOffAnswer',
  'outboxPruneHour',
  'outboxPruneHourStart',
  'outboxPruneLapOpen',
  'outboxPruneSummary',
  'outboxPruneSummaryOf',
  'outboxSubscriberDigest',
  'outboxSubscribersOf',
  'outsideCeiling',
  'outsideConnectorStartsPendingIn',
  'outsideGate',
  'outsideReleaseHoldersIn',
  // A restore's owed erasures: the scope's retry wait after n failed passes, 60 s doubling to 1 h.
  'owedErasureBackoffMs',
  // #37 with K-69: the rung a claimed owed erasure is left on, shared by every starter.
  'owedErasureClaimUntil',
  // #37: a ledger row as staff read it, one mapping for both adapters.
  'owedErasureOf',
  'owedForTheMarkAlone',
  // #3962: the role a scope of a type seats its owner in; provisioning and the hand-over ask it.
  'ownerRoleOfScopeType',
  // #4361 row 6: the signal socket's words, limits and read table (read-signals.ts).
  'pageSignalSchema',
  // #2995: a type other than home is provisioned under a parent (the owner's word on #3604).
  'parentlessScopeRefusal',
  // K-70: the control plane's capture switch.
  'parseDirectoryLakeCapture',
  'parseScopeDelegation',
  'parseValidationRecords',
  'passDoorRequestOf',
  'pastUnowedEvents',
  'pausedSql',
  'pausedUntilAt',
  'payerOf',
  'payerSql',
  // #4401: who may write a peer binding (a suspended caller only clears); both adapters' judges run it.
  'peerBindingCallerMay',
  // #2252: the peer rule the adapters' doors, the platform's resolvers and the dashboard share.
  'peerBindingFor',
  // K-63: what a binding write that only changes the live row it read (`expectHeld`) is refused with.
  'peerBindingGoneMessage',
  'peerBindingHeldMessage',
  'peerBindingName',
  'peerBindingOf',
  'peerBindingWrite',
  'peerCallerAt',
  'peerGrantsStatus',
  'peerIntentReceiver',
  'peerSeatCapOf',
  'peerSeats',
  'peerSubjectRef',
  'peerVerticalSpellings',
  'pendingCopyKeepAliveParams',
  // K-63: the people-master record on a peer binding, written by both adapters' `setPeerBinding`, and the
  // rule the directory refuses an unbound master's call by (adapter-cloudflare's `readPeerCallTarget`).
  'peopleColumnAfter',
  'peopleMasterAppIn',
  'peopleMasterUnbound',
  // #3108: the principal a persona is seated as in a deployed preview, stable across pushes.
  'personaPrincipal',
  // D-89 (row 14 step 3-3): the personal fields a bound call is answered without; both adapters strip them.
  'personalWithheldFrom',
  // #3316: whether a statement split is the whole call — the scope-work meter splits a batch
  // to count each statement's rows only when it is, as `guardSpine` does.
  'piecesReproduce',
  // K-74: the outbox lake writer, shared by the control plane's sink and the app script's broker-owned lake.
  // K-74: the check of a lake row against its stream's columns, shared by the event sink and the directory's.
  'pipelineMisfit',
  'pipelineRowBytes',
  // #3232: a preview fork's sample, planned and read by the hosting adapter's own SQL.
  'planDumpSample',
  'planExportBatch',
  'planMigrations',
  // D-94: the keys a platform-called offer seats for its module's system principal, and which module
  // answers the platform's ask; both adapters apply them.
  'platformCalledOfferKeysOf',
  'platformCalledOffererOf',
  'platformIntentFailureMessage',
  'platformRequestHistoryQuery',
  'platformRequestOf',
  'platformRequestRedactionParams',
  'platformRequestRedactionQuery',
  'plausibleCapabilitySecret',
  'plausibleSessionToken',
  // #3314: the expiry both adapters stamp on a pre-promote snapshot, so the two cannot differ.
  'prePromoteSnapshotExpiresAt',
  // D-83 (#3530 step 3): a preview's scope slug, which the preview routes and an environment both find it by.
  'previewScopeSlug',
  'processDeadlineOf',
  // K-80: the terms a person's peer call started a process under, which both adapters keep on the run.
  'processDelegationOf',
  'processDueBy',
  'processPassHolds',
  // D-90: a process run's status, for the person following it (the status address of a declared wait).
  'processRunStatusFor',
  'processStarterOf',
  'processStarterSubject',
  'processStepRefusal',
  'projectDirectoryLakeRow',
  'projectLakeColumn',
  'promoteRaceRefusal',
  'promoteReviewDigest',
  'promoteReviewRefusalOf',
  // #2996 (K-64): store proofs — both adapters mint, redeem and build their store stub's invoke here.
  'proofCheckedStoreInvoke',
  // K-69: the provision reconcile's one rule, read by the batched pass, the on-wake handler and the count.
  'provisionReconcileTarget',
  'provisionedParent',
  'provisionedScopeType',
  'provisionedVersionsParams',
  'provisioningChain',
  // #3540: the prune's judgement with nothing written, the scope alarm's dry run beside the pass's prune.
  'prunableOutbox',
  'pruneCostDayRows',
  // K-70: the window prune both adapters run.
  'pruneDirectoryLakeWindow',
  // K-69: the pass's net over the directory's samples, asking the lake while a data set captures; both adapters run it.
  'pruneDirectoryScopeStorageRows',
  'pruneDrainedOutbox',
  'pruneFindings',
  'pruneInputOf',
  'pruneMeterDayRows',
  'pruneRequestDayRows',
  'pruneScopeStorageRows',
  // K-69 step 6: one tenant's storage samples past retention, after its meter reading and the lake's copy; both adapters run it.
  // K-68 step 3e: one tenant's meter days past retention, in its own directory object.
  'pruneSweepReports',
  'pruneTenantMeterDayRows',
  'pruneTenantScopeStorageRows',
  'publishedMigrationDigest',
  // #3540: when a scope's purges are next due, read from its trashed rows; both adapters arm and run by it.
  'purgeDueAt',
  'purgeDueOf',
  'purgeHeldBy',
  'purgeOnlyKeysOf',
  'purgeReportOf',
  'purgeStillDue',
  // #2498: both adapters land an upload's bytes through it, a buffer or a stream.
  'putAttachmentBytes',
  'queueAttachmentTextBackfill',
  'quotedColumnList',
  'raiseScopeMembershipFence',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'reachDependents',
  'reachesWithin',
  'readAttachmentText',
  // Track B: a scope class move carries its text, one page at a time.
  'readAttachmentTextPage',
  'readAttachmentTextRecheckPage',
  'readAttachmentTextRows',
  'readAuditedOperations',
  'readBecomeLinkStates',
  'readBoundedTenantStorageGauge',
  'readCapabilityPage',
  // K-68 (directory split), step 3a: a claim's read, run by the Cloudflare registry object.
  'readClaimIn',
  'readConnectLink',
  'readCostDirectory',
  'readDeadLetters',
  'readDirectoryLakeBackfill',
  'readDirectoryLakeCapture',
  'readDirectoryLakeCensus',
  'readDirectoryOutbox',
  // #5413: an executor drain's due rows, the last day's first attempts and the journal's due retries, for both scope hosts.
  'readDueExecutorRows',
  'readExecutorDelivery',
  'readHistory',
  'readInvocation',
  'readLifecycle',
  'readLifecycleFlow',
  'readOperationSeries',
  'readOutsideConnectorReleases',
  'readPassReceiptPrior',
  'readPendingPlatformRequest',
  'readPendingPlatformRequestPage',
  // K-63: the read behind `ctx.personProfile`, called by both adapters so they answer alike.
  'readPersonProfile',
  // #3540: the purge lap a scope's alarm reads to tell a run that made progress from one that did not.
  'readPurgeLap',
  'readRequestMeterDayRows',
  // #3540: one due-by-event schedule's state, which decides who runs it and when.
  'readScheduleDue',
  'readScopeHistory',
  'readScopeTimeline',
  'readStoreDriverAttestation',
  'readStoreDriverGoodRollout',
  'readStoreDump',
  'readStudioAdmission',
  'readStudioAdmittedScopes',
  'readSubjectPage',
  // The connector sweep marker: the connection's sweep-attempt marker, read where an OK sweep's row may be held back (a binding's last OK).
  'readSweepMarker',
  // #4361 row 6: the signal socket's words, limits and read table (read-signals.ts).
  'readTableSchema',
  'readTenantRequestMeterRows',
  'readTimeline',
  'readUndrainedOutbox',
  // K-70: the wire down channel's own record, as both adapters read it.
  'readWireDownChannel',
  'readWireWalkPasses',
  // Both adapters' `listScopesReadable` map directory rows through it, so they name an
  // unreadable row alike.
  'readableScopes',
  // A tenant reap revokes the team's connections in bounded units; both adapters answer the same refusal.
  'reapConnectionsLeftRefusal',
  'reapTenantThroughScopes',
  // #4828 (1): a directory restore applies again the connection revocations it is about to replace; both adapters run it.
  'reapplyConnectionRevocations',
  // A directory restore writes again the key tombstones it is about to replace; both adapters run it.
  'reapplyKeyTombstones',
  'reassertActionOf',
  'reassertEntry',
  'reassertOffRow',
  'reassertOnRow',
  'rebindRaceRefusal',
  'rebindReviewDigest',
  'rebindReviewRefusalOf',
  // #3471 (A5): which receivers a message is owed by its handoff mode.
  'receiversFor',
  'reconcileAttachmentText',
  'reconcileProgressOf',
  'recordAttachmentText',
  'recordAuditOutcome',
  'recordConnectorCall',
  'recordCostContainerRows',
  'recordCostDayRows',
  'recordCostR2Rows',
  // K-68 (directory split), step 3a: a crossing's intent, run by both directory objects.
  'recordCrossingIn',
  'recordJobPassEgress',
  'recordMeterDayRows',
  'recordOrphanSweepLicence',
  // #37: one try at an owed erasure, one rule for both adapters.
  'recordOwedErasureIn',
  'recordOwnershipSteps',
  // K-68 step 3e: one tenant's row of the pass's meter snapshot, taken in its own directory object.
  'recordPassMeterDayRow',
  'recordRequestDayRows',
  'recordScopeAdmin',
  'recordScopeMembership',
  'recordScopeObjectIdRow',
  'recordScopeObjectRow',
  'recordScopeStorageRows',
  'recordStaleScopeRows',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'recordStatement',
  'recordStoreDriverReleaseIn',
  'recordStoreDriverRevokeWalkIn',
  'recordSwitchedOff',
  'recordSwitchedOn',
  // #2351: both directories' read and write of the digest of the migrations read from a bundle.
  'recordVersionMigrationsExtracted',
  // K-69: one tenant's meter reading on its first wake of a day; both adapters run it.
  'recordWokenMeterDayRows',
  'recordWriteSuperseded',
  // D-93 Q4: the network a recorded connection's connector is handed, the one place a recording answers.
  'recordedConnectorFetch',
  'recordedOffFromWire',
  'recordedStoreClasses',
  'redactSecretText',
  'redactSecrets',
  'redactSubjectDirectoryText',
  // A subject erasure's pass over the platform requests, one function both adapters run.
  'redactSubjectIntentsIn',
  'redactSubjectJobRuns',
  'redactSubjectScopeText',
  'redeemOrReplayUploadLink',
  'redeemSourceRead',
  'redeemSourceUpload',
  // #2996 (K-64): store proofs — both adapters mint, redeem and build their store stub's invoke here.
  'redeemStoreProof',
  'redeemUploadLinkInTransaction',
  'refusalInsert',
  'refusalJournalText',
  'refusalListQuery',
  'refusalOf',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'refusalText',
  'refusalsAdmitGuards',
  'refuseCondemnedAttachment',
  'refuseCondemnedInDump',
  'refuseDelivery',
  'refuseEntitlement',
  'refuseHeldEntity',
  // Both adapters judge a scope store's incoming tables with it before a load writes anything.
  'refuseStrayStoreCells',
  'refuseTrashedTarget',
  // D-80: no live tenant has a deleted manager; both adapters' directories refuse either way round.
  'refuseUnderDeletedManager',
  'refuseUnlicensedOrphanSweep',
  'refuseWhileManaging',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'registerContextFence',
  'registerMembershipExecutor',
  'registerTrashTargets',
  'registeredContainerPasses',
  'registeredMigrationsOf',
  'registryImportCandidates',
  // #2446: the reservation a pushed registry marks, and the promote's question of a scope it moves.
  'registryReservations',
  // The range a prefix of a tuple's relation is read by; both adapters' checkers seek with it.
  'relationPrefixRange',
  // #3492: the relay's three seams over a host's own doors, and the key a resume is handed over under.
  'relayResumeKey',
  'relayScopeEnds',
  // K-74's receiver's half: the id a relayed event is kept under in the receiving store.
  'relayedMessageId',
  'releaseArtifactsOf',
  // K-68 (directory split), step 3a: a claim release or tombstone, run by the Cloudflare registry object.
  'releaseClaimIn',
  'releaseEnvironmentServeIn',
  'releaseFreeSlots',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'releaseKeySql',
  'releaseNoticeVersionIds',
  'releaseParkedPasses',
  'releaseRoleSetRefusal',
  'releaseRolesAskScopes',
  // A scope that ends releases its hostnames: both adapters' forced reap and the control plane's reaps run it.
  'releaseScopeHostnames',
  'releaseStoreDriverHoldIn',
  'releaseWithinMajorRefusal',
  'releasedEarlierMajorJson',
  // D-83 (#3530 step 3): taking an environment's name off its preview.
  'removeEnvironmentIn',
  'repairDerivedObjects',
  'replayFor',
  // #2321: see MIGRATION_REPLAY_API.
  'replayMigrations',
  'replayStoreErasures',
  'repointScopeGrants',
  // #3474: the scope's handoff point, both adapters' scopes.
  'reportHandoff',
  // #3374 (K-58 step 6): module code asks for a consent round by writing, as it asks for mail.
  'requestConnect',
  // #3374 (b), #3476: and a pasted credential, which the platform's own form takes.
  'requestConnectCredential',
  // #3374 (b): and a mailed connect link, which the platform mints and mails.
  'requestConnectLink',
  // #3374 (d)(1): the relay writes, asked for by writing.
  'requestConnectLinkRevoke',
  'requestConnectionBind',
  'requestConnectionRevoke',
  'requestConnectionUnbind',
  'requestDayOfRow',
  'requestEmail',
  'requestMailInAddressChange',
  'requeueUnsupportedAttachmentText',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'requireKeySql',
  'requiredEntitlementFor',
  // K-85 (#4855): a second key on part of a scope, for both adapters.
  'requirementsAbove',
  // #2430: the refusal both adapters' raw grant doors and `ctx.grant` answer for a reserved key.
  'reservedGrantRefusal',
  // #2447: the refusal both adapters' role definitions (defineRole, a projected role set) answer.
  'reservedRoleDefinitionRefusal',
  // #2430: the one refusal both adapters' role doors (and the ControlPlaneDO's membership unit) answer.
  'reservedRoleRefusal',
  // #2447: `reservedRoleDefinitionRefusal` over a role set defined at once.
  'reservedRoleSetRefusal',
  'reservedRoleSetRefusedRole',
  // #2430: the refusal both adapters' reconcile of declared entity-grant shapes answers.
  'reservedShapeRefusal',
  'resolveAttachmentTextBounds',
  // #3139: a range read's span, resolved once for both adapters and the routes that serve it.
  'resolveByteRange',
  'resolveCapabilitySession',
  'resolveDownloadLink',
  'resolveNamedPeerScopeFrom',
  'resolvePeerInstanceFrom',
  'resolveRetryPolicy',
  'resolveScopeRecord',
  'resolveVerticalInstanceFrom',
  'restoreConnectLinkRow',
  'restoreSwitchRecord',
  'retentionCutoff',
  'retentionReapDueAt',
  'retentionWindowDays',
  'retireScopeStorage',
  // K-74: the wait after n failures on a schedule; the handoff and the broker share it.
  'retryAfter',
  // K-63 (#3624): an erasure at a master reaches its dependents; both adapters keep what is owed.
  'retryOwedDependentErasures',
  'revokeBecomeCapabilityAsPrincipal',
  'revokeCapabilityAsPlatform',
  'revokeConnectLinkRow',
  'revokeFindingRule',
  'revokeLinksOfErased',
  'revokeScopeRoles',
  'revokeStoreDriverReleaseIn',
  'revokeSupportGrant',
  // #37: the rewind's two judges (the control plane's, the scope's own) and the sentence they refuse with.
  'rewindCrossesErasure',
  'rewindErasureRefusal',
  'rewindErasureRefusalText',
  'roleNotOnScopeType',
  'rowCountTable',
  'rowSequencesOf',
  'rowlessAttachmentIds',
  'runAttachmentExtractor',
  'runConnectorSweep',
  'runCrossVerticalFrom',
  // K-68 (directory split), step 3a: drives a crossing across two objects; the Cloudflare seam calls it.
  'runCrossing',
  // K-74: one delivery pass over a broker store; both adapters' brokers.
  'runDeliveryPass',
  'runDueJobRuns',
  'runJobPass',
  'runMigrationStatements',
  'runPlatformSweep',
  'runPurgePass',
  // #4361: the rules of a batched read, written once for both adapters.
  'runReadsTogether',
  'runningVersionOf',
  // #2514: the runtime's running digest where it has one; the platform's client reads streams with it.
  'runtimeSha256',
  // K-64: whether two scopes name the same script and version, compared alike in the stores and the control plane.
  'samePair',
  'samePeerVertical',
  // #3232: a preview fork's sample, planned and read by the hosting adapter's own SQL.
  'sampleFilters',
  // #3232: a preview fork's sample, planned and read by the hosting adapter's own SQL.
  'sampleGraph',
  // #3540: the earliest due-by-event schedule, which a scope arms its alarm for.
  'scheduleDueAt',
  'scheduleStateHasKind',
  // What a restore left a scope without, from two reads of it around the load.
  'schemaObjectsGone',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'schemaOf',
  // D-83 with D-89: the contract bindings to a scope, a named environment's derived from its install's.
  'scopeContractBindingsIn',
  // K-64: a move of a scope judged beside its parent and children; both adapters run it.
  'scopeFamilyRefusalIn',
  'scopeMembershipFence',
  'scopeMembershipStateIn',
  'scopeMembershipTakenIn',
  'scopeMoveOf',
  // K-64: whether the store that wrote a move judged the family; both adapters answer with it.
  'scopeMovedOf',
  'scopeNotHeldRefusal',
  'scopeObjectsDueRows',
  'scopeOwesSwitch',
  'scopeRetentionDays',
  'scopeRoleHolders',
  'scopeRoleTupleOf',
  'scopeScriptCopyOf',
  'scopeStoreLifecycleOf',
  'scopeStoreRunnersOf',
  'scopeTypePlanOf',
  'scopeTypePlanOfManifest',
  'scopeTypeRoleRefusal',
  'scopeTypeRuns',
  'scopesSwitchedOffFor',
  // K-74: a relay failure's text screened against erasure tombstones; the pure host's per-app relay edges reuse it.
  'screenRelayError',
  // #5265: the deleted-app script guard's read by script name across every tenant; both adapters run it.
  'scriptHoldsIn',
  'scriptMajorOf',
  // D-83 (#3530): a peer recording scrubbed by the directory whatever its mark says; both adapters await it.
  'scrubbedPeerRecordingOf',
  'sealAdminArchive',
  'sealTo',
  // #3530 step 6: the keys a scope seals to by its reach; both adapters apply the one rule.
  'sealingKeysForReach',
  'searchAttachments',
  'searchIndexMigrations',
  'searchIndexPlans',
  'searchLimit',
  'searchMatchExpression',
  'searchQuery',
  'searchStateWhere',
  'searchWhereOf',
  'seatScopeTuple',
  // #3108: a vertical's sample world, seated alike by the dev server and a seeded preview.
  'seatWorld',
  'seatWorldWith',
  'seatedContractsOf',
  // #3625 (K-64): a second install refused, in both adapters' directory write.
  'seatedEntitlementsOf',
  'secondHomeRefusal',
  // #3464: the canary's read-only preflight, behind a staff route on the control plane.
  'secretBoxCanaryPreflight',
  // #3464: the K-24 receipt that preflight leaves, verdicts only, the same on both adapters.
  'secretBoxCanaryReceipt',
  // K-74: the outbox lake writer, shared by the control plane's sink and the app script's broker-owned lake.
  'sendPacked',
  // #3488: the sender's delivery declarations by type, as a scope's handoff reads them.
  'senderDeliveryOf',
  'serveContainerPassDoor',
  'servedFromRow',
  'servesAsFrom',
  'servesNowParams',
  'servingRaceRefusal',
  'setDirectoryLakeCapture',
  // D-93 Q3: a connector recording an environment holds, recorded by both adapters' directories.
  'setEnvironmentConnectorRecordingIn',
  // #3530 step 6: an environment given connections of its own, recorded by both adapters' directories.
  'setEnvironmentEffectsIn',
  'setEnvironmentPeerPairIn',
  'setEnvironmentPeerRecordingIn',
  'setEnvironmentSecretIn',
  // #3530 step 4: what an environment's own script runs, recorded by both adapters' directories.
  'setEnvironmentServingIn',
  // D-83 (#3530): an environment's own settings, recorded by both adapters' directories.
  'setEnvironmentSettingIn',
  'setFindingStatus',
  // The connector sweep's failure back-off, ended where a person stores a credential again.
  'setSweepFailing',
  'settleConnectionUse',
  'settleCopiedWork',
  // K-68 (directory split), step 3a: a crossing's settle, run by both directory objects.
  'settleCrossingIn',
  'settleLifecycleAfterLoad',
  'settleOutcomeParamsOf',
  'settleOutsideConnectorDeliveryIn',
  'settlePlatformRequestIn',
  'settleSourceRead',
  'settleSourceUpload',
  // Settled mail: what that visit answers, parsed by the control plane.
  'settledMailAnswer',
  // Settled mail: what is left of a mail's row after that, for the issuer's own table.
  'settledMailWithoutPerson',
  'shapeProtectedTypesQuery',
  // #4361 row 6: the signal socket's words, limits and read table (read-signals.ts).
  'shapeReadInput',
  'shapeTopUpBatch',
  // #4361 row 7: the reads a host may run once for everyone their declared check admits.
  'sharedReadChecksOf',
  // The subjects a load owes, read off the directory; the Cloudflare host reads them once per restore.
  'shreddedSubjectsOf',
  'snapshotReapDueAt',
  'socketStateOf',
  'sourceReadRefused',
  'sourceUploadRefused',
  'sourceWriteTypeAdmitted',
  'spineColumnAdditions',
  'splitManifestMigrations',
  'splitSqlStatements',
  'splitVersionMigrationsBatch',
  'staleCarryRevertRow',
  'staleCarryReverts',
  'stampReleased',
  'startAttachmentTextBackfill',
  'startAttachmentTextRecheck',
  'startJobRun',
  'startPlatformSweeper',
  'startThenRun',
  // K-80: those terms read back off the run, which both adapters reopen the person's door under at each step.
  'startedUnderOf',
  'statefulTablesOf',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'stillClean',
  'storageRetentionHorizon',
  'storeAppHoldKey',
  'storeDriverApprovalsIn',
  'storeDriverRebuildIn',
  'storeDriverReleaseIn',
  'storeDriverRevokeWalkIn',
  'storeDriverRolloutPendingIn',
  'storeDriverRolloutWalkedIn',
  'storeDriverStateIn',
  'storeDumpPages',
  // K-67: a host with no router in front of its store refuses a person's token, on both adapters.
  'storeOnBehalfUnverifiable',
  'storeScriptQuietIn',
  // Settled mail: count or clear, as the prune visit is asked.
  'storedMailMode',
  'storesFencedRefusal',
  'strandJudgmentsOf',
  'streamPosition',
  'subjectErasureClaimParams',
  'subjectGrantState',
  // What an erasure changed, summed; both adapters count a re-run by it.
  'subjectRedactionRows',
  'sumCostDayRows',
  'supersedeMajor',
  'supersededMajorsJson',
  'survivingChanges',
  'sweepOrphanAttachments',
  'sweepRunsIntentHasKind',
  'switchActionOf',
  'switchAuditSubject',
  'switchFencesOf',
  'switchNotFoundMessage',
  'switchPeer',
  'switchRecordStatesOf',
  'switchRecordedOff',
  'switchRecordsOf',
  'switchSubjectOf',
  'switchSupersededMessage',
  'switchSystemSchedules',
  'switchedOffByOf',
  'switchedOffOf',
  'switchesBackfillSqlOf',
  'switchesDdlOf',
  'switchesOwedOf',
  'switchesTableExists',
  'switchesTableOf',
  'systemGrantsStatus',
  'systemScheduleState',
  'systemSwitchedOff',
  'systemSwitchedOffMessage',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'tablesNamed',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'tablesWritten',
  // Track B: the target of a scope class move takes the text it carries, one page at a time.
  'takeAttachmentTextPage',
  'takePassSlot',
  // K-69 (#3540): one scope's storage-gauge reading, taken by the tenant's alarm the gauge phase handed it to.
  'takeScopeStorageReading',
  'telemetryRetentionStatements',
  'tenantCoverage',
  'tenantHeldOf',
  'tenantHoldsGrant',
  // K-68 (directory split), step 3a: a tenant directory object's ledger owner.
  'tenantOwnerOf',
  'tenantReapDueAt',
  'tenantRoleKeyOf',
  'tenantSystemSwitchedOffMessage',
  // #4361 row 6: the live filter (read-filter.ts), which the scope object records reads and writes with.
  'textMarks',
  'tooManyResultColumns',
  'tooManyTableColumns',
  'topUpEntityGrantShapes',
  'totalChanges',
  // #3474: a traceparent's trace id, for the handoff point.
  'traceIdOf',
  'ulid',
  // K-70: the lowest id of an instant, so a history page knows when it is past the seam.
  'ulidFloor',
  'ulidTime',
  'unbindEntityHolderBounded',
  'uncheckedView',
  'unconfiguredSecretBox',
  'undeclaredOperations',
  'undrainedEventsOf',
  'undrainedOffsetOf',
  'undrainedReadOf',
  'unjudgedAmong',
  'unjudgedBindingCallers',
  'unjudgedBindingRefusal',
  'unknownOutcomeOf',
  'unknownRoleError',
  'unknownScopeRefusal',
  'unreadableIndexLogLine',
  'unreadableIndexes',
  'unsettledCopyRefusal',
  'uploadContentTypeAllowed',
  // Asked at the two upload doors after the staff gate: a file that names none of its schema loads as it always did.
  'uploadedFileAccept',
  'verifiedStream',
  // K-70: an admin row's sealed archive opened and compared before the prune takes it.
  'verifyAdminArchive',
  'versionMigrationsExtractedOf',
  'versionMigrationsOf',
  // #3374 decision (c): a version's retirement date, judged once for both adapters.
  'versionRetirementJudgement',
  'versionSummary',
  'versionsAwaitDigest',
  'versionsAwaitSplit',
  'verticalOwnerNow',
  'verticalScopeStoresOf',
  'viewsMadeBy',
  'visibleContinuation',
  // K-69 (#3540): one scope's orphan-attachment visit, for a tenant's alarm as well as the pass.
  'visitOrphanAttachmentScope',
  'vouchedWithin',
  'walkEventCause',
  'walkEventEffects',
  'watchHeldTarget',
  'watchUpdatedStamps',
  'webCryptoSecretBox',
  // RFC wire-signing §7: a capability-record read's access-log target, the tenant its reach names.
  'wireAuthAccessTarget',
  'withCallRoles',
  // A restore's receipt with the scope's own re-run beside its stores'; both adapters answer it.
  'withErasureReapply',
  // D-89 (row 14 step 3-3): which bound contracts a caller's running use takes personal data for.
  'withPersonalUses',
  'withPersonalUsesOfTargets',
  'withRecorded',
  'withStoreAppHold',
  'withTransitions',
  // A load's record once its replay left out views it could not read, under a person's reason.
  'withViewsLeftOut',
  'withheldKeysFor',
  'withheldNote',
  // #2554: a tenant-filed failure whose text only staff read, for every writer, the hosts' included.
  'withheldOpsFailure',
  'withheldStaffFailure',
  'withoutGeneratedColumns',
  'withoutPersonal',
  'withoutTenantRoles',
  // #3471 (A5): a scope's witness reads; both adapters' scopes.
  // #2365: a platform review upload witnesses the complete compressed source digest.
  'witnessedStream',
  // #3471 (A5): the drain's witness rows as witnesses.
  // RFC wire-signing §7: the capability record's write, which the adapters' recordWireAuth runs.
  'writeDeploymentWireAuth',
  'writeExplicitTupleIn',
  'writeLifecycle',
  'writeStoreDump',
  'writeStoreDumpPages',
  'writeVersionMigrations',
] as const;
