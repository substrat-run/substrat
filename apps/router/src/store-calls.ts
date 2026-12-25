import {
  clientSafeStoreError,
  isPlatformStoreCode,
  issueScopeStoreEnvelope,
  nextTraceparent,
  PLATFORM_SECRET_HEADER,
  PLATFORM_STORE_CODE,
  SCOPE_STORE_ENVELOPE_HEADER,
  SCOPE_STORE_SIGNATURE_HEADER,
  ScopeStoreKeyError,
  STORE_CALL_MAX_BYTES,
  scopeStoreBodyBytes,
  scopeStoreObjectName,
  scopeStoreScriptName,
  STORE_PROOF_CONFIRM_PATH,
  storeCallRequest,
  storeAnswerOf,
  storeProofConfirmAnswer,
  TRACEPARENT_HEADER,
  platformHostBuildState,
  wireRolloutOf,
  type PlatformHostBuild,
  type StoreCallRequest,
  type StoreResponse,
} from '@substrat-run/contracts';
import { childScopeReached, type ScopeLinkReader } from './child-store-scope.js';
import { recordedIssuerOf, verifiedPersonActor, type FetchLike } from './store-person.js';
import { sendRouterCall } from './wire-version.js';

/**
 * A scope-store call, after the egress worker has named the caller from the
 * dispatch parameters (#2207). It reaches the scope that dispatch serves and that scope's active
 * children (K-64); only a binding that version declared.
 */
export interface StoreCallCaller {
  readonly vertical: string;
  readonly tenantId: string;
  readonly scopeId: string;
  readonly stores: readonly { readonly binding: string; readonly driver: string }[] | null;
  /**
   * K-67: the sign-in the directory records for the scope, which the router resolved with the route
   * and the egress worker passes on from the dispatch. A person's token is verified against it.
   * Absent (an egress worker or a dispatch that predates it) or null records none.
   */
  readonly signIn?: { readonly issuer: string; readonly clientId: string } | null;
  /**
   * B5: the deployment the call came from, which the router set on the dispatch and the egress worker
   * passes on, so the scope can be asked whether the proof is live. Absent (an egress worker or a
   * dispatch that predates it) or null: the scope cannot be asked.
   */
  readonly deploymentRef?: string | null;
}

/**
 * `ok` is what the store answered: `{ result }`, or `{ error }` with the store's status,
 * already cut to what a client may read. A store reached that answered outside the
 * envelope is `ok` too, as `substrat.bad_envelope` with 502, the code the in-process path gives it.
 * The store's `code` travels only as the envelope's `code`, which the vertical reads as
 * `storeCode`; the platform's code is derived from the status. Not `ok` is the
 * platform's own refusal, or a store it could not reach, with a `PLATFORM_STORE_CODE`.
 */
export type StoreCallOutcome =
  | { ok: true; status: number; body: StoreResponse }
  | { ok: false; status: number; code: PlatformStoreCode; message: string };

type PlatformStoreCode = (typeof PLATFORM_STORE_CODE)[keyof typeof PLATFORM_STORE_CODE];

export interface StoreCallEnv {
  /** PKCS8 Ed25519 private key, base64url. Signs audience `caller`. The store holds only the public key. */
  readonly STORE_CALLER_KEY?: string;
  /**
   * K-67: the platform's actor key, base64url of at least 32 bytes, which the person actor's HMAC is
   * keyed with. The control plane holds the same value, to find a person's actor at erasure. Unset,
   * no call names a person.
   */
  readonly STORE_ACTOR_KEY?: string;
  readonly DISPATCH?: {
    get(scriptName: string): { fetch(request: Request): Promise<Response> };
  };
  /** A scope's link in the directory, asked only for a call naming another scope than the dispatched one. */
  readonly scopeLink?: ScopeLinkReader;
  /** The platform credential every `/internal` call presents; the ask to the scope carries it. */
  readonly PLATFORM_SECRET?: string;
  /**
   * K-64 (#4187): the apps whose store calls are confirmed only by platform code, read as K-58's
   * rollout settings are (`wireRolloutOf`): unset or `off`, `canary:<app>`, or `fleet`. For an app it
   * names, the proof is asked of the deployment only where that deployment's capability record (the
   * uploader's, never the app's) says the release runs on a platform host build this router trusts,
   * and every other call is refused unsent. Every app it does not name keeps the B5 ask as it was.
   * Off in every environment.
   */
  readonly STORE_PROOF_ATTESTED?: string;
  /** K-64 (#4187): the platform host a deployment's capability record names, read from the directory. */
  readonly deploymentHost?: (deploymentRef: string) => Promise<{ readonly verticalSlug: string; readonly digest: string | null } | undefined>;
  /** The host builds judged against: contracts' `PLATFORM_HOST_BUILDS` unless a test hands in its own. */
  readonly platformHostBuilds?: readonly PlatformHostBuild[];
  /**
   * The router's own signature on the ask, as on every call it makes into a deployment (`routerCall`,
   * the platform row). Absent (a test), the ask goes with the platform credential alone.
   */
  readonly signCall?: (
    unsigned: () => Request,
    claims: { readonly aud: string; readonly tenantId: string; readonly scopeId: string; readonly vertical: string },
  ) => Promise<Request>;
}

/**
 * Sign the envelope and address that driver's script. The private key stays here.
 * A reserved operation is not signed with the caller key: the platform calls
 * those directly, with its own key.
 */
export async function handleStoreCall(
  env: StoreCallEnv,
  caller: StoreCallCaller,
  rawRequest: unknown,
  /**
   * #3368: `{ traceparent }`, the calling request's trace, continued under this hop's span on the
   * request to the store. A correlation id only: the envelope above is what the store admits by.
   */
  rawContext?: unknown,
  /** The issuer's network for a person's token (K-67), and the clock it is judged by. A test hands in its own. */
  deps: { readonly fetch?: FetchLike; readonly now?: () => number } = {},
): Promise<StoreCallOutcome> {
  const parsed = storeCallRequest.safeParse(rawRequest);
  if (!parsed.success) {
    return refused(400, PLATFORM_STORE_CODE.refused, 'store call refused: the body is not a store call');
  }
  const request: StoreCallRequest = parsed.data;
  if (request.operation.startsWith('substrat.')) {
    return refused(403, PLATFORM_STORE_CODE.reservedOperation, `store operation '${request.operation}' is reserved for the platform`);
  }
  const ownScope = request.scopeId === caller.scopeId;
  const declared = caller.stores?.find((store) => store.binding === request.binding);
  if (!declared) {
    return refused(
      404,
      PLATFORM_STORE_CODE.undeclaredBinding,
      `store call refused: '${request.binding}' is not a store this version declares`,
    );
  }
  // #2996 (K-64): a call carries the proof an operation minted after checking the store operation's
  // key. What this checks is that it is there and well formed. Whether it is live, and names this
  // scope, binding, operation and principal, is decided where the scope's record is: the host's door
  // in the app's own worker, which spent it before this call was sent (`proofCheckedStoreInvoke`).
  // The router cannot read that record, so it asks the scope (B5, below): a call that skipped the
  // door, with a made-up proof or one already used, is refused there.
  if (request.proof === undefined) {
    return refused(
      403,
      PLATFORM_STORE_CODE.proofRequired,
      `store call refused: '${request.operation}' carries no proof. An operation mints one with ctx.storeProof (K-64).`,
    );
  }
  // K-64: reach follows the parent link, so a call for another scope is judged by the directory's
  // record of it, never by the app's word. After the checks above, so a malformed call reads nothing.
  if (!ownScope) {
    let reached: boolean;
    try {
      reached = env.scopeLink !== undefined && (await childScopeReached(env.scopeLink, caller, request.scopeId));
    } catch (error) {
      console.warn(`scope store call refused: the directory could not be read for the called scope (${dispatchFailure(error)})`);
      return unavailable('the called scope could not be read from the directory');
    }
    if (!reached) {
      // One answer for a sibling, a stranger and a scope that does not exist: it says nothing about which.
      return refused(403, PLATFORM_STORE_CODE.scopeMismatch, 'store call refused: this dispatch reaches only its own scope and that scope\'s active children in this deployment');
    }
  }
  if (!env.STORE_CALLER_KEY) {
    console.warn('scope store call refused: STORE_CALLER_KEY is not set');
    return unavailable('this router is not configured for scope stores');
  }
  if (!env.DISPATCH) {
    return unavailable('this router cannot dispatch scope stores');
  }
  // B5: asked before a person's token sends the router to an issuer, and before anything is signed.
  const unconfirmed = await confirmProof(env, env.DISPATCH, caller, request, request.proof);
  if (unconfirmed) return unconfirmed;
  const objectName = scopeStoreObjectName(caller.tenantId, caller.vertical, request.scopeId, request.binding);
  const scriptName = scopeStoreScriptName(caller.vertical, declared.driver);
  // K-67: a call carrying a person's token is made as that person or refused, never made as the app.
  let actor: 'app' | `person:${string}` = 'app';
  if (request.onBehalf !== undefined) {
    const person = await personOf(env, caller, request.onBehalf.token, deps);
    if (!person.ok) return person;
    actor = person.actor;
  }
  // The proof and the person's token stop here: a store is never handed a bearer secret, spent or not.
  const { proof: _proof, onBehalf: _onBehalf, ...call } = request;
  const body = JSON.stringify({ ...call, objectName });
  // The store entry refuses a body over the limit (#2811), so it is refused here, before it is signed.
  const bytes = scopeStoreBodyBytes(body);
  if (bytes > STORE_CALL_MAX_BYTES) {
    return refused(
      413,
      PLATFORM_STORE_CODE.tooLarge,
      `store call refused: its body is ${bytes} bytes, over the limit of ${STORE_CALL_MAX_BYTES}. Nothing was sent.`,
    );
  }
  let issued;
  try {
    issued = await issueScopeStoreEnvelope({
      privateKey: env.STORE_CALLER_KEY,
      aud: 'caller',
      script: scriptName,
      name: objectName,
      op: request.operation,
      body,
      actor,
    });
  } catch (error) {
    if (!(error instanceof ScopeStoreKeyError)) throw error;
    // Set but unusable, e.g. a raw key where PKCS8 belongs. The message never carries the key.
    console.warn(`scope store call refused: STORE_CALLER_KEY is set but unusable (${error.message})`);
    return unavailable('this router is not configured for scope stores');
  }
  let response: Response;
  try {
    response = await env.DISPATCH.get(scriptName).fetch(
      new Request('https://scope-store/invoke', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SCOPE_STORE_ENVELOPE_HEADER]: issued.header,
          [SCOPE_STORE_SIGNATURE_HEADER]: issued.signature,
          [TRACEPARENT_HEADER]: nextTraceparent(
            rawContext !== null && typeof rawContext === 'object' ? (rawContext as { traceparent?: unknown }).traceparent : undefined,
          ).traceparent,
        },
        body,
      }),
    );
  } catch (error) {
    console.warn(`scope store call to ${scriptName} failed: ${dispatchFailure(error)}`);
    return unavailable('the scope store could not be reached');
  }
  return storeAnswer(scriptName, response);
}

/**
 * B5 (owner decision 2026-12-08): ask the scope the call names, through the deployment it came from,
 * whether `proof` is one that scope's door spent for this binding and operation, inside its minute.
 * The scope confirms it once (`confirmStoreProof`), so a proof cannot be sent through here twice. The
 * ask carries the platform credential every `/internal` call presents and the router's own
 * signature: no new key. Fails closed: a scope that cannot be asked refuses the call, unsent.
 *
 * What it trusts: the answer. The route is served inside the app's own worker (vertical-host, behind
 * the platform entry, which hands the verified request to the app's fetch handler), so an app that
 * answers it itself is believed. This holds an app that skips its door by mistake, not one that means
 * to; that needs a verifier the platform controls to attest to the proof (§7's supervisor).
 */
async function confirmProof(
  env: StoreCallEnv,
  dispatch: NonNullable<StoreCallEnv['DISPATCH']>,
  caller: StoreCallCaller,
  request: StoreCallRequest,
  proof: string,
): Promise<StoreCallRefusal | undefined> {
  const deploymentRef = caller.deploymentRef;
  if (!deploymentRef) {
    console.warn('scope store call refused: the dispatch names no deployment to confirm its proof with');
    return unavailable("this store call's proof cannot be confirmed: its dispatch names no deployment to ask");
  }
  if (!env.PLATFORM_SECRET) {
    console.warn('scope store call refused: no platform credential to confirm its proof with');
    return unavailable('this router is not configured to confirm store proofs');
  }
  const secret = env.PLATFORM_SECRET;
  if (attestedApp(env.STORE_PROOF_ATTESTED, caller.vertical)) {
    const unattested = await attestationRefusal(env, caller, deploymentRef, request);
    if (unattested) return unattested;
  }
  const body = JSON.stringify({ scopeId: request.scopeId, proof, binding: request.binding, operation: request.operation });
  const unsigned = (): Request =>
    new Request(`https://vertical${STORE_PROOF_CONFIRM_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [PLATFORM_SECRET_HEADER]: secret, 'x-substrat-vertical': caller.vertical },
      body,
    });
  let response: Response;
  try {
    const { signCall } = env;
    const claims = { aud: deploymentRef, tenantId: caller.tenantId, scopeId: request.scopeId, vertical: caller.vertical };
    response = await sendRouterCall(deploymentRef, dispatch.get(deploymentRef), () => (signCall ? signCall(unsigned, claims) : unsigned()));
  } catch (error) {
    console.warn(`scope store proof confirm at ${deploymentRef} failed: ${dispatchFailure(error)}`);
    return unavailable("the scope could not be asked whether this store call's proof is live");
  }
  if (response.status === 403) {
    await response.body?.cancel();
    return refused(
      403,
      PLATFORM_STORE_CODE.proofRequired,
      `store call refused: '${request.operation}' carries no live proof its scope's door spent for it. ` +
        'An operation mints one with ctx.storeProof, and the store door spends it on one call (K-64).',
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    console.warn(`scope store proof confirm at ${deploymentRef} answered ${response.status}`);
    return unavailable("the scope could not confirm this store call's proof");
  }
  if (!storeProofConfirmAnswer.safeParse(await response.json().catch(() => null)).success) {
    console.warn(`scope store proof confirm at ${deploymentRef} answered outside the confirm shape`);
    return unavailable("the scope could not confirm this store call's proof");
  }
  return undefined;
}

/** The last refused `STORE_PROOF_ATTESTED` this isolate warned about. */
let warnedAttestedRefusal: string | undefined;

/**
 * K-64 (#4187): whether `STORE_PROOF_ATTESTED` names `vertical`. A refused value names none, as off,
 * which is B5's ask unchanged, and the isolate warns once per reason, naming the reason, never guessing.
 */
function attestedApp(value: string | undefined, vertical: string): boolean {
  const setting = wireRolloutOf(value);
  if ('refused' in setting) {
    if (setting.refused !== warnedAttestedRefusal) {
      warnedAttestedRefusal = setting.refused;
      console.warn(JSON.stringify({ substrat: 'store-proof-attested-refused', reason: setting.refused }));
    }
    return false;
  }
  return setting.kind === 'fleet' || (setting.kind === 'canary' && setting.vertical === vertical);
}

/**
 * K-64 (#4187), the first step of "the platform, not the app, attests a store proof": for an app
 * `STORE_PROOF_ATTESTED` names, the deployment the call came from is asked only when the platform's own
 * record of it says its answer is platform code. That record is the deployment's capability record,
 * which the uploader writes from the bundle it sent (`platformHost`), never the app; and its build is
 * judged here, at every call, by this router's own `PLATFORM_HOST_BUILDS`, so a build revoked since the
 * upload stops being believed at once. A release on the platform's host runs no code the app wrote in
 * its script's isolate, so the confirm route there is the platform's (vertical-host's, over the scope's
 * own record), and an app cannot answer it for itself. Refused unsent, as a call with no live proof is:
 * a script with no record or no host, a record for another app, and a build this router does not
 * trust. A directory that cannot be read refuses too, rather than sending the call unattested. The
 * record is read for every call, with no memory, and it never names more than the script runs: an
 * upload that drops or changes the host the record names writes the record without it before anything
 * is sent, and is refused when that write fails (`withdrawPlatformHostBefore` in control-plane-api);
 * a new host is named only after its upload.
 *
 * What this attests: that platform code asked the scope. The answer still comes from the scope
 * facet's kernel, which `substrat push` builds from the app's dependencies, so an app shipping a
 * modified adapter in its facet can still confirm a forged proof.
 */
async function attestationRefusal(
  env: StoreCallEnv,
  caller: StoreCallCaller,
  deploymentRef: string,
  request: StoreCallRequest,
): Promise<StoreCallRefusal | undefined> {
  if (!env.deploymentHost) {
    console.warn('scope store call refused: STORE_PROOF_ATTESTED names the app and the router reads no deployment records');
    return unavailable('this router is not configured to read the platform record of a deployment');
  }
  let record;
  try {
    record = await env.deploymentHost(deploymentRef);
  } catch (error) {
    console.warn(`scope store call refused: the record of ${deploymentRef} could not be read (${dispatchFailure(error)})`);
    return unavailable("the platform's record of this deployment could not be read");
  }
  const state = record?.verticalSlug === caller.vertical ? platformHostBuildState(record.digest, env.platformHostBuilds) : 'unknown';
  if (state === 'trusted') return undefined;
  console.warn(JSON.stringify({ substrat: 'store-proof-unattested', vertical: caller.vertical, deploymentRef, state: record === undefined ? 'no-record' : record.digest === null ? 'no-host' : state }));
  return refused(
    403,
    PLATFORM_STORE_CODE.proofRequired,
    `store call refused: '${request.operation}' is confirmed only by the platform for this app, and its deployment does not run on a platform host build ` +
      'this router trusts, so its scope cannot be asked for it. Push the app on substrat.entry.platformHost (K-64).',
  );
}

/** The runtime's fetch, called rather than handed on (workerd checks the receiver). Stable, so its key cache is too. */
const runtimeFetch: FetchLike = (input, init) => fetch(input, init);

/**
 * K-67: the person a call carrying a token is made for, or the refusal. In this order, so a call the
 * router could never sign as a person is refused before the issuer is asked: the app has a recorded
 * issuer, the actor key is set, then the token verifies.
 */
async function personOf(
  env: StoreCallEnv,
  caller: StoreCallCaller,
  token: string,
  deps: { readonly fetch?: FetchLike; readonly now?: () => number },
): Promise<{ ok: true; actor: `person:${string}` } | StoreCallRefusal> {
  const recorded = recordedIssuerOf(caller.signIn);
  if (!recorded) {
    return refused(
      403,
      PLATFORM_STORE_CODE.personRefused,
      'store call refused: the platform records no sign-in issuer for this app, so a store call cannot name a person. Make it without the token to call as the app.',
    );
  }
  if (!env.STORE_ACTOR_KEY) {
    console.warn('scope store call refused: a person was named and STORE_ACTOR_KEY is not set');
    return unavailable('this router is not configured to name a person to a scope store');
  }
  const outcome = await verifiedPersonActor(token, recorded, env.STORE_ACTOR_KEY, deps.fetch ?? runtimeFetch, (deps.now ?? Date.now)());
  if (outcome.ok) return outcome;
  return outcome.kind === 'refused' ? refused(401, PLATFORM_STORE_CODE.personRefused, outcome.message) : unavailable(outcome.message);
}

/**
 * What a log line may say about a dispatch that threw. A driver's uncaught exception comes
 * back through dispatch with its message, and a Python entry's message is its traceback,
 * so the message is never logged: only whether the script is missing, or the error's name
 * when it is a plain identifier.
 */
function dispatchFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'a non-error was thrown';
  if (error.message.startsWith('Worker not found')) return 'the script is not in the dispatch namespace';
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : 'an error was thrown';
}

/** The platform's own refusal: its rule's code (#2406), and a message for a person. */
type StoreCallRefusal = Extract<StoreCallOutcome, { ok: false }>;
const refused = (status: number, code: PlatformStoreCode, message: string): StoreCallRefusal => ({ ok: false, status, code, message });
const unavailable = (message: string): StoreCallRefusal => refused(503, PLATFORM_STORE_CODE.unavailable, message);

/**
 * Read what the store script answered. An `{ error }` envelope is the store's refusal
 * whatever the HTTP status, as it is on the in-process path, which has none. A
 * `{ result }` counts only on a 2xx. Anything else, such as the store entry's own text
 * refusal or a platform error page, is a bad envelope: its body is not passed on or
 * logged, since a store's failure text can carry its traceback. So is an `{ error }` whose
 * code is reserved to the platform (#2815): a store's answer must not read as the platform's.
 */
async function storeAnswer(scriptName: string, response: Response): Promise<StoreCallOutcome> {
  const answer = storeAnswerOf(response.status, await response.json().catch(() => undefined));
  if (answer && 'error' in answer) {
    if (isPlatformStoreCode(answer.error.code)) {
      console.warn(`scope store ${scriptName} answered with a code reserved to the platform`);
      return BAD_ENVELOPE;
    }
    const error = clientSafeStoreError(answer.error);
    return { ok: true, status: error.status, body: { error } };
  }
  if (answer) return { ok: true, status: response.status, body: answer };
  console.warn(`scope store ${scriptName} answered ${response.status} outside the store envelope`);
  return BAD_ENVELOPE;
}

const BAD_ENVELOPE: StoreCallOutcome = { ok: true, status: 502, body: { error: { code: PLATFORM_STORE_CODE.badEnvelope, status: 502 } } };
