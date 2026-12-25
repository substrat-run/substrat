/**
 * The LOCAL peer broker (#1706) — the pure host's stand-in for the platform hop that says which
 * vertical is calling. DEV AND TEST ONLY, and built so it cannot be anything else:
 *
 * - It is an in-process object, not an endpoint. Nothing reaches it over a network; code reaches
 *   it only by importing it, and it takes the pure host (`SqliteScopeHost`, better-sqlite3) as its
 *   input — which no Workers bundle can carry.
 * - It is exported from its own subpath, `@substrat-run/adapter-sqlite/vertical-broker`, whose
 *   `workerd` / `worker` / `browser` conditions resolve to nothing, so a worker build that imports
 *   it fails to resolve rather than shipping it.
 * - `node tools/boundary-lint.mjs` (R9) refuses the import anywhere but a test or a node harness
 *   (`server.ts`, `seed.ts`, `dev.ts`, `scripts/`), so a `worker.ts` or module code that names it
 *   is red before it builds.
 *
 * **What asserts the caller here.** The harness that wires the broker: it builds one client per
 * calling scope with `clientFor`, and that client can only ever speak as that scope. In a dev
 * process the harness IS the whole trust domain — the same stance as `@substrat-run/dev-issuer`'s
 * `/dev/token`. What the broker keeps identical to production is everything else: the caller must
 * be a live, primary instance of its vertical in the tenant, the target is resolved by the
 * kernel's one rule (`resolvePeerInstanceFrom`: same tenant, primary, active, bound or exactly one), and the
 * call goes through the target's peer door (`getVerticalScope`), whose admission and checks are
 * the ones a hosted call meets. On the hosted path the router plays this part, from facts the
 * calling deployment cannot influence.
 *
 * **What it deliberately cannot do.** Name a tenant (the target is searched in the caller's own
 * tenant only), name a principal (there is no parameter for one: a peer acts as itself), or reach
 * a preview (never resolved as a target, and refused as a caller).
 *
 * **A call made for a person (#3161).** `onBehalf` carries a delegated token, which is still not
 * the caller naming anyone: the TARGET's harness verifies it (`delegated`, its person contract's
 * door), and only a token it admits makes the call run as that person, with the token's `scope`
 * as the ceiling. The calling vertical still passes the target's peer admission (declared in its
 * `peers`, switched on), with no operation allowlist, so the peer switch stops it too. A refusal
 * tells the caller only that it was refused, as the hosted door does; the reason goes to a log line
 * without the token, which is never logged or echoed in an error.
 */
import {
  contractBindingFor,
  contractTargetOf,
  namedScopeRefusedMessage,
  PEER_CLIENT_OPERATION,
  peerCommandRefusedMessage,
  peerOnBehalf,
  platformActorId,
  scopeId as scopeIdOf,
  substratError,
  tenantId as tenantIdOf,
  verticalSlug,
  type PeerClientAnswer,
  type PlatformActorId,
  type PrincipalId,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { isPrimaryScope, resolveNamedPeerScopeFrom, resolvePeerInstanceFrom, type InvokeOptions } from '@substrat-run/kernel';
import type { SqliteScopeHost } from './index.js';

/** The platform actor the broker reads the directory as — the platform, on the pure host. */
export const LOCAL_BROKER_ACTOR: PlatformActorId = platformActorId.parse('01JZ00000000000000PEERBRKR');

/** A calling scope, as the harness that owns it names it. */
export interface LocalVerticalCallerRef {
  /** The calling vertical's registry slug — a key of the broker's host map. */
  vertical: string;
  tenantId: TenantId;
  scopeId: ScopeId;
}

/** `invoke`'s options: the target scope's own, and the person a call may be made for (#3161). */
export interface LocalVerticalInvokeOptions extends InvokeOptions {
  /** A delegated token for the target, as `peerCallRequest.onBehalf` carries it. */
  onBehalf?: { token: string };
  /** The scope of the target the call means, as `peerCallRequest.scopeId` (D-96): that scope or a refusal. */
  scopeId?: ScopeId;
}

/** What a calling harness holds: calls out as ONE scope of ONE vertical, and nothing else. */
export interface LocalVerticalClient {
  /**
   * Invoke `operation` on the instance of vertical `target` in the caller's tenant, as the
   * caller. `target` may name a contract instead (D-89, `@<owner>/<name>@<major>`): the call then
   * reaches the install this caller is bound to for it (`setBinding` with that contract), and
   * `operation` names a member of the contract, run as the operation the target offers it through
   * (its `offers` hook); a contract bound to nothing, or a member it does not offer, is `not_found`. Throws `forbidden` when the caller is not a live primary instance or the target's
   * door refuses it, `not_found` when the target is not installed in the tenant, `conflict`
   * when the tenant runs more than one instance without a choice, or a choice is unavailable.
   *
   * With `onBehalf`, as the person the token names instead (#3161): `forbidden` when the target
   * takes no delegated calls, its door does not admit the token, or the caller does not pass its
   * peer admission; `unavailable` when that door could not ask the app it takes its people from.
   */
  invoke<O = unknown>(target: string, operation: string, input?: unknown, options?: LocalVerticalInvokeOptions): Promise<O>;
}

/**
 * What the target's harness answers for a call made for a person: its person contract's door, or,
 * in an app that owns its people, its own directory (D-96). `readOnly`: the call may only read, as
 * the hosted door holds a call into an app that owns its people.
 */
export type LocalDelegatedAnswer =
  /** `roles` (D-96): the target's roles the person holds for this one call, seated nowhere. */
  /** `bound` (D-89, row 14): keys delegated through a contract, which the scope host counts only for a bound install. */
  | { admitted: true; principal: PrincipalId; scope: string[]; actor: string; readOnly?: true; roles?: string[]; bound?: { contract: string; keys: string[] }[] }
  | { admitted: false; reason: string };

/** Per target vertical: what the platform layer in front of its scopes answers (#3161). */
export interface LocalVerticalTargetHooks {
  /** The target's OIDC client, the answer to `PEER_CLIENT_OPERATION`. Absent answers null. */
  clientId?: string;
  /**
   * D-89: the contracts the target offers, as its model emits them (`model.json`'s `offers`): what a
   * call naming a contract maps its member through. Absent: the target offers no member to such a call.
   */
  offers?: Readonly<Record<string, { readonly operations?: Readonly<Record<string, { readonly operation: string }>> }>>;
  /** Who a call carrying `onBehalf` is made for. Absent: the target takes no delegated calls. */
  delegated?: (call: {
    token: string;
    caller: LocalVerticalCallerRef;
    target: { tenantId: TenantId; scopeId: ScopeId };
  }) => Promise<LocalDelegatedAnswer>;
}

/**
 * One call made as the calling app (D-90), as the broker reports it to `onAppCall`: the fields the
 * hosted door writes on its line (`peerCaller`, `peerQuery`, `peerQueued`). `query` is whether the
 * target declares the operation a query, undefined for one it does not bind.
 */
export interface LocalAppCall {
  caller: string;
  target: string;
  operation: string;
  query: boolean | undefined;
  queued: boolean;
}

/** How the broker holds and reports a call made as the calling app (D-90). */
export interface LocalVerticalBrokerOptions {
  /**
   * D-90: hold a synchronous call made as the calling app to the target's declared queries, as the
   * router's `PEER_CALLS_QUERY_ONLY` and `substrat serve --peer-query-only` do. A call made for a
   * person and a queued call are never held. Off by default, so a harness answers as before.
   */
  holdToQueries?: boolean;
  /**
   * D-90's read on the pure host: told of every call made as the calling app, held or not, before
   * the target runs it, so a harness can see which calls the hold would refuse before turning it on.
   */
  onAppCall?: (call: LocalAppCall) => void;
}

export interface LocalVerticalBroker {
  /** A client that speaks as `from` — the harness's own scope, and only that. */
  clientFor(from: LocalVerticalCallerRef): LocalVerticalClient;
  /**
   * Harness-owned choice across the caller and target hosts' separate directories.
   * Choices are in memory and disappear when this broker is recreated or the process restarts.
   * `contracts` records the contracts the binding was made for (D-89), as the directory's row does:
   * absent keeps what the choice already records, and a cleared choice takes them with it.
   */
  setBinding(from: LocalVerticalCallerRef, target: string, targetScopeId: ScopeId | null, contracts?: readonly string[]): Promise<void>;
  /**
   * D-90: the platform placing ONE call from `from`'s queue, as the drain does on the hosted path with
   * its signed envelope. Such a call may write, so the hold never refuses it, and the read counts it
   * queued. The platform's alone: an app's own client cannot say a call is queued.
   */
  placeQueued<O = unknown>(
    from: LocalVerticalCallerRef,
    target: string,
    operation: string,
    input?: unknown,
    options?: Omit<LocalVerticalInvokeOptions, 'onBehalf' | 'queued'>,
  ): Promise<O>;
}

/**
 * The caller of a local peer call or relay, re-read from ITS host's directory: a live, primary
 * instance of the vertical it says it is, in the tenant it says, of a live tenant. Suspended,
 * archived, forked, preview — all refused `forbidden`, before any target is looked up. The one
 * copy of the gate the local peer broker and the local relay router share (the router's gates 3
 * and 4 on the hosted path).
 */
export async function assertLiveCaller(callerHost: SqliteScopeHost | undefined, caller: LocalVerticalCallerRef): Promise<void> {
  const record = await callerHost?.admin.getScopeRecord(LOCAL_BROKER_ACTOR, caller.tenantId, caller.scopeId);
  if (!record || record.vertical !== caller.vertical) {
    throw substratError(
      'forbidden',
      `scope ${caller.scopeId} is not an instance of '${caller.vertical}' in this tenant — a peer ` +
        'call is made by a live instance of the calling app',
    );
  }
  const tenant = await callerHost!.admin.getTenant(LOCAL_BROKER_ACTOR, caller.tenantId);
  if (tenant?.status !== 'active' || record.status !== 'active' || !isPrimaryScope(record)) {
    throw substratError(
      'forbidden',
      `scope ${caller.scopeId} of '${caller.vertical}' may not call other apps: it is ` +
        (tenant?.status !== 'active' ? `in a ${tenant?.status ?? 'missing'} tenant` : record.status !== 'active' ? `${record.status}` : 'a preview or a fork') +
        ' — only a live primary instance acts as its app',
    );
  }
}

/**
 * Stand two (or more) verticals side by side on the pure host, each on its own `SqliteScopeHost`
 * — one vertical's code per host, as one script per vertical in production — keyed by registry
 * slug. Each host holds its own directory, so the tenant a test or dev harness provisions must be
 * created on every host that serves one of its instances.
 */
export function createLocalVerticalBroker(
  hosts: Readonly<Record<string, SqliteScopeHost>>,
  /** Keyed by the target's registry slug, as `hosts` is. */
  targets: Readonly<Record<string, LocalVerticalTargetHooks>> = {},
  brokerOptions: LocalVerticalBrokerOptions = {},
): LocalVerticalBroker {
  const hostOf = (vertical: string): SqliteScopeHost | undefined =>
    Object.prototype.hasOwnProperty.call(hosts, vertical) ? hosts[vertical] : undefined;
  const hooksOf = (vertical: string): LocalVerticalTargetHooks | undefined =>
    Object.prototype.hasOwnProperty.call(targets, vertical) ? targets[vertical] : undefined;
  // The broker is one in-process harness spanning hosts; no individual host directory has
  // both endpoints. Production's directory keeps this row durably instead.
  const bindings = new Map<string, { targetScopeId: ScopeId; invalidated: boolean; archiveRevision: string | null; contracts: readonly string[] }>();
  /** D-89: the binding `from`'s call naming `contract` goes through, by the rule the directory applies (`contractBindingFor`). */
  const contractBindingOf = (from: LocalVerticalCallerRef, contract: string) =>
    contractBindingFor(
      [...bindings].flatMap(([key, choice]) => {
        const [tenant, scope, app] = JSON.parse(key) as [string, string, string];
        return tenant === from.tenantId && scope === from.scopeId
          ? [{ vertical: app, targetScopeId: choice.targetScopeId, contracts: choice.contracts, invalidated: choice.invalidated }]
          : [];
      }),
      contract,
    );
  const bindingKey = (from: LocalVerticalCallerRef, target: string) =>
    JSON.stringify([from.tenantId, from.scopeId, target]);
  const archiveRevision = async (host: SqliteScopeHost, tenantId: TenantId, scopeId: ScopeId) =>
    (await host.admin.auditLog(LOCAL_BROKER_ACTOR, {
      tenantId, scopeId, action: ['archiveScope', 'reapScope', 'deleteSnapshot'], order: 'desc', limit: 1,
    }))[0]?.id ?? null;

  // `placed`: the platform placing a call from the caller's queue (D-90), never the app's own client,
  // which has no way to say it: a `queued` it passes is dropped, so its call is held and read as made.
  const clientOf = (from: LocalVerticalCallerRef, placed: boolean): LocalVerticalClient => {
    const caller = {
      vertical: verticalSlug.parse(from.vertical),
      tenantId: tenantIdOf.parse(from.tenantId),
      scopeId: scopeIdOf.parse(from.scopeId),
    };
    return {
      async invoke<O>(target: string, operation: string, input?: unknown, options?: LocalVerticalInvokeOptions): Promise<O> {
        // `queued` is the platform's word alone (`placeQueued`); one in the options is dropped.
        const { onBehalf, scopeId: named, queued: _claimed, ...invokeOptions } = options ?? {};
        if (placed && onBehalf !== undefined) {
          throw substratError('validation_failed', 'a queued call is made as the app, never for a person (D-90)');
        }
        // 1. The caller, re-read from ITS host's directory on every call (`assertLiveCaller`).
        //    This is the router's per-call gate; nothing downstream re-checks it.
        await assertLiveCaller(hostOf(caller.vertical), caller);
        // 2. The target, by slug, in the CALLER's tenant only — the kernel's one rule. A contract (D-89)
        //    stands for the app this caller is bound to for it, and its member for the operation offered.
        const contract = contractTargetOf(target);
        const pick = contract === null ? null : contractBindingOf(caller, contract);
        if (pick?.outcome === 'unbound') {
          throw substratError('not_found', `this install's use of ${contract} is bound to no install in this tenant; it is bound when an app offering it is installed`);
        }
        if (pick?.outcome === 'ambiguous') {
          throw substratError(
            'conflict',
            `this install's use of ${contract} is bound to ${pick.bound.length} installs ` +
              `(${pick.bound.map((b) => `${b.vertical} (install ${b.targetScopeId})`).join(', ')}) — a call cannot pick one; clear all but one of those bindings`,
          );
        }
        // An invalidated pick reaches its app's row below, which refuses it as a call by name is.
        const boundApp = pick === null ? target : pick.vertical;
        const target_ = verticalSlug.parse(boundApp);
        if (contract !== null && operation !== PEER_CLIENT_OPERATION) {
          const offered = hooksOf(target_)?.offers?.[contract]?.operations;
          const mapped = offered !== undefined && Object.hasOwn(offered, operation) ? offered[operation]?.operation : undefined;
          if (mapped === undefined) throw substratError('not_found', `'${target_}' offers no member '${operation}' of ${contract}`);
          operation = mapped;
        }
        const targetHost = hostOf(target_);
        const scopes = targetHost
          ? await targetHost.admin.listScopes(LOCAL_BROKER_ACTOR, { tenantId: caller.tenantId, vertical: target_ })
          : [];
        const binding = bindings.get(bindingKey(caller, target_));
        // The immutable audit ID catches even an archive and unarchive between calls.
        // Suspension changes no archive revision, so it refuses only while suspended.
        if (binding && !binding.invalidated) {
          const chosen = scopes.find((scope) => scope.id === binding.targetScopeId);
          if (!chosen || chosen.status === 'archived' || !targetHost ||
            await archiveRevision(targetHost, caller.tenantId, binding.targetScopeId) !== binding.archiveRevision) {
            binding.invalidated = true;
          }
        }
        // Exact names (`slug: null`): local verticals register under their bare slug and each
        // has its own host keyed by it, so no tenant-pinned spelling exists to reach (#2252).
        const at_ = [scopes, { id: caller.tenantId, slug: null }, target_] as const;
        const bound = [binding?.targetScopeId ?? null, binding?.invalidated ?? false] as const;
        const resolution = named === undefined
          ? resolvePeerInstanceFrom(...at_, ...bound)
          : resolveNamedPeerScopeFrom(...at_, named, ...bound);
        if (named !== undefined && resolution.outcome !== 'resolved') {
          throw substratError('not_found', namedScopeRefusedMessage(target_));
        }
        if (resolution.outcome === 'not-installed') {
          throw substratError('not_found', `app '${target_}' is not installed in this tenant`);
        }
        if (resolution.outcome === 'bound-unavailable') {
          throw substratError('conflict', `the bound instance of '${target_}' is unavailable; rebind or clear this app's peer binding`);
        }
        if (resolution.outcome === 'ambiguous') {
          throw substratError(
            'conflict',
            `this tenant runs ${resolution.count} instances of '${target_}' — a call cannot pick one; ` +
              'bind the instance first',
          );
        }
        const at = { tenantId: resolution.instance.tenantId, scopeId: resolution.instance.scopeId };
        const hooks = hooksOf(target_);
        // 3a. The platform layer's own answer (#3161), before any module or `peers` lookup: to a
        //     caller that got this far, as the router answers any peer it dispatches. A client
        //     id is no secret; every token the target's sign-in hands out names it.
        if (operation === PEER_CLIENT_OPERATION) {
          return { clientId: hooks?.clientId ?? null } satisfies PeerClientAnswer as O;
        }
        // 3b. A call made for a person: the target's own door says who, and the call runs as
        //     them under the token's scope, while the caller passes the target's peer admission.
        if (onBehalf !== undefined) {
          // Parsed for the transport's bound; the refusal echoes nothing of what was sent.
          if (!peerOnBehalf.safeParse(onBehalf).success) {
            throw substratError('validation_failed', 'onBehalf: expected { token } with a token of 1–8192 characters');
          }
          // The hosted door's words and codes (`vertical-host`'s `/internal/vertical-invoke`).
          if (!hooks?.delegated) throw substratError('forbidden', 'this app does not take calls for a person');
          const answer = await hooks.delegated({ token: onBehalf.token, caller: { ...caller }, target: at });
          if (!answer.admitted) {
            // The reason is for the operator, on this line; the caller learns only that it was refused.
            console.warn(JSON.stringify({ host: 'peer-on-behalf-refused', ...at, caller: caller.vertical, reason: answer.reason }));
            throw answer.reason === 'unavailable'
              ? substratError('unavailable', 'this call for a person cannot be answered now; retry')
              : answer.reason === 'master-conflict'
                ? substratError(
                    'conflict',
                    'this call for a person cannot be answered: the tenant runs more than one instance of the app this one takes ' +
                      "its people from, and this app is not bound to one that is live; a tenant admin binds the instance on this app's page",
                  )
                : substratError('forbidden', 'this call for a person was refused');
          }
          // `via`: the target's peer admission for the caller, inside the scope on every invoke.
          const stub = await targetHost!.getScope(answer.principal, at.tenantId, at.scopeId, {
            delegation: {
              actor: answer.actor,
              scope: answer.scope,
              via: { vertical: caller.vertical, scope: caller.scopeId },
              ...(answer.readOnly ? { readOnly: true as const } : {}),
              ...(answer.roles !== undefined && answer.roles.length > 0 ? { roles: answer.roles } : {}),
              ...(answer.bound !== undefined && answer.bound.length > 0 ? { bound: answer.bound } : {}),
            },
          });
          return stub.invoke<O, unknown>(operation, input, invokeOptions);
        }
        // 3c. D-90: a call made as the app reads, when the broker holds it so; a queued call may write.
        //     Reported either way, then held before the door, as the hosted door holds it.
        const queued = placed;
        const query = targetHost!.servesQuery(operation);
        brokerOptions.onAppCall?.({ caller: caller.vertical, target: target_, operation, query, queued });
        if (brokerOptions.holdToQueries === true && !queued && query === false) {
          throw substratError('forbidden', peerCommandRefusedMessage(operation));
        }
        // 3d. The target's peer door, as the caller — admission and every check happen there.
        const stub = await targetHost!.getVerticalScope(
          { vertical: caller.vertical, scope: caller.scopeId },
          at.tenantId,
          at.scopeId,
        );
        return stub.invoke<O, unknown>(operation, input, placed ? { ...invokeOptions, queued: true } : invokeOptions);
      },
    };
  };

  return {
    async setBinding(from, target, targetScopeId, contracts) {
      const caller = {
        vertical: verticalSlug.parse(from.vertical),
        tenantId: tenantIdOf.parse(from.tenantId),
        scopeId: scopeIdOf.parse(from.scopeId),
      };
      const target_ = verticalSlug.parse(target);
      const selected = targetScopeId === null ? null : scopeIdOf.parse(targetScopeId);
      const record = await hostOf(caller.vertical)?.admin.getScopeRecord(LOCAL_BROKER_ACTOR, caller.tenantId, caller.scopeId);
      if (!record || record.vertical !== caller.vertical || record.status !== 'active' || !isPrimaryScope(record)) {
        throw substratError('not_found', 'calling app is not a live primary scope in this tenant');
      }
      if (selected !== null) {
        const candidate = await hostOf(target_)?.admin.getScopeRecord(LOCAL_BROKER_ACTOR, caller.tenantId, selected);
        if (!candidate || candidate.vertical !== target_ || candidate.status !== 'active' || !isPrimaryScope(candidate)) {
          throw substratError('not_found', 'target is not a live primary instance of this app in this tenant');
        }
      }
      const key = bindingKey(caller, target_);
      if (selected === null) bindings.delete(key);
      else bindings.set(key, {
        targetScopeId: selected,
        invalidated: false,
        archiveRevision: await archiveRevision(hostOf(target_)!, caller.tenantId, selected),
        contracts: contracts !== undefined ? [...contracts] : (bindings.get(key)?.contracts ?? []),
      });
    },
    clientFor(from) {
      return clientOf(from, false);
    },
    placeQueued(from, target, operation, input, options) {
      return clientOf(from, true).invoke(target, operation, input, options);
    },
  };
}

export { createLocalRelayRouter, type LocalRelayRouter, type LocalRelaySubscriber } from './local-relay-router.js';
export { localRelayMesh, type LocalRelayMesh, type LocalRelayMeshOptions } from './local-relay-mesh.js';
