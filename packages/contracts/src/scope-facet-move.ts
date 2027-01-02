import { z } from 'zod';

// Track B, the move of an existing scope into a facet (broker RFC §6.6, scope-facets.md §6): the
// vocabulary the control plane and a deployed app's door share to register a move on one scope, read
// where it stands, withdraw it before it runs, and roll a moved scope back. The move itself is the
// scope's (`scope-facet-move.ts` in `@substrat-run/adapter-cloudflare`); the door (vertical-host) and
// the control plane depend on nothing else in common.

/**
 * The switch, on an app's script: exactly `on` lets a scope's own wake run a move registered on it,
 * where the script binds the supervisor class beside the object form. The uploader writes it, never
 * the app: it is in the platform's `SUBSTRAT_` namespace, which no pushed bundle may declare.
 */
export const SCOPE_FACET_MOVE_VAR = 'SUBSTRAT_SCOPE_FACET_MOVE';

/** The binding an app that runs both scope classes names the supervisor's class by, beside `SCOPE`. */
export const SCOPE_SUPERVISED_BINDING = 'SCOPE_SUPERVISED';

/** Which class serves a scope: its own object, or a facet behind the supervisor. */
export const scopeClass = z.enum(['object', 'supervised']);
export type ScopeClassName = z.infer<typeof scopeClass>;

/**
 * What a scope's standing names: the class that serves it, or `none` where the class asked holds nothing of it
 * (the supervisor class, asked as the scope class), or `plugin` for the scope of a plugin inside its host app
 * (#3535), which has one form and never moves. A name and never a yes or no, so a later one can be added: a
 * reader that does not know it refuses the answer rather than reading it as one it knows.
 */
export const scopeStandingClass = z.enum([...scopeClass.options, 'none', 'plugin']);
export type ScopeStandingClass = z.infer<typeof scopeStandingClass>;

/** A move registered on a scope and not yet done: run by the scope's own wake (K-69). */
export const facetMoveRegistration = z.object({
  scopeId: z.string().min(1),
  requestedAt: z.string().min(1),
  /** Wakes that tried and did not finish. */
  attempts: z.number().int().nonnegative(),
  lastError: z.string().optional(),
  lastTriedAt: z.string().optional(),
  /** Failed tries that copied at least one page; a move stops by itself after three. */
  copiedTries: z.number().int().nonnegative().optional(),
  /**
   * The move stopped by itself and no wake tries it again: `too-large` (its target would not fit one
   * object), `tries` (it failed as many tries that copied as it may). The scope is served by its own
   * object, whole, with no copy left in the facet. `detail` says what a person can do: ask again (which
   * starts the count afresh), in a quiet hour for a busy scope, or withdraw it. `rows` and `bytes` are
   * the scope's when it stopped.
   */
  stopped: z
    .object({
      at: z.string(),
      reason: z.enum(['too-large', 'tries']),
      detail: z.string(),
      rows: z.number().int().nonnegative(),
      bytes: z.number().nonnegative(),
    })
    .optional(),
});
export type FacetMoveRegistrationWire = z.infer<typeof facetMoveRegistration>;

/**
 * How far a move under way has come, read from what the move keeps anyway: nothing is written to say it.
 * `phase`: `waiting` (registered: before its first wake, or between two tries), `copying` (pages, then the
 * change batches since, read from the scope), `loading` (the target takes the copy in steps, then the
 * attachment text), `checking` (loaded: the count check and the seal are next, in one run, with no boundary
 * between them), `sealed` (past the seal, the point of no return: the route moves next), and `unknown` (a
 * phase a later adapter names, which this reader does not know). `run`: `running` (a wake holds the scope's
 * transition claim now; after a reset it reads so until the claim's lease lapses), `held` (a rollback holds
 * the claim, and the move waits for it), `idle` (no claim is held: between two wakes). `try` is the try
 * under way or next (the failed ones plus one), `copy` the copy within it (it copies again from the start
 * when a write lands after its final batch). `pages`, `batches` and `loadSteps` count what this copy did; no
 * total is kept. `sourceReadAt` is when the copy last read the scope (a page or a batch; the load reads it
 * not), `lastEventAt` when the scope last emitted an event. A write of an app's usually emits one, but module
 * SQL can write without one, so a recent `lastEventAt` is a sign of writing and its silence no proof of
 * quiet. Absent when the move has stopped or no move is registered.
 *
 * Read leniently, because the state read stands in front of every rollback a control plane runs: a phase
 * or a `run` it does not know reads as `unknown` or is left out, and a progress of another shape is left
 * out, while the rest of the answer stands. A later adapter adds a phase without failing an older reader.
 */
export const facetMoveRunProgress = z.object({
  phase: z.enum(['waiting', 'copying', 'loading', 'checking', 'sealed', 'unknown']).catch('unknown'),
  run: z.enum(['running', 'held', 'idle']).optional().catch(undefined),
  try: z.number().int().positive(),
  copy: z.number().int().positive().optional(),
  pages: z.number().int().nonnegative().optional(),
  batches: z.number().int().nonnegative().optional(),
  loadSteps: z.number().int().nonnegative().optional(),
  sourceReadAt: z.string().optional(),
  lastEventAt: z.string().optional(),
});
export type FacetMoveRunProgress = z.infer<typeof facetMoveRunProgress>;

/**
 * The `conflict` reason a rollback answers when the facet is sealed toward the scope's object form and the
 * route did not move back: the scope is served by neither until a person acts (`routeBack` says why).
 */
export const FACET_ROUTE_REFUSED = 'facet_route_refused';

/**
 * A facet sealed toward the scope's object form whose route has not moved back, and why the object form
 * refuses it: `no-rows`, `loading` or `other-load`, with the state in words. Read live, never stored.
 */
export const facetRouteBackHeld = z.object({ refused: z.string().min(1), state: z.string() });
export type FacetRouteBackHeld = z.infer<typeof facetRouteBackHeld>;

/**
 * The last time the scope's own wake moved its route, and to which class. A move or rollback by the platform's
 * call is in the admin log instead, and clears it. Absent means not known (an older adapter, or no wake has
 * moved the route since the platform's call last did), never that no wake moved it.
 */
export const facetRouteByWake = z.object({ to: scopeClass, at: z.string(), by: z.literal('wake') });
export type FacetRouteByWake = z.infer<typeof facetRouteByWake>;

/**
 * A rollback registered on a moved scope and run by the scope's own wakes, for one that does not fit one
 * platform call: a move's registration, read the same way. Its `stopped` is always `tries`, and the facet
 * goes on serving the scope, whole, with no copy left in its own object. One whose scope was moved to another
 * script, or is on its way back from one, or came back since it was asked for, stops at its first try, `tries` too, since an older reader knows no other reason: its `detail` says so.
 */
export const facetRollbackRegistration = facetMoveRegistration;
export type FacetRollbackRegistrationWire = z.infer<typeof facetRollbackRegistration>;

/**
 * Where a rollback by the scope's own wakes stands. `progress` reads as a move's does (`facetMoveRunProgress`),
 * counted from the facet into the scope's own object: `running` while a wake holds the scope, `held` while
 * another transition does, `sealed` once the facet is sealed and only the route is left. It carries neither
 * `sourceReadAt` nor `lastEventAt`, which the facet holds and this read does not ask for. Absent once stopped.
 */
export const facetRollbackState = z.object({
  registration: facetRollbackRegistration,
  progress: facetMoveRunProgress.optional().catch(undefined),
});
export type FacetRollbackStateWire = z.infer<typeof facetRollbackState>;

/** Where one scope's move stands, and how far a move under way has come (absent from an older adapter). */
export const facetMoveState = z.object({
  class: scopeStandingClass,
  registration: facetMoveRegistration.nullable(),
  progress: facetMoveRunProgress.optional().catch(undefined),
  /** A rollback's route that the object form refuses after the facet's seal. Absent means no refusal is known
   *  (an older adapter, or a facet that did not answer the read), never that the route is not held. */
  routeBack: facetRouteBackHeld.optional().catch(undefined),
  /** The route's last move by the scope's own wake (`facetRouteByWake`). */
  lastWakeRoute: facetRouteByWake.optional().catch(undefined),
  /**
   * The rollback by the scope's own wakes: null when none is registered. Absent means the deployment does not
   * say, which is how one built before that door answers, so the control plane asks it for none.
   */
  rollback: facetRollbackState.nullable().optional().catch(undefined),
  /**
   * Where a copy of the scope that serves nothing is marked and not yet wiped: in its `facet`, left by a move that
   * failed or was withdrawn, or in its own `object`, left by a rollback. Null when none is marked. Absent means the
   * deployment does not say (an older adapter, or the supervisor class asked alone), never that there is none.
   */
  keptCopy: z.enum(['facet', 'object']).nullable().optional().catch(undefined),
});
export type FacetMoveStateWire = z.infer<typeof facetMoveState>;

/**
 * A registration's answer. Refused, nothing is written: `switched-off` (the script does not run moves:
 * the switch is off or no supervisor class is bound), `moved` (a facet serves the scope already),
 * `not-provisioned` (the object holds no scope to move), `too-large` (its target would not fit one
 * object; `detail` says by how much). A move that stopped by itself is registered afresh.
 */
export const facetMoveRequested = z.union([
  z.object({ registered: facetMoveRegistration }),
  z.object({ refused: z.enum(['switched-off', 'moved', 'not-provisioned']) }),
  z.object({ refused: z.literal('too-large'), detail: z.string() }),
]);
export type FacetMoveRequested = z.infer<typeof facetMoveRequested>;

/**
 * A withdrawal's answer: whether a registration was there to withdraw, and the class serving the scope
 * now. A move's seal is its point of no return: before it a withdrawal wins, and the scope stays where it
 * was, even with the move under way. Refused `sealed` from the seal on, while that move is still
 * registered: it finishes, and a rollback is the way back. Once it has finished nothing is registered, and
 * the answer is `withdrawn: false` with the class `supervised`. Refused `in-flight` while a rollback runs, or a move holds the scope with nothing
 * registered on it to withdraw.
 */
export const facetMoveWithdrawn = z.union([
  z.object({ withdrawn: z.boolean(), class: scopeClass }),
  z.object({ refused: z.enum(['in-flight', 'sealed']) }),
]);
export type FacetMoveWithdrawn = z.infer<typeof facetMoveWithdrawn>;

/** A rollback's answer: the scope's own object serves it again, after what the copy moved. */
export const facetRolledBack = z.object({
  class: z.literal('object'),
  attempt: z.number().int().nonnegative(),
  pages: z.number().int().nonnegative(),
  batches: z.number().int().nonnegative(),
});
export type FacetRolledBack = z.infer<typeof facetRolledBack>;

/**
 * Every rewind hold a deployment keeps (#1819): a scope's module, or its peer (`vertical:<slug>`), switched
 * off and held so across a rewind. They live in one object of the class behind `SCOPE`, so the platform
 * reads them before it binds another class there. Not one scope's: the whole deployment's, read live.
 * `class` is the class of the object that answered. It knows nothing of the other class's holds, so once
 * `SCOPE` binds another class an empty list from that one never says that none stand.
 */
export const switchHolds = z.object({ class: scopeClass, holds: z.array(z.object({ scopeId: z.string().min(1), moduleId: z.string().min(1) })) });
export type SwitchHolds = z.infer<typeof switchHolds>;

/**
 * What a request for a rollback by the scope's own wakes answers. Registered already, it is answered as it
 * stands; one that stopped by itself is registered afresh. Refused, nothing is written: `not-moved` (no facet
 * serves the scope, or its move has not finished), `no-class` (the script binds no supervisor class, so it
 * cannot read the facet).
 */
export const facetRollbackRequested = z.union([
  z.object({ registered: facetRollbackRegistration }),
  z.object({ refused: z.enum(['not-moved', 'no-class']) }),
]);
export type FacetRollbackRequested = z.infer<typeof facetRollbackRequested>;

/**
 * What withdrawing one answers: whether a rollback was there to withdraw. Before the facet's seal a withdrawal
 * wins, with a wake under way, and the facet goes on serving the scope. Refused `sealed` from the seal on (the
 * rollback finishes), and `held` while another transition holds the scope.
 */
export const facetRollbackWithdrawn = z.union([
  z.object({ withdrawn: z.boolean() }),
  z.object({ refused: z.enum(['sealed', 'held']) }),
]);
export type FacetRollbackWithdrawn = z.infer<typeof facetRollbackWithdrawn>;

/** The most tenants one wave names, and the most scopes it acts on in one request. */
export const FACET_MOVE_WAVE_TENANTS_MAX = 20;
export const FACET_MOVE_WAVE_SCOPES_MAX = 100;
/** The most scopes one progress page asks: each is a call to its deployment. */
export const FACET_MOVE_PROGRESS_PAGE_MAX = 50;

/**
 * A wave (broker RFC §6.6: test tenants, a few customers, then waves): one app's primary scopes in the
 * tenants it names, each asked the same thing. `request` registers a move on each; `withdraw` withdraws
 * each move before its seal, under way included (a paused or stopped wave); `rollback` rolls each moved scope back, one at a
 * time, while the request waits (an aborted wave). A wave is the selection itself: nothing records it,
 * so a pause or an abort names the same tenants again.
 */
export const facetMoveWaveInput = z
  .object({
    vertical: z.string().min(1),
    tenantIds: z.array(z.string().min(1)).min(1).max(FACET_MOVE_WAVE_TENANTS_MAX),
    action: z.enum(['request', 'withdraw', 'rollback']),
  })
  .strict();
export type FacetMoveWaveInput = z.infer<typeof facetMoveWaveInput>;

/** What one scope of a wave answered: the outcome the admin log keeps, and the class serving it after. */
export const facetMoveWaveScope = z.object({
  tenantId: z.string(),
  scopeId: z.string(),
  outcome: z.string(),
  class: scopeStandingClass.optional(),
});
export type FacetMoveWaveScope = z.infer<typeof facetMoveWaveScope>;

export const facetMoveWaveAnswer = z.object({
  action: z.enum(['request', 'withdraw', 'rollback']),
  scopes: z.array(facetMoveWaveScope),
  /** How many scopes answered each outcome. */
  counts: z.record(z.string(), z.number().int().nonnegative()),
});
export type FacetMoveWaveAnswer = z.infer<typeof facetMoveWaveAnswer>;

/**
 * Progress over one app's primary scopes, a page at a time (no walk over every tenant: the page is
 * what is asked, on demand). Optionally narrowed to a wave's tenants. The query of a GET.
 */
export const facetMoveProgressQuery = z
  .object({
    vertical: z.string().min(1),
    tenantIds: z.array(z.string().min(1)).min(1).max(FACET_MOVE_WAVE_TENANTS_MAX).optional(),
    cursor: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(FACET_MOVE_PROGRESS_PAGE_MAX).default(FACET_MOVE_PROGRESS_PAGE_MAX),
  })
  .strict();
export type FacetMoveProgressQuery = z.infer<typeof facetMoveProgressQuery>;

/**
 * Where a scope stands: `object` (nothing registered), `registered` (a move waits for the scope's wake),
 * `retrying` (a wake tried and did not finish; it tries again after a backoff), `stopped` (the move
 * stopped by itself and waits for a person: asked again or withdrawn), `supervised` (a facet serves it),
 * `unreachable` (its deployment did not answer, answered that it cannot move scopes, or holds nothing of it).
 */
export const facetMoveStanding = z.enum(['object', 'registered', 'retrying', 'stopped', 'supervised', 'unreachable']);
export type FacetMoveStanding = z.infer<typeof facetMoveStanding>;

export const facetMoveProgress = z.object({
  counts: z.record(facetMoveStanding, z.number().int().nonnegative()),
  scopes: z.array(
    z.object({
      tenantId: z.string(),
      scopeId: z.string(),
      standing: facetMoveStanding,
      attempts: z.number().int().nonnegative().optional(),
      lastError: z.string().optional(),
      /** A stopped move's reason, what a person can do, and the scope's rows when it stopped. */
      stopped: z.object({ reason: z.enum(['too-large', 'tries']), detail: z.string(), rows: z.number().int().nonnegative() }).optional(),
      /** On a `supervised` scope: a rollback by its own wakes, its failed tries, and why it stopped if it did. */
      rollback: z.object({ attempts: z.number().int().nonnegative(), lastError: z.string().optional(), stopped: z.string().optional() }).optional(),
    }),
  ),
  /** The cursor for the next page, null on the last. */
  nextCursor: z.string().nullable(),
});
export type FacetMoveProgress = z.infer<typeof facetMoveProgress>;

/**
 * Why a change to what serves an app is refused while some of its scopes live in facets (Track B): a
 * version whose bundle does not export the supervisor class (`SUPERVISED_SCOPE_CLASS`) cannot serve a
 * scope a facet holds. Nothing deletes the class or its storage (a served class is never taken back),
 * but the scope would stop answering. The control plane refuses, before anything is uploaded, bound or
 * copied, every door that would make such a version serve a scope recorded as supervised, moving into a
 * facet or rolling back out of one, and one whose standing it could not read. There is no override.
 */
export const FACET_SCOPES_NEED_CLASS_REASON = 'facet_scopes_need_class';

/** What the refusal counts: scopes in (or moving into or out of) a facet, and scopes whose standing could not be read. */
export interface FacetScopesStanding {
  inFacets: number;
  unread: number;
}

const installs = (n: number) => `${n} install${n === 1 ? '' : 's'}`;

/**
 * The refusal's text, the same for the terminal, the dashboard and the API. Null when nothing is
 * refused. The wording names no app and no tenant: a confined caller may be told the counts only.
 */
export function facetScopesWithoutClassRefusal(standing: FacetScopesStanding): string | null {
  const { inFacets, unread } = standing;
  if (inFacets <= 0 && unread <= 0) return null;
  const lead = 'A version without the class cannot serve scopes that live in facets (the class is SupervisedScopeDO)';
  if (inFacets > 0) {
    const one = inFacets === 1;
    return (
      `${lead}: ${installs(inFacets)} of this app ${one ? 'lives' : 'live'} in a facet or ${one ? 'is' : 'are'} moving into or out of one` +
      (unread > 0 ? `, and where ${installs(unread)} more ${unread === 1 ? 'stands' : 'stand'} could not be read` : '') +
      `. Nothing was moved or changed. Push a version whose package.json keeps substrat.entry.scopes (or substrat.handWrittenEntry.scopes): "new-supervised" (that declaration is the class) and promote it; ` +
      `moving ${one ? 'it' : 'them'} back out of ${one ? 'its facet' : 'their facets'} is done by platform staff.`
    );
  }
  return (
    `${lead}, and whether ${installs(unread)} of this app ${unread === 1 ? 'lives' : 'live'} in one could not be read: ` +
    `the platform could not tell where ${unread === 1 ? 'it stands' : 'they stand'}, so it refuses rather than guess. Nothing was moved or changed. ` +
    'Try again once it can be read, or push a version whose package.json keeps substrat.entry.scopes (or substrat.handWrittenEntry.scopes): "new-supervised" (that declaration is the class) and promote it.'
  );
}

/**
 * Why a version that runs every scope in a facet, and ships no object form beside it, is not served onto a
 * script that still holds scopes in the object form (Track B). Its scope class opens the storage those scopes
 * wrote and refuses every call there, so nothing would be lost and every such install would be down. The
 * control plane refuses it before anything is uploaded or moved. There is no override.
 */
export const OBJECT_SCOPES_LEFT_REASON = 'object_scopes_left';

/** What the refusal counts on the script the version would replace. */
export interface ObjectScopesLeft {
  /** Scopes it serves in the object form. */
  installs: number;
  /** Scopes served elsewhere by now, whose copy it still keeps in the object form. */
  copies: number;
  /** Scopes of the app that may be there, since the directory places them on no script; `all` when none could be listed. */
  unread: number | 'all';
  /** Whether the version has the object form could not be read. */
  versionUnread?: boolean;
}

/** The refusal's text, the same everywhere. Null when nothing is refused. It names no app and no tenant, as its counterpart above. */
export function objectScopesLeftRefusal({ installs: left, copies, unread, versionUnread }: ObjectScopesLeft): string | null {
  if (left <= 0 && copies <= 0 && unread === 0) return null;
  const counted = [
    ...(left > 0 ? [`${installs(left)} of this app`] : []),
    ...(copies > 0 ? [`${copies} kept cop${copies === 1 ? 'y' : 'ies'} of installs served elsewhere`] : []),
  ].join(' and ');
  const lead = versionUnread
    ? 'Whether this version can serve scopes in the object form could not be read, so the platform refuses rather than guess'
    : 'This version runs every scope in a facet and cannot serve one in the object form';
  const said = [
    ...(counted ? [`${counted} ${left + copies === 1 ? 'is' : 'are'} still in the object form on the script it would replace`] : []),
    ...(unread === 'all'
      ? ['how many installs of this app are still in the object form could not be read, so the platform refuses rather than guess']
      : unread > 0 ? [`where ${installs(unread)} of this app ${unread === 1 ? 'keeps its' : 'keep their'} data could not be read`] : []),
  ].join(', and ');
  return (
    `${lead}: ${said}. Nothing was moved or changed. Push a version whose package.json declares substrat.entry.scopes: "new-supervised" and promote it, ` +
    'and keep that declaration, also once every install is in a facet: platform staff move the installs, and then turn the script to facets alone, which takes no push. ' +
    'A version that runs every scope in a facet is for an app that started as one, or for the first version of a new major.'
  );
}

/**
 * Why a version that serves delivery brokers in their facet alone, as the platform's own host does, is not served onto
 * a script where one is still an object (scope-facets.md §9): such a broker would refuse every
 * call and its deliveries would stand still. Refused before anything is uploaded or moved, with no override.
 */
export const OBJECT_BROKERS_LEFT_REASON = 'object_brokers_left';

/** What that refusal counts: brokers still in the object form, or on their way between the two, and those that did not say. */
export interface ObjectBrokersLeft {
  /** The version: on the platform's host, the app's own with the broker's facet and no object form, or one whose forms could not be read. */
  version: 'host' | 'facets' | 'unread';
  left: number;
  /** `all` when the teams whose brokers they are could not be listed. */
  unread: number | 'all';
  /** Scopes of the app the directory places on no script: their team's broker may be there. */
  unplaced: number;
}

/** Its text, the same everywhere. Null when nothing is refused. It names no app and no tenant. */
export function objectBrokersLeftRefusal({ version, left, unread, unplaced }: ObjectBrokersLeft): string | null {
  if (left <= 0 && unread === 0 && unplaced === 0) return null;
  const brokers = (n: number) => `${n} delivery broker${n === 1 ? '' : 's'}`;
  const said = [
    ...(left > 0 ? [`${brokers(left)} of this app ${left === 1 ? 'is' : 'are'} still in the object form, or being moved`] : []),
    ...(unread === 'all' ? ['which delivery brokers this app has could not be read'] : unread > 0 ? [`the form of ${brokers(unread)} could not be read`] : []),
    ...(unplaced > 0 ? [`where ${installs(unplaced)} of this app ${unplaced === 1 ? 'keeps its' : 'keep their'} data could not be read`] : []),
  ].join(', and ');
  const lead = {
    host: "This version runs on the platform's host, which serves delivery brokers in their facet alone",
    facets: 'This version serves delivery brokers in their facet alone',
    unread: 'Whether this version can serve a delivery broker in the object form could not be read, so the platform refuses rather than guess',
  }[version];
  return (
    `${lead}: ${said}. Nothing was moved or changed. The version that runs now goes on serving them. ` +
    (version === 'host'
      ? 'Push a version without substrat.entry.platformHost, and keep to that until platform staff say the app can go onto the host: they move its delivery brokers into their facet first.'
      : 'Push a version whose package.json declares substrat.entry.scopes: "new-supervised" and keep that declaration: it goes on serving them, and platform staff move them into their facet.')
  );
}
