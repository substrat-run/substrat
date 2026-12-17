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
