/**
 * Values `worker.ts` uses that it must not export (#3495). `worker.ts` is the entry module
 * (`main` in wrangler.jsonc), and local workerd reads every export of an entry as an entrypoint:
 * a plain value there stops `wrangler dev` at startup, while a deploy of the same bundle is
 * accepted. A value that something else has to import is declared here;
 * `pnpm lint:worker-entry-exports` holds the entry to it.
 */
import { PROVIDERS } from '@substrat-run/model-providers';

/**
 * #3365: how long one scope's kicked intent drains coalesce. A burst of kicks inside it costs one
 * drain plus a trailing one, and a drain that stops with more to do runs again at its end.
 */
export const PLATFORM_DRAIN_KICK_WINDOW_MS = 2_000;

/**
 * K-73: how old a scope record the door read may be when the scope's drain object takes it instead of
 * reading it again (`takeCarriedRecord` in `worker.ts`, which says why it is not stale for the run).
 */
export const CARRIED_RECORD_MS = 3 * PLATFORM_DRAIN_KICK_WINDOW_MS;

/**
 * K-74: how long a scope's drain object waits before it comes back for an intent a broker asked for
 * and its drain left pending. Quick first, for a provider's hiccup, then the scheduled pass's cadence,
 * which is what an intent's attempt ceiling is set for (`MAX_PLATFORM_REQUEST_ATTEMPTS`).
 */
export const BROKER_INTENT_RETURNS_MS: readonly number[] = [15_000, 60_000, 4 * 60_000, 15 * 60_000];

/**
 * How long a scope's drain object leaves an archived or suspended scope alone before it reads the scope's
 * record again. Only a check: bringing the scope or its tenant back kicks the object (`afterScopeReturns`).
 */
export const HELD_SCOPE_REST_MS = 24 * 60 * 60_000;

/**
 * How long after a lost kick the one later try is made, for a kick no scope's own ask stands behind
 * (`kickPlatformDrainUnasked`). Past the 10 seconds over which the runtime counts an object's requests before it calls
 * it overloaded, and well inside the 30 seconds a request's work may go on after its answer.
 */
export const DRAIN_KICK_LATER_TRY_MS = 15_000;

/** In the worker's env: another wait than {@link DRAIN_KICK_LATER_TRY_MS}. A symbol, so that no binding or var can be it. */
export const KICK_LATER_TRY = Symbol('kick later try');

/**
 * How long a scope's drain object leaves a scope alone whose store a move holds: one whose route changes now, which takes
 * seconds, and one that is not opened yet. Only a check: a store that is opened asks for what waits in it, which ends the rest.
 */
export const MOVING_SCOPE_REST_MS = 30_000;
export const SHUT_SCOPE_REST_MS = 15 * 60_000;

/** #3365: one kicked drain's bound — rounds of re-listing and refilling, and wall time. */
export const PLATFORM_DRAIN_KICK_ROUNDS = 25;
export const PLATFORM_DRAIN_KICK_BUDGET_MS = 2 * 60_000;

/**
 * #4183: one scope's share of the scheduled pass's drain. A scope whose intent caps are lifted has no
 * ceiling on its backlog, so the pass stops between intents at this budget and leaves the rest
 * (`more`) to the next pass or kick, rather than spending the pass on one scope.
 */
export const PLATFORM_DRAIN_PASS_SCOPE_BUDGET_MS = 30_000;

/** K-69: the two kinds of work a scope's drain object runs, which a kick names. */
export const PLATFORM_DRAIN_PARTS = ['intents', 'events'] as const;

/**
 * #1054: the provider rows whose calls go through AI Gateway, read off the provider table rather
 * than named here, so a second gateway-routed row is reconciled without touching this file.
 */
export const GATEWAY_PROVIDERS: readonly string[] = Object.entries(PROVIDERS)
  .filter(([, row]) => row.kind === 'compatible' && row.request === 'cloudflare-gateway')
  .map(([name]) => name);

/** What a preview or a fork is told when it asks the email relay to send (#2005). */
export const PREVIEW_EMAIL_REFUSAL = 'previews and forks cannot send email: this scope is a preview or a fork';

/**
 * K-69 (#3540): how long after the pass handed a scope's gauge reading over the alarm still reads it.
 * The pass hands over an active scope its drain just woke, so the reading is one more request to an
 * awake object, as in the pass. A row older than this (a back-off, a lost alarm the nudge re-armed) is
 * dropped unread rather than wake an active scope that has gone idle: no attempt is recorded, so the
 * next pass that reaches the scope hands it over again. A resting scope that holds a store is the
 * exception, as in the pass: nothing else wakes it, so its daily reading does, fresh row or not.
 */
export const GAUGE_HANDOFF_FRESH_MS = 15 * 60_000;

/**
 * K-69: how long after a promote's warm-up woke an install its tenant's alarm checks that the wake
 * settled its reconcile (`RECONCILE_OWNER`). Past a drain and its first retries, so an install whose
 * own ask was answered costs the check one directory read.
 */
export const RECONCILE_WARMUP_CHECK_MS = 10 * 60_000;

/**
 * How long a drain row's `error` may be (#4140): both adapters cut a sweep row's text there, so the
 * row is built to fit, and no fact in it is lost to the cut.
 */
export const DRAIN_ROW_ERROR_CHARS = 2_000;

/**
 * #3540 (c): the lease the pass asks for when it hands a scope its outbox prune, a day and two hours, so one
 * hour's renewal carries it to the next. The scope caps it by its own clock at an hour past its next prune hour.
 */
export const LAKE_PRUNE_HANDOFF_LEASE_MS = 26 * 60 * 60_000;

/**
 * #3540: the most rows one pass clears that no drain object will clear itself: a scope gone, archived or
 * suspended, a scope of an app the setting no longer selects, or any row while the setting
 * is off. Such rows are old and sort first, so left alone they would fill the capped read.
 */
export const INTENT_DRAIN_NET_CLEARS = 20;

/**
 * #3540: the most scopes whose intents a whole walk could not tell that are noted as due since ever, to make an
 * incomplete index complete again (`intent-net-day.ts`). More is an outage: the passes go on walking until it is over.
 * Well under the index's read cap, which such rows take places of.
 */
export const INTENT_DRAIN_NET_UNKNOWN = 50;

/**
 * The most scopes the storage gauge reads in one pass, which is also the most the intent drain net's daily canary drains
 * in one (#3540). Named here, at the kernel's own default, because the net reserves a whole batch of calls before the walk.
 */
export const STORAGE_GAUGE_BATCH = 100;
