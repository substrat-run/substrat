import { z } from 'zod';
import { parseContractName } from './app-contracts.js';
import { scopeId, tenantId, verticalSlug } from './ids.js';

/**
 * The hosted transport for a peer call (#1706, part 2) — how a deployed vertical reaches
 * another vertical of the same tenant, and how the platform says WHICH vertical is calling.
 *
 * The shape, because every piece below only makes sense against it:
 *
 * 1. A vertical's harness fetches `PEER_CALL_URL`, naming the TARGET and the operation in the
 *    body. It names no caller: it has no way to.
 * 2. The **egress worker** — which every dispatched `fetch` passes through — recognises that
 *    one reserved address and hands the call to the router, together with the dispatch
 *    parameters the ROUTER set when it dispatched the caller (`OUTBOUND_POLICY`: the calling
 *    vertical, its instance, its declared `calls`, and the depth). Nothing in the request is
 *    trusted for identity.
 * 3. The **router** resolves the target in the caller's own tenant and dispatches the target's
 *    `/internal/vertical-invoke`, where the peer door admits it (part 1).
 *
 * A call may also carry a PERSON (#3161): `onBehalf` holds a delegated access token the caller
 * obtained at the issuer for a person signed in to it (the `peer` channel of `delegations.ts`).
 * That is still not the caller naming anyone. The TARGET verifies the token itself — its `aud`
 * is the target's own OIDC client, and its `act` is the app the target takes its people from —
 * and only a token that passes makes the call run as that person, its `scope` a ceiling over
 * what the person holds there. Nothing the caller writes in the body is believed for identity.
 *
 * **Why an address that does not resolve.** `*.substrat.internal` is in no DNS zone. A
 * `fetch` egress cannot police — one made from inside a Durable Object, which Cloudflare's
 * outbound workers do not intercept — therefore FAILS rather than leaving for the internet.
 * The alternative, a real `*.substrat.run` name, would have left that call resolvable and
 * routed it to the public router, where it would arrive with no identity. Failing closed at
 * the socket is the better half of that choice, and it is pinned by a test.
 */

/** The one reserved host a peer call is addressed to. In no DNS zone, deliberately. */
export const PEER_CALL_HOST = 'peer.substrat.internal';

/** The full address a peer call is made to. The caller never builds this by hand. */
export const PEER_CALL_URL = `https://${PEER_CALL_HOST}/invoke`;

/** Is this destination the peer transport? An exact host match, never a suffix test. */
export const isPeerCallHost = (hostname: string): boolean =>
  hostname.toLowerCase() === PEER_CALL_HOST;

/**
 * How deep a chain of SYNCHRONOUS peer calls may go: A calls B, which calls C…
 *
 * Its own constant, deliberately NOT shared with the cross-vertical event hop cap (#1705).
 * The two bound different things — a call chain holds a request open at every hop and costs
 * latency and an isolate each, while an event re-export chain is asynchronous and costs a
 * delivery — so one number would couple two features that must move independently.
 */
export const PEER_CALL_DEPTH_MAX = 4;

/**
 * The person a peer call is made for (#3161): a delegated access token, opaque to the transport
 * and verified only by the target. Bounded because it rides in a body the egress worker and the
 * router both read; a JWT the issuer mints is far below the bound.
 */
export const peerOnBehalf = z.object({ token: z.string().min(1).max(8192) }).strict();
export type PeerOnBehalf = z.infer<typeof peerOnBehalf>;

/**
 * What a caller puts in the body: the target and the operation, and nothing about itself.
 *
 * STRICT, and that is the contract: the caller is supplied by the platform from the dispatch
 * it is running under, so a body that tried to name one would be refused rather than believed.
 * `onBehalf` names no principal either: it carries a token the target verifies (see above),
 * and a call without one runs as the calling vertical, as every peer call did before #3161.
 *
 * `scopeId` names the scope the call means (D-96): an install of the target in the caller's own
 * tenant, or a child scope under one. The router finds it there or refuses, with one refusal for
 * every reason (`namedScopeRefusedMessage`), and never serves the call from another scope instead.
 * A call without it is resolved as before: the bound install, or the tenant's one.
 *
 * The target is `vertical` or `contract`, exactly one.
 */
export const peerCallRequest = z
  .object({
    vertical: verticalSlug.optional(),
    /**
     * The contract the call means, in place of `vertical` (D-89): the target is the install the
     * caller's own install is bound to for that contract, and `operation` names one of the contract's
     * members, which the platform maps to the operation the bound install offers it through. The
     * caller names no app, so a host reaches whichever plugin its install was bound to. Only the
     * canonical spelling (`@<owner>/<name>@<major>`) is taken, so one contract has one key.
     */
    contract: z
      .string()
      .refine((text) => parseContractName(text)?.canonical === text, 'a contract is named as @<owner>/<name>@<major>')
      .optional(),
    scopeId: scopeId.optional(),
    operation: z.string().min(1),
    input: z.unknown().optional(),
    idempotencyKey: z.string().min(1).optional(),
    onBehalf: peerOnBehalf.optional(),
  })
  .strict()
  .refine((r) => (r.vertical === undefined) !== (r.contract === undefined), 'a peer call names one target: an app or a contract');
export type PeerCallRequest = z.infer<typeof peerCallRequest>;

/**
 * The canonical contract a peer call's target spells (D-89), or null for an app's slug, which can never
 * start with `@`. One rule for every reader of a target: the router's resolver, the directory and the
 * routing read model, whose keys hold the target as the call named it.
 */
export const contractTargetOf = (target: string): string | null => (parseContractName(target)?.canonical === target ? target : null);

/** One of a caller install's peer bindings, as {@link contractBindingFor} reads it. */
export interface ContractBindingRow {
  /** The app the binding names. */
  readonly vertical: string;
  /** The install it names; null where the reader resolves the install itself (a named environment's pair). */
  readonly targetScopeId?: string | null;
  /** The contracts it was made for. */
  readonly contracts: readonly string[];
  /** Its bound install was archived, reaped or restored since: kept, and reaching nothing until bound again. */
  readonly invalidated?: boolean;
}

/** Which binding a call naming a contract goes through: {@link contractBindingFor}'s answer. */
export type ContractBindingPick =
  | { readonly outcome: 'bound'; readonly vertical: string; readonly targetScopeId: string | null }
  /** More than one live binding lists the contract: no call picks between them. */
  | { readonly outcome: 'ambiguous'; readonly bound: readonly { readonly vertical: string; readonly targetScopeId: string | null }[] }
  /** Only a binding whose install went away lists it: unavailable until the use is bound again. */
  | { readonly outcome: 'invalidated'; readonly vertical: string }
  | { readonly outcome: 'unbound' };

/**
 * The binding a call naming `contract` goes through (D-89): the one rule the directory, the local broker
 * and `substrat serve` apply, so the same rows resolve one way everywhere. A live binding listing it wins
 * over an invalidated one, so a use moved to another app after its install was archived reaches the new
 * one. Two live bindings listing it are ambiguous and reach neither, whatever the apps are called. With
 * none live, an invalidated one makes the call unavailable rather than unbound, as a call by name is.
 */
export function contractBindingFor(rows: readonly ContractBindingRow[], contract: string): ContractBindingPick {
  const listing = rows.filter((r) => r.contracts.includes(contract));
  const live = new Map<string, { vertical: string; targetScopeId: string | null }>();
  for (const r of listing) {
    if (r.invalidated === true) continue;
    const target = { vertical: r.vertical, targetScopeId: r.targetScopeId ?? null };
    live.set(JSON.stringify([target.vertical, target.targetScopeId]), target);
  }
  const bound = [...live.values()].sort((a, b) => a.vertical.localeCompare(b.vertical) || (a.targetScopeId ?? '').localeCompare(b.targetScopeId ?? ''));
  if (bound.length === 1) return { outcome: 'bound', ...bound[0]! };
  if (bound.length > 1) return { outcome: 'ambiguous', bound };
  const invalidated = listing.map((r) => r.vertical).sort()[0];
  return invalidated === undefined ? { outcome: 'unbound' } : { outcome: 'invalidated', vertical: invalidated };
}

/**
 * "Which OIDC client are you?" — the one built-in peer operation (#3161). A caller exchanging a
 * person's token for the target needs the target's client id to name as `audience`, and nothing
 * else it holds says it.
 *
 * Answered by the target's PLATFORM layer, before any module operation is looked up, so no
 * module code ever sees or implements it, and a module operation given this name would be
 * unreachable through the transport. It is in the platform's `substrat.` namespace, which no
 * module operation uses (theirs are `<namespace>/<name>`). It answers any peer the platform
 * already lets call the target, with no allowlist entry of its own: a client id is not a
 * secret, since it is in every token the target's sign-in hands out.
 */
export const PEER_CLIENT_OPERATION = 'substrat.peer-client';

/** The answer to {@link PEER_CLIENT_OPERATION}. `null`: the target signs nobody in at an issuer. */
export const peerClientAnswer = z.object({ clientId: z.string().min(1).nullable() });
export type PeerClientAnswer = z.infer<typeof peerClientAnswer>;

/** What the transport answers with. An operation may legitimately return nothing. */
export const peerCallResponse = z.object({ result: z.unknown() });
export type PeerCallResponse = z.infer<typeof peerCallResponse>;

/**
 * WHO is calling, as the platform knows it — the dispatch parameters the router sets, read by
 * the egress worker and handed to the router's peer entrypoint. Never assembled from a request.
 *
 * `depth` is the chain position of the call now running: 0 for a call a person's request set
 * off, 1 for a peer call made while serving a peer call, and so on.
 */
export const peerCaller = z.object({
  vertical: verticalSlug,
  tenantId,
  scopeId,
  /** The calling version's declared `substrat.calls`. `null` = a version that predates it. */
  calls: z.array(verticalSlug).nullable(),
  depth: z.number().int().min(0),
  /**
   * D-96 (#3436): the install whose call this caller is serving, when that call was made for a person.
   * The router sets it on the dispatch it makes for such a call, where the dispatched code cannot reach
   * it. A call naming exactly this install, of this app, is the caller asking it who the person is.
   */
  serving: z.object({ vertical: verticalSlug, scopeId }).optional(),
});
export type PeerCaller = z.infer<typeof peerCaller>;

/** May this caller call `target`, by its own declaration? A pre-`calls` version is unenforced. */
export const callsDeclares = (calls: readonly string[] | null, target: string): boolean =>
  calls === null || calls.includes(target);

/** The refusal an undeclared target earns, worded for the builder who has to fix it. */
export const undeclaredCallMessage = (caller: string, target: string): string =>
  `'${caller}' does not declare '${target}' in its outgoing calls. Add it to package.json ` +
  `substrat.dependencies (e.g. [{ "app": "${target}" }]) and push a new version — the declaration is reviewed ` +
  `at the admit checkpoint, like substrat.outbound (#1706).`;

/**
 * The one refusal for a named scope the call may not reach (D-96), whatever the reason: it does not
 * exist, it is another app's, or the caller's binding does not cover it. The same words for all three,
 * so a caller learns nothing about a scope it may not name.
 */
export const namedScopeRefusedMessage = (target: string): string =>
  `'${target}' has no scope by that id that this app may call in this tenant. A call that names a ` +
  `scope is never served from another one.`;

/** The refusal a preview earns. It names the way to exercise the edge instead. */
export const previewCallerMessage = (vertical: string): string =>
  `peer calls are not available from a preview (the caller must be a primary, active scope), ` +
  `so '${vertical}' cannot call another app from here. Test this edge locally with the ` +
  `local broker (createLocalVerticalBroker from '@substrat-run/adapter-sqlite/vertical-broker'), ` +
  `or install both apps in a tenant.`;

/** The refusal a too-deep chain earns. */
export const callDepthMessage = (depth: number): string =>
  `peer call refused: this call is already ${depth} deep, and a chain may be at most ` +
  `${PEER_CALL_DEPTH_MAX} (#1706). A chain that long is usually two apps calling each ` +
  `other in a loop; an event is the shape for work that does not need an answer.`;
