/**
 * Track B (broker RFC §6.6, #3466): moving an existing scope's data into a facet, and back, in the
 * order the `scope-facet-move` spike found (`docs/architecture/scope-facets.md` §6).
 *
 * A scope as an object (`defineScopeDO`) and a scope behind a supervisor (`defineScopeSupervisorDO`)
 * keep their rows in two databases, so a move is a copy, never in place. In an app that runs both, the
 * supervisor is exported under a class name of its own, so the same scope id names one object in
 * each class and the supervisor's own storage starts empty (its forward fence admits it).
 *
 * **The order.** One function runs it both ways (`copyAndSeal`):
 *
 * 1. **Copy** by the platform's paged copy with a capture (#2450): pages from the source, staged into
 *    the target under the same scope id, then the change batches until the final one, then the load,
 *    fenced on the target's load marker read before the attempt began. A second move of the same
 *    scope running at once (the platform's and the scope's own wake) cannot replace a target the
 *    first has loaded, sealed and served since: the load is refused in its own transaction, and the
 *    attempt starts again, where it finds the source sealed. After the load, the scope's attachment
 *    text, which no dump carries, in pages of its own (`exportAttachmentTextPage`,
 *    `takeAttachmentTextPage`): the load queues no extraction again (`carriesAttachmentText`).
 * 2. **Check** row counts per table (what a dump moves, `estimateDump`'s count), the newest outbox
 *    id and the attachment text per status on both sides (`moveCheck`), and two things that move no
 *    write revision: a mark as a copy and the lifecycle the platform delivered (D-88). Then the scope's unfinished work, which lives in key-value storage
 *    and so in no dump (`ScopeWorkState`): the target takes the source's, and wakes for it.
 * 3. **Tombstone the source, fenced**: `wipeCarried` on the copy's load stamp and the final batch's
 *    write revision, and on the copy mark and the lifecycle the check read. A write that landed after the final batch moves the revision, the wipe is refused
 *    and the source keeps that write as a kept copy. The kept marker is released and the order starts
 *    again at 1, whose load replaces what the target holds. Nothing routes to the target until a wipe
 *    has succeeded, so a refused wipe loses nothing.
 * 4. **Move the route**: the per-scope record of the class (`ScopeClassRecord`), which the caller
 *    writes once this function answers. From the wipe until then a request that still reaches the
 *    source is refused ("routed before the move"), never taken.
 *
 * A rollback is the same function the other way: from the supervisor into **the scope's own
 * object-form object** (the only one its id names), whose tombstone the load replaces, then the
 * facet's copy tombstoned, fenced, then the record cleared. Both loads run in bounded steps
 * (`loadStagedStep`), so neither has to fit in one request of its target. The rollback's run records
 * how far it got in the object form (`FACET_ROLLBACK_KEY`), so the platform's next rollback continues
 * one whose run stopped, and a copy a rollback leaves in the object form without routing to it is
 * marked there (`OBJECT_COPY_KEY`), for its failure, an erasure and a deletion to wipe.
 *
 * **The record.** Kept in the object form's own object, in its key-value storage (the runtime's
 * `_cf_KV`, which no load drops and no dump or module statement reaches), so it survives the load a
 * rollback makes into that object. A route reads it there on every call (`CloudflareScopeHost`'s
 * routed stub). Until it is written, a tombstone naming the supervised class answers for it, so the
 * moment between the wipe and the record's write routes to the facet too.
 *
 * Off by default, twice: a host routes and moves only when given the supervised namespace
 * (`supervisedScope`), and a scope starts its own move only under `SUBSTRAT_SCOPE_FACET_MOVE=on`
 * with `SCOPE_SUPERVISED` bound. No environment sets either.
 */
import { CAPTURE_REFUSALS, errorCodeOf, SCOPE_FACET_MOVE_VAR, substratError, SCOPE_SUPERVISED_BINDING as SUPERVISED_BINDING } from '@substrat-run/contracts';
import type {
  FacetMoveRunProgress,
  ScopeDumpChange,
  ScopeDumpChanges,
  ScopeDumpPage,
  ScopeDumpPageTable,
  ScopeId,
  SignedPlatformProof,
  StoredScopeLifecycle,
  TenantId,
} from '@substrat-run/contracts';
import {
  CARRIED_AWAY_KEY,
  metaValueIn,
  ulid,
  type AttachmentTextCarryPage,
  type AttachmentTextCarryRow,
  type AttachmentTextCensus,
  type CarriedAway,
  type KeptCopy,
  type LoadMarker,
} from '@substrat-run/kernel';
import type { DeliveryModeState, HandoffState } from './delivery-handoff.js';
import { unwrapReply, type DoReply } from './do-reply.js';
import type { PurgeAlarmState } from './scope-do.js';
import { SCOPE_RPC } from './scope-facets.js';
import { PLATFORM_HELD_SCOPE_METHODS, PLATFORM_READ_TWINS } from './supervisor-identity.js';
import { withoutSignedTables } from './signed-dump.js';
import { scopeMovedOf } from './scope-moved.js';
import type { ScopeWakeState } from './scope-wake.js';

/** Which class serves a scope in an app that runs both. */
export type ScopeClass = 'object' | 'supervised';

/** The switch a scope's own wake reads before it moves itself: `on`, or nothing moves. */
export const SCOPE_FACET_MOVE_SWITCH = SCOPE_FACET_MOVE_VAR;
/** The binding naming the supervisor class a scope moves into, in an app that runs both. */
export const SCOPE_SUPERVISED_BINDING = SUPERVISED_BINDING;

/** The object form's key-value key holding the record of the class. */
export const SCOPE_CLASS_KEY = 'substrat:scope-class';
/** The object form's key-value key holding a registered move, until it is done. */
export const FACET_MOVE_KEY = 'substrat:facet-move';

/**
 * The object form's mark that the facet may hold a copy of this scope it does not serve (its value is
 * the scope id): written before a move stages anything into the facet, cleared once the route moves
 * there or the copy is wiped (`wipeFacetCopy`). An unserved copy is a whole second copy of the scope's
 * rows that nothing reads, which erasure and deletion reach only through this mark, so a withdrawal, a
 * move that gives up, an erasure and a deletion wipe it. Kept in key-value storage, which no load drops.
 */
export const FACET_COPY_KEY = 'substrat:facet-copy';
/**
 * The object form's mark that it may hold a copy of this scope it does not serve (its value is the
 * scope id): written before a rollback stages anything into it, cleared once the route moves back here
 * or the copy is wiped (`wipeObjectCopy`). While the facet serves the scope, anything in this object
 * but the move's tombstone (a stage, a load part done, a whole load not yet routed to) is a copy of the
 * scope's rows that nothing reads: a rollback that fails, an erasure and a deletion wipe it back to the
 * tombstone. Kept in key-value storage, which no load drops.
 */
export const OBJECT_COPY_KEY = 'substrat:object-copy';

/**
 * The object form's record of how far the platform's rollback got (`FacetRollbackProgress`): written at
 * every boundary of its copy, under its claim's token only, so the next rollback continues one whose run
 * stopped (an eviction, a lost request) from there rather than meet a stage and a load nobody holds.
 * Cleared with the route moved back, and with the copy wiped.
 */
export const FACET_ROLLBACK_KEY = 'substrat:facet-rollback';
/**
 * The object form's record of the last route its scope's own wake moved (`FacetRouteByWake`): written by
 * `setScopeClassHere` when a wake moves the route, cleared when the platform's call moves it, read by the
 * staff state read. Nothing routes by it.
 */
export const FACET_ROUTE_BY_WAKE_KEY = 'substrat:facet-route-by-wake';

/**
 * The object form's timer on a copy left unserved (`KeptCopyTimer`): a copy marked by `FACET_COPY_KEY` or
 * `OBJECT_COPY_KEY` that no move and no rollback will continue (none registered, or the one registered has
 * stopped) is wiped once it has been left for the window (`FacetMoveWakeOptions.keptCopyMs`). Written when a
 * copy is first seen left, by the wipe that could not run or by the scope's own wake; cleared with the mark.
 * Nothing else reads it, and a scope with no copy marked never does.
 */
export const KEPT_COPY_KEY = 'substrat:kept-copy';

/** How many times the wake tries a wipe that cannot run (`held`, `changed`, or a failure) before it stops and says so. */
export const KEPT_COPY_MAX_TRIES = 8;

/** A copy left unserved, and how its wipe has gone (`KEPT_COPY_KEY`). */
export interface KeptCopyTimer {
  /** Which mark it times: the facet's copy (`FACET_COPY_KEY`) or this object's (`OBJECT_COPY_KEY`). */
  side: 'facet' | 'object';
  /** When it was first seen left (epoch ms): the window runs from here. */
  since: number;
  /** Wipes tried after the window that could not run. */
  tries: number;
  /** The last of them (epoch ms): the next waits `facetMoveBackoffMs(tries)` from here. */
  triedAt?: number;
  /**
   * No wake tries again: tried `KEPT_COPY_MAX_TRIES` times, or the copy is one this object may not wipe (a facet sealed
   * toward a load here that is not whole). A run that leaves the copy again starts the timer over; a wake never does.
   */
  stopped?: true;
  /** The wipe found no facet class bound (`none`), said once: the timer is kept and asked again at each wake, arming nothing. */
  unbound?: true;
}

/** When the wake next wipes a left copy (epoch ms): its window's end, then the backoff its failed tries earned. */
export function keptCopyDueAt(timer: KeptCopyTimer, windowMs: number): number {
  return timer.tries === 0 || timer.triedAt === undefined ? timer.since + windowMs : timer.triedAt + facetMoveBackoffMs(timer.tries);
}

/**
 * A rollback registered on a moved scope and run by the scope's own wakes, in its object form's key-value
 * storage (`FacetRollbackRequest`), as a move is (`FACET_MOVE_KEY`): for a scope whose rollback does not fit
 * one platform call. Written by the request (`requestFacetRollback`) and by the wake that runs it (its
 * attempts, its stop); cleared when the route moves back, by a withdrawal, and replaced by a new request
 * after a stop. Its copy is the rollback's own record (`FACET_ROLLBACK_KEY`). An adapter without the wake
 * that runs it never reads it: the rollback does not run, and the facet goes on serving the scope.
 */
export const FACET_ROLLBACK_REQUEST_KEY = 'substrat:facet-rollback-request';

/** A rollback registered on a moved scope (`FACET_ROLLBACK_REQUEST_KEY`): a move's registration without its copy. */
export interface FacetRollbackRequest {
  scopeId: string;
  requestedAt: string;
  /**
   * The move this rollback undoes: the class record's `since` and `under` when it was asked. A request whose
   * move is no longer the one the record names (the scope was rolled back and moved again since, by an
   * adapter that does not know this record) is void, and the wake drops it.
   */
  move: { since: string; under?: number };
  /** The facet's count of opens when this was asked (`fenceRollback`): another count since, and the scope went away and came back. Absent, from an older release: none. */
  opens?: number;
  /** Wakes that tried and did not finish. */
  attempts: number;
  lastError?: string;
  lastTriedAt?: string;
  /** Failed tries that copied at least one page; the rollback stops by itself after `FACET_MOVE_MAX_COPIED_TRIES`. */
  copiedTries?: number;
  /** The rollback stopped by itself, after its tries or because the scope is not served here, or went away and came back since: no wake tries it again until a person asks again or withdraws it. */
  stopped?: FacetMoveStopped;
}

/** What a request for a rollback by wakes answers: registered, or refused with nothing written. */
export type FacetRollbackRequestAnswer = { registered: FacetRollbackRequest } | { refused: 'not-moved' | 'no-class' };

/** When a rollback by wakes may try next: now on its first try, after the move's backoff once it failed. */
export function facetRollbackDueAt(request: FacetRollbackRequest): number {
  if (request.attempts === 0 || !request.lastTriedAt) return 0;
  return Date.parse(request.lastTriedAt) + facetMoveBackoffMs(request.attempts);
}

/**
 * What the facet answers a rollback's new claim holder (`fenceRollback`), decided in one step there, where
 * the rollback's seal is written: `sealed` (its tombstone toward the object form is written, so only the
 * route is left), `fenced` (not sealed, and from now on no tombstone under a lower token is taken), or
 * `superseded` (a later token was admitted here already). `left`: the scope was moved to another script since
 * (`MoveSealCall`), so a rollback has nothing to bring back. `awaits`: a move between scripts loaded this store and the
 * scope is not served here yet (`MoveAwaits`), so it is that move's alone. `returned`: the scope
 * was away and is served here again since the rollback by wakes was asked for, so that was asked of another time here.
 * An erasure and a deletion go on past all three. Absent from an older facet.
 */
export type FacetRollbackFence = { sealed: true } | { fenced: true; left?: true; awaits?: true; returned?: true } | { refused: 'superseded' };

/** Why a rollback of a facet whose scope went to another script stops before it copies anything. */
export const FACET_LEFT_REFUSAL = 'the scope was moved to another script, and this facet is the copy it left; nothing was copied';
/** The same where a move between scripts loaded the facet and has not finished: the scope is not served here yet. */
export const FACET_AWAITS_REFUSAL = 'a move between scripts brought the scope to this facet and has not finished, so it is not served here yet; nothing was copied';
/** The same where the scope went to another script and came back, or never left since that move failed, after the rollback was asked for. */
export const FACET_RETURNED_REFUSAL = 'the scope was held for a move to another script after this rollback was asked for; the facet still serves it, whole';

/**
 * A tombstone's refusal at a store that is a script move's (`loadOpen`), as the definite failure it is: the run ends and its
 * copy goes. By its words, since a code does not survive the throw between two objects, and without one the copy would be
 * kept and continued. Null for any other refusal.
 */
function notThisMovesOf(err: unknown): FacetMoveError | null {
  if (scopeMovedOf(err)) return new FacetMoveError('a move between scripts took the scope while it was copied, and the store it was copied from is that move\'s; nothing was sealed');
  return err instanceof Error && err.message.endsWith(FACET_RETURNED_REFUSAL) ? new FacetMoveError(FACET_RETURNED_REFUSAL) : null;
}

/** Why the facet is not a rollback's to take, and what the rollback by wakes that stops there says of it; null where it is. */
export function facetNotServedHere(fenced: FacetRollbackFence): { refusal: string; stopped: string } | null {
  if ('left' in fenced) return { refusal: FACET_LEFT_REFUSAL, stopped: FACET_ROLLBACK_LEFT_DETAIL };
  if ('awaits' in fenced) return { refusal: FACET_AWAITS_REFUSAL, stopped: FACET_ROLLBACK_AWAITS_DETAIL };
  if ('returned' in fenced) return { refusal: FACET_RETURNED_REFUSAL, stopped: FACET_ROLLBACK_RETURNED_DETAIL };
  return null;
}

/** What withdrawing a rollback by wakes answers (`withdrawFacetRollback`). */
export type FacetRollbackWithdrawn = { withdrawn: boolean } | { refused: 'sealed' | 'held' };
/** Why the object form did not take the route (`setScopeClassHere`); `ROUTE_BACK_STATE` says it in words. */
export type RouteBackRefusal = 'not-sealed' | 'no-rows' | 'superseded' | 'loading' | 'other-load';
/**
 * What the route adds to its ask of the object form (`serveCall`, `serveSigned`). `routeBack`: the second ask, after
 * the supervisor answered that the facet moved on, so the object form may finish a rollback's route back before it
 * answers (`routeBackForCall`). An object form that predates it ignores it.
 */
export type ServeCallOptions = { routeBack?: true };
/** The state each refusal of the route leaves the scope in, for the caller's error. */
export const ROUTE_BACK_STATE: Record<RouteBackRefusal, string> = {
  'not-sealed': 'the object form is not sealed toward the facet, and keeps serving the scope',
  'no-rows': 'the object form holds no copy of the scope; the facet keeps it',
  superseded: 'a later move or rollback of this scope was claimed, and this one writes nothing more',
  loading: 'the object form is in the middle of loading a copy, which is not the scope until its last step; the route stays where it is',
  'other-load': "the object form holds another load than the one the facet's seal names; the route stays where it is",
};

/** A rollback's copy so far (`FACET_ROLLBACK_KEY`), and the claim token it was recorded under. */
export interface FacetRollbackProgress {
  fence: number;
  copy: FacetMoveCopyProgress;
}

/** The object form's key-value key holding the one transition (a move or a rollback) under way. */
export const SCOPE_TRANSITION_KEY = 'substrat:scope-transition';

/**
 * The one move or rollback under way on a scope, claimed in the object form's object before its copy
 * and released once the route is written. A forward move claims only while the record names the
 * object form, a rollback only while it names the supervisor, so neither copies a side that is not
 * serving over one that is (a rollback's restored object over the live facet, say). A lease, renewed
 * before each attempt, so a holder that died frees the scope.
 */
export interface ScopeTransitionClaim {
  id: string;
  to: ScopeClass;
  /** Epoch ms the lease runs to. */
  until: number;
  /** The fencing token the claim was issued (`SCOPE_TRANSITION_ISSUED_KEY`), kept across renewals. */
  fence: number;
  /**
   * Held by a wake running a rollback by wakes: a withdrawal, an erasure and a deletion take the scope
   * from it at once (with the next token) rather than wait out its lease, so a wake that re-arms at once
   * never starves them. Absent on every other claim, which they wait for.
   */
  wake?: true;
}
/**
 * The last fencing token the object form issued a transition claim, in its key-value storage. Every
 * new claim takes the next one, so a claim whose lease lapsed and was taken over holds a lower token
 * than any claim issued since.
 */
export const SCOPE_TRANSITION_ISSUED_KEY = 'substrat:scope-transition-issued';
/**
 * The highest fencing token a load or a tombstone of a scope class move has been admitted under in
 * this object (either class), in its key-value storage, which no load drops and no dump carries. A
 * lower token is a superseded attempt's: refused, and nothing is written.
 */
export const SCOPE_TRANSITION_FENCE_KEY = 'substrat:scope-transition-fence';
/** Why a superseded attempt's load, tombstone or route was refused. */
export const SUPERSEDED_TRANSITION_REFUSAL =
  'a later move or rollback of this scope was claimed since this attempt began (its lease lapsed); nothing was loaded, sealed or routed';
/** How long one claim holds between renewals, ms. */
export const SCOPE_TRANSITION_LEASE_MS = 15 * 60_000;

/**
 * What a class move writes as a tombstone's `to`: never a script name, which cannot hold a colon,
 * so a carry's tombstone (#1722) is never read as a class move.
 */
export const CLASS_MOVE_PREFIX = 'scope-class:';
export const classMoveTarget = (to: ScopeClass): string => `${CLASS_MOVE_PREFIX}${to}`;

/** The per-scope record of the class, in the object form's own object. Absent: the object form. */
export interface ScopeClassRecord {
  class: 'supervised';
  /** When the route moved (ISO 8601). */
  since: string;
  /**
   * The fencing token the seal that moved the route was admitted under (0: a scope started in the
   * facet). The facet's own admitted token is the same until the next rollback or move touches it, so
   * a caller that remembers the route sends this and is refused once anything has (`serveCall`).
   */
  under?: number;
}

/** A move registered on a scope, run by the scope's own wake (K-69: register once, perform on wake). */
export interface FacetMoveRegistration {
  scopeId: string;
  requestedAt: string;
  /** Wakes that tried and did not finish. */
  attempts: number;
  lastError?: string;
  lastTriedAt?: string;
  /** A copy a wake paused at a page boundary (its budget ran out), for the next wake to continue. */
  copy?: FacetMoveCopyProgress;
  /**
   * Failed tries that copied at least one page (`FACET_MOVE_MAX_COPIED_TRIES`). Absent: none. A try that
   * failed before it copied anything (the facet did not answer, another transition held the scope) costs
   * almost nothing, and is counted in `attempts` alone.
   */
  copiedTries?: number;
  /**
   * When the paused copy (`copy`) last got further: written at each boundary it reaches. A wake that finds
   * it older than `FACET_MOVE_STALL_MS` counts a failed try (`FacetMoveStalled`). Absent: no copy paused, or
   * a record from before the field, whose clock the first wake that reads it starts.
   */
  progressAt?: string;
  /** The move stopped by itself: no wake tries it again until a person asks again or withdraws it. */
  stopped?: FacetMoveStopped;
}

/** What the state read knows besides the registration, all of it read and none of it written for the read. */
export interface FacetMoveProgressFacts {
  /** The seal is written here: a tombstone toward the facet, or the record already naming it. */
  sealed: boolean;
  /** When the copy under way last read this scope (its capture's last touch), epoch ms. */
  sourceReadAt: number | null;
  /** When this scope last emitted an event (its newest outbox id's time), epoch ms. */
  lastEventAt: number | null;
  /** Who holds the scope's transition claim now: a wake running this, another transition, or nobody. */
  run: NonNullable<FacetMoveRunProgress['run']>;
}

/**
 * How far a move under way has come (`facetMoveRunProgress` in contracts), from its registration and what the
 * scope keeps anyway. Null when nothing runs: no registration, or one that stopped by itself.
 */
export function facetMoveProgressOf(registration: Omit<FacetMoveRegistration, 'progressAt'> | null, facts: FacetMoveProgressFacts): FacetMoveRunProgress | null {
  if (!registration || registration.stopped) return null;
  const times = {
    ...(facts.sourceReadAt !== null && registration.copy ? { sourceReadAt: new Date(facts.sourceReadAt).toISOString() } : {}),
    ...(facts.lastEventAt !== null ? { lastEventAt: new Date(facts.lastEventAt).toISOString() } : {}),
  };
  const tryNumber = registration.attempts + 1;
  if (facts.sealed) return { phase: 'sealed', try: tryNumber, ...times };
  const { run } = facts;
  const copy = registration.copy;
  if (!copy) return { phase: 'waiting', run, try: tryNumber, ...times };
  const phase = copy.loaded && copy.text && 'done' in copy.text ? 'checking' : copy.final ? 'loading' : 'copying';
  return {
    phase,
    run,
    try: tryNumber,
    copy: (copy.restarts ?? 0) + 1,
    pages: copy.pages,
    ...(copy.batches ? { batches: copy.batches } : {}),
    ...(copy.loading ? { loadSteps: copy.loading } : {}),
    ...times,
  };
}

/** What a request for a move answers (`requestFacetMove`): registered, or refused with nothing written. */
export type FacetMoveRequestAnswer =
  | { registered: FacetMoveRegistration }
  | { refused: 'switched-off' | 'moved' | 'not-provisioned' }
  | { refused: 'too-large'; detail: string };

/**
 * Why a move stopped by itself, for the staff who read where it stands. The scope stays whole and served
 * by its own object, and no copy is left in the facet. A person's new request starts it afresh.
 */
export interface FacetMoveStopped {
  at: string;
  /** `too-large`: the target would not fit the object limit. `tries`: it failed as many tries that copied as it may. */
  reason: 'too-large' | 'tries';
  /** What happened and what a person can do, readable as it stands. */
  detail: string;
  /** The rows a move of the scope copies, and the scope's database size, when it stopped. */
  rows: number;
  bytes: number;
}

/**
 * How many times a source's database size a move's target may need: one object holds the stage beside
 * the loaded copy, and its indexes (1.75 measured for a large scope, rounded up).
 */
export const FACET_MOVE_TARGET_SIZE_FACTOR = 1.8;

/** The storage one object may hold, bytes: a Durable Object's SQLite limit (10 GB). */
export const FACET_MOVE_OBJECT_LIMIT_BYTES = 10_000_000_000;

/** Failed tries that copied (`FacetMoveRegistration.copiedTries`) after which a move stops by itself. */
export const FACET_MOVE_MAX_COPIED_TRIES = 3;

const gb = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;

/** Why a source of `bytes` cannot move into an object of `limitBytes`, or null when its target fits. */
export function facetMoveSizeRefusal(bytes: number, limitBytes: number): string | null {
  const needs = bytes * FACET_MOVE_TARGET_SIZE_FACTOR;
  if (needs <= limitBytes) return null;
  return (
    `the scope holds ${gb(bytes)}, and its move needs about ${gb(needs)} in the facet, over the ${gb(limitBytes)} object limit. ` +
    'Nothing was copied, and the scope is served by its own object, whole. It cannot move until it is smaller; withdraw the move'
  );
}

/** What a person reads of a move stopped by a window its hold did not cover twice (`FacetMoveWindowOverrun`). */
export const facetMoveOverrunDetail = (lastError: string): string =>
  `${lastError}. No copy is left in the facet, and the scope is served by its own object, whole. Its last steps take ` +
  'longer than its calls may be held, so a write always lands before the seal: ask again in a quiet hour, which starts ' +
  'the count afresh, or withdraw the move';

/** The stop after the last failed try that copied: what happened and what a person can do. */
export const facetMoveTriesDetail = (tries: number, lastError: string, stalledTwice = false): string =>
  (stalledTwice
    ? `the move's paused copy got no further for ${Math.round(FACET_MOVE_STALL_MS / 60_000)} minutes in two tries in a row, and it stopped by itself (last: ${lastError}). No copy is left in the facet, and `
    : `the move failed ${tries} tries that copied and stopped by itself (last: ${lastError}). No copy is left in the facet, and `) +
  'the scope is served by its own object, whole. A scope that takes writes all through a copy may never seal: ask again in a ' +
  'quiet hour, which starts the count afresh, or withdraw the move. Withdraw it before promoting a version built on an older ' +
  'adapter, which tries a stopped move again without this bound';

/** `facetMoveTriesDetail` for a rollback by wakes: the facet serves, and the object form's copy is the one not kept: wiped now or, where the facet cannot be asked, later. */
export const facetRollbackTriesDetail = (tries: number, lastError: string): string =>
  `the rollback failed ${tries} tries that copied and stopped by itself (last: ${lastError}). The facet serves the scope, whole, and the ` +
  'copy in its own object is not kept. A scope that takes writes all through a copy may never seal: ask again in a quiet hour, which ' +
  'starts the count afresh, or withdraw the rollback';

/** The same where the scope went to another script: no later try can answer otherwise, so it stops at the first. */
export const FACET_ROLLBACK_LEFT_DETAIL =
  `the rollback stopped by itself: ${FACET_LEFT_REFUSAL}. The other script serves the scope. Withdraw the rollback; asked again, it stops the same way`;
export const FACET_ROLLBACK_AWAITS_DETAIL =
  `the rollback stopped by itself: ${FACET_AWAITS_REFUSAL}. Withdraw the rollback, or ask again once the scope is served here`;
export const FACET_ROLLBACK_RETURNED_DETAIL =
  `the rollback stopped by itself: ${FACET_RETURNED_REFUSAL}. Withdraw the rollback, or ask again for the scope as it is now`;

/**
 * How far a paused copy got (row 27 step 4: a scope too large for one wake). The source keeps the
 * capture `copyId` open and the target the stage `stageId`, so the next wake reads on from `cursor`
 * and nothing copied is copied again. A capture nobody asks for ends after a copy lease and a stage
 * after its backstop age (`scope-do.ts`): a wake that comes later than that finds either gone, and
 * copies again from the start.
 *
 * The last stage pauses at its boundaries too: after the last page (`cursor` null), after each change
 * batch (`batches`), once the drain has settled (`final`, the load next) and once the load has
 * committed (`loaded`, the check and the seal next). The load runs in bounded steps on the target,
 * either way (`loadStagedStep`), and pauses after each (`loading`); the target goes on from the step it
 * recorded itself, and serves nothing until the last. A continuation that finds the target further on
 * than this (a run evicted after a step and before it recorded the step) copies again from the start
 * rather than skip what the target already holds: a change batch is served afresh when asked again,
 * and a stage that skipped it would lose an update no row count sees.
 */
export interface FacetMoveCopyProgress {
  copyId: string;
  stageId: string;
  /** The next stage sequence number. */
  seq: number;
  /** Pages copied so far. */
  pages: number;
  /** Where the next page reads from: null once every page is staged. */
  cursor: string | null;
  /** The load stamp the first page minted, which the tombstone is fenced on. */
  loadStamp: string | null;
  /** The target's load marker, read before the copy began: its load is fenced on it. */
  target: LoadMarker;
  /** Change batches staged so far: the next one asked. Absent: none. */
  batches?: number;
  /** The drain settled: the final batch is staged, and the load is next. */
  final?: true;
  /** The final batch's write revision, which the tombstone is fenced on (with `final`). */
  revision?: string | null;
  /** Steps of the load in pieces done so far (`loadStagedStep`): the target holds part of the load,
   *  serves nothing, and takes the next step from where it recorded the last. */
  loading?: number;
  /** The load committed: the target's load marker after it (and after each text page it took since). */
  loaded?: LoadMarker;
  /**
   * Track B: the attachment text carried after the load so far. `after`: the last attachment id the
   * target took text for, from which the next page reads; `done`: all of it, and the check is next.
   * Absent: none carried yet, so the next page is the first and replaces what the target holds.
   */
  text?: { after: string } | { done: true };
  /** Times this try has copied again from the start, carried across its pauses (`FACET_MOVE_MAX_RESTARTS`). */
  restarts?: number;
  /** Seals this try's window refused after its hold ran out by its own bound, carried across its pauses (`FacetMoveWindowOverrun`). */
  overruns?: number;
  /** The load's rows are all in: it takes rounds of the capture's changes (`applyLoadedChanges`). */
  rowsIn?: true;
  /** Rounds of changes applied to the load so far. */
  rounds?: number;
  /** The last round left the capture's log empty with the source still at the revision it ended at: the load's
   *  last steps are next, once the source is found there again. */
  caughtUp?: true;
  /** S4: the load's counts matched the source's at one revision of this chain, so the window counts nothing. Carried
   *  across pauses, since a paused copy continues the same chain; a copy again starts without it. */
  counted?: true;
  /** The revision the last staged page or applied round ended at: where the next round starts. */
  chainRevision?: string | null;
  /**
   * Track B: this try takes the frozen load, and why: the calls held from the last page, the capture drained to its
   * final batch, the load whole after it (no rounds). Chosen before the first page of an attempt when the source's
   * store cannot be followed (`FacetMoveCheck.roundsRefused`), or once after `FACET_MOVE_MAX_WINDOWS`; kept for the
   * rest of the try, so it never goes back to rounds.
   */
  frozen?: string;
  /**
   * Runs that took this record up to continue it (`FACET_MOVE_MAX_STALLS`), counted by the side that keeps
   * it before the run starts. A boundary the copy reaches writes its own progress, which carries none, so
   * only runs that got no further from the same point add up: one stopped each time by the same error, or
   * killed or evicted at the same step, where no catch runs to say so.
   */
  stalls?: number;
}

/**
 * How long one wake copies before it pauses at the next page boundary, ms of wall time. What binds is
 * CPU, not the 15 minutes a Durable Object alarm may run: an app's script is uploaded with no
 * `limits.cpu_ms`, so its alarm has the default 30 s of CPU, and reading and serialising pages spends
 * CPU most of the time it runs. A wake killed at that limit never reaches its pause, so nothing would be
 * saved and every retry would meet its orphaned stage. 20 s of wall time is at most 20 s of CPU. The
 * last stage pauses at its boundaries too (after the last page, after each change batch, before the load
 * and after it), so each of its steps can start in a wake of its own (scope-facets.md §6).
 */
export const FACET_MOVE_WAKE_BUDGET_MS = 20_000;

/** What a host may set of a move its scope's wake runs (`defineScopeDO`'s `facetMoveWake`). */
export interface FacetMoveWakeOptions {
  /** How long one wake copies before it pauses, ms. Default `FACET_MOVE_WAKE_BUDGET_MS`. */
  budgetMs?: number;
  /** How long a try that copied again holds the scope's calls at its seal, ms (0: never). Default `FACET_MOVE_CALL_HOLD_MS`. */
  holdCallsMs?: number;
  /** The page size the wake's copy asks for, bytes. Default the exporter's. */
  maxBytes?: number;
  /** How long the wake's transition claim is leased between renewals, ms. Default `facetMoveWakeLeaseMs`. */
  claimLeaseMs?: number;
  /** The storage the move's target may hold, bytes (`facetMoveSizeRefusal`). Default `FACET_MOVE_OBJECT_LIMIT_BYTES`. */
  objectLimitBytes?: number;
  /** How long a call that meets a rollback between its seal and its route back waits for the route, ms. Default `FACET_ROUTE_BACK_WAIT_MS`. */
  routeBackWaitMs?: number;
  /** How long a copy may be left unserved before the scope's wake wipes it, ms (`KEPT_COPY_KEY`). Default `KEPT_COPY_MS`. */
  keptCopyMs?: number;
}

/**
 * What a wake adds to its budget and the longest call hold for its claim's lease: the one step a wake
 * may still be in when its budget runs out (a load piece, the check, a page of attachment text).
 */
export const FACET_MOVE_WAKE_LEASE_SLACK_MS = 60_000;

/**
 * How long a wake leases its transition claim, ms: the wake's own bound, its budget plus the longest hold
 * it may run past that budget plus one step, never the fifteen minutes a rollback's single request may
 * copy for (`SCOPE_TRANSITION_LEASE_MS`). A wake reset in the middle of its copy (a deploy resets every
 * object) never reaches the release in its `finally`, and every later wake is refused the claim until the
 * lease lapses: with the rollback's lease that was fifteen minutes of wakes copying nothing, and a
 * withdrawal refused as in flight. A shorter lease makes a wake that outlasts it easier to meet, so such a
 * wake is held to more than its token: a withdrawal takes its lapsed claim with the next token (its load,
 * tombstone and route are refused), and it writes its registration only while it still holds the claim
 * and the registration it started from, so it writes neither back nor arms a retry (`FacetMoveClaimLost`).
 */
export function facetMoveWakeLeaseMs(opts: FacetMoveWakeOptions): number {
  return opts.claimLeaseMs ?? (opts.budgetMs ?? FACET_MOVE_WAKE_BUDGET_MS) + FACET_MOVE_CALL_HOLD_MAX_MS + FACET_MOVE_WAKE_LEASE_SLACK_MS;
}

/** What `serveCall` answers on either class: the method's own answer, or that the other class serves the scope
 *  (from the object form, with the token its record names: `ScopeClassRecord.under`, and the last token it had
 *  issued when it said so: `upTo`, absent from an object form older than the field). */
export type ServedCall<T = unknown> = { served: T } | { moved: true; under?: number; upTo?: number };

/**
 * Methods the object form answers first even for a scope a facet serves, never under a moved hint: an
 * erasure and a deletion, which wipe a copy a rollback left in the object form (`OBJECT_COPY_KEY`)
 * before the facet runs them, so neither finishes with a copy it never reached. Both are rare.
 */
const REACHES_OBJECT_COPY: ReadonlySet<string> = new Set(['redactSubject', 'destroyStorage']);

/** How many moved scopes one isolate remembers before it forgets them all. */
const MOVED_HINTS_MAX = 10_000;
/**
 * The scopes this isolate last found served by the supervisor, per supervisor namespace, each with the
 * token its route moved under. A hint of whom to ask first, never an answer: the facet runs the call
 * only while no rollback or move has sealed or loaded it since (`serveCall`).
 */
const movedHints = new WeakMap<DurableObjectNamespace, Map<string, number>>();

type AnyRpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

/**
 * The stub of the object that serves a scope: how everything in the script that holds the scope
 * namespace addresses one (the scope host, the delivery broker, the lake writer). `supervised` is the
 * supervisor class's namespace in an app that runs both (`SCOPE_SUPERVISED_BINDING`). Without it the
 * answer is the plain stub of the one class there is. With it, every call goes where the scope is
 * served when it is made, so a stub never outlives a move or a rollback.
 *
 * What that costs: the object asked reads the record and runs the method in one request
 * (`serveCall`), so a scope the object form serves costs no request more than in an app that runs one
 * class. A scope a facet serves costs one request to the object form's object the first time an
 * isolate calls it, and none after: the isolate asks the supervisor first, whose facet refuses a call
 * once a rollback has sealed it or another move has loaded it. Never thenable, so it can be returned from an async function as itself.
 *
 * `platformProof` (#3466, Track B row 25) is the control plane's proof of the door call being served
 * (`null`: the door holds the call to one and it carries none):
 * a method a supervisor holds to it (`PLATFORM_HELD_SCOPE_METHODS`) is then made through `serveSigned`
 * on whichever class serves the scope, which hands the supervisor the proof and the object form
 * nothing more than `serveCall` would, never under a moved hint, so the proof is sent to a
 * supervisor once. A held restore's dump is left out of the arguments, since the proof's body carries
 * it (`withoutSignedTables`). Every other method is made as without it.
 */
export function servingScopeStub<T extends object>(
  scopes: DurableObjectNamespace,
  scopeId: string,
  supervised: DurableObjectNamespace | undefined,
  platformProof?: SignedPlatformProof | null,
): T {
  const objectForm = scopes.get(scopes.idFromName(scopeId)) as unknown as T;
  if (!supervised && platformProof === undefined) return objectForm;
  const object = objectForm as unknown as AnyRpc;
  const signed = (method: string) => platformProof !== undefined && PLATFORM_HELD_SCOPE_METHODS.has(method);
  // A host serving the control plane's call makes a read the platform holds by its `…Platform` twin.
  const named = (method: string) => (platformProof !== undefined ? (Object.hasOwn(PLATFORM_READ_TWINS, method) ? PLATFORM_READ_TWINS[method]! : method) : method);
  const served = (answer: ServedCall, method: string): unknown => {
    if ('served' in answer) return answer.served;
    // `unavailable`: nothing ran, and a door answers it as the platform's (503), so the caller makes it again.
    throw substratError('unavailable', `scope ${scopeId}: '${method}' found the scope served by the other class, and nothing ran; make the call again`);
  };
  if (!supervised) {
    return new Proxy(
      {},
      {
        get(_target, asked) {
          if (typeof asked !== 'string' || asked === 'then') return undefined;
          const method = named(asked);
          return async (...args: unknown[]) =>
            signed(method)
              ? served((await object.serveSigned!(method, withoutSignedTables(method, args, platformProof), null, platformProof)) as ServedCall, method)
              : object[method]!(...args);
        },
      },
    ) as T;
  }
  const supervisor = () => supervised.get(supervised.idFromName(scopeId)) as unknown as AnyRpc;
  const call = async (method: string, args: unknown[], again = false): Promise<unknown> => {
    // A request (a live read's handshake) is not a method call: ask, then make it there.
    if (!SCOPE_RPC.has(method)) {
      return ((await object.scopeClassHere!()) === 'supervised' ? supervisor() : object)[method]!(...args);
    }
    const hints = movedHints.get(supervised) ?? new Map<string, number>();
    const under = hints.get(scopeId);
    // A held method skips the hint: the supervisor spends the proof's nonce before its facet can answer
    // that the route moved, and a second send of the same proof is a replay. The object form answers
    // first instead, and the supervisor is asked once, under the record (#3466). Held calls are rare.
    if (under !== undefined && !signed(method) && !REACHES_OBJECT_COPY.has(method)) {
      const answer = (await supervisor().serveCall!(method, args, under)) as ServedCall;
      if ('served' in answer) return answer.served;
      hints.delete(scopeId);
    }
    // A held restore's dump travels in the proof's body alone, to whichever class serves the scope.
    const sent = signed(method) ? withoutSignedTables(method, args, platformProof) : args;
    // The second ask, after the supervisor answered moved: the object form may finish a rollback's route back first.
    const opts: ServeCallOptions | undefined = again ? { routeBack: true } : undefined;
    const answer = (signed(method) ? await object.serveSigned!(method, sent, null, platformProof, opts) : await object.serveCall!(method, args, opts)) as ServedCall;
    if ('served' in answer) return answer.served;
    if (answer.under !== undefined) {
      if (hints.size >= MOVED_HINTS_MAX) hints.clear();
      movedHints.set(supervised, hints.set(scopeId, answer.under));
      // Made again under the hint, once: through the supervisor's door (`serveCall`), where a rollback's
      // hold waits it out, rather than past it. A route that moved back meanwhile is asked of the object
      // form again there, and only a second answer that it moved falls through to the call below.
      if (!again && !signed(method) && !REACHES_OBJECT_COPY.has(method)) return call(method, args, true);
    }
    // The record decides, also in the moment a rollback has sealed the facet and not yet moved the route.
    // A held call goes under the record's word as the calls below do (`upTo`), but is never asked again here:
    // the supervisor has spent its proof by the time the facet answers moved, so its caller makes it again.
    if (signed(method)) return served((await supervisor().serveSigned!(method, sent, null, platformProof, answer.upTo)) as ServedCall, method);
    // Under the record's word: a facet loaded since under a later token (a rollback came back and another
    // move began, or a rollback was taken over) answers that it moved, and nothing ran. An erasure and a
    // deletion too: the object form has reached its own copy by now. Asked once more from the object form,
    // within the same one extra round as the hint's (`again`, which also carries `routeBack`), so a call
    // makes at most two rounds. An object form that sends no `upTo` is followed as before.
    if (answer.upTo !== undefined) {
      const there = (await supervisor().serveCall!(method, args, undefined, answer.upTo)) as ServedCall;
      if ('served' in there) return there.served;
      if (!again) return call(method, args, true);
      return served(there, method);
    }
    return supervisor()[method]!(...args);
  };
  return new Proxy(
    {},
    {
      get(_target, method) {
        if (typeof method !== 'string' || method === 'then') return undefined;
        return (...args: unknown[]) => call(named(method), args);
      },
    },
  ) as T;
}

/**
 * How many times one registered try copies a scope again from the start before it gives up. A write
 * that lands between a copy's final batch and its seal moves the source's revision, and the copy starts
 * again (its capture ended with the final batch). A copy again pauses like any copy, so without a count
 * carried across the pauses a scope written that often would be copied for ever, with no failure to read.
 */
export const FACET_MOVE_MAX_RESTARTS = 3;
/**
 * How often one attempt finds the source written after its rounds caught up, before it closes the load
 * (scope-facets.md §6): each costs one more round. A source whose writes the held calls do not stop (its alarm,
 * a delivery) or a table without a rowid, sent whole each round, can keep it behind; then the attempt fails, and
 * says so. The rounds themselves are bounded as change batches are (`MAX_BATCHES`).
 */
export const FACET_MOVE_MAX_WINDOWS = 20;

/**
 * How long a try that has copied again holds the calls at the source's door, ms (scope-facets.md §6, "A
 * busy scope"). A scope a write reaches between every copy's final batch and its seal never seals by
 * copying again alone, so from its first copy again a try holds the calls the app's route sends the
 * source (`serveCall`, `serveSigned`) from its last page to its seal: each one waits at the door, and
 * runs once the hold ends, on the source if it did not seal and in the facet if it did. A person's
 * write waits at most this long, once, and is never refused for it. The source ends the hold itself at
 * the bound, so a run that stops holding it delays nobody longer; a seal that outlasts it meets the
 * writes released and copies again as before. Integrity never rests on the hold: the seal is fenced
 * on the revision the final batch read, so a call that gets past it is refused there, as always.
 */
export const FACET_MOVE_CALL_HOLD_MS = 2_000;
/** The longest hold a source admits, whatever a move asks (`holdCalls`), ms. */
export const FACET_MOVE_CALL_HOLD_MAX_MS = 10_000;

/** A round of changes refused because it carried attachment text the load could not take: the copy lost a row. */
export const ROUND_TEXT_LOST = 'a round of changes carried attachment text whose attachment the load does not hold';
/**
 * How long a call waits at the object form for a rollback's route back, ms, once the facet is sealed toward
 * the object form's copy and the record still names the facet: the moment between a rollback's seal and its
 * route back, which one call into this object normally closes. A call held at the supervisor's door until the
 * hold's bound may meet that moment; it waits here for the route instead of reaching the sealed facet.
 */
export const FACET_ROUTE_BACK_WAIT_MS = 500;
/** What a call answers that met a rollback between its seal and its route back, and waited out its bound. */
export const FACET_ROUTE_BACK_PENDING =
  'the scope is moving back from its facet to the object form, and its route has not moved back yet; nothing ran — send it again';

/**
 * How many runs may continue a move's or a rollback's recorded copy from the same point without getting
 * further. Past it the copy is not continued again: a rollback gives up (its copy in the object form wiped,
 * the facet still serving), a scope's wake counts a failed attempt (its paused copy ended, its copy in the
 * facet wiped, the object form still serving) and tries again from the start after its backoff. Without
 * it, an error that keeps repeating, and that says nothing about the copy, would be continued for ever.
 */
export const FACET_MOVE_MAX_STALLS = 3;

/**
 * How long a paused copy may go without getting further before a wake counts a failed try, ms. Counted only
 * while a copy is paused (`FacetMoveRegistration.progressAt`), never in a back-off, where no copy is held. The
 * longest pause measured in a move that went on is a reset's wait for the lapsed wake lease
 * (`facetMoveWakeLeaseMs`, 90 s), so this is ten times it.
 */
export const FACET_MOVE_STALL_MS = 15 * 60_000;

/** How long a copy may be left unserved before the scope's wake wipes it, ms (`KEPT_COPY_KEY`): a paused copy's own bound. */
export const KEPT_COPY_MS = FACET_MOVE_STALL_MS;

/**
 * A move that stopped by itself says so, once (the wake that records the stop): one error line an operator
 * finds by `facet-move-stopped`, beside the staff read that keeps `stopped`. `lastError` is the move's own
 * message, capped: the copy's errors name tables, steps and counts, never a row's values.
 */
export function noteFacetMoveStopped(scopeId: string, stopped: FacetMoveStopped, also: { attempts?: number; copiedTries?: number; lastError?: string } = {}): void {
  console.error(
    JSON.stringify({
      substrat: 'facet-move-stopped',
      level: 'error',
      scopeId,
      reason: stopped.reason,
      at: stopped.at,
      rows: stopped.rows,
      bytes: stopped.bytes,
      ...(also.attempts !== undefined ? { attempts: also.attempts } : {}),
      ...(also.copiedTries !== undefined ? { copiedTries: also.copiedTries } : {}),
      ...(also.lastError !== undefined ? { lastError: also.lastError.slice(0, 300) } : {}),
    }),
  );
}

/** A paused copy that got no further for `FACET_MOVE_STALL_MS`: counted as a failed try, and a second in a row stops the move. */
export class FacetMoveStalled extends Error {
  static readonly PREFIX = 'the paused copy got no further for ';
  constructor(stalledMs: number, copy: FacetMoveCopyProgress) {
    super(
      `${FacetMoveStalled.PREFIX}${Math.round(stalledMs / 60_000)} min (after ${copy.pages} pages${copy.loading ? `, ${copy.loading} load steps` : ''}); ` +
        'it was ended, and the source still serves the scope, whole',
    );
  }
  /** Whether a recorded error is a stall's: the try before this one stalled too. */
  static was(lastError: string | undefined): boolean {
    return lastError?.startsWith(FacetMoveStalled.PREFIX) === true;
  }
}

/**
 * A window (the last steps from the hold to the seal) that took longer than the source's calls may be held, the
 * second time in one try: the hold ran out by its own bound, the calls went in, and a write refused the seal. A
 * window does not get shorter by copying again, so the move stops here rather than copy the scope again and again.
 */
export class FacetMoveWindowOverrun extends Error {
  static readonly MARK = " ms the app's calls may be held";
  constructor(readonly tookMs: number, readonly boundMs: number) {
    super(`${FacetMoveWindowOverrun.reason(tookMs, boundMs)}, a second time; the move stopped, and the source still serves the scope, whole`);
  }
  static reason(tookMs: number, boundMs: number): string {
    return `the last step took ${tookMs} ms, longer than the ${boundMs}${FacetMoveWindowOverrun.MARK}`;
  }
}

/** How long the paused copy of `registration` has gone without getting further at `now`, ms; 0 with none paused or no clock yet. */
export const facetMoveStalledFor = (registration: FacetMoveRegistration, now: number): number =>
  registration.copy && registration.progressAt ? Math.max(0, now - Date.parse(registration.progressAt)) : 0;

/** The progress a run continues, counted as one more run from that point (`FacetMoveCopyProgress.stalls`). */
export const stalledOnce = (copy: FacetMoveCopyProgress): FacetMoveCopyProgress => ({ ...copy, stalls: (copy.stalls ?? 0) + 1 });

/** Has a recorded copy been continued from the same point as often as it may (`FACET_MOVE_MAX_STALLS`)? */
export const stalledOut = (copy: FacetMoveCopyProgress): boolean => (copy.stalls ?? 0) > FACET_MOVE_MAX_STALLS;

/** How long a wake waits after a failed move before it tries again, by attempts so far, ms. */
export const FACET_MOVE_BACKOFF_MS: readonly number[] = [5_000, 30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000];
export const facetMoveBackoffMs = (attempts: number): number =>
  FACET_MOVE_BACKOFF_MS[Math.min(Math.max(attempts - 1, 0), FACET_MOVE_BACKOFF_MS.length - 1)]!;

/**
 * When a registered move may next be tried (epoch ms): at once if it never failed, else its last try
 * plus the backoff its attempts earned. The scope's one alarm is shared, so a wake another user
 * armed earlier reads this rather than copying again.
 */
export function facetMoveDueAt(registration: FacetMoveRegistration): number {
  if (registration.attempts === 0 || !registration.lastTriedAt) return 0;
  return Date.parse(registration.lastTriedAt) + facetMoveBackoffMs(registration.attempts);
}

/** What a scope answers for the check: what a dump of it moves, its newest outbox id, and its tombstone. */
export interface FacetMoveCheck {
  tables: { name: string; rows: number }[];
  /** Read with `counts: false` (a move's window, S4): `tables` is empty, and no table was counted. */
  uncounted?: true;
  /** Each dumped AUTOINCREMENT table's counter (S5), compared wherever both sides say. Absent from an older side. */
  sequences?: { name: string; seq: number }[];
  newestOutbox: string | null;
  /** The tombstone's `to` when this store was wiped by a carry or a move (#1722), else null. */
  carriedAwayTo: string | null;
  /** The load the tombstone names (`CarriedAway.loaded`: a rollback's, in the object form), when it names one. */
  carriedAwayLoaded?: LoadMarker;
  /** The write revision the counts were read at. */
  revision: string | null;
  /**
   * The scope's type and parent (#2993, #2995): store-local, so no dump carries them. A move fixes
   * them on the target before its load, and the check holds the two sides to the same.
   */
  scopeType: string;
  parentScope: string | null;
  /**
   * D-83: the peer cap a named environment's seat stored, as stored (null: none). Store-local like
   * the type, so no dump carries it: the move hands the source's to the load as its own state
   * (`movedPeerCap`), and the check holds the two sides to the same.
   */
  peerCap?: string | null;
  /**
   * D-83: whether the store is marked a copy (`is_copy = 1`), which a missing cap reads as capped to
   * nothing. A mark moves no write revision, so the check compares it, a difference copies again, and
   * the seal is fenced on what the check read (`expectMarkedCopy`).
   */
  markedCopy?: boolean;
  /**
   * D-88: the lifecycle the platform last delivered here, as one comparable line (`lifecycleKey`; null:
   * none). The dump carries it, but a delivery is bookkeeping and moves no revision, so one after the
   * final batch is seen by no later batch and no revision fence: the check compares it, a difference
   * copies again, and the seal is fenced on what the check read (`expectLifecycle`). Absent from a side
   * too old to say: not compared then.
   */
  lifecycle?: string | null;
  /**
   * Track B: the scope's attachment text, per status and the bytes indexed. No dump carries it, so the
   * move carries it after the load (`takeAttachmentTextPage`), and the check holds the two sides to the
   * same. Absent from a side too old to say: not compared then.
   */
  attachmentText?: AttachmentTextCensus;
  /**
   * Track B: why a move cannot follow this store round by round (a unique key reading a generated column), by the
   * rule a load applies when it opens; then the move takes it frozen. Absent: it can, or the side is too old to say.
   */
  roundsRefused?: string;
  /**
   * The module's own indexes and triggers a load of this store would leave out (#2836: a load keeps a trigger only
   * when it is a guard), when asked (`objects`). A move or a rollback refuses a source with any, before its first page.
   * Absent from a side too old to say: the load's own answer (`moduleObjects.skipped`) is judged instead, before the seal.
   */
  dropsObjects?: FacetMoveDroppedObject[];
  /** Asked with `objects`: why a load would refuse this store's dump whole (`dumpObjectsPlan`'s words). Absent: it would not. */
  objectsRefused?: string;
}

/**
 * A stored lifecycle as the line a move compares (`FacetMoveCheck.lifecycle`): every field but `at`,
 * which says when it was delivered and not what it is. Both sides read it through the same schema, so
 * the same row reads as the same line.
 */
export function lifecycleKey(state: StoredScopeLifecycle | null): string | null {
  if (state === null) return null;
  const { at: _at, ...what } = state;
  return JSON.stringify(what);
}

/** One page of a side's attachment text, as a move carries it (`readAttachmentTextPage`). */
export type AttachmentTextPage = AttachmentTextCarryPage;

/** A load's answer, as the scope class gives it (refusals as values, #1722). */
type CheckedLoadAnswer =
  | { refused: 'changed' | 'kept' | 'lapsed' }
  | { refused: 'tenant' | 'roles'; message: string }
  | { refused: false; tables?: number };

/**
 * What a scope keeps of its own unfinished work in key-value storage, which no dump carries: what the
 * control plane last told it about delivery, how far its broker handoff got and when it retries, and
 * the wakes it armed. Read and written whole (`scopeWorkState`, `takeScopeWorkState`). Null: not held.
 */
export interface ScopeWorkState {
  deliveryMode: DeliveryModeState | null;
  handoff: HandoffState | null;
  wake: ScopeWakeState | null;
  dueAlarm: PurgeAlarmState | null;
  /** When the scope owes itself a visit (`SELF_VISIT_KEY`). Absent from a side built before it was carried. */
  selfVisit?: number | null;
}

/**
 * The scope RPC a move needs of each side: the object form's object, the supervisor's (which
 * forwards each to its facet), or the object form itself when its own wake runs the move.
 */
export interface FacetMoveSide {
  exportDumpPage(
    cursor: string | null,
    opts?: { stamp?: boolean; maxBytes?: number; capture?: string; refuseSealed?: boolean },
  ): Promise<DoReply<ScopeDumpPage>>;
  exportDumpChanges(
    copyId: string,
    seq: number,
    opts?: { maxBytes?: number; refuseSealed?: boolean; follow?: boolean; followMaxRows?: number; counts?: boolean },
  ): Promise<DoReply<ScopeDumpChanges>>;
  endDumpCapture(copyId: string): Promise<{ ended: boolean }>;
  /** `transitionFence`: the claim's token, admitted with the page, so a superseded run stages nothing. */
  stageDumpPage(stageId: string, seq: number, tables: ScopeDumpPageTable[], opts?: { transitionFence?: number; revision?: string | null }): Promise<DoReply<{ staged: boolean }>>;
  stageDumpChanges(stageId: string, seq: number, tables: ScopeDumpChange[], opts?: { transitionFence?: number; revision?: string | null }): Promise<DoReply<{ staged: boolean }>>;
  /**
   * A move's or a rollback's load, one bounded step a call (`loadStagedStep`): `done` on the last, `rowsIn` once
   * its rows are all in, from when it takes rounds of changes (`applyLoadedChanges`).
   */
  loadStagedStep(
    stageId: string,
    destScopeId: ScopeId,
    opts: {
      sourceScopeId?: ScopeId;
      exact?: boolean;
      markCopy?: boolean;
      provisionedFor?: TenantId;
      expect?: LoadMarker;
      transitionFence?: number;
      movedPeerCap?: { value: string | null };
      carriesAttachmentText?: boolean;
      pieceRows?: number;
      keepRowids?: boolean;
      sequences?: { name: string; seq: number }[];
    },
  ): Promise<CheckedLoadAnswer & { done?: true; rowsIn?: true; takesText?: true; roundsRefused?: string; moduleObjects?: { carried: number | 'not carried'; skipped: string[] } }>;
  applyLoadedChanges(
    stageId: string,
    round: { seq: number; fromRevision: string | null; toRevision: string | null },
    tables: ScopeDumpChange[],
    opts?: { transitionFence?: number; sequences?: { name: string; seq: number }[]; attachmentText?: ScopeDumpChanges['attachmentText'] },
  ): Promise<DoReply<{ applied: boolean }>>;
  discardStagedDump(stageId: string): Promise<{ discarded: boolean }>;
  wipeCarried(
    scopeId: ScopeId,
    expectLoadStamp: string | null,
    carriedAway: CarriedAway,
    opts?: { expectRevision?: string | null; expectMarkedCopy?: boolean; expectLifecycle?: string | null; expectOpens?: number; transitionFence?: number; dropStage?: boolean },
  ): Promise<boolean>;
  keptCopy(): Promise<KeptCopy | null>;
  releaseKeptCopy(revision: string | null, markCopy?: boolean, loadStamp?: string | null): Promise<{ released: true } | { refused: 'changed' | 'not-kept' }>;
  loadMarker(): Promise<LoadMarker>;
  /**
   * `counts: false`: the facts alone, no table counted. `textCensus: false`: no attachment-text census. `objects`: say
   * what a load of this store would leave out (`dropsObjects`), asked once an attempt, before its first page.
   */
  moveCheck(opts?: { counts?: boolean; textCensus?: boolean; objects?: boolean }): Promise<DoReply<FacetMoveCheck>>;
  /** The facet's answer to a rollback's new claim holder (`FacetRollbackFence`); absent from an object form. */
  fenceRollback?(fence: number): Promise<FacetRollbackFence>;
  /** One page of the side's attachment text, for the move to carry; a sealed side refuses. */
  exportAttachmentTextPage(after: string | null, opts?: { maxBytes?: number }): Promise<DoReply<AttachmentTextPage>>;
  /** The target takes one page of it, fenced on the load the move committed (`expect`) and the claim's token. */
  takeAttachmentTextPage(
    rows: readonly AttachmentTextCarryRow[],
    opts: { first: boolean; expect: LoadMarker; transitionFence?: number },
  ): Promise<DoReply<{ refused: 'changed' } | { taken: number; marker: LoadMarker }>>;
  /**
   * A move that follows the text: the target takes one page of it into its load once the rows are all in, each row
   * under its rowid, fenced on the stage and the claim's token. Absent from an older side, which takes the text after
   * its load, in the window, as before.
   */
  takeLoadedAttachmentText?(
    stageId: string,
    rows: readonly AttachmentTextCarryRow[],
    opts: { first: boolean; transitionFence?: number },
  ): Promise<DoReply<{ taken: number }>>;
  scopeWorkState(): Promise<ScopeWorkState>;
  takeScopeWorkState(state: ScopeWorkState, fence?: number): Promise<{ taken: true } | { refused: 'superseded' }>;
  fixScopeTypeReply(requested: string | undefined, scopeId: ScopeId): Promise<DoReply<string>>;
  fixScopeParentReply(requested: string | undefined, scopeId: ScopeId): Promise<DoReply<string | null>>;
  /** The object form, as a forward move's source: the facet may hold a copy of `scopeId` (`FACET_COPY_KEY`). */
  noteFacetCopy(scopeId: ScopeId): Promise<void>;
  /** The object form, as a rollback's target: it may hold a copy of `scopeId` it does not serve (`OBJECT_COPY_KEY`). */
  noteObjectCopy(scopeId: ScopeId): Promise<void>;
  /**
   * The object form, as a busy scope's source (`FACET_MOVE_CALL_HOLD_MS`): hold the calls at its door for
   * at most `ms` (capped at `FACET_MOVE_CALL_HOLD_MAX_MS`), counted from this call. It answers once the
   * calls already inside have finished, and their time comes out of the bound. `held: false` when
   * another hold is on, or the calls inside did not finish within the bound.
   */
  holdCalls?(holdId: string, ms: number): Promise<{ held: boolean }>;
  /** End the hold `holdId` began, letting the calls it held run. False when it had ended already. */
  releaseCalls?(holdId: string): Promise<{ released: boolean }>;
}

/** Inside `copyAndSeal`: the source turned out sealed, so the attempt stops before any load. */
class SourceSealed extends Error {}

/** A continued copy found the target further on than its progress (a run evicted between a step and its record). */
class CopyBehind extends Error {}
/** A try that cannot follow the source round by round: the next attempt takes it frozen, once (`frozen`). */
class FallBackFrozen extends Error {}
/**
 * The source no longer holds the capture a try follows: an erasure ran on it (one a load left owing is never deferred
 * by the held calls, and ends every capture), the capture idled out, or a load replaced the store. The next attempt
 * copies again.
 */
class CaptureEnded extends Error {}

/**
 * A capture a move asks of a sealed source (`refuseSealed`; a carry or a move tombstoned it): it
 * serves nothing, so a copy opened or continued on it would stage the tombstone. The source refuses,
 * and a move reads this sentence as "sealed since it was read".
 */
export const SEALED_SOURCE_CAPTURE_REFUSAL = 'this scope was sealed (carried or moved away) and serves nothing; no capture is read from it';

const isSealedRefusal = (err: unknown): boolean => err instanceof Error && err.message.includes(SEALED_SOURCE_CAPTURE_REFUSAL);
/** The source ended a capture whose log outgrew what a move following it may hold (`CAPTURE_REFUSALS.followBound`). */
const isFollowBound = (err: unknown): boolean => err instanceof Error && err.message.includes(CAPTURE_REFUSALS.followBound);
/** The source no longer holds the capture (`CAPTURE_REFUSALS.gone`). */
const isCaptureGone = (err: unknown): boolean =>
  errorCodeOf(err) === 'precondition_failed' && err instanceof Error && err.message.includes(CAPTURE_REFUSALS.gone);

/** The `type` of a left-out object neither side could name: the refusal gives both kinds' reasons. */
export const UNKNOWN_DROPPED_OBJECT = 'index or trigger';

/** An index or trigger of a module table that a load leaves out, with its table (`FacetMoveCheck.dropsObjects`). */
export interface FacetMoveDroppedObject {
  type: string;
  name: string;
  table: string;
}

/**
 * Why a move or a rollback (`toClass`: where the copy was going) refused a source whose copy would leave out a
 * module's own index or trigger, in words for the operator: which, on which table, where the scope still serves,
 * and what to do. `copied` says whether any of the copy had been loaded (it is never sealed or routed).
 */
export function droppedObjectsRefusal(dropped: readonly FacetMoveDroppedObject[], toClass: ScopeClass, copied = false): string {
  const what = dropped.map((o) => (o.table ? `the ${o.type} ${o.name} on table ${o.table}` : `the ${o.type} ${o.name}`)).join(', ');
  const verb = toClass === 'object' ? 'rollback' : 'move';
  const serves = toClass === 'object' ? 'its facet' : 'its own object';
  // A kind no side could name (`UNKNOWN_DROPPED_OBJECT`) gets both reasons and both fixes.
  const triggers = dropped.some((o) => o.type !== 'index');
  const others = dropped.some((o) => o.type !== 'trigger');
  // Why each kind is left out, and what the module changes so it is not: a trigger is kept only as a
  // guard; an index (or a kind the copy does not know) only under a plain name, with no unquoted text
  // outside ASCII, since that is all the copy reads back as written.
  const why = [
    ...(triggers ? ["a copy keeps a module's trigger only when it is a guard (it refuses a change and writes nothing)"] : []),
    ...(others ? ["a copy keeps a module's index only under a plain name, with no unquoted text outside ASCII"] : []),
  ].join(', and ');
  const fix = [
    ...(triggers ? ["make the trigger a guard, or do its writes in the module's operations"] : []),
    ...(others ? ['give the index a plain name and quote any text outside ASCII'] : []),
  ].join(', and ');
  return (
    `the ${verb} would leave out ${what}: ${why}, so the copy would serve without it. ` +
    `${copied ? 'Nothing was sealed or routed' : 'Nothing was copied'}, and the scope still serves from ${serves}, whole. ` +
    `${fix[0]!.toUpperCase()}${fix.slice(1)}, then ask again; or leave the scope where it is`
  );
}

/** Why a move or a rollback refused a source whose dump its load would refuse whole (`objectsRefused`), before any page. */
export function unloadableObjectsRefusal(why: string, toClass: ScopeClass): string {
  const verb = toClass === 'object' ? 'rollback' : 'move';
  const serves = toClass === 'object' ? 'its facet' : 'its own object';
  return `the ${verb} would copy a dump its load refuses (${why}) Nothing was copied, and the scope still serves from ${serves}, whole`;
}

/** A move that did not finish. The source still serves the scope, whole. */
export class FacetMoveError extends Error {
  override readonly name = 'FacetMoveError';
}

/**
 * Whether a move or a rollback stopped by `err` cannot be continued from where it got: it gave up, or a
 * side refused it (a refusal's code). Anything else (a lost connection, an object reset, an overloaded
 * or internal failure) says nothing about the copy, which is kept for the next run to continue.
 */
export function definiteMoveFailure(err: unknown): boolean {
  if (err instanceof FacetMoveError) return true;
  const code = errorCodeOf(err);
  return code !== undefined && code !== 'unavailable' && code !== 'rate_limited' && code !== 'internal';
}

/**
 * A copy paused at a page boundary because `keepCopying` said stop: not a failure. The capture and
 * the stage stay open for `resume`, and the source still serves the scope, whole.
 */
export class FacetMovePaused extends Error {
  override readonly name = 'FacetMovePaused';
  constructor(readonly progress: FacetMoveCopyProgress) {
    super(`the copy paused after ${progress.pages} pages; the next wake continues it`);
  }
}

/**
 * A scope's wake that no longer holds the scope (a withdrawal took its lapsed claim and its
 * registration, or another transition holds it): it stops at the boundary it reached and writes nothing.
 */
export class FacetMoveClaimLost extends Error {
  override readonly name = 'FacetMoveClaimLost';
  constructor() {
    super('the wake no longer holds the scope (the move was withdrawn, or another transition holds it); it stopped and wrote nothing');
  }
}

export interface CopyAndSealInput {
  scopeId: ScopeId;
  /** The tenant the scope was provisioned for: the target's receipt. */
  tenantId: TenantId;
  from: FacetMoveSide;
  to: FacetMoveSide;
  /** The class the scope moves to: written into the source's tombstone. */
  toClass: ScopeClass;
  /** A rollback by wakes: the source's count of opens when it was asked for (`FacetRollbackRequest.opens`), which the tombstone is held to. */
  sourceOpens?: number;
  /** Run once before each load: the host's orphan-attachment fence (#2314). */
  beforeLoad?: () => Promise<void>;
  /** Each attempt: copy, check, fenced wipe. Default 3. */
  attempts?: number;
  /** Fewer rows a load step than the target's default (`STAGED_LOAD_PIECE_ROWS`), for a test that wants several. */
  loadPieceRows?: number;
  /** A smaller page than the exporter's default, for a test that wants several. */
  maxBytes?: number;
  /** Run at the start of each attempt: the caller's transition claim, renewed. */
  beforeAttempt?: () => Promise<void>;
  /**
   * Asked after each page while more remain: false pauses the copy there (`FacetMovePaused`), its
   * capture and stage left open. A scope's wake passes its budget; absent, the copy never pauses.
   */
  keepCopying?: () => boolean;
  /** A copy an earlier run paused: the first attempt continues it rather than starting again. */
  resume?: FacetMoveCopyProgress;
  /**
   * Asked of an error that stops the copy: true keeps its capture and stage, as a pause does, for a run
   * that continues from what `onProgress` recorded. Absent, every error ends both.
   */
  keepOnError?: (err: unknown) => boolean;
  /**
   * Called at every boundary, before `keepCopying` is asked, with what is done so far: a wake records
   * it, so a run evicted between two steps leaves the next wake the copy to continue, never a capture
   * and a stage nobody holds (the stage would refuse every other copy for hours).
   */
  onProgress?: (progress: FacetMoveCopyProgress) => Promise<void>;
  /**
   * The caller's transition claim's fencing token (`ScopeTransitionClaim.fence`), carried to the
   * load and the tombstone: an attempt whose claim lapsed and was taken over is refused at each, so
   * it never loads over a side a later claim has written, nor seals one.
   */
  fence?: number;
  /**
   * Hold the source's calls for at most this long, ms, in each attempt after this try first copied again,
   * from its last page to its seal (`FACET_MOVE_CALL_HOLD_MS`): at the object form's door on a move into a
   * facet, at the supervisor's on a rollback (`holdCalls`, `CallDoor` on both). Absent or 0: no hold.
   */
  holdCallsMs?: number;
  /** The rows the source's capture may log while a move follows it (`CAPTURE_FOLLOW_MAX_ROWS` at the source). Absent: that. */
  followMaxRows?: number;
  /**
   * Run once the source is sealed by this call, before the hold on its calls ends: the caller moves the
   * route here, so a held call runs where the scope is served next. A rollback needs it: until the record
   * moves back, the object form sends a call to the facet, which is sealed now and refuses it. Not run
   * when the source was sealed already (`alreadySealed`); a throw is the call's.
   */
  afterSeal?: () => Promise<void>;
}

export interface CopyAndSealAnswer {
  /** The attempt that sealed (1 is the first). */
  attempt: number;
  /** Pages and change batches the sealing attempt moved. */
  pages: number;
  batches: number;
  check: FacetMoveCheck;
  /** True when the source was already a tombstone of this move: nothing was copied again. */
  alreadySealed?: true;
  /** The sealing attempt took the frozen load, and why (`FacetMoveCopyProgress.frozen`). Absent: it followed rounds. */
  frozen?: string;
}

const MAX_PAGES = 100_000;
const MAX_BATCHES = 1_000;

/** Do two checks agree: the same rows per table, and the same newest outbox id. */
export function checksAgree(a: FacetMoveCheck, b: FacetMoveCheck): boolean {
  if (a.newestOutbox !== b.newestOutbox) return false;
  if (a.scopeType !== b.scopeType || a.parentScope !== b.parentScope) return false;
  if ((a.peerCap ?? null) !== (b.peerCap ?? null)) return false;
  if ((a.markedCopy ?? false) !== (b.markedCopy ?? false)) return false;
  if (a.lifecycle !== undefined && b.lifecycle !== undefined && a.lifecycle !== b.lifecycle) return false;
  if (a.attachmentText && b.attachmentText && censusKey(a.attachmentText) !== censusKey(b.attachmentText)) return false;
  // S5: compared wherever both sides read their counters (a frozen load's check and a window's alike).
  // A safety net: both loads set the counters, and a counter moves only with the revision, so nothing known makes this refuse.
  if (a.sequences && b.sequences && JSON.stringify(a.sequences) !== JSON.stringify(b.sequences)) return false;
  // S4: counts are compared only where both sides counted (a window's check counts on neither).
  return a.uncounted === true || b.uncounted === true || countsAgree(a.tables, b.tables);
}

/** The same rows per table on both sides (an empty table is no table). */
function countsAgree(a: { name: string; rows: number }[], b: { name: string; rows: number }[]): boolean {
  const rows = (c: { name: string; rows: number }[]) => new Map(c.filter((t) => t.rows > 0).map((t) => [t.name, t.rows]));
  const x = rows(a);
  const y = rows(b);
  if (x.size !== y.size) return false;
  for (const [name, n] of x) if (y.get(name) !== n) return false;
  return true;
}

/** The tables whose counts differ, for a refusal's text. */
function checkDiff(a: FacetMoveCheck, b: FacetMoveCheck): string {
  const names = [...new Set([...a.tables.map((t) => t.name), ...b.tables.map((t) => t.name)])].sort();
  const at = (c: FacetMoveCheck, n: string) => c.tables.find((t) => t.name === n)?.rows ?? 0;
  const tables = a.uncounted || b.uncounted ? [] : names.filter((n) => at(a, n) !== at(b, n)).map((n) => `${n} ${at(a, n)}→${at(b, n)}`);
  const outbox = a.newestOutbox !== b.newestOutbox ? [`newest outbox ${a.newestOutbox}→${b.newestOutbox}`] : [];
  const type = a.scopeType !== b.scopeType ? [`scope type ${a.scopeType}→${b.scopeType}`] : [];
  const parent = a.parentScope !== b.parentScope ? [`parent ${a.parentScope}→${b.parentScope}`] : [];
  const cap = (a.peerCap ?? null) !== (b.peerCap ?? null) ? ['peer cap'] : [];
  const marked = (a.markedCopy ?? false) !== (b.markedCopy ?? false) ? [`marked a copy ${a.markedCopy ?? false}→${b.markedCopy ?? false}`] : [];
  const lifecycle = a.lifecycle !== undefined && b.lifecycle !== undefined && a.lifecycle !== b.lifecycle ? ['lifecycle'] : [];
  const text =
    a.attachmentText && b.attachmentText && censusKey(a.attachmentText) !== censusKey(b.attachmentText)
      ? [`attachment text ${censusKey(a.attachmentText)}→${censusKey(b.attachmentText)}`]
      : [];
  const sequences =
    a.sequences && b.sequences && JSON.stringify(a.sequences) !== JSON.stringify(b.sequences)
      ? [`AUTOINCREMENT counters ${JSON.stringify(a.sequences)}→${JSON.stringify(b.sequences)}`]
      : [];
  return [...tables, ...outbox, ...type, ...parent, ...cap, ...marked, ...lifecycle, ...text, ...sequences].join(', ');
}

/** A text census as one comparable line: each status's rows, in name order, and the bytes indexed. */
function censusKey(c: AttachmentTextCensus): string {
  const statuses = Object.entries(c.byStatus).filter(([, n]) => n > 0).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
  return `${statuses.map(([status, n]) => `${status} ${n}`).join(' ') || 'none'}, ${c.bodyBytes} bytes`;
}

/** Does a dump page hold a tombstone: the source was sealed by a carry or a move, and serves nothing. */
const sealedIn = (tables: readonly ScopeDumpPageTable[]): boolean =>
  tables.some((t) => t.name.toLowerCase() === '_substrat_meta' && metaValueIn(t.rows, t.columns, CARRIED_AWAY_KEY) !== null);

/** Release the kept copy a refused wipe left on the source, at the revision read now. */
async function releaseKept(from: FacetMoveSide): Promise<void> {
  for (let tries = 0; tries < 5; tries++) {
    if (!(await from.keptCopy())) return;
    const marker = await from.loadMarker();
    const out = await from.releaseKeptCopy(marker.revision, false, marker.loadStamp);
    if ('released' in out || out.refused === 'not-kept') return;
  }
  throw new FacetMoveError('the source kept a write the copy missed, and its kept-copy marker kept moving; nothing was sealed');
}

/** A best-effort release: a side that runs in place answers synchronously, a stub with a promise, and either may throw. */
async function settle(release: () => unknown): Promise<void> {
  try {
    await release();
  } catch {
    // Released already, or unreachable: the capture idles out and the stage ages out.
  }
}

/**
 * Copy one scope from `from` to `to` under the same id, check it, and tombstone the source fenced
 * on what the copy read. Answers once the source is sealed; throws `FacetMoveError` with the
 * source still serving otherwise. The caller moves the route.
 */
export async function copyAndSeal(input: CopyAndSealInput): Promise<CopyAndSealAnswer> {
  const { scopeId, tenantId, from, to, toClass } = input;
  const sealedTo = classMoveTarget(toClass);
  const attempts = input.attempts ?? 3;
  const pageOpts = input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {};
  const fenceOpts = input.fence !== undefined ? { transitionFence: input.fence } : {};
  let lastReason = '';
  // A resumed copy's capture and stage are this call's from the start: until its attempt reaches the
  // copy (whose own `finally` ends or keeps them), a throw releases them here, or the capture logs
  // every write until it idles out and the stage refuses the next copy's for hours.
  let resumeTaken = input.resume === undefined;
  try {
    return await attemptCopies();
  } catch (err) {
    const resumed = input.resume;
    if (!resumeTaken && resumed && !input.keepOnError?.(err)) {
      await settle(() => from.endDumpCapture(resumed.copyId));
      await settle(() => to.discardStagedDump(resumed.stageId));
    }
    throw err;
  }

  async function attemptCopies(): Promise<CopyAndSealAnswer> {
    let restarts = input.resume?.restarts ?? 0;
    /** Windows this try's hold did not cover (`FacetMoveWindowOverrun`): the second stops the move. */
    // Counted within the try (a paused copy carries it); a new try starts at zero.
    let overruns = input.resume?.overruns ?? 0;
    /** Why this try takes the frozen load, once it does; never cleared, so a try falls back at most once. */
    let frozenWhy: string | null = input.resume?.frozen ?? null;
    /** The attempt copies again from the start, unless this try has done so as often as it may. */
    const copyAgain = (reason: string): void => {
      lastReason = reason;
      restarts++;
      if (restarts > FACET_MOVE_MAX_RESTARTS) {
        throw new FacetMoveError(
          `the scope was copied again from the start ${FACET_MOVE_MAX_RESTARTS} times and did not seal (${reason}); ` +
            'the source still serves it, whole',
        );
      }
    };
    /** The answer of the attempt that sealed, returned once its hold is released. */
    let sealedAs: CopyAndSealAnswer | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      // A busy scope (`holdCallsMs`): the calls at the source's door wait through the window to the seal. Following
      // rounds, from the first attempt, and only from a round that came back drained (it left the capture's log empty),
      // never while a backlog is left: so the window is that round's check, the load's last steps and the seal. On the
      // frozen load, from the last page, and only from this try's first copy again. Ended here whatever the attempt
      // does, and by the source at its bound, past which the calls go in and the try goes on (a write then copies
      // again). While it stands the source's alarm runs nothing (decision (a), `CallDoor.unlessHeld`).
      const holdId = ulid();
      let holdUntil = 0;
      let heldFrom = 0;
      const holdCalls = async (): Promise<void> => {
        const ms = input.holdCallsMs ?? 0;
        if (ms <= 0 || (restarts === 0 && frozenWhy !== null) || holdUntil !== 0 || !from.holdCalls) return;
        const asked = Date.now();
        // The door caps the hold at its own bound, so the move judges a write let in by that bound, not by the one asked.
        holdUntil = (await from.holdCalls(holdId, ms)).held ? asked + Math.min(ms, FACET_MOVE_CALL_HOLD_MAX_MS) : -1;
        heldFrom = asked;
      };
      /**
       * A write that refused this attempt's seal, judged: one let in because the hold ran out by its own bound is a
       * window too long for it, and the second in one try stops the move (`FacetMoveWindowOverrun`); any other (no
       * hold, or a write the hold did not cover before its bound) copies again as before.
       */
      const refusedBy = (reason: string): void => {
        if (holdUntil > 0 && Date.now() >= holdUntil) {
          const took = Date.now() - heldFrom;
          const bound = holdUntil - heldFrom;
          overruns++;
          if (overruns >= 2) throw new FacetMoveWindowOverrun(took, bound);
          copyAgain(`${FacetMoveWindowOverrun.reason(took, bound)} (${reason})`);
          return;
        }
        copyAgain(reason);
      };
      try {
        if (input.beforeAttempt) await input.beforeAttempt();
        // A source this move already sealed (a retry after the answer was lost): nothing to copy again.
        const sourceNow = unwrapReply(await from.moveCheck({ objects: true }));
        if (sourceNow.carriedAwayTo === sealedTo) {
          return { attempt, pages: 0, batches: 0, check: unwrapReply(await to.moveCheck()), alreadySealed: true };
        }
        if (sourceNow.carriedAwayTo !== null) {
          throw new FacetMoveError(`the source is a tombstone of another move (to ${sourceNow.carriedAwayTo}); nothing was copied`);
        }
        // #2836: a load keeps a module's trigger only when it is a guard, so a copy of a source with any other would
        // serve without it. Refused before the first page, so nothing is copied.
        if (sourceNow.dropsObjects && sourceNow.dropsObjects.length > 0) throw new FacetMoveError(droppedObjectsRefusal(sourceNow.dropsObjects, toClass));
        // A dump the load would refuse whole is refused here too, before it is staged page by page.
        if (sourceNow.objectsRefused !== undefined) throw new FacetMoveError(unloadableObjectsRefusal(sourceNow.objectsRefused, toClass));
        await releaseKept(from);
        if (frozenWhy === null && sourceNow.roundsRefused !== undefined) {
          frozenWhy = `the source cannot be followed round by round: ${sourceNow.roundsRefused}`;
        }
        // The scope's type and parent are store-local, so no load carries them: fixed on the target
        // first, while it is empty (a fresh facet). A target that already holds another is refused.
        const held = unwrapReply(await to.moveCheck());
        if (held.scopeType !== sourceNow.scopeType || held.parentScope !== sourceNow.parentScope) {
          try {
            unwrapReply(await to.fixScopeTypeReply(sourceNow.scopeType, scopeId));
            unwrapReply(await to.fixScopeParentReply(sourceNow.parentScope ?? undefined, scopeId));
          } catch (err) {
            throw new FacetMoveError(
              `the target cannot take the scope's type ${sourceNow.scopeType} and parent ${sourceNow.parentScope ?? 'none'} ` +
                `(${err instanceof Error ? err.message : String(err)}); nothing was copied`,
            );
          }
        }
        // The first attempt continues a copy an earlier run paused: its capture, its stage, and the
        // target marker read before that copy began. Any later attempt starts again.
        const resumed = attempt === 1 ? input.resume : undefined;
        // What the target holds before this attempt: its load is refused if anything loads or writes it meanwhile.
        const target = resumed?.target ?? (await to.loadMarker());

        // 1. Copy. Each boundary records what is done (`onProgress`) and then asks the budget: a copy
        // pauses after any page, after any change batch, once the drain has settled and once the load
        // has committed, so no step of the last stage has to fit in the wake that read the last page.
        const copyId = resumed?.copyId ?? ulid();
        const stageId = resumed?.stageId ?? ulid();
        let seq = resumed?.seq ?? 0;
        let pages = resumed?.pages ?? 0;
        let batches = resumed?.batches ?? 0;
        let cursor: string | null = resumed ? resumed.cursor : null;
        const pagesDone = resumed !== undefined && resumed.cursor === null;
        let loadStamp: string | null = resumed?.loadStamp ?? null;
        let revision: string | null = resumed?.final ? (resumed.revision ?? null) : null;
        let final = resumed?.final === true;
        let loadedAs: LoadMarker | undefined = resumed?.loaded;
        let loading = resumed?.loading ?? 0;
        let rowsIn = resumed?.rowsIn === true;
        let rounds = resumed?.rounds ?? 0;
        let caughtUp = resumed?.caughtUp === true;
        let windows = 0;
        /** S4: the load's counts matched the source's at one revision of this chain (rounds). A copy continued from progress
         *  without it (written before the field) counts again before it holds the calls. */
        let counted = resumed?.counted === true;
        let chainRevision: string | null = resumed?.chainRevision ?? null;
        // The text goes over after the load (in the window), or, where both sides follow it, once the rows are in and
        // before the rounds: progress holding text before the load closed is that second kind.
        let text = resumed?.loaded || resumed?.rowsIn ? resumed.text : undefined;
        /** The text was taken into the load before its rounds, which carry its changes since (scope-facets.md §6). */
        let textFollowed = frozenWhy === null && text !== undefined && !resumed?.loaded;
        /** The target's load said it takes the text before its last step (`takesText`). */
        let takesText = textFollowed;
        /** The counts were compared without the text's census (a source too old to give it): the window compares it. */
        let censusInWindow = false;
        let loaded = loadedAs !== undefined;
        let replaced = false;
        let sourceSealed = false;
        let paused = false;
        let kept = false;
        let behind = '';
        let fellBack = '';
        let ended = '';
        resumeTaken = true;
        const progressNow = (): FacetMoveCopyProgress => ({
          copyId, stageId, seq, pages, cursor, loadStamp, target,
          ...(batches > 0 ? { batches } : {}),
          ...(final ? { final: true as const, revision } : {}),
          ...(loading > 0 ? { loading } : {}),
          ...(loadedAs ? { loaded: loadedAs } : {}),
          ...((loadedAs || rowsIn) && text ? { text } : {}),
          ...(restarts > 0 ? { restarts } : {}),
          ...(overruns > 0 ? { overruns } : {}),
          ...(rowsIn ? { rowsIn: true as const } : {}),
          ...(rounds > 0 ? { rounds } : {}),
          ...(caughtUp ? { caughtUp: true as const } : {}),
          ...(counted ? { counted: true as const } : {}),
          ...(pages > 0 ? { chainRevision } : {}),
          ...(frozenWhy !== null ? { frozen: frozenWhy } : {}),
        });
        /**
         * One batch of the followed capture (`follow`). The source ends a capture whose log outgrew its bound (its log
         * and triggers with it), and a source deployed before `follow` reads it as nothing (its final batch ended the
         * capture, and from its tenth it serves a cut): either way the try goes frozen, and no answer of it is a round.
         */
        const followed = async (opts: { maxBytes?: number; counts?: boolean }): Promise<ScopeDumpChanges> => {
          const followOpts = { ...opts, refuseSealed: true, follow: true, ...(input.followMaxRows !== undefined ? { followMaxRows: input.followMaxRows } : {}) };
          let changes: ScopeDumpChanges;
          try {
            changes = unwrapReply(await from.exportDumpChanges(copyId, batches, followOpts));
          } catch (err) {
            if (isFollowBound(err)) throw new FallBackFrozen('the source\'s capture logged more rows than a move follows');
            if (isCaptureGone(err)) throw new CaptureEnded('the source ended the capture this try followed');
            throw err;
          }
          if (changes.followed !== true) throw new FallBackFrozen('the source does not follow a capture (it was deployed before rounds)');
          return changes;
        };
        /**
         * After every page and every step of the rows, where the copy asks the source nothing else: a batch that serves
         * no row (`maxBytes: 0`, asked again under the same number by the next round). It keeps the capture from idling
         * out however long the pages and the rows take, and its log is held to the bound there too, not first at the
         * first round. Rounds only: the frozen load drains its capture as it always did.
         */
        const touchFollowed = async (): Promise<void> => {
          if (frozenWhy === null) await followed({ maxBytes: 0 });
        };
        const boundary = async (): Promise<void> => {
          if (input.onProgress) await input.onProgress(progressNow());
          // A pause would end the hold and let the held calls in: none while it lasts, which is at most its bound.
          if (holdUntil > 0 && Date.now() < holdUntil) return;
          if (input.keepCopying && !input.keepCopying()) {
            paused = true;
            throw new FacetMovePaused(progressNow());
          }
        };
        // Within one run every stage call is new to the target. One it already holds was staged by a run
        // that went further than the progress this one continues: what it staged then may be older than
        // what the source serves now, so the copy starts again rather than skip it.
        const staged = (reply: DoReply<{ staged: boolean }>): void => {
          if (!unwrapReply(reply).staged) throw new CopyBehind('the target holds a stage step this run had not recorded');
        };
        try {
          if (loadedAs) {
            // Continued after the load: the target must still be that load, or something replaced it since.
            const now = await to.loadMarker();
            if (now.loadStamp !== loadedAs.loadStamp || now.revision !== loadedAs.revision) {
              throw new CopyBehind('the target is no longer the load this copy committed');
            }
            await holdCalls();
          } else {
            // Before anything is staged into the target: a copy it does not serve is one a failed run, an
            // erasure and a deletion can find and wipe, whatever stops this one. Every stage call carries the
            // claim's token, so a run whose claim was taken over (by a wipe among others) stages nothing after.
            if (toClass === 'object') await to.noteObjectCopy(scopeId);
            else await from.noteFacetCopy(scopeId);
            if (!pagesDone) {
              do {
                const page: ScopeDumpPage = unwrapReply(
                  await from.exportDumpPage(cursor, { ...pageOpts, stamp: true, capture: copyId, refuseSealed: true }),
                );
                if (pages === 0) loadStamp = page.loadStamp ?? null;
                // A source sealed since this attempt read it (another move finished first) serves nothing:
                // its tombstone is never staged, so it can never be loaded over the live target.
                if (sealedIn(page.tables)) {
                  sourceSealed = true;
                  break;
                }
                staged(await to.stageDumpPage(stageId, seq, page.tables, { ...fenceOpts, revision: page.revision }));
                chainRevision = page.revision;
                seq++;
                cursor = page.next;
                pages++;
                await touchFollowed();
                await boundary();
              } while (cursor !== null && pages < MAX_PAGES);
              if (!sourceSealed && cursor !== null) throw new FacetMoveError(`the scope did not fit in ${MAX_PAGES} pages; nothing was loaded`);
            }
            if (frozenWhy !== null) {
              // Frozen: from the last page to the seal, a write is what makes this attempt copy again.
              if (!sourceSealed) await holdCalls();
              while (!sourceSealed && !final) {
                if (batches >= MAX_BATCHES) throw new FacetMoveError(`the capture did not settle in ${MAX_BATCHES} batches; nothing was loaded`);
                const changes = unwrapReply(await from.exportDumpChanges(copyId, batches, { ...pageOpts, refuseSealed: true }));
                staged(await to.stageDumpChanges(stageId, seq, changes.tables, fenceOpts));
                seq++;
                batches++;
                final = changes.final;
                revision = changes.revision;
                // After the final batch too: the load starts in a wake of its own when this one is spent.
                await boundary();
              }
            }
            // 2. Every page is staged. The load goes in first, its rows only: the target serves nothing, and its
            // guards and the kernel's state triggers come with its last step, after every round (C1).
            // D-83: the peer cap the source holds now goes with the load; one seated since moves no row a round
            // carries, so the check below compares it and copies again.
            const sourceRead = sourceSealed ? null : unwrapReply(await from.moveCheck());
            if (sourceRead && sourceRead.carriedAwayTo !== null) sourceSealed = true;
            if (sourceSealed) throw new SourceSealed();
            if (input.beforeLoad && !rowsIn) await input.beforeLoad();
            const loadOpts = {
              sourceScopeId: scopeId,
              exact: true,
              markCopy: false,
              provisionedFor: tenantId,
              expect: target,
              movedPeerCap: { value: sourceRead?.peerCap ?? null },
              // The text goes with the move below, so the load queues no extraction again.
              carriesAttachmentText: true,
              // Each row under the rowid the capture names it by, so its rounds can follow it (a capture's stage).
              ...(frozenWhy === null ? { keepRowids: true } : {}),
              // S5, frozen: the counters the source held after its final batch, set by the load's last step. A source
              // written since fails the check below anyway; an older source says none, and the load goes on as before.
              ...(frozenWhy !== null && sourceRead?.sequences ? { sequences: sourceRead.sequences } : {}),
              ...(input.fence !== undefined ? { transitionFence: input.fence } : {}),
              ...(input.loadPieceRows !== undefined ? { pieceRows: input.loadPieceRows } : {}),
            };
            /** One step of the load: its answer, or null when the target was replaced since the attempt read it. */
            const loadStep = async (): Promise<(CheckedLoadAnswer & { done?: true; rowsIn?: true; takesText?: true; roundsRefused?: string; moduleObjects?: { carried: number | 'not carried'; skipped: string[] } }) | null> => {
              const out = await to.loadStagedStep(stageId, scopeId, loadOpts);
              if (out.refused === 'changed') {
                // Another move loaded the target, or it served a write, since this attempt read it; or, on
                // a continued copy, a run evicted after its load already took the stage.
                replaced = true;
                return null;
              }
              if (out.refused !== false) {
                const message = 'message' in out ? `: ${out.message}` : '';
                throw new FacetMoveError(`the target refused the load (${out.refused}${message}); the source still serves the scope`);
              }
              if (out.takesText) takesText = true;
              // A trigger added since the source was read (a migration in between), or a source too old to say: the
              // load names what it left out, and the copy is never sealed with it missing.
              if (out.done && out.moduleObjects && out.moduleObjects.skipped.length > 0) {
                // The source read again for each object's table, where it says (a trigger added since the first read).
                const now = await from.moveCheck({ objects: true }).then(unwrapReply, () => null);
                const known = new Map([...(sourceNow.dropsObjects ?? []), ...(now?.dropsObjects ?? [])].map((o) => [o.name, o]));
                throw new FacetMoveError(
                  droppedObjectsRefusal(out.moduleObjects.skipped.map((name) => known.get(name) ?? { type: UNKNOWN_DROPPED_OBJECT, name, table: '' }), toClass, true),
                );
              }
              return out;
            };
            if (frozenWhy !== null) {
              // Frozen: the load is the drained copy, whole, in bounded steps.
              for (;;) {
                const out = await loadStep();
                if (!out) break;
                if (out.done) {
                  loaded = true;
                  loadedAs = await to.loadMarker();
                  await boundary();
                  break;
                }
                loading++;
                await boundary();
              }
            }
            while (frozenWhy === null && !rowsIn && !replaced) {
              const out = await loadStep();
              if (!out) break;
              // The target's own rule, which the source's said nothing of (a side too old to say, or a schema
              // changed since): this load takes no rounds, so the try goes frozen.
              if (out.roundsRefused !== undefined) throw new FallBackFrozen(`the target's load takes no rounds of changes: ${out.roundsRefused}`);
              loading++;
              if (out.rowsIn || out.done) rowsIn = true;
              await touchFollowed();
              // The first page of text is taken before the next boundary: a copy continued from there knows it follows
              // the text by its progress alone, which the target's answer here does not outlive.
              if (rowsIn && takesText && to.takeLoadedAttachmentText && text === undefined) break;
              await boundary();
            }
            // 2b. The scope's attachment text, where both sides follow it: into the load once its rows are in, before the
            // rounds and the hold, each row under the rowid the source holds it by. The capture logs the text's changes
            // since its first page, in the writes' own transactions, so the rounds carry every change made since a row's
            // page was read, and the window reads no body but those. A source that does not say it logs them, or a target
            // whose load does not take them, leaves the text to the window, as before.
            if (frozenWhy === null && !replaced && rowsIn && takesText && to.takeLoadedAttachmentText && !(text && 'done' in text)) {
              let after: string | null = text && 'after' in text ? text.after : null;
              for (;;) {
                const page: AttachmentTextPage = unwrapReply(await from.exportAttachmentTextPage(after, pageOpts));
                if (!textFollowed && page.followed !== true) break;
                unwrapReply(await to.takeLoadedAttachmentText(stageId, page.rows, { first: text === undefined, ...fenceOpts }));
                textFollowed = true;
                text = page.next === null ? { done: true } : { after: page.next };
                await touchFollowed();
                await boundary();
                if (page.next === null) break;
                after = page.next;
              }
            }
            // 3. Rounds: the capture's changes since the pages, applied to the load as they come (`follow`, so a
            // drained round leaves the capture open). Each is chained on the revision the one before ended at.
            /**
             * One round. One that leaves the capture's log empty holds the calls (from the first such round of an
             * attempt) and asks whether the source is still at the revision it ended at: then it has caught up, and
             * the load's last steps are next. Asked before the boundary, so a copy paused after it goes on from there.
             */
            const round = async (): Promise<void> => {
              if (batches >= MAX_BATCHES) throw new FacetMoveError(`the capture did not settle in ${MAX_BATCHES} batches; nothing was loaded`);
              const changes = await followed(pageOpts);
              const reply = await to.applyLoadedChanges(
                stageId,
                { seq, fromRevision: chainRevision, toRevision: changes.revision },
                changes.tables,
                {
                  ...fenceOpts,
                  ...(changes.sequences ? { sequences: changes.sequences } : {}),
                  ...(textFollowed && changes.attachmentText ? { attachmentText: changes.attachmentText } : {}),
                },
              );
              // A round whose text the load could not take, refused whole: the copy lost a row, so it copies again.
              if (reply.failure?.message.includes(ROUND_TEXT_LOST)) throw new CopyBehind(reply.failure.message);
              const applied = unwrapReply(reply);
              if (!applied.applied) throw new CopyBehind('the target holds a round of changes this run had not recorded');
              seq++;
              batches++;
              rounds++;
              chainRevision = changes.revision;
              if (changes.final && !counted) {
                // S4: the rows are counted once, before the hold, never in the window. Read on both sides at the same
                // revision: the source's in the same turn as a batch that serves nothing, compared only while it is
                // still at the revision this round ended at. A difference there is a fault of the copy. One that
                // landed since is one more round. From here the rounds carry the load to the seal's revision, and
                // the seal, fenced on the last round's revision, is what proves the last batch.
                const at = await followed({ maxBytes: 0, counts: true });
                if (at.revision === chainRevision && at.counts) {
                  const loaded = unwrapReply(await to.moveCheck());
                  if (!countsAgree(at.counts, loaded.tables)) {
                    const diff = checkDiff({ ...loaded, tables: at.counts }, loaded);
                    throw new FacetMoveError(`the load does not match its source at revision ${chainRevision} (${diff}); the source still serves the scope`);
                  }
                  // The text it followed, by its census, here too: the window then reads none of it.
                  if (textFollowed && at.attachmentTextCensus && loaded.attachmentText) {
                    if (censusKey(at.attachmentTextCensus) !== censusKey(loaded.attachmentText)) {
                      throw new FacetMoveError(
                        `the load's attachment text does not match its source at revision ${chainRevision} (${censusKey(at.attachmentTextCensus)}→${censusKey(loaded.attachmentText)}); the source still serves the scope`,
                      );
                    }
                  } else censusInWindow = true;
                  counted = true;
                } else if (++windows >= FACET_MOVE_MAX_WINDOWS) {
                  throw new FallBackFrozen(`the source was written after every one of ${FACET_MOVE_MAX_WINDOWS} rounds that caught up with it`);
                }
              }
              if (changes.final && counted) {
                await holdCalls();
                caughtUp = (await from.loadMarker()).revision === chainRevision;
                if (!caughtUp && ++windows >= FACET_MOVE_MAX_WINDOWS) {
                  throw new FallBackFrozen(`the source was written after every one of ${FACET_MOVE_MAX_WINDOWS} rounds that caught up with it`);
                }
              }
              await boundary();
            };
            if (frozenWhy === null && !replaced) {
              // 4. The window, under the held calls: a write since the source was found caught up (a copy paused
              // there and continued) costs one more round, and so does one before it. So does a copy continued
              // caught up from progress that does not say it counted: the round counts first.
              if (caughtUp && (!counted || (await from.loadMarker()).revision !== chainRevision)) caughtUp = false;
              while (!caughtUp) await round();
              final = true;
              revision = chainRevision;
              for (;;) {
                const out = await loadStep();
                if (!out) break;
                if (out.done) {
                  loaded = true;
                  loadedAs = await to.loadMarker();
                  await boundary();
                  break;
                }
                loading++;
                await boundary();
              }
            }
          }
          // 1b. The scope's attachment text, which no dump carries, after the load and before the check:
          // the same scope beside the same bytes, so it moves as it is rather than being extracted again.
          // Read after the final batch, so a text write after any page moves the source's revision, and
          // the check copies again (or the fenced seal is refused). Each page is a boundary, as a load's
          // step is, and the target is held to the load from one page to the next.
          if (!replaced && loadedAs && !(text && 'done' in text)) {
            let after: string | null = text && 'after' in text ? text.after : null;
            let held: LoadMarker = loadedAs;
            for (;;) {
              const page: AttachmentTextPage = unwrapReply(await from.exportAttachmentTextPage(after, pageOpts));
              const took: { refused: 'changed' } | { taken: number; marker: LoadMarker } = unwrapReply(
                await to.takeAttachmentTextPage(page.rows, { first: text === undefined, expect: held, ...fenceOpts }),
              );
              if ('refused' in took) throw new CopyBehind('the target is no longer the load this copy committed');
              held = took.marker;
              loadedAs = held;
              text = page.next === null ? { done: true } : { after: page.next };
              await boundary();
              if (page.next === null) break;
              after = page.next;
            }
          }
        } catch (err) {
          if (isSealedRefusal(err)) sourceSealed = true;
          else if (err instanceof CopyBehind) behind = err.message;
          else if (err instanceof FallBackFrozen) fellBack = err.message;
          else if (err instanceof CaptureEnded) ended = err.message;
          // A continued copy whose capture idled out, whose stage is gone, or whose source changed its
          // schema while it was paused cannot go on: it copies again from the start.
          else if (resumed && !paused && errorCodeOf(err) === 'precondition_failed') behind = err instanceof Error ? err.message : String(err);
          else if (!(err instanceof SourceSealed)) {
            kept = !paused && input.keepOnError?.(err) === true;
            throw err;
          }
        } finally {
          // A paused copy keeps both for the run that continues it, and so does one an error the caller
          // can continue from stopped.
          // A capture that follows the rounds stays open through its final batch, so it is ended here either way.
          if (!paused && !kept) await settle(() => from.endDumpCapture(copyId));
          if (!loaded && !paused && !kept) await settle(() => to.discardStagedDump(stageId));
        }
        if (sourceSealed) {
          // The next attempt reads the tombstone: this move's own seal is answered, another's refused.
          lastReason = 'the source was sealed while it was copied';
          continue;
        }
        if (replaced) {
          copyAgain('the target changed since the attempt began (another move loaded it, or it took a write)');
          continue;
        }
        if (behind) {
          copyAgain(`the paused copy could not be continued (${behind})`);
          continue;
        }
        if (ended) {
          copyAgain(`${ended} (an erasure ran, it idled out, or a load replaced the store); the copy starts again`);
          continue;
        }
        if (fellBack) {
          // Once per try: `frozenWhy` is never cleared, and a frozen attempt throws no FallBackFrozen.
          frozenWhy = fellBack;
          copyAgain(`the copy falls back to the frozen load (${fellBack})`);
          continue;
        }

        // 2. Check. Following rounds, the facts alone (S4) where this run compared the counts before the hold, since a
        // count here would read every table under it. Anywhere else it counts, so no move seals without its counts
        // compared: the frozen load, as it always did, and a copy continued after its load from progress that does not
        // say it counted.
        // The text's census likewise, where the text was followed: compared with the counts, at the drained round.
        const factsOnly = frozenWhy === null && counted ? { counts: false, ...(textFollowed && !censusInWindow ? { textCensus: false } : {}) } : {};
        const a = unwrapReply(await from.moveCheck(factsOnly));
        const b = unwrapReply(await to.moveCheck(factsOnly));
        if (!checksAgree(a, b)) {
          // A write after the final batch is a reason to copy again; anything else is a fault.
          if (a.revision !== revision) {
            refusedBy(`a write landed after the final batch (${checkDiff(a, b)})`);
            continue;
          }
          // D-83: a peer cap seated since the load opened moves no row a round carries: the next copy takes it.
          if ((a.peerCap ?? null) !== (b.peerCap ?? null)) {
            copyAgain(`a peer cap was seated on the source after the load opened (${checkDiff(a, b)})`);
            continue;
          }
          // D-83: a mark as a copy moves no revision, so one since the copy read the source is a reason
          // to copy again too: the next copy carries the copy-origin row the target must hold.
          if ((a.markedCopy ?? false) !== (b.markedCopy ?? false)) {
            copyAgain(`the source was marked a copy after it was read (${checkDiff(a, b)})`);
            continue;
          }
          // D-88: so does a lifecycle delivered since the final batch: the next copy carries it.
          if (a.lifecycle !== undefined && b.lifecycle !== undefined && a.lifecycle !== b.lifecycle) {
            copyAgain(`a lifecycle was delivered to the source after it was read (${checkDiff(a, b)})`);
            continue;
          }
          throw new FacetMoveError(`the copy does not match its source (${checkDiff(a, b)}); the source still serves the scope`);
        }

        // The scope's unfinished work goes along before the seal, so a run that stops anywhere after it
        // leaves a target that knows what is still owed. What the source's own alarm does meanwhile moves
        // only its marks, and a handoff sent again from an older mark is one the broker already holds.
        const taken = await to.takeScopeWorkState(await from.scopeWorkState(), input.fence);
        if ('refused' in taken) throw new FacetMoveError(`${SUPERSEDED_TRANSITION_REFUSAL}`);

        // 3. Tombstone the source, fenced on what the copy read.
        const sealed = await from.wipeCarried(
          scopeId,
          loadStamp,
          // A rollback's tombstone names the load it hands the scope to, which the route back is held to.
          { to: sealedTo, at: new Date().toISOString(), ...(toClass === 'object' && loadedAs ? { loaded: { loadStamp: loadedAs.loadStamp, revision: loadedAs.revision } } : {}) },
          {
            expectRevision: revision,
            // D-83: and fenced on the copy mark the check read, which a mark changes without a revision.
            ...(a.markedCopy !== undefined ? { expectMarkedCopy: a.markedCopy } : {}),
            // D-88: and on the lifecycle it read, which a delivery changes without a revision.
            ...(a.lifecycle !== undefined ? { expectLifecycle: a.lifecycle } : {}),
            ...(input.sourceOpens !== undefined ? { expectOpens: input.sourceOpens } : {}),
            ...(input.fence !== undefined ? { transitionFence: input.fence } : {}),
          },
        ).catch((err: unknown) => {
          throw notThisMovesOf(err) ?? err;
        });
        if (sealed) {
          if (input.afterSeal) await input.afterSeal();
          sealedAs = { attempt, pages, batches, check: b, ...(frozenWhy !== null ? { frozen: frozenWhy } : {}) };
        } else {
          refusedBy('a write landed after the final batch (or a mark as a copy, or a lifecycle delivery), so the fenced tombstone was refused');
        }
      } finally {
        if (holdUntil > 0) await settle(() => from.releaseCalls?.(holdId));
      }
      if (sealedAs) {
        // A window's check counted nothing (S4): the answer's counts are the sealed target's, read once the hold is off.
        return sealedAs.check.uncounted ? { ...sealedAs, check: unwrapReply(await to.moveCheck()) } : sealedAs;
      }
    }
    throw new FacetMoveError(`the scope was not sealed after ${attempts} attempts (${lastReason}); the source still serves it`);
  }
}
