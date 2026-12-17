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

/** A move registered on a scope and not yet done: run by the scope's own wake (K-69). */
export const facetMoveRegistration = z.object({
  scopeId: z.string().min(1),
  requestedAt: z.string().min(1),
  /** Wakes that tried and did not finish. */
  attempts: z.number().int().nonnegative(),
  lastError: z.string().optional(),
  lastTriedAt: z.string().optional(),
});
export type FacetMoveRegistrationWire = z.infer<typeof facetMoveRegistration>;

/** Where one scope's move stands. */
export const facetMoveState = z.object({ class: scopeClass, registration: facetMoveRegistration.nullable() });
export type FacetMoveStateWire = z.infer<typeof facetMoveState>;

/**
 * A registration's answer. Refused, nothing is written: `switched-off` (the script does not run moves:
 * the switch is off or no supervisor class is bound), `moved` (a facet serves the scope already),
 * `not-provisioned` (the object holds no scope to move).
 */
export const facetMoveRequested = z.union([
  z.object({ registered: facetMoveRegistration }),
  z.object({ refused: z.enum(['switched-off', 'moved', 'not-provisioned']) }),
]);
export type FacetMoveRequested = z.infer<typeof facetMoveRequested>;

/**
 * A withdrawal's answer: whether a registration was there to withdraw, and the class serving the scope
 * now. Refused `in-flight` while a move or a rollback holds the scope: that run may still route it.
 */
export const facetMoveWithdrawn = z.union([
  z.object({ withdrawn: z.boolean(), class: scopeClass }),
  z.object({ refused: z.literal('in-flight') }),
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

/** The most tenants one wave names, and the most scopes it acts on in one request. */
export const FACET_MOVE_WAVE_TENANTS_MAX = 20;
export const FACET_MOVE_WAVE_SCOPES_MAX = 100;
/** The most scopes one progress page asks: each is a call to its deployment. */
export const FACET_MOVE_PROGRESS_PAGE_MAX = 50;

/**
 * A wave (broker RFC §6.6: test tenants, a few customers, then waves): one app's primary scopes in the
 * tenants it names, each asked the same thing. `request` registers a move on each; `withdraw` withdraws
 * each move not yet run (a paused or stopped wave); `rollback` rolls each moved scope back, one at a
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
  class: scopeClass.optional(),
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
 * `retrying` (a wake tried and did not finish; it tries again after a backoff), `supervised` (a facet
 * serves it), `unreachable` (its deployment did not answer, or answered that it cannot move scopes).
 */
export const facetMoveStanding = z.enum(['object', 'registered', 'retrying', 'supervised', 'unreachable']);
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
    }),
  ),
  /** The cursor for the next page, null on the last. */
  nextCursor: z.string().nullable(),
});
export type FacetMoveProgress = z.infer<typeof facetMoveProgress>;
