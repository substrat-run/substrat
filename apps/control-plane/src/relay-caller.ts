import {
  PLATFORM_SECRET_HEADER,
  RELAY_CALLER_HEADER,
  relayCaller,
  scopeId,
  SOCIAL_RELAY_SELF_PATH,
  SOURCE_ITEM_PRESIGN_PATH,
  SOURCE_ITEM_PROCESS_PATH,
  sourceUploadRelayPath,
  SOURCE_UPLOAD_RELAY_PREFIX,
  sourceUploadStep,
  wireRolloutOf,
  withoutEdgeHeaders,
  type RelayCaller,
  type SourceUploadStep,
  type ScopeId,
  type TenantId,
  type WireRollout,
} from '@substrat-run/contracts';
import { WIRE_UP_CALLS } from '@substrat-run/contracts/wire-up-calls';
import { assertPlatformCall, deploymentCredentialDigest, PlatformCallError } from '@substrat-run/contracts/wire-auth';
import { refuse } from './problem.js';

/**
 * Who called the relay — the half of the relay's authentication its platform check does not
 * supply.
 *
 * That check establishes that a platform script is calling, not which vertical, so the
 * `(tenantId, scopeId)` in the body is the caller's own claim. The egress worker knows
 * better: the router set the dispatched caller as the script's dispatch parameters, and the
 * egress worker forwards relay calls into `RelayGateway`, a named entrypoint that only a
 * service binding can reach, with that caller attached.
 *
 * **Held by the request object, never by a header the routes read.** The gateway parses the
 * caller once and records it against the exact `Request` it hands the worker. A request off
 * the public origin can carry the same header and it means nothing there: no route reads the
 * header, and the public `fetch` never puts anything in this map.
 */
const callers = new WeakMap<Request, RelayCaller>();

/**
 * The gateway's half: parse the caller the egress worker attached, and return the request the
 * worker should serve with that caller held against it. A missing or malformed caller is a
 * 400, not an unproven call: only the egress worker reaches this entrypoint, and if it sent
 * something unreadable, guessing would be the wrong repair.
 */
export function relayGatewayRequest(request: Request): Request | Response {
  // The edge's headers (`cf-*`, the forwarding family) are taken off: the gateway's caller is proven by its own header,
  // not by an address, and the worker serves the request as one that came from no edge.
  const raw = request.headers.get(RELAY_CALLER_HEADER);
  let parsed: ReturnType<typeof relayCaller.safeParse> | undefined;
  try {
    parsed = raw === null ? undefined : relayCaller.safeParse(JSON.parse(raw));
  } catch {
    parsed = undefined;
  }
  if (!parsed?.success) {
    return refuse('validation_failed', 'relay gateway: the caller is missing or unreadable');
  }
  const served = new Request(request);
  served.headers.delete(RELAY_CALLER_HEADER);
  withoutEdgeHeaders(served.headers);
  callers.set(served, parsed.data);
  return served;
}

/**
 * An address as a limit counts it: IPv4 as it is (an IPv4-mapped IPv6 address folded into it), IPv6 by its /64, which one
 * holder has whole. The same rule as its twin `addressKey` in `apps/tcp-bridge/src/admission.ts`, which is bundled with
 * no dependency and shares none: change both.
 */
function addressKey(address: string): string {
  const a = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (mapped) return mapped[1]!;
  if (!a.includes(':')) return a;
  const [head = '', tail] = a.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups
    .slice(0, 4)
    .map((g) => (parseInt(g, 16) || 0).toString(16))
    .join(':')}::/64`;
}

/**
 * The key a webhook call is counted under: a relayed call by the tenant the gateway proved, any other by the address the
 * edge gave it (`addressKey`).
 */
export function webhookSourceKey(request: Request): string {
  const proven = relayCallerOf(request);
  if (proven) return `tenant:${proven.tenantId}`;
  return `ip:${addressKey(request.headers.get('cf-connecting-ip') ?? 'unknown')}`;
}

/** The caller the gateway proved for this request, or `undefined` for one off the public origin. */
export function relayCallerOf(request: Request): RelayCaller | undefined {
  return callers.get(request);
}

/**
 * The relay's platform check, and the one place a route says whether the proof may stand in for
 * it (K-58 step 6, #3374 decision (d)(2)). Answers the refusal, or `undefined` to go on.
 *
 * With `proofSuffices`, a call the gateway proved needs no shared credential: the proof is the
 * dispatch the router made, which the deployment does not hold. That is for a synchronous read
 * made on a worker's own request path. A call with no proven caller still presents the credential:
 * one made from inside a Durable Object (no outbound worker sees it, so it can never be proven),
 * or by a version whose egress predates the gateway. That half goes with step 7. The proof never
 * widens what a call may reach: every route still holds the scope it names to `checkRelayCaller`.
 *
 * Without `proofSuffices`, the credential is required whoever calls. That is every write: under
 * (d)(1) a write becomes an intent, and one whose export nothing calls goes with it (d)(3).
 *
 * `RELAY_REQUIRE_CALLER` plays no part here. Unset, a call with neither the proof nor the
 * credential is still refused, because only the proof lets the credential be left out.
 */
export function platformCallRefusal(
  request: Request,
  env: { PLATFORM_SECRET?: string },
  { proofSuffices }: { proofSuffices: boolean },
): Response | undefined {
  if (proofSuffices && relayCallerOf(request)) return undefined;
  try {
    assertPlatformCall(request.headers, { expectedSecret: env.PLATFORM_SECRET });
    return undefined;
  } catch (e) {
    if (e instanceof PlatformCallError) return refuse('forbidden', e.message);
    throw e;
  }
}

/** A script holding Q10's per-deployment values, as its capability record names it. */
export interface DeploymentScript {
  readonly vertical: string;
  readonly deploymentRef: string;
}

/**
 * The per-deployment platform digests the capability records hold, with the script holding each.
 * `truncated` when the read stopped at its page cap with records left unread: a digest missing from
 * such a set may still be held, so a miss is not a refusal on its own (`platformCallAdmissionFor`).
 */
export type HeldDigests = ReadonlyMap<string, DeploymentScript> & { readonly truncated?: true };

/**
 * Q10 (#3374 decision (c), K-58 step 7): the directory reads the control plane's half of the
 * re-wrap's bridge makes. `held` answers every per-deployment platform digest the capability records
 * hold, with the script holding each, as far as its page cap reaches; `servingScript` answers the
 * script that serves a scope, or `undefined` for one unknown, inactive, vertical-less or another
 * tenant's; `platformDigestOf` answers the platform digest one script's record holds, read alone.
 */
export interface DeploymentValues {
  held(): Promise<HeldDigests>;
  servingScript(named: { tenantId: string; scopeId: string }): Promise<DeploymentScript | undefined>;
  platformDigestOf?(script: DeploymentScript): Promise<string | undefined>;
}

/**
 * How long one isolate keeps what it read: the set of held digests, and each value it accepted. A
 * value is therefore accepted up to this long after a later upload drops it (on an isolate that
 * accepted it). One an upload gives is accepted once the set is read again on a miss
 * (`HELD_REREAD_FLOOR_MS`).
 */
const HELD_FOR_MS = 60_000;
/**
 * W6: how old the held set must be before a miss reads it again. A serving upload of an app
 * `WIRE_CREDENTIAL_WITHDRAW` names mints new values, and the record naming their digests is written
 * just after the script takes them, so an isolate that read the set shortly before would otherwise
 * refuse that script's up-calls for up to `HELD_FOR_MS`. A miss reads again once the set is this old,
 * so the window is this floor plus the record write, and an isolate still reads the directory at most
 * once per floor however many unknown values arrive.
 */
const HELD_REREAD_FLOOR_MS = 5_000;
const ACCEPTED_MAX = 1_000;
const accepted = new Map<string, number>();
let held: { readonly readAt: number; readonly digests: Promise<HeldDigests> } | null = null;

/**
 * The held digests, read at most once per `HELD_FOR_MS` per isolate however many calls ask, and
 * after a `missed` lookup at most once per `HELD_REREAD_FLOOR_MS`.
 */
function heldDigests(values: DeploymentValues, nowMs: number, missed = false): Promise<HeldDigests> {
  const age = held ? nowMs - held.readAt : Infinity;
  if (!held || age >= HELD_FOR_MS || (missed && age >= HELD_REREAD_FLOOR_MS)) {
    const digests = values.held().catch((): HeldDigests => new Map<string, DeploymentScript>());
    held = { readAt: nowMs, digests };
  }
  return held.digests;
}

/** The last refusal of `WIRE_LEGACY_WITHHOLD` this isolate warned about. */
let warnedWithholdRefusal: string | undefined;

/**
 * K-58 step 7: the control plane's `WIRE_LEGACY_WITHHOLD`, read as contracts' `wireRolloutOf` reads it,
 * or null when it withholds from nothing (unset, `off`, or refused). A refused value withholds nothing,
 * as before, and the isolate warns once per reason, naming the reason and never the value: a typo here
 * leaves every app on the shared value. A caller then names the app by its registry slug
 * (`ownValuesHolderAt`'s `vertical`), never by a script name.
 */
export function legacyWithholdOf(value: unknown, warn: (line: string) => void = (line) => console.warn(line)): Exclude<WireRollout, { kind: 'off' }> | null {
  const setting = wireRolloutOf(value);
  if ('refused' in setting) {
    if (setting.refused !== warnedWithholdRefusal) {
      warnedWithholdRefusal = setting.refused;
      warn(JSON.stringify({ substrat: 'wire-legacy-withhold-refused', reason: setting.refused }));
    }
    return null;
  }
  return setting.kind === 'off' ? null : setting;
}

/**
 * K-58 step 7: the script `deploymentRef` names, when the held set says it holds a platform value of its
 * own, from the same per-isolate read the relay's check makes. `undefined` for any other script, and for
 * one a set cut at its page cap did not reach: a caller that withholds the shared credential only from a
 * script found here never withholds it from one that still verifies the shared one.
 */
export async function ownValuesHolderAt(values: DeploymentValues, deploymentRef: string, nowMs: number = Date.now()): Promise<DeploymentScript | undefined> {
  for (const script of (await heldDigests(values, nowMs)).values()) if (script.deploymentRef === deploymentRef) return script;
  return undefined;
}

/**
 * The relay's platform check with Q10's per-deployment values beside the shared credential.
 *
 * A version never rebuilt calls up with the shared credential under its old header. The owner's
 * bridge for it (decision (c), Q2 = A) re-uploads its script with a value minted for that script
 * alone in the same place, and records only the value's digest on the script's capability record.
 * This accepts such a value **only for a scope the script serves**: the presented value's digest must
 * be one a record holds, and the scope the body names must be served by that record's script
 * (`servingRef`, else its bound version's script). A value is therefore never accepted for another
 * deployment's scope, nor for another tenant's, and the route still holds the named scope to
 * `checkRelayCaller` as before.
 *
 * **No per-call read for an unknown value.** The held digests are read at most once a minute per
 * isolate, however many calls ask, and once more on a miss at most every `HELD_REREAD_FLOOR_MS`, so a
 * value an upload has just given is accepted within seconds. Beyond that, a digest outside them is refused with no directory read: the
 * routes are on the public origin, and a caller with no credential must not make the directory work.
 * The scope is read only for a digest a record holds, which takes holding the value.
 *
 * Everything else is `platformCallRefusal` unchanged: a proof where the route lets it suffice, then
 * the shared credential.
 */
export async function platformCallRefusalFor(
  request: Request,
  env: { PLATFORM_SECRET?: string },
  { proofSuffices }: { proofSuffices: boolean },
  named: { tenantId: string; scopeId: string },
  values: DeploymentValues,
  nowMs: number = Date.now(),
): Promise<Response | undefined> {
  const admission = await platformCallAdmissionFor(request, env, { proofSuffices }, named, values, nowMs);
  return 'refusal' in admission ? admission.refusal : undefined;
}

/**
 * How `platformCallRefusalFor` let a call in (K-58 step 7, W3): on the gateway's `proof`, on the
 * shared `credential`, or on a `per-deployment` value, with the script holding it. What an up-call
 * line counts (`up-call-line.ts`); it decides nothing.
 */
export type PlatformCallAdmission =
  | { readonly refusal: Response }
  | { readonly admitted: 'proof'; readonly caller: RelayCaller }
  | { readonly admitted: 'credential' }
  | { readonly admitted: 'per-deployment'; readonly holder: DeploymentScript };

/** `platformCallRefusalFor`, answering how the call was let in, or the refusal. */
export async function platformCallAdmissionFor(
  request: Request,
  env: { PLATFORM_SECRET?: string },
  { proofSuffices }: { proofSuffices: boolean },
  named: { tenantId: string; scopeId: string },
  values: DeploymentValues,
  nowMs: number = Date.now(),
): Promise<PlatformCallAdmission> {
  const caller = proofSuffices ? relayCallerOf(request) : undefined;
  if (caller) return { admitted: 'proof', caller };
  const refusal = platformCallRefusal(request, env, { proofSuffices: false });
  if (!refusal) return { admitted: 'credential' };
  const presented = request.headers.get(PLATFORM_SECRET_HEADER);
  if (!presented) return { refusal };
  const digest = await deploymentCredentialDigest(presented);
  let holder = (await heldDigests(values, nowMs)).get(digest);
  if (!holder) {
    const reread = await heldDigests(values, nowMs, true);
    holder = reread.get(digest);
    // Row 11 step 1: every pushed version's script may hold values, so the set can outgrow the read's
    // page cap. Past it a miss proves nothing, and the one script that could hold the value for the
    // named scope is read alone: the scope's serving script and its record. Below the cap a value no
    // record holds still costs no scope read.
    if (!holder && reread.truncated && values.platformDigestOf) {
      const serving = await values.servingScript(named);
      if (serving && (await values.platformDigestOf(serving)) === digest) holder = serving;
    }
  }
  if (!holder) return { refusal };
  const key = `${named.tenantId}/${named.scopeId}/${digest}`;
  const until = accepted.get(key);
  if (until !== undefined && until > nowMs) return { admitted: 'per-deployment', holder };
  const serving = await values.servingScript(named);
  if (!serving || serving.vertical !== holder.vertical || serving.deploymentRef !== holder.deploymentRef) return { refusal };
  if (accepted.size >= ACCEPTED_MAX) accepted.clear();
  accepted.set(key, nowMs + HELD_FOR_MS);
  return { admitted: 'per-deployment', holder };
}

export interface RelayCallerEnv {
  /**
   * Which relay routes refuse a call that arrives without a proven caller. Unset lets it through
   * as it always was, for the calls that cannot carry one yet: those made from inside a
   * Durable Object (Cloudflare's outbound workers do not see them), those made while serving
   * one of this worker's own dispatches (`dispatch.get(ref)` passes no outbound policy, so
   * the egress worker has no caller to give), and those from an environment whose egress
   * worker predates the gateway.
   *
   * `'true'` (exactly that string) turns it on for every route that checks its caller, which is
   * **not** every route in `RELAY_CALLER_ROUTES`: the drain prompt's (`RELAY_DRAIN_ROUTE`) checks its
   * caller only when a list names it. Otherwise the value is a comma-separated list of route names,
   * each the `path` the up-call line writes for that route, and only the routes it names refuse; so a
   * route goes on once its own unproven count is nil. A route whose relay already refuses an
   * unproven call by itself may be named, and naming it changes nothing. A name no route answers to
   * holds nothing and refuses nothing: it is warned about (counted, never quoted), and the names
   * beside it still hold. A value read as off before lists stays off unless it names a route.
   */
  RELAY_REQUIRE_CALLER?: string;
}

/**
 * A relay route, by the path its handler is registered under (a source upload, by its step's path).
 * A handler passes its own constant to the caller check and to the up-call and relay-refused lines,
 * so the setting is judged on the matched route and the counts carry the same name; a route with no
 * name here does not compile there.
 */
export type RelayRoute =
  | (typeof WIRE_UP_CALLS)[keyof typeof WIRE_UP_CALLS][number]
  | typeof SOCIAL_RELAY_SELF_PATH
  | typeof SOURCE_ITEM_PRESIGN_PATH
  | typeof SOURCE_ITEM_PROCESS_PATH
  | `${typeof SOURCE_UPLOAD_RELAY_PREFIX}${SourceUploadStep}`;

/** The drain prompt's route: checked for its caller only when the list names it, never under `'true'`. */
export const RELAY_DRAIN_ROUTE = '/internal/drain-scope' satisfies RelayRoute;

/**
 * Every relay route `RELAY_REQUIRE_CALLER` can name, by the path the up-call line writes for it
 * (`up-call-line.ts`), so the count of a route's unproven calls and the switch that refuses them
 * name the same thing: the routes `WIRE_UP_CALLS` lists, the social relay's self-heal, the source
 * read relays and each step of a source upload.
 */
export const RELAY_CALLER_ROUTES: ReadonlySet<string> = new Set<RelayRoute>([
  ...Object.values(WIRE_UP_CALLS).flat(),
  SOCIAL_RELAY_SELF_PATH,
  SOURCE_ITEM_PRESIGN_PATH,
  SOURCE_ITEM_PROCESS_PATH,
  ...sourceUploadStep.options.map((step) => sourceUploadRelayPath(step) as RelayRoute),
]);

/** What `RELAY_REQUIRE_CALLER` asks of the routes: every route that checks its caller, or the ones named. */
export interface RelayCallerRequirement {
  readonly all: boolean;
  readonly routes: ReadonlySet<string>;
  /** How many entries of a list name no route. */
  readonly unknown: number;
}

const NOTHING_REQUIRED: RelayCallerRequirement = { all: false, routes: new Set(), unknown: 0 };
/** The last value read, so a list is split (and an unknown name warned about) once, not on every call. */
let readRequirement: { readonly value: string; readonly requirement: RelayCallerRequirement } | undefined;

/**
 * `RELAY_REQUIRE_CALLER`, read. Unset or empty requires nothing, `'true'` every route that checks
 * its caller, and anything else is a list of route names. The drain prompt's route checks its caller
 * only when the list names it (`RELAY_DRAIN_ROUTE`), so `'true'` leaves it as it was.
 * A name that is not one of `RELAY_CALLER_ROUTES` is warned about when the value is read, and the
 * known names beside it still hold: a mistyped entry never turns off the routes the list does name.
 */
export function relayCallerRequirementOf(value: unknown, warn: (line: string) => void = (line) => console.warn(line)): RelayCallerRequirement {
  if (typeof value !== 'string' || value.trim() === '') return NOTHING_REQUIRED;
  if (value === 'true') return { all: true, routes: new Set(), unknown: 0 };
  if (readRequirement?.value === value) return readRequirement.requirement;
  const named = value.split(',').map((name) => name.trim()).filter((name) => name !== '');
  const unknown = named.filter((name) => !RELAY_CALLER_ROUTES.has(name));
  const requirement: RelayCallerRequirement = { all: false, routes: new Set(named.filter((name) => RELAY_CALLER_ROUTES.has(name))), unknown: unknown.length };
  // Counted, never quoted: the value may be held as a secret, and an unknown entry may be anything.
  if (unknown.length > 0) warn(JSON.stringify({ substrat: 'relay-require-caller-unknown', unknown: unknown.length, holding: [...requirement.routes] }));
  readRequirement = { value, requirement };
  return requirement;
}

/** Whether a call to `route` with no proven caller is refused (`checkRelayCaller`). */
export function relayCallerRequired(env: RelayCallerEnv, route: RelayRoute): boolean {
  const requirement = relayCallerRequirementOf(env.RELAY_REQUIRE_CALLER);
  return requirement.all || requirement.routes.has(route);
}

/**
 * What the setting covers, for the readiness report: route names and a count of unknown entries,
 * never the value. `covers` answers as the routes do, the drain prompt's checked only when named.
 */
export function relayCallerCoverageOf(env: RelayCallerEnv): { setting: { all: boolean; routes: string[]; unknown: number }; covers(path: string): boolean } {
  const requirement = relayCallerRequirementOf(env.RELAY_REQUIRE_CALLER);
  return {
    setting: { all: requirement.all, routes: [...requirement.routes].sort(), unknown: requirement.unknown },
    covers: (path) => (path === RELAY_DRAIN_ROUTE ? requirement.routes.has(path) : requirement.all || requirement.routes.has(path)),
  };
}

/** What a relay route decides about its caller before it acts on the scope the body names. */
export type RelayCallerVerdict = { ok: true; proven: boolean } | { ok: false; error: string };

/** The directory's word on a scope, as far as the relay needs it. */
export type RelayScopeLookup = (
  tenantId: TenantId,
  scopeId: ScopeId,
) => Promise<{ vertical: string | null; status: string } | undefined>;

/**
 * Hold the scope a relay body names to the caller that sent it.
 *
 * A proven caller may act for its own (tenant, scope), and for a sibling its own install
 * serves (#2803): a scope of the same tenant, active in the directory, running the same
 * vertical. A multi-scope vertical serves one hostname and selects the other scopes with
 * `x-scope`/`x-site`, so the router's dispatched scope is not always the one a call is made
 * for — and the vertical can already reach every such sibling, so this widens nothing. The
 * rule is the one `archiveScopeHandler` applies, and the directory is read only when the
 * scopes differ. Another tenant's scope, or another vertical's, is still refused.
 *
 * An unproven caller passes unless `RELAY_REQUIRE_CALLER` requires one for `route` (the matched
 * route's own name, never the request's text), and the route is told which it was, so a capability that must never be
 * reachable on the secret alone can insist on `proven`.
 */
export async function checkRelayCaller(
  request: Request,
  env: RelayCallerEnv,
  named: { tenantId: string; scopeId: string },
  lookup: RelayScopeLookup,
  route: RelayRoute,
): Promise<RelayCallerVerdict> {
  const caller = relayCallerOf(request);
  if (!caller) {
    return relayCallerRequired(env, route)
      ? { ok: false, error: 'relay refused: this call carries no proven caller (it must come from a dispatched app)' }
      : { ok: true, proven: false };
  }
  const refused: RelayCallerVerdict = { ok: false, error: `relay refused: '${caller.vertical}' may only act for its own scope` };
  if (caller.tenantId !== named.tenantId) return refused;
  if (caller.scopeId === named.scopeId) return { ok: true, proven: true };
  const siblingId = scopeId.safeParse(named.scopeId);
  if (!siblingId.success) return refused;
  const sibling = await lookup(caller.tenantId, siblingId.data);
  if (!sibling || sibling.status !== 'active' || sibling.vertical !== caller.vertical) return refused;
  return { ok: true, proven: true };
}

/**
 * The (tenant, scope) a relay body names, read loosely: each relay parses its own body
 * strictly afterwards, and a body naming nothing still has to be compared with a proven
 * caller — as two empty strings, which match no scope.
 */
export function scopeNamedBy(body: unknown): { tenantId: string; scopeId: string } {
  const o = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  return { tenantId: text(o.tenantId), scopeId: text(o.scopeId) };
}
