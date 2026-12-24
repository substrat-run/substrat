import { z } from 'zod';
import { eventType } from './events.js';
import { auditOperationId, instant, permissionKey, platformActorId, scopeId, tenantId, verticalSlug } from './ids.js';

/**
 * Peers (#1706): another vertical of the SAME tenant, calling this one's operations through the
 * platform — with no token, no pasted API key, no hostname and no outbound allowlist entry.
 *
 * The shape of the whole mechanism, so the pieces below read in place:
 *
 * - **The target declares who may call it** — `peers` in its module manifest (`peerSpec`): the
 *   calling vertical's slug, the operations it may invoke, and the keys it holds while doing so.
 *   The keys are seated at provisioning as `vertical:<slug>` tuples, exactly as a schedule's are
 *   as `system:<module>` ones, and are rendered in the vertical's PERMISSIONS.md — so widening
 *   what another app may do is a reviewed permission diff, like any other widening.
 * - **The platform says who is calling**, at a hop the caller cannot forge; the caller holds no
 *   credential that names it. On the pure host that hop is the local broker, in-process.
 * - **The caller is an actor of its own** on the spine: `{ vertical, scope }` (`verticalActor`).
 * - **Revocation is the next call.** A tenant's kill switch per (scope, peer) tombstones the
 *   peer's grants and blocks the seat (#1666's design, generalised), and a caller that is no
 *   longer a live primary instance in the tenant is refused by the platform before any door.
 */

/**
 * WHO is calling: the calling vertical's registry slug, and the instance (scope) that called.
 * The platform supplies it — never the request — and the target's door records `{ vertical,
 * scope }`.
 *
 * `tenantSlug` (#2252) is the directory's slug for the tenant the platform authenticated the
 * call in, with the same provenance as `vertical`: set by the router or the drain, never by
 * anything a vertical sends. The door reads it only to match a pinned `<tenantSlug>/<slug>`
 * caller against the bare slug its `peers` declares (`peerCallerAt`); it is never recorded.
 * Optional, and stripped by a door that predates it, which then matches exactly as before.
 */
export const verticalCaller = z.object({
  vertical: verticalSlug,
  scope: scopeId,
  tenantSlug: z.string().min(1).optional(),
  /**
   * D-96 (#3436): this call is a dependent asking the install whose call it is serving who a person
   * is. The router sets it, from the caller it verified and the install that caller is serving, never
   * from anything the dependent sends. The door admits such a call to the person contract's questions
   * this app offers and nothing more, with that offer's keys for this one call, and seats nothing.
   * Never on the wire inside a caller: the router sends it as a field of the strict invoke body, which a
   * door that predates it refuses whole, and the door sets it here. One read inside a caller would be
   * dropped by such a door, and the call judged by its `peers` entry instead.
   */
  asks: z.literal('person').optional(),
});
export type VerticalCaller = z.infer<typeof verticalCaller>;

/** The most operations one peer entry may allow, and the most keys it may hold. */
export const PEER_OPERATIONS_MAX = 64;
export const PEER_PERMISSIONS_MAX = 32;

const noDuplicates = <T>(items: readonly T[]): boolean => new Set(items).size === items.length;

/**
 * One declared peer — "vertical X, in this tenant, may invoke these operations holding these
 * keys" — as a module manifest's `peers` entry.
 *
 * - `operations` is the door's allowlist, refused BEFORE the handler (not a K-35 denial: no key
 *   was checked). It may be EMPTY: a receive-only peer, which holds keys (e.g. the read permission
 *   an exported event is gated by, #1705) and may call nothing.
 * - `permissions` is what `vertical:<slug>` holds on the scope while any of those operations runs,
 *   and it may NOT be empty: a peer entry that grants nothing declares nothing, and the right to
 *   receive is itself a key.
 *
 * Operation names are not checked against the module's own operations here: a vertical may allow
 * an engine operation it composes, and the host's registry is what knows every name. An unknown
 * name admits nothing (the door answers `not_found`, as for any caller), and `lint:permissions`
 * reports it.
 */
export const peerSpec = z
  .object({
    vertical: verticalSlug,
    operations: z
      .array(z.string().min(1))
      .max(PEER_OPERATIONS_MAX)
      .refine(noDuplicates, { message: 'a peer lists each operation at most once' }),
    permissions: z
      .array(permissionKey)
      .max(PEER_PERMISSIONS_MAX)
      .refine(noDuplicates, { message: 'a peer lists each permission at most once' }),
  })
  // A peer holds at least one key, except a NAME-ONLY entry (no operation, no key, D-89): it grants
  // nothing and admits no call, and only keeps the app's name here, so a caller pushed pinned to its
  // tenant (`<tenantSlug>/<slug>`) is still read as `<slug>`, the name its bound markers and its
  // switch-off were recorded under. An entry with operations and no key could only ever be refused.
  .refine((p) => p.permissions.length > 0 || p.operations.length === 0, {
    message:
      'a peer allowlisted for operations holds at least one key (a receive-only peer names the key its ' +
      'deliveries are gated by; a name-only entry names no operation and no key)',
    path: ['permissions'],
  });
export type PeerSpec = z.infer<typeof peerSpec>;

/**
 * One contract a module offers (app-contracts §6, build step 5), as a module manifest's `offers`
 * entry: the operations that serve its members and the keys they check. Where a `peers` entry names
 * the caller app, an offer names none: the caller is any install a tenant's admin has bound to this
 * one for `contract`, and the binding is what the door reads (`admitPeer`). It is the door's
 * allowlist for that caller and the keys `vertical:<caller>` may hold here, so PERMISSIONS.md renders
 * it, and a widened offer shows in the permission diff of the pull request that widens it.
 *
 * `contract` is held to the canonical `@<owner>/<name>@<major>` spelling by the module manifest.
 *
 * `events` is the exported event types that are members of the contract (D-89, row 14 step 2). A
 * read releases one of them to an install bound for the contract only when this list, which the
 * scope's running code declares, names it: the directory says which member a type is, but a marker
 * can outlive the offer, and the scope may not run the version the directory read. An offer that
 * serves events only names no operation, so it admits no call.
 *
 * `copied` is the event types that carry an offered entity on (K-75). The module manifest holds each to
 * the entity as its ordering key, so a receiver that asks for order gets one entity's events in order.
 */
export const offerSpec = z.object({
  contract: z.string().min(1),
  operations: z
    .array(z.string().min(1))
    .max(PEER_OPERATIONS_MAX)
    .refine(noDuplicates, { message: 'an offer lists each operation at most once' }),
  permissions: z
    .array(permissionKey)
    .max(PEER_PERMISSIONS_MAX)
    .refine(noDuplicates, { message: 'an offer lists each permission at most once' }),
  copied: z.array(eventType).min(1).optional(),
  events: z.array(eventType).min(1).optional(),
  /**
   * D-89 (row 14 step 3-3): per operation this offer serves, the output fields that are a person's
   * data, which a bound install whose use does not receive personal data is answered without.
   * `paged`: the answer is a page, and the fields are each entry's.
   */
  personal: z
    .array(z.object({ operation: z.string().min(1), fields: z.array(z.string().min(1)).min(1), paged: z.literal(true).optional() }).strict())
    .optional(),
}).refine((o) => o.operations.length > 0 || (o.events?.length ?? 0) > 0, {
  message: 'an offer entry names at least one operation or event',
  path: ['operations'],
}).refine((o) => (o.personal ?? []).every((p) => o.operations.includes(p.operation)), {
  message: 'an offer names personal fields only of an operation it serves',
  path: ['personal'],
});
export type OfferSpec = z.infer<typeof offerSpec>;

/** Whom a call through a use is made as (D-89 Q3): the app itself, or the person signed in to it. */
export const USE_ACTS_AS = ['app', 'person'] as const;

/**
 * One contract a module uses (D-89 Q3), as a module manifest's `uses` entry, derived from the model
 * by `usesDeclaredBy` with the defaults written out: whom a call through it is made as, and whether
 * the fields the offer marks as a person's data reach this app. PERMISSIONS.md renders every one, so
 * a use widened to act as the person, or to receive personal data, shows in the permission diff.
 * `contract` is held to the canonical spelling by the module manifest, as an offer's is.
 */
export const useSpec = z
  .object({
    contract: z.string().min(1),
    as: z.enum(USE_ACTS_AS),
    personalData: z.boolean(),
  })
  .strict();
export type UseSpec = z.infer<typeof useSpec>;

/** One instance of a vertical, as the directory resolves it for a tenant. */
export const verticalInstance = z.object({ tenantId, scopeId, vertical: verticalSlug });
export type VerticalInstance = z.infer<typeof verticalInstance>;

/**
 * "The instance of vertical Y in tenant T" (#1706), as the directory answers it — the same answer
 * everywhere it is asked (the control plane's directory, the pure host, the local broker), because
 * all of them apply `resolveVerticalInstanceFrom` from the kernel.
 *
 * Only a PRIMARY (neither a fork nor a preview), ACTIVE and parentless scope of that tenant is a
 * candidate (a child scope, K-64, is reached through its parent's door):
 * - `resolved` — exactly one, or, of several, the app's home scope in the tenant (K-64, #3625): the
 *   earliest live install, the one `homeScopeOf` names, with `among` saying how many there are.
 *   That is the rule, not a tie-break: what concerns the whole tenant within the app is the home
 *   scope's.
 * - `not-installed` — none. The tenant has not installed Y, or only a preview/fork of it, or its
 *   instance is suspended or archived. One answer, deliberately: which of those it is belongs to
 *   the tenant's console, not to another app's error message.
 * - `ambiguous` — several, and the home scope is not one of them (it is suspended). Refused rather
 *   than guessed: another install never stands in for the home scope. A binding that names the
 *   instance is what settles it (the auth-server pick's shape).
 */
export const verticalResolution = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('resolved'),
    instance: verticalInstance,
    /**
     * Present only when the home scope was chosen among several live installs: how many there are
     * (#3625). An event edge's ends and its replay lever take the home scope as a peer call does.
     */
    among: z.number().int().min(2).optional(),
    /**
     * D-96 (#3436): reached as the install whose call the caller is serving, which the caller may ask
     * the person contract's questions and nothing more, whatever install it is bound to.
     */
    via: z.literal('serving').optional(),
  }),
  z.object({ outcome: z.literal('not-installed'), tenantId, vertical: verticalSlug }),
  z.object({
    outcome: z.literal('ambiguous'),
    tenantId,
    vertical: verticalSlug,
    count: z.number().int().min(2),
  }),
]);
export type VerticalResolution = z.infer<typeof verticalResolution>;

/** A peer binding is an explicit choice by the tenant for one calling scope and target slug. */
export const peerBinding = z.object({
  tenantId,
  callerScopeId: scopeId,
  vertical: verticalSlug,
  targetScopeId: scopeId,
  invalidated: z.boolean(),
  /**
   * App contracts step 5: the contracts a contract binding was made for, sorted. Absent on a peer or
   * people binding, which admits by the target's `peers` declaration instead.
   */
  contracts: z.array(z.string().min(1)).optional(),
  /**
   * K-63: the tenant bound this install as the caller's people master, by the install's people step,
   * a person's pick on the peers panel, or the backfill. Absent on any other binding, and on a master's
   * binding written before the record existed. A router switched to enforce it
   * (`PEOPLE_MASTER_BINDING=enforce`) refuses a dependent's call to its master without it.
   */
  people: z.literal(true).optional(),
});
export type PeerBinding = z.infer<typeof peerBinding>;

/**
 * App contracts step 5b: one live contract binding to a target scope, as the platform's directory
 * reads it and a reconcile delivers it to the target's deployment — the caller install's scope, its
 * app, and the contracts it is bound for there. The target writes one bound marker per contract and
 * seats each one's offered keys for `vertical:<app>`; a marker the list no longer names is tombstoned.
 */
export const contractBindingTo = z.object({
  callerScopeId: scopeId,
  vertical: verticalSlug,
  /** The tenant's slug, by which the target reads a pinned caller's name as its `peers` spells it. */
  tenantSlug: z.string().min(1).optional(),
  contracts: z.array(z.string().min(1)).min(1),
  /**
   * D-89 (row 14 step 3-3): of `contracts`, those the caller's running version uses with personal data.
   * The target marks each beside its bound marker; an offered operation's personal fields reach a bound
   * caller only for a contract marked so. Absent from an older platform: none is.
   */
  personal: z.array(z.string().min(1)).optional(),
  /**
   * D-89 part C: of `contracts`, those the caller's running version uses as the person signed in to it
   * (`as: 'person'`). The target marks each beside its bound marker (`bound-person:`), and its offered
   * keys then reach the caller only on a person's call through it, never on the app's own. Absent from
   * an older platform: none is, and the install holds the keys as itself, as before.
   */
  person: z.array(z.string().min(1)).optional(),
});

/** What a target's deployment did with the delivered list: markers written new, markers tombstoned. */
export const contractBindingsApplied = z.object({
  bound: z.number().int().nonnegative(),
  unbound: z.number().int().nonnegative(),
});

/**
 * K-63, target §4: what an install's binding of a dependent to its master found or did.
 *
 * A dependent's master is always an app it calls (`substrat push` refuses a `people.master` its
 * `calls` does not name), so the person question rides the peer call, and the binding is the
 * dependent scope's `peerBinding` for the master's app: the router's peer resolution then asks
 * that one install, and a binding whose install goes away refuses (`bound-unavailable`) rather
 * than moving to another master's people.
 *
 * - `no-version`: the scope runs no version whose manifest can be read, so nothing is known.
 * - `no-master`: its running version declares no master. Nothing to bind.
 * - `bound`: the tenant's one live install of the master was bound (`changed: false` on a repeat).
 * - `kept`: the scope already holds a live binding for the master, the tenant's choice; untouched.
 * - `bound-unavailable`: it holds one whose install went away; untouched, the tenant chooses again.
 * - `not-installed` and `ambiguous`: no binding is written, and the tenant installs or chooses one.
 */
export const peopleMasterBinding = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('no-version') }),
  z.object({ outcome: z.literal('no-master') }),
  z.object({ outcome: z.literal('bound'), master: verticalSlug, targetScopeId: scopeId, changed: z.boolean() }),
  z.object({ outcome: z.literal('kept'), master: verticalSlug, targetScopeId: scopeId }),
  z.object({ outcome: z.literal('bound-unavailable'), master: verticalSlug, targetScopeId: scopeId }),
  z.object({ outcome: z.literal('not-installed'), master: verticalSlug }),
  z.object({ outcome: z.literal('ambiguous'), master: verticalSlug, candidates: z.array(scopeId).min(2) }),
]);
export type PeopleMasterBinding = z.infer<typeof peopleMasterBinding>;

/** A stale explicit choice refuses the call, even if another instance is now the only live one. */
export const peerInstanceResolution = z.discriminatedUnion('outcome', [
  ...verticalResolution.options,
  z.object({ outcome: z.literal('bound-unavailable'), tenantId, vertical: verticalSlug, targetScopeId: scopeId }),
]);
export type PeerInstanceResolution = z.infer<typeof peerInstanceResolution>;

/**
 * The per-(scope, peer) kill switch (#1706) — a tenant turning one calling vertical off on one
 * scope, and back on, WITHOUT a push. `HostAdmin.revokeFromPeer` / `restoreToPeer`, the mirror of
 * the schedule switch (#1666): OFF tombstones every grant `vertical:<slug>` holds on the scope and
 * makes an OFF marker live, so neither a check nor a provisioning seat can give the peer anything
 * back until `restoreToPeer`. `reason` lands in the admin log beside the actor.
 */
export const peerSwitch = z.object({
  vertical: verticalSlug,
  node: z.object({ tenantId, scopeId }),
  reason: z.string().trim().min(1).max(500),
});
export type PeerSwitch = z.infer<typeof peerSwitch>;

/**
 * What the far end of the peer switch did in the scope's own storage — `held: false` when the
 * scope holds neither a grant nor a marker for that peer (nothing was written). The same shape
 * as the schedule switch's outcome, because it is the same statement underneath.
 */
export const peerSwitchOutcome = z.object({
  held: z.boolean(),
  changed: z.boolean(),
  permissions: z.array(permissionKey),
  /** #2045: as `SystemSwitchOutcome.superseded` — a newer call on this peer had already landed. */
  superseded: z.literal(true).optional(),
  /** #2045: as `SystemSwitchOutcome.fenced`. */
  fenced: z.literal(true).optional(),
});
export type PeerSwitchOutcome = z.infer<typeof peerSwitchOutcome>;

/** What `revokeFromPeer` / `restoreToPeer` answer: the position the switch is now in. */
export const peerSwitchResult = z.object({
  operationId: auditOperationId,
  vertical: verticalSlug,
  calls: z.enum(['on', 'off']),
  changed: z.boolean(),
  /** The grants this call tombstoned (off) or restored (on), by permission key. */
  permissions: z.array(permissionKey),
  /** #2089: as `SystemSwitchResult.auditWarning`. */
  auditWarning: z.string().optional(),
});
export type PeerSwitchResult = z.infer<typeof peerSwitchResult>;

/**
 * One key of `ScopeHost.peerCovers`: does `vertical:<slug>` hold it at the scope node RIGHT NOW —
 * the checker's own answer, so a peer switched off holds nothing.
 */
export const peerCoverage = z.object({ permission: permissionKey, held: z.boolean() });
export type PeerCoverage = z.infer<typeof peerCoverage>;

/**
 * Where ONE peer stands on one scope (#1706) — the bare position, with no audit join: the
 * honest answer a vertical's own deployment can give, since it holds no admin log.
 *
 * - `on`: a live grant and no OFF marker — its calls are admitted.
 * - `off`: a live OFF marker. Every call is refused at the door until `restoreToPeer`.
 * - `ungranted`: a row for this peer exists but nothing of it is live — its grants were
 *   tombstoned by something other than the switch (a raw write, a reconcile that dropped it),
 *   or the scope predates the manifest version that declares it. Quiet, not an error.
 *
 * A peer the scope holds no row for at all is simply absent from the list. "Not installed in
 * this tenant" is a fact the DIRECTORY holds, not the scope's storage, and the surfaces that
 * show a tenant its peers join the two.
 */
export const peerGrantsEntry = z.object({
  vertical: verticalSlug,
  calls: z.enum(['on', 'off', 'ungranted']),
  /**
   * D-83: the keys the peer holds live on the scope, as the status bounds them. What a named
   * environment of the app may be seated with at most. Absent from a deployment built before it,
   * which a named environment reads as holding nothing.
   */
  held: z.array(z.string().min(1).max(200)).max(256).optional(),
});
export type PeerGrantsEntry = z.infer<typeof peerGrantsEntry>;

/**
 * The per-scope status read, as the control plane answers it: the position above, plus the
 * one thing only the platform can add — while a peer is off, WHO switched it off, when and
 * why, from the admin log's `revokeFromPeer` intent row still in force.
 */
// `held` is the deployment's answer to the platform alone (D-83): the tenant's status read names no keys.
export const peerGrantsStatusEntry = peerGrantsEntry.omit({ held: true }).extend({
  switchedOff: z
    .object({
      actor: platformActorId,
      reason: z.string(),
      at: instant,
    })
    .nullable(),
});
export type PeerGrantsStatusEntry = z.infer<typeof peerGrantsStatusEntry>;
