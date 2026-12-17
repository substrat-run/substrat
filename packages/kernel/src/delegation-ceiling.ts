/**
 * A person's call made through another app (#3161): the delegated scope as a per-call CEILING.
 *
 * A delegated token names the person (`sub`), the app acting for them (`act`), and the keys that
 * app may use for them (`scope`). The scope is never a grant. The call may do what the person
 * holds AND what was delegated, nothing more, so every decision the call makes is the person's
 * own decision with the keys outside the scope refused.
 *
 * It is the allow-side twin of `withheldKeysFor` (#119), the per-call DENY set, and it reaches the
 * same places: each adapter's `decide` (so `ctx.check`, entity checks, `ctx.grant`/`ctx.revoke`'s
 * re-check, the kernel verbs, the guards and the host's own pre-handler checks, all of which ask
 * through it) and the grant-scoped read behind a filtered list. A refusal looks exactly like a
 * check the person fails, and counts as a check (#2387) the same way.
 */
import {
  roleKey,
  substratError,
  verticalCaller,
  type Coverage,
  type DelegationStamp,
  type PermissionKey,
  type VerticalCaller,
} from '@substrat-run/contracts';
import type { Holdings } from './permission-checker.js';

/** `getScope`'s `delegation` (#3161): who is acting for the person, and the keys they may use. */
export interface ScopeDelegation {
  /** The app acting for the person, as its issuer names it (a client id). For the record. */
  readonly actor: string;
  /**
   * The keys delegated to `actor`: a ceiling over what the person holds. Empty admits nothing,
   * unless `ownKeys` says the ceiling is the person's own holdings.
   */
  readonly scope: readonly string[];
  /**
   * The grant named the person's OWN keys (#3360, `OWN_KEYS` in contracts): no ceiling beyond
   * what the person holds, so the call decides exactly as the person would. `scope` is then empty,
   * so code that predates this field reads it as a ceiling admitting nothing. Only the MCP
   * channel carries it, where a tool with no single leading key stays refused to every delegation.
   */
  readonly ownKeys?: true;
  /**
   * The MCP client the person was using at the actor, when the call came through the person
   * exchange (#3360). For the record (`delegationStamp.client`) and the host's client policy;
   * it decides nothing here.
   */
  readonly client?: string;
  /**
   * The calling vertical, when the person's call arrives as a PEER call: the scope admits it as
   * its peer door admits that peer (`admitPeer`: declared in `peers`, switched on), on every
   * invoke, inside the scope's serialized task, so the operator's peer switch stops it as it stops
   * the peer acting as itself. No operation allowlist applies: the ceiling governs what it may do.
   */
  readonly via?: VerticalCaller;
  /**
   * The call may only read (D-96): an app that takes a call for a person from an app its owner may
   * not know lets it read as them and never write. The host holds it to what the operation DID, not
   * to a declaration: one that changed a row is refused and rolled back ({@link assertDelegatedRead}).
   * A host that honours it says so on the stub (`ScopeStub.readOnly`).
   */
  readonly readOnly?: true;
  /**
   * D-96 (#3436): this scope's roles the person holds for THIS call, as the app that called answered
   * about them, mapped onto this app's own role keys. They are not seated: the call passes a check
   * their keys cover as a seated role would, still under the ceiling and the read-only hold, and the
   * next call holds only what it carries itself. Only a peer call (`via`) carries them.
   */
  readonly roles?: readonly string[];
  /**
   * D-89 (row 14): keys delegated not to the calling app by name but to whichever install a tenant
   * bound here for a contract (a `delegations` entry naming `contract`). They are not in `scope`: the
   * scope host adds a contract's keys to the ceiling only once it has admitted the call (`via`) and
   * found a live bound marker for that contract naming the calling install, in the same task
   * (`delegationThroughBindings`). A host that does not know the field leaves them out, so it fails
   * closed. Only a peer call (`via`) carries them.
   */
  readonly bound?: readonly { readonly contract: string; readonly keys: readonly string[] }[];
}

const refused = (path: string, message: string) =>
  substratError('validation_failed', `delegation: ${message}`, { errors: [{ path, message }] });

/**
 * The delegation a door handed `getScope`, checked at the boundary and copied, so a caller that
 * later mutates its own array cannot widen a stub it already holds. Undefined when none was
 * given. A malformed one is refused, never ignored: an ignored ceiling is an uncapped call.
 */
export function parseScopeDelegation(value: unknown): ScopeDelegation | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw refused('delegation', 'expected { actor, scope }');
  }
  const { actor, scope, via, ownKeys, client, readOnly, roles, bound } = value as {
    bound?: unknown;
    actor?: unknown;
    scope?: unknown;
    via?: unknown;
    ownKeys?: unknown;
    client?: unknown;
    readOnly?: unknown;
    roles?: unknown;
  };
  if (typeof actor !== 'string' || actor.length === 0) throw refused('delegation.actor', 'expected a non-empty string');
  if (!Array.isArray(scope) || !scope.every((k): k is string => typeof k === 'string')) {
    throw refused('delegation.scope', 'expected an array of strings');
  }
  if (ownKeys !== undefined && ownKeys !== true) throw refused('delegation.ownKeys', 'expected true or absent');
  // The person's own keys name no list: a list beside it would say two things about one ceiling.
  if (ownKeys === true && scope.length > 0) throw refused('delegation.scope', 'expected no keys beside ownKeys');
  if (client !== undefined && (typeof client !== 'string' || client.length === 0)) {
    throw refused('delegation.client', 'expected a non-empty string or absent');
  }
  // A peer call (`via`) never carries the person's own keys: the peer door has no per-tool gate.
  if (ownKeys === true && via !== undefined) throw refused('delegation.ownKeys', 'a peer call carries a key list');
  if (readOnly !== undefined && readOnly !== true) throw refused('delegation.readOnly', 'expected true or absent');
  if (roles !== undefined) {
    if (!Array.isArray(roles) || !roles.every((r): r is string => typeof r === 'string' && roleKey.safeParse(r).success)) {
      throw refused('delegation.roles', 'expected an array of role keys');
    }
    // A role answered about a person comes with a call another app made for them, and only then.
    if (via === undefined) throw refused('delegation.roles', 'only a peer call carries roles');
  }
  let boundEntries: { contract: string; keys: readonly string[] }[] | undefined;
  if (bound !== undefined) {
    const ok = Array.isArray(bound) && bound.every((b): b is { contract: string; keys: string[] } =>
      typeof b === 'object' && b !== null && typeof (b as { contract?: unknown }).contract === 'string' &&
      ((b as { contract: string }).contract).length > 0 && Array.isArray((b as { keys?: unknown }).keys) &&
      ((b as { keys: unknown[] }).keys).every((k) => typeof k === 'string'));
    if (!ok) throw refused('delegation.bound', 'expected an array of { contract, keys }');
    // A binding is a peer call's: the host reads the calling install's markers, which only `via` names.
    if (via === undefined) throw refused('delegation.bound', 'only a peer call carries keys delegated through a binding');
    if (ownKeys === true) throw refused('delegation.bound', 'expected no keys beside ownKeys');
    boundEntries = (bound as { contract: string; keys: string[] }[]).map((b) => Object.freeze({ contract: b.contract, keys: Object.freeze([...b.keys]) }));
  }
  const base = {
    actor,
    scope: Object.freeze([...scope]),
    ...(ownKeys === true ? { ownKeys: true as const } : {}),
    ...(typeof client === 'string' ? { client } : {}),
    ...(readOnly === true ? { readOnly: true as const } : {}),
    ...(Array.isArray(roles) ? { roles: Object.freeze([...new Set(roles as string[])]) } : {}),
    ...(boundEntries !== undefined && boundEntries.length > 0 ? { bound: Object.freeze(boundEntries) } : {}),
  };
  if (via === undefined) return Object.freeze(base);
  const caller = verticalCaller.safeParse(via);
  if (!caller.success) throw refused('delegation.via', 'expected { vertical, scope }');
  return Object.freeze({ ...base, via: Object.freeze(caller.data) });
}

/**
 * What a delegated call records on every event and denial it writes (#3176): the app that acted
 * for the person, and only that. See `delegationStamp` for why the scope is not kept.
 */
export function delegationStampOf(delegation: ScopeDelegation): DelegationStamp {
  return delegation.client === undefined ? { actor: delegation.actor } : { actor: delegation.actor, client: delegation.client };
}

/**
 * Refuse a call that may only read (`ScopeDelegation.readOnly`) and changed `rows` rows. Both hosts
 * ask it after the handler, inside its transaction, so the refusal takes the write back with it. It
 * reads the connection's own count, which an emit, a grant, a link and a platform request move as a
 * table write does (`survivingChanges`: not a row undone in `ctx.atomic`, nor a list walk's own place).
 */
export function assertDelegatedRead(operation: string, rows: number): void {
  if (rows === 0) return;
  throw substratError('forbidden', `'${operation}' changes data, and an app calling for a person may only read here`);
}

/**
 * The ceiling a delegation puts on a call, or undefined for none: a person acting directly, or a
 * delegation of the person's own keys (#3360), which the person's holdings already bound.
 */
export function delegationCeilingOf(delegation: ScopeDelegation | undefined): ReadonlySet<string> | undefined {
  return delegation && delegation.ownKeys !== true ? new Set(delegation.scope) : undefined;
}

/** Is `permission` above the call's ceiling? Never, for a call with none. */
export function outsideCeiling(ceiling: ReadonlySet<string> | undefined, permission: string): boolean {
  return ceiling !== undefined && !ceiling.has(permission);
}

/**
 * `ctx.canAssign`'s bound under a ceiling: a role carrying a key outside it is not the caller's to
 * hand on, whatever the person holds. The keys above the ceiling join what the coverage lacks.
 */
export function capCoverage(
  coverage: Coverage,
  permissions: readonly PermissionKey[],
  ceiling: ReadonlySet<string> | undefined,
): Coverage {
  if (ceiling === undefined) return coverage;
  const missing = new Set<PermissionKey>(coverage.covered ? [] : coverage.missing);
  for (const p of permissions) if (!ceiling.has(p)) missing.add(p);
  return missing.size === 0
    ? coverage
    : { covered: false, missing: [...missing] as [PermissionKey, ...PermissionKey[]] };
}

/**
 * Every key a person could pass a check for in a scope (#3360): what they hold at the node, roles
 * and orgs expanded, and each key they hold on at least one entity, since an entity-narrowed grant
 * passes `ctx.check(key, thatEntity)`. Capped by a delegation's ceiling, as every check the call
 * makes is. Sorted and deduplicated.
 *
 * A READ for presentation (which tools to list), never a decision: a check can still refuse a key
 * listed here (on an entity the grant does not reach, or for a guard it never consults).
 */
export function heldKeysOf(holdings: Holdings, ceiling: ReadonlySet<string> | undefined): PermissionKey[] {
  const keys = new Set<PermissionKey>([...holdings.permissions, ...holdings.narrowed.map((n) => n.permission)]);
  return [...keys].filter((k) => !outsideCeiling(ceiling, k)).sort();
}
