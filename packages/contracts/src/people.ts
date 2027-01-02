import { z } from 'zod';
import { scopeId, tenantId, verticalSlug } from './ids.js';

/**
 * PEOPLE shared between two apps of one tenant: the person contract.
 *
 * One app of a tenant owns the people (the MASTER): who exists, whether they are let in, and
 * which base roles they hold. Another app (a DEPENDENT, a plugin of the first) signs people in
 * at the same issuer and has no invitations of its own. When someone it has not seen signs in,
 * it asks the master who they are, by a peer call, and keeps the answer for a bounded time.
 *
 * This module is that question and its answer. The master implements one operation taking
 * {@link personResolveInput} and returning {@link personResolveOutput}, and allowlists the
 * dependent as a peer for it; `@substrat-run/vertical-auth/people` is the dependent's half.
 *
 * The answer is the AUTHORISATION half of a person and nothing else: an id, a status and role
 * keys. It carries no name and no address (K-63).
 *
 * A person's name is a second question of the same contract, which a master may answer and a
 * dependent may ask: {@link personProfileInput} → {@link personProfileOutput}. Its answer is not
 * the dependent's to keep. The PLATFORM keeps it, beside the login copies in the tenant's identity
 * directory, and erases it with them when the master erases the person (K-63's profile copy).
 */
export const IDENTITY_PERSON_CONTRACT = 'identity.person@1';

/**
 * Who is signing in at the dependent. `sub` and `issuer` are the login; `verifiedEmail` is the
 * address the issuer verified for it, or null. A master matches on whichever it records: one
 * that keeps each person's logins matches on (`issuer`, `sub`), and one that records the
 * verified address a person joined with matches on that, the proof a member invite is admitted
 * on (K-61). The address is the caller's own, sent to the app that already holds it.
 */
export const personResolveInput = z.object({
  issuer: z.string().min(1).nullable(),
  sub: z.string().min(1),
  verifiedEmail: z.string().min(1).nullable(),
});
export type PersonResolveInput = z.infer<typeof personResolveInput>;

/**
 * Whether the master lets the person in. Only `active` is admitted by a dependent; `invited`
 * has not arrived at the master yet, and `blocked` is refused everywhere.
 */
export const personStatus = z.enum(['invited', 'active', 'blocked']);
export type PersonStatus = z.infer<typeof personStatus>;

/**
 * The person as the master knows them, or null for a login it has nobody for. `id` is the
 * master's id for the person and becomes their principal in the dependent's scope. `roles` are
 * the MASTER's role keys, for the dependent to map onto its own; an empty list is a person
 * who is known and holds nothing there.
 */
export const personResolveOutput = z.object({
  person: z
    .object({
      id: z.string().min(1),
      status: personStatus,
      roles: z.array(z.string().min(1)),
    })
    .nullable(),
});
export type PersonResolveOutput = z.infer<typeof personResolveOutput>;

/**
 * The profile question (K-63): what the master calls a person it already answered for. `id` is the
 * master's id for the person, as {@link personResolveOutput} gave it. Asked only about a person the
 * master let in, after their authorisation answer, so a master that does not answer it shuts
 * nobody out.
 */
export const personProfileInput = z.object({ id: z.string().min(1) });
export type PersonProfileInput = z.infer<typeof personProfileInput>;

/**
 * A person's profile as the master gives it (K-63): their name, and the address the master holds
 * for them when it gives one. Both are personal data, so neither is kept in a dependent's own
 * tables: the platform keeps them, module code reads them (`ctx.personProfile`) and never writes
 * them, and an erasure at the master removes them.
 *
 * `email` is optional so a master that answers only a name stays on the contract, and a door from
 * before the address keeps reading a newer master's answer (it drops the field).
 */
export const personProfile = z.object({
  name: z.string().min(1),
  email: z.string().min(1).optional(),
});
export type PersonProfile = z.infer<typeof personProfile>;

/**
 * The master's answer to the profile question: the person's profile, or null when it has none for
 * them (or nobody by that id).
 */
export const personProfileOutput = z.object({
  profile: personProfile.nullable(),
});
export type PersonProfileOutput = z.infer<typeof personProfileOutput>;

/**
 * How long a dependent keeps the master's answer, at most (K-63): 300 seconds. It is also the
 * revocation bound, so it is a ceiling and the default at once. A dependency may ask for less, at
 * the cost of more calls to the master, and never for more: `substrat push` refuses a declaration
 * above it, and the door clamps whatever its host wiring passes to it.
 */
export const PEOPLE_TTL_SECONDS = 300;

/**
 * The time a door keeps an answer for, given what its wiring asked for: the ask, never above
 * {@link PEOPLE_TTL_SECONDS}. Nothing asked is the ceiling. A value that is not a number is
 * the ceiling too, and one below zero is zero (ask the master every time): either way the bound
 * holds, which is the only thing this decides.
 */
export function keptPeopleSeconds(requested: number | undefined): number {
  if (requested === undefined || Number.isNaN(requested)) return PEOPLE_TTL_SECONDS;
  return Math.min(Math.max(requested, 0), PEOPLE_TTL_SECONDS);
}

/**
 * A dependent's declaration of where its people come from (K-63), package.json `substrat.people`,
 * carried on the deploy manifest so `substrat push` and the control plane read it. `master` is the
 * app it asks, which its `substrat.calls` must name, since asking is a peer call. `ttlSeconds` is
 * how long it keeps an answer: at most {@link PEOPLE_TTL_SECONDS}, and absent means that.
 *
 * Target architecture: the one dependency of target §3 replaces this declaration, with `calls`
 * and the rest; it is the declaration the person contract needs until then.
 */
export const peopleDeclaration = z
  .object({
    master: verticalSlug,
    ttlSeconds: z
      .number()
      .int()
      .nonnegative()
      .max(PEOPLE_TTL_SECONDS, {
        message: `an answer from the master is kept at most ${PEOPLE_TTL_SECONDS} seconds (K-63): a dependency may shorten it and never lengthen it`,
      })
      .optional(),
  })
  .strict();
export type PeopleDeclaration = z.infer<typeof peopleDeclaration>;

/**
 * What a dependent's door removed when the master erased a person (K-63): how many of their login
 * rows (each holding an issuer's `sub`, with its binding to the principal) and whether a seat row
 * (the roles seated for them). Counts, never the subs: the answer lands on an erasure's receipt.
 * Zero and zero is a dependent that held nothing of theirs, or a re-run. `profiles` is whether the
 * platform's copy of their name went with them; absent is a door from before the profile copy.
 */
export const personErasure = z.object({
  logins: z.number().int().nonnegative(),
  seats: z.number().int().nonnegative(),
  profiles: z.number().int().nonnegative().optional(),
});
export type PersonErasure = z.infer<typeof personErasure>;

/** What the platform asks a dependent's door to erase: one person, in one of its scopes. */
export const personErasureRequest = z
  .object({ tenantId, scopeId, principal: z.string().min(1) })
  .strict();
export type PersonErasureRequest = z.infer<typeof personErasureRequest>;

/**
 * The most logins an app's door answers for one person in one scope (K-67). Each is one store actor
 * per actor key the platform holds, and a store erasure names at most 64.
 */
export const PERSON_LOGINS_MAX = 16;

/** What the platform asks an app's door for at an erasure (K-67): the logins one person signs in with, in one scope. */
export const personLoginsRequest = personErasureRequest;
export type PersonLoginsRequest = PersonErasureRequest;

/**
 * The door's answer (K-67): the `sub` of each login its identity directory binds to the person in the
 * scope, at most {@link PERSON_LOGINS_MAX}. Read, never removed. The platform turns each into the
 * store actor the router signed for it, at the issuer it records for the scope, and keeps none of them.
 */
export const personLogins = z
  .object({ subs: z.array(z.string().min(1).max(1024)).max(PERSON_LOGINS_MAX) })
  .strict();
export type PersonLogins = z.infer<typeof personLogins>;

/**
 * One dependent on an erasure's receipt (K-63): the scope of an app that takes its people from the
 * erased person's master, and what became of the person there.
 *
 * - `erased`: the dependent's door answered, with what it removed.
 * - `outstanding`: it did not, this time. It is kept and retried until it answers, and is never
 *   reported as erased before it has. `attempts` counts the tries so far, and `error` is the last
 *   one's reason, in the platform's words.
 */
/**
 * K-63: every round of a dependent's own data in the erasure the line belongs to, summed over the app's receipts since
 * that erasure began: its first try at the master, which can come well before its receipt when that try failed and the
 * dependents were run meanwhile, or the app's first door line since the person's previous receipt at the master, where
 * that is older (a first try that stopped before it left a record; the app's own data is erased only after its door's
 * line). Where the status has no master receipt, since the newest door row. The line's own counts are the newest round's;
 * these are all of them. Only receipts are summed: a try that failed before its receipt left no counts, and an erasure of
 * the person asked at the app's scope directly in that time is a receipt there too, and counted. A door line names the
 * tenant, not the master, so one written for the person from another of the tenant's scopes moves the start too.
 * Present only when there was more than one round and the record was read back to the start.
 */
export const ownDataAllRounds = z.object({
  rounds: z.number().int().min(2),
  eventsRedacted: z.number().int().nonnegative(),
  rowsErased: z.number().int().nonnegative(),
  alsoErased: z.number().int().nonnegative(),
});
export type OwnDataAllRounds = z.infer<typeof ownDataAllRounds>;

/**
 * K-63: what the rounds of a dependent's own data that already landed erased, while the line is still owed (an app with
 * no people door is erased at once, and its line stays owed for the round after its door first answers). Summed over the
 * app's receipts since the erasure began, as `ownDataAllRounds`. Absent when no round has landed yet.
 */
export const ownDataErasedSoFar = z.object({
  rounds: z.number().int().min(1),
  eventsRedacted: z.number().int().nonnegative(),
  rowsErased: z.number().int().nonnegative(),
  alsoErased: z.number().int().nonnegative(),
});
export type OwnDataErasedSoFar = z.infer<typeof ownDataErasedSoFar>;

/**
 * What became of the dependent app's OWN data about the person (K-63): the rows its running version
 * declares as the person's, its event payloads, its stores, its subject key and tombstone — the same
 * erasure the master's scope had, run at the dependent's scope after its door answered.
 *
 * - `erased`: it ran, and the version declares an erasure (an entity naming the person, or a hook).
 * - `nothing-declared`: it ran, and the version declares no erasure of its own: the event payloads,
 *   the key and the tombstone were written, and no row of the app's own tables was looked at. Never
 *   reported as `erased`.
 *   Both carry `note`, the same words the master's status carries beside `done`, read from the app's own receipt, so
 *   a line that reads done also says what was kept in that app's scope.
 * - `owed`: not yet, for `reason`, of `kind` (the app runs no people door, the door has not answered, or the erasure
 *   did not land). The platform keeps it and tries again until it lands; it blocks no other app's erasure.
 *
 * Absent: not reached, as for an erasure made before dependents' own data was.
 */
export const dependentOwnData = z.discriminatedUnion('outcome', [
  z.object({
    outcome: z.literal('erased'),
    eventsRedacted: z.number().int().nonnegative(),
    /** Rows of the app's own tables blanked or deleted, its hooks' included. Zero on a re-run. */
    rowsErased: z.number().int().nonnegative(),
    keyDestroyed: z.boolean(),
    /** Scope store records, platform intents and job runs erased under the person's id. Absent when none, and on a line from before it. */
    alsoErased: z.number().int().positive().optional(),
    /**
     * `shredStatusNoteOf` over the app's own receipt: what done covers in the app's scope, that some records are kept
     * there, and why its file events were not counted when they were not. Absent on a line written before it.
     */
    note: z.string().optional(),
    /** The counts above are the newest round's; this is every round's, and any erasure asked at the app directly since (`ownDataAllRounds`). */
    allRounds: ownDataAllRounds.optional(),
  }),
  z.object({
    outcome: z.literal('nothing-declared'),
    eventsRedacted: z.number().int().nonnegative(),
    keyDestroyed: z.boolean(),
    /** As on `erased`. */
    alsoErased: z.number().int().positive().optional(),
    /** As on `erased`. */
    note: z.string().optional(),
    /** As on `erased`. */
    allRounds: ownDataAllRounds.optional(),
  }),
  z.object({
    outcome: z.literal('owed'),
    reason: z.string(),
    /**
     * Why it is owed: `door-missing` (the app's version runs no people door: the data is erased at once and once more
     * after a kept sign-in has run out, and stays owed for the round after a door first answers), `door-down` (the door
     * did not answer, which passes; the data waits for it), `erasure` (the door answered; the erasure did not land).
     * Absent on an answer from before it.
     */
    kind: z.enum(['door-missing', 'door-down', 'erasure']).optional(),
    /** The rounds that landed so far, as numbers (`ownDataErasedSoFar`); the reason may say them in words too. */
    erasedSoFar: ownDataErasedSoFar.optional(),
  }),
  /**
   * An app further down the chain (one with `via`) whose door knew no login and no seat under the person's id, and whose
   * own erasure found nothing under it either. The app it takes its people from may have given the person an id of its
   * own, which an erasure under this id cannot reach, so the receipt does not say erased: `reason` says so.
   */
  z.object({
    outcome: z.literal('not-found'),
    reason: z.string(),
  }),
]);
export type DependentOwnData = z.infer<typeof dependentOwnData>;

/**
 * K-63: an app the erasure did not reach because the link to it ran through the past: an uninstalled install's last
 * version, or every version of an app whose running one cannot be read, named this chain's app, while a live install of
 * the same app now names a different one; or an uninstalled install's last version is gone, so whose people it took is
 * not known. Named on the receipt so the walk leaves nothing out in silence.
 */
export const dependentNotReached = z.object({
  vertical: verticalSlug,
  scopeId,
  /** The app it takes its people from, which only such a link connects to the chain. */
  via: verticalSlug,
  reason: z.string().min(1),
});
export type DependentNotReached = z.infer<typeof dependentNotReached>;

export const dependentErasure = z.discriminatedUnion('outcome', [
  z.object({
    vertical: verticalSlug,
    scopeId,
    /**
     * The app it takes its people from, when that is not the app the person was erased at: an app further down the chain
     * (`people.master` followed to its end). Absent for an app that takes them from the erased app itself.
     */
    via: verticalSlug.optional(),
    outcome: z.literal('erased'),
    logins: z.number().int().nonnegative(),
    seats: z.number().int().nonnegative(),
    /** The profile copies removed with them; absent when the dependent's door did not say. */
    profiles: z.number().int().nonnegative().optional(),
    attempts: z.number().int().positive(),
    ownData: dependentOwnData.optional(),
  }),
  z.object({
    vertical: verticalSlug,
    scopeId,
    /**
     * The app it takes its people from, when that is not the app the person was erased at: an app further down the chain
     * (`people.master` followed to its end). Absent for an app that takes them from the erased app itself.
     */
    via: verticalSlug.optional(),
    outcome: z.literal('outstanding'),
    attempts: z.number().int().positive(),
    error: z.string(),
    ownData: dependentOwnData.optional(),
  }),
]);
export type DependentErasure = z.infer<typeof dependentErasure>;

/** One erasure still owed to a dependent, as the platform's ledger keeps it until the door answers. */
export const owedDependentErasure = z.object({
  tenantId,
  subjectId: z.string().min(1),
  vertical: verticalSlug,
  scopeId,
  /** Tries so far. Zero is one held before the master's erasure ran and not asked yet. */
  attempts: z.number().int().nonnegative(),
  /** When it is next asked about, as the ledger holds it: what a claim compares (K-69). Absent from an older host. */
  nextAt: z.string().optional(),
});
export type OwedDependentErasure = z.infer<typeof owedDependentErasure>;
